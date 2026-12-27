import net from 'node:net';
import { deflateRawSync } from 'node:zlib';

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buffer) {
  let value = 0xffffffff;
  for (const byte of buffer) value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

/** Build a small, standard ZIP with deflated entries for tests. */
export function makeZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    const nameBuffer = Buffer.from(name, 'utf8');
    const compressed = deflateRawSync(data);
    const crc = crc32(data);
    const flags = 0x800;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    localParts.push(local, nameBuffer, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuffer.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuffer);

    offset += 30 + nameBuffer.length + compressed.length;
  }
  const centralDirectory = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(Object.keys(entries).length, 8);
  eocd.writeUInt16LE(Object.keys(entries).length, 10);
  eocd.writeUInt32LE(centralDirectory.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralDirectory, eocd]);
}

export function makeNeoForgeToml({
  modId,
  version = '1.0.0',
  name,
  dependencies,
  description = 'Test mod',
}) {
  const deps = dependencies ?? [
    { modId: 'neoforge', type: 'required', versionRange: '[21.1.218,)' },
    { modId: 'minecraft', type: 'required', versionRange: '[1.21.1,1.22)' },
  ];
  const lines = [
    'modLoader = "javafml"',
    'loaderVersion = "[1,)"',
    'license = "MIT"',
    '[[mods]]',
    `modId = "${modId}"`,
    `version = "${version}"`,
    `displayName = "${name ?? modId}"`,
    "description = '''",
    description,
    "'''",
  ];
  for (const dependency of deps) {
    lines.push(`[[dependencies.${modId}]]`);
    lines.push(`modId = "${dependency.modId}"`);
    lines.push(`type = "${dependency.type ?? 'required'}"`);
    lines.push(`versionRange = "${dependency.versionRange ?? '*'}"`);
    lines.push('ordering = "NONE"');
    lines.push('side = "BOTH"');
  }
  return lines.join('\n');
}

export function makeModJar(options) {
  const entries = {
    'META-INF/MANIFEST.MF': 'Manifest-Version: 1.0\n',
    'META-INF/neoforge.mods.toml': makeNeoForgeToml(options),
  };
  for (const nested of options.embedded ?? []) {
    entries[`META-INF/jarjar/${nested.modId}.jar`] = makeModJar({ ...nested, embedded: [] });
  }
  return makeZip(entries);
}

function encodeVarInt(value) {
  let remaining = value >>> 0;
  const bytes = [];
  do {
    let byte = remaining & 0x7f;
    remaining >>>= 7;
    if (remaining) byte |= 0x80;
    bytes.push(byte);
  } while (remaining);
  return Buffer.from(bytes);
}

function readVarInt(buffer, start) {
  let value = 0;
  let shift = 0;
  for (let i = start; i < buffer.length && i < start + 5; i += 1) {
    const byte = buffer[i];
    value |= (byte & 0x7f) << shift;
    if (!(byte & 0x80)) return { value: value >>> 0, next: i + 1 };
    shift += 7;
  }
  return null;
}

function frame(payload) {
  return Buffer.concat([encodeVarInt(payload.length), payload]);
}

export async function startMockMinecraftServer(status) {
  const sockets = new Set();
  const server = net.createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    let buffer = Buffer.alloc(0);
    let statusSent = false;
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const length = readVarInt(buffer, 0);
        if (!length || buffer.length < length.next + length.value) return;
        const packet = buffer.subarray(length.next, length.next + length.value);
        buffer = buffer.subarray(length.next + length.value);
        const packetId = readVarInt(packet, 0);
        if (!packetId) continue;
        if (!statusSent) {
          statusSent = true;
          const json = Buffer.from(JSON.stringify(status), 'utf8');
          const responsePayload = Buffer.concat([encodeVarInt(0), encodeVarInt(json.length), json]);
          socket.write(frame(responsePayload));
        } else if (packetId.value === 1) {
          const payload = Buffer.alloc(9);
          payload[0] = 1;
          packet.copy(payload, 1, packetId.next, packetId.next + 8);
          socket.write(frame(payload));
        }
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  return {
    port: address.port,
    close: () => new Promise(resolve => {
      for (const socket of sockets) socket.destroy();
      server.close(resolve);
    }),
  };
}
