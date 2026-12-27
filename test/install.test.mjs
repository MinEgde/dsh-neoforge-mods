import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { inspectJarBuffer } from '../lib/metadata.js';
import { ModManager } from '../lib/manager.js';
import { makeModJar } from './helpers.mjs';

const sha1 = buffer => createHash('sha1').update(buffer).digest('hex');
const sha512 = buffer => createHash('sha512').update(buffer).digest('hex');

async function makeTempManager() {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-neoforge-mod-test-'));
  const manager = new ModManager({
    inboxDir: path.join(root, 'work', 'inbox'),
    modsDir: path.join(root, 'server-mods'),
    gameVersion: '1.21.1',
    loaderVersion: '21.1.268',
    pollIntervalMs: 500,
    autoWatchInbox: false,
    resolveDependencies: true,
    maxDownloadMB: 16,
  });
  await manager.ensureWorkspace();
  return { root, manager };
}

async function withFetch(handler, callback) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    return await callback();
  } finally {
    globalThis.fetch = original;
  }
}

function notFoundFetch(url) {
  if (String(url).startsWith('https://api.modrinth.com/v2/')) {
    return Promise.resolve(new Response(JSON.stringify({ error: 'not_found' }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    }));
  }
  throw new Error(`Unexpected fetch in test: ${url}`);
}

test('install buffer replaces same modId and backs up the old jar; remove moves to backup', async () => {
  const { manager } = await makeTempManager();
  try {
    const firstBuffer = makeModJar({ modId: 'examplemod', version: '1.0.0', name: 'Example Mod' });
    const first = await manager._installBuffer(firstBuffer, 'example-1.0.0.jar', inspectJarBuffer(firstBuffer));
    assert.equal(first.alreadyInstalled, false);
    assert.equal(existsSync(path.join(manager.modsDir, 'example-1.0.0.jar')), true);

    let scan = await manager.scanInstalled();
    assert.equal(scan.mods.length, 1);
    assert.equal(scan.mods[0].modId, 'examplemod');
    assert.equal(scan.mods[0].version, '1.0.0');

    const secondBuffer = makeModJar({ modId: 'examplemod', version: '1.1.0', name: 'Example Mod' });
    const second = await manager._installBuffer(secondBuffer, 'example-1.1.0.jar', inspectJarBuffer(secondBuffer));
    assert.equal(second.alreadyInstalled, false);
    assert.equal(second.replaced.length, 1);
    assert.equal(second.replaced[0].file, 'example-1.0.0.jar');
    assert.equal(existsSync(second.replaced[0].backupPath), true);
    assert.equal(existsSync(path.join(manager.modsDir, 'example-1.0.0.jar')), false);
    assert.equal(existsSync(path.join(manager.modsDir, 'example-1.1.0.jar')), true);

    const again = await manager._installBuffer(secondBuffer, 'example-1.1.0.jar', inspectJarBuffer(secondBuffer));
    assert.equal(again.alreadyInstalled, true);

    scan = await manager.scanInstalled();
    assert.equal(scan.mods.length, 1);
    assert.equal(scan.mods[0].version, '1.1.0');
    const listing = await manager.listMods();
    assert.equal(listing.total, 1);
    assert.equal(listing.mods[0].modId, 'examplemod');
    const missing = await manager.dependencyWarnings();
    assert.deepEqual(missing, []);

    const removed = await manager.removeMod('examplemod');
    assert.equal(removed.removed.length, 1);
    assert.equal(existsSync(path.join(manager.modsDir, 'example-1.1.0.jar')), false);
    assert.equal(existsSync(removed.removed[0].backupPath), true);
  } finally {
    await fsp.rm(path.dirname(path.dirname(manager.inboxDir)), { recursive: true, force: true });
  }
});

test('inbox jar is validated, installed, and the original is moved to installed/', async () => {
  const { manager } = await makeTempManager();
  try {
    const jar = makeModJar({ modId: 'inboxmod', version: '2.0.0', name: 'Inbox Mod' });
    await fsp.writeFile(path.join(manager.inboxDir, 'inboxmod.jar'), jar);
    const outcome = await withFetch(notFoundFetch, () => manager.tryProcessInboxFile('inboxmod.jar'));
    assert.equal(outcome.ok, true);
    assert.equal(outcome.installed.length, 1);
    assert.equal(outcome.installed[0].modId, 'inboxmod');
    assert.equal(outcome.restartRequired, true);
    assert.ok(outcome.warnings.some(warning => /Modrinth/.test(warning)));
    assert.equal(existsSync(path.join(manager.modsDir, 'inboxmod.jar')), true);
    assert.equal(existsSync(path.join(manager.inboxDir, 'inboxmod.jar')), false);
    assert.equal(existsSync(outcome.processedPath), true);
    assert.match(outcome.summary, /重启服务端/);
  } finally {
    await fsp.rm(path.dirname(path.dirname(manager.inboxDir)), { recursive: true, force: true });
  }
});

test('inbox rejects broken and incompatible jars into failed/ with a reason', async () => {
  const { manager } = await makeTempManager();
  try {
    await fsp.writeFile(path.join(manager.inboxDir, 'broken.jar'), Buffer.from('not a jar'));
    const broken = await manager.tryProcessInboxFile('broken.jar');
    assert.equal(broken.ok, false);
    assert.equal(existsSync(broken.failedPath), true);
    assert.equal(existsSync(`${broken.failedPath}.error.txt`), true);
    assert.match(await fsp.readFile(`${broken.failedPath}.error.txt`, 'utf8'), /JAR|ZIP|完整性|损坏/);
    assert.equal(existsSync(path.join(manager.inboxDir, 'broken.jar')), false);

    const wrongGame = makeModJar({
      modId: 'wronggame',
      dependencies: [
        { modId: 'neoforge', versionRange: '[21.1.218,)' },
        { modId: 'minecraft', versionRange: '[1.21.2,1.22)' },
      ],
    });
    await fsp.writeFile(path.join(manager.inboxDir, 'wronggame.jar'), wrongGame);
    const rejected = await withFetch(notFoundFetch, () => manager.tryProcessInboxFile('wronggame.jar'));
    assert.equal(rejected.ok, false);
    assert.match(rejected.error, /Minecraft/);
    assert.equal(existsSync(rejected.failedPath), true);
    assert.equal(existsSync(path.join(manager.modsDir, 'wronggame.jar')), false);

    const listing = await manager.listMods();
    assert.equal(listing.failed.length >= 2, true);
    assert.ok(listing.failed.some(item => /Minecraft/.test(item.reason)));
    assert.ok(listing.failed.some(item => /JAR|ZIP/.test(item.reason)));
    assert.equal(typeof listing.failed[0].failedAt, 'string');
    assert.match(listing.summary, /最近失败/);
  } finally {
    await fsp.rm(path.dirname(path.dirname(manager.inboxDir)), { recursive: true, force: true });
  }
});

test('inbox install with a missing dependency is reported as incomplete', async () => {
  const { manager } = await makeTempManager();
  try {
    const jar = makeModJar({
      modId: 'needthing',
      dependencies: [
        { modId: 'neoforge', versionRange: '[21.1.218,)' },
        { modId: 'minecraft', versionRange: '[1.21.1,1.22)' },
        { modId: 'absentlib', versionRange: '[1.0,2.0)' },
      ],
    });
    await fsp.writeFile(path.join(manager.inboxDir, 'needthing.jar'), jar);
    const outcome = await withFetch(notFoundFetch, () => manager.tryProcessInboxFile('needthing.jar'));
    assert.equal(outcome.ok, true);
    assert.equal(outcome.complete, false);
    assert.equal(outcome.incomplete, true);
    assert.equal(outcome.restartRequired, true);
    assert.deepEqual(outcome.missingDependencies, [{
      requiredBy: 'needthing',
      modId: 'absentlib',
      versionRange: '[1.0,2.0)',
    }]);
    assert.match(outcome.summary, /安装不完整/);
    assert.match(outcome.summary, /absentlib/);
    assert.ok(outcome.warnings.some(warning => warning.includes('absentlib')));
  } finally {
    await fsp.rm(path.dirname(path.dirname(manager.inboxDir)), { recursive: true, force: true });
  }
});

test('installFromSource installs a local jar and handles a missing Modrinth hash gracefully', async () => {
  const { manager } = await makeTempManager();
  try {
    const jar = makeModJar({ modId: 'localmod', version: '1.4.0', name: 'Local Mod' });
    const localPath = path.join(path.dirname(manager.inboxDir), 'localmod-1.4.0.jar');
    await fsp.writeFile(localPath, jar);
    const result = await withFetch(notFoundFetch, () => manager.installFromSource(localPath));
    assert.equal(result.ok, true);
    assert.equal(result.complete, true);
    assert.equal(result.installed[0].modId, 'localmod');
    assert.equal(result.installed[0].source.via, 'local-file');
    assert.ok(result.warnings.some(warning => /文件哈希|Modrinth/.test(warning)));
    assert.equal(existsSync(path.join(manager.modsDir, 'localmod-1.4.0.jar')), true);
  } finally {
    await fsp.rm(path.dirname(path.dirname(manager.inboxDir)), { recursive: true, force: true });
  }
});

test('removeMod refuses to break a dependent unless force is set', async () => {
  const { manager } = await makeTempManager();
  try {
    const libBuffer = makeModJar({ modId: 'mylib', version: '1.0.0', name: 'My Lib' });
    await manager._installBuffer(libBuffer, 'mylib-1.0.0.jar', inspectJarBuffer(libBuffer));
    const consumerBuffer = makeModJar({
      modId: 'consumer',
      version: '1.0.0',
      dependencies: [
        { modId: 'neoforge', versionRange: '[21.1.218,)' },
        { modId: 'minecraft', versionRange: '[1.21.1,1.22)' },
        { modId: 'mylib', versionRange: '[1.0,2.0)' },
      ],
    });
    await manager._installBuffer(consumerBuffer, 'consumer-1.0.0.jar', inspectJarBuffer(consumerBuffer));

    await assert.rejects(() => manager.removeMod('mylib'), /缺少必需依赖.*consumer|consumer.*缺少必需依赖/s);
    assert.equal(existsSync(path.join(manager.modsDir, 'mylib-1.0.0.jar')), true);

    const forced = await manager.removeMod('mylib', { force: true });
    assert.equal(forced.removed.length, 1);
    assert.equal(forced.dependents.length, 1);
    assert.equal(forced.dependents[0].modId, 'consumer');
    assert.match(forced.summary, /consumer.*缺少必需依赖/s);
    assert.equal(existsSync(path.join(manager.modsDir, 'mylib-1.0.0.jar')), false);
  } finally {
    await fsp.rm(path.dirname(path.dirname(manager.inboxDir)), { recursive: true, force: true });
  }
});

test('partial-install errors explicitly list what was already changed', async () => {
  const { manager } = await makeTempManager();
  try {
    const error = manager._attachPartialInstallState(new Error('主模组校验失败'), {
      installed: [{
        modId: 'depmod',
        name: 'Dependency Mod',
        version: '1.2.0',
        alreadyInstalled: false,
      }],
    });
    assert.match(error.message, /主模组校验失败/);
    assert.match(error.message, /已经写入或替换/);
    assert.match(error.message, /Dependency Mod 1\.2\.0/);
    assert.match(error.message, /\.backups/);
  } finally {
    await fsp.rm(path.dirname(path.dirname(manager.inboxDir)), { recursive: true, force: true });
  }
});

test('scanInboxNow waits briefly and processes a settled jar', async () => {
  const { manager } = await makeTempManager();
  try {
    const jar = makeModJar({ modId: 'scanmod', version: '1.0.0' });
    await fsp.writeFile(path.join(manager.inboxDir, 'scanmod.jar'), jar);
    const outcome = await withFetch(notFoundFetch, () => manager.scanInboxNow({ settleMs: 20 }));
    assert.equal(outcome.ok, true);
    assert.equal(outcome.processed.length, 1);
    assert.equal(outcome.processed[0].ok, true);
    assert.deepEqual(outcome.pending, []);
    assert.match(outcome.summary, /scanmod\.jar 成功/);
    assert.equal((await manager.scanInboxNow({ settleMs: 0 })).processed.length, 0);
  } finally {
    await fsp.rm(path.dirname(path.dirname(manager.inboxDir)), { recursive: true, force: true });
  }
});

test('Modrinth install resolves and installs a required dependency first', async () => {
  const { manager } = await makeTempManager();
  try {
    const depBuffer = makeModJar({ modId: 'depmod', version: '1.2.0', name: 'Dependency Mod' });
    const parentBuffer = makeModJar({
      modId: 'parentmod',
      version: '3.0.0',
      name: 'Parent Mod',
      dependencies: [
        { modId: 'neoforge', versionRange: '[21.1.218,)' },
        { modId: 'minecraft', versionRange: '[1.21.1,1.22)' },
        { modId: 'depmod', versionRange: '[1.0,2.0)' },
      ],
    });
    const depVersion = {
      id: 'dep-version',
      project_id: 'dep',
      name: 'dep-1.2.0',
      version_number: '1.2.0',
      version_type: 'release',
      date_published: '2026-01-02T00:00:00Z',
      loaders: ['neoforge'],
      game_versions: ['1.21.1'],
      files: [{
        url: 'https://cdn.example.test/dep-1.2.0.jar',
        filename: 'dep-1.2.0.jar',
        primary: true,
        size: depBuffer.length,
        hashes: { sha1: sha1(depBuffer), sha512: sha512(depBuffer) },
      }],
      dependencies: [],
    };
    const parentVersion = {
      id: 'parent-version',
      project_id: 'parent',
      name: 'parent-3.0.0',
      version_number: '3.0.0',
      version_type: 'release',
      date_published: '2026-01-03T00:00:00Z',
      loaders: ['neoforge'],
      game_versions: ['1.21.1'],
      files: [{
        url: 'https://cdn.example.test/parent-3.0.0.jar',
        filename: 'parent-3.0.0.jar',
        primary: true,
        size: parentBuffer.length,
        hashes: { sha1: sha1(parentBuffer), sha512: sha512(parentBuffer) },
      }],
      dependencies: [{ dependency_type: 'required', project_id: 'dep', version_id: null }],
    };
    const projects = {
      parent: { id: 'parent', slug: 'parent-mod', title: 'Parent Mod', project_type: 'mod', server_side: 'required' },
      dep: { id: 'dep', slug: 'dep-mod', title: 'Dependency Mod', project_type: 'mod', server_side: 'required' },
    };
    const jsonResponse = data => new Response(JSON.stringify(data), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    const fakeFetch = async input => {
      const url = new URL(String(input));
      if (url.hostname === 'cdn.example.test') {
        return new Response(url.pathname.includes('dep-') ? depBuffer : parentBuffer, { status: 200 });
      }
      if (url.pathname === '/v2/project/parent' || url.pathname === '/v2/project/parent-mod') return jsonResponse(projects.parent);
      if (url.pathname === '/v2/project/dep') return jsonResponse(projects.dep);
      if (url.pathname === '/v2/project/parent/version') return jsonResponse([parentVersion]);
      if (url.pathname === '/v2/project/dep/version') return jsonResponse([depVersion]);
      return new Response('{"error":"not_found"}', { status: 404 });
    };

    const result = await withFetch(fakeFetch, () => manager.installFromSource('parent-mod'));
    assert.equal(result.ok, true);
    assert.equal(result.restartRequired, true);
    assert.deepEqual(result.installed.map(item => item.modId), ['depmod', 'parentmod']);
    assert.equal(result.warnings.length, 0);
    assert.equal(existsSync(path.join(manager.modsDir, 'dep-1.2.0.jar')), true);
    assert.equal(existsSync(path.join(manager.modsDir, 'parent-3.0.0.jar')), true);
    assert.deepEqual(await manager.dependencyWarnings(), []);
    const installed = await manager.scanInstalled();
    assert.deepEqual(installed.mods.map(mod => mod.modId).sort(), ['depmod', 'parentmod']);
  } finally {
    await fsp.rm(path.dirname(path.dirname(manager.inboxDir)), { recursive: true, force: true });
  }
});
