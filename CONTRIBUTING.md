# Contributing

Notch is a Windows-only Electron app with one job: tell you when an Orca agent finishes or needs
you while Orca is out of view. Changes that keep it small are the ones most likely to be merged.

## Setup

```sh
npm install
npm run dev
```

You need Node 22+, Windows, and [Orca](https://github.com/stablyai/orca) installed and running.
`npm run dev` starts the app with hot reload for the interface; changes under `src/main` need a
restart.

Three environment variables help while working on it:

| Variable | Effect |
| --- | --- |
| `NOTCH_ALWAYS_SHOW=1` | Keeps the notch on screen even while Orca is visible, so you can see it while working in Orca. |
| `NOTCH_DEBUG=1` | Logs why the notch showed or hid: each visibility reading, each sound, each show and hide. |
| `NOTCH_ORCA_CLI=<path>` | Uses this `orca.exe` instead of the one on `PATH`. |

## Layout

```
src/main/index.ts            wiring: when the notch is on screen, IPC, tray
src/main/windows.ts          the overlay window, drag and hover geometry
src/main/orca/cli.ts         every call to the `orca` command
src/main/orca/monitor.ts     one current picture of Orca's agents; the actions
src/main/orca/attention.ts   what counts as "needs you" and "ready"; when to ping   (pure)
src/main/orca/promptMenu.ts  reading a numbered menu off a terminal screen          (pure)
src/main/orca/orcaWindow.ts  whether Orca is visible; bringing it to the front
src/main/orca/bridge.ts      the pipe the Orca plugin writes to
src/main/orca/plugin.ts      installing the plugin into Orca, with consent
src/renderer/                the pill and the list
orca-plugin/                 the Orca plugin
```

## Checks

```sh
npm run typecheck
npm test                 # attention rules, menu parsing, helper output, pill geometry
npm run test:tray-icons  # renders the tray icons under Electron
npm run test:plugin      # the plugin's own tests; needs the `orca` command
npm run build
```

CI runs all of these except `test:plugin`, which needs Orca.

The two modules marked pure above hold the rules that matter most, and they are tested against
real captures. If you change what counts as waiting, or how a menu is read, add the terminal
screen or agent row that motivated it to `scripts/testPromptMenu.ts` or `scripts/testAttention.ts`.

### What the tests do not cover

The window walk in `orcaWindow.ts` and everything that talks to a live Orca are checked by hand.
Before a change to either, run through this with `NOTCH_DEBUG=1`:

1. With Orca visible, the notch is hidden. Cover Orca with another window: the notch appears within
   about a second. Uncover it: the notch disappears at once.
2. With Orca visible on one monitor and another app focused on a second monitor, the notch stays
   hidden.
3. Minimize Orca and have an agent ask a question. You hear the question sound, the list opens by
   itself, and the options match the terminal.
4. Click an option. The agent continues, and you hear the finished sound when it is done.
5. Click a card. Orca comes to the front on that terminal, and the notch hides.

## Rules

- **Talk to Orca only through the `orca` command.** No private sockets, no reading Orca's files.
- **Spawn with an argument array, never through a shell.** Terminal handles and screen text must
  not be able to become command syntax.
- **Never type anything but a menu option's number or the right-arrow key**, and never without
  re-reading the terminal first. See `press` in `src/main/orca/monitor.ts`.
- **No runtime dependencies and no native addons.** The app has none; CI fails if one is added.
  Window inspection is done by a PowerShell helper for this reason.
- **Keep the plugin's access at `agent:read`.** It only needs to say that something changed.

## Icons

`build/icon.svg` is the source. `build/icon.ico` and `build/icon.png` are generated from it and
committed. If you change the SVG, run `npm run icons` and commit all three.

## Packaging

```sh
npm run dist
```

This writes an unsigned NSIS installer to `release\`. `appId` in `electron-builder.yml` decides
where settings are stored and must not change.

If the checkout is inside an Orca workspace, packaging can fail with `EPERM ... rename
'release\win-unpacked.tmp'`: something holds a file in the freshly unpacked folder open, and it
stays held. Build to a folder outside the workspace instead:

```sh
npm run build
npx electron-builder --config.directories.output=%TEMP%\notch-release
```

Do not run the unpacked `Notch.exe` from a build folder if **Start with Windows** is on: a packaged
build registers its own path as the login item.
