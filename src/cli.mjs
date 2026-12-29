import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { addHooks, hasHooks, readConfig, removeHooks, writeConfig } from './hooks.mjs'
import { builtApp, packageRoot, paths } from './paths.mjs'

const NAMES = { claude: 'Claude Code', codex: 'Codex', agy: 'agy' }
const HELP = `PawTap: a desktop cat that tells you when a coding agent is waiting for you.

  pawtap setup       Install the cat and connect it to Claude Code, Codex and agy
  pawtap demo        See what an approval request looks like
  pawtap status      Show what is running and who is waiting
  pawtap start       Wake the cat up
  pawtap stop        Send it home
  pawtap login on    Start with the Mac (or: login off)
  pawtap uninstall   Disconnect the agents and remove the app

Options for setup:
  --only claude,codex,agy   Connect just these
  --yes                     Do not ask before editing the hook files
  --dry-run                 Show the changes and stop`

const say = (line = '') => console.log(line)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const short = (path) => path.replace(homedir(), '~')

function running(p) {
  try {
    const state = JSON.parse(readFileSync(p.state, 'utf8'))
    process.kill(state.pid, 0)
    // The number may belong to another program by now.
    const name = execFileSync('ps', ['-o', 'comm=', '-p', String(state.pid)], { encoding: 'utf8' }).trim()
    return name.endsWith('/PawTap') ? state : null
  } catch { return null }
}

async function stop(p) {
  const state = running(p)
  if (!state) return false
  process.kill(state.pid, 'SIGTERM')
  for (let i = 0; i < 30 && running(p); i++) await sleep(100)
  return true
}

async function start(p) {
  if (running(p)) return true
  if (!existsSync(p.binary)) return false
  const log = openSync(join(p.dir, 'pawtap.log'), 'w', 0o600)
  spawn(p.binary, [], { detached: true, stdio: ['ignore', log, log] }).unref()
  for (let i = 0; i < 50 && !running(p); i++) await sleep(100)
  return Boolean(running(p))
}

function installApp(p) {
  if (!existsSync(builtApp)) throw new Error('This copy of PawTap has no built app. Run "npm run build" first.')
  mkdirSync(p.dir, { recursive: true, mode: 0o700 })
  chmodSync(p.dir, 0o700)
  const next = p.app + '.new'
  rmSync(next, { recursive: true, force: true })
  cpSync(builtApp, next, { recursive: true })
  rmSync(p.app, { recursive: true, force: true })
  renameSync(next, p.app)
}

const onPath = (name) => spawnSync('/usr/bin/which', [name], { encoding: 'utf8' }).stdout.trim() !== ''
function claudeVersion() {
  const out = spawnSync('claude', ['--version'], { encoding: 'utf8', timeout: 10_000 }).stdout ?? ''
  return /\d+\.\d+\.\d+/.exec(out)?.[0]
}
const installed = (p) => Object.keys(NAMES).filter((a) => existsSync(p[a]) || onPath(a))

async function setup(p, args) {
  const dry = args.includes('--dry-run')
  const at = args.indexOf('--only')
  let agents = installed(p)
  if (at >= 0) {
    agents = (args[at + 1] ?? '').split(',').filter(Boolean)
    const wrong = agents.filter((a) => !NAMES[a])
    if (!agents.length || wrong.length) { console.error(`--only takes claude, codex or agy${wrong.length ? `, not ${wrong.join(', ')}` : ''}.`); return 2 }
  }
  if (!agents.length) { console.error('PawTap could not find Claude Code, Codex or agy on this Mac.'); return 1 }

  // Read and check every file before changing any of them.
  const version = agents.includes('claude') ? claudeVersion() : undefined
  const plans = agents.map((agent) => {
    const { text, config } = readConfig(p[agent])
    const next = addHooks(agent, config, p.hook, { version })
    return { agent, file: p[agent], text, next, same: JSON.stringify(config) === JSON.stringify(next) }
  })
  say('PawTap will add its hooks to:')
  for (const x of plans) say(`  ${NAMES[x.agent].padEnd(12)} ${short(x.file)}${x.same ? '  (already connected)' : x.text === null ? '  (new file)' : ''}`)
  say('\nThe hooks tell the cat when an agent finishes, fails or needs you. They do not pass on')
  say('your prompts, answers or commands, and they never approve anything for you.')
  if (dry) { say('\nDry run: nothing was changed.'); return 0 }
  if (!args.includes('--yes') && plans.some((x) => !x.same)) {
    if (!process.stdin.isTTY) { console.error('\nRun this in a terminal, or add --yes to allow the edits.'); return 2 }
    const ask = createInterface({ input: process.stdin, output: process.stdout })
    const answer = await ask.question('\nGo ahead? [y/N] ')
    ask.close()
    if (!/^y(es)?$/i.test(answer.trim())) { say('Nothing was changed.'); return 0 }
  }
  await stop(p)
  installApp(p)
  for (const x of plans) {
    if (x.same) continue
    const backup = writeConfig(x.file, x.text, x.next)
    if (backup) say(`  Saved the original as ${short(backup)}`)
  }
  if (!(await start(p))) { console.error(`The cat did not start. See ${short(join(p.dir, 'pawtap.log'))}`); return 1 }
  say('\nThe cat is awake. Look for it in the bottom right corner, and for the paw in the menu bar.')
  if (plans.some((x) => x.agent === 'codex' && !x.same)) say('Codex needs one more step: type /hooks in Codex and trust the new PawTap entries.')
  say('Agents that are already open may need a restart. Try it with: pawtap demo')
  return 0
}

async function demo(p) {
  if (!running(p) && !(await start(p))) { console.error('Run "pawtap setup" first.'); return 1 }
  const send = (hook_event_name) => spawnSync(p.hook, ['claude'], { input: JSON.stringify({ hook_event_name, session_id: 'pawtap-demo', tool_name: 'Bash' }) })
  send('PermissionRequest')
  say('Pretending Claude Code needs your approval. Watch the cat for 20 seconds...')
  await sleep(20_000)
  send('UserPromptSubmit')
  say('And now you answered.')
  return 0
}

function status(p) {
  const state = running(p)
  say(state ? `Awake (version ${state.version}). ${state.items.length ? '' : 'Nobody is waiting for you.'}`.trim() : existsSync(p.app) ? 'Asleep. Run "pawtap start" to wake it.' : 'Not installed. Run "pawtap setup".')
  for (const i of state?.items ?? []) say(`  ${i.agent}: ${i.kind}${i.seen ? ', seen but no reply yet' : ''}${i.pane === null ? '' : ` (WezTerm pane ${i.pane})`}`)
  if (state?.still) say('Reduce Motion is on, so the cat stays still. You can change that in the paw menu.')
  for (const agent of Object.keys(NAMES)) {
    let answer
    try { answer = hasHooks(readConfig(p[agent]).config) ? 'connected' : 'not connected' } catch { answer = 'its hook file could not be read' }
    say(`  ${NAMES[agent].padEnd(12)} ${answer}`)
  }
  return 0
}

const xml = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
function login(p, choice) {
  if (!['on', 'off'].includes(choice)) { console.error('Use: pawtap login on, or pawtap login off'); return 2 }
  if (choice === 'off') { rmSync(p.launchAgent, { force: true }); say('PawTap will not start with the Mac.'); return 0 }
  if (!existsSync(p.binary)) { console.error('Run "pawtap setup" first.'); return 1 }
  mkdirSync(dirname(p.launchAgent), { recursive: true })
  writeFileSync(p.launchAgent, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>com.pawtap.app</string>
<key>ProgramArguments</key><array><string>${xml(p.binary)}</string></array>
<key>RunAtLoad</key><true/>
<key>LimitLoadToSessionType</key><string>Aqua</string>
</dict></plist>
`)
  say('PawTap will start the next time you log in.')
  return 0
}

async function uninstall(p) {
  let trouble = false
  for (const agent of Object.keys(NAMES)) {
    try {
      const { text, config } = readConfig(p[agent])
      if (text === null || !hasHooks(config)) continue
      writeConfig(p[agent], text, removeHooks(agent, config))
      say(`Disconnected ${NAMES[agent]}.`)
    } catch (error) { trouble = true; console.error(error.message) }
  }
  await stop(p)
  rmSync(p.launchAgent, { force: true })
  if (trouble) { console.error('The app was kept, because a hook file still points at it.'); return 1 }
  for (const name of ['PawTap.app', 'pawtap.sock', 'state.json', 'config.json', 'pawtap.log', 'lock']) rmSync(join(p.dir, name), { recursive: true, force: true })
  say('PawTap is gone. To remove the command too: npm uninstall -g pawtap')
  return 0
}

export async function main(args, p = paths()) {
  const [name, ...rest] = args
  if (name === '--version' || name === '-v') { say(JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')).version); return 0 }
  if (!name || name === 'help' || name === '--help' || name === '-h') { say(HELP); return 0 }
  if (process.platform !== 'darwin') { console.error('PawTap only runs on macOS.'); return 1 }
  try {
    switch (name) {
      case 'setup': return await setup(p, rest)
      case 'demo': return await demo(p)
      case 'status': return status(p)
      case 'start':
        if (await start(p)) { say('The cat is awake.'); return 0 }
        console.error(existsSync(p.binary) ? 'The cat did not start.' : 'Run "pawtap setup" first.'); return 1
      case 'stop': say((await stop(p)) ? 'The cat went home.' : 'The cat was not running.'); return 0
      case 'login': return login(p, rest[0])
      case 'uninstall': return await uninstall(p)
      default: console.error(`Unknown command: ${name}\n\n${HELP}`); return 2
    }
  } catch (error) { console.error(error.message); return 1 }
}
