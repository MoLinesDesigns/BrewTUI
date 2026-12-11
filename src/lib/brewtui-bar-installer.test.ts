import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockAccess = vi.fn();
const mockRm = vi.fn();
const mockRename = vi.fn();
const mockMkdtemp = vi.fn();
const mockLstat = vi.fn();
const APP_PATH = '/Applications/BrewTUI-Bar.app';
const STAGING = '/Applications/.brewtui-bar-test';
const EXTRACTED = `${STAGING}/extracted`;
const STAGED_APP = `${EXTRACTED}/BrewTUI-Bar.app`;
const PREVIOUS_APP = `${STAGING}/previous.app`;
const CODESIGN = '/usr/bin/codesign';
const mockReadFile = vi.fn();
const mockFetch = vi.fn();
const mockCreateWriteStream = vi.fn();
const mockPipeline = vi.fn();
const mockExecFile = vi.fn();

vi.mock('node:fs/promises', () => ({
  rm: (...args: unknown[]) => mockRm(...args),
  access: (...args: unknown[]) => mockAccess(...args),
  readFile: (...args: unknown[]) => mockReadFile(...args),
  rename: (...args: unknown[]) => mockRename(...args),
  mkdtemp: (...args: unknown[]) => mockMkdtemp(...args),
  lstat: (...args: unknown[]) => mockLstat(...args),
}));

vi.mock('node:fs', () => ({
  createWriteStream: (...args: unknown[]) => mockCreateWriteStream(...args),
}));

vi.mock('node:stream/promises', () => ({
  pipeline: (...args: unknown[]) => mockPipeline(...args),
}));

vi.mock('node:child_process', () => ({
  execFile: (file: string, args: string[], cb: (err: Error | null, out: { stdout: string; stderr: string }) => void) => {
    mockExecFile(file, args)
      .then((stdout: string) => cb(null, { stdout, stderr: '' }))
      .catch((err: Error) => cb(err, { stdout: '', stderr: '' }));
  },
}));

vi.mock('./fetch-timeout.js', () => ({
  fetchWithTimeout: (...args: unknown[]) => mockFetch(...args),
}));

vi.mock('../i18n/index.js', () => ({
  t: (k: string, vars?: Record<string, unknown>) => vars?.error || vars?.path ? `${k}: ${vars.error ?? vars.path}` : k,
}));

const ORIGINAL_PLATFORM = process.platform;

function setPlatform(p: NodeJS.Platform) {
  Object.defineProperty(process, 'platform', { value: p });
}

beforeEach(() => {
  mockAccess.mockReset();
  mockRm.mockReset().mockResolvedValue(undefined);
  mockRename.mockReset().mockResolvedValue(undefined);
  mockMkdtemp.mockReset().mockResolvedValue(STAGING);
  mockLstat.mockReset().mockResolvedValue({ isDirectory: () => true });
  mockReadFile.mockReset();
  mockFetch.mockReset();
  mockCreateWriteStream.mockReset().mockReturnValue({});
  mockPipeline.mockReset().mockResolvedValue(undefined);
  // Default execFile returns empty stdout. The bundle-ID guard uses
  // `defaults read … CFBundleIdentifier`; an empty response is treated as
  // unknown, so unrelated tests don't accidentally trip the foreign-bundle
  // path. Tests that exercise pgrep/osascript/etc. override per-call.
  mockExecFile.mockReset().mockResolvedValue('');
});

afterEach(() => {
  setPlatform(ORIGINAL_PLATFORM);
  vi.resetModules();
});

describe('brewtui-bar-installer: isBrewTUIBarInstalled', () => {
  it('returns true when /Applications/BrewTUI-Bar.app is reachable', async () => {
    mockAccess.mockResolvedValue(undefined);
    const { isBrewTUIBarInstalled } = await import('./brewtui-bar-installer.js');
    expect(await isBrewTUIBarInstalled()).toBe(true);
  });

  it('returns false when access throws', async () => {
    mockAccess.mockRejectedValue(new Error('ENOENT'));
    const { isBrewTUIBarInstalled } = await import('./brewtui-bar-installer.js');
    expect(await isBrewTUIBarInstalled()).toBe(false);
  });
});

describe('brewtui-bar-installer: installBrewTUIBar gating', () => {
  it('rejects when not running on macOS', async () => {
    setPlatform('linux');
    const { installBrewTUIBar } = await import('./brewtui-bar-installer.js');
    await expect(installBrewTUIBar(true, false)).rejects.toThrow(/cli_brewtuibarMacOnly/);
  });

  // 2.1.0: Pro gate removed. Free users get the bundle and see the in-app
  // upgrade prompt. We keep this test to pin that behaviour explicitly.
  it('does not gate on isPro (Free users install the same bundle)', async () => {
    setPlatform('darwin');
    mockAccess.mockRejectedValue(new Error('ENOENT')); // not installed
    mockFetch.mockResolvedValue({
      ok: true,
      body: new ReadableStream({ start(c) { c.close(); } }),
      headers: { get: () => '0' },
    });
    mockReadFile.mockResolvedValue(Buffer.from('zip-bytes'));
    mockExecFile.mockResolvedValue('');
    const { installBrewTUIBar } = await import('./brewtui-bar-installer.js');
    // No throw on integrity guard alone — the SHA-256 check kicks in next,
    // so we only assert that the early "ProRequired" guard is gone.
    await expect(installBrewTUIBar(false, false)).rejects.not.toThrow(/cli_brewtuibarProRequired/);
  });

  it('rejects when already installed and force is false', async () => {
    setPlatform('darwin');
    mockAccess.mockResolvedValue(undefined);
    const { installBrewTUIBar } = await import('./brewtui-bar-installer.js');
    await expect(installBrewTUIBar(true, false)).rejects.toThrow(/cli_brewtuibarAlreadyInstalled/);
  });

  it('refuses to touch /Applications/BrewTUI-Bar.app when its bundle ID is foreign', async () => {
    setPlatform('darwin');
    mockAccess.mockResolvedValue(undefined); // installed
    mockExecFile.mockImplementation(async (cmd: string, args: string[]) => {
      if (cmd === 'defaults' && args[0] === 'read') return 'com.example.someone-else\n';
      return '';
    });
    const { installBrewTUIBar } = await import('./brewtui-bar-installer.js');
    await expect(installBrewTUIBar(true, true)).rejects.toThrow(/cli_brewtuibarForeignBundle/);
    // ditto must never be invoked when the bundle ID is foreign
    const dittoCalls = mockExecFile.mock.calls.filter((c) => c[0] === 'ditto');
    expect(dittoCalls.length).toBe(0);
  });
});

function setupDownload(hashLine?: string) {
  setPlatform('darwin');
  mockAccess.mockRejectedValue(new Error('ENOENT'));
  mockFetch.mockImplementation(async (url: string) => {
    if (url.endsWith('.sha256')) {
      return hashLine === undefined ? { ok: false } : { ok: true, text: async () => hashLine };
    }
    return {
      ok: true,
      body: new ReadableStream({ start(c) { c.close(); } }),
      headers: { get: () => '0' },
    };
  });
  mockReadFile.mockResolvedValue(Buffer.from('zip-bytes'));
}

function setupVerifiedChecksum() {
  setupDownload(createHash('sha256').update('zip-bytes').digest('hex') + '  BrewTUI-Bar.app.zip');
}

describe('brewtui-bar-installer: integrity', () => {
  it('refuses to install when the SHA-256 checksum is unavailable', async () => {
    setupDownload();
    const { installBrewTUIBar } = await import('./brewtui-bar-installer.js');
    await expect(installBrewTUIBar(true, false)).rejects.toThrow(/SHA-256 checksum unavailable/);
    // ditto must not have been invoked
    expect(mockExecFile).not.toHaveBeenCalled();
  });

  it('refuses to install when the SHA-256 hash does not match', async () => {
    setupDownload('a'.repeat(64) + '  BrewTUI-Bar.app.zip');
    const { installBrewTUIBar } = await import('./brewtui-bar-installer.js');
    await expect(installBrewTUIBar(true, false)).rejects.toThrow(/SHA-256 mismatch/);
    expect(mockExecFile).not.toHaveBeenCalled();
    expect(mockRm).toHaveBeenCalledWith(STAGING, { recursive: true, force: true });
  });

  it('refuses to install when the SHA-256 hash is malformed', async () => {
    setupDownload('not-a-hash');
    const { installBrewTUIBar } = await import('./brewtui-bar-installer.js');
    await expect(installBrewTUIBar(true, false)).rejects.toThrow(/SHA-256 checksum unavailable/);
  });

  it('rejects downloads exceeding the 200 MB Content-Length cap', async () => {
    setPlatform('darwin');
    mockAccess.mockRejectedValue(new Error('ENOENT'));
    mockFetch.mockResolvedValue({
      ok: true,
      body: new ReadableStream({ start(c) { c.close(); } }),
      headers: { get: () => String(300 * 1024 * 1024) }, // 300 MB
    });
    const { installBrewTUIBar } = await import('./brewtui-bar-installer.js');
    await expect(installBrewTUIBar(true, false)).rejects.toThrow(/200 MB size limit/);
  });
});

describe('brewtui-bar-installer: Developer ID', () => {
  it('verifies the extracted app before moving it into /Applications', async () => {
    setupVerifiedChecksum();
    const { installBrewTUIBar } = await import('./brewtui-bar-installer.js');
    await installBrewTUIBar(false, false);

    expect(mockExecFile).toHaveBeenCalledWith('/usr/bin/ditto', ['-xk', `${STAGING}/BrewTUI-Bar.app.zip`, EXTRACTED]);
    expect(mockExecFile).toHaveBeenCalledWith(CODESIGN, [
      '--verify', '--deep', '--strict', '--all-architectures',
      expect.stringMatching(/^-R=anchor apple generic and identifier "com\.molinesdesigns\.brewtuibar".*certificate leaf\[subject\.OU\] = "GD6M44DYPQ"$/),
      STAGED_APP,
    ]);
    const signatureIndex = mockExecFile.mock.calls.findIndex(([cmd]) => cmd === CODESIGN);
    expect(mockExecFile.mock.invocationCallOrder[signatureIndex]).toBeLessThan(mockRename.mock.invocationCallOrder[0]!);
    expect(mockRename).toHaveBeenCalledExactlyOnceWith(STAGED_APP, APP_PATH);
  });

  it('leaves the installed app running when the checksum matches but the signature fails', async () => {
    setupVerifiedChecksum();
    mockAccess.mockResolvedValue(undefined);
    mockExecFile.mockImplementation(async (cmd: string) => {
      if (cmd === CODESIGN) throw new Error('test-requirement: failed to satisfy code requirement(s)');
      if (cmd === 'defaults') return 'com.molinesdesigns.brewtuibar';
      return '';
    });
    const { installBrewTUIBar } = await import('./brewtui-bar-installer.js');
    await expect(installBrewTUIBar(true, true)).rejects.toThrow('cli_brewtuibarUntrustedSignature');

    expect(mockExecFile.mock.calls.map(([cmd]) => cmd)).toEqual(['defaults', '/usr/bin/ditto', CODESIGN]);
    expect(mockRename).not.toHaveBeenCalled();
    expect(mockRm).toHaveBeenCalledExactlyOnceWith(STAGING, { recursive: true, force: true });
  });

  it('does not open a bundle already in /Applications if its signature fails', async () => {
    setPlatform('darwin');
    mockAccess.mockResolvedValue(undefined);
    mockExecFile.mockRejectedValue(new Error('invalid signature'));
    const { launchBrewTUIBar } = await import('./brewtui-bar-installer.js');
    await expect(launchBrewTUIBar()).rejects.toThrow('cli_brewtuibarUntrustedSignature');
    expect(mockExecFile).toHaveBeenCalledExactlyOnceWith(CODESIGN, expect.arrayContaining([APP_PATH]));
  });

  it('rejects a symlink at the extracted bundle root before moving it', async () => {
    setupVerifiedChecksum();
    mockLstat.mockResolvedValue({ isDirectory: () => false });
    const { installBrewTUIBar } = await import('./brewtui-bar-installer.js');
    await expect(installBrewTUIBar(true, false)).rejects.toThrow('cli_brewtuibarUntrustedSignature');
    expect(mockExecFile.mock.calls.map(([cmd]) => cmd)).toEqual(['/usr/bin/ditto']);
    expect(mockRename).not.toHaveBeenCalled();
  });
});

describe('brewtui-bar-installer: replacement', () => {
  it('verifies the update before quitting and the installed copy before relaunching', async () => {
    setupVerifiedChecksum();
    mockAccess.mockResolvedValue(undefined);
    let pgrepCalls = 0;
    mockExecFile.mockImplementation(async (cmd: string) => {
      if (cmd === 'pgrep') return ++pgrepCalls === 1 ? '12345\n' : '';
      return '';
    });
    const { installBrewTUIBar } = await import('./brewtui-bar-installer.js');
    await installBrewTUIBar(true, true);

    const effects = mockExecFile.mock.calls.map(([cmd]) => cmd)
      .filter((cmd) => cmd !== 'defaults' && cmd !== 'pgrep');
    expect(effects).toEqual(['/usr/bin/ditto', CODESIGN, 'osascript', CODESIGN, '/usr/bin/open']);
    expect(mockRename.mock.calls).toEqual([[APP_PATH, PREVIOUS_APP], [STAGED_APP, APP_PATH]]);
    expect(mockExecFile).toHaveBeenLastCalledWith('/usr/bin/open', ['-g', '-a', APP_PATH]);
  });

  it('restores the previous app if moving the verified bundle fails', async () => {
    setupVerifiedChecksum();
    mockAccess.mockResolvedValue(undefined);
    mockRename.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('move failed'));
    const { installBrewTUIBar } = await import('./brewtui-bar-installer.js');
    await expect(installBrewTUIBar(true, true)).rejects.toThrow('move failed');
    expect(mockRename.mock.calls).toEqual([[APP_PATH, PREVIOUS_APP], [STAGED_APP, APP_PATH], [PREVIOUS_APP, APP_PATH]]);
    expect(mockRm).toHaveBeenCalledExactlyOnceWith(STAGING, { recursive: true, force: true });
  });

  it('keeps the previous bundle on disk if restoring it also fails', async () => {
    setupVerifiedChecksum();
    mockAccess.mockResolvedValue(undefined);
    mockRename.mockResolvedValueOnce(undefined).mockRejectedValue(new Error('move failed'));
    const { installBrewTUIBar } = await import('./brewtui-bar-installer.js');
    await expect(installBrewTUIBar(true, true)).rejects.toThrow(`cli_brewtuibarRestoreFailed: ${PREVIOUS_APP}`);
    expect(mockRm).not.toHaveBeenCalled();
  });

  it('does not quit or relaunch when BrewTUI-Bar is not running', async () => {
    setupVerifiedChecksum();
    const { installBrewTUIBar } = await import('./brewtui-bar-installer.js');
    await installBrewTUIBar(true, false);

    const calls = mockExecFile.mock.calls.map(([cmd]) => cmd);
    expect(calls).not.toContain('osascript');
    expect(calls).not.toContain('/usr/bin/open');
  });
});

describe('brewtui-bar-installer: uninstallBrewTUIBar', () => {
  it('rejects when BrewTUI-Bar is not installed', async () => {
    mockAccess.mockRejectedValue(new Error('ENOENT'));
    const { uninstallBrewTUIBar } = await import('./brewtui-bar-installer.js');
    await expect(uninstallBrewTUIBar()).rejects.toThrow(/cli_brewtuibarNotInstalled/);
  });

  it('removes the app bundle when installed', async () => {
    mockAccess.mockResolvedValue(undefined);
    const { uninstallBrewTUIBar } = await import('./brewtui-bar-installer.js');
    await uninstallBrewTUIBar();
    expect(mockRm).toHaveBeenCalledWith('/Applications/BrewTUI-Bar.app', expect.objectContaining({ recursive: true, force: true }));
  });
});
