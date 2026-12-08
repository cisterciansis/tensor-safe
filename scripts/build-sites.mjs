// Package the same Vite frontend and API handlers into one deployable Sites Worker.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { readdir, readFile, mkdir, rm, copyFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
if (git('status', '--porcelain'))
  throw Error('Commit the reviewed source before building a release');
const revision = git(
  'rev-parse',
  '--verify',
  process.env.SITES_RELEASE_COMMIT || 'HEAD',
);
if (git('rev-parse', revision + '^{tree}') !== git('rev-parse', 'HEAD^{tree}'))
  throw Error('Site checkout differs from the release tree');
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.txt': 'text/plain',
};
const files = Object.create(null);
async function collect(dir, prefix = '') {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const key = prefix + '/' + entry.name,
      path = join(dir, entry.name);
    if (entry.isDirectory()) await collect(path, key);
    else if (entry.isFile()) {
      const type = types[extname(path)];
      if (!type) throw Error('Unknown asset type: ' + path);
      files[key] = { type, bytes: (await readFile(path)).toString('base64') };
    }
  }
}
await collect('dist/client');
await rm('dist/server', { recursive: true, force: true });
await build({
  entryPoints: ['server/sites-worker.ts'],
  outfile: 'dist/server/index.js',
  bundle: true,
  minify: true,
  target: 'es2022',
  format: 'esm',
  platform: 'browser',
  external: ['node:*'],
  define: {
    RELEASE_COMMIT: JSON.stringify(revision),
    'process.env.PUBLIC_ORIGIN': JSON.stringify(
      'https://bittensor-treasury.douglas1.chatgpt.site',
    ),
    'process.env.NODE_ENV': '"production"',
  },

  plugins: [
    {
      name: 'site-assets',
      setup(build) {
        build.onResolve({ filter: /^@polkadot\/wasm-crypto-init$/ }, (args) =>
          build.resolve('@polkadot/wasm-crypto-init/none', {
            resolveDir: args.resolveDir,
            kind: args.kind,
          }),
        );
        build.onResolve({ filter: /^sites:assets$/ }, () => ({
          path: 'assets',
          namespace: 'sites',
        }));
        build.onLoad({ filter: /.*/, namespace: 'sites' }, () => ({
          loader: 'js',
          contents:
            'export default Object.assign(Object.create(null),' +
            JSON.stringify(files) +
            ')',
        }));
      },
    },
  ],
});
await mkdir('dist/.openai', { recursive: true });
await copyFile('.openai/hosting.json', 'dist/.openai/hosting.json');
