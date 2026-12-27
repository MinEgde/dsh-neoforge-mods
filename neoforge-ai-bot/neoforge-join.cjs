'use strict';

// Mineflayer-side compatibility for the MinEgde NeoForge 1.21.1 server.
// The account auth/connection itself is handled by login-test.cjs.
const { run } = require('./login-test.cjs');

const TACZ_VERSION = '1.2.0-port-trial.2';
const CONFIGURATION = 4;
const SERVERBOUND = 0;
const CLIENTBOUND = 1;

function varint(value) {
  const bytes = [];
  let n = value >>> 0;
  while (n >= 128) {
    bytes.push((n & 127) | 128);
    n >>>= 7;
  }
  bytes.push(n);
  return Buffer.from(bytes);
}

function utf(value) {
  const bytes = Buffer.from(value, 'utf8');
  return Buffer.concat([varint(bytes.length), bytes]);
}

// Server's initial NeoForge query is an empty channel map. The server needs
// the TACZ handshake channels plus NeoForge's builtin channels negotiated so
// that its TACZ configuration task can be acknowledged. After that we reset
// to a zero-channel connection, which lets BotCompat keep applying its vanilla
// client exemptions while the rest of configuration runs.
function buildChannelQuery() {
  const components = [
    ['tacz:acknowledge', TACZ_VERSION, SERVERBOUND],
    ['tacz:server_synced_entity_data_mapping', TACZ_VERSION, CLIENTBOUND],
    ['neoforge:config_file', '1', CLIENTBOUND],
    ['neoforge:frozen_registry_sync_start', '1', CLIENTBOUND],
    ['neoforge:frozen_registry', '1', CLIENTBOUND],
    ['neoforge:frozen_registry_sync_completed', '1', null],
    ['neoforge:known_registry_data_maps', '1', CLIENTBOUND],
    ['neoforge:extensible_enum_data', '1', CLIENTBOUND],
    ['neoforge:feature_flags', '1', CLIENTBOUND],
    ['neoforge:known_registry_data_maps_reply', '1', SERVERBOUND],
    ['neoforge:extensible_enum_ack', '1', SERVERBOUND],
    ['neoforge:feature_flags_ack', '1', SERVERBOUND],
    ['neoforge:advanced_add_entity', '1', CLIENTBOUND],
    ['neoforge:advanced_open_screen', '1', CLIENTBOUND],
    ['neoforge:auxiliary_light_data', '1', CLIENTBOUND],
    ['neoforge:registry_data_map_sync', '1', CLIENTBOUND],
    ['neoforge:advanced_container_set_data', '1', CLIENTBOUND],
    ['neoforge:custom_time_packet', '1', CLIENTBOUND],
    ['neoforge:sync_attachments', '1', CLIENTBOUND],
  ];

  const parts = [];
  for (const [id, version, flow] of components) {
    parts.push(utf(id), utf(version));
    parts.push(flow === null ? Buffer.from([0]) : Buffer.concat([Buffer.from([1]), varint(flow)]));
    parts.push(Buffer.from([1])); // Mark client-side components optional.
  }
  return Buffer.concat([varint(1), varint(CONFIGURATION), varint(components.length), ...parts]);
}

const channelQuery = buildChannelQuery();

function attachNeoForgeHandshake(bot, onLog = () => {}) {
  const client = bot._client;
  const done = new Set();
  let taczNegotiated = false;
  let ignoredPackets = 0;

  // The modded server sends declare_recipes and item stack packets whose
  // numeric item/data-component ids are beyond minecraft-data's vanilla
  // registry. Discard only packets that fail to decode post-login; keeping
  // the stream alive this way lets Mineflayer reach the play/spawn state.
  bot.once('login', () => {
    const deserializer = client.deserializer;
    const originalParse = deserializer.parsePacketBuffer.bind(deserializer);
    deserializer.parsePacketBuffer = (buffer) => {
      try {
        return originalParse(buffer);
      } catch (error) {
        ignoredPackets += 1;
        onLog(`ignored undecodable play packet #${ignoredPackets} (${buffer.length} bytes): ${error.message}`);
        return { data: { name: 'dsh_ignored_packet', params: {} }, metadata: { size: buffer.length } };
      }
    };
  });

  client.on('packet', (data, meta) => {
    if (meta?.name !== 'custom_payload') return;
    const channel = data?.channel || '';

    try {
      if (channel === 'tacz:server_synced_entity_data_mapping' && !taczNegotiated) {
        taczNegotiated = true;
        client.write('custom_payload', { channel: 'neoforge:register', data: channelQuery });
        client.write('custom_payload', { channel: 'tacz:acknowledge', data: Buffer.alloc(0) });
        client.write('custom_payload', { channel: 'neoforge:register', data: Buffer.from([0]) });
        onLog('negotiated TACZ channels, acknowledged TACZ, reset to zero-channel connection');
      } else if (channel === 'neoforge:frozen_registry_sync_completed' && !done.has(channel)) {
        done.add(channel);
        client.write('custom_payload', { channel, data: Buffer.alloc(0) });
      } else if (channel === 'neoforge:known_registry_data_maps' && !done.has(channel)) {
        done.add(channel);
        client.write('custom_payload', { channel: 'neoforge:known_registry_data_maps_reply', data: Buffer.from([0]) });
      } else if (channel === 'neoforge:extensible_enum_data' && !done.has(channel)) {
        done.add(channel);
        client.write('custom_payload', { channel: 'neoforge:extensible_enum_ack', data: Buffer.alloc(0) });
      } else if (channel === 'neoforge:feature_flags' && !done.has(channel)) {
        done.add(channel);
        client.write('custom_payload', { channel: 'neoforge:feature_flags_ack', data: Buffer.alloc(0) });
      }
    } catch (error) {
      onLog(`NeoForge handshake write failed: ${error.message}`);
    }
  });

  return bot;
}

async function joinToServer({ username, password, profileName = 'MinEgdAl', waitMs = 30000, onLog, onEvent }) {
  return run({
    username,
    password,
    profileName,
    waitMs,
    onEvent,
    onBot: (bot) => attachNeoForgeHandshake(bot, onLog),
  });
}

module.exports = { attachNeoForgeHandshake, joinToServer, buildChannelQuery, TACZ_VERSION };
