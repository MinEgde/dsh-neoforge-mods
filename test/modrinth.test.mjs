import test from 'node:test';
import assert from 'node:assert/strict';
import { selectProjectVersion } from '../lib/modrinth.js';

const versions = [
  {
    id: 'beta-1',
    version_number: '2.0.0-beta.1',
    version_type: 'beta',
    date_published: '2026-01-03T00:00:00Z',
  },
  {
    id: 'release-1',
    version_number: '1.4.0',
    version_type: 'release',
    date_published: '2026-01-02T00:00:00Z',
  },
  {
    id: 'alpha-1',
    version_number: '3.0.0-alpha.1',
    version_type: 'alpha',
    date_published: '2026-01-04T00:00:00Z',
  },
];

test('selectProjectVersion uses the newest release, not a newer beta', () => {
  assert.equal(selectProjectVersion(versions)?.id, 'release-1');
});

test('selectProjectVersion returns null for prerelease-only projects unless allowed', () => {
  const prereleases = versions.filter(version => version.version_type !== 'release');
  assert.equal(selectProjectVersion(prereleases), null);
  assert.equal(selectProjectVersion(prereleases, { allowPrerelease: true })?.id, 'beta-1');
  assert.equal(selectProjectVersion([], { allowPrerelease: true }), null);
});
