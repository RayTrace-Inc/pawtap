import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
export const builtApp = join(packageRoot, 'dist', 'PawTap.app')

// Everything PawTap keeps on the Mac lives in one folder, so the hook path stays
// the same when Node or the npm package is updated.
export function paths(home = homedir()) {
  const dir = process.env.PAWTAP_DIR || join(home, 'Library', 'Application Support', 'PawTap')
  return {
    dir,
    app: join(dir, 'PawTap.app'),
    binary: join(dir, 'PawTap.app', 'Contents', 'MacOS', 'PawTap'),
    hook: join(dir, 'PawTap.app', 'Contents', 'MacOS', 'pawtap-hook'),
    socket: join(dir, 'pawtap.sock'),
    state: join(dir, 'state.json'),
    launchAgent: join(home, 'Library', 'LaunchAgents', 'com.pawtap.app.plist'),
    claude: join(process.env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'settings.json'),
    codex: join(process.env.CODEX_HOME || join(home, '.codex'), 'hooks.json'),
    agy: join(home, '.gemini', 'config', 'hooks.json'),
  }
}
