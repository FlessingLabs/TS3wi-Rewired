import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createTestApp, makeAdmin, loginAgent } from './helpers.mjs';

const now = Date.now();
const monthKey = (t) => new Date(t).toISOString().slice(0, 7);
const dir = path.join(process.env.DATA_DIR, 'history', 'vs1'); // je virtuellem Server getrennt
const UID = 'IpUser0000000000000000000000=';
let app;
let admin;

describe('history IP storage switch', () => {
  beforeAll(async () => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'identities.json'), JSON.stringify({ savedAt: now, identities: [{
      uid: UID, cldbid: '1', nickname: 'Ip', nicknames: { Ip: { first: now, last: now, count: 1 } },
      ips: { '192.0.2.10': { first: now, last: now, count: 1 } }, countries: { DE: 1 }, firstSeen: now, lastSeen: now, sessions: 1, onlineSec: 60, version: '', platform: '', notes: [],
    }] }));
    fs.writeFileSync(path.join(dir, `sessions-${monthKey(now)}.jsonl`), `${JSON.stringify({ id: 's1', uid: UID, connectedAt: now - 60000, disconnectedAt: now, durationSec: 60, nickname: 'Ip', ip: '192.0.2.10' })}\n`);
    app = await createTestApp();
    admin = await makeAdmin('admin', 'Sicheres-Kennwort-2026');
    const h = await import('../../server/lib/history.js');
    const { ts3 } = await import('../../server/lib/ts3.js');
    ts3.sid = '1'; // ausgewählter virtueller Server (sonst per whoami beim Verbinden)
    h.startHistory();
  });

  it('does not store IPs by default and strips existing ones on cleanup', async () => {
    const h = await import('../../server/lib/history.js');
    expect(h.storeIps()).toBe(false);
    const result = await h.cleanup({ now, trigger: 'test' });
    expect(result.strippedIps).toBe(2); // 1× Identität, 1× Sitzungszeile
    const ids = JSON.parse(fs.readFileSync(path.join(dir, 'identities.json'), 'utf8')).identities;
    expect(ids.find((i) => i.uid === UID).ips).toEqual({});
    expect(fs.readFileSync(path.join(dir, `sessions-${monthKey(now)}.jsonl`), 'utf8')).not.toContain('192.0.2.10');
  });

  it('only admins can switch it, and the summary reports the state', async () => {
    const api = await loginAgent(app, admin);
    expect((await api.get('/api/history/summary')).body.storeIps).toBe(false);
    expect((await api.put('/api/history/settings', { storeIps: true })).body).toMatchObject({ ok: true, storeIps: true });
    expect((await api.get('/api/history/summary')).body.storeIps).toBe(true);
    expect((await api.put('/api/history/settings', { storeIps: false })).body).toMatchObject({ ok: true, storeIps: false });

    const { createUser } = await import('../../server/lib/users.js');
    await createUser({ username: 'operator1', password: 'Operator-Kennwort-2026', role: 'operator' });
    const op = await loginAgent(app, { username: 'operator1', password: 'Operator-Kennwort-2026' });
    expect((await op.put('/api/history/settings', { storeIps: true })).status).toBe(403);
  });
});
