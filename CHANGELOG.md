# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.10.0] – 2026-12-11

### Added
- **Sign-in via OpenID Connect** (Authentik, Keycloak, …), optional and configured only via `OIDC_ISSUER`, `OIDC_CLIENT_ID`,
  `OIDC_CLIENT_SECRET` (`OIDC_LABEL`, `OIDC_REDIRECT_URI`, `OIDC_SCOPES`). Authorization code flow with PKCE (S256), `state`
  bound to a cookie and `nonce`; no new dependency. No accounts are created – users link their account once under
  **My account** and then use *Sign in with …* on the sign-in page. Password sign-in, TOTP and passkeys stay unchanged.

## [1.9.0] – 2026-12-03

First release of **TS3wi Rewired** – an independent continuation of
[ts3-Webinterface](https://github.com/dinh1405/ts3-Webinterface) 1.8.0 by Maximilian Barth (MIT), maintained by FlessingLabs.

### Security
- **2FA bypass fixed:** the MFA ticket from `/api/auth/login` was accepted as a session cookie. Sessions now carry `typ: session`,
  purpose-bound tokens are rejected, JWT pinned to HS256.
- **Backup restore:** `extract-zip` (symlink path traversal) replaced by a safe unzip (regular files/folders only, paths inside the
  target, size and count limits); dependency updates via `npm audit fix`.
- **Lock process control** with `TS3WI_LOCK_CONTROL_MODE=none`: no custom shell commands, regardless of config file or wizard.

### Added
- **Virtual server switcher** in the header (switch at runtime, history per server) and **statistics for all servers**.
- **Create and delete virtual servers** from the dashboard (privilege key shown once, never stored; delete only stopped servers).
- **External backup targets:** Google Drive (OAuth device flow, scope `drive.file`) and FTP/FTPS, automatic upload after creation,
  manual upload per entry, retention per target.
- **Snapshot-only schedule** for **all** virtual servers (works without access to the TeamSpeak directory), retention per server.
- **Read-only TeamSpeak directory** for panel setups (AMP, Pterodactyl …): detected from the mount or `TS3_DIR_READONLY`; full
  backups work, restore and TeamSpeak updates are disabled with a hint. All `*.ini` files are backed up.
- Client IP addresses in the history can be switched off (default: off); statistics sample interval via `STATS_SAMPLE_SEC`.

### Fixed
- Switching the virtual server could be undone by the late close event of the previous ServerQuery connection; the switch now
  answers only when the new connection is on the target server.
- Availability in the statistics was 0 % without process control; servers reached via ServerQuery now count as available.
- Docker health check probes the address from `HOST`.

### Changed
- Renamed to **TS3wi Rewired**; installer, self-update and Docker image point to `FlessingLabs/TS3wi-Rewired` /
  `ghcr.io/flessinglabs/ts3wi-rewired`.

## [1.8.0] – 2026-09-09

### Added
- **Header bar** with a **command palette** (Ctrl/⌘ + K: pages, actions, online clients, channels), **status chips**
  (process, ServerQuery, clients online, last backup, update available – each linking to its page) and the theme menu.
  The status block at the bottom of the sidebar is gone.
- **Keyboard shortcuts**: `?` shows an overview, `G` followed by a letter jumps to a page (e.g. `G B` → Backups).
- **Collapsible sidebar** (232 px, or an icon rail with tooltips); the state is remembered per browser.
- **Dashboard tiles with sparklines** of the last hour (clients, bandwidth, ping) and trend chips; new endpoint
  `GET /api/overview` (sparklines, last backup with `backups.view`, update state with `system.view`).
- **Design system** in `web/src/components/ui.tsx`: one semantic tone vocabulary (`success · danger · warning · info · neutral ·
  accent`), `Alert`, `StatusText`, `StatTile` + `Sparkline`, `TabBar` (Radix Tabs: arrow keys, sliding indicator), `Tip` (tooltip),
  `Menu` (dropdown), `Pop` (popover), `SortableTh` (`aria-sort`), `Skeleton`/`PageSkeleton`, `IconButton`, `Field` with error slot;
  tokens `text-2xs`, radii `control`/`chip`/`surface`, surface shadows, chart colours; developer route `/styleguide` (dev build only).
- **Unsaved-changes guard**: leaving Settings, System (watchdog, notifications, auto-update), My account (notifications) or
  Roles & rights with unsaved edits asks first; closing the tab warns too.
- Palette actions open dialogs via URL parameters (`/users?create=1`, `/backups?create=1`, `/?action=restart|start|stop`,
  `/clients?cid=…` highlights the channel).

### Changed
- **Look**: cards with a soft gradient, translucent border and shadow (radius 16), the indigo→violet gradient only on the primary
  button and the active navigation item, page titles at 30 px with a subtle glow, tabular numbers, 150–200 ms motion (off under
  `prefers-reduced-motion`), skeletons instead of spinners while pages load, proper shadows in the light theme.
- Dictionaries are loaded **per language** as separate chunks – the first load is about 90 KB smaller.
- 26 hand-written hint boxes and 40+ loose status colours now use `Alert`/`StatusText`; the tab strips on System, Files, Logs,
  Settings, Clients and Groups use `TabBar`.
- Accessibility: icon-only buttons get an accessible name (`title` becomes `aria-label`), one global `focus-visible` ring,
  low-emphasis text no longer uses `slate-600/700` (contrast in the light theme), tables scroll horizontally on narrow screens
  (Backups → snapshots, Files).
- New frontend dependencies: `@radix-ui/react-tooltip`, `@radix-ui/react-dropdown-menu`, `@radix-ui/react-popover`,
  `@radix-ui/react-tabs`, `cmdk`.
- Tests: `test/server/overview.test.mjs` (sparklines of the last hour, permission gating). 18 files / 64 tests.
- README screenshots retaken with the new interface.


## [1.6.1] – 2026-09-07

### Added
- **Passkeys (WebAuthn/FIDO2)**: register under My account (Windows Hello, Touch ID, Android, security keys, phone via
  QR), rename and remove (password confirmation), up to 10 per account. Sign in **without a password** via
  "Sign in with passkey" (discoverable credentials) or use a passkey **instead of the TOTP code** in the second step.
  Administrators can remove a user's passkeys (Users → fingerprint button). Password and recovery codes remain as
  fallback. Passkeys are bound to the hostname and need HTTPS (or localhost); when the webinterface is opened via an IP
  address or plain http, the buttons are hidden and the account page explains why. Built on `@simplewebauthn`
  (pure JavaScript). Endpoints `/api/auth/passkey/options|verify`, `/api/auth/passkeys/*`, `POST /api/users/:id/passkeys/reset`.
- Tests: full passkey flow with a simulated authenticator (`test/server/fake-authenticator.mjs`): registration,
  discoverable sign-in, replay/clone/unknown-credential rejection, passkey as second factor, removal and admin reset.

## [1.6.0] – 2026-09-07

### Added
- **Two-factor authentication (TOTP)** per user: set up under My account (QR code or key, confirmation code, ten one-time
  recovery codes), sign-in in two steps with a short-lived ticket, replay protection per time window, disable / new recovery
  codes with password + code, administrators can reset a user's second factor (Users → shield button). Works with Aegis,
  Google Authenticator, Bitwarden, 1Password and similar apps. Endpoints `/api/auth/login/mfa`, `/api/auth/totp/*`,
  `POST /api/users/:id/totp/reset`.
- **Notification "update available"**: a daily check (5 minutes after start, then every 24 h) reports new TeamSpeak and
  webinterface versions once per version – independent of the auto-update (`updateAvailable`, on by default).
- `/api/health` reports `status: ok | degraded` (ServerQuery disconnected) and returns 503 with `?strict=1` for monitoring.
- ESLint (flat config) for server, scripts, tests and frontend: `npm run lint`, also in CI and the release workflow.
- Tests: authentication (password policy, sessions after password change, rate limit, complete second-factor flow, health).

### Changed
- **One password policy everywhere** (`server/lib/passwords.js`): at least 10 characters, not the username, no common
  passwords or single repeated characters – in the wizard, user management, invitations, own password change and
  `ts3web reset-admin`. Existing passwords stay valid. The rule is published via `/api/auth/setup-status` for the forms.
- Auto-update: a run in which nothing had to be done is shown as "nothing to do" instead of "successful".

## [1.5.0] – 2026-09-07

### Added
- **Auto-update** (System → Auto-update): schedule (daily/weekly, time, timezone) that updates the TeamSpeak server (pre-update
  backup, version verification, optionally only when no clients are online) and the webinterface (restarts under systemd) –
  in this order, so the process restart comes last. "Run now" with confirmation; last run with a result per component.
  New notification events `autoUpdateDone`, `autoUpdateSkipped` and `selfUpdateDone` (the manual webinterface update now
  notifies before it restarts). Endpoints `GET/PUT /api/system/autoupdate`, `POST /api/system/autoupdate/run-now`.
- **Docker**: image `ghcr.io/dinh1405/ts3-webinterface` (linux/amd64 + arm64, built by the new `docker.yml` workflow on every
  release) and `docker-compose.yml` together with the official `teamspeak:3.13` image – shared TS3 volume (backups, logs, restore),
  query allowlist for the compose network via a compose config, serveradmin password optionally from `.env`. Inside a container
  the webinterface and the TS3 binary are updated by pulling new images; wizard and System show the reason *container*.
- Without `JWT_SECRET` the secret is generated once into `<data dir>/.jwt-secret` – sessions survive restarts (Docker).
- Tests: end-to-end (wizard → login → administration against the simulator), auto-update, translation gate, first frontend unit
  tests (`web/src/**/*.test.ts`); `npm run dev:fake` starts the ServerQuery simulator for manual testing.

### Changed
- The scheduler runs several cron tasks (backup, auto-update) instead of one.
- A TS3 update now requires configured process control up front (`update.noControl`) instead of failing after the backup;
  System → TS3 update explains it.
- Wizard: the allowlist check understands the webinterface's own address and CIDR entries (remote or container query hosts),
  and a TS3 data directory without binary (container volume) is accepted.

## [1.4.2] – 2026-09-07

### Fixed
- Setup wizard: the webinterface's own systemd service (`ts3-webinterface.service`) was listed as a TeamSpeak installation
  candidate (`/usr/bin`, "running"). Only units that actually start `ts3server` are considered now.
- Installer: a fresh install from GitHub failed with `curl: (3) URL using bad/illegal format` and printed the OS version
  ("12 (bookworm)") as "Latest version". Sourcing `/etc/os-release` overwrote the installer's `VERSION` variable; only
  `ID`/`ID_LIKE` are read now. `ts3web update` was not affected (it downloads the package itself).

## [1.4.1] – 2026-09-07

### Fixed
- Backup schedule: the "Include ServerQuery snapshot" switch was reset to off when saving, because the setting was not sent
  with the schedule. Saved schedules now keep it; a route test covers save and read-back.

## [1.4.0] – 2026-09-07

### Added
- **Permission editor** (navigation → Permissions): compare two server groups, channel groups, channels or clients side by side
  (added / removed / changed, differences only, transfer A → B as merge or replace), **copy from …** another object, **export**
  the set permissions as JSON and **import** them with a preview (optionally removing permissions not in the file), and
  **presets**: save the current permission set under a name, apply it to any object (merge/replace), rename, export, delete.
  Replace operations on admin/query groups show a lock-out warning. New endpoints `POST /:kind/:id/remove`,
  `POST /:kind/:id/copy-from`, `/api/permissions/presets`; bulk sets accept up to 1000 entries.
- **Offline messages**: inbox of the query account (read/unread, delete) and compose to any client from the database –
  the recipient does not have to be online. Entry points on the client profile and in the client dialog; unread badge in
  the navigation. New capabilities `messages.view` / `messages.manage` (operators get both by default).
- **Files → All files**: every file of every channel and of the server storage in one searchable, sortable list with
  download, delete and "open in browser"; result cached for 30 s, refresh on demand, truncation and flood errors are reported.
- **Snapshot in ZIP backups**: manual and scheduled backups can include a ServerQuery snapshot (`snapshot.json`,
  channels/groups/permissions). Restoring such a backup stores the snapshot under Snapshots; deploying it stays a separate action.
- ServerQuery simulator moved to `test/fixtures/fakequery.mjs` (module + CLI) with permissions, files, messages and
  snapshots; tests for messages, permission editor, all-files list and snapshot backups.

### Fixed
- The live event stream is closed explicitly when a page is left (pagehide/beforeunload). Browsers could otherwise keep
  old streams open across several full-page navigations and exhaust their per-host connection limit, leaving new
  requests hanging until the tab was closed.

## [1.3.1] – 2026-09-06

Reliability release based on a code review; no new features.

### Added
- **Maintenance lock**: backups, restores, TS3 updates/rollbacks, webinterface updates, TS3 installation and serveradmin reset
  now exclude each other through one central lock (`409 maintenance.busy`). A banner shows every signed-in user what is running
  and who started it; `GET /api/system/maintenance` exposes the state.
- Backups verify the database copy (`PRAGMA integrity_check`) and record the result (`dbIntegrity`) – shown as a badge in the list.
- Client history: retention is enforced to the day, including nicknames, IP addresses and countries in `identities.json`
  (identities with notes keep the notes but lose their connection data). Cleanup runs 5 s after start and every 12 hours;
  **Clean up now** on the history page; the summary reports the last run.
- Test foundation: Vitest + Supertest (`npm test`) with first behaviour tests for the JSON store, roles & rights,
  maintenance lock, backups, update verification and history retention; CI and release workflows run them.
- Notification event **TS3 update not confirmed** (`updateUnverified`).

### Changed
- **Consistent SQLite backups without the `sqlite3` CLI**: the backup uses the `node:sqlite` backup API first (Node.js ≥ 22.16),
  then `sqlite3 .backup`; the plain file copy is only used when the TS3 process is verifiably stopped. With a running server and
  neither method available the backup fails with a clear message instead of silently producing an inconsistent copy.
- **TS3 update/rollback report success only after verification**: the process must run, ServerQuery must reconnect and the
  reported version must match. Otherwise the result is *Verification failed* (`state: unverified | mismatch`) with the reported
  version, an audit entry marked as failed, the new notification and a direct rollback button.
- **Write errors are reported**: `JsonStore` rejects when a file cannot be written and reverts the in-memory state to the last
  saved version; API calls answer `500 errors.storeWrite` instead of pretending success. Audit entries only log the failure.
  The service warns at startup when the data directory is not writable.
- Dialogs are fully keyboard-accessible: focus moves into the dialog, Tab/Shift+Tab stay inside, Escape closes the topmost
  dialog, focus returns to the trigger; `aria-labelledby`/`aria-describedby`, page content is `inert` while a dialog is open.
- Frontend split into per-page chunks (`React.lazy`), Recharts, icons and React vendor code in their own chunks:
  the initial download drops from one 1.2 MB bundle to about 520 KB (index + vendor); charts load only on pages that use them.
- System check shows which SQLite backup method is available (`node:sqlite` / `sqlite3`).

### Fixed
- The "last seen" timestamp of the current nickname was not updated on repeated connections.

## [1.3.0] – 2026-09-06

### Added
- Client profile: server groups can be added and removed directly on the profile page.
- Live profile for clients without recorded history (online or known in the TS3 database): the profile page shows the live data with a note instead of a 404.
- Clicking an online client on the dashboard, in the client list or in a group's member list opens the client profile.
- Statistics: the peak-time heatmap always covers a fixed window (7/30/90 days, default 30) independent of the selected chart range.

### Changed
- Navigation grouped into Overview, Clients, Server and Administration.
- Roles & rights: group headings are sticky and show icon, number of rights and how many are enabled per role.

### Fixed
- Stopping a virtual server from the dashboard failed with "ts is not a function".

## [1.2.0] – 2026-09-05

### Added
- **Update the webinterface from the browser** (System → Webinterface): version check against GitHub releases with release notes,
  update by click (download, SHA-256, `npm ci` in a staging directory, file swap, automatic restart under systemd) and
  automatic rollback if the new version fails to start twice. Data, backups and `.env` are never touched.
- Installer: prefers a system-wide Node.js, sets the SELinux boolean for the nginx proxy, opens the needed ports in ufw/firewalld
  (`--no-firewall` to skip), documented limits (other package managers, old glibc, no systemd, ARM64).
- Screenshots in the README (demo data).

### Changed
- `server/index.js` is now a small bootstrap that starts `server/main.js` and guards self-updates.

## [1.1.0] – 2026-09-05

### Added
- English translation of the interface, server messages and notifications; language is set system-wide and can be overridden per user (My account).
- Browser setup wizard with TeamSpeak detection, control-mode check, ServerQuery test and system check.
- The wizard can install a TeamSpeak 3 server itself (Linux x86_64): download with SHA-256 check, first start with a random serveradmin password, privilege key display, credentials taken over automatically.
- One-line installer (`deploy/install.sh`, English/German) for Debian/Ubuntu and RHEL-compatible systems: Node.js, system user (reuses the TeamSpeak user), release package with SHA-256 check, systemd unit, optional nginx site, setup URL with token. `ts3web` command-line tool (status, logs, update, rollback, setup-token, reset-admin, check, uninstall) and GitHub release packages built by `scripts/build-release.mjs`.
- README in English and German.
- `data/config.json` as configuration layer above `.env` (written by the wizard, editable in Settings → Connection & installation).

### Changed
- Version is reported by `/api/health` and shown in the interface.

## [1.0.0] – 2026-09-05

First complete version: dashboard with start/stop/restart, channel tree with client actions and drag & drop, groups and permission editor,
bans, complaints, file browser and icons, logs, server settings, backups with schedule and restore, statistics, watchdog, notifications
(Discord, Telegram, webhook, e-mail), TS3 update from the interface, invite links, role-based rights, client history with profiles,
light and dark theme.
