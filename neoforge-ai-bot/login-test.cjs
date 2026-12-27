'use strict';

const crypto = require('node:crypto');
const mineflayer = require('mineflayer');
const yggdrasil = require('yggdrasil');

const AUTH = 'https://littleskin.cn/api/yggdrasil/authserver';
const SESSION = 'https://littleskin.cn/api/yggdrasil/sessionserver';

function mcHexDigest(hash) {
  const buffer = Buffer.from(hash);
  const negative = buffer.readInt8(0) < 0;
  if (negative) {
    let carry = true;
    for (let i = buffer.length - 1; i >= 0; i -= 1) {
      const value = (~buffer[i]) & 0xff;
      if (carry) {
        carry = value === 0xff;
        buffer[i] = carry ? 0 : value + 1;
      } else {
        buffer[i] = value;
      }
    }
  }
  return (negative ? '-' : '') + buffer.toString('hex').replace(/^0+/, '');
}

function serverHash(serverId, sharedSecret, publicKey) {
  return mcHexDigest(crypto.createHash('sha1').update(serverId).update(sharedSecret).update(publicKey).digest());
}

/**
 * Connect a Mineflayer bot using a LittleSkin (Yggdrasil) session.
 * Returns diagnostic events; never logs access tokens or passwords.
 */
async function run({
  username,
  password,
  profileName = 'MinEgdAl',
  waitMs = 45000,
  onEvent,
  onBot,
  host = 'jp-tyo-bgp-1.ofalias.net',
  port = 43593,
  fakeHost = 'minegdemcserver.cc.cd',
}) {
  const events = [];
  const record = (type, text) => {
    const line = `${type} ${String(text ?? '').slice(0, 700)}`;
    events.push(line);
    if (onEvent) onEvent(line);
  };

  const clientToken = `dsh-neoforge-${Date.now()}`;
  const authResponse = await fetch(`${AUTH}/authenticate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ agent: { name: 'Minecraft', version: 1 }, username, password, clientToken, requestUser: true }),
  });
  const auth = await authResponse.json();
  if (!auth.accessToken) {
    return { ok: false, stage: 'authenticate', error: auth.errorMessage || auth.error || `HTTP ${authResponse.status}` };
  }
  const profiles = auth.availableProfiles || [];
  const profile = profiles.find(p => p.name === profileName) || profiles[0];
  if (!profile) return { ok: false, stage: 'profile', error: 'No Minecraft profile on this LittleSkin account' };

  const refreshResponse = await fetch(`${AUTH}/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      accessToken: auth.accessToken,
      clientToken: auth.clientToken || clientToken,
      selectedProfile: { id: profile.id, name: profile.name },
      requestUser: true,
    }),
  });
  const refreshed = await refreshResponse.json();
  if (!refreshed.accessToken) {
    return { ok: false, stage: 'refresh', error: refreshed.errorMessage || refreshed.error || `HTTP ${refreshResponse.status}` };
  }
  record('auth', `ok profile=${profile.name}`);

  // Instrument only the join/hasJoined calls so a failed server-side session
  // check can be distinguished from a missing profile key or other causes.
  const originalServer = yggdrasil.server;
  yggdrasil.server = function wrappedServer(options) {
    const server = originalServer(options);
    const originalJoin = server.join;
    server.join = function wrappedJoin(...args) {
      const callback = args[args.length - 1];
      const rawArgs = args.slice(0, -1);
      args[args.length - 1] = (error, result) => {
        record('join', error ? `error=${error.message}` : `ok ${JSON.stringify(result)}`);
        if (!error) {
          record('joinArgs', JSON.stringify({ selectedProfile: rawArgs[1], serverIdEmpty: !rawArgs[2] }));
          const hash = serverHash(rawArgs[2], rawArgs[3], rawArgs[4]);
          fetch(`${SESSION}/session/minecraft/hasJoined?username=${encodeURIComponent(profile.name)}&serverId=${encodeURIComponent(hash)}`)
            .then(async response => record('selfHasJoined', `status=${response.status} body=${(await response.text()).slice(0, 120)}`))
            .catch(fetchError => record('selfHasJoined', `error=${fetchError.message}`));
          setTimeout(() => {
            server.hasJoined(profile.name, rawArgs[2], rawArgs[3], rawArgs[4], (checkError, profileData) => {
              record('libraryHasJoined', checkError ? `error=${checkError.message}` : `ok id=${profileData && profileData.id}`);
            });
          }, 600);
        }
        callback(error, result);
      };
      return originalJoin(...args);
    };
    return server;
  };

  let bot;
  try {
    bot = mineflayer.createBot({
      host,
      port,
      fakeHost,
      version: '1.21.1',
      username: profile.name,
      auth: 'mojang',
      authServer: AUTH,
      sessionServer: SESSION,
      session: {
        accessToken: refreshed.accessToken,
        clientToken: refreshed.clientToken || clientToken,
        selectedProfile: refreshed.selectedProfile || profile,
        availableProfiles: profiles,
      },
      profilesFolder: false,
      logErrors: false,
      hideErrors: true,
      checkTimeoutInterval: 30000,
    });
  } catch (error) {
    yggdrasil.server = originalServer;
    return { ok: false, stage: 'createBot', error: error.stack || error.message, events };
  }

  if (onBot) onBot(bot);
  bot.on('login', () => record('login', `username=${bot.username}`));
  bot.on('spawn', () => record('spawn', JSON.stringify({ position: bot.entity && bot.entity.position, dimension: bot.game && bot.game.dimension })));
  bot.on('error', error => record('error', error && (error.stack || error.message) ? (error.stack || error.message) : error));
  bot.on('kicked', reason => record('kicked', JSON.stringify(reason)));
  bot.on('end', reason => record('end', reason));

  const outcome = await new Promise(resolve => {
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    bot.once('spawn', () => setTimeout(() => finish({ spawned: true }), 3000));
    bot.once('end', () => finish({ spawned: false }));
    setTimeout(() => finish({ spawned: Boolean(bot.entity) }), waitMs);
  });

  let snapshot = null;
  try {
    snapshot = {
      username: bot.username,
      position: bot.entity ? { ...bot.entity.position } : null,
      dimension: bot.game ? bot.game.dimension : null,
    };
  } catch {}
  return { ok: true, events, ...outcome, snapshot, bot };
}

module.exports = { run };
