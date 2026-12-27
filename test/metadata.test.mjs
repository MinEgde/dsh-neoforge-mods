import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkCompatibility,
  compareVersions,
  inspectJarBuffer,
  parseModsToml,
  versionSatisfies,
} from '../lib/metadata.js';
import { makeModJar, makeZip } from './helpers.mjs';

const sampleToml = `
modLoader = "javafml"
loaderVersion = "[1,)"
license = "MIT"
[[mods]]
modId = "ferritecore"
version = "7.0.3"
displayName = "Ferrite Core"
authors = "malte0811"
description = '''
Reduces memory usage.
'''
[[dependencies.ferritecore]]
modId = "neoforge"
type = "required"
versionRange = "[21.1.218,)"
ordering = "NONE"
side = "BOTH"
[[dependencies.ferritecore]]
modId = "minecraft"
type = "required"
versionRange = "[1.21.1,1.22)"
side = "BOTH"
[[mixins]]
config = "ferritecore.something.json"
`;

test('parseModsToml reads mod fields and dependency blocks', () => {
  const parsed = parseModsToml(sampleToml);
  assert.equal(parsed.mods.length, 1);
  assert.equal(parsed.mods[0].modId, 'ferritecore');
  assert.equal(parsed.mods[0].version, '7.0.3');
  assert.equal(parsed.mods[0].name, 'Ferrite Core');
  assert.equal(parsed.mods[0].description, 'Reduces memory usage.');
  assert.equal(parsed.dependencies.length, 2);
  assert.deepEqual(
    parsed.dependencies.map(dependency => dependency.modId),
    ['neoforge', 'minecraft'],
  );
  assert.equal(parsed.dependencies[0].versionRange, '[21.1.218,)');
  assert.equal(parsed.dependencies[0].owner, 'ferritecore');
});

test('versionSatisfies handles NeoForge/Minecraft ranges and unions', () => {
  assert.equal(versionSatisfies('21.1.268', '[21.1.218,)'), true);
  assert.equal(versionSatisfies('21.1.217', '[21.1.218,)'), false);
  assert.equal(versionSatisfies('1.21.1', '[1.21.1,1.22)'), true);
  assert.equal(versionSatisfies('1.22', '[1.21.1,1.22)'), false);
  assert.equal(versionSatisfies('1.21.1', '[1.21.1]'), true);
  assert.equal(versionSatisfies('1.21.1', '[1.20.1,1.21.1]'), true);
  assert.equal(versionSatisfies('1.21.1', '[1.20.1,1.21.1)'), false);
  assert.equal(versionSatisfies('1.0.5', '[1.0,2.0),[3.0,4.0)'), true);
  assert.equal(versionSatisfies('3.5', '[1.0,2.0),[3.0,4.0)'), true);
  assert.equal(versionSatisfies('2.5', '[1.0,2.0),[3.0,4.0)'), false);
  assert.equal(versionSatisfies('4.0', '[1.0,2.0),[3.0,4.0)'), false);
  assert.equal(versionSatisfies('1.0.0', '*'), true);
  assert.equal(compareVersions('21.1.268', '21.1.218') > 0, true);
  assert.equal(compareVersions('1.21.1', '1.21.1') === 0, true);
  assert.equal(compareVersions('1.0.0-beta', '1.0.0') < 0, true);
});

test('inspectJarBuffer finds NeoForge metadata and nested Jar-in-Jar mods', () => {
  const jar = makeModJar({
    modId: 'examplemod',
    version: '1.2.3',
    name: 'Example Mod',
    embedded: [{ modId: 'embeddedlib', version: '0.4.0', name: 'Embedded Lib' }],
  });
  const info = inspectJarBuffer(jar);
  assert.equal(info.mods[0].modId, 'examplemod');
  assert.equal(info.mods[0].version, '1.2.3');
  assert.equal(info.mods[0].name, 'Example Mod');
  assert.equal(info.dependencies.length, 2);
  assert.deepEqual(info.embeddedMods.map(mod => mod.modId), ['embeddedlib']);
  assert.equal(info.hasJarJar, true);
});

test('inspectJarBuffer reads wrapper jars that keep the real mod in a nested jar', () => {
  const inner = makeModJar({ modId: 'wrapperlib', version: '5.0.0', name: 'Wrapper Library' });
  const wrapper = makeZip({
    'META-INF/MANIFEST.MF': 'Manifest-Version: 1.0\n',
    'META-INF/jarjar/wrapperlib-5.0.0.jar': inner,
    'META-INF/jarjar/plain-library.jar': makeZip({ 'META-INF/MANIFEST.MF': 'Manifest-Version: 1.0\n' }),
  });
  const info = inspectJarBuffer(wrapper);
  assert.equal(info.wrapper, true);
  assert.equal(info.mods[0].modId, 'wrapperlib');
  assert.equal(info.mods[0].version, '5.0.0');
  assert.ok(info.embeddedMods.some(mod => mod.modId === 'wrapperlib'));
});

test('inspectJarBuffer resolves ${file.jarVersion} from the manifest', () => {
  const jar = makeZip({
    'META-INF/MANIFEST.MF': 'Manifest-Version: 1.0\nImplementation-Version: 2.3.4+mc1.21.1\n',
    'META-INF/neoforge.mods.toml': [
      'modLoader = "javafml"',
      '[[mods]]',
      'modId = "placeholder"',
      'version = "${file.jarVersion}"',
      'displayName = "Placeholder"',
      '[[dependencies.placeholder]]',
      'modId = "neoforge"',
      'type = "required"',
      'versionRange = "[21.1.218,)"',
      '[[dependencies.placeholder]]',
      'modId = "minecraft"',
      'type = "required"',
      'versionRange = "[1.21.1,1.22)"',
    ].join('\n'),
  });
  const info = inspectJarBuffer(jar);
  assert.equal(info.mods[0].version, '2.3.4+mc1.21.1');
});

test('inspectJarBuffer rejects legacy Forge metadata and non-jars', () => {
  assert.throws(() => inspectJarBuffer(Buffer.from('not a zip')), /ZIP|JAR/);
  assert.throws(
    () => inspectJarBuffer(makeZip({
      'META-INF/mods.toml': 'modLoader="javafml"\n[[mods]]\nmodId="x"\nversion="1"\n',
    })),
    /NeoForge|metadata/,
  );
});

test('checkCompatibility reports missing dependencies separately from hard conflicts', () => {
  const jar = makeModJar({
    modId: 'needslib',
    dependencies: [
      { modId: 'neoforge', versionRange: '[21.1.218,)' },
      { modId: 'minecraft', versionRange: '[1.21.1,1.22)' },
      { modId: 'library', versionRange: '[1.0,2.0)' },
    ],
  });
  const info = inspectJarBuffer(jar);
  const options = { gameVersion: '1.21.1', loaderVersion: '21.1.268' };
  const missing = checkCompatibility(info, { ...options, installedMods: [] });
  assert.equal(missing.compatible, true);
  assert.deepEqual(missing.missingDependencies, [{ modId: 'library', versionRange: '[1.0,2.0)' }]);

  const found = checkCompatibility(info, {
    ...options,
    installedMods: [{ modId: 'library', modIds: ['library'], version: '1.5.0' }],
  });
  assert.equal(found.compatible, true);
  assert.equal(found.missingDependencies.length, 0);

  const wrong = checkCompatibility(info, {
    ...options,
    installedMods: [{ modId: 'library', modIds: ['library'], version: '2.1.0' }],
  });
  assert.equal(wrong.compatible, false);
  assert.match(wrong.issues.join('\n'), /library.*2\.1\.0|已安装.*2\.1\.0/);
});

test('checkCompatibility rejects wrong game version and incompatible mods', () => {
  const jar = makeModJar({
    modId: 'mc1212only',
    dependencies: [
      { modId: 'neoforge', versionRange: '[21.1.218,)' },
      { modId: 'minecraft', versionRange: '[1.21.2,1.22)' },
    ],
  });
  const info = inspectJarBuffer(jar);
  const result = checkCompatibility(info, { gameVersion: '1.21.1', loaderVersion: '21.1.268' });
  assert.equal(result.compatible, false);
  assert.match(result.issues.join('\n'), /Minecraft/);

  const incompatibleJar = makeModJar({
    modId: 'conflicts',
    dependencies: [
      { modId: 'neoforge', versionRange: '[21.1.218,)' },
      { modId: 'minecraft', versionRange: '[1.21.1,1.22)' },
      { modId: 'rival', type: 'incompatible', versionRange: '*' },
    ],
  });
  const conflict = checkCompatibility(inspectJarBuffer(incompatibleJar), {
    gameVersion: '1.21.1',
    loaderVersion: '21.1.268',
    installedMods: [{ modId: 'rival', modIds: ['rival'], version: '1.0.0' }],
  });
  assert.equal(conflict.compatible, false);
  assert.match(conflict.issues.join('\n'), /rival/);
});
