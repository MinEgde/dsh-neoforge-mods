import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ModManager } from '../lib/manager.js';
import { registerSettingsRoute } from '../lib/settings-route.js';
import { writeSettingsFile } from '../lib/settings.js';
import { startMockMinecraftServer } from './helpers.mjs';

test('settings route reads, validates, saves and tests the live settings', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-neoforge-settings-route-'));
  const settingsFile = path.join(root, 'profile', 'neoforge-mods', 'settings.json');
  let manager = new ModManager({
    inboxDir: path.join(root, 'work', 'inbox'),
    modsDir: path.join(root, 'work', 'mods'),
    serverHost: '127.0.0.1',
    serverPort: 25565,
    pollIntervalMs: 2500,
  });
  await manager.ensureWorkspace();
  let handler = null;
  let wakeCount = 0;
  const registration = registerSettingsRoute({
    register(spec) {
      handler = spec.handler;
      return () => {};
    },
  }, {
    getManager: () => manager,
    applyConfig: async candidate => {
      const next = new ModManager(candidate);
      await next.ensureWorkspace();
      await writeSettingsFile(settingsFile, next.config);
      manager = next;
      return next.config;
    },
    settingsFile,
    getLoadError: () => null,
    wakeWatcher: () => { wakeCount += 1; },
  });
  assert.equal(typeof registration, 'function');
  assert.equal(typeof handler, 'function');
  const server = http.createServer((req, res) => { void handler(req, res); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/dsh-neoforge-mods`;
  const mockMinecraft = await startMockMinecraftServer({
    version: { name: 'NeoForge 21.1.268', protocol: 767 },
    players: { online: 1, max: 20 },
    description: 'Mock server',
  });
  try {
    let response = await fetch(`${base}/settings`);
    let data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.ok, true);
    assert.equal(data.config.serverHost, '127.0.0.1');
    assert.equal(data.config.inboxDir, path.join(root, 'work', 'inbox'));
    assert.equal(data.loadError, null);

    const saved = {
      ...data.config,
      serverHost: 'mc.example.com',
      serverPort: 25566,
      pollIntervalMs: 5000,
      autoWatchInbox: false,
      maxDownloadMB: 32,
    };
    response = await fetch(`${base}/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(saved),
    });
    data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.ok, true);
    assert.equal(data.saved, true);
    assert.equal(data.config.serverPort, 25566);
    assert.equal(manager.config.autoWatchInbox, false);
    assert.equal(wakeCount, 1);
    const onDisk = JSON.parse(await fsp.readFile(settingsFile, 'utf8'));
    assert.equal(onDisk.serverHost, 'mc.example.com');
    assert.equal(onDisk.pollIntervalMs, 5000);

    response = await fetch(`${base}/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...saved, inboxDir: 'relative/inbox' }),
    });
    data = await response.json();
    assert.equal(response.status, 400);
    assert.equal(data.ok, false);
    assert.match(data.error, /绝对路径/);
    assert.equal(manager.config.inboxDir, path.join(root, 'work', 'inbox'));

    response = await fetch(`${base}/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...saved, modsDir: path.join(root, 'missing-mods-folder') }),
    });
    data = await response.json();
    assert.equal(response.status, 400);
    assert.equal(data.ok, false);
    assert.match(data.error, /不存在或不是文件夹/);
    assert.equal(manager.config.modsDir, path.join(root, 'work', 'mods'));

    response = await fetch(`${base}/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverHost: '127.0.0.1', serverPort: mockMinecraft.port }),
    });
    data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.ok, true);
    assert.equal(data.versionName, 'NeoForge 21.1.268');

    response = await fetch(`${base}/does-not-exist`);
    assert.equal(response.status, 404);
  } finally {
    await mockMinecraft.close();
    await new Promise(resolve => server.close(resolve));
    await fsp.rm(root, { recursive: true, force: true });
  }
});
