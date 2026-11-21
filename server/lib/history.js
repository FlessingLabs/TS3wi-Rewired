/**
 * Client-Historie: verfolgt Sitzungen, Nicknames, IPs und Kanalwechsel je Identität (UID).
 *
 * Datenhaltung in data/history/vs<sid>/ (je virtuellem Server getrennt):
 *   identities.json        – ein Datensatz je UID (Nicknames, IPs, Länder, Summen, Notizen)
 *   open.json              – aktuell offene Sitzungen (überlebt einen Neustart des Webinterfaces)
 *   sessions-YYYY-MM.jsonl – abgeschlossene Sitzungen (append-only, monatsweise)
 *   events-YYYY-MM.jsonl   – Nickname-Wechsel, Kanalwechsel, Kicks/Bans (append-only)
 *
 * Quelle sind die ServerQuery-Ereignisse (connect/disconnect/moved) plus ein Abgleich
 * mit der Clientliste alle 60 s, der verpasste Ereignisse und Nickname-Änderungen nachträgt.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { ts3 } from './ts3.js';
import { getSettings } from './settings.js';

const baseDir = path.join(config.dataDir, 'history');
const LEGACY_FILE = /^(identities\.json|open\.json|(sessions|events)-\d{4}-\d{2}\.jsonl)$/;
// Verzeichnis des aktuell ausgewählten virtuellen Servers (null = noch keiner bekannt)
let dir = null;
let identitiesFile = null;
let openFile = null;
let currentSid = null;
const RECONCILE_MS = 60 * 1000;
const FLUSH_MS = 5000;
const MAX_NOTES = 200;
const MAX_VARIANTS = 100; // Nicknames/IPs je Identität

const REASONS = {
  0: 'disconnected', 1: 'moved', 3: 'connection lost', 4: 'kicked from channel', 5: 'kicked from server', 6: 'banned',
  8: 'disconnected', 10: 'server shutdown', 11: 'server stopped',
};

const monthKey = (t) => new Date(t).toISOString().slice(0, 7);
const sessionsFile = (t) => path.join(dir, `sessions-${monthKey(t)}.jsonl`);
const eventsFile = (t) => path.join(dir, `events-${monthKey(t)}.jsonl`);

/** @type {Map<string, object>} uid → Identität */
let identities = new Map();
/** @type {Map<string, object>} clid → offene Sitzung */
let open = new Map();
let dirty = false;
let started = false;
let reconciling = false;
let appendQueue = Promise.resolve();

/* ---------- Persistenz ---------- */

function loadJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

async function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(data));
  await fsp.rename(tmp, file);
}

async function flush({ rethrow = false } = {}) {
  if (!dirty || !dir) return;
  dirty = false;
  try {
    await writeAtomic(identitiesFile, { savedAt: Date.now(), identities: [...identities.values()] });
    await writeAtomic(openFile, { savedAt: Date.now(), sessions: [...open.values()] });
  } catch (e) {
    dirty = true;
    console.warn('[history] save failed:', e.message);
    if (rethrow) {
      const err = new Error(`cannot write history: ${e.message}`);
      err.code = 'STORE_WRITE';
      err.file = identitiesFile;
      err.cause = e;
      throw err;
    }
  }
}

/** Speichert ausstehende Änderungen sofort und meldet Schreibfehler (für Notizen aus der API). */
export function saveNow() {
  return flush({ rethrow: true });
}

function appendLine(file, row) {
  appendQueue = appendQueue.then(() => fsp.appendFile(file, `${JSON.stringify(row)}\n`)).catch((e) => console.warn('[history] append failed:', e.message));
  return appendQueue;
}

async function readJsonl(prefix, sinceMonth) {
  const rows = [];
  if (!dir) return rows;
  const files = (await fsp.readdir(dir).catch(() => []))
    .filter((f) => f.startsWith(`${prefix}-`) && f.endsWith('.jsonl') && (!sinceMonth || f.slice(prefix.length + 1, prefix.length + 8) >= sinceMonth))
    .sort();
  for (const f of files) {
    const text = await fsp.readFile(path.join(dir, f), 'utf8').catch(() => '');
    for (const line of text.split('\n')) {
      if (!line) continue;
      try { rows.push(JSON.parse(line)); } catch { /* defekte Zeile */ }
    }
  }
  return rows;
}

/* ---------- Identitäten ---------- */

function touchVariant(map, key, t) {
  if (!key) return;
  const cur = map[key];
  if (cur) {
    cur.last = t;
    cur.count += 1;
  } else {
    if (Object.keys(map).length >= MAX_VARIANTS) {
      // Ältesten Eintrag verdrängen
      const oldest = Object.entries(map).sort((a, b) => a[1].last - b[1].last)[0];
      if (oldest) delete map[oldest[0]];
    }
    map[key] = { first: t, last: t, count: 1 };
  }
}

function identityFor(uid, t) {
  let id = identities.get(uid);
  if (!id) {
    id = { uid, cldbid: null, nickname: '', nicknames: {}, ips: {}, countries: {}, firstSeen: t, lastSeen: t, sessions: 0, onlineSec: 0, version: '', platform: '', notes: [] };
    identities.set(uid, id);
  }
  return id;
}

function observe(uid, info, t) {
  const id = identityFor(uid, t);
  id.lastSeen = Math.max(id.lastSeen || 0, t);
  if (info.cldbid) id.cldbid = String(info.cldbid);
  if (info.nickname && info.nickname !== id.nickname) {
    id.nickname = info.nickname;
    touchVariant(id.nicknames, info.nickname, t);
  } else if (info.nickname && !id.nicknames[info.nickname]) touchVariant(id.nicknames, info.nickname, t);
  else if (info.nickname) id.nicknames[info.nickname].last = t; // „zuletzt gesehen“ des aktuellen Namens fortschreiben (Aufbewahrung)
  if (info.ip) {
    if (!id.ips[info.ip]) touchVariant(id.ips, info.ip, t); else id.ips[info.ip].last = t;
  }
  if (info.country) id.countries[info.country] = (id.countries[info.country] || 0) + 1;
  if (info.version) id.version = info.version;
  if (info.platform) id.platform = info.platform;
  dirty = true;
  return id;
}

/* ---------- Sitzungen ---------- */

function clientFields(c) {
  return {
    clid: String(c.clid),
    uid: c.uniqueIdentifier || c.uid,
    cldbid: c.databaseId != null ? String(c.databaseId) : null,
    nickname: c.nickname,
    ip: storeIps() ? (c.connectionClientIp || c.ip || '') : '',
    country: c.country || '',
    version: c.version || '',
    platform: c.platform || '',
    cid: c.cid != null ? String(c.cid) : null,
  };
}

function openSession(f, connectedAt) {
  if (!f.uid || open.has(f.clid)) return;
  const t = Date.now();
  const s = { id: crypto.randomUUID(), clid: f.clid, uid: f.uid, cldbid: f.cldbid, nickname: f.nickname, ip: f.ip, country: f.country, version: f.version, platform: f.platform, connectedAt: connectedAt || t, cid: f.cid, moves: 0 };
  open.set(f.clid, s);
  observe(f.uid, f, t);
  dirty = true;
}

async function closeSession(clid, { at = Date.now(), reasonid = null, reasonmsg = '', invoker = '' } = {}) {
  const s = open.get(clid);
  if (!s) return;
  open.delete(clid);
  const durationSec = Math.max(0, Math.round((at - s.connectedAt) / 1000));
  const reason = reasonid === null || reasonid === undefined ? 'unknown' : (REASONS[reasonid] || `reason ${reasonid}`);
  const row = { id: s.id, uid: s.uid, cldbid: s.cldbid, nickname: s.nickname, ip: s.ip, country: s.country, version: s.version, platform: s.platform, connectedAt: s.connectedAt, disconnectedAt: at, durationSec, reasonid, reason, reasonmsg: reasonmsg || '', invoker: invoker || '', lastCid: s.cid, moves: s.moves };
  const id = identities.get(s.uid);
  if (id) {
    id.sessions += 1;
    id.onlineSec += durationSec;
    id.lastSeen = Math.max(id.lastSeen || 0, at);
  }
  dirty = true;
  await appendLine(sessionsFile(at), row);
  if (reasonid === 5 || reasonid === 6) {
    await appendLine(eventsFile(at), { t: at, uid: s.uid, type: reasonid === 6 ? 'ban' : 'kick', nickname: s.nickname, by: invoker || '', msg: reasonmsg || '' });
  }
}

/* ---------- Ereignisse ---------- */

function onConnect(ev) {
  if (!dir) return;
  const c = ev?.client;
  if (!c || Number(c.type) === 1) return;
  const f = clientFields(c);
  const connectedAt = c.lastconnected ? Number(c.lastconnected) * 1000 : Date.now();
  openSession(f, Math.min(connectedAt, Date.now()));
}

function onDisconnect(ev) {
  if (!dir) return;
  const clid = String(ev?.event?.clid ?? ev?.client?.clid ?? '');
  if (!clid) return;
  const e = ev.event || {};
  closeSession(clid, { reasonid: e.reasonid !== undefined ? Number(e.reasonid) : 8, reasonmsg: e.reasonmsg || '', invoker: e.invokername || '' });
}

function onMoved(ev) {
  if (!dir) return;
  const c = ev?.client;
  if (!c) return;
  const clid = String(c.clid);
  const s = open.get(clid);
  const toCid = ev.channel?.cid != null ? String(ev.channel.cid) : null;
  if (!s) {
    if (Number(c.type) !== 1) openSession(clientFields(c), c.lastconnected ? Number(c.lastconnected) * 1000 : Date.now());
    return;
  }
  const from = s.cid;
  s.cid = toCid;
  s.moves += 1;
  dirty = true;
  const invoker = ev.invoker?.nickname || '';
  appendLine(eventsFile(Date.now()), { t: Date.now(), uid: s.uid, type: 'move', nickname: s.nickname, from, to: toCid, toName: ev.channel?.name || '', by: invoker, reasonid: ev.reasonid !== undefined ? Number(ev.reasonid) : null });
}

/** Abgleich mit der Clientliste: verpasste Verbindungen/Trennungen und Nickname-Wechsel nachtragen. */
async function reconcile(initial = false) {
  if (reconciling || !ts3.connected || !dir) return;
  reconciling = true;
  const sid = currentSid;
  try {
    const list = await ts3.get().clientList({ clientType: 0 });
    if (sid !== currentSid) return; // inzwischen auf einen anderen virtuellen Server gewechselt
    const now = Date.now();
    const seen = new Set();
    for (const c of list) {
      const f = clientFields(c);
      if (!f.uid) continue;
      seen.add(f.clid);
      const s = open.get(f.clid);
      if (!s) {
        openSession(f, c.lastconnected ? Number(c.lastconnected) * 1000 : now);
        continue;
      }
      if (s.uid !== f.uid) {
        // clid wurde wiederverwendet: alte Sitzung schließen, neue öffnen
        await closeSession(f.clid, { at: now, reasonid: null });
        openSession(f, c.lastconnected ? Number(c.lastconnected) * 1000 : now);
        continue;
      }
      if (f.nickname && f.nickname !== s.nickname) {
        await appendLine(eventsFile(now), { t: now, uid: s.uid, type: 'nick', from: s.nickname, to: f.nickname });
        s.nickname = f.nickname;
        observe(s.uid, { nickname: f.nickname }, now);
      }
      if (f.ip && f.ip !== s.ip) { s.ip = f.ip; observe(s.uid, { ip: f.ip }, now); }
      if (f.cid && f.cid !== s.cid) s.cid = f.cid;
      if (!s.cldbid && f.cldbid) { s.cldbid = f.cldbid; observe(s.uid, { cldbid: f.cldbid }, now); }
      const id = identities.get(s.uid);
      if (id) { id.lastSeen = now; dirty = true; }
    }
    for (const clid of [...open.keys()]) {
      if (sid !== currentSid) return;
      if (!seen.has(clid)) await closeSession(clid, { at: initial ? (open.get(clid).lastSavedAt || now) : now, reasonid: initial ? null : 8 });
    }
  } catch (e) {
    console.warn('[history] reconcile failed:', e.message);
  } finally {
    reconciling = false;
  }
}

/* ---------- Start / Aufräumen ---------- */

/** Bestand aus der Zeit vor der Trennung je Server (data/history/*) in das Serververzeichnis verschieben. */
function migrateLegacy(target) {
  let names = [];
  try { names = fs.readdirSync(baseDir).filter((f) => LEGACY_FILE.test(f)); } catch { return; }
  if (!names.length) return;
  fs.mkdirSync(target, { recursive: true });
  for (const f of names) {
    const to = path.join(target, f);
    if (fs.existsSync(to)) continue; // nie überschreiben
    fs.renameSync(path.join(baseDir, f), to);
  }
  console.log(`[history] moved ${names.length} existing file(s) to ${target}`);
}

function saveSync() {
  if (!dir) return;
  for (const [file, data] of [[identitiesFile, { savedAt: Date.now(), identities: [...identities.values()] }], [openFile, { savedAt: Date.now(), sessions: [...open.values()] }]]) {
    const tmp = `${file}.${process.pid}.sync.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, file);
  }
  dirty = false;
}

/**
 * Auf den Datenbestand eines anderen virtuellen Servers umschalten (synchron, damit keine
 * Ereignisse des neuen Servers im Bestand des alten landen). Sitzungen des alten Servers bleiben
 * in dessen open.json offen; beim Zurückwechseln gleicht reconcile(true) sie wie nach einem Neustart ab.
 */
function switchServer(sid) {
  if (!sid || sid === currentSid) return;
  try {
    saveSync();
  } catch (e) {
    console.warn('[history] save before server switch failed:', e.message);
  }
  const target = path.join(baseDir, `vs${sid}`);
  fs.mkdirSync(baseDir, { recursive: true });
  try { migrateLegacy(target); } catch (e) { console.warn('[history] migration failed:', e.message); }
  fs.mkdirSync(target, { recursive: true });
  dir = target;
  identitiesFile = path.join(dir, 'identities.json');
  openFile = path.join(dir, 'open.json');
  currentSid = sid;
  const saved = loadJson(identitiesFile, { identities: [] });
  identities = new Map((saved.identities || []).map((i) => [i.uid, { notes: [], ...i }]));
  const savedOpen = loadJson(openFile, { savedAt: 0, sessions: [] });
  // Beim letzten Lauf offene Sitzungen: Endzeitpunkt bestenfalls der letzte Speicherzeitpunkt
  open = new Map((savedOpen.sessions || []).map((s) => [s.clid, { ...s, lastSavedAt: savedOpen.savedAt || s.connectedAt }]));
  dirty = false;
}

export function startHistory() {
  if (started) return;
  started = true;
  fs.mkdirSync(baseDir, { recursive: true });

  ts3.on('vserver', (sid, prev) => {
    switchServer(sid);
    if (prev) setTimeout(() => cleanup({ trigger: 'switch' }).catch((e) => console.warn('[history] cleanup failed:', e.message)), 5000).unref?.();
  });
  if (ts3.sid) switchServer(ts3.sid);
  ts3.on('raw', (name, ev) => {
    if (name === 'clientconnect') onConnect(ev);
    else if (name === 'clientdisconnect') onDisconnect(ev);
    else if (name === 'clientmoved') onMoved(ev);
  });
  ts3.on('status', (s) => {
    if (s.connected) setTimeout(() => reconcile(true), 1500).unref?.();
  });
  if (ts3.connected) setTimeout(() => reconcile(true), 1500).unref?.();
  setInterval(() => reconcile(false), RECONCILE_MS).unref?.();
  setInterval(() => flush(), FLUSH_MS).unref?.();
  setInterval(() => cleanup().catch((e) => console.warn('[history] cleanup failed:', e.message)), 12 * 3600 * 1000).unref?.();
  setTimeout(() => cleanup({ trigger: 'startup' }).catch((e) => console.warn('[history] cleanup failed:', e.message)), 5000).unref?.();
}

export async function stopHistory() {
  await flush();
}

/** Werden Client-IP-Adressen gespeichert? (Einstellung historyStoreIps, Standard: nein) */
export function storeIps() {
  return getSettings().historyStoreIps === true;
}

/**
 * Entfernt alle gespeicherten IP-Adressen (Identitäten, offene Sitzungen, Sitzungsdateien).
 * Läuft bei jedem Aufräumen, solange das Speichern abgeschaltet ist – auch für Altbestände.
 */
async function stripStoredIps() {
  let stripped = 0;
  for (const id of identities.values()) {
    const n = Object.keys(id.ips || {}).length;
    if (n) { id.ips = {}; stripped += n; dirty = true; }
  }
  for (const s of open.values()) {
    if (s.ip) { s.ip = ''; stripped += 1; dirty = true; }
  }
  const files = await fsp.readdir(dir).catch(() => []);
  for (const f of files) {
    if (!/^sessions-\d{4}-\d{2}\.jsonl$/.test(f)) continue;
    const file = path.join(dir, f);
    // Lesen und Schreiben in der appendQueue, damit parallel angehängte Zeilen nicht verloren gehen
    await (appendQueue = appendQueue.then(async () => {
      const text = await fsp.readFile(file, 'utf8').catch(() => '');
      if (!/"ip":"[^"]/.test(text)) return;
      let changed = 0;
      const out = text.split('\n').filter(Boolean).map((line) => {
        try {
          const row = JSON.parse(line);
          if (row.ip) { row.ip = ''; changed += 1; }
          return JSON.stringify(row);
        } catch { return line; }
      });
      if (changed) {
        await writeTextAtomic(file, `${out.join('\n')}\n`);
        stripped += changed;
      }
    }).catch((e) => console.warn('[history] stripping IPs failed:', e.message)));
  }
  if (dirty) await flush();
  return stripped;
}

async function writeTextAtomic(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, text);
  await fsp.rename(tmp, file);
}

export function retentionDays() {
  return Math.max(30, Number(getSettings().historyRetentionDays) || 365);
}

let lastCleanup = null; // Ergebnis des letzten Laufs
let cleanupRunning = null; // laufender Durchlauf (gleichzeitige Aufrufe teilen sich das Ergebnis)

/**
 * Aufbewahrung taggenau durchsetzen: Sitzungen und Ereignisse älter als der Cutoff werden gelöscht
 * (ganze Monatsdateien davor, die Grenzmonatsdatei zeilenweise). Aus den Identitäten fliegen Nicknames
 * und IP-Adressen, die seit dem Cutoff nicht mehr gesehen wurden; Identitäten ohne Kontakt seit dem Cutoff
 * werden ganz gelöscht – außer sie tragen Notizen (manuelle Daten), dann bleiben sie ohne IPs/Alt-Nicknames.
 */
export function cleanup(opts = {}) {
  if (cleanupRunning) return cleanupRunning;
  cleanupRunning = runCleanup(opts).finally(() => { cleanupRunning = null; });
  return cleanupRunning;
}

async function runCleanup({ now = Date.now(), trigger = 'schedule' } = {}) {
  const keepDays = retentionDays();
  const cutoff = now - keepDays * 86400 * 1000;
  const cutMonth = monthKey(cutoff);
  const result = { at: new Date(now).toISOString(), trigger, cutoff: new Date(cutoff).toISOString(), keepDays, removedFiles: 0, removedRows: 0, deletedIdentities: 0, prunedIdentities: 0, prunedVariants: 0 };
  const files = await fsp.readdir(dir).catch(() => []);
  for (const f of files) {
    const m = f.match(/^(sessions|events)-(\d{4}-\d{2})\.jsonl$/);
    if (!m) continue;
    const file = path.join(dir, f);
    if (m[2] < cutMonth) {
      await fsp.rm(file, { force: true });
      result.removedFiles += 1;
    } else if (m[2] === cutMonth) {
      const text = await fsp.readFile(file, 'utf8').catch(() => '');
      const lines = text.split('\n').filter(Boolean);
      const kept = lines.filter((line) => {
        try {
          const row = JSON.parse(line);
          const t = m[1] === 'sessions' ? (row.disconnectedAt ?? row.connectedAt) : row.t;
          return !(Number(t) < cutoff);
        } catch {
          return false; // defekte Zeile entsorgen
        }
      });
      if (kept.length !== lines.length) {
        result.removedRows += lines.length - kept.length;
        // atomar: Temp-Datei + rename; parallel laufende appendLine-Aufrufe warten über appendQueue
        await (appendQueue = appendQueue.then(async () => {
          const tmp = `${file}.${process.pid}.tmp`;
          await fsp.writeFile(tmp, kept.length ? `${kept.join('\n')}\n` : '');
          await fsp.rename(tmp, file);
        }).catch((e) => console.warn('[history] cleanup rewrite failed:', e.message)));
      }
    }
  }
  const onlineUids = new Set([...open.values()].map((s) => s.uid));
  for (const [uid, id] of identities) {
    const hasNotes = (id.notes || []).length > 0;
    const stale = !onlineUids.has(uid) && Number(id.lastSeen || 0) < cutoff;
    if (stale && !hasNotes) {
      identities.delete(uid);
      result.deletedIdentities += 1;
      continue;
    }
    let pruned = 0;
    for (const [name, v] of Object.entries(id.nicknames || {})) {
      if (name !== id.nickname && Number(v?.last || 0) < cutoff) { delete id.nicknames[name]; pruned += 1; }
    }
    for (const [ip, v] of Object.entries(id.ips || {})) {
      if (Number(v?.last || 0) < cutoff) { delete id.ips[ip]; pruned += 1; }
    }
    if (stale) {
      // Identität mit Notizen: bleibt, aber ohne Verbindungsdaten
      pruned += Object.keys(id.ips || {}).length;
      id.ips = {};
      id.countries = {};
    }
    if (pruned) { result.prunedVariants += pruned; result.prunedIdentities += 1; }
  }
  if (result.deletedIdentities || result.prunedIdentities) dirty = true;
  await flush();
  result.strippedIps = storeIps() ? 0 : await stripStoredIps();
  lastCleanup = result;
  return result;
}

export function lastCleanupInfo() {
  return lastCleanup;
}

/* ---------- Abfragen ---------- */

const summarize = (id) => ({
  uid: id.uid,
  cldbid: id.cldbid,
  nickname: id.nickname,
  nicknames: Object.keys(id.nicknames).length,
  ips: Object.keys(id.ips).length,
  lastIp: Object.entries(id.ips).sort((a, b) => b[1].last - a[1].last)[0]?.[0] || '',
  country: Object.entries(id.countries).sort((a, b) => b[1] - a[1])[0]?.[0] || '',
  firstSeen: id.firstSeen,
  lastSeen: id.lastSeen,
  sessions: id.sessions + (isOnline(id.uid) ? 1 : 0),
  onlineSec: id.onlineSec + currentOnlineSec(id.uid),
  online: isOnline(id.uid),
  notes: id.notes?.length || 0,
  platform: id.platform,
});

function isOnline(uid) {
  for (const s of open.values()) if (s.uid === uid) return true;
  return false;
}
function currentOnlineSec(uid) {
  let sum = 0;
  for (const s of open.values()) if (s.uid === uid) sum += Math.max(0, Math.round((Date.now() - s.connectedAt) / 1000));
  return sum;
}

export function listIdentities({ q = '', sort = 'lastSeen', limit = 50, offset = 0, online = false } = {}) {
  let list = [...identities.values()];
  if (q) {
    const needle = q.toLowerCase();
    list = list.filter((id) => id.uid.toLowerCase().includes(needle) || String(id.cldbid || '') === needle || Object.keys(id.nicknames).some((n) => n.toLowerCase().includes(needle)) || Object.keys(id.ips).some((ip) => ip.includes(needle)));
  }
  let rows = list.map(summarize);
  if (online) rows = rows.filter((r) => r.online);
  const key = ['lastSeen', 'firstSeen', 'onlineSec', 'sessions', 'nickname'].includes(sort) ? sort : 'lastSeen';
  rows.sort((a, b) => (key === 'nickname' ? a.nickname.localeCompare(b.nickname, getSettings().language === 'de' ? 'de' : 'en') : (b[key] || 0) - (a[key] || 0)));
  return { total: rows.length, entries: rows.slice(offset, offset + limit) };
}

export async function historySummary() {
  const now = Date.now();
  const dayAgo = now - 86400 * 1000;
  const weekAgo = now - 7 * 86400 * 1000;
  const monthAgo = now - 30 * 86400 * 1000;
  const sessions = (await readJsonl('sessions', monthKey(monthAgo))).filter((s) => s.disconnectedAt >= monthAgo);
  const uniq = (since) => new Set([...sessions.filter((s) => s.disconnectedAt >= since).map((s) => s.uid), ...[...open.values()].map((s) => s.uid)]).size;
  const online = new Map();
  for (const s of sessions) online.set(s.uid, (online.get(s.uid) || 0) + s.durationSec);
  for (const s of open.values()) online.set(s.uid, (online.get(s.uid) || 0) + Math.max(0, Math.round((now - s.connectedAt) / 1000)));
  const top = [...online.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([uid, sec]) => {
    const id = identities.get(uid);
    return { uid, nickname: id?.nickname || uid, onlineSec: sec, online: isOnline(uid), country: id ? Object.entries(id.countries).sort((a, b) => b[1] - a[1])[0]?.[0] || '' : '' };
  });
  const newIdentities = [...identities.values()].filter((i) => i.firstSeen >= weekAgo).length;
  return {
    identities: identities.size,
    onlineNow: new Set([...open.values()].map((s) => s.uid)).size,
    uniqueToday: uniq(dayAgo),
    uniqueWeek: uniq(weekAgo),
    uniqueMonth: uniq(monthAgo),
    sessionsMonth: sessions.length,
    newIdentitiesWeek: newIdentities,
    top,
    retentionDays: retentionDays(),
    storeIps: storeIps(),
    lastCleanup,
  };
}

export async function getProfile(uid) {
  const id = identities.get(uid);
  if (!id) return null;
  const now = Date.now();
  const closed = (await readJsonl('sessions')).filter((s) => s.uid === uid);
  const current = [...open.values()].filter((s) => s.uid === uid).map((s) => ({ ...s, disconnectedAt: null, durationSec: Math.max(0, Math.round((now - s.connectedAt) / 1000)), reason: null, open: true }));
  const sessions = [...current, ...closed.sort((a, b) => b.connectedAt - a.connectedAt)];
  const events = (await readJsonl('events')).filter((e) => e.uid === uid).sort((a, b) => b.t - a.t).slice(0, 300);

  // Onlinezeit je Tag (letzte 30 Tage) und je Stunde in der konfigurierten Zeitzone;
  // Sitzungen werden in Stundenblöcke zerlegt und anteilig zugeordnet.
  const tz = getSettings().timezone || 'Europe/Berlin';
  const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
  const hourFmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hour12: false });
  const daily = new Map();
  const hours = Array(24).fill(0);
  const since = now - 30 * 86400 * 1000;
  const HOUR = 3600 * 1000;
  for (const s of sessions) {
    let a = Math.max(s.connectedAt, since);
    const b = s.disconnectedAt || now;
    while (a < b) {
      const end = Math.min(b, a - (a % HOUR) + HOUR);
      const d = new Date(a);
      const sec = (end - a) / 1000;
      daily.set(dayFmt.format(d), (daily.get(dayFmt.format(d)) || 0) + sec);
      hours[Number(hourFmt.format(d)) % 24] += sec;
      a = end;
    }
  }
  const dailyRows = [];
  for (let i = 29; i >= 0; i--) {
    const day = dayFmt.format(new Date(now - i * 86400 * 1000));
    dailyRows.push({ day, onlineSec: Math.round(daily.get(day) || 0) });
  }

  return {
    identity: {
      ...summarize(id),
      nicknames: Object.entries(id.nicknames).map(([name, v]) => ({ name, ...v })).sort((a, b) => b.last - a.last),
      ips: Object.entries(id.ips).map(([ip, v]) => ({ ip, ...v })).sort((a, b) => b.last - a.last),
      countries: Object.entries(id.countries).map(([code, count]) => ({ code, count })).sort((a, b) => b.count - a.count),
      version: id.version,
      platform: id.platform,
      notes: [...(id.notes || [])].sort((a, b) => b.ts.localeCompare(a.ts)),
    },
    sessions: sessions.slice(0, 200),
    sessionsTotal: sessions.length,
    events,
    daily: dailyRows,
    hours: hours.map((v) => Math.round(v)),
  };
}

/** Zuletzt bekannter Nickname einer UID (für Nachrichten-Posteingang), '' wenn unbekannt. */
export function nicknameForUid(uid) {
  return identities.get(uid)?.nickname || '';
}

export function findIdentityByCldbid(cldbid) {
  for (const id of identities.values()) if (String(id.cldbid) === String(cldbid)) return id;
  return null;
}

export function addNote(uid, { text, author }) {
  const id = identities.get(uid);
  if (!id) return null;
  const note = { id: crypto.randomUUID(), ts: new Date().toISOString(), author, text };
  id.notes = [note, ...(id.notes || [])].slice(0, MAX_NOTES);
  dirty = true;
  return note;
}

export function deleteNote(uid, noteId) {
  const id = identities.get(uid);
  if (!id) return false;
  const before = id.notes?.length || 0;
  id.notes = (id.notes || []).filter((n) => n.id !== noteId);
  dirty = true;
  return id.notes.length !== before;
}

/** Löscht alle gespeicherten Daten zu einer Identität (Datenschutz). Offene Sitzungen bleiben aktiv, werden aber nicht mehr zugeordnet gespeichert. */
export async function deleteIdentity(uid) {
  if (!identities.has(uid)) return false;
  identities.delete(uid);
  for (const [clid, s] of open) if (s.uid === uid) open.delete(clid);
  dirty = true;
  await flush();
  const files = (await fsp.readdir(dir).catch(() => [])).filter((f) => /^(sessions|events)-\d{4}-\d{2}\.jsonl$/.test(f));
  for (const f of files) {
    const p = path.join(dir, f);
    const text = await fsp.readFile(p, 'utf8').catch(() => '');
    const kept = text.split('\n').filter((line) => line && !line.includes(`"uid":${JSON.stringify(uid)}`));
    await writeAtomic(p, null).catch(() => {});
    await fsp.writeFile(p, kept.length ? `${kept.join('\n')}\n` : '');
  }
  return true;
}

/** Für Tests/Diagnose. */
export function historyState() {
  return { identities: identities.size, open: open.size };
}
