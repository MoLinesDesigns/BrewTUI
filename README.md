# BrewTUI-Bar

Manage Homebrew packages and services from a keyboard-driven terminal UI. Add the native macOS menu bar companion for background checks and quick access to updates.

[![npm version](https://img.shields.io/npm/v/brewtui-bar)](https://www.npmjs.com/package/brewtui-bar)
[![Node.js 22+](https://img.shields.io/node/v/brewtui-bar)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/npm/l/brewtui-bar)](https://github.com/MoLinesDesigns/BrewTUI/blob/main/LICENSE)

![BrewTUI-Bar terminal view listing pending package updates and version comparisons](https://raw.githubusercontent.com/MoLinesDesigns/BrewTUI/main/assets/screenshots/npm-terminal.png)

*The screenshots show the app with example package data.*

## Install on macOS

**Terminal UI via Homebrew:**

```bash
brew tap molinesdesigns/tap
brew install --formula molinesdesigns/tap/brewtui-bar
brewtui-bar
```

**Menu bar app and terminal UI via Homebrew** (macOS 14 or later):

```bash
brew tap molinesdesigns/tap
brew install --cask molinesdesigns/tap/brewtui-bar
```

**Via npm** (Homebrew and Node.js 22 or later required):

```bash
npm install -g brewtui-bar
brewtui-bar
```

To allow the menu bar setup as part of the npm installation, use `npm install -g --allow-scripts=brewtui-bar brewtui-bar` with npm 12 or later. You can also install the companion explicitly with `brewtui-bar install-brewtui-bar`.

## What you can do

- Browse, search, install, and upgrade Homebrew packages. Pin formulae to keep a version in place.
- Compare installed and available versions for formulae and casks.
- Start, stop, and restart Homebrew services. Review diagnostics from `brew doctor`.
- With Pro, review published vulnerabilities via [OSV.dev](https://osv.dev/), find orphaned dependencies, and use profiles, snapshots, rollback, and cross-machine sync.
- Team adds compliance checks against a shared policy. [Plans and pricing](https://molinesdesigns.com/brewtui-bar/)

## macOS menu bar

![BrewTUI-Bar menu bar showing packages updated automatically and a dismissible service error](https://raw.githubusercontent.com/MoLinesDesigns/BrewTUI/main/assets/screenshots/npm-macos-auto-install.jpg)

The companion can check for updates in the background, send macOS notifications, and show service errors. Dismiss an error from the panel, or select the service to see its diagnostics.

**Auto-install (Pro)** is off by default. Turn it on in Settings to apply available upgrades automatically. It respects pinned and ignored packages. The menu bar icon turns green during installation and stays green for six minutes after a successful run. Click it to see which packages were updated.

When installing the companion, the CLI checks the download's SHA-256 and verifies the app's Developer ID signature before replacing or opening it. [Signed macOS releases](https://github.com/MoLinesDesigns/BrewTUI-Bar/releases)

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `↑` / `↓`, then `Enter` | Choose a view from the side menu, or act on the selected row |
| `m` | Toggle the side menu |
| Number keys | Run the numbered actions shown in the current view's footer |
| `/` | Filter a list |
| `S` | Open Search |
| `Esc` | Go back |
| `L` | Switch between English and Spanish |
| `q` | Quit |

You can also start in a specific language with `brewtui-bar --lang=en` or `brewtui-bar --lang=es`. Use `brewtui-bar status` to check your license and `brewtui-bar --version` to check the CLI version.

## Source and support

- [Terminal UI source](https://github.com/MoLinesDesigns/BrewTUI) and [issue tracker](https://github.com/MoLinesDesigns/BrewTUI/issues)
- [macOS companion source](https://github.com/MoLinesDesigns/BrewTUI-Bar)
- [MIT license](https://github.com/MoLinesDesigns/BrewTUI/blob/main/LICENSE)
