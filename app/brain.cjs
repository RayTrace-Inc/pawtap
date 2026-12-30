// PawTap's rules: which agent needs attention, and what the cat does about it.
// Plain script with no imports, because the Mac app runs it in JavaScriptCore
// and the tests run it in Node. Time is in milliseconds and always passed in.
(function (root) {
  const SECOND = 1000
  const DEFAULTS = { nagMinutes: 2 }
  const T = {
    settle: 1.5 * SECOND, dwell: 2 * SECOND,
    huff: 20 * SECOND, tantrum: 45 * SECOND, tantrumLasts: 4 * SECOND, sass: 10 * SECOND,
    pound: 4.6 * SECOND, happy: 1 * SECOND, typing: 10,
  }
  const AGENTS = { claude: 'Claude Code', codex: 'Codex', agy: 'agy' }
  const QUESTION_TOOLS = ['AskUserQuestion', 'ask_question']
  const BLOCKED = ['approval', 'question']

  // One agent's hook event -> what it means for you. null means "ignore it".
  function meaning(e) {
    if (!AGENTS[e.agent]) return null
    if (e.agent === 'agy') {
      if (e.event === 'PreInvocation') return { type: 'working' }
      if (e.event === 'PreToolUse' && QUESTION_TOOLS.includes(e.tool)) return { type: 'needs', kind: 'question' }
      if (e.event === 'PostToolUse') return { type: 'toolDone' }
      if (e.event !== 'Stop') return null
      if (e.reason === 'USER_CANCELED') return { type: 'gone' }
      if (e.reason === 'ERROR') return { type: 'needs', kind: 'failed' }
      return e.idle === false ? null : { type: 'needs', kind: 'finished' }
    }
    switch (e.event) {
      case 'PermissionRequest': return { type: 'needs', kind: QUESTION_TOOLS.includes(e.tool) ? 'question' : 'approval' }
      case 'PreToolUse': return QUESTION_TOOLS.includes(e.tool) ? { type: 'needs', kind: 'question' } : null
      case 'PostToolUse': case 'PostToolUseFailure': return { type: 'toolDone' }
      case 'UserPromptSubmit': return e.sub ? null : { type: 'working' }
      case 'Stop': return e.sub ? null : { type: 'needs', kind: 'finished' }
      case 'StopFailure': return e.sub ? null : { type: 'needs', kind: 'failed' }
      case 'Interrupt': case 'SessionEnd': return e.sub ? null : { type: 'gone' }
      default: return null
    }
  }

  // Several Codex windows can be open in one folder, and Codex does not say which one
  // an event came from. If you just typed, the tab in front is where you sent the message.
  function createTabMemory() {
    const tabs = new Map() // session -> terminal
    const JUST_TYPED = 3 // seconds
    // e.ttys: every terminal the event could belong to. front: the one in front.
    return function resolve(e, front, idle) {
      const possible = e.ttys || []
      if (tabs.has(e.session) && !possible.includes(tabs.get(e.session))) tabs.delete(e.session) // that window was closed
      if (e.event === 'UserPromptSubmit') {
        // Codex can also send a message by itself, so the tab in front alone proves nothing.
        const typedIn = typeof idle === 'number' && idle < JUST_TYPED && possible.includes(front) ? front : null
        const tty = possible.length === 1 ? possible[0] : typedIn
        const owner = [...tabs].find(([session, used]) => used === tty && session !== e.session)
        // A queued message can go out while you type in another Codex. That tab has an
        // owner, so a session that already has its own tab keeps it.
        if (tty && !(owner && tabs.has(e.session))) {
          if (owner) tabs.delete(owner[0])
          tabs.set(e.session, tty)
        }
      }
      const tty = tabs.get(e.session) || (possible.length === 1 ? possible[0] : null)
      if (e.event === 'SessionEnd') tabs.delete(e.session)
      return tty
    }
  }

  // WezTerm does not say where it draws a tab, so work it out from the titles.
  // Reads the parts of wezterm.lua that change the tab bar. null means "drawn in
  // a way we cannot work out", and the cat stays at the window's corner.
  function tabStyle(lua) {
    const code = String(lua || '').replace(/--\[\[[\s\S]*?\]\]/g, '').replace(/--[^\n]*/g, '')
    const is = (name, value) => new RegExp(name + '\\s*=\\s*' + value).test(code)
    if (/format-tab-title|set_left_status|INTEGRATED_BUTTONS|window_frame\s*=\s*\{[^}]*font|window_frame\.font/.test(code)) return null
    if (is('use_fancy_tab_bar', 'false') || is('enable_tab_bar', 'false') || is('tab_bar_at_bottom', 'true')) return null
    return {
      numbers: !is('show_tab_index_in_tab_bar', 'false'),
      zeroBased: is('tab_and_split_indices_are_zero_based', 'true'),
      plus: !is('show_new_tab_button_in_tab_bar', 'false'),
      hideSingle: is('hide_tab_bar_if_only_one_tab', 'true'),
    }
  }

  // The middle of a tab, in points from the window's left edge.
  // measure(text) is its width in 12 point Helvetica Bold. WezTerm uses Roboto Bold,
  // which is a little narrower. The other numbers are its padding and close button.
  const TAB = { roboto: 0.9375, extra: 23.5, left: 4 }
  function tabCenter(titles, index, barWidth, style, measure) {
    if (!style || !(index >= 0 && index < titles.length) || (titles.length === 1 && style.hideSingle)) return null
    const most = barWidth / (titles.length + (style.plus ? 1 : 0)) - 2 // crowded tabs share the bar
    let x = TAB.left
    for (let i = 0; ; i++) {
      const text = (style.numbers ? (i + (style.zeroBased ? 0 : 1)) + ': ' : '') + titles[i]
      const width = Math.min(most, measure(text) * TAB.roboto + TAB.extra)
      if (i === index) return x + width / 2
      x += width
    }
  }

  function createBrain(options) {
    const config = Object.assign({}, DEFAULTS, options)
    const items = new Map()
    // Reminder time. It stands still while snoozed, locked or asleep.
    let clock = 0, last = null, snoozedUntil = 0, happyUntil = 0, happyPlace = null
    let headKey = null, pounding = null

    const keyOf = (e) => e.agent + ':' + e.session
    const blocked = (i) => BLOCKED.includes(i.kind)
    const showing = (i) => clock >= i.showAt && (blocked(i) || !i.seen)

    function remove(key, thanked) {
      const item = items.get(key)
      if (!item) return
      items.delete(key)
      if (pounding && pounding.key === key) pounding = null
      if (thanked && key === headKey) { happyUntil = clock + T.happy; happyPlace = item.place }
      if (key === headKey) headKey = null
    }

    function event(e) {
      const what = meaning(e)
      if (!what || !e.session) return
      const key = keyOf(e)
      const place = { host: e.host || null, sock: e.sock || null, pane: e.pane == null ? null : e.pane, tty: e.tty || null }
      // A new session in a pane replaces whatever used to run there.
      if (place.pane !== null) for (const [k, i] of [...items]) {
        if (k !== key && i.place.pane === place.pane && i.place.sock === place.sock) remove(k)
      }
      const old = items.get(key)
      if (what.type === 'gone') return remove(key)
      if (what.type === 'working') return remove(key, Boolean(old && showing(old)))
      if (what.type === 'toolDone') {
        // Only the tool that was waiting clears the alert. Others may run alongside it.
        if (old && blocked(old) && (!old.tool || old.tool === e.tool)) remove(key, showing(old))
        else if (old && !blocked(old) && clock < old.showAt) remove(key)
        return
      }
      if (old && blocked(old) && old.kind === what.kind) return
      if (old && what.kind !== old.kind && key === headKey) headKey = null
      items.set(key, {
        key, agent: e.agent, kind: what.kind, tool: e.tool || null, place,
        arrived: clock, showAt: clock + T.settle, headSince: null, seen: false, looking: 0, nagged: false,
      })
      if (pounding && pounding.key === key) pounding = null
    }

    // ctx: { focusedPane, focusedSock, typedAgo (seconds), locked, closed: [{sock, pane}] }
    function tick(now, ctx) {
      ctx = ctx || {}
      const gap = last === null ? 0 : Math.max(0, now - last)
      last = now
      const paused = Boolean(ctx.locked) || now < snoozedUntil
      // A long gap means the Mac slept. Do not count that time.
      const step = paused ? 0 : Math.min(gap, 2 * SECOND)
      clock += step
      for (const c of ctx.closed || []) for (const [k, i] of [...items]) {
        if (i.place.pane === c.pane && i.place.sock === c.sock) remove(k)
      }
      for (const i of items.values()) {
        const looking = ctx.focusedPane != null && i.place.pane === ctx.focusedPane && i.place.sock === ctx.focusedSock
        i.looking = looking ? i.looking + step : 0
        i.lookingNow = looking
        if (i.looking >= T.dwell) i.seen = true
      }
      if (paused) return view(true)

      if (pounding && clock >= pounding.until) pounding = null
      if (!pounding && config.nagMinutes > 0) {
        const due = [...items.values()].filter((i) => !i.nagged && i.place.tty && clock - i.arrived >= config.nagMinutes * 60 * SECOND
          && !(i.lookingNow && ctx.typedAgo != null && ctx.typedAgo < T.typing)).sort((a, b) => a.arrived - b.arrived)[0]
        if (due) { due.nagged = true; pounding = { key: due.key, until: clock + T.pound } }
      }

      // Agents that are stuck go first, then oldest first.
      // An item you are already looking at waits out the dwell time before the cat moves.
      const ready = [...items.values()].filter((i) => i.place.tty && showing(i) && (i.headSince !== null || !i.lookingNow || i.seen))
        .sort((a, b) => blocked(b) - blocked(a) || a.arrived - b.arrived)
      const head = ready[0]
      if ((head ? head.key : null) !== headKey) {
        headKey = head ? head.key : null
        if (head) head.headSince = clock
      }
      return view(false)
    }

    function moodOf(i) {
      const t = clock - i.headSince
      if (blocked(i)) return i.seen ? 'stuck' : t < T.sass ? 'stuck tap' : 'stuck sass'
      if (t < T.huff) return 'tap'
      if (t < T.tantrum) return 'tap huff'
      return t < T.tantrum + T.tantrumLasts ? 'mad' : 'wait'
    }

    function view(paused) {
      const list = [...items.values()].filter((i) => clock >= i.showAt || i.nagged)
        .sort((a, b) => blocked(b) - blocked(a) || a.arrived - b.arrived)
        .map((i) => ({ key: i.key, agent: AGENTS[i.agent], kind: i.kind, seen: i.seen, place: i.place }))
      const out = { mood: 'sleep', key: null, place: null, agent: null, kind: null, waiting: list.length, paused, items: list }
      if (paused) return out
      const shown = pounding ? items.get(pounding.key) : clock < happyUntil ? null : items.get(headKey)
      if (!shown) {
        if (clock < happyUntil) Object.assign(out, { mood: 'happy', place: happyPlace })
        return out
      }
      const mood = pounding ? (blocked(shown) ? 'stuck pound' : 'pound') : moodOf(shown)
      return Object.assign(out, { mood, key: shown.key, place: shown.place, agent: AGENTS[shown.agent], kind: shown.kind })
    }

    return {
      event, tick,
      // Call after the jump to the pane was confirmed.
      opened(key) { const i = items.get(key); if (i) { i.seen = true; if (pounding && pounding.key === key) pounding = null } },
      dismiss(key) { remove(key) },
      snooze(now, minutes) { snoozedUntil = minutes > 0 ? now + minutes * 60 * SECOND : 0 },
      configure(next) { Object.assign(config, next) },
    }
  }

  const api = { createBrain, createTabMemory, tabStyle, tabCenter, meaning, T }
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.PawTap = api
})(typeof globalThis !== 'undefined' ? globalThis : this)
