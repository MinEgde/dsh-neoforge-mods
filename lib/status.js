import net from 'node:net';
import { resolveSrv } from 'node:dns/promises';
import { performance } from 'node:perf_hooks';

const PROTOCOL_1_21_1 = 767;

function encodeVarInt(value) {
  let remaining = value >>> 0;
  const bytes = [];
  do {
    let byte = remaining & 0x7f;
    remaining >>>= 7;
    if (remaining !== 0) byte |= 0x80;
    bytes.push(byte);
  } while (remaining !== 0);
  return Buffer.from(bytes);
}

function encodeString(text) {
  const bytes = Buffer.from(text, 'utf8');
  return Buffer.concat([encodeVarInt(bytes.length), bytes]);
}

function tryReadVarInt(buffer, start) {
  let value = 0;
  let shift = 0;
  for (let index = start; index < buffer.length && index < start + 5; index += 1) {
    const byte = buffer[index];
    value |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: value >>> 0, next: index + 1 };
    shift += 7;
  }
  if (buffer.length >= start + 5) throw new Error('无效的 VarInt。');
  return null;
}

function flattenText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map(flattenText).join('');
  if (typeof value === 'object') {
    let text = typeof value.text === 'string' ? value.text : '';
    if (Array.isArray(value.with)) text += value.with.map(flattenText).join('');
    if (Array.isArray(value.extra)) text += value.extra.map(flattenText).join('');
    return text;
  }
  return '';
}

function stripLegacyFormatting(text) {
  return text.replace(/§./g, '').replace(/\s+/g, ' ').trim();
}

function buildHandshake(host, port, protocolVersion) {
  const hostBytes = Buffer.from(host, 'utf8');
  const portBytes = Buffer.alloc(2);
  portBytes.writeUInt16BE(port, 0);
  return Buffer.concat([
    encodeVarInt(0),
    encodeVarInt(protocolVersion),
    encodeVarInt(hostBytes.length),
    hostBytes,
    portBytes,
    encodeVarInt(1),
  ]);
}

function packet(payload) {
  return Buffer.concat([encodeVarInt(payload.length), payload]);
}

function networkError(error) {
  const code = error?.code;
  const labels = {
    ECONNREFUSED: '连接被拒绝（服务器可能没有启动）',
    ENOTFOUND: '找不到这个服务器地址',
    ETIMEDOUT: '连接超时',
    EHOSTUNREACH: '主机不可达',
    ENETUNREACH: '网络不可达',
    ECONNRESET: '连接被服务器重置',
  };
  return labels[code] ?? error?.message ?? '未知网络错误';
}

/**
 * Query a Minecraft server with the same Server List Ping exchange the game
 * client uses. This does not log in, authenticate, or send a player name.
 */
/**
 * Resolve a Minecraft address the way the game client does: when the port is
 * the default 25565, a domain may publish `_minecraft._tcp` SRV records that
 * point at the actual tunnel/proxy host and port.
 */
export async function resolveMinecraftEndpoint(host, port = 25565, options = {}) {
  const requestedHost = String(host ?? '').trim().replace(/\.$/, '');
  const requestedPort = Number(port) || 25565;
  const direct = { host: requestedHost, port: requestedPort, srv: null };
  if (options.useSrv === false
    || requestedPort !== 25565
    || requestedHost === ''
    || net.isIP(requestedHost) !== 0
    || !requestedHost.includes('.')) {
    return direct;
  }
  try {
    const timeout = new Promise(resolve => {
      const timer = setTimeout(() => resolve(null), 2500);
      timer.unref?.();
    });
    const lookup = options.resolveSrvImpl ?? resolveSrv;
    const records = await Promise.race([lookup(`_minecraft._tcp.${requestedHost}`), timeout]);
    if (!Array.isArray(records) || records.length === 0) return direct;
    const lowestPriority = Math.min(...records.map(record => Number(record.priority) || 0));
    const candidates = records.filter(record => (Number(record.priority) || 0) === lowestPriority);
    let chosen = candidates[0];
    const totalWeight = candidates.reduce((total, record) => total + Math.max(0, Number(record.weight) || 0), 0);
    if (totalWeight > 0) {
      let roll = Math.random() * totalWeight;
      for (const candidate of candidates) {
        roll -= Math.max(0, Number(candidate.weight) || 0);
        if (roll <= 0) {
          chosen = candidate;
          break;
        }
      }
    }
    if (!chosen?.name || !chosen.port) return direct;
    const target = String(chosen.name).replace(/\.$/, '');
    return {
      host: target,
      port: Number(chosen.port),
      srv: {
        name: target,
        port: Number(chosen.port),
        priority: Number(chosen.priority) || 0,
        weight: Number(chosen.weight) || 0,
      },
    };
  } catch {
    // No SRV (or an unavailable DNS server) keeps the direct host:port path.
    return direct;
  }
}

export async function pingServer(host, port = 25565, options = {}) {
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 5000;
  const gameVersion = options.gameVersion ?? '1.21.1';
  const loaderVersion = options.loaderVersion ?? '21.1.268';
  const requestedHost = String(host ?? '').trim();
  const requestedPort = Number(port) || 25565;
  const endpoint = await resolveMinecraftEndpoint(requestedHost, requestedPort, options);
  const addressLabel = endpoint.srv
    ? `${requestedHost}:${requestedPort}（SRV → ${endpoint.host}:${endpoint.port}）`
    : `${endpoint.host}:${endpoint.port}`;
  const startedAt = performance.now();

  return new Promise(resolve => {
    let settled = false;
    let buffer = Buffer.alloc(0);
    let phase = 0;
    let pingSentAt = 0;
    let statusInfo = null;
    const socket = net.connect({ host: endpoint.host, port: endpoint.port });

    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };

    const fail = (code, error) => finish({
      ok: false,
      host: requestedHost,
      port: requestedPort,
      resolvedHost: endpoint.host,
      resolvedPort: endpoint.port,
      srvUsed: Boolean(endpoint.srv),
      srv: endpoint.srv,
      code,
      error,
      elapsedMs: Math.round(performance.now() - startedAt),
      summary: `无法连接 ${addressLabel}：${error}`,
    });

    const timer = setTimeout(() => {
      fail('timeout', `${timeoutMs}ms 内没有收到状态响应（服务器可能离线，或端口被防火墙拦截）`);
    }, timeoutMs);

    socket.on('error', error => fail('network', networkError(error)));
    socket.on('close', () => {
      if (!settled) fail('closed', '服务器在完整回应前关闭了连接');
    });
    socket.on('connect', () => {
      const handshake = buildHandshake(requestedHost, requestedPort, PROTOCOL_1_21_1);
      const request = packet(encodeVarInt(0));
      socket.write(Buffer.concat([packet(handshake), request]));
    });

    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      try {
        while (!settled) {
          const length = tryReadVarInt(buffer, 0);
          if (!length) return;
          if (length.value > 2 * 1024 * 1024) {
            fail('invalid', '服务器返回的状态包过大');
            return;
          }
          if (buffer.length < length.next + length.value) return;
          const frame = buffer.subarray(length.next, length.next + length.value);
          buffer = buffer.subarray(length.next + length.value);
          const packetId = tryReadVarInt(frame, 0);
          if (!packetId) continue;

          if (phase === 0 && packetId.value === 0) {
            const stringLength = tryReadVarInt(frame, packetId.next);
            if (!stringLength) {
              fail('invalid', '状态响应中的 JSON 长度无效');
              return;
            }
            const jsonStart = stringLength.next;
            const jsonEnd = jsonStart + stringLength.value;
            if (jsonEnd > frame.length) {
              fail('invalid', '状态响应中的 JSON 不完整');
              return;
            }
            const json = JSON.parse(frame.subarray(jsonStart, jsonEnd).toString('utf8'));
            statusInfo = parseStatus(json, addressLabel, gameVersion, loaderVersion);
            phase = 1;
            pingSentAt = performance.now();
            const pingPayload = Buffer.alloc(9);
            pingPayload[0] = 1;
            pingPayload.writeBigInt64BE(BigInt(Date.now()), 1);
            socket.write(packet(pingPayload));
          } else if (phase === 1 && packetId.value === 1) {
            const pong = frame.length >= packetId.next + 8 ? frame.subarray(packetId.next, packetId.next + 8) : null;
            if (!pong) {
              fail('invalid', '服务器返回的 pong 包长度不足');
              return;
            }
            const latencyMs = Math.max(0, Math.round(performance.now() - pingSentAt));
            finish({
              ok: true,
              host: requestedHost,
              port: requestedPort,
              resolvedHost: endpoint.host,
              resolvedPort: endpoint.port,
              srvUsed: Boolean(endpoint.srv),
              srv: endpoint.srv,
              latencyMs,
              ...statusInfo,
              summary: `${statusInfo.summary}，延迟 ${latencyMs} ms`,
            });
          }
        }
      } catch (error) {
        fail('invalid', `服务器返回的响应无法解析：${error.message}`);
      }
    });
  });
}

function parseStatus(json, addressLabel, gameVersion, loaderVersion) {
  const versionName = String(json?.version?.name ?? '');
  const protocol = typeof json?.version?.protocol === 'number' ? json.version.protocol : null;
  const motd = stripLegacyFormatting(flattenText(json?.description));
  const players = {
    online: Number(json?.players?.online ?? 0),
    max: Number(json?.players?.max ?? 0),
    sample: Array.isArray(json?.players?.sample)
      ? json.players.sample.map(player => String(player?.name ?? '')).filter(Boolean).slice(0, 12)
      : [],
  };
  const haystack = `${versionName} ${motd}`;
  let modLoaderHint = 'unknown';
  if (/neoforge/i.test(haystack) || json?.neoforgeData !== undefined) modLoaderHint = 'neoforge';
  else if (/forge/i.test(haystack) || json?.forgeData !== undefined) modLoaderHint = 'forge';
  else if (/fabric/i.test(haystack)) modLoaderHint = 'fabric';

  const warnings = [];
  const protocolMatches = protocol === PROTOCOL_1_21_1;
  const nameMentionsTarget = /1\.21\.1/.test(haystack) || /21\.1\./.test(versionName);
  if (!protocolMatches && !nameMentionsTarget) {
    warnings.push(`服务器报告的版本是 ${versionName || '未知'}（协议 ${protocol ?? '未知'}），无法确认是 Minecraft ${gameVersion}。`);
  }
  if (modLoaderHint === 'neoforge') {
    const match = versionName.match(/\b21\.1\.(\d+)\b/);
    if (match && Number(match[1]) > 0) {
      const reported = Number(match[1]);
      const expected = Number(String(loaderVersion).split('.').pop());
      if (Number.isFinite(expected) && reported !== expected) {
        warnings.push(`服务器 NeoForge 版本为 ${versionName}，本地配置的加载器版本为 ${loaderVersion}。模组兼容性按本地配置检查。`);
      }
    }
  } else if (modLoaderHint !== 'unknown') {
    warnings.push(`状态信息显示的服务端类型是 ${modLoaderHint}，不是 NeoForge。`);
  }

  const targetNote = warnings.length === 0 && modLoaderHint === 'neoforge'
    ? '匹配目标 NeoForge 1.21.1 服务器'
    : modLoaderHint === 'unknown' ? '已连上服务器，但状态信息没有标明 NeoForge' : warnings[0];
  const summary = `${addressLabel} 在线 · ${motd || '无 MOTD'} · 版本 ${versionName || '未知'}（协议 ${protocol ?? '未知'}）· 玩家 ${players.online}/${players.max} · ${targetNote}`;

  return {
    protocol,
    versionName,
    motd,
    players,
    modLoaderHint,
    isNeoForge: modLoaderHint === 'neoforge',
    expected: { gameVersion, loaderVersion, protocol: PROTOCOL_1_21_1 },
    warnings,
    summary,
  };
}
