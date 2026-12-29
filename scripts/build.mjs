// Builds dist/PawTap.app for Apple silicon and Intel. Needs Apple's command line tools.
import { execFile, execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { builtApp, packageRoot } from '../src/paths.mjs'

const run = promisify(execFile)
const { version } = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'))
const work = mkdtempSync(join(tmpdir(), 'pawtap-build-'))
const macos = join(builtApp, 'Contents', 'MacOS'), resources = join(builtApp, 'Contents', 'Resources')
const programs = { PawTap: 'App.swift', 'pawtap-hook': 'Hook.swift' }
try {
  await Promise.all(Object.entries(programs).flatMap(([name, source]) => ['arm64', 'x86_64'].map((arch) =>
    run('swiftc', ['-O', '-swift-version', '5', '-target', `${arch}-apple-macosx13.0`, join(packageRoot, 'native', source), '-o', join(work, `${name}-${arch}`)]))))
  rmSync(join(packageRoot, 'dist'), { recursive: true, force: true })
  mkdirSync(macos, { recursive: true }); mkdirSync(resources, { recursive: true })
  for (const name of Object.keys(programs)) {
    execFileSync('lipo', ['-create', join(work, `${name}-arm64`), join(work, `${name}-x86_64`), '-output', join(macos, name)])
    execFileSync('strip', ['-x', join(macos, name)], { stdio: 'ignore' })
    chmodSync(join(macos, name), 0o755)
  }
  for (const file of ['brain.cjs', 'cat.html']) copyFileSync(join(packageRoot, 'app', file), join(resources, file))
  writeFileSync(join(builtApp, 'Contents', 'Info.plist'), readFileSync(join(packageRoot, 'native', 'Info.plist'), 'utf8').replaceAll('__VERSION__', version))
  execFileSync('codesign', ['--force', '--sign', '-', join(macos, 'pawtap-hook')], { stdio: 'ignore' })
  execFileSync('codesign', ['--force', '--sign', '-', builtApp], { stdio: 'ignore' })
  console.error(`Built ${builtApp}`)
} finally { rmSync(work, { recursive: true, force: true }) }
