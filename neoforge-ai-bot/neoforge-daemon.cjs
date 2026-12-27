'use strict';

// Long-lived Mineflayer daemon for the MinEgde NeoForge server.
// Runs in its own OS process so it keeps answering keepalive packets even when
// the DSH CUA evaluation context is idle. Credentials come only from env.
const fs = require('node:fs');
const path = require('node:path');
const { joinToServer } = require('./neoforge-join.cjs');

const base = __dirname;
const logFile = path.join(base, 'daemon.log');
const statusFile = path.join(base, 'daemon-status.json');
const pidFile = path.join(base, 'daemon.pid');

const user = process.env.MINE_USER;
const password = process.env.MINE_PASSWORD;
const gamePassword = process.env.MINE_GAME_PASSWORD;
const profileName = process.env.MINE_PROFILE || 'MinEgdAl';
const reconnectMs = Number(process.env.MINE_RECONNECT_MS) || 5000;

if (!user || !password || !gamePassword) {
  console.error('Missing MINE_USER / MINE_PASSWORD / MINE_GAME_PASSWORD');
  process.exit(1);
}

fs.writeFileSync(pidFile, String(process.pid));
function log(message) {
  const line = `${new Date().toISOString()} ${message}`;
  fs.appendFileSync(logFile, `${line}\n`);
  console.log(line);
}
function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
function writeStatus(status) {
  try { fs.writeFileSync(statusFile, JSON.stringify(status, null, 2)); } catch {}
}
function logRelevant(line) {
  if (/spawn|login|kicked|error|ignored|end/i.test(line)) log(`event ${line.slice(0, 600)}`);
}

let stopping = false;
process.on('SIGTERM', () => { stopping = true; });
process.on('SIGINT', () => { stopping = true; });

async function connectOnce() {
  log(`connecting as ${profileName}`);
  let result;
  try {
    result = await joinToServer({
      username: user,
      password,
      profileName,
      waitMs: 30000,
      onLog: logRelevant,
      onEvent: logRelevant,
    });
  } catch (error) {
    log(`joinToServer threw: ${error.stack || error}`);
    return;
  }

  if (!result || !Array.isArray(result.events)) {
    log('joinToServer returned no usable result; will retry');
    return;
  }

  const bot = result.bot;
  const spawned = result.events.some(line => line.startsWith('spawn '));
  if (!spawned) {
    log(`no spawn: ${JSON.stringify(result.events.slice(-4)).slice(0, 1800)}`);
    try { bot.quit('retry'); } catch {}
    return;
  }

  let resolveEnd;
  const ended = new Promise(resolve => { resolveEnd = resolve; });
  let endedAlready = false;
  bot.once('end', reason => {
    if (endedAlready) return;
    endedAlready = true;
    log(`end ${reason}`);
    writeStatus({ pid: process.pid, state: 'offline', reason: String(reason), updatedAt: new Date().toISOString() });
    resolveEnd();
  });
  bot.on('kicked', reason => log(`kicked ${JSON.stringify(reason).slice(0, 800)}`));
  bot.on('error', error => log(`error ${String(error?.message || error).slice(0, 500)}`));

  // The server has an AuthMe-style plugin: after every new connection use /login.
  await sleep(600);
  try { await bot.chat(`/login ${gamePassword}`); } catch (error) { log(`/login write failed: ${error.message}`); }
  await sleep(1200);
  try { await bot.chat('我回来啦～ 这次是后台常驻版，不会再随便掉线了'); } catch (error) { log(`greeting failed: ${error.message}`); }

  const started = Date.now();
  writeStatus({
    pid: process.pid,
    state: 'online',
    username: bot.username,
    position: bot.entity?.position,
    health: bot.health,
    food: bot.food,
    startedAt: new Date(started).toISOString(),
    updatedAt: new Date().toISOString(),
  });
  log(`online at ${JSON.stringify(bot.entity?.position)} health=${bot.health} food=${bot.food}`);

  // Heartbeat the status file from the daemon process (proof of liveness).
  const heartbeat = setInterval(() => {
    if (endedAlready) return;
    writeStatus({
      pid: process.pid,
      state: 'online',
      username: bot.username,
      position: bot.entity ? { x: bot.entity.position.x, y: bot.entity.position.y, z: bot.entity.position.z } : null,
      health: bot.health,
      food: bot.food,
      uptimeSeconds: Math.round((Date.now() - started) / 1000),
      updatedAt: new Date().toISOString(),
    });
  }, 5000);
  setInterval(() => { if (!endedAlready) log(`alive pid=${process.pid} pos=${JSON.stringify(bot.entity?.position)}`); }, 60000);

  await ended;
  clearInterval(heartbeat);
}

(async () => {
  log(`daemon started pid=${process.pid}`);
  while (!stopping) {
    await connectOnce();
    if (stopping) break;
    log(`reconnecting in ${reconnectMs}ms`);
    await sleep(reconnectMs);
  }
  log('daemon stopped');
})().catch(error => {
  log(`fatal: ${error.stack || error}`);
  process.exitCode = 1;
});
