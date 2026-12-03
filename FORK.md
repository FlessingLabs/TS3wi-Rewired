# TS3wi Rewired – Änderungen gegenüber dem Original

Fork von [dinh1405/ts3-Webinterface](https://github.com/dinh1405/ts3-Webinterface) (MIT), Stand 1.8.0.

## Änderungen gegenüber upstream

| Bereich | Änderung |
|---|---|
| Sicherheit | **2FA-Umgehung behoben:** Das MFA-Ticket aus `/api/auth/login` wurde als Sitzungs-Cookie akzeptiert. Sitzungen tragen jetzt `typ: session`, zweckgebundene Token werden abgewiesen; JWT fest auf HS256. |
| Sicherheit | **Backup-Restore:** `extract-zip` (Symlink-Path-Traversal, keine fehlerfreie Version) ersetzt durch `server/lib/safeunzip.js` (yauzl 3): nur reguläre Dateien/Ordner, Pfade im Zielordner, Größen-/Anzahl-Limits. |
| Sicherheit | `npm audit fix` (body-parser, brace-expansion, ip-address, proxy-addr, qs, zod). Offen: minimatch (moderat) über archiver → readdir-glob, nicht über Benutzereingaben erreichbar. |
| Sicherheit | **Sperre der Prozesssteuerung:** `TS3WI_LOCK_CONTROL_MODE=none` erzwingt den Modus unabhängig von Datei/Assistent; eigene Shell-Befehle sind dann unmöglich (ein gekapertes Admin-Konto ist keine Shell). |
| Bedienung | **Server-Wechsler** in der Kopfleiste (Recht `settings.manage`): wechselt den virtuellen Server zur Laufzeit (`POST /api/server/virtualservers/:sid/use`, gespeichert in config.json, Verbindung wird neu aufgebaut). Gilt für das ganze Webinterface. |
| Bedienung | **Verlauf je Server getrennt** (`data/history/vs<sid>/`); der Altbestand wandert beim ersten Start in den Ordner des ausgewählten Servers. |
| Bedienung | **Statistik „Alle Server“**: jede Minute werden die Clients aller virtuellen Server (serverlist) und die Instanzsummen (hostinfo) mitgeschrieben; Sicht wählbar (`/api/stats?scope=all|<sid>`). Ping/Paketverlust/Kanäle gibt es nur für den ausgewählten Server. |
| Betrieb | Messintervall der Statistik per `STATS_SAMPLE_SEC` (5–300 s, Standard 60); Sparklines bleiben minutenweise. |
| Betrieb | Docker-Healthcheck fragt die Adresse aus `HOST` ab (statt fest 127.0.0.1) – mit `HOST=<IP>` und Host-Netz sonst dauerhaft „unhealthy“. |
| Korrektur (fl3) | **Serverwechsel zuverlässig:** Die alte ServerQuery-Verbindung meldete ihr Schließen oft erst, wenn die neue schon stand, und räumte diese wieder ab (kurz „kein Server“, Wechsel scheinbar nicht übernommen). Jetzt zählt nur das Schließen der aktuellen Verbindung; `POST …/use` antwortet erst, wenn die Verbindung auf dem Zielserver steht (sonst 504). |
| Korrektur (fl3) | **Verfügbarkeit in der Statistik:** Ohne Prozesssteuerung (Modus `none`) war der Prozessstatus unbekannt und jeder Messpunkt zählte als „aus“ (0 %, rot). Jetzt gilt der Server als verfügbar, wenn ServerQuery ihn erreicht hat – auch rückwirkend für alte Messpunkte; je Server nach dessen Online-Status. |
| Bedienung (fl3) | **Virtuelle Server anlegen und löschen** im Dashboard (Recht `server.control`): `POST /api/server/virtualservers` (Name, Port optional, Slots) zeigt den Admin-Berechtigungsschlüssel einmalig an (nicht gespeichert, nicht im Audit); `DELETE /api/server/virtualservers/:sid` nur für gestoppte und nicht ausgewählte Server, mit Namensbestätigung. |
| Backup (fl4) | **Externe Backup-Ziele:** Google Drive (OAuth-Gerätefluss, Bereich `drive.file` – das Webinterface sieht nur eigene Dateien; eigener OAuth-Client „Fernseher und Geräte mit begrenzter Eingabe“ nötig) und FTP/FTPS (`basic-ftp`). Backups/Snapshots werden nach dem Erstellen hochgeladen (auch manuell je Eintrag), Aufbewahrung je Ziel und Art; Zugangsdaten nur in `settings.json`, in Oberfläche und Audit maskiert. API: `GET/PUT /api/backups/offsite`, `POST …/offsite/test`, `…/offsite/gdrive/auth`, `POST /api/backups/:id/offsite`. |
| Backup (fl4) | **Zeitplan „nur Snapshot“:** automatische Sicherung per ServerQuery-Snapshot, wenn das Webinterface keinen Zugriff auf den TS3-Ordner hat (z. B. TS in AMP); Aufbewahrung für `snapshot_*_auto`. |
| Backup (fl4) | **TS-Ordner nur lesend** (TS in AMP/Pterodactyl/anderem Container): `:ro`-Einbindung wird erkannt (oder `TS3_DIR_READONLY=true`); komplette Backups gehen (SQLite-Backup auch bei laufendem Schreiber getestet), Restore und TS-Updates gesperrt mit Hinweis. README-Abschnitt „TeamSpeak managed by a panel“. Zeitplan „nur Snapshot“ sichert **alle** virtuellen Server (je eigene Query-Verbindung), Aufbewahrung je Server – lokal und extern. |
| Datenschutz | **IP-Adressen** im Verlauf abschaltbar (`historyStoreIps`, **Standard: aus**); beim Abschalten werden gespeicherte IPs sofort gelöscht. Schalter auf der Verlaufsseite (nur Admins). |

## Empfohlener Betrieb

- Docker-Image aus diesem Fork bauen, nicht `curl … | sudo bash`.
- `TS3WI_LOCK_CONTROL_MODE=none` – Start/Stop bleibt bei AMP bzw. systemd.
- Eigener ServerQuery-Benutzer statt `serveradmin`, Query nur über localhost.
- Hinter nginx mit HTTPS, `TRUST_PROXY=1`, 2FA bzw. Passkeys für alle Admins.
- Mehrere virtuelle Server: über den Server-Wechsler in der Kopfleiste (oder eine Instanz je Server).
