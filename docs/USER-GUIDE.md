# game-sauce — User Guide

game-sauce is your self-hosted ROM library. It catalogues ROMs where they already live, fetches
covers and details, verifies dumps against No-Intro/Redump DATs, lets you play many older games
in the browser, and lets you download files back out. It is made for a personal or household
library: one admin, plus accounts for the people they trust. This guide covers everyday use. Server
setup lives in [DEPLOYMENT.md](DEPLOYMENT.md).

**Contents:** [Concepts](#1-concepts-read-this-once) · [First run](#2-first-run) ·
[Library](#3-library) · [Game details](#4-game-details) · [Playing in the browser](#5-playing-in-the-browser) ·
[Sources](#6-sources-watch-folders-in-place) · [Add ROMs](#7-add-roms-import-copies) ·
[Metadata](#8-metadata-and-covers) · [MAME](#9-mame) · [DAT files](#10-dat-verification-offline) ·
[Collections](#11-collections-favourites-hidden) · [Emulators](#12-emulators) ·
[Settings](#13-settings) · [Language](#language) · [Backups and restore](#14-backups-and-restore-admin) ·
[Signing in](#15-signing-in-and-security) · [Controller](#16-using-a-controller) · [Tips](#17-tips-and-limits)

---

## 1. Concepts (read this once)

| Term | Meaning |
|------|---------|
| **Source** | A folder game-sauce watches *in place*. Files stay exactly where they are; a scan records path, size, date and hashes, then fetches metadata. Best for a big collection you already organise. |
| **Add ROMs** | Imports a *copy* into game-sauce (`storage/roms/…`). Your original stays put. Best for one-off additions. |
| **Platform** | Every source is tied to one platform (you pick it; there is no guessing). |
| **Missing** | A file that could not be reached at the last scan (for example an unplugged drive). It is flagged, never deleted, and clears itself on the next scan that finds it. |
| **No source** (orphan) | A game scanned from one of your folders that has lost its source (the source was removed with "keep ROMs", or the game was locked when its source was removed). Add the folder as a source again and scan: the game is reconnected. Purge what is left: this removes the entries, never the game files in your folders. Games added through Add ROMs are not orphans. |
| **Locked** | A game marked Keep (padlock). It cannot be deleted until you unlock it. Admins can lock and unlock in bulk. |
| **Needs match** | A ROM no provider has ever matched: your manual-identify worklist. |
| **DAT** | A No-Intro / Redump catalogue of known-good dumps, used to verify ROMs locally. |

Deleting a ROM from the library **never deletes your file** unless you explicitly tick
delete-from-disk. Imported copies in `storage/roms` are removed together with their row.

---

## 2. First run

1. Sign in with the admin account. It is created on first start from `GAMESAUCE_ADMIN_USER` /
   `GAMESAUCE_ADMIN_PASSWORD`, or the installer shows you a generated password. Change the
   password under **⚙ → Change password**.
2. **Sources → Add a folder.** Browse to your ROM folder, pick the **platform** it holds, and add it.
   The scan shows a live progress bar. New games are enriched with metadata as they arrive.
3. Open the **Library**. Covers appear as metadata is fetched.
*(A new admin is walked through steps 4 and 5 by the welcome tour the first time they sign in; **⚙ → My account → Welcome tour** runs it again.)*

4. **⚙ → System setup → Metadata providers:** press **Download database** on the **LaunchBox** card (free, no key, about 110 MB, a minute or two). It is the best first step: it matches by exact name and works offline afterwards. Then add a TheGamesDB key and/or IGDB credentials for better matches
   (ScreenScraper needs developer credentials you request on its forum).
5. Press **Fetch metadata** in the Library and let it run; it works through everything in one go.
6. Set up **backups** (⚙ → Backups) before you do much else. See [section 14](#14-backups-and-restore-admin).

---

## 3. Library

The Library in the Modern look (Classic has the same features with a sidebar):

![The Library](screenshots/library.webp)

The Home page, with the ticker, Continue playing and Recently added:

![Home](screenshots/home.png)

Pick a family, then one or more platforms; the heading names them:

![One platform selected](screenshots/platform.png)

Admins can find locked games, select them all and unlock them in one go:

![Locked games](screenshots/locked.png)

- **Sidebar:** your name, settings (⚙) and sign out (⏻) sit under the logo. Below are Library,
  Collections, Sources, Add ROMs and Emulators, then every platform with a count, grouped by
  family. Click a platform to filter; it stays selected when you refresh the page.
- **Home page rows:** **Continue playing** (games *you* played in the browser, newest first) and
  **Recently added**. They appear when no filters are active, each in its own neon box: your
  recent games and the newest additions, as many as fit on one line, with no scroll bar. The boxes sit side by
  side on wide screens and stack on narrower ones, with a white divider before the main grid. Click a
  box's heading (▾) to collapse it; the choice is remembered in your browser. On short windows (under
  about 860px high) they start collapsed so the grid keeps its room.
- **Search** matches title, developer, publisher and genre. The **★ Favourites**, **○ Hidden**,
  **▢ No cover**, **⛁ No source**, **🔒 Locked** (admin), **○ Needs match** and **☐ Select** pills sit on the same line as the search box and
  filter the grid. **☐ Select** turns on multi-select. **↺ Reset** (it appears while something is filtering) clears the
  search, the platform choice and every filter in one press; sort order and tile size are kept.
- **Choosing a platform** in the sidebar shows its full name as a heading above the tiles, with
  **✕ All platforms** to go back.
- **Selecting:** **Select all** selects every game matching the current filters (not only the tiles
  on screen). Then add them to a collection or delete them. Check the count before you delete.
- **Tiles** show the cover (or initials), a platform badge and a ▶ button on playable games.
  The grid loads more tiles as you scroll. **Density** switches comfortable / compact.
- **Refreshing the page** keeps your place: section, platform, search, filters, sort and the open
  Settings tile. A fresh sign-in always starts at the Library home.
- **Screen sizes:** the interface scales with the window, from 1080p to 4K.

---

## 4. Game details

Click any tile.

![Game details, pinned beside the games](screenshots/detail.webp)

- **‹ 3 / 24 ›** at the top steps to the previous or next game without closing the panel (the
  **←** and **→** keys do the same). It walks the list you opened the game from: the library grid,
  the Recently added or Continue playing row, or a collection.
- **Collection split across drives?** On the Sources page, **＋ Add another folder** on a source adds a second (or third) folder to it: same name, same platform. If one drive is unplugged, its games stay put and the scan tells you which folder it could not read.
- **Pin the details window.** The pin button beside the ✕ keeps a game's details open beside the grid; click another game and it switches. Unpin it to go back to the window that closes when you click away.
- **Actions:** **Download** (hidden for members unless the admin allows it), **▶ Play in browser** (where supported), **Favourite**, **＋ Collection**,
  **Hide**, **Refresh metadata**, **Upload cover**, **Delete**. **Only an admin edits a game's details**: members do not see
  Refresh metadata, Upload cover, Identify this game or the edit form, and the server refuses those changes from them.
  **Only an admin deletes games or adds ROMs**: members have no Delete button, and the server refuses a delete or an upload
  from them. Members keep their own favourites, collections and Hide, which changes only their own view.
- **Browser play: on/off** switches the Play button for this game only. A dot (•) means you have
  overridden the default. This is how you turn off a game that will not start, or turn on one that
  was hidden by the MAME year cut-off.
- **Upload cover** lets you use your own image (JPEG, PNG or WebP, up to 8 MB). The file is checked
  by its content, not its name. Your cover is kept when metadata is refreshed. **↺ Auto cover**
  removes it and goes back to automatic covers.
- **My saves** lists your save states and in-game saves for this game, with a delete button each.
- **Identify this game** searches a provider by title so you can pick the right match and apply
  its cover and details. The ★ in the provider drop-down sets your default provider.
- The detail section lists platform, source, year, developer, hashes, file path, DAT check and more.

---

## 5. Playing in the browser

Games on platforms that need no BIOS (many consoles from the 8-bit and 16-bit eras) have a ▶
button. It runs the game in your browser using [EmulatorJS](https://emulatorjs.org/), loaded from
its CDN while you play; the ROM never leaves your server except to your own browser. Because that is
code from another website, it runs in a sealed frame: it cannot use your sign-in or reach the rest of
game-sauce. It is handed the one game you are playing and hands back that game's saves. Never type your
password into anything shown inside the game window.

- The player opens full-screen. **✕** closes it. Gamepads work (press a button once inside the frame).
- **Saves are per user and stored on the server.** Use the player's *Save state* button, and
  *Load state* to pick from your saved states (with screenshots). In-game saves (such as RPG save
  slots) are stored automatically about every 30 seconds when they change and are restored when you
  start the game again.
- If a state was made with a different EmulatorJS version you get a ⚠ warning before loading it,
  because it may not restore. Use **Load anyway** to try.
- Platforms that need a BIOS (PlayStation, Saturn, Dreamcast and similar) are not offered. Use a
  desktop emulator from the **Emulators** guide for those.

---

## 6. Sources (watch folders in place)

**Sources → Add a folder:**

1. **Path:** type it or **Browse…**.
2. **Name (optional):** a label only.
3. **Platform:** required. It tells game-sauce what every file in the folder is.
4. **Recursive:** scan subfolders too (on by default).
5. **Add and scan:** a progress bar shows the phase (finding files, importing, fetching metadata),
   a counter such as `312 / 886`, the added / unchanged / failed counts and the current file. If
   you refresh the page during a scan the bar comes back.

Each source card shows its ROM count, size, missing count and last scan, with **↻ Scan**,
**Disable/Enable** (pauses scanning only: the games stay in the library), **Hide games / Show games** (leaves the source's games out of the library, search and counts until you show them again; nothing is deleted) and **Remove** (keep the ROM rows, or remove them too). A scan never aborts
because of one bad file: failures are counted and the first error is reported.

Drives that vanish are flagged **missing**, not deleted. Reconnect and rescan; the flag clears.

---

## 7. Add ROMs (import copies)

1. **Add ROMs →** choose the platform. It is required: many platforms share file types such as
   CHD and ISO. Untick **Fetch game details** to skip the metadata lookup.
2. Drop files or a folder onto the drop area, or use **Browse files** or **Browse folder**.
3. game-sauce hashes each file, skips duplicates ("duplicate of …"), and keeps a copy under
   `storage/roms/<platform>/<sha1>/…`.

---

## 8. Metadata and covers

**⚙ → Metadata providers** (admin) has one card per provider:

| Provider | Needs | Best for |
|----------|-------|----------|
| ScreenScraper | Developer ID + password (forum approval) plus your ScreenScraper username (not your email) and password | Retro systems, matches by file hash or name; also the first place a game video is looked for |
| TheGamesDB | Free API key | Broad coverage, quick setup |
| IGDB | Twitch Client ID and Secret | Modern systems |
| SteamGridDB | Free API key | Cover art when nothing else has any |
| EmuMovies | Account login (supporting member) and API access from EmuMovies | Game videos, fetched when you press **Find video** in a game's details |

Each card has **Save** and **Test connection**. Credentials are encrypted at rest; set
`GAMESAUCE_SECRET_KEY` to keep the key outside the data folder. Providers are system-wide and
admin-only: members never see them.

- **Fetch metadata** (Library toolbar, admin) walks the whole library 25 games at a time without
  you clicking again. Click the button again to stop. **Fetch missing covers** (⚙ → Library tools → Covers & platform ids) does
  the same for games without art.
- **Identify this game** in the detail panel fixes a wrong or missing match by hand.
- **Clear covers** (⚙ → Database maintenance) removes cover art for one platform, for example after
  a bad batch of matches. It never removes covers you uploaded yourself.

---

## 9. MAME

MAME zips are named for the machine (`sf2.zip`), not the game, so title searches would match the
wrong games. game-sauce handles this in three steps:

1. **Only `.zip` files** are accepted for a MAME source or upload.
2. **Import a name list.** Make one with `mame -listxml > mame.xml` (or use a ProgettoSnaps list),
   then **⚙ → DAT files → Import a DAT** and choose it. Titles, years and developers are applied
   to your MAME games, and new ones are named automatically. Use a list from the same MAME version
   as your romset; games newer than the list keep their zip name.
3. **Fetch metadata.** With real titles, TheGamesDB and IGDB can find covers, and only exact
   title matches with art are accepted so wrong covers are not applied.

**Browser play for MAME is best effort.** The browser core is old, so early arcade games run and
later hardware (Neo Geo, 1990s 3D boards, Cave shooters) mostly does not. By default MAME games
newer than 1990 get no Play button (`GAMESAUCE_MAME_PLAY_MAX_YEAR` changes the year, `9999` turns
the cut-off off). You can override any single game from its detail panel. For everything else, use
desktop MAME.

---

## 10. DAT verification (offline)

A `.dat` lists every known-good dump with its size and hashes. Import one per system
(**⚙ → DAT files**) and game-sauce matches each ROM by SHA1, then CRC32 + size, and marks it
**verified**, **bad** or **variant**. Verified and bad badges show on tiles; games not found in any
DAT show nothing. Canonical titles replace filename guesses unless you edited the title by hand.

**Have / want** shows, per DAT, which entries you own and which you are missing. **Re-match**
re-runs matching after importing new DATs.

---

## 11. Collections, favourites, hidden

- **Collections** group games into sets. Create one in the Collections view, add games from the
  detail panel (**＋ Collection**) or in bulk. A game can be in several collections. Open a
  collection to remove games from it (**✕ Remove**) or delete the collection. Games always stay in
  the library.
- **★ Favourite** is per user.
- **Modern look.** Press ◐ beside the cog (bottom left) to try it; new accounts start in it. It is a personal choice, remembered for your account, and the switch at the right of the bar takes you back to Classic.
  - **Top bar:** page icons, a rolling ticker (the game-sauce name first, then library facts and, for an admin, notices such as an available update), and your avatar menu with the light / dark switch, the retro-font switch and a deeper-black switch.
  - **Library tools** replace the sidebar's controls: search, **reset** (clears search, platform and filters), sort, favourites, hidden, no cover, select, fetch metadata (admin) and **⋯ More filters** (Locked, System items, No source, Needs a match).
  - **Platform chips** along the top: a chip per family, then that family's platforms; click several to combine them. Counts are of what you can see. A play-only account sees only platforms with browser-playable games.
  - **Details window:** icons for download, play, favourite, add to collection, hide and refresh, with more under ⋯. **Pin** it to keep it open beside the games.
  - **Hover words** appear in the app's own font. A button that has no icon yet stays as words.
- **Collections are private.** Each person sees only the collections they made (admins too). A collection card shows up to four covers and a count; **▶** plays a playable game straight from an open collection.
- **Hide** removes a tile from the default view without deleting it; the **○ Hidden** pill shows them. When an **admin** hides a game, members cannot see or open it either: only admins see it again, under Hidden. A member's Hide only affects their own view.

---

## 12. Emulators

The **Emulators** section recommends one emulator per popular platform, with official links, a
BIOS note (none / optional / required), and a **Check latest releases** button (an icon in the Modern
look). Admins can **Save to vault** to keep the official installer on your server, or upload one by
hand. The vault also keeps **BIOS or firmware** files that an admin uploads for a platform. Accounts
other than play-only ones can download installers from the vault; BIOS and firmware files are only
for admins and members allowed to download ROMs. game-sauce never bundles emulator binaries or
fetches BIOS files.

---

## 13. Settings

Click **⚙** under the logo. Members see **Profile picture** (upload your own photo, shown next to your name) with the **Language** choice, **Change password**, **Active sessions** and **Controller**. Admins also get (among others) **CSV tools**, which renames a platform's games from a file-name-to-game-name table before you fetch metadata:

| Tile | What it does |
|------|--------------|
| Metadata providers | Credentials for ScreenScraper, TheGamesDB, IGDB, SteamGridDB |
| User accounts | Create users, set roles, disable accounts, **reset a forgotten password**, the **Let members download ROM files** default, a **Downloads** choice per person (Default / Always allowed / Never), and a **Screen** choice per person: **Full**, or **Play only** (a simple grid of games that can be played in the browser, with search and favourites, and nothing else) |
| Duplicate finder | Finds games you hold in several versions (regions, revisions; never different volumes, discs or numbered sequels), suggests which to keep, and hides the others |
| Platforms | The platform catalogue; add your own |
| Stats | Totals for the library: games, platforms, sources, how many are matched and have covers, orphans, hidden, and the most active user |
| Database maintenance | Orphans, missing files, clear covers by platform |
| Activity log | Who did what, with filters |
| DAT files | Import DATs and MAME name lists; have/want reports |
| Backups | Download, schedule and restore backups |
| Health | Is everything OK? Disk space, database, source folders, last backup, metadata providers. **Copy report** gives a plain-text summary with no passwords, keys or folder paths, handy for bug reports |

Only one tile's panel is open at a time.

---

## Language

game-sauce can be read in **English, French (Français), Chinese (中文), Spanish (Español), Brazilian Portuguese (Português), German (Deutsch), Japanese (日本語) and Italian (Italiano)**. The website, gamesauce.app, has a page in each of them too.

- **Choose a language:** **⚙ → My account → Language**. Each language has its flag and its own name on a button; **Automatic** (the first button) follows your browser's language, and falls back to English when your browser asks for one that is not on the list. The change applies at once, with a page reload.
- **It follows you.** The choice is kept on this device and with your account, so you see the same language when you sign in somewhere else. Each person chooses their own: someone else can use the app in another language on the same server.
- **What is translated:** the menus, buttons, hover text and tips, Settings and its explanations, messages and warnings (including the ones the server sends), and the welcome tour. A flag is only a picture beside the name; it does not mean a country.
- **What is not translated:** game titles, descriptions and other details that come from the metadata providers or your files; names you type yourself (collections, notes, messages); the file and folder names on your disk; and the small **launcher setup page** that opens on your PC for choosing emulators. Anything that has no translation yet simply stays in English.
- **Wording that sounds wrong?** The translations are written by hand and have not all been checked by native speakers. If something reads oddly, please say so by opening an issue on GitHub (or by email). Better still, fix it: each language is one file, `public/lang/<code>.json` (`fr`, `zh`, `es`, `pt`, `de`, `ja`, `it`), with the English text on the left and the translation on the right, and [CONTRIBUTING.md](../CONTRIBUTING.md#translations) explains how to send a change.

---

## 14. Backups and restore (admin)

**⚙ → Backups.**

![Backups](screenshots/backups.png)

- **Download a backup now** gives you one `.tar.gz`. **Save to server folder now** writes
  it to the server instead. Every backup kept on the server has **Download**, **Restore…** and
  **Delete** buttons.
- **Scheduled backups:** off, every 6 or 12 hours, daily or weekly. Choose how many to keep and the
  folder on the server. Point the folder at a network share or a second disk so a backup survives
  the machine itself.
- **What is inside:** a consistent copy of the database (taken safely while the app runs), the
  encryption key (`secret.key`), every user's saves and a manifest. **Not included:** imported
  ROMs, covers and media. Back up `storage/` separately if you rely on Add ROMs imports.
- **Keep backups safe.** They contain password hashes and the key that protects your provider
  credentials. If you set `GAMESAUCE_SECRET_KEY`, the key is *not* in the backup; store it separately.

**Restoring:**

1. Either click **Restore…** on a backup in the server list, or choose a backup file from your
   computer and click **Check this backup**. The app unpacks it and shows what is inside beside what
   is on the server now, plus any warnings. **Nothing changes yet.**
2. Type `RESTORE` and confirm.
3. A safety backup of the current data is saved first. The server then restarts and swaps the data
   in, and everyone signs in again.
4. The data that was replaced is kept in `data/pre-restore-<time>/`, not deleted, so a restore can
   be undone by hand.

It refuses damaged or half-downloaded files, backups from a newer game-sauce, and backups with no
admin account. The restart needs the server to run under systemd or Docker (the installer does).
Otherwise the page tells you to restart it yourself to finish.

---

## 15. Signing in and security

- The sign-in box **Keep me signed in on this computer** is ticked by default (14 days). Untick it
  on a shared computer: you are signed out when the browser closes, after 12 hours, or after 2
  hours without activity.
- **⚙ → Active sessions** lists where you are signed in and lets you sign others out.
- Admins can create and disable users and reset a forgotten password (**⚙ → User accounts →
  Reset password**; tell the person the new one, and they can change it under **Change password**).
  Non-admins never see sources, DAT tools, providers, user management, backups or the activity log.
- **Members can browse and play, but not download ROM files**, unless the admin allows it: tick **Let
  members download ROM files** under **⚙ → User accounts** for everyone, or use the **Downloads** choice
  on one person's row (**Always allowed** or **Never**, which beat the default). This keeps a shared
  server a household library.
- Keep it on your home network, or reach it through a VPN (WireGuard, Tailscale). It is not meant
  to be exposed to the internet or used as a public ROM site.
- If the app is reachable beyond your home network, put it behind HTTPS and set
  `GAMESAUCE_COOKIE_SECURE=1`. See [DEPLOYMENT.md](DEPLOYMENT.md#6-security-checklist-do-before-exposing-beyond-your-lan).

---

## 16. Using a controller

Plug in or pair a gamepad and press any button. A legend appears at the bottom of the screen.

| Control | Action |
|---------|--------|
| D-pad / left stick | Move the highlight |
| **A** | Select / open |
| **B** | Back (closes a panel or dialog, then returns to the Library) |
| **X** | Play the highlighted game in the browser |
| **Y** | Jump to search |
| **LB / RB** | Previous / next game in the open panel; otherwise previous / next section |

**Which button is A?** Browsers number buttons by position, and Xbox and Nintendo pads label them
differently (Xbox A is at the bottom, Nintendo A is on the right). game-sauce picks the layout from the
controller's name, so a Switch Pro or similar pad puts **A** on the right button. If it guesses wrong,
open **Settings → Controller** and choose Xbox or Nintendo layout; the choice is remembered on that browser.

While a game is running in the player the controller belongs to the game and the interface ignores
it, with one exception: **hold Select + Start for about a second** to close the game. A progress bar
shows while you hold, and no other button is intercepted, so the game never loses a press. Moving the mouse or pressing a key hides the legend. The sign-in screen is not controller-driven.

---

**Platform ids and slugs (admin).** Every platform has a **slug**, its short internal name (lowercase letters and digits, such as `segacd`). Sources, DAT files and the emulator vault all point at it, so it is chosen when you add a platform and cannot be changed afterwards; the form suggests one from the name. A platform can also hold two numbers that are the metadata providers' own codes for that console: a **ScreenScraper id** (needed for ScreenScraper lookups) and a **TheGamesDB id** (narrows TheGamesDB's search to that console). IGDB and LaunchBox need no number: they are matched through the slug. In **Settings > Library tools > Covers & platform ids**, **Verify platform ids** checks your numbers against ScreenScraper's and TheGamesDB's own lists (a provider you have not connected is skipped). It lists platforms with no number, with a number the provider does not know, or with a number that belongs to a different console, suggests the likely one by name, and a **Use** button saves it. Nothing changes until you press Use.

**Platform families (admin).** The groups in the platform chips, the Platforms list and the pickers (Arcade, Nintendo, NEC / SNK...) come from each platform's **Family** field. In Settings > System setup > Platforms, **Rename** on a family heading renames it for all its platforms at once (naming an existing family merges the two); the Family box in Add and Edit suggests the existing names. A family is only a label for grouping: it does not affect metadata lookups, which use the platform's slug and provider numbers. Each family also has a **colour** (the swatch beside its name; **Reset colour** returns the default) that tints its chip in the Modern Library; the platform chips use each platform's own colour from its Edit form. Colours that could not be seen on both the dark and light themes are refused.

**Platform logos (admin).** In Settings > System setup > Platforms > Edit, **Choose logo** adds your own picture to a platform (JPEG, PNG, WebP or SVG, up to 512 KB); **Remove logo** takes it away. game-sauce supplies no logos: use official ones or your own artwork as you see fit. When one platform is chosen in the Library, its logo shows beside the platform name above the grid, in a fixed-size box: the picture is fitted inside it and never stretched, so a large or oddly shaped logo cannot push the layout around. An SVG must be a plain drawing (no scripts or links to other files). If a logo is drawn in black and disappears on the dark theme, tick **Light backing in dark mode** beside it: in dark mode it then sits on a light tile (nothing changes in light mode, and there is no second picture to upload). A **family** can have a logo too (the **Logo** button beside the family's name in the Platforms list): it shows in the same place when two or more platforms of that family are picked, which also suits a family like Arcade with a generic picture.

**Game videos.** Every video game-sauce adds, whether it downloads it or you bring it in, is kept in one **video folder**. Nothing in it is removed to make room, and the storage clean-up leaves it alone. **Backups do not include videos**, so back the folder up yourself.

Under **Tools > Game Videos**:

1. Choose a folder to add from (an admin lists these under Settings > Library tools > Game assets). Put gameplay videos in `<platform>/videos/` and theme videos in `<platform>/theme/`.
2. Choose **Move** (the matched videos leave that folder, so you keep one copy) or **Copy** (they stay, and this uses more space). Neither is chosen for you. There is no linking.
3. Press **Preview** to see what matches, the room needed and the room free, then confirm.

Only videos that match a game are taken, so **a finished run is not a copy of the whole folder**. Unmatched and unsupported files stay where they are, and may still be wanted: an unmatched one can match after you add its game or correct its name. A game's video is kept unless an admin ticks **Replace**. Move and Replace are for admins; members can Copy a video to a game that has none. mp4, m4v and webm files are accepted; whether one plays also depends on how it is encoded and on the browser (H.264 video with AAC audio is the safest).

**Moving your videos to another location (admin).** The top of the screen shows where your videos are stored. Press **Move videos to another location** and follow the three steps:

1. **Choose the new location**, an empty folder on a drive already connected to the server, and press **Check this location**. Each check is marked ✓ or ✕. **Start moving** works when everything is right.
2. **Wait** while the videos are copied and checked. They keep playing, and you can leave the page or press **Stop**. A stopped or interrupted move can be carried on.
3. **Play a few videos**, then press **Remove the old copies**, or keep them.

The new location is used only when every video has arrived. **Report of the last move** says what happened. If you moved the folder yourself, use the line under the card that asks about that.

**Missing videos that are gone for good (admin).** If the screen says older videos cannot be found, and a drive or share being disconnected is why, reconnect it. If the files no longer exist, press **Forget missing videos**: it shows how many there are and where they were, and asks you to confirm. Until you do, a game may be treated as having a video. Videos kept in the video folder are never forgotten this way.

**Disk space.** Importing game assets, adding videos and moving them show the space needed. That space plus 10% must be free, or they will not start.

If the folder cannot be reached, videos are not added or downloaded and no record is removed. Videos downloaded or linked by earlier versions can be moved or copied in from the same screen.

**Theme videos.** **Tools > Game Videos** also reads a **theme** folder of videos, one per game, in the same layout as the other assets: `<platform>/theme/<game or ROM name>.mp4`, for example `arcade/theme/ggx15.mp4` (a file named like the ROM matches it, as arcade sets are named). mp4 and webm play in a browser; other formats are listed and skipped. Theme videos are moved or copied into the video folder and are kept apart from gameplay videos, so neither replaces the other. Hovering a game's tile (Library, Physical, Digital, and the Big Screen looks) previews its theme video when it has one, and its gameplay video when it has not; a game's details window still plays the gameplay video.

## 17. Tips and limits

- **Play-only accounts** (set per person under User accounts → Screen) see only games that can be played in the browser, with no downloads, Add ROMs or admin pages. An admin can preview this from the avatar menu (Preview play-only).

- A short unique word finds a game faster than a full filename.
- **Needs match** plus **Fetch metadata** is the loop: enrich everything, then hand-match the leftovers.
- Filename tags in `(...)` / `[...]` are read for region and revision.
- Enrichment runs one game at a time with gaps because providers rate-limit.
- Covers are cached in `storage/media`; deleting a game deletes its cached art.
- The DAT import limit is 2 GB (`GAMESAUCE_MAX_DAT`, in bytes); a full MAME list fits, even the UTF-16 one that `mame -listxml > file` writes on Windows.
- The animated sign-in background switches itself off if your system asks for reduced motion.

## Exporting your game data

Settings > Library tools > CSV tools (admin) has an **Export your game data** box. Pick a platform (or all), then **Export games (CSV)** for one row per game with its file name, title, platform, where the file lives, the editable details and the checksums, or **Export covers (zip)** for the cover pictures, each named after its game's file so they pair up with the CSV rows. Nothing on the server is changed. The first two columns (`rom_name`, `short_game_name`) are what the import above reads, so you can fix names in a spreadsheet and import the file again.

### Bringing an export back

The CSV import reads every column the export writes, so you can edit titles, developers, genres, years, descriptions or tags in a spreadsheet and import the file again (a filled cell replaces what the game has; an empty cell leaves it alone). To bring covers back, use **Import cover pictures** in the same panel with the zip from **Export covers**: each picture goes to the game with the matching file name on the matching platform. Preview shows what would change, and games that already have a cover are skipped unless you tick the box. Only JPEG, PNG and WebP pictures are accepted.

![CSV tools](screenshots/csv-tools.png)

To bring in details and covers in one go, choose the CSV and add the zip from **Export covers** in the **Cover pictures (zip)** box of the same import. The CSV's `cover_file` column names the picture for each game, so the pictures do not have to be named after the games' files. One Preview shows both parts, and one Apply saves them.

**Locked games.** A game locked with Keep (from the duplicate finder or the details window) cannot be deleted. To clear a batch of them, open the **Locked** filter, choose Select, Select all, then **Unlock**. They are then ordinary games and can be deleted. Admins only.

## Digital: your Steam, PlayStation, Nintendo and Xbox games

Under **Tools → Steam** each person can show the games they own on Steam, with their hours played, on the **Digital** page. Only you see your list.

1. Get a Web API key at steamcommunity.com/dev/apikey (any domain name will do).
2. Find your 17-digit Steam ID (steamid.io shows it) or copy your steamcommunity.com/profiles/... link.
3. In Steam, set Profile → Edit profile → Privacy settings → **Game details** to **Public**. Without that Steam returns nothing.
4. Paste both into game-sauce, press **Save**, then **Fetch my games**.

The play button on a tile opens the game in Steam (`steam://rungameid/...`). That only works in a browser on a PC that has Steam installed, and the browser asks permission the first time. game-sauce never downloads or changes anything on Steam. **Remove** deletes your key and list from game-sauce.
### PlayStation, Nintendo and Xbox games (from a CSV)

There is no store login to read console libraries from, so an admin can bring them in from a CSV under **Settings → Library tools → CSV tools → Import console games into Digital**. The games go into that person's own Digital list, beside the Steam games, with one chip each for PlayStation, Nintendo and Xbox. Every tile is badged with its console: PS3, PS4 or PS5; SWITCH 2, SWITCH, WII, WII U, 3DS or DS; XBOX, XBOX 360, XBOX ONE or X|S.

The CSV needs a header row with these columns (any order; Country and Media are optional):

```
Platform,Game,Country,Media
PS5,Astro Bot,Australia,DISC
PlayStation 4,Ratchet & Clank,AU
PS3,Uncharted 2: Among Thieves,AU
Switch 2,Mario Kart World,AU,CART
Switch,Animal Crossing: New Horizons,United States
Wii U,Super Mario 3D World,AU
3DS,Fire Emblem Awakening,AU
DS,Pokémon Black,AU
Xbox Series X|S,Halo Infinite,United States
Xbox One,Forza Horizon 5,Australia
Xbox 360,Halo 3,AU
Xbox,Halo: Combat Evolved,AU
```

- **Platform**: `PS3`, `PS4`, `PS5` (or `PlayStation 4` and so on), `Switch 2`, `Switch`, `Wii`, `Wii U`, `3DS`, `DS`, `Xbox`, `Xbox 360`, `Xbox One` or `Xbox Series X|S`. Other platforms are skipped and listed in the result. The same title on two consoles is two games. (The older column names Platform Name, Game Title and Country of Source Store still work.)
- **Media** (optional): `DISC` or `CART` for a game you also own as a physical copy, a disc or a cartridge, in your own collection. It switches on the disc or cartridge icon on that game's tile. Leave it empty to keep the icon as it is (so switches you set by hand are not undone by a re-import), or write `DIGITAL` to switch it off.
- **Country**: a country name or its two letters. It is shown in the details window, and the store button opens that country's PlayStation or Xbox Store (Nintendo games have no store button).

Press **Preview** to see what would change, then **Import games**. Importing the same file again adds nothing twice; tick **Remove games no longer in the file** to make the list match the file (only for the platforms the file lists).

Details and covers are looked up in the background with the providers under **Settings → Metadata providers** (as for the Library). The Digital page shows progress while it runs. Console games have no play button; instead each tile has a switch at the bottom left, a disc (PlayStation, Xbox, Wii, Wii U) or a cartridge (Switch 2, Switch, 3DS, DS), that you turn on for games you own physically. It is private to you. A game whose details were not found can be tried again with **Refresh** on the Digital page, and any console game can be taken out of the list with the bin button in its details window.


## Digital Library: layout, chips and details

The Digital Library is laid out like the Physical Library. Under the search box are your **store chips**: All, Steam, PlayStation, Nintendo and Xbox, each with its count. Open a store with a console list (PlayStation, Nintendo, Xbox) and its consoles appear as chips underneath (PS3, PS4, PS5; Switch, Switch 2, Wii, Wii U, 3DS, DS; Xbox, Xbox 360, Xbox One, Xbox Series). Pick one or several; click a lit chip to drop it; **All platforms** in the heading clears the choice.

The heading under the A-Z row says what is picked and how many games it holds. With **Steam alone** picked it also shows the **hours played** (as of the last Refresh). **Sort** offers Title A-Z, Title Z-A, Platform, Recently added and Year; Steam's **Most played** and **Recently played** sit below a "Steam only" divider and appear only when Steam is in the picture.

- **Add a game** adds one PlayStation, Nintendo or Xbox game by hand: a title, the console, and optionally the country of the store. Steam games come from Steam and cannot be added by hand.
- **Import CSV** (admins) brings console games in from a CSV, as under Settings → Library tools → CSV tools.
- **Refresh** fetches your Steam library again and looks up details for console games that have none.

Open a console game and its window offers the same tools as the Physical Library: **Identify this game** (search TheGamesDB, IGDB or LaunchBox and pick the right entry, cover included), look up again, clear your match, and **Edit** for the developer, publisher, genre, release, rating, description and store country. Your matches and edits are yours alone: nobody else's list changes, and a field you never edited keeps following the shared details. A Steam game's details come from Steam's own store page, so a Steam game has nothing to match or edit.

## Messages: a small private chat

**Messages** is a small chat between the people who use this server, and a way for the admin to tell everyone something (such as "The server restarts at 10pm"). The menu icon shows how many unread messages and notices you have, and a short pop-up tells you when something new arrives (the page checks every 30 seconds, or every 8 while you have Messages open).

- **Private.** A conversation is only ever read by the two people in it. The admin cannot read anyone's messages, and what is said is not written to the activity log. (A backup of the database does contain everything, so keep backups safe.)
- **Short and plain.** Messages are plain text, at most **200 characters**, with **no links**. No pictures and no files can be sent.
- **Write to someone** with **New**, or open an existing conversation. **Reply** quotes the message you are answering.
- **Delete** removes a message **for you only**; the other person keeps their copy. The sender can **recall** a message for the first **5 minutes**: it is wiped for both of you and "Message recalled" is left in its place.
- **Share a game** with **Share a game**: pick a game from the ROM, Digital or Physical Library. Only its title and platform are sent, as a note. For a ROM Library game the other person gets an **Open** button that opens it in the Library (they see it only if they are allowed to see that game there).
- **At most 10 messages a minute** per person.
- When an account is deleted, **all of its messages go with it**, on both sides.

### Notices (admins)
Under the list of conversations, **Notice to everyone** sends a notice that all accounts see at the top of their Messages page, for a day up to four weeks. You can withdraw it for everyone; each person can also dismiss it for themselves. **Play-only accounts** have no chat and cannot be written to, but they do see notices.

## Physical: the games on your shelf

The Library holds games that have a ROM file. **Physical** is for the ones that sit on your shelf as a boxed disc or cartridge, with nothing to point a source at. Each person has their own shelf, and nobody else sees it.

### Putting games on the shelf

- **Add a game** (top right of the page): a title, a platform from the Library's list, and optionally a region and notes. **Add another** keeps the form open.
- **Import CSV**: a file with the columns `Platform` and `Game`, and optionally `Region`, `Notes` and `Year` (the first row names the columns, in any order). The platform can be any name from the Library's platform list: *SNES*, *Mega Drive*, *PS2*, *Game Boy* and so on, not only consoles. Preview shows what would change, then **Import games**. Importing the same file again adds nothing twice. A second copy of a game (another region, say) is kept when the region or note differs.
- Admins can do the same from **Settings → Library tools → CSV tools**: choose **Physical** instead of **Digital** at the top of the console import box.

Details and covers are looked up in the background with the providers under **Settings → Metadata providers**, as for the Library. **Find details** on the page tries again for games that have none.

### Tiles or shelf

Use **Tiles / Shelf** beside the search box. Tiles are the Library's cover tiles. **Shelf** stands each game on a wooden shelf by its spine: the colour is the platform's, the platform's name is on the band at the top and the title runs down the side. Click a spine to pull the game off the shelf and open its details; use the arrows in the details window (or the left and right keys) to walk along the shelf. Sort by **Platform** to start each platform with a brass plate. Your choice of view is remembered on this device.

### Platform chips and filters

The chips work like the Library's: pick a family to see its platforms, and pick one or more platforms (click a lit chip to drop it). **Favourites**, **No cover** and **Needs match** narrow the list; **Reset** clears everything.

### Matching a game by hand

A game with no cover, or the wrong one, is fixed in its details window under **Identify this game**: search by title (and platform) in TheGamesDB, IGDB or LaunchBox, and click the right entry. Its cover and details are put on the game; your own title is kept. The round arrows look the game up again by its title and platform, and the undo button clears a wrong match. You can also edit any field by hand under **Edit**.
