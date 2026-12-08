# Security

Notch is a small overlay that watches Orca and can type into Orca's terminals. This page says
exactly what it can do, so you can decide whether that is acceptable on your machine.

## What Notch can do

**It runs Orca's `orca` command as you.** That is its only way of reading or changing anything in
Orca. The commands it runs are fixed:

| Command | Why |
| --- | --- |
| `orca worktree ps` | Read the status of every agent |
| `orca terminal list` | Find a terminal's title and handle |
| `orca terminal read --screen` | Read the menu an agent is showing |
| `orca terminal send` | Type a menu option's number |
| `orca terminal switch` | Show a terminal in Orca |
| `orca open` | Ask Orca to show its window, starting it if it is not running |
| `orca plugin dev load` | Install the plugin, when you ask it to |

**It can type into a terminal, narrowly.** The only text Notch ever sends is a menu option's own
number (one or two digits) or a right-arrow key. It decides what to send in the main process, from
the menu it has just read off the terminal, never from text supplied by its user interface. Before
sending, it reads the terminal again and sends only if the same menu is still on screen. A click
that arrives after the prompt has changed is refused.

This still matters. Clicking **Yes** on an approval prompt in the notch approves that tool call,
the same as pressing `1` in the terminal. Read the prompt before you click it.

**It reads your terminals' screens.** To show a question's options, Notch reads the rendered screen
of a terminal that is waiting on you. That text stays in memory on your machine and is shown in the
notch. It is never written to disk or sent anywhere.

**It watches the cursor's position.** To hover-open, and to appear on the screen you are using.
It does not watch what you click or type.

**It watches window positions.** A PowerShell helper lists the top-level windows on your desktop,
their positions and which process owns them, to work out whether Orca is covered. It reads no
window contents and no titles other than whether a window has one.

**It can bring Orca to the front, or start it.** Only when you click: a card, a working agent,
the pill when nothing is waiting, **Open Orca**, or the tray icon.

## What Notch cannot do

- It makes no network requests. There is no telemetry, no update check and no account.
- It does not read or change `~/.claude/settings.json` or any agent's configuration.
- It does not start agents, run commands of its own, or read your files.

## The Orca plugin

The plugin in `orca-plugin/` is optional. Orca runs code plugins as ordinary Node programs under
your account, and its approval dialog says so. This one:

- asks Orca for a single permission, `agent:read`, to be notified when an agent's status changes;
- on each change, writes one line to the local named pipe `\\.\pipe\notch-orca-bridge`, containing
  the terminal pane's id and its new state;
- reads nothing back, has no permission to type into terminals, and does nothing else.

Notch treats a message on that pipe as "look again" and nothing more. What it then shows comes from
the `orca` command, not from the message. Another program on your machine writing to the pipe can
therefore cause a wasted refresh, and nothing else.

Notch installs the plugin only when you choose **Connect the Orca plugin…**, and only after showing
you the access Orca says it will grant. It copies two files to `%APPDATA%\Notch\orca-plugin` and
points Orca at that folder.

## Unsigned builds

The installer and executable are not code-signed, because this project has no certificate. Windows
SmartScreen warns on first run. Build from source, or check a downloaded installer against the
`SHA256SUMS.txt` published with the release.

## Reporting a problem

Open an issue at <https://github.com/osaini/notch/issues>. If the problem could put other users at
risk before it is fixed, say only that you have a security report and ask for a private channel.
