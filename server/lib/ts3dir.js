import fs from 'node:fs';
import { config } from '../config.js';

/**
 * Zugriff auf das TeamSpeak-Verzeichnis (fl4). Läuft TeamSpeak in einem anderen Container bzw. Panel
 * (AMP, Pterodactyl …), wird der Ordner typischerweise nur lesend eingebunden: Backups gehen dann,
 * Wiederherstellen und Updates nicht. TS3_DIR_READONLY=true erzwingt den Nur-lesend-Modus.
 */
export function ts3DirAccess() {
  const dir = config.ts3.dir;
  if (!dir) return { configured: false, exists: false, readable: false, writable: false, forcedReadOnly: false };
  const exists = fs.existsSync(dir);
  const can = (mode) => { try { fs.accessSync(dir, mode); return true; } catch { return false; } };
  const forcedReadOnly = /^(1|true|yes)$/i.test(process.env.TS3_DIR_READONLY || '');
  const readable = exists && can(fs.constants.R_OK | fs.constants.X_OK);
  const writable = exists && !forcedReadOnly && can(fs.constants.W_OK);
  return { configured: true, exists, readable, writable, forcedReadOnly };
}

export const ts3DirWritable = () => ts3DirAccess().writable;
