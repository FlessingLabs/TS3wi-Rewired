import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import crypto from 'node:crypto';
import request from 'supertest';
import { makeAdmin, loginAgent } from './helpers.mjs';

/*
 * Anmeldung über OpenID Connect gegen einen Mini-Anbieter (nur für Tests: „meldet“ die Person aus ?sub= sofort an,
 * ID-Token ohne echte Signatur – die prüft lib/oidc.js bewusst nicht, siehe dort).
 */
const codes = new Map();
let idp;
let issuer;
let app;
let server;
let base;

function startIdp() {
  const b64 = (s) => Buffer.from(s).toString('base64url');
  idp = http.createServer((req, res) => {
    const url = new URL(req.url, issuer);
    const json = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (url.pathname === '/.well-known/openid-configuration') {
      return json(200, { issuer, authorization_endpoint: `${issuer}authorize`, token_endpoint: `${issuer}token` });
    }
    if (url.pathname === '/authorize') {
      const q = url.searchParams;
      if (q.get('deny')) { res.writeHead(302, { Location: `${q.get('redirect_uri')}?error=access_denied&state=${q.get('state')}` }); return res.end(); }
      const code = crypto.randomBytes(8).toString('hex');
      codes.set(code, { sub: q.get('sub'), nonce: q.get('bad_nonce') ? 'falsch' : q.get('nonce'), challenge: q.get('code_challenge'), client: q.get('client_id'), redirect: q.get('redirect_uri') });
      res.writeHead(302, { Location: `${q.get('redirect_uri')}?code=${code}&state=${encodeURIComponent(q.get('state'))}` });
      return res.end();
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const p = new URLSearchParams(body);
        const c = codes.get(p.get('code'));
        codes.delete(p.get('code'));
        const [id, secret] = Buffer.from(String(req.headers.authorization || '').slice(6), 'base64').toString().split(':').map(decodeURIComponent);
        const verifierOk = c && crypto.createHash('sha256').update(p.get('code_verifier') || '').digest('base64url') === c.challenge;
        if (!c || id !== c.client || secret !== 'test-geheim' || p.get('redirect_uri') !== c.redirect || !verifierOk) return json(400, { error: 'invalid_grant' });
        const claims = { iss: issuer, aud: id, sub: c.sub, exp: Math.floor(Date.now() / 1000) + 300, nonce: c.nonce, preferred_username: c.sub };
        json(200, { access_token: 'x', token_type: 'Bearer', id_token: `${b64('{"alg":"none"}')}.${b64(JSON.stringify(claims))}.sig` });
      });
      return undefined;
    }
    res.writeHead(404); res.end();
  });
  return new Promise((resolve) => idp.listen(0, '127.0.0.1', () => { issuer = `http://127.0.0.1:${idp.address().port}/`; resolve(); }));
}

/** Ganze Runde: Start → Anbieter (meldet sub an) → Rückleitung. Liefert die letzte Weiterleitung (Pfad + Abfrage). */
async function sso(agent, sub, { start = '/api/auth/oidc/start', extra = '' } = {}) {
  const s = await agent.get(start);
  expect(s.status).toBe(302);
  const a = await fetch(`${s.headers.location}&sub=${encodeURIComponent(sub)}${extra}`, { redirect: 'manual' });
  const cb = new URL(a.headers.get('location'));
  const r = await agent.get(cb.pathname + cb.search);
  return { status: r.status, location: r.headers.location || '', callback: cb.pathname + cb.search };
}
const query = (loc) => Object.fromEntries(new URL(loc, 'http://x').searchParams);

describe('sign-in via OpenID Connect', () => {
  beforeAll(async () => {
    await startIdp();
    process.env.OIDC_ISSUER = issuer;
    process.env.OIDC_CLIENT_ID = 'ts3wi-test';
    process.env.OIDC_CLIENT_SECRET = 'test-geheim';
    process.env.OIDC_LABEL = 'Test-SSO';
    const { createApp } = await import('../../server/app.js');
    app = createApp();
    server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    base = `http://127.0.0.1:${server.address().port}`;
    const { config } = await import('../../server/config.js');
    config.oidc.redirectUri = `${base}/api/auth/oidc/callback`;
    await makeAdmin('admin', 'Sicheres-Kennwort-2026');
    const { createUser } = await import('../../server/lib/users.js');
    await createUser({ username: 'mia', password: 'Mias-Kennwort-2026-x', role: 'viewer' });
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await new Promise((r) => idp.close(r));
  });

  it('announces the provider before sign-in and keeps oidcSub out of API responses', async () => {
    const s = await request(server).get('/api/auth/setup-status');
    expect(s.body.oidc).toEqual({ available: true, label: 'Test-SSO' });
  });

  it('does not sign in an unlinked provider account', async () => {
    const agent = request.agent(server);
    const r = await sso(agent, 'mia-sso');
    expect(r.status).toBe(302);
    expect(query(r.location).oidc_error).toBe('auth.oidcNotLinked');
    expect((await agent.get('/api/auth/me')).status).toBe(401);
  });

  it('links, signs in (no second step), rejects replays, foreign browsers, bad nonce, double links and unlinks', async () => {
    const mia = await loginAgent(server, { username: 'mia', password: 'Mias-Kennwort-2026-x' });
    const link = await sso(mia.agent, 'mia-sso', { start: '/api/auth/oidc/start?link=1' });
    expect(link.location).toBe('/account?oidc=linked');
    const me = await mia.get('/api/auth/me');
    expect(me.body.user.oidcLinked).toBe(true);
    expect(me.body.user.oidcSub).toBeUndefined();

    // dasselbe Anbieter-Konto kann nicht zusätzlich mit admin verknüpft werden
    const admin = await loginAgent(server, { username: 'admin', password: 'Sicheres-Kennwort-2026' });
    expect(query((await sso(admin.agent, 'mia-sso', { start: '/api/auth/oidc/start?link=1' })).location).oidc_error).toBe('auth.oidcTaken');

    // Anmeldung auf einem neuen Gerät
    const dev = request.agent(server);
    const r = await sso(dev, 'mia-sso');
    expect(r.location).toBe('/');
    expect((await dev.get('/api/auth/me')).body.user.username).toBe('mia');
    // Wiederholte Rückleitung (state verbraucht)
    const again = await dev.get(r.callback);
    expect(query(again.headers.location).oidc_error).toBe('auth.oidcInvalid');

    // Rückleitung in einem anderen Browser (ohne Bindungs-Cookie) wird abgelehnt
    const starter = request.agent(server);
    const s = await starter.get('/api/auth/oidc/start');
    const a = await fetch(`${s.headers.location}&sub=mia-sso`, { redirect: 'manual' });
    const cb = new URL(a.headers.get('location'));
    const thief = request.agent(server);
    const stolen = await thief.get(cb.pathname + cb.search);
    expect(query(stolen.headers.location).oidc_error).toBe('auth.oidcInvalid');
    expect((await thief.get('/api/auth/me')).status).toBe(401);

    // falsche nonce im ID-Token, Abbruch beim Anbieter
    expect(query((await sso(request.agent(server), 'mia-sso', { extra: '&bad_nonce=1' })).location).oidc_error).toBe('auth.oidcFailed');
    expect(query((await sso(request.agent(server), 'mia-sso', { extra: '&deny=1' })).location).oidc_error).toBe('auth.oidcDenied');

    // Verknüpfen nur angemeldet
    expect(query((await request.agent(server).get('/api/auth/oidc/start?link=1')).headers.location).oidc_error).toBe('auth.oidcLoginFirst');

    // Lösen (CSRF-Header nötig), danach keine Anmeldung mehr
    expect((await mia.agent.post('/api/auth/oidc/unlink').send({})).status).toBe(403);
    const un = await mia.post('/api/auth/oidc/unlink');
    expect(un.status).toBe(200);
    expect(un.body.user.oidcLinked).toBe(false);
    expect(query((await sso(request.agent(server), 'mia-sso')).location).oidc_error).toBe('auth.oidcNotLinked');
  });

  it('sends the browser to the callback host first, so the binding cookie lands on the right address', async () => {
    const { config } = await import('../../server/config.js');
    const prev = config.oidc.redirectUri;
    config.oidc.redirectUri = 'https://ts3.example.org/api/auth/oidc/callback';
    try {
      const r = await request(server).get('/api/auth/oidc/start?link=1');
      expect(r.status).toBe(302);
      expect(r.headers.location).toBe('https://ts3.example.org/api/auth/oidc/start?link=1');
    } finally {
      config.oidc.redirectUri = prev;
    }
  });

  it('a disabled user cannot sign in via the provider', async () => {
    const mia = await loginAgent(server, { username: 'mia', password: 'Mias-Kennwort-2026-x' });
    await sso(mia.agent, 'mia-sso', { start: '/api/auth/oidc/start?link=1' });
    const { findByUsername, updateUser } = await import('../../server/lib/users.js');
    await updateUser(findByUsername('mia').id, { active: false });
    expect(query((await sso(request.agent(server), 'mia-sso')).location).oidc_error).toBe('users.disabled');
  });
});
