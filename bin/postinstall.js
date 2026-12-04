#!/usr/bin/env node
// A clean source checkout has no build/ yet. Only global macOS installs
// need the compiled app installer (included in the published npm package).
if (process.env.npm_config_global === 'true' && process.platform === 'darwin') {
  const { runPostinstall } = await import('../build/postinstall.js');
  await runPostinstall();
}
