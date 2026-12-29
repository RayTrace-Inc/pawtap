# PawTap

A desktop cat for macOS that tells you when Claude Code, Codex or agy is waiting for you in WezTerm.

```sh
npm install -g pawtap
pawtap setup     # shows which hook files it will change, then asks
pawtap demo      # pretend an agent needs your approval
```

PawTap is not on npm yet. Until it is, build it yourself. You need macOS, Node 18 or later and Apple's command line tools:

```sh
git clone https://github.com/RayTrace-Inc/pawtap.git
cd pawtap
npm run build
npm install -g "$(npm pack | tail -1)"
pawtap setup
```

- **An answer is ready:** the cat taps, gets impatient, then waits. Click it to jump to the tab.
- **An agent needs your OK:** it goes first in line, and the cat turns its back until you answer.
- **Five minutes without a reply:** the cat pounds on the terminal once. Change or turn this off from the paw in the menu bar.

PawTap needs no macOS permissions: no Accessibility, Screen Recording or Input Monitoring. Nothing leaves your Mac. The hooks pass on which agent it was and what happened, never your prompts, answers or commands, and they never approve anything.

Codex only runs hooks you trust: after setup, type `/hooks` in Codex and trust the PawTap entries. `pawtap status` shows what is connected, and `pawtap uninstall` removes only PawTap's own entries.

**Limits for now:** the label names the tab, but the cat sits at the window's top right corner, not on the tab itself. With several WezTerm windows open it stays in the screen corner. In other terminals it can name the agent but not the tab. With several Codex windows open in one folder, it knows the tab once you have sent that Codex a message.

Run the tests with `npm test`.

## The original study

Open `index.html` for an offline interaction study. Finish three turns, wait six seconds, then click the cat. The tabs and replies are simulations.

## Native macOS design

- A Swift/AppKit nonactivating panel naps near the desktop edge. Only the cat accepts clicks. A finished turn never raises a window by itself.
- Investigate Stop handlers for [agy](https://antigravity.google/docs/hooks/), [Codex](https://developers.openai.com/codex/hooks/) and [Claude Code](https://code.claude.com/docs/en/hooks). Test interactive turns, cancellation, continuation and whether each handler receives WEZTERM_PANE. Ignore nested agent events. Send only source, opaque session/turn identifiers, pane ID and time to a user-local listener. Do not retain hook payloads.
- Resolve the pane to the current tab and window. Verify tab geometry on variable-width WezTerm tabs. If unavailable, mark the tab via Lua and show the cat at the window edge. For hidden windows, keep it at the desktop edge. Run `wezterm cli activate-pane --pane-id ID` only on user click after verifying the mapping. Test foregrounding separately.
- Queue distinct panes oldest first. Merge repeated completions from one pane. Clear on a click that successfully opens the pane or two seconds of foreground pane focus. Focus approximates acknowledgement. Remove closed panes. Acknowledge an already focused reply after the same dwell time.
- Proposed timing for real use is two taps on arrival, a tail flick after 20 seconds and one silent paw flurry after 45 seconds. Then wait quietly with a badge. Offer snooze and reduced motion. The demo compresses this to one six-second escalation.

[Read the implementation plan](PLAN.md)
