import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const { createBrain, createTabMemory, tabStyle, tabCenter, meaning } = createRequire(import.meta.url)('../app/brain.cjs')

// A pretend Mac: steps the clock half a second at a time, like the app does.
function desk(options) {
  const brain = createBrain(options)
  const d = {
    brain, now: 1_000_000, ctx: {}, view: null,
    run(seconds, ctx = d.ctx) { for (let i = 0; i < seconds * 2; i++) { d.now += 500; d.view = brain.tick(d.now, ctx) } return d.view },
    send(event, pane = 1, more = {}) { brain.event({ agent: 'claude', event, session: `s${pane}`, pane, sock: 'sock', host: 9, tty: `/dev/ttys00${pane}`, ...more }) },
    // Collects every mood seen, without repeats.
    moods(seconds) { const out = []; for (let i = 0; i < seconds * 2; i++) { d.run(0.5); if (out.at(-1) !== d.view.mood) out.push(d.view.mood) } return out },
  }
  d.run(0.5)
  return d
}
const looking = (pane, typedAgo = 999) => ({ focusedPane: pane, focusedSock: 'sock', typedAgo })

test('events map to the right meaning for each agent', () => {
  const kind = (e) => { const m = meaning(e); return m && (m.kind ?? m.type) }
  assert.equal(kind({ agent: 'claude', event: 'Stop' }), 'finished')
  assert.equal(kind({ agent: 'claude', event: 'Stop', sub: true }), null)
  assert.equal(kind({ agent: 'claude', event: 'SubagentStop' }), null)
  assert.equal(kind({ agent: 'claude', event: 'StopFailure' }), 'failed')
  assert.equal(kind({ agent: 'claude', event: 'PermissionRequest', tool: 'Bash' }), 'approval')
  assert.equal(kind({ agent: 'claude', event: 'PermissionRequest', tool: 'AskUserQuestion' }), 'question')
  assert.equal(kind({ agent: 'claude', event: 'PreToolUse', tool: 'AskUserQuestion' }), 'question')
  assert.equal(kind({ agent: 'claude', event: 'PreToolUse', tool: 'Bash' }), null)
  assert.equal(kind({ agent: 'codex', event: 'Interrupt' }), 'gone')
  assert.equal(kind({ agent: 'agy', event: 'Stop', reason: 'NO_TOOL_CALL', idle: true }), 'finished')
  assert.equal(kind({ agent: 'agy', event: 'Stop', reason: 'NO_TOOL_CALL', idle: false }), null)
  assert.equal(kind({ agent: 'agy', event: 'Stop', reason: 'USER_CANCELED' }), 'gone')
  assert.equal(kind({ agent: 'agy', event: 'Stop', reason: 'ERROR' }), 'failed')
  assert.equal(kind({ agent: 'agy', event: 'PreToolUse', tool: 'ask_question' }), 'question')
  assert.equal(kind({ agent: 'someone', event: 'Stop' }), null)
})

test('a finished answer waits a moment, then escalates and pounds once at two minutes', () => {
  const d = desk()
  d.send('Stop')
  assert.equal(d.run(1).mood, 'sleep')
  assert.deepEqual(d.moods(100), ['tap', 'tap huff', 'mad', 'wait'])
  assert.deepEqual(d.moods(15).at(-1), 'wait')
  assert.deepEqual(d.moods(15), ['wait', 'pound', 'wait'])
  assert.deepEqual(d.moods(700), ['wait'])
})

test('an approval turns its back, pounds at two minutes and turns back again', () => {
  const d = desk()
  d.send('PermissionRequest', 1, { tool: 'Bash' })
  assert.deepEqual(d.moods(400), ['sleep', 'stuck tap', 'stuck sass', 'stuck pound', 'stuck sass'])
})

test('a quick follow-up means no alert at all', () => {
  const d = desk()
  d.send('Stop'); d.run(1); d.send('UserPromptSubmit')
  assert.deepEqual(d.moods(10), ['sleep'])
})

test('approvals go ahead of finished answers, then the cat goes back', () => {
  const d = desk()
  d.send('Stop', 1); d.run(5)
  assert.equal(d.view.key, 'claude:s1')
  d.send('PermissionRequest', 2, { tool: 'Bash' }); d.run(3)
  assert.equal(d.view.key, 'claude:s2')
  assert.equal(d.view.waiting, 2)
  d.send('PostToolUse', 2, { tool: 'Bash' })
  assert.deepEqual(d.moods(4), ['happy', 'tap'])
  assert.equal(d.view.key, 'claude:s1')
})

test('only the waiting tool clears an approval', () => {
  const d = desk()
  d.send('PermissionRequest', 1, { tool: 'Bash' }); d.run(3)
  d.send('PostToolUse', 1, { tool: 'Read' })
  assert.equal(d.run(1).kind, 'approval')
  d.send('PostToolUse', 1, { tool: 'Bash' })
  assert.equal(d.run(3).mood, 'sleep')
})

test('looking at an answer calms the cat but does not stop the two-minute reminder', () => {
  const d = desk()
  d.send('Stop'); d.run(5)
  d.run(3, looking(1))
  assert.equal(d.view.mood, 'sleep')
  assert.equal(d.view.items[0].seen, true)
  assert.ok(d.moods(300).includes('pound'))
})

test('glancing for under two seconds does not count as seen', () => {
  const d = desk()
  d.send('Stop'); d.run(5); d.run(1, looking(1)); d.run(1, looking(2))
  assert.equal(d.view.mood, 'tap')
})

test('looking at an approval calms it but keeps it waiting', () => {
  const d = desk()
  d.send('PermissionRequest', 1, { tool: 'Bash' }); d.run(12); d.run(3, looking(1))
  assert.equal(d.view.mood, 'stuck')
})

test('it does not pound while you type in that tab', () => {
  const d = desk()
  d.send('Stop'); d.run(110)
  d.run(30, looking(1, 1))
  assert.ok(!d.view.mood.includes('pound'))
  assert.equal(d.run(1, looking(1, 11)).mood, 'pound')
})

test('snooze, lock and sleep stop the reminder clock', () => {
  const d = desk()
  d.send('Stop'); d.run(60)
  d.brain.snooze(d.now, 15)
  assert.equal(d.run(60).mood, 'sleep')
  d.brain.snooze(d.now, 0)
  d.run(600, { locked: true })
  d.now += 3_600_000 // the Mac slept for an hour
  d.run(1)
  assert.deepEqual(d.moods(50), ['wait'])
  assert.ok(d.moods(60).includes('pound'))
})

test('the reminder can be turned off or made later', () => {
  const off = desk({ nagMinutes: 0 }); off.send('Stop')
  assert.ok(!off.moods(900).includes('pound'))
  const later = desk(); later.brain.configure({ nagMinutes: 10 }); later.send('Stop')
  assert.ok(!later.moods(590).includes('pound'))
  assert.ok(later.moods(30).includes('pound'))
})

test('closing a tab, ending a session or saying done removes the alert', () => {
  for (const end of [(d) => d.run(1, { closed: [{ sock: 'sock', pane: 1 }] }), (d) => d.send('SessionEnd'), (d) => d.brain.dismiss('claude:s1')]) {
    const d = desk(); d.send('Stop'); d.run(5); end(d)
    assert.equal(d.run(3).waiting, 0)
  }
})

test('a new session in the same pane replaces the old alert', () => {
  const d = desk()
  d.send('Stop', 1); d.run(3); d.send('UserPromptSubmit', 1, { session: 'new' })
  assert.equal(d.run(2).waiting, 0)
})

test('the same pane number in another WezTerm is a different pane', () => {
  const d = desk()
  d.send('Stop', 1); d.send('Stop', 1, { session: 'other', sock: 'sock2' })
  assert.equal(d.run(3).waiting, 2)
})

test('an agent with no terminal is listed but the cat stays asleep', () => {
  const d = desk()
  d.send('Stop', 1, { pane: null, tty: null })
  assert.equal(d.run(400).mood, 'sleep')
  assert.equal(d.view.waiting, 1)
})

test('several overdue replies pound one at a time', () => {
  const d = desk()
  d.send('Stop', 1); d.run(1); d.send('Stop', 2); d.run(118)
  const seen = new Set()
  for (let i = 0; i < 40; i++) { d.run(0.5); if (d.view.mood === 'pound') seen.add(d.view.key) }
  assert.equal(seen.size, 2)
})

const ev = (event, session, ttys = ['t1', 't2']) => ({ event, session, ttys })

test('two Codex windows in one folder are told apart by where you typed', () => {
  const which = createTabMemory()
  assert.equal(which(ev('Stop', 'a'), 't1', 0), null, 'never guesses before a message')
  assert.equal(which(ev('UserPromptSubmit', 'a'), 'other', 0), null, 'not in a Codex tab')
  assert.equal(which(ev('UserPromptSubmit', 'a'), 't1', 0), 't1')
  assert.equal(which(ev('UserPromptSubmit', 'b'), 't2', 2), 't2')
  assert.equal(which(ev('Stop', 'a'), 't2', 0), 't1')
  assert.equal(which(ev('PermissionRequest', 'b'), 'other', 0), 't2')
  assert.equal(which(ev('UserPromptSubmit', 'a'), 't2', 0), 't1', 'a queued message does not move it')
})

test('a message Codex sends by itself does not name the tab in front', () => {
  const which = createTabMemory()
  for (const idle of [3, 60, null, undefined]) assert.equal(which(ev('UserPromptSubmit', 'a'), 't1', idle), null)
})

test('a wrong Codex tab corrects itself', () => {
  const which = createTabMemory()
  which(ev('UserPromptSubmit', 'a'), 't2', 0) // really in t1
  assert.equal(which(ev('UserPromptSubmit', 'b'), 't2', 0), 't2', 'the real owner takes it back')
  assert.equal(which(ev('Stop', 'a'), 't2', 0), null)
  which(ev('UserPromptSubmit', 'c'), 't1', 0)
  assert.equal(which(ev('UserPromptSubmit', 'c', ['t1', 't2', 't3']), 't3', 0), 't3', 'resumed in a free tab')
})

test('a Codex tab is forgotten when its window or session ends', () => {
  const which = createTabMemory()
  which(ev('UserPromptSubmit', 'a'), 't1', 0)
  assert.equal(which(ev('Stop', 'a', ['t2', 't3']), 't2', 0), null)
  which(ev('UserPromptSubmit', 'c'), 't1', 0)
  assert.equal(which(ev('SessionEnd', 'c'), null, 0), 't1')
  assert.equal(which(ev('Stop', 'c'), null, 0), null)
  assert.equal(which(ev('Stop', 'd', ['t9']), null, null), 't9', 'one window needs no memory')
})

// Title widths and tab edges measured in a real WezTerm window, 1849 points wide.
const measured = { one: 190.3, two: 242.7, three: 98.7 }
const plain = tabStyle('config.show_tab_index_in_tab_bar = false\nconfig.show_new_tab_button_in_tab_bar = false')

test('the middle of each tab matches what WezTerm really draws', () => {
  const middle = (i) => tabCenter(['one', 'two', 'three'], i, 1849, plain, (t) => measured[t])
  for (const [i, left, right] of [[0, 4, 211], [1, 211, 462], [2, 462, 578]]) assert.ok(Math.abs(middle(i) - (left + right) / 2) < 8, `tab ${i + 1}: ${middle(i)}`)
})

test('crowded tabs share the bar, and tab numbers count as part of the title', () => {
  const wide = () => 500
  assert.equal(tabCenter(Array(10).fill('x'), 9, 1000, plain, wide), 4 + 9 * 98 + 49)
  const seen = []
  tabCenter(['a', 'b'], 1, 1000, tabStyle(''), (t) => { seen.push(t); return 50 })
  assert.deepEqual(seen, ['1: a', '2: b'])
})

test('a tab bar drawn in an unknown way gives no position', () => {
  for (const lua of ['config.use_fancy_tab_bar = false', 'config.tab_bar_at_bottom=true', 'wezterm.on("format-tab-title", f)', 'config.window_frame = { font_size = 20 }']) assert.equal(tabStyle(lua), null, lua)
  assert.ok(tabStyle('-- config.use_fancy_tab_bar = false\nconfig.window_frame = { active_titlebar_bg = "#000" }'))
  assert.equal(tabCenter(['a'], 0, 1000, tabStyle('config.hide_tab_bar_if_only_one_tab = true'), () => 50), null)
  assert.equal(tabCenter(['a'], 0, 1000, null, () => 50), null)
})
