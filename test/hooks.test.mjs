import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync, lstatSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addHooks, hasHooks, readConfig, removeHooks, writeConfig } from '../src/hooks.mjs'

const hook = "/Users/o'neil/Library/Application Support/PawTap/PawTap.app/Contents/MacOS/pawtap-hook"
const mine = { type: 'command', command: '/opt/other/tool.sh', timeout: 10 }
const config = () => ({ model: 'x', hooks: { Stop: [{ hooks: [mine] }], PreToolUse: [{ matcher: 'Bash', hooks: [mine] }], Empty: [] }, zeta: [1] })
const temp = (t) => { const d = mkdtempSync(join(tmpdir(), 'pawtap-test-')); t.after(() => rmSync(d, { recursive: true, force: true })); return d }

for (const agent of ['claude', 'codex', 'agy']) {
  test(`${agent}: adding twice changes nothing more, and removing restores the original`, () => {
    const start = agent === 'agy' ? { lint: { PostToolUse: [{ matcher: 'x', hooks: [mine] }] } } : config()
    const once = addHooks(agent, start, hook, { version: '2.1.354' })
    assert.ok(hasHooks(once))
    assert.deepEqual(addHooks(agent, once, hook, { version: '2.1.354' }), once)
    assert.deepEqual(removeHooks(agent, once), start)
    assert.deepEqual(removeHooks(agent, addHooks(agent, {}, hook)), {})
  })
}

test('existing hooks keep their position, which Codex uses to remember trust', () => {
  const next = addHooks('codex', config(), hook)
  assert.deepEqual(next.hooks.Stop[0], { hooks: [mine] })
  assert.equal(next.hooks.Stop.length, 2)
  assert.deepEqual(next.hooks.PreToolUse, config().hooks.PreToolUse)
})

test('every hook carries the PawTap name', () => {
  for (const agent of ['claude', 'codex']) {
    for (const [event, groups] of Object.entries(addHooks(agent, {}, hook, { version: '2.1.354' }).hooks)) {
      assert.match(groups[0].hooks[0].statusMessage ?? '', /^PawTap: /, `${agent} ${event}`)
    }
  }
  assert.deepEqual(Object.keys(addHooks('agy', {}, hook)), ['pawtap'])
})

test('older Claude Code versions do not get the Interrupt hook', () => {
  assert.ok(!addHooks('claude', {}, hook, { version: '2.1.334' }).hooks.Interrupt)
  assert.ok(!addHooks('claude', {}, hook, {}).hooks.Interrupt)
  assert.ok(addHooks('claude', {}, hook, { version: '2.1.335' }).hooks.Interrupt)
  assert.ok(addHooks('claude', {}, hook, { version: '3.0.0' }).hooks.Interrupt)
})

test('writing keeps a backup, the file mode, the indent and a symlink', (t) => {
  const d = temp(t), real = join(d, 'real.json'), link = join(d, 'settings.json')
  const before = JSON.stringify(config(), null, 4)
  writeFileSync(real, before, { mode: 0o640 }); symlinkSync(real, link)
  const { text, config: read } = readConfig(link)
  const backup = writeConfig(link, text, addHooks('claude', read, hook))
  assert.equal(readFileSync(backup, 'utf8'), before)
  assert.ok(lstatSync(link).isSymbolicLink())
  assert.equal(statSync(real).mode & 0o777, 0o640)
  assert.match(readFileSync(real, 'utf8'), /^\{\n {4}"model"/)
  assert.ok(!readdirSync(d).some((f) => f.startsWith('.')))
})

test('a broken file or a file that changed is left alone', (t) => {
  const d = temp(t), file = join(d, 'settings.json')
  writeFileSync(file, '{ // a comment\n}')
  assert.throws(() => readConfig(file), /left it alone/)
  writeFileSync(file, '{"a":1}')
  const { text, config: read } = readConfig(file)
  writeFileSync(file, '{"a":2}')
  assert.throws(() => writeConfig(file, text, read), /changed while/)
  assert.equal(readFileSync(file, 'utf8'), '{"a":2}')
})
