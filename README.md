# Notch

**A notch for [Orca](https://github.com/stablyai/orca). It pings you when an agent finishes or needs you, while Orca is out of view.**

Start your agents in Orca, then go do something else. When Orca is covered by other windows or
minimized, a small pill appears at the top of your screen. It makes one sound when an agent
finishes and a different one when an agent is waiting on you. Hover it to see which terminals need
attention, answer a question with a click, or jump straight to the terminal in Orca.

When you can see Orca, the notch stays away.

## What it does

- **Appears only when you cannot see Orca.** With two monitors, Orca sitting in view on one while
  you type in a browser on the other counts as visible, and the notch stays hidden. It shows up when
  Orca is minimized, on another virtual desktop, or mostly covered by other windows.
- **Follows you.** It appears on whichever screen your cursor is on, and moves across once the
  cursor has settled on another one.
- **Three sounds.** Two rising notes mean an agent finished. Two falling notes mean one stopped on
  an error, such as a refused model or a rate limit. A repeated note followed by a higher one means
  an agent is asking you something.
- **Reminders.** A question still unanswered after three minutes pings again, more quietly, and
  then every five minutes. It stops after five, and starts over once you have looked at Orca.
- **One list.** Hover the pill and it drops down to show the terminals that need you: the Orca
  workspace, the terminal's title, and the question, the error, or the agent's last reply. Below
  them it lists the agents still working, with what each one says it is doing.
- **Clickable answers.** When Claude Code or Codex asks a question or wants approval, the options
  appear as buttons, with the command or file being approved shown above them. Clicking one types
  that option's number into the terminal, exactly as you would in Orca. A new question opens the
  list by itself for a few seconds.
- **Jump to the terminal.** Click a card, or a working agent, to bring Orca to the front with that
  terminal showing. With nothing waiting, clicking the pill brings Orca forward as it is, and
  starts it if it is not running.

The pill is red when something needs you, violet when something failed, green when something
finished, yellow while agents are working, and grey otherwise. Drag it to move it to another edge.

## Requirements

- Windows 10 or 11.
- [Orca](https://github.com/stablyai/orca), with its `orca` command installed (the Orca installer
  does this). Tested with Orca 1.4.247, Claude Code 2.1 and Codex 0.162 and 0.174; the plugin
  needs Orca 1.4.246 or newer.
- Node 22 or newer, to build.

## Install

```sh
git clone https://github.com/osaini/notch.git
cd notch
npm install
npm run dist
```

Run the installer from `release\`. It is unsigned, so SmartScreen shows "Windows protected your PC"
the first time: **More info**, then **Run anyway**. Notch then lives in the system tray.

> **Upgrading from Notch 0.2:** the installer replaces it in place. Notch is now only an Orca
> add-on. The Sessions, Usage, Dispatch, Tray and Settings tabs, the phone companion and the Claude
> Code hooks are gone. Your old position is not kept; the notch starts at the top centre of your
> main display.

## Connect the Orca plugin

Notch works as soon as it is running, by asking Orca for its agents' status every few seconds. To
hear about changes the instant they happen, connect the plugin:

1. Right-click the Notch tray icon and choose **Connect the Orca plugin…**
2. Notch shows what Orca will grant the plugin. Choose **Allow**.

The plugin lives in [`orca-plugin/`](orca-plugin/). It does one thing: when an agent's status
changes, it tells Notch to look again. It asks Orca only for permission to be notified of status
changes. Orca runs every code plugin as a normal program under your account, and says so in the
approval; this one opens a local pipe to Notch and nothing else. Remove it any time in Orca under
**Settings → Plugins**.

## Settings

Right-click the tray icon:

| Setting | What it does |
| --- | --- |
| Play sounds | Turns every ping on or off. Also in the footer of the list. |
| Remind me about unanswered questions | Pings again for a question that has been left waiting. |
| Follow the screen I am using | Shows the notch on the screen the cursor is on. Off, it stays on the screen you dragged it to. |
| Show even when Orca is visible | Keeps the notch on screen all the time. |
| Start with Windows | Launches Notch when you sign in. |

Clicking the tray icon brings Orca to the front. Launching Notch again while it is running shows
it for a few seconds, even if Orca is in view.

## How it works

Notch reads and controls Orca only through Orca's own `orca` command line tool:

| Notch needs to | It runs |
| --- | --- |
| Know what every agent is doing | `orca worktree ps` |
| Read the options an agent is showing | `orca terminal read --screen` |
| Choose an option | `orca terminal send` with the option's number |
| Show a terminal | `orca terminal switch` |

The option buttons are read from the terminal as it is drawn, not from the agent's tool call. So
the buttons are exactly the choices the terminal would accept. Before typing anything, Notch reads
the screen again and sends the key only if the same menu is still showing.

Whether Orca is visible is measured, not guessed from focus. A small helper walks the windows on
screen from front to back and works out how much of Orca's window is left uncovered. Under 30%
counts as hidden.

## Limits

- **Clickable answers are tested with Claude Code and Codex.** Every agent Orca tracks pings and
  can be opened in Orca. Its prompts become buttons only if it draws them the way those two do: a
  numbered menu with one row highlighted and a line of key hints under it.
- **Options that need typing open Orca.** "Type something else" cannot be answered from the notch.
  Nor can the note Codex lets you attach to an answer.
- **Tested with local agents.** Agents Orca runs on SSH hosts or paired machines have not been
  tried.
- **Windows only.**

## Security

Read **[SECURITY.md](SECURITY.md)**. In short: Notch can type into your Orca terminals, but only a
menu option's number, and only into a terminal showing that menu. It makes no network requests and
collects nothing.

## Development

See **[CONTRIBUTING.md](CONTRIBUTING.md)**.

```sh
npm run dev      # run from source
npm test         # unit tests
npm run build    # type-check and bundle
```

## License

[MIT](LICENSE)
