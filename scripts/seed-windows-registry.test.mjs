import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { createTestScratch } from './lib/test-scratch.mjs'

test('Windows registry prewarm isolates binary copies and rejects incompatible worktrees',
  { skip: process.platform !== 'win32' || process.arch !== 'x64' }, async () => {
    const scratch = await createTestScratch('win-registry-seed-')
    try {
      const primary = path.join(scratch.root, 'primary')
      const linked = path.join(scratch.root, 'linked')
      const env = scratch.environment(process.env)
      for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key]
      await mkdir(primary)
      const git = (...args) => execFileSync('git', args, { cwd: primary, env, stdio: 'pipe', windowsHide: true })
      git('init', '--quiet')
      git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false',
        'commit', '--quiet', '--allow-empty', '-m', 'fixture')
      git('worktree', 'add', '--quiet', '--detach', linked)
      const lock = ['external', 'duplicate', 'duplicate', 'local'].map((name, index) =>
        '[[package]]\nname = "' + name + '"\n' + (index < 2 ? 'source = "registry+test"\n' : '')).join('\n')
      for (const dir of [primary, linked]) {
        for (const sub of ['design-studio', '.cargo', 'scripts']) await mkdir(path.join(dir, sub))
        await copyFile(new URL('seed-windows-registry.ps1', import.meta.url), path.join(dir, 'scripts/seed-windows-registry.ps1'))
        await writeFile(path.join(dir, '.cargo/config.toml'), '')
        await writeFile(path.join(dir, 'design-studio/Cargo.lock'), lock)
        await writeFile(path.join(dir, 'design-studio/Cargo.toml'), dir === linked ? 'different' : 'same')
      }
      const profile = 'design-studio/target/desktop-dev'
      const src = path.join(primary, profile)
      const dest = path.join(linked, profile)
      for (const sub of ['deps', 'build', '.fingerprint']) await mkdir(path.join(src, sub), { recursive: true })
      for (const file of ['.cargo-lock', '.cargo-artifact-lock', '.cargo-build-lock']) await writeFile(path.join(src, file), '')
      const valid = 'external-1111111111111111'
      for (const id of [valid, 'local-2222222222222222', 'duplicate-3333333333333333', 'other-4444444444444444']) {
        await mkdir(path.join(src, '.fingerprint', id))
        await writeFile(path.join(src, '.fingerprint', id, 'lib'), 'hash')
        await writeFile(path.join(src, 'deps', id + '.rlib'), 'old')
        await writeFile(path.join(src, 'deps', id + '.pdb'), 'skip')
      }
      const ps = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
      const args = ['-NoProfile', '-NonInteractive', '-File', 'scripts/seed-windows-registry.ps1']
      const run = (cwd, ...extra) => spawnSync(ps, [...args, ...extra], { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 20000 })
      assert.notEqual(run(primary).status, 0)
      assert.notEqual(run(linked).status, 0)
      await writeFile(path.join(linked, 'design-studio/Cargo.toml'), 'same')
      assert.notEqual(run(linked, '-WaitSeconds', '301').status, 0)
      const holder = spawn(ps, ['-NoProfile', '-NonInteractive', '-Command',
        "$h=[IO.File]::Open((Join-Path (Get-Location) '.cargo-build-lock'),'Open','Read','None'); try { [Console]::WriteLine('ready'); [Console]::ReadLine() } finally { $h.Dispose() }"],
      { cwd: src, env, windowsHide: true, timeout: 30000 })
      let result
      try {
        const [chunk] = await once(holder.stdout, 'data', { signal: AbortSignal.timeout(10000) })
        assert.equal(chunk.toString().trim(), 'ready')
        for (const params of [[], ['-WaitSeconds', '1']]) {
          const busy = run(linked, ...params)
          assert.notEqual(busy.status, 0)
          assert.match(busy.stderr, /Primary Cargo profile is busy/)
          await assert.rejects(stat(dest), { code: 'ENOENT' })
        }
        const waiter = spawn(ps, [...args, '-WaitSeconds', '12'], { cwd: linked, env, windowsHide: true, timeout: 16000 })
        let stdout = '', stderr = ''
        waiter.stdout.on('data', data => { stdout += data })
        waiter.stderr.on('data', data => { stderr += data })
        const done = once(waiter, 'close')
        const release = setTimeout(() => holder.stdin.end('\n'), 1200)
        const [code] = await done
        clearTimeout(release)
        assert.equal(code, 0, stderr)
        result = { stdout }
      } finally {
        if (!holder.stdin.writableEnded) holder.stdin.end('\n')
      }
      assert.equal(JSON.parse(result.stdout).files, 2)
      assert.deepEqual(await readdir(path.join(dest, 'deps')), [valid + '.rlib'])
      assert.deepEqual(await readdir(path.join(dest, '.fingerprint')), [valid])
      const file = 'deps/' + valid + '.rlib'
      assert.equal((await stat(path.join(src, file))).mtimeMs, (await stat(path.join(dest, file))).mtimeMs)
      await writeFile(path.join(dest, file), 'new')
      assert.equal(await readFile(path.join(src, file), 'utf8'), 'old')
      assert.notEqual(run(linked).status, 0)
      assert.equal(await readFile(path.join(dest, file), 'utf8'), 'new')
    } finally {
      await scratch.remove()
    }
  })
