import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { Client as FtpClient } from 'basic-ftp';
import { getSettings, updateSettings } from './settings.js';
import { HttpError } from './errors.js';

/**
 * Externe Backup-Ziele (fl4): Google Drive (OAuth-Gerätefluss, Bereich drive.file) und FTP/FTPS.
 * Backups (ZIP) und Snapshots (JSON) werden nach dem Erstellen hochgeladen; je Ziel bleiben die
 * neuesten `keep` Dateien je Art erhalten (0 = nichts löschen). Zugangsdaten liegen in settings.json.
 */

export const TARGETS = ['gdrive', 'ftp'];
export const MASK = '***';

const GOOGLE_DEVICE = 'https://oauth2.googleapis.com/device/code';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const DRIVE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UP = 'https://www.googleapis.com/upload/drive/v3';
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const CHUNK = 8 * 1024 * 1024; // Vielfaches von 256 KiB (Vorgabe der Drive-API)
const KINDS = [
  { kind: 'backup', re: /^ts3-backup_[A-Za-z0-9._-]+\.zip$/ },
  { kind: 'snapshot', re: /^snapshot_[A-Za-z0-9._-]+\.json$/ },
];

const cfg = () => getSettings().offsite;

async function patchTarget(name, patch) {
  const o = cfg();
  await updateSettings({ offsite: { ...o, [name]: { ...o[name], ...patch } } });
}

async function recordStatus(name, entry) {
  const s = getSettings().offsiteStatus || {};
  await updateSettings({ offsiteStatus: { ...s, [name]: entry } });
}

/* ---------------------------------------------------------------- Google Drive */

async function postForm(url, params) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(20000),
  });
  let data = {};
  try { data = await res.json(); } catch { /* leer */ }
  return { ok: res.ok, status: res.status, data };
}

let accessCache = null; // { token, exp, key }
let pendingAuth = null; // { deviceCode, userCode, verificationUrl, interval, expiresAt }

async function gAccessToken() {
  const g = cfg().gdrive;
  if (!g.clientId || !g.clientSecret || !g.refreshToken) throw new HttpError(400, 'offsite.gdriveNotConnected');
  if (accessCache && accessCache.key === g.refreshToken && accessCache.exp > Date.now() + 60_000) return accessCache.token;
  const r = await postForm(GOOGLE_TOKEN, { client_id: g.clientId, client_secret: g.clientSecret, refresh_token: g.refreshToken, grant_type: 'refresh_token' });
  if (!r.ok || !r.data.access_token) throw new Error(`Google: ${r.data.error_description || r.data.error || r.status}`);
  accessCache = { token: r.data.access_token, exp: Date.now() + (Number(r.data.expires_in) || 3600) * 1000, key: g.refreshToken };
  return accessCache.token;
}

async function gfetch(url, opts = {}) {
  const token = await gAccessToken();
  const res = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), authorization: `Bearer ${token}` }, signal: opts.signal || AbortSignal.timeout(120000) });
  if (!res.ok && res.status !== 308) {
    let msg = String(res.status);
    try { const j = await res.json(); msg = j.error?.message || msg; } catch { /* ignore */ }
    throw new Error(`Google Drive: ${msg}`);
  }
  return res;
}

async function gEnsureFolder() {
  const g = cfg().gdrive;
  if (g.folderId) {
    try {
      const f = await (await gfetch(`${DRIVE}/files/${encodeURIComponent(g.folderId)}?fields=id,trashed`)).json();
      if (f.id && !f.trashed) return f.id;
    } catch { /* neu anlegen */ }
  }
  const res = await gfetch(`${DRIVE}/files?fields=id`, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=UTF-8' },
    body: JSON.stringify({ name: g.folderName || 'TS3-Webinterface Backups', mimeType: 'application/vnd.google-apps.folder' }),
  });
  const { id } = await res.json();
  await patchTarget('gdrive', { folderId: id });
  return id;
}

const gdrive = {
  async upload(localPath, name) {
    const folderId = await gEnsureFolder();
    const size = (await fsp.stat(localPath)).size;
    const init = await gfetch(`${DRIVE_UP}/files?uploadType=resumable&fields=id`, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-length': String(size) },
      body: JSON.stringify({ name, parents: [folderId] }),
    });
    const location = init.headers.get('location');
    if (!location) throw new Error('Google Drive: no upload session');
    const fh = await fsp.open(localPath, 'r');
    try {
      let offset = 0;
      if (size === 0) {
        await gfetch(location, { method: 'PUT', headers: { 'content-range': 'bytes */0' }, body: Buffer.alloc(0) });
        return;
      }
      while (offset < size) {
        const len = Math.min(CHUNK, size - offset);
        const buf = Buffer.alloc(len);
        await fh.read(buf, 0, len, offset);
        const res = await gfetch(location, { method: 'PUT', headers: { 'content-range': `bytes ${offset}-${offset + len - 1}/${size}` }, body: buf });
        if (res.status === 308) {
          const range = res.headers.get('range'); // „bytes=0-12345“
          offset = range ? Number(range.split('-')[1]) + 1 : offset + len;
        } else {
          offset = size;
        }
      }
    } finally {
      await fh.close();
    }
  },
  async list() {
    const folderId = await gEnsureFolder();
    const q = encodeURIComponent(`'${folderId}' in parents and trashed=false`);
    const out = [];
    let pageToken = '';
    do {
      const res = await gfetch(`${DRIVE}/files?q=${q}&fields=nextPageToken,files(id,name,size,createdTime)&pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`);
      const j = await res.json();
      for (const f of j.files || []) out.push({ ref: f.id, name: f.name, size: Number(f.size || 0), at: f.createdTime || null });
      pageToken = j.nextPageToken || '';
    } while (pageToken);
    return out;
  },
  async remove(file) {
    await gfetch(`${DRIVE}/files/${encodeURIComponent(file.ref)}`, { method: 'DELETE' });
  },
};

/** Startet die Anmeldung per Gerätecode (OAuth-Client vom Typ „Fernseher und Geräte mit begrenzter Eingabe“). */
export async function gdriveStartAuth() {
  const g = cfg().gdrive;
  if (!g.clientId || !g.clientSecret) throw new HttpError(400, 'offsite.gdriveNoClient');
  const r = await postForm(GOOGLE_DEVICE, { client_id: g.clientId, scope: SCOPE });
  if (!r.ok || !r.data.device_code) throw new HttpError(400, 'offsite.gdriveAuthFailed', { reason: r.data.error_description || r.data.error || String(r.status) });
  pendingAuth = {
    deviceCode: r.data.device_code,
    userCode: r.data.user_code,
    verificationUrl: r.data.verification_url || r.data.verification_uri || 'https://www.google.com/device',
    interval: Number(r.data.interval) || 5,
    expiresAt: Date.now() + (Number(r.data.expires_in) || 1800) * 1000,
  };
  return publicAuth();
}

function publicAuth() {
  if (!pendingAuth) return null;
  return { userCode: pendingAuth.userCode, verificationUrl: pendingAuth.verificationUrl, interval: pendingAuth.interval, expiresAt: new Date(pendingAuth.expiresAt).toISOString() };
}

/** Fragt einmal bei Google nach, ob die Anmeldung bestätigt wurde. */
export async function gdrivePollAuth() {
  if (!pendingAuth) return { state: cfg().gdrive.refreshToken ? 'connected' : 'idle' };
  if (Date.now() > pendingAuth.expiresAt) { pendingAuth = null; return { state: 'expired' }; }
  const g = cfg().gdrive;
  const r = await postForm(GOOGLE_TOKEN, { client_id: g.clientId, client_secret: g.clientSecret, device_code: pendingAuth.deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' });
  if (r.ok && r.data.refresh_token) {
    pendingAuth = null;
    accessCache = { token: r.data.access_token, exp: Date.now() + (Number(r.data.expires_in) || 3600) * 1000, key: r.data.refresh_token };
    await patchTarget('gdrive', { refreshToken: r.data.refresh_token, folderId: '', account: '' });
    let account = '';
    try { account = (await (await gfetch(`${DRIVE}/about?fields=user(emailAddress)`)).json()).user?.emailAddress || ''; } catch { /* optional */ }
    await patchTarget('gdrive', { account });
    await gEnsureFolder();
    return { state: 'connected', account };
  }
  const e = r.data.error;
  if (e === 'authorization_pending' || e === 'slow_down') return { state: 'pending', auth: publicAuth() };
  pendingAuth = null;
  return { state: e === 'access_denied' ? 'denied' : 'failed', error: r.data.error_description || e || String(r.status) };
}

export async function gdriveDisconnect() {
  const g = cfg().gdrive;
  pendingAuth = null;
  accessCache = null;
  if (g.refreshToken) {
    // Zugriff bei Google widerrufen (Fehler egal – lokal wird ohnehin gelöscht)
    try { await postForm('https://oauth2.googleapis.com/revoke', { token: g.refreshToken }); } catch { /* ignore */ }
  }
  await patchTarget('gdrive', { refreshToken: '', folderId: '', account: '', enabled: false });
}

/* ---------------------------------------------------------------- FTP / FTPS */

async function withFtp(fn) {
  const f = cfg().ftp;
  if (!f.host) throw new HttpError(400, 'offsite.ftpNoHost');
  const client = new FtpClient(30000);
  try {
    const tls = f.protocol === 'ftps' || f.protocol === 'ftps-implicit';
    await client.access({
      host: f.host,
      port: Number(f.port) || (f.protocol === 'ftps-implicit' ? 990 : 21),
      user: f.user || 'anonymous',
      password: f.password || '',
      secure: f.protocol === 'ftps-implicit' ? 'implicit' : tls,
      secureOptions: tls ? { rejectUnauthorized: !f.insecureTls, servername: f.host } : undefined,
    });
    if (f.dir && f.dir !== '/') await client.ensureDir(f.dir); // wechselt auch in den Ordner
    return await fn(client);
  } finally {
    client.close();
  }
}

const ftp = {
  async upload(localPath, name) {
    await withFtp(async (c) => {
      await c.uploadFrom(fs.createReadStream(localPath), `${name}.part`);
      try { await c.remove(name, true); } catch { /* gibt es nicht */ }
      await c.rename(`${name}.part`, name);
    });
  },
  async list() {
    return withFtp(async (c) => (await c.list()).filter((x) => x.isFile).map((x) => ({ ref: x.name, name: x.name, size: x.size, at: x.modifiedAt ? x.modifiedAt.toISOString() : null })));
  },
  async remove(file) {
    await withFtp((c) => c.remove(file.ref));
  },
};

/* ---------------------------------------------------------------- gemeinsam */

const IMPL = { gdrive, ftp };

function implFor(target) {
  if (!TARGETS.includes(target)) throw new HttpError(400, 'offsite.unknownTarget');
  return IMPL[target];
}

/** Löscht je Art (Backup/Snapshot) alles außer den neuesten `keep` Dateien. Namen enthalten den Zeitstempel. */
async function applyRemoteRetention(target) {
  const keep = Number(cfg()[target].keep) || 0;
  if (keep < 1) return [];
  const files = await implFor(target).list();
  const deleted = [];
  // Gruppen = Name ohne Zeitstempel: automatische/manuelle Backups, Snapshots je virtuellem Server
  const groups = new Map();
  for (const f of files.filter((x) => KINDS.some(({ re }) => re.test(x.name)))) {
    const g = f.name.replace(/\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}/, '');
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(f);
  }
  for (const list of groups.values()) {
    for (const f of list.sort((a, b) => b.name.localeCompare(a.name)).slice(keep)) {
      await implFor(target).remove(f);
      deleted.push(f.name);
    }
  }
  return deleted;
}

export function enabledTargets() {
  const o = cfg();
  return TARGETS.filter((t) => o[t].enabled && (t !== 'gdrive' || o.gdrive.refreshToken));
}

/** Lädt eine Datei auf die angegebenen (Standard: alle aktiven) Ziele. Wirft nicht – Ergebnis je Ziel. */
export async function uploadToTargets(localPath, remoteName, targets = enabledTargets()) {
  const results = [];
  for (const target of targets) {
    const started = Date.now();
    try {
      await implFor(target).upload(localPath, remoteName);
      let deleted = [];
      try { deleted = await applyRemoteRetention(target); } catch (e) { console.error(`[offsite] ${target} retention:`, e.message); }
      const entry = { at: new Date().toISOString(), ok: true, file: remoteName, error: null, durationMs: Date.now() - started, deleted };
      await recordStatus(target, entry);
      results.push({ target, ...entry });
    } catch (e) {
      const entry = { at: new Date().toISOString(), ok: false, file: remoteName, error: e.message, durationMs: Date.now() - started, deleted: [] };
      console.error(`[offsite] upload to ${target} failed:`, e.message);
      await recordStatus(target, entry);
      results.push({ target, ...entry });
    }
  }
  return results;
}

/** Automatischer Upload nach dem Erstellen, je nach Einstellung für Backups bzw. Snapshots. */
export async function autoUpload(kind, localPath, remoteName) {
  const o = cfg();
  if (kind === 'backup' && !o.uploadBackups) return [];
  if (kind === 'snapshot' && !o.uploadSnapshots) return [];
  return uploadToTargets(localPath, remoteName);
}

/** Verbindung prüfen: anmelden, Ordner anlegen/öffnen, Dateien zählen. */
export async function testTarget(target) {
  const files = await implFor(target).list();
  const ours = files.filter((f) => KINDS.some(({ re }) => re.test(f.name)));
  return { ok: true, files: ours.length, size: ours.reduce((a, f) => a + (f.size || 0), 0) };
}

export async function listRemote(target) {
  const files = await implFor(target).list();
  return files.filter((f) => KINDS.some(({ re }) => re.test(f.name))).map(({ name, size, at }) => ({ name, size, at })).sort((a, b) => b.name.localeCompare(a.name));
}

/** Einstellungen ohne Geheimnisse für die Oberfläche. */
export function maskedOffsite() {
  const o = cfg();
  return {
    uploadBackups: o.uploadBackups,
    uploadSnapshots: o.uploadSnapshots,
    gdrive: { enabled: o.gdrive.enabled, clientId: o.gdrive.clientId, clientSecret: o.gdrive.clientSecret ? MASK : '', folderName: o.gdrive.folderName, keep: o.gdrive.keep, connected: Boolean(o.gdrive.refreshToken), account: o.gdrive.account || '' },
    ftp: { enabled: o.ftp.enabled, protocol: o.ftp.protocol, host: o.ftp.host, port: o.ftp.port, user: o.ftp.user, password: o.ftp.password ? MASK : '', dir: o.ftp.dir, insecureTls: o.ftp.insecureTls, keep: o.ftp.keep },
    status: getSettings().offsiteStatus || {},
    gdriveAuth: publicAuth(),
  };
}

/** Übernimmt Einstellungen; MASK behält das gespeicherte Geheimnis. Neue Client-ID trennt die Google-Verbindung. */
export async function saveOffsite(body) {
  const cur = cfg();
  const keep = (val, prev) => (val === MASK ? prev : String(val ?? '').trim());
  const clientId = String(body.gdrive.clientId || '').trim();
  const clientChanged = clientId !== cur.gdrive.clientId;
  const next = {
    uploadBackups: body.uploadBackups,
    uploadSnapshots: body.uploadSnapshots,
    gdrive: {
      ...cur.gdrive,
      enabled: body.gdrive.enabled,
      clientId,
      clientSecret: keep(body.gdrive.clientSecret, cur.gdrive.clientSecret),
      folderName: String(body.gdrive.folderName || '').trim() || 'TS3-Webinterface Backups',
      keep: body.gdrive.keep,
      ...(clientChanged ? { refreshToken: '', folderId: '', account: '' } : {}),
    },
    ftp: {
      enabled: body.ftp.enabled,
      protocol: body.ftp.protocol,
      host: String(body.ftp.host || '').trim(),
      port: body.ftp.port,
      user: String(body.ftp.user || '').trim(),
      password: keep(body.ftp.password, cur.ftp.password),
      dir: String(body.ftp.dir || '').trim(),
      insecureTls: body.ftp.insecureTls,
      keep: body.ftp.keep,
    },
  };
  if (next.gdrive.folderName !== cur.gdrive.folderName) next.gdrive.folderId = '';
  if (clientChanged) { accessCache = null; pendingAuth = null; }
  await updateSettings({ offsite: next });
  return maskedOffsite();
}
