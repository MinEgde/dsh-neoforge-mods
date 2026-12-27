import { createHash } from 'node:crypto';
import { open as openFile, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

export const MODRINTH_API = 'https://api.modrinth.com/v2';
export const USER_AGENT = 'MinEgde-DSH-NeoForgeMods/1.0.0 (local DeepSeek Harness plugin)';

export class ModrinthError extends Error {
  constructor(message, status, url) {
    super(message);
    this.name = 'ModrinthError';
    this.status = status;
    this.url = url;
  }
}

function timeoutSignal(signal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeout;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([signal, timeout]);
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  timeout.addEventListener('abort', abort, { once: true });
  return controller.signal;
}

async function modrinthFetch(url, { signal, timeoutMs = 20000 } = {}) {
  let response;
  try {
    response = await fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
      },
      signal: timeoutSignal(signal, timeoutMs),
      redirect: 'follow',
    });
  } catch (error) {
    if (error?.name === 'TimeoutError') throw new Error(`Modrinth 请求超时：${url}`);
    throw new Error(`无法连接 Modrinth：${error?.message ?? error}`);
  }
  const text = await response.text();
  if (!response.ok) {
    let detail = text.slice(0, 240).replace(/\s+/g, ' ').trim();
    try {
      const parsed = JSON.parse(text);
      detail = parsed?.description ?? parsed?.error ?? detail;
    } catch {
      // Keep the short text response.
    }
    throw new ModrinthError(`Modrinth API ${response.status}：${detail || response.statusText}`, response.status, url);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('Modrinth 返回了无法解析的 JSON。');
  }
}

export async function searchProjects(query, { limit = 5, signal, gameVersion = '1.21.1' } = {}) {
  const count = Math.max(1, Math.min(20, Math.trunc(Number(limit) || 5)));
  const params = new URLSearchParams({
    query: String(query ?? ''),
    limit: String(count),
    facets: JSON.stringify([
      ['project_type:mod'],
      ['categories:neoforge'],
      [`versions:${gameVersion}`],
      ['server_side:required', 'server_side:optional'],
    ]),
  });
  const data = await modrinthFetch(`${MODRINTH_API}/search?${params.toString()}`, { signal });
  return {
    totalHits: Number(data?.total_hits ?? 0),
    results: (data?.hits ?? []).map(hit => ({
      slug: hit.slug,
      projectId: hit.project_id,
      title: hit.title,
      description: hit.description,
      downloads: hit.downloads,
      follows: hit.follows,
      serverSide: hit.server_side,
      clientSide: hit.client_side,
      url: `https://modrinth.com/mod/${hit.slug}`,
    })),
  };
}

export async function getProject(projectId, options = {}) {
  return modrinthFetch(`${MODRINTH_API}/project/${encodeURIComponent(projectId)}`, options);
}

export async function getVersion(versionId, options = {}) {
  return modrinthFetch(`${MODRINTH_API}/version/${encodeURIComponent(versionId)}`, options);
}

export async function listProjectVersions(projectId, { loader = 'neoforge', gameVersion = '1.21.1', signal } = {}) {
  const params = new URLSearchParams({
    loaders: JSON.stringify([loader]),
    game_versions: JSON.stringify([gameVersion]),
  });
  return modrinthFetch(`${MODRINTH_API}/project/${encodeURIComponent(projectId)}/version?${params.toString()}`, { signal });
}

/**
 * Pick the newest release. Prereleases are only returned when explicitly
 * allowed, so a user-facing install never silently picks a beta or alpha.
 */
export function selectProjectVersion(versions, { allowPrerelease = false } = {}) {
  if (!Array.isArray(versions) || versions.length === 0) return null;
  const sorted = [...versions].sort((a, b) => String(b.date_published ?? '').localeCompare(String(a.date_published ?? '')));
  for (const type of allowPrerelease ? ['release', 'beta', 'alpha'] : ['release']) {
    const match = sorted.find(version => version.version_type === type);
    if (match) return match;
  }
  return allowPrerelease ? sorted[0] : null;
}

export function primaryFile(version) {
  const files = Array.isArray(version?.files) ? version.files : [];
  return files.find(file => file.primary) ?? files[0] ?? null;
}

export async function findVersionByHash(sha1, { signal } = {}) {
  try {
    return await modrinthFetch(`${MODRINTH_API}/version_file/${encodeURIComponent(sha1)}?algorithm=sha1`, { signal });
  } catch (error) {
    if (error instanceof ModrinthError && error.status === 404) return null;
    throw error;
  }
}

/**
 * Classify a user-supplied name, Modrinth page URL, direct jar URL, or local jar path.
 * Project lookup is intentionally left to the manager so network errors stay clear.
 */
export function classifySource(source) {
  const text = String(source ?? '').trim();
  if (!text) throw new Error('source 不能为空。');

  // Do this before new URL(): Windows drive paths such as C:\\mods\\foo.jar
  // parse as URLs with a "c:" protocol.
  const isHttp = /^https?:\/\//i.test(text);
  if (!isHttp && existsSync(text)) return { kind: 'file', path: path.resolve(text) };

  let url = null;
  try {
    url = new URL(text);
  } catch {
    // Not a URL.
  }
  if (url) {
    if (url.protocol === 'file:') {
      const filePath = decodeURIComponent(url.pathname.replace(/^\/([A-Za-z]:)/, '$1')).replaceAll('/', '\\');
      return { kind: 'file', path: filePath };
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      if (/^[A-Za-z]:[\\/]/.test(text) || text.startsWith('\\\\')) {
        return { kind: 'missingFile', path: text };
      }
      return { kind: 'unknown', raw: text };
    }
    if (/(^|\.)modrinth\.com$/i.test(url.hostname)) {
      const versionOnly = url.pathname.match(/^\/version\/([^/]+)/);
      if (versionOnly) return { kind: 'modrinthVersion', versionId: versionOnly[1] };
      const modPage = url.pathname.match(/^\/mod\/([^/]+)(?:\/version\/([^/]+))?/);
      if (modPage) return { kind: 'modrinthProject', project: modPage[1], versionId: modPage[2] || null };
      const projectPage = url.pathname.match(/^\/(?:project|projects)\/([^/]+)/);
      if (projectPage) return { kind: 'modrinthProject', project: projectPage[1], versionId: null };
    }
    return { kind: 'url', url: url.href };
  }

  if (text.endsWith('.jar') && existsSync(text)) return { kind: 'file', path: path.resolve(text) };
  if (/^[a-z0-9][a-z0-9._-]*$/i.test(text) && text.length <= 100) {
    return { kind: 'modrinthProject', project: text, versionId: null };
  }
  if (existsSync(text)) return { kind: 'file', path: path.resolve(text) };
  if (/^[A-Za-z]:[\\/]/.test(text) || text.startsWith('\\\\')) return { kind: 'missingFile', path: text };
  return { kind: 'unknown', raw: text };
}

export async function downloadToFile(url, destination, options = {}) {
  const maxBytes = options.maxBytes ?? 256 * 1024 * 1024;
  let response;
  try {
    response = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT },
      redirect: 'follow',
      signal: timeoutSignal(options.signal, options.timeoutMs ?? 180000),
    });
  } catch (error) {
    if (error?.name === 'TimeoutError') throw new Error(`下载超时：${url}`);
    throw new Error(`下载失败：${error?.message ?? error}`);
  }
  if (!response.ok) {
    throw new Error(`下载失败（HTTP ${response.status}）：${url}`);
  }
  const headerSize = Number(response.headers.get('content-length') ?? 0);
  if (headerSize > maxBytes) {
    throw new Error(`文件太大（${headerSize} 字节，限制 ${maxBytes} 字节）：${url}`);
  }

  const handle = await openFile(destination, 'w');
  const sha1 = createHash('sha1');
  const sha512 = createHash('sha512');
  let size = 0;
  try {
    if (!response.body) throw new Error(`下载响应没有内容：${url}`);
    for await (const chunk of response.body) {
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > maxBytes) throw new Error(`文件超过下载上限（${maxBytes} 字节）：${url}`);
      sha1.update(bytes);
      sha512.update(bytes);
      await handle.write(bytes);
    }
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => {});
    await unlink(destination).catch(() => {});
    throw error;
  }
  await handle.close();

  const hashes = { sha1: sha1.digest('hex'), sha512: sha512.digest('hex') };
  const expectedSha1 = options.expectedSha1?.toLowerCase();
  const expectedSha512 = options.expectedSha512?.toLowerCase();
  if ((expectedSha1 && expectedSha1 !== hashes.sha1) || (expectedSha512 && expectedSha512 !== hashes.sha512)) {
    await unlink(destination).catch(() => {});
    throw new Error(`下载文件的哈希校验失败：${url}`);
  }
  return { ...hashes, size };
}
