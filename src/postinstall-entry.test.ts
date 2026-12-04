import { copyFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

describe('unbuilt postinstall entry', () => {
  function run(global: boolean, built: boolean) {
    const root = mkdtempSync(join(tmpdir(), 'brewtui-postinstall-'));
    try {
      mkdirSync(join(root, 'bin'));
      writeFileSync(join(root, 'package.json'), '{"type":"module"}');
      copyFileSync(new URL('../bin/postinstall.js', import.meta.url), join(root, 'bin', 'postinstall.js'));
      if (built) {
        mkdirSync(join(root, 'build'));
        writeFileSync(join(root, 'build', 'postinstall.js'), 'export async function runPostinstall() { process.stdout.write("installer called"); }');
      }
      return spawnSync(process.execPath, [join(root, 'bin', 'postinstall.js')], {
        encoding: 'utf8', env: { ...process.env, npm_config_global: String(global) },
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  it('lets npm ci install a source checkout without a build directory', () => {
    const result = run(false, false);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toBe('');
  });

  it('does not run the app installer during a local install with existing build output', () => {
    const result = run(false, true);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
  });

  it('runs the compiled installer only for global macOS installs', () => {
    const result = run(true, true);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(process.platform === 'darwin' ? 'installer called' : '');
  });
});
