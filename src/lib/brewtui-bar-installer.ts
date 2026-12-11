import { rm, access, lstat, mkdtemp, readFile, rename } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { t } from '../i18n/index.js';
import { fetchWithTimeout } from './fetch-timeout.js';

const execFileAsync = promisify(execFile);
const BREWTUIBAR_APP_PATH = '/Applications/BrewTUI-Bar.app';
const BREWTUIBAR_BUNDLE_ID = 'com.molinesdesigns.brewtuibar';
const BREWTUIBAR_PROCESS_NAME = 'BrewTUI-Bar';
// TN3127: pin the Apple-issued Developer ID Application identity and Team ID,
// so certificate renewals for the same team do not break updates.
const DEVELOPER_ID_REQUIREMENT = [
  'anchor apple generic',
  `identifier "${BREWTUIBAR_BUNDLE_ID}"`,
  'certificate 1[field.1.2.840.113635.100.6.2.6] exists',
  'certificate leaf[field.1.2.840.113635.100.6.1.13] exists',
  'certificate leaf[subject.OU] = "GD6M44DYPQ"',
].join(' and ');
const DOWNLOAD_URL = 'https://github.com/MoLinesDesigns/BrewTUI-Bar/releases/latest/download/BrewTUI-Bar.app.zip';
const MAX_SIZE = 200 * 1024 * 1024; // 200 MB

export async function isBrewTUIBarInstalled(): Promise<boolean> {
  try {
    await access(BREWTUIBAR_APP_PATH);
    return true;
  } catch {
    return false;
  }
}

/// Reads CFBundleIdentifier of an installed .app bundle. Used to detect when
/// another app has claimed a path we care about (e.g. a third-party clone at
/// /Applications/BrewTUI-Bar.app, or a foreign app sitting at the legacy
/// /Applications/BrewBar.app path). Exported so `doctor` can surface the
/// installed bundle ID in its diagnostic dump.
export async function bundleIdAt(appPath: string): Promise<string | null> {
  if (process.platform !== 'darwin') return null;
  try {
    const { stdout } = await execFileAsync('defaults', [
      'read',
      `${appPath}/Contents/Info.plist`,
      'CFBundleIdentifier',
    ]);
    return stdout.trim();
  } catch {
    return null;
  }
}

async function installedBundleId(): Promise<string | null> {
  return bundleIdAt(BREWTUIBAR_APP_PATH);
}

/// Returns true if the BrewTUI-Bar process is currently running.
/// Used by the installer to decide whether to quit + relaunch after an update.
export async function isBrewTUIBarRunning(): Promise<boolean> {
  if (process.platform !== 'darwin') return false;
  try {
    const { stdout } = await execFileAsync('pgrep', ['-x', BREWTUIBAR_PROCESS_NAME]);
    return stdout.trim().length > 0;
  } catch {
    // pgrep exits 1 when no match; that means "not running", not a failure.
    return false;
  }
}

/// Asks BrewTUI-Bar to quit gracefully (LSUIElement → no dialogs), then falls back
/// to pkill if it hasn't exited within 3 s. Moving the bundle while its old
/// process is still running can leave the menu bar and file watchers stale.
async function quitBrewTUIBar(): Promise<void> {
  if (process.platform !== 'darwin') return;
  try {
    await execFileAsync('osascript', ['-e', `tell application "${BREWTUIBAR_PROCESS_NAME}" to quit`]);
  } catch {
    /* osascript falla si la app no está registrada; pasamos a pkill */
  }
  for (let i = 0; i < 15; i++) {
    if (!(await isBrewTUIBarRunning())) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  try {
    await execFileAsync('pkill', ['-x', BREWTUIBAR_PROCESS_NAME]);
  } catch {
    /* nada que matar */
  }
}

async function verifyDeveloperID(appPath: string): Promise<void> {
  try {
    await execFileAsync('/usr/bin/codesign', [
      '--verify', '--deep', '--strict', '--all-architectures',
      `-R=${DEVELOPER_ID_REQUIREMENT}`, appPath,
    ]);
  } catch (error) {
    throw new Error(t('cli_brewtuibarUntrustedSignature'), { cause: error });
  }
}

async function checkInstallDestination(force: boolean): Promise<boolean> {
  if (!await isBrewTUIBarInstalled()) return false;
  const id = await installedBundleId();
  if (id && id !== BREWTUIBAR_BUNDLE_ID) {
    throw new Error(t('cli_brewtuibarForeignBundle', { id }));
  }
  if (!force) {
    throw new Error(t('cli_brewtuibarAlreadyInstalled'));
  }
  return true;
}

async function downloadVerifiedArchive(zipPath: string): Promise<void> {
  // Download zip (120s timeout for large binary)
  const res = await fetchWithTimeout(DOWNLOAD_URL, {}, 120_000);
  if (!res.ok || !res.body) {
    throw new Error(t('cli_brewtuibarDownloadFailed', { error: `HTTP ${res.status}` }));
  }

  // Reject downloads larger than 200 MB (from Content-Length header)
  const contentLength = Number(res.headers.get('content-length') ?? '0');
  if (contentLength > MAX_SIZE) {
    throw new Error(t('cli_brewtuibarDownloadFailed', { error: 'Download exceeds 200 MB size limit' }));
  }

  // EP-005: Track downloaded bytes during the stream
  let downloadedBytes = 0;

  // Progress reporting: TTYs get an in-place \r-updated line; non-TTYs (e.g.
  // brew install captures stdout into a log) get a chunked one-line-per-25%
  // report so the log stays readable. Either way, callers see the install
  // is progressing, not hanging.
  const isTTY = process.stdout.isTTY ?? false;
  let lastReportedQuarter = -1;

  function reportProgress(): void {
    const totalMB = contentLength > 0 ? (contentLength / 1024 / 1024).toFixed(1) : null;
    const doneMB = (downloadedBytes / 1024 / 1024).toFixed(1);
    const pct = contentLength > 0 ? Math.floor((downloadedBytes / contentLength) * 100) : -1;

    if (isTTY) {
      // Pad to 60 chars so the previous (possibly longer) line is fully erased.
      const line = totalMB
        ? `  ${doneMB} MB / ${totalMB} MB (${pct}%)`
        : `  ${doneMB} MB`;
      process.stdout.write('\r' + line.padEnd(60, ' '));
    } else if (pct >= 0) {
      const quarter = Math.floor(pct / 25);
      if (quarter > lastReportedQuarter) {
        lastReportedQuarter = quarter;
        console.log(`  ${pct}% (${doneMB} MB / ${totalMB} MB)`);
      }
    }
  }

  // Write to tmp file with byte counting
  const fileStream = createWriteStream(zipPath);
  const transformedBody = new ReadableStream({
    async start(controller) {
      const bodyReader = (res.body as ReadableStream<Uint8Array>).getReader();
      try {
        while (true) {
          const { done, value } = await bodyReader.read();
          if (done) break;
          downloadedBytes += value.length;
          if (downloadedBytes > MAX_SIZE) {
            controller.error(new Error('Download exceeds 200 MB limit'));
            return;
          }
          controller.enqueue(value);
          reportProgress();
        }
        controller.close();
      } catch (err) {
        controller.error(err);
      }
    },
  });
  await pipeline(transformedBody as unknown as NodeJS.ReadableStream, fileStream);
  // Newline so the next log line ('✔ installed…') starts clean after the \r line.
  if (isTTY) process.stdout.write('\n');

  // SEG-001: SHA-256 integrity check with proper error handling
  let expectedHash: string | null = null;
  try {
    const checksumRes = await fetchWithTimeout(`${DOWNLOAD_URL}.sha256`, {}, 15_000);
    if (checksumRes.ok) {
      const text = await checksumRes.text();
      // EP-009: Validate split result is defined
      const hash = text.trim().split(/\s+/)[0];
      // EP-010: Validate hash format
      if (hash && /^[0-9a-f]{64}$/i.test(hash)) {
        expectedHash = hash.toLowerCase();
      }
    }
  } catch {
    /* checksum file not available */
  }

  if (expectedHash) {
    const fileBuffer = await readFile(zipPath);
    const actual = createHash('sha256').update(fileBuffer).digest('hex');
    if (actual !== expectedHash) {
      throw new Error(t('cli_brewtuibarDownloadFailed', { error: 'SHA-256 mismatch: binary may have been tampered with' }));
    }
  } else {
    // NUEVO-003: Treat missing checksum as fatal — don't install unverified binaries
    throw new Error(t('cli_brewtuibarDownloadFailed', { error: 'SHA-256 checksum unavailable — cannot verify download integrity' }));
  }
}

/// Free and Pro users install the same bundle. Keep the legacy parameter for callers.
export async function installBrewTUIBar(_isPro: boolean, force = false): Promise<void> {
  if (process.platform !== 'darwin') {
    throw new Error(t('cli_brewtuibarMacOnly'));
  }
  await checkInstallDestination(force);

  // The private staging directory is on the application's volume, so the
  // verified bundle can be moved into place without copying into a live app.
  const staging = await mkdtemp(join(dirname(BREWTUIBAR_APP_PATH), '.brewtui-bar-'));
  const zipPath = join(staging, 'BrewTUI-Bar.app.zip');
  const extracted = join(staging, 'extracted');
  const stagedApp = join(extracted, basename(BREWTUIBAR_APP_PATH));
  const previousApp = join(staging, 'previous.app');
  let keepBackup = false;
  try {
    await downloadVerifiedArchive(zipPath);
    await execFileAsync('/usr/bin/ditto', ['-xk', zipPath, extracted]);
    // Reject a symlink at the bundle root. Moving it could change its target.
    if (!(await lstat(stagedApp)).isDirectory()) {
      throw new Error(t('cli_brewtuibarUntrustedSignature'));
    }
    await verifyDeveloperID(stagedApp);

    // Check again after the network requests, before stopping or moving anything.
    const replacing = await checkInstallDestination(force);
    const wasRunning = await isBrewTUIBarRunning();
    if (wasRunning) await quitBrewTUIBar();

    let backedUp = false;
    try {
      if (replacing) {
        await rename(BREWTUIBAR_APP_PATH, previousApp);
        backedUp = true;
      }
      await rename(stagedApp, BREWTUIBAR_APP_PATH);
    } catch (error) {
      if (backedUp) {
        try {
          await rename(previousApp, BREWTUIBAR_APP_PATH);
        } catch {
          keepBackup = true;
          throw new Error(t('cli_brewtuibarRestoreFailed', { path: previousApp }), { cause: error });
        }
      }
      if (replacing && wasRunning) await launchBrewTUIBar().catch(() => {});
      throw error;
    }

    if (wasRunning) await launchBrewTUIBar();
  } finally {
    if (!keepBackup) await rm(staging, { recursive: true, force: true }).catch(() => {});
  }
}

/// Launches BrewTUI-Bar detached from the parent process so it survives terminal close.
/// `open -g -a` runs the app in the background without bringing it to foreground.
export async function launchBrewTUIBar(): Promise<void> {
  if (process.platform !== 'darwin') return;
  if (!await isBrewTUIBarInstalled()) return;
  await verifyDeveloperID(BREWTUIBAR_APP_PATH);
  try {
    await execFileAsync('/usr/bin/open', ['-g', '-a', BREWTUIBAR_APP_PATH]);
  } catch {
    // Non-fatal: may already be running, or LaunchServices may need a moment.
  }
}

/// One-shot "install if missing, update if outdated, launch" flow shared by
/// the CLI cold-start (`ensureBrewTUIBarRunning`) and the npm postinstall.
/// All errors are swallowed and logged as warnings — callers should never
/// have their install/launch fail just because the menu bar app is unhappy.
export async function syncAndLaunchBrewTUIBar(): Promise<void> {
  if (process.platform !== 'darwin') return;

  const { checkBrewTUIBarVersion } = await import('./version-check.js');

  try {
    if (!(await isBrewTUIBarInstalled())) {
      console.log(t('cli_brewtuibarInstalling'));
      await installBrewTUIBar(false, false);
      console.log(t('cli_brewtuibarInstalled'));
    } else {
      // Reinstall in place when the installed bundle is older than the CLI.
      // Same contract enforced by `checkBrewTUIBarVersion`, so the menubar
      // app and CLI always agree on the license/IPC schema.
      const status = await checkBrewTUIBarVersion();
      if (status.kind === 'outdated') {
        console.log(t('cli_brewtuibarUpdating', { installed: status.installed, expected: status.expected }));
        await installBrewTUIBar(false, true);
        console.log(t('cli_brewtuibarInstalled'));
      }
    }
    await launchBrewTUIBar();
  } catch (err) {
    console.warn(t('cli_brewtuibarAutoFailed', { error: err instanceof Error ? err.message : String(err) }));
  }
}

export async function uninstallBrewTUIBar(): Promise<void> {
  if (!await isBrewTUIBarInstalled()) {
    throw new Error(t('cli_brewtuibarNotInstalled'));
  }
  // Refuse to delete a foreign app that happens to live at the same path.
  const id = await installedBundleId();
  if (id && id !== BREWTUIBAR_BUNDLE_ID) {
    throw new Error(t('cli_brewtuibarForeignBundle', { id }));
  }

  await rm(BREWTUIBAR_APP_PATH, { recursive: true, force: true });
}
