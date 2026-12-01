# game-sauce — Deployment Guide

Deploy game-sauce on your own hardware: Docker (recommended) or bare Node.js.
Works on Windows 11, Linux, and macOS. One service, one SQLite file, no build step.

> **TL;DR (Docker):** install Docker → copy the app folder → `cp env.example .env`
> (set admin password) → `docker compose up -d --build` → open
> `http://<server-ip>:8765` → sign in.

---

## Easier ways to install

- **A download, nothing to install** (Windows, Apple Silicon Mac, Linux, Raspberry Pi): get the file for your system from the project's *Releases* page, unpack it and double-click **Start**. It carries its own Node.js, and your library is kept outside the folder, so updating is just unpacking the new version. It is built by `scripts/build-bundle.mjs` and published by `.github/workflows/release.yml` on each version tag.
- **Desktop app:** an installer that opens game-sauce in its own window, with the server built in or pointed at another one. See [DESKTOP.md](DESKTOP.md).
- **Package managers** (winget, Scoop, Homebrew, Unraid's store): see [PACKAGES.md](PACKAGES.md).
- **Docker, no build:** `install/docker-compose.ghcr.yml` uses the published image.
- **Unraid:** see [UNRAID.md](UNRAID.md): one command adds a template, then it is a click to install.
- **Proxmox:** `install/proxmox-lxc.sh`.

---

## 1. What you're deploying

- **App:** Node 22 + Express + SQLite (`better-sqlite3`)
- **Listens on:** `PORT` (default `8080`), `/api/health` for checks
- **State (must persist):**
  - `data/gamesauce.db` — the catalogue (ROM rows, users, metadata, DAT index)
  - `data/secret.key` — credential encryption key (auto-created unless
    `GAMESAUCE_SECRET_KEY` is set)
  - `storage/` — imported ROM copies, cached covers/media, fetched videos, manuals, uploaded DATs (see 3.4b to put all or part of it on another drive)
- **Your ROM folders are never modified.** Sources are scanned in place
  (path + hashes recorded). Only `Add ROMs` imports copies into `storage/roms`.

---

## 2. Prerequisites

| Need | Windows | Linux / macOS |
|------|---------|---------------|
| Docker (option A) | [Docker Desktop](https://www.docker.com/products/docker-desktop/) (WSL2 backend) | Docker Engine + Compose plugin (`docker compose version` should print a version) |
| Node (option B only) | Node 22+ LTS from nodejs.org | Node 22+ via package manager or nodejs.org |
| Ports | Allow `8080` inbound on the server's firewall if other devices should reach it | Same (`ufw allow 8080` on Ubuntu) |
| Disk | Space for `storage/` if you use Add ROMs imports | Same |

Check:

```bash
docker --version && docker compose version   # option A
node --version                                # option B, want v20+
```

---

## 3. Option A — Docker (recommended)

Use this for "another PC / server". The image builds locally — no registry needed.

### 3.1 Copy the folder

Copy the **whole `game-sauce` folder** to the target machine, **excluding**:

- `node_modules/` (rebuilt in the image)
- `data/` (your dev database — start fresh on the server)
- `storage/` (your dev imports/covers — start fresh)

What **must** be present: `Dockerfile`, `docker-compose.yml`, `package.json`,
`package-lock.json`, `public/`, `src/`, `env.example`, `.dockerignore`.

### 3.2 Configure

```bash
cd game-sauce
cp env.example .env        # Windows (cmd):  copy env.example .env
```

Edit `.env` — minimum:

```dotenv
GAMESAUCE_ADMIN_USER=your-name
GAMESAUCE_ADMIN_PASSWORD=at-least-10-chars-with-a-number-1
```

Recommended for production:

```dotenv
GAMESAUCE_SECRET_KEY=<output of: openssl rand -base64 32>
```

The **Proxmox installer sets this for you** (a random key, written to `/etc/game-sauce.env` and printed once with the admin
password). With Docker or bare Node you set it yourself, **before first use**: the key encrypts the provider and Steam keys
saved in the app, so adding it later (when keys are already saved under the key file) makes those unreadable until they are
entered again. The `.env` file is plain text, so keep it readable only by the service (`chmod 600`), keep it out of the same
backup as the data folder, and keep a copy of the key in a password manager: it cannot be recovered if lost.

Optional providers (all can also be typed into the UI later):

```dotenv
SS_DEV_ID_SHARED=          # shared ScreenScraper dev pair (distributor use)
SS_DEV_PASSWORD_SHARED=
IGDB_CLIENT_ID=            # Twitch app, minutes to create, no approval wait
IGDB_CLIENT_SECRET=
SGDB_API_KEY=              # SteamGridDB art fallback
```

Full variable table is in README "Configuration".

### 3.3 Launch

```bash
docker compose up -d --build
docker compose ps            # want: Up … (healthy) after ~15–30 s
docker compose logs -f game-sauce
```

Open `http://<server-ip>:8765` (or `http://localhost:8765` on the server itself)
and sign in with your admin user.

### 3.4 Scan host ROM folders (read-only)

Your ROMs live on the host; the container sees them through a bind mount.
Add to `docker-compose.yml` under `volumes:`:

```yaml
    volumes:
      - gs-data:/app/data
      - gs-storage:/app/storage
      - /mnt/roms:/roms:ro          # Linux server example
      # - C:/ROMs:/roms:ro          # Windows server example (uncomment instead)
```

Then `docker compose up -d` and in the UI: **Sources → Add folder → Browse** to
`/roms/...`. The `:ro` suffix means the container physically cannot modify your
files even if asked to.

### 3.4b Keeping artwork, videos or ROMs on another drive

game-sauce keeps two folders of its own, and each can be on any drive:

| Folder (setting) | What is in it |
|---|---|
| `data/` (`GAMESAUCE_DATA_DIR`) | the database and `secret.key` (keep this one small, private and backed up) |
| `storage/` (`GAMESAUCE_STORAGE_DIR`) | everything game-sauce stores itself, in subfolders: `roms` (copies made by Add ROMs), `covers` and `media` (cover art and provider pictures), `videos` (the video folder, created when game-sauce first starts and kept apart from the pictures and manuals, unless you choose another one under Tools, Game Videos), `manuals`, `rom-files` (spines, discs, backs and manuals imported for Library games) and `saves` |

Videos have a folder setting of their own (see **The video folder** below). For the other kinds there is one `storage/` setting, but you can still put a single kind on its own drive:

- **Everything on another drive:** point `GAMESAUCE_STORAGE_DIR` at it (`/mnt/media/game-sauce`, `D:\game-sauce-storage`). In Docker, bind-mount that folder to `/app/storage` instead of the `gs-storage` volume.
- **Only one kind on another drive (for example the videos):**
  - *Docker:* add a second bind mount on top of the subfolder, e.g. `- /mnt/big-disk/gs-videos:/app/storage/videos` under `volumes:`.
  - *Proxmox LXC:* add a mount point for the drive and mount it at `<storage>/videos` (`/var/lib/game-sauce/storage/videos` on the standard install).
  - *Bare Node on Linux or macOS:* a symlink, `ln -s /mnt/big-disk/gs-videos storage/videos`.
  - *Bare Node on Windows:* a junction, `mklink /J storage\videos E:\gs-videos`.
- **Moving files that already exist:** stop game-sauce, move the folder (or its contents) to the new place, then set up the mount or link so the old path leads there, and start it again. Make sure the account game-sauce runs as can write to the new drive (on Linux, `chown` it).
- **Backups:** the built-in backup holds the database, the key and saves. It does not hold videos or the rest of `storage/`. Back those up yourself.

You can also avoid copying files at all:

- **Library ROMs** can be scanned in place from any drive (Sources), so they are never copied into `storage/`.
- **Game asset folders** (Settings, Library tools, Game assets) are where you bring pictures, manuals and videos from. Only matched files that your games need are taken: an import is **not** a copy of the whole folder.

**The video folder.** Every video game-sauce adds, downloaded or from your own pack, is kept in one folder: `storage/videos` unless an admin chooses another under **Tools, Game Videos**.

- **Another folder:** create it, make sure the account game-sauce runs as can add files to it, then choose it by its full path. In Docker or Unraid it must be mounted into the container (writable), and in a Proxmox LXC added as a mount point; give the path as game-sauce sees it. It has to be separate from your game asset folders and the database folder.
- **Moving it:** under Tools, Game Videos, press **Move videos to another location**. First connect the new drive to the server (or container) with an empty folder game-sauce may add and remove files in; the app checks that but cannot connect a drive. The videos are copied and checked while the old ones keep playing, and the old copies stay until you remove them.
- **If you moved the folder yourself,** or its drive now has another path, use **Did you move this folder yourself, or reconnect its drive under another name?** on the same card. Keep everything inside the folder as it is: renaming or rearranging files stops them being found.
- **If its drive or share is away,** nothing is downloaded or added, and no record is removed. The folder carries a note file, `GAME-SAUCE VIDEOS - DO NOT DELETE.txt`, which also identifies it: an empty folder left behind by a drive that is not mounted does not count. Keep the file. No folder holding that note is searched for videos or pictures to import, and a Move removes nothing from one, even when it is reached by another path (the same share mounted twice, say).
- **Move and Copy:** Copy needs read access to the source folder. Move also needs permission to remove files from it, so a folder mounted read-only can only be copied from. A move within one drive usually needs no extra room; across drives or mounts each video is copied, checked, then removed from the source.
- **Disk space:** importing game assets, adding videos and moving the video folder need the space they will use, plus 10% of it, to be free. They stop before using up that 10%.
- **Videos from earlier versions** that were linked keep playing while their files are there. Bring them in with **Move linked videos in** or **Copy linked videos in**.

### 3.4a Use the prebuilt image (no building on the server)

Each release publishes an image to GitHub's registry, so the server does not need
the source or a build step. Create a folder with just a `docker-compose.yml` and a `.env`
(copy `env.example`), and replace the `build:` line of the service with:

```yaml
    image: ghcr.io/gamesauce-dev/game-sauce:latest
```

Then `docker compose pull && docker compose up -d`. To update later, run the same two
commands. `latest` is the newest release. (`:main` is rebuilt on every change to the `main`
branch and is not released: use it only for testing.) Pin a version instead of `latest` (for example `:v0.2.0`) if you want updates to
be deliberate. The image is multi-architecture: `linux/amd64` (typical PCs, servers and Proxmox VMs) and
`linux/arm64` (Raspberry Pi 4/5, Apple-silicon and other ARM servers); Docker picks the right one
automatically. The ARM build is produced by CI but has had little testing on real ARM hardware, so
please report anything odd.

#### Already have a Docker LXC or VM (arr-stack style)?

Use the ready-made compose file; it needs no source and no build:

```bash
mkdir -p ~/game-sauce && cd ~/game-sauce
curl -fsSLo docker-compose.yml https://raw.githubusercontent.com/gamesauce-dev/game-sauce/main/install/docker-compose.ghcr.yml
nano docker-compose.yml        # set GAMESAUCE_ADMIN_PASSWORD (10+ characters, with a number)
docker compose up -d           # then open http://<host-ip>:8765
```

To scan ROMs, bind-mount the folder read-only (uncomment the `/mnt/roms:/roms:ro` line); the
path on the left must already exist inside that LXC/VM. Update with
`docker compose pull && docker compose up -d`.

### 3.5a Running on Proxmox

- **Use a VM (simplest).** A small Debian or Ubuntu VM with Docker Engine behaves like any
  Linux server, so every step above works unchanged. Avoid installing Docker on the Proxmox
  host itself.
- **LXC works with options.** In the container's *Options → Features*, enable **nesting**
  (and **keyctl**). Without them Docker commonly fails with cgroup or permission errors.
  Unprivileged LXCs are the most fragile; a privileged one is easier but less isolated.
- **One-command install (no Docker, recommended on Proxmox).** Read the script first if you like. On the Proxmox node, as root:
  `bash -c "$(curl -fsSL https://raw.githubusercontent.com/gamesauce-dev/game-sauce/main/install/proxmox-lxc.sh)"`
  creates an unprivileged Debian 12 container, installs Node 22, generates an admin password
  and runs game-sauce as a systemd service. Options (CTID, RAM, DISK, STORAGE, BRIDGE, APP_PORT,
  ROMS) are listed at the top of the script. Update later with `pct exec <id> -- /usr/local/bin/game-sauce-update`.
- **ROM folders.** The guest can only mount paths it can see. Share the ROM folder into the
  VM or container (NFS/SMB mount, or a Proxmox bind mount for LXC), then map that path in the
  `volumes:` block of `docker-compose.yml` as read-only (see 3.4).
- **Persistence.** Keep the `gs-data` and `gs-storage` Docker volumes (or the folders you
  bind-mount in their place) inside the guest's backed-up disk — they hold the database and
  imported files.

### 3.5 Updating later

```bash
# copy the new code over (same exclusions), then:
docker compose up -d --build
```

Data survives in the named volumes `gs-data` / `gs-storage`.

### 3.5b Updating by itself (optional)

game-sauce **tells** you when a newer release is out (the admins get a notice in Messages and in the top bar, once per version) but it does not install updates on its own: a program that downloads and runs new code by itself is more risk than most households want. If you would like it to happen without you, the tool that runs game-sauce can do it:

- **Docker with the prebuilt image** (`image: ghcr.io/gamesauce-dev/game-sauce:latest`, see 3.4a). Use a tool that pulls new images and restarts the container, such as [Watchtower](https://containrrr.dev/watchtower/). Added to the same `docker-compose.yml`, limited to game-sauce and checking once a day:

  ```yaml
    watchtower:
      image: containrrr/watchtower
      restart: unless-stopped
      volumes:
        - /var/run/docker.sock:/var/run/docker.sock
      command: --cleanup --interval 86400 game-sauce
  ```

  Such a tool is given control of Docker, so read its page first (check that it is still maintained and which fork you want). If you would rather decide when to update, pin a version (`:v0.11.0`) instead of `latest`.
- **Unraid:** install the **Auto Update Applications** plugin from Community Applications and switch auto update on for the game-sauce container. Or press **apply update** yourself when the notice appears.
- **Proxmox LXC (one-command install):** the container already has `game-sauce-update`. To run it weekly, put this line in `/etc/cron.d/game-sauce-update` inside the container (it runs Sundays at 04:30; the service restarts, so choose a quiet hour):

  ```
  30 4 * * 0 root /usr/local/bin/game-sauce-update >> /var/log/game-sauce-update.log 2>&1
  ```
- **Bare Node from a git checkout:** the same idea: a scheduled `git pull --ff-only`, `npm ci --omit=dev` and a restart of the service.
- **The desktop app and the portable download** are updated by hand for now: download the new installer (or archive) from the release page. Your library is kept.

Before you let anything update by itself, turn on a **scheduled backup** (Settings, Backups), and skim the release notes now and then: a new version can change how something works, and an update you did not choose is easy to miss.

### 3.6 Stop / wipe

```bash
docker compose down        # stop; data survives
docker compose down -v     # DANGER: deletes the library index + storage too
```

### 3.7 Troubleshooting

- `docker compose logs game-sauce` tells you why (bad env value, port in use, out of disk).
  Common fix: `docker compose down && docker compose up -d --build`.
- Port already in use: set `HOST_PORT=8087` in `.env` (default 8765) and open that port.
- Login fails after moving `.env`: the admin is created **once** on first boot.
  Changing the password in `.env` later does nothing — change it in
  Account, or delete the `gs-data` volume to start over.
- Slow first scan: rescans are incremental (only new/changed files are hashed).
- Behind HTTPS reverse proxy (Caddy/Nginx/Traefik): also set
  `GAMESAUCE_COOKIE_SECURE=1` + `GAMESAUCE_TRUST_PROXY=1` and forward
  `X-Forwarded-Proto`.

---

## 4. Option B — bare Node (no Docker)

Good for a personal Windows 11 box where Docker feels heavy.

**Windows (PowerShell):**

```powershell
node --version            # want v20+
cd game-sauce
npm ci --omit=dev
$env:GAMESAUCE_ADMIN_USER="your-name"
$env:GAMESAUCE_ADMIN_PASSWORD="at-least-10-chars-with-a-number-1"
npm start                 # http://127.0.0.1:8080
```

**Linux / macOS:**

```bash
node --version
cd game-sauce
npm ci --omit=dev
export GAMESAUCE_ADMIN_USER=your-name
export GAMESAUCE_ADMIN_PASSWORD=at-least-10-chars-with-a-number-1
npm start
```

Persistent env vars: put them in `.env` (loaded automatically), a systemd unit,
Task Scheduler, or launchd — see README. To run on boot: Windows → Task Scheduler
or NSSM; Linux → a systemd unit; macOS → launchd.

---

## 5. Backup

### 5.1 Built-in backups (Settings → Backups, admin only)

- **Download a backup now:** one `.tar.gz` straight to your browser.
- **Scheduled backups:** pick off / 6 h / 12 h / daily / weekly, how many to keep, and a folder on
  the server (default `data/backups`; `GAMESAUCE_BACKUP_DIR` changes the default). Point it at a NAS
  mount or a second disk, because a backup beside the database does not survive losing the disk.
- **What is inside:** a consistent copy of the database (taken safely while the app runs), the
  encryption key `secret.key`, every player's save states, and a `manifest.json`.
- **What is not:** imported ROMs (`storage/roms`), covers and media. Back up `storage/` separately if you
  use Add ROMs imports; scanned folders are never touched. Covers can be re-fetched.
- **Handle with care:** it holds password hashes and the key that protects your provider credentials.
  If you set `GAMESAUCE_SECRET_KEY`, the key is *not* in the archive. Keep that value somewhere safe.

### 5.2 Restoring

**In the app (Settings → Backups → Restore from a backup, admin only):**

1. Click **Restore…** next to a backup in the server list, or upload a backup file and click **Check this backup**. It is unpacked into a holding area and
   verified (archive, manifest, database integrity, schema version, an admin account exists).
   You see what is inside next to what is on the server now. **Nothing changes yet.**
2. Type `RESTORE` and confirm. A **safety backup** of the current data is saved to the backup
   folder first.
3. The server exits and starts again; before the database opens, the swap happens. The data being
   replaced is moved to `data/pre-restore-<time>/` (database, key and saves), not deleted. If the
   swap fails part-way the previous files are put back.
4. Everyone signs in again (sessions are not restored).

The restart needs a supervisor that starts the process again: **systemd** (the Proxmox installer
sets this up, with `Restart=on-failure`), **Docker** (`restart: unless-stopped`), or
`GAMESAUCE_RESTART=exit` under another supervisor. With none of these the page tells you to restart
game-sauce yourself to finish. A pending restore is applied on the next start either way.
Backups from a newer game-sauce than the server are refused; older ones are upgraded on start.
`GAMESAUCE_MAX_RESTORE` (default 2 GB) caps the upload.

To undo a restore, stop game-sauce and copy the files from `data/pre-restore-<time>/` back (or
restore the safety backup the same way).

**By hand** (if the app will not start): stop game-sauce first, so nothing writes while you replace files.

```bash
# 1. Unpack somewhere temporary and look at manifest.json
mkdir /tmp/gs-restore && tar -xzf game-sauce-backup-XXXX.tar.gz -C /tmp/gs-restore
cat /tmp/gs-restore/manifest.json

# 2. Native / Proxmox LXC install (data in /var/lib/game-sauce):
systemctl stop game-sauce
mv /var/lib/game-sauce/data /var/lib/game-sauce/data.old
mkdir -p /var/lib/game-sauce/data /var/lib/game-sauce/storage/saves
cp /tmp/gs-restore/gamesauce.db /tmp/gs-restore/secret.key /var/lib/game-sauce/data/
cp -r /tmp/gs-restore/saves/. /var/lib/game-sauce/storage/saves/ 2>/dev/null || true
chown -R gamesauce:gamesauce /var/lib/game-sauce
systemctl start game-sauce
```

For Docker, do the same with the `gs-data` and `gs-storage` volumes (stop the container, copy
`gamesauce.db` and `secret.key` into the data volume, and the `saves/` folder into the storage
volume, then start it). A backup from an *older* version is upgraded automatically on start; one from a
*newer* version than the app cannot be used, so update the app first.

Everyone has to sign in again after a restore (sessions are not part of a backup).

### 5.3 Copying the folders yourself

Back up these two things and you can rebuild everything else:

1. `data/` — `gamesauce.db` (+ `secret.key` if you didn't set `GAMESAUCE_SECRET_KEY`)
2. `storage/` — only if you used Add ROMs imports (in-place sources don't need it)

```bash
# Docker volumes:
docker compose stop
docker run --rm -v gs-data:/d -v "$PWD/backup:/b" alpine tar czf /b/gs-data.tar.gz -C /d .
docker run --rm -v gs-storage:/s -v "$PWD/backup:/b" alpine tar czf /b/gs-storage.tar.gz -C /s .
docker compose start
```

---

## 6. Security checklist (do before exposing beyond your LAN)

game-sauce is meant for a personal or household library. The safest setup is to keep it on your home
network and reach it from outside through a **VPN** (WireGuard, Tailscale and similar) instead of
forwarding a port to the internet. It is not designed to be a public site.

- [ ] Strong unique admin password (min 10 chars, letter + number enforced)
- [ ] `GAMESAUCE_SECRET_KEY` set to a random 32-byte value
- [ ] HTTPS via reverse proxy + `GAMESAUCE_COOKIE_SECURE=1`
- [ ] Bind mounts to ROM folders use `:ro`
- [ ] `data/` backups are private (they hold password/token hashes)
- [ ] Non-admin users created per person (Settings → User accounts); never share the admin
- [ ] Behind a reverse proxy: set `GAMESAUCE_TRUST_PROXY=1` (and `GAMESAUCE_ALLOWED_ORIGINS=https://your.address` if changes are refused with "Blocked: this request came from a different address")
- [ ] Check **Settings → System health** after install and after changes: it flags a nearly full disk, an unplugged source folder, and missing or failed backups
- [ ] Leave **Let members download ROM files** off unless you really want members to copy files
- [ ] Forgotten password? Settings → User accounts → **Reset password** (the user is signed out everywhere)

### 6.1 Reaching it from outside with Tailscale

[Tailscale](https://tailscale.com/) is an easy VPN: your devices join one private network (a "tailnet"), and
game-sauce stays closed to the internet.

1. Install Tailscale on the machine that runs game-sauce (or on another always-on device on the same network,
   see the note below) and on each phone or PC that needs access. Sign in with the same account.
2. **Turn off key expiry for the server** (admin console, Machines, the server's menu, Disable key expiry).
   Otherwise it drops off the tailnet every few months and nobody can reach it until someone signs in again.
3. Open game-sauce at `http://<server's tailnet name or 100.x address>:8765`. The traffic is already encrypted by
   Tailscale, so plain `http` is fine here and you do **not** need the cookie or proxy settings.
4. **Do not use Tailscale Funnel** for game-sauce: Funnel puts a service on the public internet, which is what
   this setup avoids.
5. Family and friends: invite them to your tailnet, or share just the server with them (Machines, Share) so
   they see nothing else of yours. Each person still needs their own game-sauce account.

**Optional: a nice https address.** On the server run `tailscale serve --bg 8765`: it gives
`https://<name>.<tailnet>.ts.net` and keeps it private to the tailnet. Because that is a proxy, also set
`GAMESAUCE_TRUST_PROXY=1`, `GAMESAUCE_COOKIE_SECURE=1` and
`GAMESAUCE_ALLOWED_ORIGINS=https://<name>.<tailnet>.ts.net` (see section 7), or changes will be refused with
"Blocked: this request came from a different address".

**Proxmox LXC.** A container has no network tunnel device by default, so Tailscale will not start inside it. Either
give the container the device (on the Proxmox host add `lxc.cgroup2.devices.allow: c 10:200 rwm` and
`lxc.mount.entry: /dev/net/tun dev/net/tun none bind,create=file` to `/etc/pve/lxc/<id>.conf`, then restart it), or run
Tailscale on another always-on device and advertise your home network from it.

**NAS (UGREEN, Unraid, Synology).** Use the NAS's own Tailscale app or the official `tailscale/tailscale`
container, then reach game-sauce by the NAS's tailnet address.

*These steps follow Tailscale's own documentation; they have not been tested on every setup here.*

---

## 7. Configuration reference

See README "Configuration" for the full env table (`PORT`, `HOST`,
`GAMESAUCE_DATA_DIR`, `GAMESAUCE_STORAGE_DIR`, `GAMESAUCE_SECRET_KEY`,
`SS_*`, `IGDB_*`, `SGDB_API_KEY`, `EMUMOVIES_*`, `GAMESAUCE_MAX_DAT`, proxy flags).
