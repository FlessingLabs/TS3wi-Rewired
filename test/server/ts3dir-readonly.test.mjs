import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { withFakeQuery, createTestApp, makeAdmin, loginAgent } from './helpers.mjs';

/** fl4: TeamSpeak-Ordner nur lesend (z. B. TS in AMP) und Snapshots aller virtuellen Server. */
const root = process.env.TS3WI_TEST_ROOT;
const ts3Dir = path.join(root, 'ts3ro');
let fq;
let admin;

describe('read-only TeamSpeak directory and snapshots of all servers', () => {
  beforeAll(async () => {
    fs.mkdirSync(path.join(ts3Dir, 'files', 'virtualserver_1'), { recursive: true });
    fs.writeFileSync(path.join(ts3Dir, 'teamspeak3server.ini'), 'query_port=10011\n'); // Name wie bei AMP
    fq = await withFakeQuery();
    const { applyConfig } = await import('../../server/config.js');
    await applyConfig({ ts3: { dir: ts3Dir, controlMode: 'none' } });
    process.env.TS3_DIR_READONLY = 'true';
    admin = await loginAgent(await createTestApp(), await makeAdmin('ro-admin'));
  });
  afterAll(async () => { delete process.env.TS3_DIR_READONLY; await fq?.close(); });

  it('reports the directory as read-only and still creates full backups', async () => {
    const { ts3DirAccess } = await import('../../server/lib/ts3dir.js');
    expect(ts3DirAccess()).toMatchObject({ configured: true, readable: true, writable: false, forcedReadOnly: true });
    const created = await admin.post('/api/backups', { label: 'ro' });
    expect(created.status).toBe(200);
    expect(created.body.backup.contents).toContain('teamspeak3server.ini');
    const list = await admin.get('/api/backups');
    expect(list.body.ts3Dir).toMatchObject({ writable: false });
  });

  it('refuses restore and TeamSpeak updates with a clear message', async () => {
    const { listBackups } = await import('../../server/lib/backup.js');
    const [b] = await listBackups();
    const r = await admin.post(`/api/backups/${b.id}/restore`, { confirm: b.id });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/nur lesend|read-only/i);
    const { runUpdate } = await import('../../server/lib/update.js');
    await expect(runUpdate({ version: '3.13.9' })).rejects.toMatchObject({ status: 409 });
  });

  it('snapshots every virtual server and keeps the newest per server', async () => {
    const { createSnapshotsAllServers, applySnapshotRetention, listSnapshots } = await import('../../server/lib/backup.js');
    const first = await createSnapshotsAllServers();
    expect(first.failed).toEqual([]);
    expect(first.snapshots.map((s) => s.sid).sort()).toEqual(['1', '2']);
    expect(first.snapshots.every((s) => /_vs[12]_auto$/.test(s.id))).toBe(true);
    await new Promise((r) => setTimeout(r, 1100)); // neuer Zeitstempel
    await createSnapshotsAllServers();
    const deleted = await applySnapshotRetention(1);
    expect(deleted).toHaveLength(2);
    const left = (await listSnapshots()).filter((s) => s.id.endsWith('_auto'));
    expect(left.map((s) => s.sid).sort()).toEqual(['1', '2']);
  });
});
