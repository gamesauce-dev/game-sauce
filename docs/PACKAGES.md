# Package managers

The entries here point at the files on each GitHub Release, so the release has to exist first. They are written by a script from the release's own `SHA256SUMS`:

```bash
node scripts/make-package-manifests.mjs          # the version in package.json (the release must be published)
```

It writes `install/packages/winget/<version>/`, `install/packages/scoop/game-sauce.json` and `install/packages/homebrew/Casks/game-sauce.rb`. Commit them, then send each one where it goes. **Nothing is submitted for you:** each of these is a step you take, once, on an account of yours.

| For | Manager | Installs | Where the entry goes |
|---|---|---|---|
| Windows | **winget** | the desktop app (installs for you only) | a pull request to `microsoft/winget-pkgs` |
| Windows | **Scoop** | the portable download | your own bucket repository |
| Apple Silicon Mac | **Homebrew** | the desktop app | your own tap repository |
| Unraid | **Community Applications** | the Docker image | the web form at <https://ca.unraid.net/submit> |

## winget

First time: fork `microsoft/winget-pkgs`, copy `install/packages/winget/<version>/` to `manifests/g/gamesauce-dev/game-sauce/<version>/` in your fork, and open a pull request. Its checks run automatically and a person reviews it within days. Later releases are one command with Microsoft's helper (`winget install wingetcreate`):

```bash
wingetcreate update gamesauce-dev.game-sauce --version <version> --urls https://github.com/gamesauce-dev/game-sauce/releases/download/v<version>/game-sauce_<version>_x64-setup.exe --submit
```

People then run `winget install gamesauce-dev.game-sauce`. The installer is not signed yet, so Windows may still show its "unknown publisher" warning. You can check the files locally with `winget validate --manifest install/packages/winget/<version>`.

## Scoop

Create a repository called `scoop-game-sauce` on GitHub and put `install/packages/scoop/game-sauce.json` in its `bucket/` folder. People then run:

```bash
scoop bucket add game-sauce https://github.com/gamesauce-dev/scoop-game-sauce
scoop install game-sauce
```

The manifest has `checkver` and `autoupdate`, so Scoop's own tooling can keep the bucket current. Without a bucket it also works straight from the file (it will not update by itself that way): `scoop install https://raw.githubusercontent.com/gamesauce-dev/game-sauce/main/install/packages/scoop/game-sauce.json`.

## Homebrew

Create a repository called `homebrew-game-sauce` and put `install/packages/homebrew/Casks/game-sauce.rb` in its `Casks/` folder. People then run:

```bash
brew install --cask gamesauce-dev/game-sauce/game-sauce
```

The cask clears the "downloaded from the internet" mark after installing, because the app is not signed or notarised yet. (Homebrew's own main cask list asks for signed apps, which is why this is a tap of your own.) Removing the app with `--zap` removes only its settings, never the library in `game-sauce-data`.

## Unraid Community Applications

The template is `install/unraid/game-sauce.xml` and can be added by hand (see [UNRAID.md](UNRAID.md)). `ca_profile.xml` at the root of the repository describes its publisher, and `install/unraid/icon.png` is the icon for both (made from `public/logo.svg`: make it again if the logo changes). Neither the template nor the app is listed in Community Applications yet.

Unraid's pages were read on 28 November 2026; check them again before submitting. Their starter project keeps templates in a `templates/` folder. The pages read do not say whether a template may sit elsewhere inside an app's own repository, as ours does, so the form's **Validate** and **Scan** steps are the test.

Before submitting:

1. Merge these files into `main`: the template and profile point at the files there.
2. Know what the template installs: the `latest` image, which is the newest release. Pushes to `main` publish the `main` image instead. (`latest` moves with the next version tag; until the first one after this change it stays on the last build of `main` made before it.)
3. Try a fresh install and an update on a real Unraid server.
4. Make a support thread on the Unraid forum, then put its address in the template's `<Support>` and in `ca_profile.xml` as `<Forum>`.
5. Turn on two-factor sign-in on GitHub. Unraid's policy asks for it, and for you to tell them it is on.

Then submit the repository at <https://ca.unraid.net/submit>. After it is listed, do not rename or move the GitHub account or the repository: Unraid's policy says that can get the app removed. Once it is listed, update the line in [UNRAID.md](UNRAID.md) that says it is not.

## Linux

The release carries a `.deb` (Debian, Ubuntu, Mint, Raspberry Pi OS) and portable `.tar.gz` bundles for x64 and arm64: download and install or unpack. A proper apt repository is possible later.
