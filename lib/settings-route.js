import fsp from 'node:fs/promises';
import { pingServer } from './status.js';
import { publicSettings, validateSettings } from './settings.js';

export const SETTINGS_ROUTE = '/dsh-neoforge-mods';
const MAX_BODY_BYTES = 64 * 1024;

function sendJson(res, status, value) {
  const text = JSON.stringify(value);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(text);
}

async function readJsonBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_BODY_BYTES) throw new Error('请求内容过大。');
    chunks.push(bytes);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('必须提供 JSON 对象。');
    return value;
  } catch (error) {
    throw new Error(`请求 JSON 无效：${error.message}`);
  }
}

async function countJars(directory) {
  try {
    const entries = await fsp.readdir(directory, { withFileTypes: true });
    return entries.filter(entry => entry.isFile() && /\.jar$/i.test(entry.name)).length;
  } catch {
    return 0;
  }
}

async function overviewOf(manager) {
  return {
    installedJars: await countJars(manager.modsDir),
    inboxJars: await countJars(manager.inboxDir),
    failedJars: await countJars(manager.failedDir),
  };
}

function settingsResponse(manager, settingsFile, overview) {
  const overviewText = `服务端 mods 中有 ${overview.installedJars} 个 JAR · 投放目录 ${overview.inboxJars} 个待处理 · 失败区 ${overview.failedJars} 个`;
  return {
    ok: true,
    config: publicSettings(manager.config),
    settingsFile,
    overview,
    summary: overviewText,
  };
}

/**
 * Register the small JSON endpoint used by the settings section. It lives in
 * the same web server as the existing DSH GUI (same origin), so no CORS or
 * credentials are needed. Four routes: GET/PUT /settings, POST /test, GET /overview.
 */
export function registerSettingsRoute(webServer, {
  getManager,
  applyConfig,
  settingsFile,
  getLoadError,
  wakeWatcher,
}) {
  return webServer.register({
    kind: 'prefix',
    path: SETTINGS_ROUTE,
    handler: async (req, res) => {
      let sub = '/';
      try {
        const url = new URL(req.url ?? '/', 'http://localhost');
        sub = url.pathname.startsWith(SETTINGS_ROUTE)
          ? url.pathname.slice(SETTINGS_ROUTE.length) || '/'
          : url.pathname;
        const method = String(req.method ?? 'GET').toUpperCase();
        const manager = getManager();

        if (method === 'GET' && sub === '/settings') {
          const overview = await overviewOf(manager);
          sendJson(res, 200, {
            ...settingsResponse(manager, settingsFile, overview),
            loadError: getLoadError?.() ?? null,
          });
          return;
        }

        if (method === 'GET' && sub === '/overview') {
          sendJson(res, 200, { ok: true, ...(await overviewOf(manager)) });
          return;
        }

        if (method === 'PUT' && sub === '/settings') {
          const patch = await readJsonBody(req);
          if (Object.keys(patch).some(key => key === '__proto__' || key === 'constructor' || key === 'prototype')) {
            sendJson(res, 400, { ok: false, error: '设置字段无效。' });
            return;
          }
          const checked = validateSettings({ ...publicSettings(manager.config), ...patch });
          if (!checked.ok) {
            sendJson(res, 400, { ok: false, error: checked.errors.join(' '), errors: checked.errors });
            return;
          }
          try {
            const modsStat = await fsp.stat(checked.config.modsDir);
            if (!modsStat.isDirectory()) throw new Error('不是文件夹');
          } catch {
            sendJson(res, 400, {
              ok: false,
              error: `服务端 mods 目录不存在或不是文件夹：${checked.config.modsDir}。请先创建这个文件夹，或确认路径后重试。`,
              field: 'modsDir',
            });
            return;
          }
          const nextConfig = await applyConfig(checked.config);
          wakeWatcher?.();
          const nextManager = getManager();
          const overview = await overviewOf(nextManager);
          sendJson(res, 200, {
            ...settingsResponse(nextManager, settingsFile, overview),
            saved: true,
            config: publicSettings(nextConfig),
            summary: `已保存并立即生效。${settingsResponse(nextManager, settingsFile, overview).summary}`,
          });
          return;
        }

        if (method === 'POST' && sub === '/test') {
          const body = await readJsonBody(req);
          const host = String(body.serverHost ?? manager.config.serverHost).trim();
          const port = Number(body.serverPort ?? manager.config.serverPort);
          if (!host || host.length > 253 || /[\s/]/.test(host)) {
            sendJson(res, 400, { ok: false, error: '请填写有效的服务器地址（不要包含端口或空格）。' });
            return;
          }
          if (!Number.isInteger(port) || port < 1 || port > 65535) {
            sendJson(res, 400, { ok: false, error: '端口必须是 1 到 65535 之间的整数。' });
            return;
          }
          const result = await pingServer(host, port, {
            timeoutMs: 6000,
            gameVersion: String(body.gameVersion ?? manager.config.gameVersion),
            loaderVersion: String(body.loaderVersion ?? manager.config.loaderVersion),
          });
          sendJson(res, 200, result);
          return;
        }

        sendJson(res, 404, { ok: false, error: '未知设置接口。' });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        sendJson(res, 400, { ok: false, error: message });
      }
    },
  });
}
