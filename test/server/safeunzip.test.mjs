import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { ZipArchive } from 'archiver';
import { safeExtract } from '../../server/lib/safeunzip.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ts3wi-unzip-'));

async function makeZip(name, fill) {
  const file = path.join(tmp, name);
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(file);
    const archive = new ZipArchive();
    out.on('close', resolve);
    archive.on('error', reject);
    archive.pipe(out);
    fill(archive);
    archive.finalize();
  });
  return file;
}

/** Minimal-ZIP (unkomprimiert) mit frei wählbaren Eintragsnamen – archiver normalisiert "../" weg. */
function rawZip(file, entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const n = Buffer.from(name);
    const d = Buffer.from(data);
    const crc = zlib.crc32(d);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(d.length, 18); lh.writeUInt32LE(d.length, 22); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(d.length, 20); ch.writeUInt32LE(d.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(offset, 42);
    locals.push(lh, n, d);
    centrals.push(ch, n);
    offset += 30 + n.length + d.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  fs.writeFileSync(file, Buffer.concat([...locals, cd, end]));
  return file;
}

describe('safeExtract', () => {
  it('extracts regular files and folders', async () => {
    const zip = await makeZip('ok.zip', (a) => {
      a.append('db', { name: 'ts3server.sqlitedb' });
      a.append('hi', { name: 'files/virtualserver_1/hello.txt' });
    });
    const out = path.join(tmp, 'ok');
    const r = await safeExtract(zip, { dir: out });
    expect(r.entries).toBe(2);
    expect(fs.readFileSync(path.join(out, 'files/virtualserver_1/hello.txt'), 'utf8')).toBe('hi');
  });

  it('rejects symlink entries (no write outside the target via a link)', async () => {
    const victim = path.join(tmp, 'victim');
    fs.mkdirSync(victim);
    const zip = await makeZip('link.zip', (a) => {
      a.symlink('files', victim);
      a.append('pwned', { name: 'files/evil.txt' });
    });
    const out = path.join(tmp, 'link');
    await expect(safeExtract(zip, { dir: out })).rejects.toThrow(/symlink|special/);
    expect(fs.existsSync(path.join(victim, 'evil.txt'))).toBe(false);
    expect(fs.existsSync(path.join(out, 'files')) && fs.lstatSync(path.join(out, 'files')).isSymbolicLink()).toBe(false);
  });

  it('rejects entries that leave the target directory', async () => {
    const zip = rawZip(path.join(tmp, 'trav.zip'), [{ name: '../escape.txt', data: 'x' }]);
    await expect(safeExtract(zip, { dir: path.join(tmp, 'trav') })).rejects.toThrow();
    expect(fs.existsSync(path.join(tmp, 'escape.txt'))).toBe(false);
  });

  it('enforces the size limit', async () => {
    const zip = await makeZip('big.zip', (a) => { a.append(Buffer.alloc(4096), { name: 'big.bin' }); });
    await expect(safeExtract(zip, { dir: path.join(tmp, 'big'), maxBytes: 1024 })).rejects.toThrow(/exceeds/);
  });
});
