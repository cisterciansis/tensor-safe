import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { Miniflare } from 'miniflare';
import { execFileSync } from 'node:child_process';

const revision = execFileSync(
  'git',
  ['rev-parse', process.env.SITES_RELEASE_COMMIT || 'HEAD'],
  { encoding: 'utf8' },
).trim();
const site = new Miniflare({
  modules: true,
  scriptPath: 'dist/server/index.js',
  compatibilityDate: '2026-07-30',
  compatibilityFlags: ['nodejs_compat'],
  d1Databases: ['DB'],
});
const url = 'https://bittensor-treasury.douglas1.chatgpt.site';
try {
  const db = await site.getD1Database('DB');
  for (const file of (await readdir('drizzle'))
    .filter((name) => name.endsWith('.sql'))
    .sort())
    for (const sql of (await readFile('drizzle/' + file, 'utf8'))
      .split('--> statement-breakpoint')
      .filter((s) => s.trim()))
      await db.prepare(sql).run();
  const home = await site.dispatchFetch(url);
  assert.equal(home.status, 200);
  assert.equal(home.headers.get('X-Tensor-Safe-Revision'), revision);
  assert.equal(
    await home.text(),
    await readFile('dist/client/index.html', 'utf8'),
  );
  for (const dir of ['assets', 'fonts']) {
    for (const file of await readdir('dist/client/' + dir)) {
      const response = await site.dispatchFetch(url + '/' + dir + '/' + file);
      assert.equal(response.status, 200);
      assert.deepEqual(
        Buffer.from(await response.arrayBuffer()),
        await readFile('dist/client/' + dir + '/' + file),
      );
    }
  }
  for (const [path, expected] of [
    ['/api/config', 200],
    ['/api/workspaces', 401],
    ['/api/session', 401],
    ['/api/legacy-export', 401],
    ['/api/missing', 404],
  ]) {
    const response = await site.dispatchFetch(url + path);
    assert.equal(response.status, expected, path);
    assert.ok(response.headers.get('content-security-policy'), path);
  }
  assert.equal(
    (await (await site.dispatchFetch(url + '/api/release')).json()).commit,
    revision,
  );
  console.log(
    'PASS packaged Worker assets, security headers, D1 access, API routes and revision',
  );
} finally {
  await site.dispose();
}
