import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createTestApp, makeAdmin, loginAgent, withFakeQuery } from './helpers.mjs';

/*
 * Wechsel des virtuellen Servers (Kopfleiste): Auswahl wird gespeichert, die Verbindung neu aufgebaut,
 * Verlauf je Server getrennt (Altbestand wandert nach vs<sid>), Statistik mit Sicht „alle Server“.
 */
const now = Date.now();
const UID = 'SwitchUser00000000000000000=';
let fq;
let app;
let admin;
let viewer;

const waitFor = async (fn, ms = 10000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 100)); }
  return false;
};

describe('virtual server switch', () => {
  beforeAll(async () => {
    // Altbestand im bisherigen Layout (data/history/*) vor dem Start anlegen
    const base = path.join(process.env.DATA_DIR, 'history');
    fs.mkdirSync(base, { recursive: true });
    fs.writeFileSync(path.join(base, 'identities.json'), JSON.stringify({ savedAt: now, identities: [{
      uid: UID, cldbid: '9', nickname: 'Alt', nicknames: { Alt: { first: now, last: now, count: 1 } }, ips: {}, countries: {}, firstSeen: now, lastSeen: now, sessions: 1, onlineSec: 60, version: '', platform: '', notes: [],
    }] }));
    fq = await withFakeQuery();
    fq.fake.state.server2Online = true;
    app = await createTestApp();
    admin = await makeAdmin('admin', 'Sicheres-Kennwort-2026');
    const { createUser } = await import('../../server/lib/users.js');
    await createUser({ username: 'viewer', password: 'Nur-Lesen-Kennwort-2026', role: 'viewer' });
    viewer = { username: 'viewer', password: 'Nur-Lesen-Kennwort-2026' };
    const h = await import('../../server/lib/history.js');
    h.startHistory();
    // wie main.js: geänderte Query-Einstellungen bauen die Verbindung neu auf
    const { reconfigureHooks } = await import('../../server/config.js');
    reconfigureHooks.add(async (cfg, changed) => { if (changed.some((k) => k.startsWith('ts3.query'))) await fq.ts3.reconfigure(); });
  });
  afterAll(async () => { await fq?.close(); });

  it('moves existing history into the folder of the selected server', async () => {
    expect(fq.ts3.sid).toBe('1');
    const base = path.join(process.env.DATA_DIR, 'history');
    expect(fs.existsSync(path.join(base, 'identities.json'))).toBe(false);
    const ids = JSON.parse(fs.readFileSync(path.join(base, 'vs1', 'identities.json'), 'utf8')).identities;
    expect(ids.map((i) => i.uid)).toContain(UID);
  });

  it('only users with settings.manage may switch', async () => {
    const v = await loginAgent(app, viewer);
    expect((await v.post('/api/server/virtualservers/2/use')).status).toBe(403);
    const a = await loginAgent(app, admin);
    expect((await a.post('/api/server/virtualservers/abc/use')).status).toBe(400);
    expect((await a.post('/api/server/virtualservers/77/use')).status).toBe(404);
  });

  it('switches to another server, persists the choice and separates the history', async () => {
    const a = await loginAgent(app, admin);
    const res = await a.post('/api/server/virtualservers/2/use');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, sid: '2', changed: true });
    expect(await waitFor(() => fq.ts3.connected && fq.ts3.sid === '2')).toBe(true);
    const { config, CONFIG_FILE } = await import('../../server/config.js');
    expect(config.ts3.query.serverId).toBe(2);
    expect(JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')).ts3.query.serverId).toBe(2);
    expect(fs.existsSync(path.join(process.env.DATA_DIR, 'history', 'vs2'))).toBe(true);
    const h = await import('../../server/lib/history.js');
    expect(h.listIdentities({}).entries.some((i) => i.uid === UID)).toBe(false);
    // zurück: Bestand von Server 1 ist wieder da
    expect((await a.post('/api/server/virtualservers/1/use')).status).toBe(200);
    expect(await waitFor(() => fq.ts3.connected && fq.ts3.sid === '1')).toBe(true);
    expect(h.nicknameForUid(UID)).toBe('Alt');
    // erneute Auswahl desselben Servers ändert nichts
    expect((await a.post('/api/server/virtualservers/1/use')).body).toMatchObject({ changed: false });
  });

  it('offers statistics for all servers and per server', async () => {
    const { config } = await import('../../server/config.js');
    const dir = path.join(config.dataDir, 'stats');
    fs.mkdirSync(dir, { recursive: true });
    const t = Date.now() - 2 * 60 * 1000;
    const row = { t, running: true, sid: '1', c: 6, q: 1, ch: 9, up: 100, dn: 200, ping: 20, loss: 0, tx: 1000, rx: 2000, vs: { 1: 6, 2: 3 }, all: { c: 9, up: 150, dn: 250, tx: 5000, rx: 6000 } };
    fs.appendFileSync(path.join(dir, `${new Date(t).toISOString().slice(0, 10)}.jsonl`), `${JSON.stringify(row)}\n`);
    const a = await loginAgent(app, admin);
    const all = (await a.get('/api/stats?range=6h&scope=all')).body;
    expect(all.scope).toBe('all');
    expect(all.summary.currentClients).toBe(9);
    const s2 = (await a.get('/api/stats?range=6h&scope=2')).body;
    expect(s2.summary.currentClients).toBe(3);
    expect(s2.summary.avgPing).toBe(null);
    const s1 = (await a.get('/api/stats?range=6h')).body; // Standard: ausgewählter Server
    expect(s1.scope).toBe('1');
    expect(s1.summary.currentClients).toBe(6);
    expect(s1.summary.avgPing).toBe(20);
  });
});
