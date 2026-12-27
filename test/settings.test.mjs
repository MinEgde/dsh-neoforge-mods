import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  loadEffectiveConfig,
  readSettingsFile,
  settingsPathFor,
  validateSettings,
  writeSettingsFile,
} from '../lib/settings.js';
import { normalizeConfig } from '../lib/manager.js';

async function makeRoot() {
  return fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-neoforge-settings-test-'));
}

test('settingsPathFor uses DSH_PROFILE_DIR and stays stable outside inboxDir', () => {
  const file = settingsPathFor({ DSH_PROFILE_DIR: 'C:/profiles/demo' });
  assert.equal(file, path.join('C:/profiles/demo', 'neoforge-mods', 'settings.json'));
});

test('validateSettings accepts a complete valid config and normalizes paths', async () => {
  const root = await makeRoot();
  try {
    const result = validateSettings({
      inboxDir: path.join(root, 'work', 'inbox'),
      modsDir: path.join(root, 'server mods'),
      serverHost: 'mc.example.com',
      serverPort: 25565,
      gameVersion: '1.21.1',
      loaderVersion: '21.1.268',
      pollIntervalMs: 2500,
      autoWatchInbox: true,
      resolveDependencies: true,
      maxDownloadMB: 256,
    });
    assert.equal(result.ok, true);
    assert.equal(result.errors.length, 0);
    assert.equal(result.config.serverPort, 25565);
    assert.equal(result.config.serverHost, 'mc.example.com');
    assert.equal(result.config.inboxDir, path.join(root, 'work', 'inbox'));
  } finally {
    await fsp.rm(root, { recursive: true, force: true });
  }
});

test('validateSettings rejects invalid paths and numeric fields with readable errors', async () => {
  const root = await makeRoot();
  try {
    const base = normalizeConfig({
      inboxDir: path.join(root, 'inbox'),
      modsDir: path.join(root, 'mods'),
    });
    assert.equal(validateSettings({ ...base, modsDir: base.inboxDir }).ok, false);
    assert.match(validateSettings({ ...base, modsDir: base.inboxDir }).errors.join(' '), /不能/);
    assert.equal(validateSettings({ ...base, inboxDir: 'relative/inbox' }).ok, false);
    assert.equal(validateSettings({ ...base, serverPort: 70000 }).ok, false);
    assert.equal(validateSettings({ ...base, pollIntervalMs: 10 }).ok, false);
    assert.equal(validateSettings({ ...base, autoWatchInbox: 'yes' }).ok, false);
    assert.equal(validateSettings({ ...base, serverHost: 'bad host' }).ok, false);
    assert.equal(validateSettings({ ...base, maxDownloadMB: 0 }).ok, false);
  } finally {
    await fsp.rm(root, { recursive: true, force: true });
  }
});

test('writeSettingsFile persists only editable settings and loadEffectiveConfig reads them', async () => {
  const root = await makeRoot();
  try {
    const settingsFile = path.join(root, 'profile', 'neoforge-mods', 'settings.json');
    const saved = validateSettings({
      inboxDir: path.join(root, 'custom', 'inbox'),
      modsDir: path.join(root, 'custom', 'mods'),
      serverHost: 'mc.example.com',
      serverPort: 25566,
      gameVersion: '1.21.1',
      loaderVersion: '21.1.268',
      pollIntervalMs: 5000,
      autoWatchInbox: false,
      resolveDependencies: false,
      maxDownloadMB: 64,
    }).config;
    await writeSettingsFile(settingsFile, saved);
    const { saved: raw, error } = readSettingsFile(settingsFile);
    assert.equal(error, null);
    assert.equal(raw.serverPort, 25566);
    assert.equal(raw.inboxDir, path.join(root, 'custom', 'inbox'));
    assert.equal(raw.extraField, undefined);

    const effective = loadEffectiveConfig({
      inboxDir: path.join(root, 'defaults', 'inbox'),
      modsDir: path.join(root, 'defaults', 'mods'),
      serverPort: 25565,
    }, settingsFile);
    assert.equal(effective.error, null);
    assert.equal(effective.config.serverHost, 'mc.example.com');
    assert.equal(effective.config.serverPort, 25566);
    assert.equal(effective.config.autoWatchInbox, false);
    assert.equal(effective.config.inboxDir, path.join(root, 'custom', 'inbox'));
  } finally {
    await fsp.rm(root, { recursive: true, force: true });
  }
});

test('an invalid saved settings file falls back to defaults and explains the warning', async () => {
  const root = await makeRoot();
  try {
    const settingsFile = path.join(root, 'settings.json');
    await fsp.writeFile(settingsFile, JSON.stringify({ serverPort: 'not-a-number', inboxDir: 'relative' }), 'utf8');
    const result = loadEffectiveConfig({
      inboxDir: path.join(root, 'inbox'),
      modsDir: path.join(root, 'mods'),
      serverPort: 25565,
    }, settingsFile);
    assert.equal(result.config.serverPort, 25565);
    assert.match(result.error, /设置文件无效/);
  } finally {
    await fsp.rm(root, { recursive: true, force: true });
  }
});
