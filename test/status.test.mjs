import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { pingServer, resolveMinecraftEndpoint } from '../lib/status.js';
import { startMockMinecraftServer } from './helpers.mjs';

const status = {
  version: { name: 'NeoForge 21.1.268', protocol: 767 },
  players: { online: 2, max: 20, sample: [{ name: 'Alex' }, { name: 'Steve' }] },
  description: { text: 'MinEgde', extra: [{ text: ' Server' }, { text: ' §a欢迎' }] },
};

test('pingServer performs a status exchange and reports NeoForge details', async () => {
  const server = await startMockMinecraftServer(status);
  try {
    const result = await pingServer('127.0.0.1', server.port, { timeoutMs: 3000 });
    assert.equal(result.ok, true);
    assert.equal(result.versionName, 'NeoForge 21.1.268');
    assert.equal(result.protocol, 767);
    assert.equal(result.motd, 'MinEgde Server 欢迎');
    assert.equal(result.players.online, 2);
    assert.equal(result.players.max, 20);
    assert.deepEqual(result.players.sample, ['Alex', 'Steve']);
    assert.equal(result.modLoaderHint, 'neoforge');
    assert.equal(result.isNeoForge, true);
    assert.equal(typeof result.latencyMs, 'number');
    assert.match(result.summary, /在线/);
    assert.match(result.summary, /2\/20/);
  } finally {
    await server.close();
  }
});

test('pingServer warns when the status does not look like NeoForge', async () => {
  const server = await startMockMinecraftServer({
    version: { name: 'Paper 1.21.1', protocol: 767 },
    players: { online: 0, max: 10 },
    description: 'Plain server',
  });
  try {
    const result = await pingServer('127.0.0.1', server.port, { timeoutMs: 3000 });
    assert.equal(result.ok, true);
    assert.equal(result.isNeoForge, false);
    assert.equal(result.modLoaderHint, 'unknown');
    assert.ok(result.warnings.length > 0 || result.motd.length > 0);
  } finally {
    await server.close();
  }
});

test('pingServer returns a structured offline result instead of throwing', async () => {
  const probe = net.createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));

  const result = await pingServer('127.0.0.1', port, { timeoutMs: 1000 });
  assert.equal(result.ok, false);
  assert.equal(result.host, '127.0.0.1');
  assert.equal(result.port, port);
  assert.equal(typeof result.error, 'string');
  assert.match(result.summary, /无法连接/);
});

test('resolveMinecraftEndpoint follows a _minecraft._tcp SRV record on the default port', async () => {
  const calls = [];
  const srvImpl = async name => {
    calls.push(name);
    return [{ name: 'tunnel.example.net', port: 43593, priority: 5, weight: 0 }];
  };
  const endpoint = await resolveMinecraftEndpoint('mc.example.com', 25565, { resolveSrvImpl: srvImpl });
  assert.equal(endpoint.host, 'tunnel.example.net');
  assert.equal(endpoint.port, 43593);
  assert.equal(endpoint.srv.name, 'tunnel.example.net');
  assert.deepEqual(calls, ['_minecraft._tcp.mc.example.com']);

  const explicitPort = await resolveMinecraftEndpoint('mc.example.com', 25566, { resolveSrvImpl: srvImpl });
  assert.equal(explicitPort.host, 'mc.example.com');
  assert.equal(explicitPort.port, 25566);
  assert.equal(explicitPort.srv, null);

  const numeric = await resolveMinecraftEndpoint('127.0.0.1', 25565, { resolveSrvImpl: srvImpl });
  assert.equal(numeric.host, '127.0.0.1');
});
