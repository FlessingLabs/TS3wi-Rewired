import crypto from 'node:crypto';
import { config } from '../config.js';
import { HttpError } from './errors.js';

/**
 * Anmeldung über OpenID Connect (Authorization-Code-Flow mit PKCE S256, state und nonce). Keine Abhängigkeiten.
 * Einstellungen nur per Umgebung (config.oidc, siehe config.js). Ein Konto meldet sich erst über OIDC an,
 * nachdem es einmal unter „Mein Konto“ verknüpft wurde – es werden keine Konten angelegt.
 *
 * Offene Anmeldungen liegen kurz im Speicher, gebunden an ein eigenes Cookie (SameSite=Lax, damit es die
 * Rückleitung vom Anbieter übersteht). Das ID-Token kommt direkt vom Token-Endpunkt über geprüftes TLS mit
 * Client-Secret; nach OIDC Core 3.1.3.7 (6) genügt dann die Prüfung von iss, aud, exp und nonce statt der Signatur.
 */

export const OIDC_COOKIE = 'ts3wi_oidc';
const PENDING_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING = 500;
const pending = new Map(); // sha256(state) → { nonce, verifier, bind, linkUserId, at }
let discovery = { at: 0, issuer: '', doc: null };

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const sha256 = (s) => crypto.createHash('sha256').update(s).digest();

export function redirectUri() {
  const o = config.oidc;
  if (o.redirectUri) return o.redirectUri;
  return config.publicUrl ? `${config.publicUrl.replace(/\/+$/, '')}/api/auth/oidc/callback` : '';
}

export function oidcEnabled() {
  const o = config.oidc;
  return Boolean(o.issuer && o.clientId && o.clientSecret && redirectUri());
}

export function oidcPublic() {
  return oidcEnabled() ? { available: true, label: config.oidc.label } : { available: false, label: null };
}

/** Ursprung (Schema + Host) der Rückleitung – Start und Rückleitung müssen auf derselben Adresse laufen (Cookie). */
export function callbackOrigin() {
  try { return new URL(redirectUri()).origin; } catch { return ''; }
}

async function getJson(url, init = {}) {
  const res = await fetch(url, { ...init, headers: { Accept: 'application/json', ...(init.headers || {}) }, signal: AbortSignal.timeout(10000), redirect: 'error' });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* kein JSON */ }
  return { status: res.status, body };
}

async function getDiscovery() {
  const { issuer } = config.oidc;
  if (discovery.doc && discovery.issuer === issuer && Date.now() - discovery.at < 3600_000) return discovery.doc;
  const { status, body } = await getJson(`${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`);
  if (status !== 200 || !body?.authorization_endpoint || !body?.token_endpoint) throw new Error(`discovery failed (HTTP ${status})`);
  discovery = { at: Date.now(), issuer, doc: body };
  return body;
}

function prune() {
  const now = Date.now();
  for (const [k, v] of pending) if (now - v.at > PENDING_TTL_MS) pending.delete(k);
}

/** Anmeldung beginnen → Adresse beim Anbieter. linkUserId: Konto, das verknüpft werden soll (sonst Anmeldung). */
export async function beginOidc(req, res, { linkUserId = null } = {}) {
  const o = config.oidc;
  const doc = await getDiscovery();
  prune();
  if (pending.size >= MAX_PENDING) throw new HttpError(429, 'auth.rateLimited');
  const state = b64url(crypto.randomBytes(32));
  const nonce = b64url(crypto.randomBytes(32));
  const verifier = b64url(crypto.randomBytes(48));
  const bind = b64url(crypto.randomBytes(32));
  pending.set(b64url(sha256(state)), { nonce, verifier, bind: b64url(sha256(bind)), linkUserId, at: Date.now() });
  res.cookie(OIDC_COOKIE, bind, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: PENDING_TTL_MS, path: '/api/auth/oidc' });
  const url = new URL(doc.authorization_endpoint);
  for (const [k, v] of Object.entries({
    response_type: 'code', client_id: o.clientId, redirect_uri: redirectUri(), scope: o.scopes || 'openid',
    state, nonce, code_challenge: b64url(sha256(verifier)), code_challenge_method: 'S256',
  })) url.searchParams.set(k, v);
  return url.toString();
}

const timingSafeEq = (a, b) => {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/**
 * Rückleitung prüfen und Code eintauschen → { sub: '<issuer>|<sub>', name, linkUserId }.
 * Fehler: HttpError mit Schlüssel (auth.oidcInvalid = state/Cookie, auth.oidcDenied = beim Anbieter abgebrochen,
 * auth.oidcFailed = Token-Abruf/-Prüfung).
 */
export async function finishOidc(req, res) {
  const o = config.oidc;
  const state = String(req.query.state || '');
  const key = b64url(sha256(state));
  const p = pending.get(key);
  pending.delete(key);
  res.clearCookie(OIDC_COOKIE, { httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/api/auth/oidc' });
  const bind = String(req.cookies?.[OIDC_COOKIE] || '');
  if (!state || !p || Date.now() - p.at > PENDING_TTL_MS || !bind || !timingSafeEq(p.bind, b64url(sha256(bind)))) {
    throw new HttpError(400, 'auth.oidcInvalid');
  }
  if (req.query.error || !req.query.code) throw new HttpError(403, 'auth.oidcDenied');
  let claims;
  try {
    const doc = await getDiscovery();
    const { status, body } = await getJson(doc.token_endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: `Basic ${Buffer.from(`${encodeURIComponent(o.clientId)}:${encodeURIComponent(o.clientSecret)}`).toString('base64')}`,
      },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: String(req.query.code), redirect_uri: redirectUri(), code_verifier: p.verifier }).toString(),
    });
    if (status !== 200 || !body?.id_token) throw new Error(`token endpoint HTTP ${status}`);
    const parts = String(body.id_token).split('.');
    claims = parts.length === 3 ? JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) : null;
    const aud = Array.isArray(claims?.aud) ? claims.aud : [claims?.aud];
    if (!claims || claims.iss !== o.issuer || !aud.includes(o.clientId) || !(Number(claims.exp) * 1000 > Date.now())
      || !timingSafeEq(p.nonce, claims.nonce || '') || !claims.sub) throw new Error('id_token rejected (iss/aud/exp/nonce/sub)');
  } catch (e) {
    const err = new HttpError(502, 'auth.oidcFailed');
    err.detail = e.message;
    throw err;
  }
  return { sub: `${o.issuer}|${claims.sub}`, name: String(claims.preferred_username || claims.name || ''), linkUserId: p.linkUserId };
}

/** Nur für Tests: offene Anmeldungen und Discovery-Cache leeren. */
export function _resetOidc() {
  pending.clear();
  discovery = { at: 0, issuer: '', doc: null };
}
