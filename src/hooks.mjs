// Adds and removes PawTap's entries in each agent's hook file. Everything else
// in those files is left exactly as it was.
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

const MARK = 'pawtap-hook'
const quote = (path) => `'${path.replaceAll("'", `'\\''`)}'`
export const command = (hook, agent) => `${quote(hook)} ${agent}`
const ours = (handler) => typeof handler?.command === 'string' && handler.command.includes(MARK)

const EVENTS = {
  claude: [['Stop'], ['StopFailure'], ['Interrupt'], ['PermissionRequest', '*'], ['PreToolUse', 'AskUserQuestion'],
    ['PostToolUse', '*'], ['PostToolUseFailure', '*'], ['UserPromptSubmit'], ['SessionEnd']],
  codex: [['Stop'], ['Interrupt'], ['PermissionRequest'], ['PostToolUse'], ['UserPromptSubmit'], ['SessionEnd']],
}
// The name people see for each hook. Codex shows it in /hooks, and calls a hook
// without one "Unnamed hook". agy has no such field: its hooks sit under "pawtap".
const LABELS = {
  Stop: (name) => `${name} finished`,
  StopFailure: (name) => `${name} hit an error`,
  Interrupt: (name) => `you stopped ${name}`,
  PermissionRequest: (name) => `${name} needs your OK`,
  PreToolUse: (name) => `${name} has a question`,
  PostToolUse: (name) => `${name} is working again`,
  PostToolUseFailure: (name) => `${name} is working again`,
  UserPromptSubmit: () => 'you replied',
  SessionEnd: (name) => `${name} closed`,
}
const label = (agent, event) => `PawTap: tell the cat ${LABELS[event](agent === 'codex' ? 'Codex' : 'Claude Code')}`

// Claude Code added Interrupt in 2.1.335. Older versions do not know the name.
const atLeast = (version, wanted) => {
  const a = (version ?? '').split('.').map(Number), b = wanted.split('.').map(Number)
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== b[i]) return (a[i] || 0) > b[i]
  return true
}

export function addHooks(agent, config, hook, { version } = {}) {
  const next = removeHooks(agent, config)
  const run = command(hook, agent)
  if (agent === 'agy') {
    const plain = [{ type: 'command', command: run, timeout: 5 }]
    const question = [{ matcher: '^ask_question$', hooks: plain }]
    next.pawtap = { PreInvocation: plain, PreToolUse: question, PostToolUse: question, Stop: plain }
    return next
  }
  next.hooks ??= {}
  for (const [event, matcher] of EVENTS[agent]) {
    if (agent === 'claude' && event === 'Interrupt' && !atLeast(version, '2.1.335')) continue
    const short = event === 'SessionEnd' || event === 'Interrupt'
    const handler = { type: 'command', command: run, timeout: short ? 1 : 5, statusMessage: label(agent, event), ...(short ? {} : { async: true }) }
    // Appended last: Codex records trust by position, so existing hooks stay trusted.
    ;(next.hooks[event] ??= []).push({ ...(matcher ? { matcher } : {}), hooks: [handler] })
  }
  return next
}

export function removeHooks(agent, config) {
  const next = structuredClone(config)
  if (agent === 'agy') { delete next.pawtap; return next }
  for (const [event, groups] of Object.entries(next.hooks ?? {})) {
    if (!Array.isArray(groups)) continue
    const had = groups.some((g) => g?.hooks?.some?.(ours))
    if (!had) continue
    const kept = groups.map((g) => (g?.hooks?.some?.(ours) ? { ...g, hooks: g.hooks.filter((h) => !ours(h)) } : g))
      .filter((g) => !Array.isArray(g?.hooks) || g.hooks.length)
    if (kept.length) next.hooks[event] = kept
    else delete next.hooks[event]
  }
  if (next.hooks && !Object.keys(next.hooks).length && Object.keys(config.hooks ?? {}).length) delete next.hooks
  return next
}

export const hasHooks = (config) => JSON.stringify(config).includes(MARK)

export function readConfig(file) {
  if (!existsSync(file)) return { text: null, config: {} }
  const text = readFileSync(file, 'utf8')
  if (!text.trim()) return { text, config: {} }
  let config
  try { config = JSON.parse(text) } catch { throw new Error(`${file} is not plain JSON, so PawTap left it alone.`) }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error(`${file} does not hold a JSON object, so PawTap left it alone.`)
  return { text, config }
}

// Keeps a copy of the original, then swaps the new file in with one rename.
export function writeConfig(file, before, config, now = new Date()) {
  const target = existsSync(file) ? realpathSync(file) : file
  mkdirSync(dirname(target), { recursive: true })
  let backup = null, mode = 0o600
  if (before !== null) {
    if (readFileSync(target, 'utf8') !== before) throw new Error(`${file} changed while PawTap was editing it. Nothing was written; run setup again.`)
    mode = statSync(target).mode & 0o777
    backup = `${target}.before-pawtap-${now.toISOString().replace(/[:.]/g, '-')}`
    writeFileSync(backup, before, { mode, flag: 'wx' })
  }
  const indent = /^[{[]\r?\n([ \t]+)/.exec(before ?? '')?.[1] ?? 2
  const temp = join(dirname(target), `.${basename(target)}.pawtap-${process.pid}`)
  writeFileSync(temp, JSON.stringify(config, null, indent) + '\n', { mode })
  renameSync(temp, target)
  return backup
}
