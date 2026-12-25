import { chmodSync } from 'node:fs';
import { build } from 'esbuild';

const common = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  sourcemap: true,
  banner: { js: '#!/usr/bin/env node' },
};

await build({
  ...common,
  entryPoints: ['src/mcp.ts'],
  outfile: 'dist/mcp.js',
});

await build({
  ...common,
  entryPoints: ['src/cli.ts'],
  outfile: 'dist/cli.js',
});

chmodSync('dist/mcp.js', 0o755);
chmodSync('dist/cli.js', 0o755);
