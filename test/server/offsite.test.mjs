import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createTestApp, makeAdmin, loginAgent } from './helpers.mjs';

/** fl4: externe Backup-Ziele – Google Drive gegen eine simulierte Google-API, Einstellungen über die HTTP-API. */

const root = process.env.TS3WI_TEST_ROOT;
const realFetch = globalThis.fetch;

/** Minimaler Google-Simulator: Gerätefluss, Token, Ordner, Resumable-Upload, Liste, Löschen. */
function fakeGoogle() {
  const files = new Map(); // id → { name, parents, size, data }
  let nextId = 1;
  let polls = 0;
  const sessions = new Map();
  const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  const handler = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = (init.method || 'GET').toUpperCase();
    const form = init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : null;
    if (url.href === 'https://oauth2.googleapis.com/device/code') {
      expect(form.scope).toBe('https://www.googleapis.com/auth/drive.file');
      return json(200, { device_code: 'DEV', user_code: 'ABCD-EFGH', verification_url: 'https://www.google.com/device', interval: 5, expires_in: 1800 });
    }
    if (url.href === 'https://oauth2.googleapis.com/token') {
      if (form.grant_type.endsWith('device_code')) {
        polls += 1;
        if (polls === 1) return json(428, { error: 'authorization_pending' });
        return json(200, { access_token: 'AT1', refresh_token: 'RT-SECRET', expires_in: 3600 });
      }
      expect(form.refresh_token).toBe('RT-SECRET');
      return json(200, { access_token: 'AT2', expires_in: 3600 });
    }
    if (url.href === 'https://oauth2.googleapis.com/revoke') return json(200, {});
    expect(init.headers.authorization).toMatch(/^Bearer AT/);
    if (url.pathname === '/drive/v3/about') return json(200, { user: { emailAddress: 'drive@example.org' } });
    if (url.pathname === '/drive/v3/files' && method === 'POST') {
      const meta = JSON.parse(init.body);
      const id = `f${nextId++}`;
      files.set(id, { ...meta, size: 0 });
      return json(200, { id });
    }
    if (url.pathname === '/drive/v3/files' && method === 'GET') {
      const parent = /'([^']+)' in parents/.exec(url.searchParams.get('q'))[1];
      return json(200, { files: [...files.entries()].filter(([, f]) => f.parents?.includes(parent)).map(([id, f]) => ({ id, name: f.name, size: String(f.size), createdTime: '2026-12-03T00:00:00Z' })) });
    }
    if (url.pathname.startsWith('/drive/v3/files/') && method === 'GET') {
      const f = files.get(decodeURIComponent(url.pathname.split('/').pop()));
      return f ? json(200, { id: url.pathname.split('/').pop(), trashed: false }) : json(404, { error: { message: 'not found' } });
    }
    if (url.pathname.startsWith('/drive/v3/files/') && method === 'DELETE') {
      files.delete(decodeURIComponent(url.pathname.split('/').pop()));
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/upload/drive/v3/files' && method === 'POST') {
      const meta = JSON.parse(init.body);
      const sid = `s${nextId++}`;
      sessions.set(sid, { meta, size: Number(init.headers['x-upload-content-length']), got: 0 });
      return new Response(null, { status: 200, headers: { location: `https://www.googleapis.com/upload/drive/v3/files?upload_id=${sid}` } });
    }
    if (url.pathname === '/upload/drive/v3/files' && method === 'PUT') {
      const s = sessions.get(url.searchParams.get('upload_id'));
      const m = /bytes (\d+)-(\d+)\/(\d+)/.exec(init.headers['content-range']);
      expect(Number(m[1])).toBe(s.got);
      s.got = Number(m[2]) + 1;
      if (s.got < s.size) return new Response(null, { status: 308, headers: { range: `bytes=0-${s.got - 1}` } });
      const id = `f${nextId++}`;
      files.set(id, { name: s.meta.name, parents: s.meta.parents, size: s.size });
      return json(200, { id });
    }
    throw new Error(`unexpected request ${method} ${url.href}`);
  };
  return { files, handler };
}

let app;
let admin;
let google;

describe('external backup targets (fl4)', () => {
  beforeAll(async () => {
    google = fakeGoogle();
    globalThis.fetch = vi.fn((input, init) => {
      const u = String(input);
      if (u.startsWith('https://oauth2.googleapis.com') || u.startsWith('https://www.googleapis.com')) return google.handler(input, init);
      return realFetch(input, init);
    });
    app = await createTestApp();
    admin = await loginAgent(app, await makeAdmin('offsite-admin'));
  });
  afterAll(() => { globalThis.fetch = realFetch; });

  it('stores credentials but never returns them', async () => {
    const body = {
      uploadBackups: true, uploadSnapshots: true,
      gdrive: { enabled: true, clientId: 'cid.apps.googleusercontent.com', clientSecret: 'CLIENT-SECRET', folderName: 'TS Backups', keep: 2 },
      ftp: { enabled: false, protocol: 'ftps', host: 'ftp.example.org', port: 21, user: 'u', password: 'FTP-SECRET', dir: '/b', insecureTls: false, keep: 3 },
    };
    const r = await admin.put('/api/backups/offsite', body);
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).not.toMatch(/CLIENT-SECRET|FTP-SECRET/);
    expect(r.body.gdrive.clientSecret).toBe('***');
    // Maske zurückschicken behält das Geheimnis
    const again = await admin.put('/api/backups/offsite', { ...body, gdrive: { ...body.gdrive, clientSecret: '***' }, ftp: { ...body.ftp, password: '***' } });
    expect(again.status).toBe(200);
    const { getSettings } = await import('../../server/lib/settings.js');
    expect(getSettings().offsite.gdrive.clientSecret).toBe('CLIENT-SECRET');
    expect(getSettings().offsite.ftp.password).toBe('FTP-SECRET');
    const audit = await admin.get('/api/audit?limit=20');
    expect(JSON.stringify(audit.body)).not.toMatch(/CLIENT-SECRET|FTP-SECRET/);
  });

  it('rejects invalid FTP settings', async () => {
    const r = await admin.put('/api/backups/offsite', {
      uploadBackups: true, uploadSnapshots: true,
      gdrive: { enabled: false, clientId: '', clientSecret: '', folderName: '', keep: 1 },
      ftp: { enabled: true, protocol: 'sftp', host: 'x', port: 21, user: '', password: '', dir: '', insecureTls: false, keep: 1 },
    });
    expect(r.status).toBe(400);
  });

  it('connects Google Drive with the device flow', async () => {
    const start = await admin.post('/api/backups/offsite/gdrive/auth');
    expect(start.status).toBe(200);
    expect(start.body.auth).toMatchObject({ userCode: 'ABCD-EFGH', verificationUrl: 'https://www.google.com/device' });
    expect((await admin.get('/api/backups/offsite/gdrive/auth')).body.state).toBe('pending');
    const done = await admin.get('/api/backups/offsite/gdrive/auth');
    expect(done.body).toMatchObject({ state: 'connected', account: 'drive@example.org' });
    const s = (await admin.get('/api/backups/offsite')).body;
    expect(s.gdrive).toMatchObject({ connected: true, account: 'drive@example.org' });
    expect(JSON.stringify(s)).not.toMatch(/RT-SECRET/);
    // Ordner wurde angelegt
    expect([...google.files.values()].some((f) => f.mimeType === 'application/vnd.google-apps.folder' && f.name === 'TS Backups')).toBe(true);
  });

  it('uploads in chunks and keeps only the newest files per kind', async () => {
    const { uploadToTargets } = await import('../../server/lib/offsite.js');
    const big = path.join(root, 'big.zip');
    fs.writeFileSync(big, Buffer.alloc(9 * 1024 * 1024, 7)); // > 1 Block (8 MiB) → zwei PUTs
    for (const n of ['ts3-backup_2026-12-01_03-30-00_auto.zip', 'ts3-backup_2026-12-02_03-30-00_auto.zip', 'ts3-backup_2026-12-03_03-30-00_auto.zip']) {
      const [r] = await uploadToTargets(big, n);
      expect(r).toMatchObject({ target: 'gdrive', ok: true });
    }
    const snap = path.join(root, 'snap.json');
    fs.writeFileSync(snap, '{}');
    await uploadToTargets(snap, 'snapshot_2026-12-03_10-00-00.json');
    const names = [...google.files.values()].filter((f) => f.mimeType !== 'application/vnd.google-apps.folder').map((f) => f.name).sort();
    expect(names).toEqual(['snapshot_2026-12-03_10-00-00.json', 'ts3-backup_2026-12-02_03-30-00_auto.zip', 'ts3-backup_2026-12-03_03-30-00_auto.zip']);
    expect([...google.files.values()].find((f) => f.name.startsWith('ts3-backup_2026-12-03')).size).toBe(9 * 1024 * 1024);
    const test = await admin.post('/api/backups/offsite/test', { target: 'gdrive' });
    expect(test.body).toMatchObject({ ok: true, files: 3 });
    const status = (await admin.get('/api/backups/offsite')).body.status.gdrive;
    expect(status).toMatchObject({ ok: true, file: 'snapshot_2026-12-03_10-00-00.json' });
  });

  it('reports a failing FTP target without throwing', async () => {
    const { uploadToTargets } = await import('../../server/lib/offsite.js');
    const { getSettings, updateSettings } = await import('../../server/lib/settings.js');
    const o = getSettings().offsite;
    await updateSettings({ offsite: { ...o, ftp: { ...o.ftp, enabled: true, protocol: 'ftp', host: '127.0.0.1', port: 1 } } });
    const f = path.join(root, 'x.zip');
    fs.writeFileSync(f, 'x');
    const results = await uploadToTargets(f, 'ts3-backup_x.zip', ['ftp']);
    expect(results[0]).toMatchObject({ target: 'ftp', ok: false });
    expect(results[0].error).toBeTruthy();
  });

  it('disconnects Google Drive and forgets the token', async () => {
    const r = await admin.post('/api/backups/offsite/gdrive/disconnect');
    expect(r.body.gdrive.connected).toBe(false);
    const { getSettings } = await import('../../server/lib/settings.js');
    expect(getSettings().offsite.gdrive.refreshToken).toBe('');
  });
});
