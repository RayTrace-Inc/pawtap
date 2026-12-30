<div align="center">

# PawTap

**A desktop cat that taps on your terminal when a coding agent is waiting for you.**

<img src="docs/story.gif" width="400" alt="The cat naps on a terminal window. Claude Code needs approval, so the cat wakes and taps, then turns its back. When you answer, it hops and goes back to sleep.">

Works with **Claude Code**, **Codex** and **agy** in [WezTerm](https://wezterm.org) on macOS.

</div>

You start three agents, switch tabs, and forget one. It has been waiting for a yes or no for twenty minutes. PawTap notices, walks over to your terminal and tells you which tab. Click the cat to go there.

- **Knows the difference** between a finished answer, a question, an error and an agent that is stuck until you approve something.
- **Needs no macOS permissions.** No Accessibility, Screen Recording or Input Monitoring.
- **Stays on your Mac.** It never passes on your prompts, answers or commands, and never approves anything for you.

## The cat's moods

### When an answer is ready

| | | |
|:---:|:---:|:---:|
| <img src="docs/ready.gif" width="250" alt="The cat taps twice with one paw"> | <img src="docs/impatient.gif" width="250" alt="The cat flicks its tail quickly"> | <img src="docs/tantrum.gif" width="250" alt="The cat scowls and taps in a fast flurry"> |
| **Taps twice**<br>as soon as the agent finishes | **Flicks its tail**<br>after 20 seconds | **Throws a small tantrum**<br>after 45 seconds, once |
| <img src="docs/waiting.gif" width="250" alt="The cat sits still with a frown"> | <img src="docs/pounding.gif" width="250" alt="A bigger, scowling cat pounds on the terminal with both paws"> | <img src="docs/nap.gif" width="250" alt="The cat sleeps with its eyes closed"> |
| **Waits, unimpressed**<br>after the tantrum | **Pounds on the terminal**<br>after 2 minutes without a reply, once | **Naps**<br>when nobody needs you |

### When an agent needs your OK

An agent that is stuck goes ahead of every finished answer.

| | | |
|:---:|:---:|:---:|
| <img src="docs/approval.gif" width="250" alt="The cat taps under a label saying Claude Code needs your OK"> | <img src="docs/turned-back.gif" width="250" alt="The cat turns its back, looks sideways at you and slaps its tail"> | <img src="docs/happy.gif" width="250" alt="The cat hops"> |
| **Taps**<br>and says who needs you | **Turns its back on you**<br>after 10 seconds | **Hops**<br>when you answer |

Looking at the tab calms the cat down. Only a reply stops the two-minute reminder.

If your Mac has Reduce Motion on, the cat changes pose without moving. You can turn animations back on from the paw in the menu bar.

## Install

PawTap is not on npm yet, so build it from source. You need macOS 13 or later, Node 18 or later and Apple's command line tools (`xcode-select --install`).

```sh
git clone https://github.com/RayTrace-Inc/pawtap.git
cd pawtap
npm run build
npm install -g "$(npm pack | tail -1)"
```

Then connect your agents and try it:

```sh
pawtap setup     # shows which hook files it will change, then asks
pawtap demo      # pretends an agent needs your approval
```

**Using Codex?** Codex only runs hooks you trust. After setup, restart Codex, type `/hooks` and trust the entries that start with "PawTap:".

## Commands

| Command | What it does |
|---|---|
| `pawtap setup` | Installs the cat and connects your agents. Add `--dry-run` to only look, or `--only claude,codex` to choose. |
| `pawtap status` | Shows who is waiting and which agents are connected |
| `pawtap demo` | Shows what an approval request looks like |
| `pawtap start`, `pawtap stop` | Wakes the cat up or sends it home |
| `pawtap login on`, `pawtap login off` | Starts the cat with your Mac, or not |
| `pawtap uninstall` | Disconnects the agents and removes the app |

The paw in the menu bar lists everyone who is waiting. From there you can snooze the cat, change or turn off the two-minute reminder, and hide the cat while it naps.

## How it works

```text
Claude Code, Codex, agy
      │  hook: "finished", "needs approval", "you replied"…
      ▼
pawtap-hook ──► PawTap.app ──► asks WezTerm which tab ──► cat
```

Each agent can run a small program when something happens. `pawtap setup` adds PawTap's to:

- `~/.claude/settings.json`
- `~/.codex/hooks.json`
- `~/.gemini/config/hooks.json`

It backs up files that already exist and keeps your other hooks. `pawtap uninstall` removes only PawTap's own entries.

The hook passes on the agent's name, what happened, the name of the tool involved, and session and terminal details to find the tab. If PawTap is closed, the hook does nothing and the agent carries on. You can read all of it in [`native/Hook.swift`](native/Hook.swift).

## Limits for now

- The cat finds a tab by measuring the tab titles, because WezTerm does not say where it draws them. If your `wezterm.lua` restyles the tab bar (the retro bar, a bar at the bottom, custom titles or fonts), the cat stays at the window's top right corner and the label names the tab.
- With several WezTerm windows open, or when WezTerm is covered, the cat stays in the corner of the screen.
- With several Codex windows open in one folder, it knows the tab once you have typed a message in it.
- agy does not announce approvals, so the cat only notices its questions, errors and finished answers.
- In other terminals it can name the agent but not the tab.

## Development

```sh
npm run build    # builds dist/PawTap.app for Apple silicon and Intel
npm test
```

The rules for when the cat reacts are in [`app/brain.cjs`](app/brain.cjs), the cat itself is in [`app/cat.html`](app/cat.html), and the Mac app is in [`native/App.swift`](native/App.swift). Open [`index.html`](index.html) in a browser to play with the original interaction study, or read the [plan](PLAN.md).

## License

[MIT](LICENSE)
