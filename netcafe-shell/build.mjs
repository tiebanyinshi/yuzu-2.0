import { build } from 'esbuild';
import { copyFile } from 'node:fs/promises';
await build({
  entryPoints: ['src/main.ts', 'src/preload.ts', 'src/setup-preload.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outdir: 'dist',
  outExtension: { '.js': '.cjs' },
  external: ['electron'],
});
await copyFile('src/standby.html', 'dist/standby.html');
await copyFile('src/setup.html', 'dist/setup.html');
await build({ entryPoints: ['src/setup-ui.ts'], bundle: true, platform: 'browser', outfile: 'dist/setup-ui.js' });
await import('./wallpaper.mjs');
