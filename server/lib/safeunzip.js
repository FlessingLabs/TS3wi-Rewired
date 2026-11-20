import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';

/**
 * Entpackt ein ZIP sicher in `dir` (Ersatz für extract-zip, das Symlink-Einträge ungeprüft anlegt
 * und so Schreibzugriffe außerhalb des Zielordners erlaubt).
 *
 * - nur normale Dateien und Ordner; Symlinks, Geräte usw. führen zum Abbruch
 * - jeder Zielpfad muss innerhalb von `dir` liegen (kein "..", keine absoluten Pfade)
 * - Grenzen für Anzahl der Einträge und entpackte Gesamtgröße (Schutz vor ZIP-Bomben)
 */
export async function safeExtract(zipPath, { dir, maxEntries = 100000, maxBytes = 20 * 1024 ** 3 } = {}) {
  const root = path.resolve(dir);
  await fsp.mkdir(root, { recursive: true });
  const zip = await new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, autoClose: true, strictFileNames: true, validateEntrySizes: true }, (err, z) => (err ? reject(err) : resolve(z)));
  });

  let entries = 0;
  let total = 0;
  await new Promise((resolve, reject) => {
    const fail = (e) => { try { zip.close(); } catch { /* bereits zu */ } reject(e); };
    zip.on('error', fail);
    zip.on('end', resolve);
    zip.on('entry', async (entry) => {
      try {
        entries += 1;
        if (entries > maxEntries) throw new Error(`archive has more than ${maxEntries} entries`);

        const name = entry.fileName;
        if (name.includes('\0') || name.includes('\\') || path.posix.isAbsolute(name)) throw new Error(`invalid entry name: ${name}`);
        const target = path.resolve(root, name);
        if (target !== root && !target.startsWith(root + path.sep)) throw new Error(`entry outside target directory: ${name}`);

        // Unix-Dateityp aus den externen Attributen (nur gesetzt, wenn das ZIP unter Unix erstellt wurde)
        const madeByUnix = (entry.versionMadeBy >> 8) === 3;
        const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
        const isDir = name.endsWith('/');
        if (madeByUnix && mode !== 0 && mode !== (isDir ? 0o040000 : 0o100000)) {
          throw new Error(`unsupported entry type (symlink/special file): ${name}`);
        }

        if (isDir) {
          await fsp.mkdir(target, { recursive: true });
          zip.readEntry();
          return;
        }

        total += entry.uncompressedSize;
        if (total > maxBytes) throw new Error(`archive exceeds ${maxBytes} bytes uncompressed`);
        await fsp.mkdir(path.dirname(target), { recursive: true });
        const rs = await new Promise((res, rej) => zip.openReadStream(entry, (e, s) => (e ? rej(e) : res(s))));
        // 'wx' verweigert das Überschreiben bestehender Einträge (z. B. doppelte Namen im Archiv)
        await pipeline(rs, fs.createWriteStream(target, { flags: 'wx', mode: 0o640 }));
        zip.readEntry();
      } catch (e) {
        fail(e);
      }
    });
    zip.readEntry();
  });
  return { entries, bytes: total };
}
