import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { ModManager } from '../lib/manager.js';
import { searchProjects } from '../lib/modrinth.js';

const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-neoforge-mods-smoke-'));
const manager = new ModManager({
  inboxDir: path.join(root, 'work', 'inbox'),
  modsDir: path.join(root, 'server-mods'),
  gameVersion: '1.21.1',
  loaderVersion: '21.1.268',
  autoWatchInbox: false,
  resolveDependencies: true,
  maxDownloadMB: 32,
  pollIntervalMs: 500,
});

try {
  const search = await searchProjects('ferritecore', { limit: 5 });
  const ferrite = search.results.find(result => result.slug === 'ferrite-core');
  assert.ok(ferrite, 'Modrinth search should return ferrite-core');
  console.log(`search: ${search.results.map(result => result.slug).join(', ')}`);

  const first = await manager.installFromSource('ferrite-core');
  console.log(`ferrite install: ${first.summary}`);
  assert.equal(first.ok, true);
  assert.equal(first.installed[0].modId, 'ferritecore');
  assert.equal(existsSync(first.installed[0].path), true);
  console.log(`warnings: ${JSON.stringify(first.warnings)}`);

  // Exercise the watched drop-folder path with a real Modrinth hash lookup.
  await fsp.copyFile(first.installed[0].path, path.join(manager.inboxDir, 'ferrite-copy.jar'));
  const inboxOutcome = await manager.tryProcessInboxFile('ferrite-copy.jar');
  console.log(`inbox: ${inboxOutcome.summary}`);
  assert.equal(inboxOutcome.ok, true);
  assert.equal(inboxOutcome.installed[0].alreadyInstalled, true);
  assert.equal(inboxOutcome.restartRequired, false);

  const backpackSearch = await searchProjects('sophisticated backpacks', { limit: 5 });
  const backpacks = backpackSearch.results.find(result => result.slug === 'sophisticated-backpacks');
  assert.ok(backpacks, 'Modrinth search should return sophisticated-backpacks');
  const second = await manager.installFromSource(backpacks.slug);
  console.log(`backpacks install: ${second.summary}`);
  console.log(`backpacks warnings: ${JSON.stringify(second.warnings)}`);
  assert.deepEqual(second.installed.map(record => record.modId).sort(), ['sophisticatedbackpacks', 'sophisticatedcore']);

  const listing = await manager.listMods();
  assert.equal(listing.total, 3);
  assert.deepEqual(listing.invalid, []);
  assert.deepEqual(await manager.dependencyWarnings(), []);
  console.log(`final: ${listing.summary}`);

  const removed = await manager.removeMod('ferritecore');
  assert.equal(removed.removed.length, 1);
  assert.equal(existsSync(removed.removed[0].backupPath), true);
  console.log(`remove: ${removed.summary}`);
  console.log('SMOKE OK');
} finally {
  await fsp.rm(root, { recursive: true, force: true });
}
