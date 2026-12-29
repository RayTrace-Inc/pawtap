# PawTap implementation plan

**Draft for review · 29 December 2026 · macOS and local WezTerm**

An orange tabby sleeps at the edge of the desktop. Codex finishes in a background tab. The cat hops over, plants its paws above that tab and taps twice. You keep typing in Claude Code. After one impatient little tantrum, the cat settles down and waits. If an agent is stuck until you approve something and you ignore it, the cat turns its back on you instead. Click it and the exact Codex pane comes forward.

[Try the interaction study](index.html) · [Project overview](README.md)

**First decision:** Prove that a completion can reach the correct pane across two windows before refining animation. The current HTML demo simulates this. On 29 December, `wezterm cli list` returned all four open panes from a shell inside WezTerm, and each open agent carried its own tab's pane ID. No hook has been tested yet, and neither has an app launched from Finder, so live routing is still unverified.

## 1. Prove the integration on this Mac

Build a tiny diagnostic menu item and command-line receiver first. Use the installed WezTerm build `20240203-110809-5046fc22` as the initial compatibility target. These are proposed tests, not completed results.

1. Open two WezTerm windows with several variable-width tabs, identical tab titles and a split pane. Compare what the terminal, a hook and a Finder-launched app can see. Check the WezTerm executable path, GUI socket and pane ID in each context. Never start another mux server just to discover a window.
2. Run a local test turn in each agent. Record which event fires, whether pane identity survives, and whether a continuation, cancellation or tool call also fires it. Use an isolated test configuration before touching normal settings.
3. Show the source agent and pane number in the menu. Move the tab between windows and select the menu item. Verify that the right split receives focus and the correct macOS window comes forward.
4. Inspect the macOS Accessibility tree for actual tab frames and a reliable window match. Try renamed, clipped and reordered tabs. Check whether the frames remain usable across displays. Never infer tab width by dividing window width by tab count.
5. Finish a turn in a Codex tab and compare the pane its hook reports with the tab you used. On this Mac, a Codex background server running since 21 December still carries pane 2, which is now agy's tab. If Codex runs hooks from that server, the reported pane will be wrong.
6. Trigger a real approval prompt in Claude Code and in Codex. Approve one and deny one. Record which event fires when the prompt appears and which one shows it was answered. Repeat with another tool running at the same time, since its events must not clear a prompt that is still waiting.

| Adapter | First integration to test | Specific question |
|---|---|---|
| [agy](https://antigravity.google/docs/hooks/?tab=cli) | Top-level Stop | Does the CLI's shared server retain the invoking pane across two simultaneous sessions? |
| [Codex](https://developers.openai.com/codex/hooks/) | Top-level Stop | Can we identify a final turn independently of a subagent stop or an interrupt? |
| [Claude Code](https://code.claude.com/docs/en/hooks) | Top-level Stop | Can we suppress intermediate stops when another hook continues the turn? |

If a hook lacks pane identity, test an explicit launcher that binds a new session to its originating pane. If the binding is ambiguous, keep the item in the menu without a jump action. Never guess from the project directory, window title or most recent focus.

**Exit criterion** — Demonstrate one real reply from each agent, one real approval prompt from Claude Code and Codex, two simultaneous sessions of the same agent and one moved tab, with zero wrong-pane activations. Document the observed event fields and placement capability before building the full overlay.

## 2. What counts as needing attention

The agents report this through hooks. PawTap never reads the screen or guesses from terminal output. These events come from each tool's documentation and still need the live tests above.

| Signal | Claude Code | Codex | agy |
|---|---|---|---|
| **Needs approval** | `PermissionRequest` | `PermissionRequest` | No event when the prompt appears |
| **Asked a question** | `PreToolUse` on `AskUserQuestion` | Not documented | `PreToolUse` on `ask_question`, to be tested |
| **Finished** | `Stop` | `Stop` | `Stop` with `fullyIdle` true |
| **Failed** | `StopFailure` | Not documented | `Stop` with reason `ERROR` |
| **Working again, so clear it** | `UserPromptSubmit`, or the tool that was waiting finishes | `UserPromptSubmit`, or the tool that was waiting finishes | `PreInvocation`, to be tested |

**Priority** — Approvals and questions go ahead of finished and failed turns, because that agent is stuck until you act. Within each group, oldest first.

**Do not alert when**

- You cancelled the turn yourself.
- A subagent stopped while the main agent is still working.
- Another hook made the agent continue, or answered the approval for you. Wait about 1.5 seconds before alerting, and drop the alert if the agent resumes.
- You are already looking at that pane. The focus rules in section 5 apply.

**Approvals stay yours** — The hook returns no decision, so the agent's normal prompt always appears. Clicking the cat only opens the pane. It never approves or denies anything.

**Known gaps** — An agent running with approvals turned off never asks, so the cat never shows an approval for it. agy reports no approval event, so its approvals go unnoticed unless testing finds a reliable signal. Do not guess from a long pause.

## 3. Native app design

Use a Swift package with an AppKit menu-bar app, a small hook executable and a shared, testable core. Keep the HTML demo as a reference for the cat and timing.

```text
agy / Codex / Claude Code
    → pawtap-hook → local socket → attention queue
                                    ├─ WezTerm pane and focus resolver
                                    └─ cat overlay and menu
cat click → revalidate target → activate pane → verify foreground focus
```

| Component | Responsibility |
|---|---|
| Hook executable | Extract allowlisted fields, send one bounded message and exit promptly. If PawTap is closed, return success silently. Never delay the agent waiting for the app. |
| Queue | Serialize events with a Swift actor. Keep pending items in memory, put blocked agents first, deduplicate by turn and track reminders with a monotonic clock. |
| WezTerm bridge | Resolve the current window, tab and split via [CLI list](https://wezterm.org/cli/cli/list.html). On click use [activate-pane](https://wezterm.org/cli/cli/activate-pane.html) and verify the intended window is frontmost. |
| Overlay | Draw the orange cat in a transparent, nonactivating NSPanel. Use separate body, face, paw and tail layers, plus a turned-back pose for approvals. Keep empty space click-through and tab close buttons reachable. |
| Menu | Show pending answers and approvals, a "Done with this one" action, snooze, motion setting, connection status, integration setup and quit. Provide a keyboard-accessible way to open each reply. |

**Event contract** — Version, agent, signal type (approval, question, finished, failed or resumed), opaque session and turn IDs when available, local WezTerm instance identity, pane ID and event time. Use an owner-only socket directory, validate message size and known values, and pass pane IDs as numeric arguments. Discard all other hook data. Never store prompts, replies, terminal contents, raw environment variables or the command awaiting approval.

**Identity** — Scope pane IDs to a live WezTerm instance. Find the pane by matching `tty_name` in `wezterm cli list` to the terminal of the agent that ran the hook. Do not use `WEZTERM_PANE`: Codex runs sessions in a background server that has no terminal and carries another tab's number. For Codex, find the window open in the same folder, and name a tab when exactly one matches. With several, a message sent within three seconds of typing in WezTerm belongs to the tab in front. Remember that for the session, and name no tab until then. If an agent has no terminal, show the alert in the menu only. Always call the `wezterm` inside the running app, because another installed version may not speak the same protocol. Refresh on arrival, before a jump and when the layout changes. Invalidate stale mappings after a restart. A failed connection keeps the alert pending. A confirmed closed pane retires it. A failed jump never clears the alert.

## 4. Put the paw in the right place

| Situation | Behavior |
|---|---|
| Visible tab with a verified frame | Align the tapping paw to the tab center. Clamp the body to the display's visible area and keep the tab clickable. |
| Maximized window or no room above | Peek inward from the tab bar. Avoid the close button and preserve the text cursor. |
| Tab geometry unavailable | Test an optional [WezTerm tab marker](https://wezterm.org/config/lua/window-events/format-tab-title.html) with the cat at the verified window edge. Preserve existing Lua formatting. |
| Hidden window, another Space, obscured tab or uncertain mapping | Stay at the desktop edge with the agent name and pending count. Never switch Spaces or raise a window until clicked. |

Exact tab placement is a release goal. If the installed build exposes no stable tab frames, present the fallback for review before calling that goal complete. Never request Accessibility, Screen Recording or Input Monitoring. A small cat-sized window takes the clicks, and WezTerm's own idle time tells when you are typing.

## 5. Personality and acknowledgement

With nothing waiting, the cat naps, breathes slowly and occasionally twitches an ear.

### When an answer is ready

| Time since this reply became the queue head | Cat behavior |
|---|---|
| Arrival | Hop over and tap twice. Keep keyboard focus where it is. |
| 20 seconds | Flick tail, flatten ears and look toward the user. |
| 45 seconds | One silent burst of fast taps and a scowl. |
| Afterwards | Sulk quietly beside the pending count. |
| 5 minutes without a reply | Pound on the terminal, as described below. |
| Acknowledged | Relax, then visit the next pending pane or return to the desktop edge. |

A failed turn uses the same timing with a grumpy face. The menu says it failed.

### When an agent needs your approval

This one should be sassier and easy to tell apart at a glance. The agent is stuck, so the cat also loses patience sooner.

| Time since this request became the queue head | Cat behavior |
|---|---|
| Arrival | Hop over and tap twice, with a "needs approval" badge. |
| 10 seconds | Turn its back on you, glance over its shoulder with a side-eye and slap the tab with its tail. |
| Afterwards | Keep its back turned and wait quietly with the badge. |
| 5 minutes without an answer | Turn around and pound on the terminal, as described below. |
| Answered | Turn around with a small happy hop, then move on. |

A question uses the same timing, but the cat tilts its head and holds up one paw instead of turning its back.

### Five minutes without a reply

This is the last, loudest reminder, for windows where Claude Code, Codex or agy finished or asked something and you never acted. The cat grows larger, scowls, shakes its head and hammers the terminal's top edge with both paws for about four seconds, with impact marks under each paw. Then it goes back to waiting quietly.

- **Each pane has its own five-minute clock.** It starts when the agent finishes or asks, even if the cat is busy on another tab. If several are due, the cat visits them one at a time, oldest first.
- **Looking is not acting.** Opening the pane quiets the earlier reminders, but the clock keeps running until you send that agent a message, answer its prompt, close the session or choose "Done with this one" in the menu.
- **Once per reply.** The cat pounds once, then leaves only the badge. A new reply starts a new clock.
- **It never gets in the way.** The cat draws over the terminal without moving the window, taking keyboard focus or typing anything. If you are typing in that pane, wait until you pause for ten seconds.
- If the pane is hidden, minimized or on another Space, pound at the desktop edge with the agent's name instead.
- Make the five minutes adjustable, with an off switch. Snooze and screen lock pause the clock.

### Queue and focus rules

- Queue blocked agents first, then oldest first. When an approval arrives, the cat leaves a finished answer to deal with it, then comes back. Merge repeat replies in the same pane and preserve its queue position. A newly visible queue head gets its own timer. Opening a later answer clears only that item.
- For a finished or failed turn, treat two continuous seconds of foreground focus on the exact pane as acknowledgement of the earlier reminders. The five-minute reminder needs a reply. This is a proxy for reading. A click on the cat can clear immediately once the jump is verified. Brief tab switches and focus in a neighboring split do not count.
- If the answer finishes in the pane already in focus, wait through the dwell period before animating. If focus leaves early, enqueue it.
- Clicking through to, or looking at, a pane that is waiting on an approval or question quiets the cat but does not clear the alert, because the agent is still stuck. Keep the badge until the agent moves on.
- Pause reminders during snooze and screen lock. Resume gently. Sound stays off.
- Follow the macOS Reduce Motion setting by default, with a PawTap setting to animate anyway. Reduce Motion is on for this Mac, so without that setting the cat would never move here. The still version keeps the poses: paw on the tab for an answer, the badge and then a turned back for an approval, and the larger scowling cat at five minutes.

## 6. Build and release sequence

| Milestone | Deliverable | Acceptance check |
|---|---|---|
| A · Routing | Diagnostic receiver and three agent adapters | Pass the live tests in section 1. Record exact placement or fallback per window type. |
| B · Working companion | Menu app, queue and static orange cat | Click through two windows and split panes in the correct order without focus theft. |
| C · Animation | Hop, tap, tantrum, turned back, five-minute pounding, snooze and acknowledgement | Use a fake clock to test every transition. Confirm no repeated tantrum, including after sleep. Confirm the five-minute pounding fires once per reply, still fires after you only looked, and never fires after you replied or dismissed it. Tell an approval from a finished answer with Reduce Motion on. |
| D · Personal install | Local app bundle, opt-in hook installer, health check and uninstall | Restart the app and WezTerm, repeat the three-agent demo, then remove only PawTap entries and verify existing hooks still run. |

**Proposed effort** — Roughly 5–8 engineering days for a personal build if the routing and geometry probes succeed. This was set before the approval signals, turned-back artwork and five-minute reminder were added, so re-estimate after A. Also re-estimate if an agent needs a launcher or WezTerm needs a custom integration. Public distribution, other terminals, remote sessions and tmux are outside this first estimate.

**Release checks** — Run queue tests with duplicate, missing and out-of-order events. Test a stopped app, denied permissions, a disconnected socket, stale IDs, tab movement, two displays with different scales, full screen and rapid focus changes. Test an approval answered by another hook, one denied, and one that arrives while the cat is on another tab. Verify hooks leave agent output and exit behavior unchanged. Preview configuration edits, preserve unrelated settings and make installation idempotent.

**First demo to review** — Start Claude Code and Codex in different windows while working in agy. Let both finish. Ignore the first until the cat protests, click it, then manually visit the second. Next, have Claude Code ask for approval. The cat should tap with its badge, turn its back after ten seconds and turn around when you answer. Then leave one finished answer without a reply for five minutes and check that the cat pounds on that terminal once. The queue should clear and the cat should fall asleep.

## 7. Distribution

PawTap ships as the npm package `pawtap`, for macOS 13 or later on Apple silicon and Intel. The package holds the prebuilt app, so installing it needs no compiler and runs no install script. `pawtap setup` copies the app to `~/Library/Application Support/PawTap`, previews the hook changes and asks before making them. The app is ad-hoc signed. npm does not mark files as downloaded from the internet, so macOS should not block it. A direct download would need an Apple Developer ID and notarization.
