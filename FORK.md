# Fork flessinglabs/ts3-webinterface

Fork von [dinh1405/ts3-Webinterface](https://github.com/dinh1405/ts3-Webinterface) (MIT), Stand 1.8.0.

## Änderungen gegenüber upstream

| Bereich | Änderung |
|---|---|
| Sicherheit | **2FA-Umgehung behoben:** Das MFA-Ticket aus `/api/auth/login` wurde als Sitzungs-Cookie akzeptiert. Sitzungen tragen jetzt `typ: session`, zweckgebundene Token werden abgewiesen; JWT fest auf HS256. |
| Sicherheit | **Backup-Restore:** `extract-zip` (Symlink-Path-Traversal, keine fehlerfreie Version) ersetzt durch `server/lib/safeunzip.js` (yauzl 3): nur reguläre Dateien/Ordner, Pfade im Zielordner, Größen-/Anzahl-Limits. |
| Sicherheit | `npm audit fix` (body-parser, brace-expansion, ip-address, proxy-addr, qs, zod). Offen: minimatch (moderat) über archiver → readdir-glob, nicht über Benutzereingaben erreichbar. |
| Sicherheit | **Sperre der Prozesssteuerung:** `TS3WI_LOCK_CONTROL_MODE=none` erzwingt den Modus unabhängig von Datei/Assistent; eigene Shell-Befehle sind dann unmöglich (ein gekapertes Admin-Konto ist keine Shell). |
| Datenschutz | **IP-Adressen** im Verlauf abschaltbar (`historyStoreIps`, **Standard: aus**); beim Abschalten werden gespeicherte IPs sofort gelöscht. Schalter auf der Verlaufsseite (nur Admins). |

## Empfohlener Betrieb

- Docker-Image aus diesem Fork bauen, nicht `curl … | sudo bash`.
- `TS3WI_LOCK_CONTROL_MODE=none` – Start/Stop bleibt bei AMP bzw. systemd.
- Eigener ServerQuery-Benutzer statt `serveradmin`, Query nur über localhost.
- Hinter nginx mit HTTPS, `TRUST_PROXY=1`, 2FA bzw. Passkeys für alle Admins.
- Eine Instanz je virtuellem Server (`TS3_SERVER_PORT` bzw. `TS3_SERVER_ID`).
