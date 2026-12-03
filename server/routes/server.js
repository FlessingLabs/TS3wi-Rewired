import { Router } from 'express';
import { asyncHandler, HttpError } from '../lib/errors.js';
import { requireAuth, requireCap } from '../lib/auth.js';
import { ts3, serializeServer, describeError } from '../lib/ts3.js';
import { controlServer, getProcessStatus, isControlBusy, controlInfo } from '../lib/process.js';
import { audit } from '../lib/audit.js';
import { config, applyConfig } from '../config.js';
import { tr, ts } from '../lib/locale.js';
import * as watchdog from '../lib/watchdog.js';
import { ts3DirAccess } from '../lib/ts3dir.js';

const router = Router();

const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj && obj[k] !== undefined).map((k) => [k, obj[k]]));

router.get('/status', requireAuth, asyncHandler(async (req, res) => {
  const proc = await getProcessStatus();
  const query = ts3.summary();
  let host = null;
  let version = null;
  let servers = [];
  let current = null;
  if (ts3.connected) {
    try {
      const ts = ts3.get();
      const [h, v, list, info] = await Promise.all([ts.hostInfo(), ts.version(), ts.serverList(), ts.serverInfo()]);
      host = pick(h, [
        'instanceUptime', 'hostTimestampUtc', 'virtualserversRunningTotal', 'virtualserversTotalMaxclients',
        'virtualserversTotalClientsOnline', 'virtualserversTotalChannelsOnline', 'connectionBytesSentTotal',
        'connectionBytesReceivedTotal', 'connectionBandwidthSentLastSecondTotal', 'connectionBandwidthReceivedLastSecondTotal',
        'connectionBandwidthSentLastMinuteTotal', 'connectionBandwidthReceivedLastMinuteTotal',
        'connectionFiletransferBytesSentTotal', 'connectionFiletransferBytesReceivedTotal',
      ]);
      version = v ? pick(v, ['version', 'build', 'platform']) : null;
      servers = list.map(serializeServer);
      current = pick(info, [
        'virtualserverId', 'virtualserverName', 'virtualserverPort', 'virtualserverStatus', 'virtualserverUniqueIdentifier',
        'virtualserverClientsonline', 'virtualserverQueryclientsonline', 'virtualserverMaxclients', 'virtualserverReservedSlots',
        'virtualserverChannelsonline', 'virtualserverUptime', 'virtualserverCreated', 'virtualserverTotalPing',
        'virtualserverTotalPacketlossTotal', 'virtualserverTotalBytesUploaded', 'virtualserverTotalBytesDownloaded',
        'connectionBandwidthSentLastSecondTotal', 'connectionBandwidthReceivedLastSecondTotal', 'virtualserverWelcomemessage',
      ]);
    } catch (e) {
      query.lastError = describeError(e);
    }
  }
  res.json({
    process: proc,
    control: controlInfo(),
    query,
    host,
    version,
    servers,
    current,
    busy: isControlBusy(),
    ts3Dir: config.ts3.dir || null,
    ts3DirAccess: ts3DirAccess(),
    watchdog: (() => { const w = watchdog.watchdogState(); return { enabled: w.settings.enabled, suspended: w.settings.suspended, gaveUp: w.gaveUp, active: w.active }; })(),
  });
}));

router.post('/control/:action', requireCap('server.control'), asyncHandler(async (req, res) => {
  const { action } = req.params;
  if (!['start', 'stop', 'restart'].includes(action)) throw new HttpError(400, 'errors.unknownAction');
  if (action !== 'start') ts3.expectDisconnect();
  const result = await watchdog.withHold(() => controlServer(action));
  if (action !== 'stop') ts3.connectSoon(2500);
  // Watchdog: bewusst gestoppt → nicht neu starten; manuell gestartet → wieder überwachen
  if (result.ok) await watchdog.setSuspended(action === 'stop', req.user.username);
  audit(req, `server.${action}`, { ok: result.ok, output: (result.output || '').slice(0, 2000) }, result.ok);
  if (!result.ok) {
    return res.status(500).json({ error: tr(req)('server.actionFailed', { action }), key: 'server.actionFailed', output: result.output, code: result.code });
  }
  res.json({ ok: true, action, output: result.output, durationMs: result.durationMs });
}));

router.get('/virtualservers', requireAuth, asyncHandler(async (req, res) => {
  const ts = ts3.get();
  res.json({ servers: (await ts.serverList()).map(serializeServer) });
}));

/**
 * Auf einen anderen virtuellen Server wechseln: Auswahl dauerhaft speichern (config.json) und die
 * ServerQuery-Verbindung neu aufbauen. Gilt für das ganze Webinterface (eine gemeinsame Verbindung).
 */
router.post('/virtualservers/:sid/use', requireCap('settings.manage'), asyncHandler(async (req, res) => {
  const { sid } = req.params;
  if (!/^\d+$/.test(sid)) throw new HttpError(400, 'errors.invalidServerId');
  const list = await ts3.get().serverList();
  const target = list.find((v) => String(v.id) === sid);
  if (!target) throw new HttpError(404, 'errors.invalidServerId');
  const from = ts3.sid;
  if (from === sid) return res.json({ ok: true, sid, changed: false });
  // applyConfig ruft über den reconfigure-Hook (main.js) ts3.reconfigure() auf
  await applyConfig({ ts3: { query: { serverId: Number(sid), serverPort: Number(target.port) } } });
  // Erst antworten, wenn die neue Verbindung wirklich auf dem Zielserver steht (fl3) – sonst zeigt die
  // Oberfläche zwischenzeitlich einen leeren bzw. den alten Server an.
  const ok = await ts3.waitForServer(sid, 15000);
  audit(req, 'virtualserver.use', { from, to: sid, name: target.name, ok }, ok);
  if (!ok) throw new HttpError(504, 'errors.switchTimeout', { reason: ts3.lastError || '' });
  res.json({ ok: true, sid, changed: true, name: target.name });
}));

/**
 * Neuen virtuellen Server anlegen (fl3). Liefert den einmaligen Admin-Berechtigungsschlüssel (Token) zurück –
 * er wird nirgends gespeichert und nicht protokolliert.
 */
router.post('/virtualservers', requireCap('server.control'), asyncHandler(async (req, res) => {
  const name = String(req.body?.name ?? '').trim();
  const port = req.body?.port === undefined || req.body?.port === '' || req.body?.port === null ? null : Number(req.body.port);
  const slots = req.body?.maxclients === undefined || req.body?.maxclients === '' || req.body?.maxclients === null ? null : Number(req.body.maxclients);
  if (!name || name.length > 80) throw new HttpError(400, 'errors.vsNameInvalid');
  if (port !== null && !(Number.isInteger(port) && port >= 1 && port <= 65535)) throw new HttpError(400, 'errors.vsPortInvalid');
  if (slots !== null && !(Number.isInteger(slots) && slots >= 1 && slots <= 1024)) throw new HttpError(400, 'errors.vsSlotsInvalid');
  const props = { virtualserverName: name };
  if (port !== null) props.virtualserverPort = port;
  if (slots !== null) props.virtualserverMaxclients = slots;
  let created;
  try {
    created = await ts3.get().serverCreate(props);
  } catch (e) {
    audit(req, 'virtualserver.create', { name, port, maxclients: slots, error: describeError(e) }, false);
    throw new HttpError(400, 'errors.vsCreateFailed', { reason: describeError(e) });
  }
  const sid = String(created.server?.id ?? '');
  audit(req, 'virtualserver.create', { sid, name, port: created.server?.port ?? port, maxclients: slots });
  res.json({ ok: true, sid, name, port: created.server?.port ?? port, token: created.token });
}));

/**
 * Virtuellen Server endgültig löschen (fl3). Nur gestoppte Server und nie den gerade ausgewählten –
 * TS3 löscht dabei alle Kanäle, Gruppen, Rechte und Dateien des Servers.
 */
router.delete('/virtualservers/:sid', requireCap('server.control'), asyncHandler(async (req, res) => {
  const { sid } = req.params;
  if (!/^\d+$/.test(sid)) throw new HttpError(400, 'errors.invalidServerId');
  if (String(ts3.sid) === sid) throw new HttpError(409, 'errors.vsDeleteCurrent');
  const list = await ts3.get().serverList();
  const target = list.find((v) => String(v.id) === sid);
  if (!target) throw new HttpError(404, 'errors.invalidServerId');
  if (target.status === 'online') throw new HttpError(409, 'errors.vsDeleteOnline');
  try {
    await ts3.get().serverDelete(sid);
  } catch (e) {
    audit(req, 'virtualserver.delete', { sid, name: target.name, error: describeError(e) }, false);
    throw new HttpError(400, 'errors.vsDeleteFailed', { reason: describeError(e) });
  }
  audit(req, 'virtualserver.delete', { sid, name: target.name, port: target.port });
  res.json({ ok: true, sid });
}));

router.post('/virtualservers/:sid/:action', requireCap('server.control'), asyncHandler(async (req, res) => {
  const { sid, action } = req.params;
  if (!/^\d+$/.test(sid)) throw new HttpError(400, 'errors.invalidServerId');
  const q = ts3.get();
  if (action === 'start') await q.serverStart(sid);
  else if (action === 'stop') await q.serverStop(sid, ts('server.stopReason'));
  else throw new HttpError(400, 'errors.unknownAction');
  audit(req, `virtualserver.${action}`, { sid });
  res.json({ ok: true });
}));

router.get('/events/recent', requireAuth, (req, res) => {
  res.json({ events: ts3.recentEvents.slice(0, 100) });
});

export default router;
