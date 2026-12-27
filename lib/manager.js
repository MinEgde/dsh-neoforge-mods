import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { checkCompatibility, inspectJarBuffer } from './metadata.js';
import {
  classifySource,
  downloadToFile,
  findVersionByHash,
  getProject,
  getVersion,
  listProjectVersions,
  primaryFile,
  searchProjects,
  selectProjectVersion,
} from './modrinth.js';

const MAX_METADATA_FILE = 2 * 1024 * 1024;

export function normalizeConfig(raw = {}) {
  const numberOr = (value, fallback) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  };
  const inboxDir = path.resolve(String(raw.inboxDir || path.join(os.homedir(), 'DSH-NeoForge-Mods', 'inbox')));
  return {
    inboxDir,
    modsDir: path.resolve(String(raw.modsDir || path.join(path.dirname(inboxDir), 'server-mods'))),
    serverHost: String(raw.serverHost || '127.0.0.1'),
    serverPort: Math.max(1, Math.min(65535, Math.trunc(numberOr(raw.serverPort, 25565)))),
    gameVersion: String(raw.gameVersion || '1.21.1'),
    loaderVersion: String(raw.loaderVersion || '21.1.268'),
    pollIntervalMs: Math.max(500, Math.min(60000, Math.trunc(numberOr(raw.pollIntervalMs, 2500)))),
    autoWatchInbox: raw.autoWatchInbox !== false,
    resolveDependencies: raw.resolveDependencies !== false,
    maxDownloadMB: Math.max(1, Math.min(4096, Math.trunc(numberOr(raw.maxDownloadMB, 256)))),
  };
}

export function sha1Hex(buffer) {
  return createHash('sha1').update(buffer).digest('hex');
}

function timestampForFile(date = new Date()) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

function shortRandom() {
  return randomBytes(3).toString('hex');
}

function sanitizeFileName(name) {
  let base = path.basename(String(name || 'mod.jar'))
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/^\.+/, '')
    .trim();
  if (!base) base = 'mod.jar';
  if (!/\.jar$/i.test(base)) base += '.jar';
  if (base.length > 160) base = `${base.slice(0, 150)}.jar`;
  return base;
}

function assertSimpleName(name) {
  if (typeof name !== 'string' || name.length === 0 || path.basename(name) !== name || name.includes('/') || name.includes('\\')) {
    throw new Error('文件名无效。');
  }
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function moveFile(source, destination) {
  await fsp.mkdir(path.dirname(destination), { recursive: true });
  try {
    await fsp.rename(source, destination);
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
    await fsp.copyFile(source, destination);
    await fsp.unlink(source);
  }
}

function uniqueWarnings(warnings) {
  return [...new Set(warnings.filter(Boolean).map(value => String(value)))];
}

/**
 * Owns the inbox/drop-folder workflow and the actual server mods directory.
 * It is deliberately independent of Cordis so it can be tested with plain Node.
 */
export class ModManager {
  constructor(rawConfig = {}) {
    this.config = normalizeConfig(rawConfig);
    this.inboxDir = this.config.inboxDir;
    this.rootDir = path.dirname(this.inboxDir);
    this.modsDir = this.config.modsDir;
    this.installedDir = path.join(this.rootDir, 'installed');
    this.failedDir = path.join(this.rootDir, 'failed');
    this.backupRoot = path.join(this.rootDir, '.backups');
    this.stateDir = path.join(this.rootDir, '.state');
    this.stagingDir = path.join(this.stateDir, 'staging');
    this.activityLog = path.join(this.stateDir, 'activity.log');
    this._processing = new Set();
    this._ready = null;
  }

  async ensureWorkspace() {
    if (!this._ready) {
      this._ready = (async () => {
        for (const directory of [
          this.inboxDir,
          this.modsDir,
          this.installedDir,
          this.failedDir,
          this.backupRoot,
          this.stateDir,
          this.stagingDir,
        ]) {
          await fsp.mkdir(directory, { recursive: true });
        }
        const readme = path.join(this.rootDir, 'README.txt');
        if (!existsSync(readme)) {
          const text = [
            'NeoForge 模组投放目录（由 DSH 插件「NeoForge 模组管家」创建）',
            '',
            '把 NeoForge 1.21.1 的 .jar 模组直接放进 inbox 文件夹即可。',
            '插件会自动检查模组元数据、尝试从 Modrinth 解析必需依赖，并复制到服务端的 mods 文件夹。',
            '',
            `投放目录: ${this.inboxDir}`,
            `服务端模组目录: ${this.modsDir}`,
            '',
            '处理结果：',
            '  installed/  已成功处理的原文件（带时间戳）',
            '  failed/     未通过校验的文件和 .error.txt 原因',
            '  .state/     活动日志、临时文件',
            '  .backups/   被新版本替换或移除的旧模组备份',
            '',
            '注意：新模组只在服务端重启后生效；插件不会自动重启服务端。',
            '建议先停止服务端，再投放、替换或移除模组。',
            '也可以直接在对话里说“安装 Modrinth 的 某模组”。',
            '要修改服务器地址、投放目录或服务端 mods 目录：打开 DSH 设置 → 「模组管家」。',
            '没看到成功结果时，可以问 DSH：“看看投放目录最近的失败记录”。',
            '',
          ].join('\r\n');
          await fsp.writeFile(readme, text, 'utf8');
        }
        await this._appendLog('workspace ready');
      })();
    }
    return this._ready;
  }

  async _appendLog(message) {
    await fsp.mkdir(this.stateDir, { recursive: true });
    const clean = String(message).replace(/\s+/g, ' ').slice(0, 1500);
    await fsp.appendFile(this.activityLog, `[${new Date().toISOString()}] ${clean}\n`, 'utf8').catch(() => {});
  }

  async _readRecentLog(lines = 6) {
    try {
      const text = await fsp.readFile(this.activityLog, 'utf8');
      return text.trimEnd().split(/\r?\n/).slice(-lines);
    } catch {
      return [];
    }
  }

  async listInbox() {
    await this.ensureWorkspace();
    let entries;
    try {
      entries = await fsp.readdir(this.inboxDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const found = [];
    for (const entry of entries) {
      if (!entry.isFile() || !/\.jar$/i.test(entry.name) || entry.name.startsWith('.')) continue;
      try {
        const stat = await fsp.stat(path.join(this.inboxDir, entry.name));
        found.push({ file: entry.name, size: stat.size, mtimeMs: stat.mtimeMs });
      } catch {
        // The file may have been moved while it was being listed.
      }
    }
    return found.sort((a, b) => a.file.localeCompare(b.file));
  }

  async scanInstalled() {
    let entries;
    try {
      entries = await fsp.readdir(this.modsDir, { withFileTypes: true });
    } catch {
      return { mods: [], invalid: [] };
    }
    const mods = [];
    const invalid = [];
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isFile() || !/\.jar$/i.test(entry.name) || entry.name.startsWith('.')) continue;
      const filePath = path.join(this.modsDir, entry.name);
      try {
        const buffer = await fsp.readFile(filePath);
        const info = inspectJarBuffer(buffer);
        const primary = info.mods[0];
        mods.push({
          file: entry.name,
          path: filePath,
          size: buffer.length,
          sha1: sha1Hex(buffer),
          modId: primary.modId,
          modIds: info.mods.map(mod => mod.modId),
          name: primary.name,
          version: primary.version,
          embeddedMods: info.embeddedMods,
          dependencies: info.dependencies,
        });
      } catch (error) {
        invalid.push({ file: entry.name, error: error.message });
      }
    }
    return { mods, invalid };
  }

  adaptInstalledForCompatibility(installedScan) {
    const adapted = [];
    for (const mod of installedScan.mods) {
      adapted.push({
        ...mod,
        modIds: mod.modIds ?? [mod.modId],
      });
      // Jar-in-Jar libraries satisfy dependencies of other installed mods.
      // They are kept as separate entries so their own versions are compared,
      // not the host jar's version.
      for (const embedded of mod.embeddedMods ?? []) {
        adapted.push({
          modId: embedded.modId,
          modIds: [embedded.modId],
          version: embedded.version,
          name: embedded.name,
          embeddedIn: mod.file,
        });
      }
    }
    return adapted;
  }

  checkCandidate(info, installedScan) {
    return checkCompatibility(info, {
      gameVersion: this.config.gameVersion,
      loaderVersion: this.config.loaderVersion,
      installedMods: this.adaptInstalledForCompatibility(installedScan),
    });
  }

  _formatCompatibilityFailure(label, compatibility) {
    return `${label} 与当前 NeoForge ${this.config.gameVersion} / ${this.config.loaderVersion} 服务端不兼容：${compatibility.issues.join('；')}`;
  }

  /**
   * Copy a validated in-memory JAR into modsDir. Existing jars that declare one
   * of the same mod ids are moved into .backups, never deleted.
   */
  async _installBuffer(buffer, fileName, info, source = {}) {
    await this.ensureWorkspace();
    const cleanName = sanitizeFileName(fileName);
    const installedScan = await this.scanInstalled();
    const incomingIds = new Set(info.mods.map(mod => mod.modId.toLowerCase()));
    const duplicateMods = installedScan.mods.filter(mod =>
      (mod.modIds ?? [mod.modId]).some(id => incomingIds.has(String(id).toLowerCase())));
    const sha1 = sha1Hex(buffer);

    const sameContent = duplicateMods.find(mod => mod.sha1 === sha1);
    if (sameContent) {
      return {
        file: sameContent.file,
        path: sameContent.path,
        modId: info.mods[0].modId,
        modIds: info.mods.map(mod => mod.modId),
        name: info.mods[0].name,
        version: info.mods[0].version,
        size: buffer.length,
        sha1,
        alreadyInstalled: true,
        replaced: [],
        backupDir: null,
        source,
      };
    }

    const finalPath = path.join(this.modsDir, cleanName);
    if (existsSync(finalPath) && !duplicateMods.some(mod => mod.file === cleanName)) {
      throw new Error(`服务端 mods 目录里已有同名文件 ${cleanName}，但它的 modId 不同。请改名后重试。`);
    }

    const dirsToBackup = [...new Set(duplicateMods.map(mod => mod.file))];
    const backupDir = dirsToBackup.length > 0
      ? path.join(this.backupRoot, `${timestampForFile()}-${shortRandom()}`)
      : null;
    const replaced = [];
    const tempPath = path.join(this.modsDir, `.neoforge-tmp-${shortRandom()}.jar`);

    try {
      if (backupDir) {
        await fsp.mkdir(backupDir, { recursive: true });
        for (const file of dirsToBackup) {
          const from = path.join(this.modsDir, file);
          const to = path.join(backupDir, file);
          await moveFile(from, to);
          replaced.push({ file, backupPath: to });
        }
      }
      await fsp.writeFile(tempPath, buffer, { flag: 'wx' });
      await fsp.rename(tempPath, finalPath);
    } catch (error) {
      await fsp.unlink(tempPath).catch(() => {});
      if (backupDir) {
        for (const item of replaced) {
          await moveFile(item.backupPath, path.join(this.modsDir, item.file)).catch(() => {});
        }
      }
      throw error;
    }

    const record = {
      file: cleanName,
      path: finalPath,
      modId: info.mods[0].modId,
      modIds: info.mods.map(mod => mod.modId),
      name: info.mods[0].name,
      version: info.mods[0].version,
      size: buffer.length,
      sha1,
      alreadyInstalled: false,
      replaced,
      backupDir,
      source,
    };
    await this._appendLog(`installed ${cleanName} (${record.modId} ${record.version})`
      + (replaced.length > 0 ? `; backed up ${replaced.map(item => item.file).join(', ')}` : ''));
    return record;
  }

  _finishResult(state) {
    const installed = state.installed;
    const changed = installed.some(record => !record.alreadyInstalled);
    const names = installed.map(record =>
      `${record.name || record.modId} ${record.version || ''}${record.alreadyInstalled ? '（已存在）' : ''}`.replace(/\s+/g, ' ').trim());
    const missing = [...new Map(state.missingDependencies.map(item =>
      [`${item.requiredBy}:${item.modId}:${item.versionRange}`, item])).values()];
    const incomplete = missing.length > 0;
    let summary = installed.length === 0
      ? '没有安装新的模组文件。'
      : `${changed ? '已安装' : '已存在'} ${installed.length} 个模组文件：${names.join('、')}。${changed ? '重启服务端后才会生效。' : ''}`;
    if (incomplete) {
      summary += ` 安装不完整：仍缺少必需依赖 ${missing.map(item => `${item.requiredBy} → ${item.modId} ${item.versionRange}`).join('、')}，服务端可能无法启动或该模组无法加载。`;
    }
    if (state.warnings.length > 0) summary += ` 有 ${uniqueWarnings(state.warnings).length} 条提醒，见 warnings。`;
    return {
      ok: true,
      complete: !incomplete,
      incomplete,
      installed,
      missingDependencies: missing,
      warnings: uniqueWarnings(state.warnings),
      restartRequired: changed,
      summary,
    };
  }

  _newState() {
    return {
      visitedVersions: new Set(),
      projectSelections: new Map(),
      installed: [],
      warnings: [],
      missingDependencies: [],
    };
  }

  _recordMissingDependencies(state, owner, missingDependencies) {
    for (const missing of missingDependencies) {
      state.missingDependencies.push({
        requiredBy: owner,
        modId: missing.modId,
        versionRange: missing.versionRange,
      });
    }
  }

  _attachPartialInstallState(error, state) {
    if (!state || state.installed.length === 0) return error;
    const changed = state.installed.filter(record => !record.alreadyInstalled);
    if (changed.length === 0) return error;
    const base = error instanceof Error ? error : new Error(String(error));
    const names = changed.map(record => `${record.name || record.modId} ${record.version || ''}`.trim()).join('、');
    const augmented = new Error(`${base.message} 注意：失败前已经写入或替换了 ${changed.length} 个文件：${names}。这些文件仍在服务端 mods 目录中，旧版本备份位于投放目录的 .backups。`);
    augmented.cause = base;
    return augmented;
  }

  async _runVersionInstall(version) {
    const state = this._newState();
    try {
      await this._installVersionRecursive(version, state, 0);
      return this._finishResult(state);
    } catch (error) {
      throw this._attachPartialInstallState(error, state);
    }
  }

  _rememberVersion(version, state, depth) {
    if (!version?.id) throw new Error('Modrinth 返回的版本信息缺少 id。');
    if (depth > 20) throw new Error('依赖层级超过 20 层，已停止以避免无限递归。');
    if (state.visitedVersions.has(version.id)) return false;
    const selected = state.projectSelections.get(version.project_id);
    if (selected && selected !== version.id) {
      state.warnings.push(`Modrinth 项目 ${version.project_id} 已选择了另一个版本 ${selected}，跳过 ${version.id}（${version.name ?? version.version_number ?? ''}）。`);
      state.visitedVersions.add(version.id);
      return false;
    }
    state.visitedVersions.add(version.id);
    state.projectSelections.set(version.project_id, version.id);
    return true;
  }

  async _projectForVersion(version, state) {
    const project = await getProject(version.project_id);
    if (project.project_type && project.project_type !== 'mod') {
      throw new Error(`Modrinth 项目 ${project.title ?? version.project_id} 的类型不是模组。`);
    }
    if (project.server_side === 'unsupported') {
      throw new Error(`Modrinth 项目「${project.title ?? version.project_id}」标记为仅客户端（server_side: unsupported），不能安装到服务端。`);
    }
    if (project.server_side === 'unknown') {
      state.warnings.push(`Modrinth 没有明确标注「${project.title ?? version.project_id}」是否支持服务端，请自行确认。`);
    }
    return project;
  }

  async _pickDependencyProjectVersion(projectId) {
    const project = await getProject(projectId);
    if (project.server_side === 'unsupported') {
      throw new Error(`必需依赖「${project.title ?? projectId}」标记为仅客户端，不能安装到服务端。`);
    }
    const versions = await listProjectVersions(projectId, {
      loader: 'neoforge',
      gameVersion: this.config.gameVersion,
    });
    // A required dependency must be installed even when its author only
    // publishes a beta. The caller reports that channel in the result.
    const version = selectProjectVersion(versions, { allowPrerelease: true });
    if (!version) {
      throw new Error(`必需依赖「${project.title ?? projectId}」没有适用于 NeoForge ${this.config.gameVersion} 的版本。`);
    }
    return version;
  }

  async _resolveRequiredDependency(dependency, state, depth) {
    if (dependency?.dependency_type !== 'required') return;
    let version = null;
    if (dependency.version_id) {
      const pinned = await getVersion(dependency.version_id);
      const pinnedLoaderOk = !Array.isArray(pinned.loaders) || pinned.loaders.includes('neoforge');
      const pinnedGameOk = !Array.isArray(pinned.game_versions) || pinned.game_versions.includes(this.config.gameVersion);
      if (pinnedLoaderOk && pinnedGameOk) {
        version = pinned;
      } else {
        // Some Modrinth dependency edges pin a Fabric file even for a
        // NeoForge mod (e.g. Ragdoll Reactions -> Sable). Fall back to the
        // same project's NeoForge build instead of failing the install.
        state.warnings.push(`Modrinth 为依赖固定了 ${pinned.version_number ?? dependency.version_id}（${(pinned.loaders ?? []).join('/') || '未知加载器'}），不适用于 NeoForge ${this.config.gameVersion}，已改用同一项目的 NeoForge 版本。`);
        const projectId = dependency.project_id ?? pinned.project_id;
        if (!projectId) throw new Error('Modrinth 依赖版本缺少项目 id，无法解析 NeoForge 构建。');
        version = await this._pickDependencyProjectVersion(projectId);
      }
    } else if (dependency.project_id) {
      version = await this._pickDependencyProjectVersion(dependency.project_id);
    } else {
      state.warnings.push('Modrinth 的一个必需依赖既没有 version_id 也没有 project_id，已跳过。');
      return;
    }
    await this._installVersionRecursive(version, state, depth + 1);
  }

  async _installVersionRecursive(version, state, depth) {
    if (!this._rememberVersion(version, state, depth)) return;
    if (Array.isArray(version.loaders) && !version.loaders.includes('neoforge')) {
      throw new Error(`Modrinth 版本 ${version.name ?? version.id} 没有适用于 NeoForge 的构建。`);
    }
    if (Array.isArray(version.game_versions) && !version.game_versions.includes(this.config.gameVersion)) {
      throw new Error(`Modrinth 版本 ${version.name ?? version.id} 不支持 Minecraft ${this.config.gameVersion}。`);
    }
    if (version.version_type && version.version_type !== 'release') {
      state.warnings.push(`使用非正式版 ${version.version_number ?? version.name}（${version.version_type}）。`);
    }
    const project = await this._projectForVersion(version, state);
    const file = primaryFile(version);
    if (!file?.url) throw new Error(`Modrinth 项目「${project.title ?? version.project_id}」的版本没有可下载的主文件。`);

    const filename = sanitizeFileName(file.filename || `${project.slug || version.project_id}-${version.version_number || version.id}.jar`);
    const stagingPath = path.join(this.stagingDir, `${timestampForFile()}-${shortRandom()}-${filename}`);
    let buffer;
    try {
      await downloadToFile(file.url, stagingPath, {
        expectedSha1: file.hashes?.sha1,
        expectedSha512: file.hashes?.sha512,
        maxBytes: this.config.maxDownloadMB * 1024 * 1024,
      });
      buffer = await fsp.readFile(stagingPath);
    } catch (error) {
      await fsp.unlink(stagingPath).catch(() => {});
      throw new Error(`下载「${project.title ?? filename}」失败：${error.message}`);
    }

    try {
      let info;
      try {
        info = inspectJarBuffer(buffer);
      } catch (error) {
        throw new Error(`「${file.filename ?? filename}」不是有效的 NeoForge 1.21.1 模组：${error.message}`);
      }
      const label = `「${info.mods[0].name || info.mods[0].modId}」`;
      const before = await this.scanInstalled();
      const beforeCompatibility = this.checkCandidate(info, before);
      state.warnings.push(...beforeCompatibility.warnings);
      if (!beforeCompatibility.compatible) {
        throw new Error(this._formatCompatibilityFailure(label, beforeCompatibility));
      }

      if (this.config.resolveDependencies) {
        for (const dependency of version.dependencies ?? []) {
          if (dependency?.dependency_type === 'required') {
            await this._resolveRequiredDependency(dependency, state, depth);
          }
        }
      }

      const after = await this.scanInstalled();
      const afterCompatibility = this.checkCandidate(info, after);
      state.warnings.push(...afterCompatibility.warnings);
      if (!afterCompatibility.compatible) {
        throw new Error(this._formatCompatibilityFailure(label, afterCompatibility));
      }
      this._recordMissingDependencies(state, info.mods[0].modId, afterCompatibility.missingDependencies);
      for (const missing of afterCompatibility.missingDependencies) {
        state.warnings.push(`${label} 声明依赖 ${missing.modId} ${missing.versionRange}，但在服务端模组中仍未找到它。`);
      }

      const record = await this._installBuffer(buffer, filename, info, {
        via: 'modrinth',
        projectSlug: project.slug ?? null,
        versionId: version.id,
        channel: version.version_type ?? null,
      });
      state.installed.push(record);
    } finally {
      await fsp.unlink(stagingPath).catch(() => {});
    }
  }

  async _findProjectOrThrow(projectSlugOrId) {
    try {
      return await getProject(projectSlugOrId);
    } catch (error) {
      if (error?.status === 404) throw new Error(`Modrinth 中找不到项目 "${projectSlugOrId}"。可以先用 neoforge_search_mods 搜索。`);
      throw error;
    }
  }

  async _pickProjectVersion(project, requestedVersion) {
    const versions = await listProjectVersions(project.id, {
      loader: 'neoforge',
      gameVersion: this.config.gameVersion,
    });
    if (!Array.isArray(versions) || versions.length === 0) {
      throw new Error(`Modrinth 项目「${project.title ?? project.id}」没有适用于 NeoForge ${this.config.gameVersion} 的版本。`);
    }
    if (requestedVersion) {
      const wanted = String(requestedVersion).trim().toLowerCase();
      const match = versions.find(version =>
        version.id.toLowerCase() === wanted
        || String(version.version_number ?? '').toLowerCase() === wanted
        || String(version.name ?? '').toLowerCase() === wanted);
      if (!match) {
        throw new Error(`项目「${project.title ?? project.id}」没有版本 "${requestedVersion}"。可用版本：${versions.slice(0, 8).map(version => version.version_number ?? version.name).join('、')}`);
      }
      return match;
    }
    const latestRelease = selectProjectVersion(versions);
    if (latestRelease) return latestRelease;
    const latestPreview = selectProjectVersion(versions, { allowPrerelease: true });
    throw new Error(`项目「${project.title ?? project.id}」没有正式版（release）${latestPreview ? `；最新测试版是 ${latestPreview.version_number ?? latestPreview.name}，如确认可用，请把 version 参数设为该版本号` : ''}。`);
  }

  async _installUnknownSource(text, options = {}) {
    const search = await searchProjects(text, { limit: 6 });
    const normalized = text.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '');
    const exact = search.results.filter(result =>
      result.slug.toLowerCase() === normalized || result.title.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '') === normalized);
    if (exact.length === 1) return this._installProjectReference(exact[0].slug, options);
    const candidates = search.results.slice(0, 5)
      .map((result, index) => `${index + 1}. ${result.title} (${result.slug})`)
      .join('；');
    if (candidates) {
      throw new Error(`无法确定要安装哪个模组。请改用准确的项目 slug 或链接。候选：${candidates}`);
    }
    throw new Error(`无法识别来源 "${text}"。请提供 Modrinth 项目 slug、Modrinth 页面链接、.jar 直链或本地 .jar 路径。`);
  }

  async _installProjectReference(projectRef, options = {}) {
    const project = await this._findProjectOrThrow(projectRef);
    if (project.server_side === 'unsupported') {
      throw new Error(`Modrinth 项目「${project.title ?? project.id}」标记为仅客户端（server_side: unsupported），不能安装到服务端。`);
    }
    const version = await this._pickProjectVersion(project, options.version);
    if (!version) throw new Error(`项目「${project.title ?? project.id}」没有可安装的版本。`);
    return this._runVersionInstall(version);
  }

  async _installExternalBuffer(buffer, filename, label, options = {}) {
    await this.ensureWorkspace();
    let info;
    try {
      info = inspectJarBuffer(buffer);
    } catch (error) {
      throw new Error(`${label} 不是有效的 NeoForge 1.21.1 模组：${error.message}`);
    }
    const state = this._newState();
    try {
    const before = await this.scanInstalled();
    const beforeCompatibility = this.checkCandidate(info, before);
    state.warnings.push(...beforeCompatibility.warnings);
    if (!beforeCompatibility.compatible) {
      throw new Error(this._formatCompatibilityFailure(`「${info.mods[0].name || info.mods[0].modId}」`, beforeCompatibility));
    }

    let hashVersion = null;
    try {
      hashVersion = await findVersionByHash(sha1Hex(buffer));
    } catch (error) {
      state.warnings.push(`无法用文件哈希查询 Modrinth（${error.message}），跳过自动依赖解析。`);
    }
    if (hashVersion) {
      try {
        const project = await getProject(hashVersion.project_id);
        if (project.server_side === 'unsupported') {
          throw new Error(`Modrinth 项目「${project.title ?? hashVersion.project_id}」标记为仅客户端，不能安装到服务端。`);
        }
        state.visitedVersions.add(hashVersion.id);
        state.projectSelections.set(hashVersion.project_id, hashVersion.id);
        if (this.config.resolveDependencies) {
          for (const dependency of hashVersion.dependencies ?? []) {
            if (dependency?.dependency_type === 'required') {
              await this._resolveRequiredDependency(dependency, state, 0);
            }
          }
        }
      } catch (error) {
        if (/仅客户端|服务端/.test(error.message)) throw error;
        state.warnings.push(`从 Modrinth 解析必需依赖失败：${error.message}`);
      }
    } else if (state.warnings.every(warning => !warning.includes('无法用文件哈希查询'))) {
      state.warnings.push('Modrinth 中找不到这个文件的哈希，无法自动解析其必需依赖。');
    }

    const after = await this.scanInstalled();
    const afterCompatibility = this.checkCandidate(info, after);
    state.warnings.push(...afterCompatibility.warnings);
    if (!afterCompatibility.compatible) {
      throw new Error(this._formatCompatibilityFailure(`「${info.mods[0].name || info.mods[0].modId}」`, afterCompatibility));
    }
    this._recordMissingDependencies(state, info.mods[0].modId, afterCompatibility.missingDependencies);
    for (const missing of afterCompatibility.missingDependencies) {
      state.warnings.push(`「${info.mods[0].name || info.mods[0].modId}」声明依赖 ${missing.modId} ${missing.versionRange}，但在服务端模组中未找到它。请补充投放该依赖。`);
    }
    const record = await this._installBuffer(buffer, options.filename || filename, info, {
      via: options.via || 'external',
      url: options.url || null,
    });
    state.installed.push(record);
    return this._finishResult(state);
    } catch (error) {
      throw this._attachPartialInstallState(error, state);
    }
  }

  /**
   * Install from a Modrinth slug/URL, a direct jar URL, a local jar path, or a name.
   * `options.version` optionally chooses a Modrinth version number or id.
   */
  async installFromSource(source, options = {}) {
    await this.ensureWorkspace();
    const classified = classifySource(source);
    if (classified.kind === 'modrinthVersion') {
      const version = await getVersion(classified.versionId);
      return this._runVersionInstall(version);
    }
    if (classified.kind === 'modrinthProject') {
      if (classified.versionId) {
        const version = await getVersion(classified.versionId);
        return this._runVersionInstall(version);
      }
      return this._installProjectReference(classified.project, options);
    }
    if (classified.kind === 'file') {
      let buffer;
      try {
        const stat = await fsp.stat(classified.path);
        if (!stat.isFile()) throw new Error('不是文件');
        buffer = await fsp.readFile(classified.path);
      } catch (error) {
        throw new Error(`无法读取本地模组文件 ${classified.path}：${error.message}`);
      }
      const filename = path.basename(classified.path);
      return this._installExternalBuffer(buffer, filename, `本地文件 ${filename}`, {
        via: 'local-file',
        filename,
      });
    }
    if (classified.kind === 'missingFile') {
      throw new Error(`本地模组文件不存在：${classified.path}`);
    }
    if (classified.kind === 'url') {
      const url = new URL(classified.url);
      let filename = path.basename(decodeURIComponent(url.pathname));
      if (!filename || !/\.jar$/i.test(filename)) filename = 'download.jar';
      const stagingPath = path.join(this.stagingDir, `${timestampForFile()}-${shortRandom()}-${sanitizeFileName(filename)}`);
      let download;
      let buffer;
      try {
        download = await downloadToFile(classified.url, stagingPath, {
          maxBytes: this.config.maxDownloadMB * 1024 * 1024,
        });
        buffer = await fsp.readFile(stagingPath);
      } catch (error) {
        await fsp.unlink(stagingPath).catch(() => {});
        throw new Error(`下载模组直链失败：${error.message}`);
      }
      try {
        return await this._installExternalBuffer(buffer, filename, `链接 ${classified.url}`, {
          via: 'url',
          url: classified.url,
          filename,
        });
      } finally {
        await fsp.unlink(stagingPath).catch(() => {});
      }
    }
    return this._installUnknownSource(classified.raw, options);
  }

  async installModrinthVersion(version, options = {}) {
    await this.ensureWorkspace();
    return this._runVersionInstall(version);
  }

  _findDependents(scan, removedMods) {
    const removedFiles = new Set(removedMods.map(mod => mod.file));
    const removedIds = new Set();
    for (const mod of removedMods) {
      for (const id of mod.modIds ?? [mod.modId]) removedIds.add(String(id).toLowerCase());
    }
    const dependents = [];
    for (const mod of scan.mods) {
      if (removedFiles.has(mod.file)) continue;
      for (const dependency of mod.dependencies ?? []) {
        if (dependency.type === 'required'
          && dependency.side !== 'client'
          && removedIds.has(String(dependency.modId).toLowerCase())) {
          dependents.push({
            modId: mod.modId,
            name: mod.name,
            file: mod.file,
            missingDependency: dependency.modId,
            versionRange: dependency.versionRange,
          });
        }
      }
    }
    return dependents;
  }

  async removeMod(selector, options = {}) {
    await this.ensureWorkspace();
    const text = String(selector ?? '').trim();
    if (!text) throw new Error('请指定要移除的模组 modId、显示名称或 .jar 文件名。');
    const scan = await this.scanInstalled();
    const query = text.toLowerCase();
    const exact = scan.mods.filter(mod =>
      mod.file.toLowerCase() === query
      || mod.modId.toLowerCase() === query
      || String(mod.name || '').toLowerCase() === query
      || (mod.modIds ?? []).some(id => id.toLowerCase() === query));
    if (exact.length === 0) {
      const candidates = scan.mods
        .filter(mod => mod.file.toLowerCase().includes(query) || mod.modId.toLowerCase().includes(query) || String(mod.name || '').toLowerCase().includes(query))
        .slice(0, 8)
        .map(mod => `${mod.modId} (${mod.file})`);
      throw new Error(candidates.length > 0
        ? `没有精确匹配 "${text}"。可能想移除的是：${candidates.join('、')}`
        : `服务端 mods 目录中没有找到 "${text}"。`);
    }
    const dependents = this._findDependents(scan, exact);
    if (dependents.length > 0 && options.force !== true) {
      const affected = dependents
        .map(item => `${item.name || item.modId}（${item.file}，需要 ${item.missingDependency} ${item.versionRange}）`)
        .join('、');
      throw new Error(`移除 ${exact.map(mod => mod.file).join('、')} 会让这些已安装模组缺少必需依赖：${affected}。没有修改任何文件。若确认要继续，请带 force: true 重试。`);
    }
    const backupDir = path.join(this.backupRoot, `${timestampForFile()}-${shortRandom()}`);
    await fsp.mkdir(backupDir, { recursive: true });
    const removed = [];
    for (const mod of exact) {
      const destination = path.join(backupDir, mod.file);
      await moveFile(mod.path, destination);
      removed.push({ file: mod.file, modId: mod.modId, version: mod.version, backupPath: destination });
    }
    await this._appendLog(`removed ${removed.map(item => item.file).join(', ')} -> ${backupDir}`);
    return {
      ok: true,
      removed,
      dependents,
      backupDir,
      restartRequired: true,
      summary: `已移除 ${removed.map(item => item.file).join('、')}，旧文件已备份到 ${backupDir}。重启服务端后生效。`
        + (dependents.length > 0
          ? ` 注意：${dependents.map(item => item.modId).join('、')} 现在缺少必需依赖，服务端可能无法正常启动。`
          : ''),
    };
  }

  async listFailed(limit = 20) {
    let entries;
    try {
      entries = await fsp.readdir(this.failedDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const items = [];
    for (const entry of entries) {
      if (!entry.isFile() || !/\.jar$/i.test(entry.name)) continue;
      const filePath = path.join(this.failedDir, entry.name);
      try {
        const stat = await fsp.stat(filePath);
        let reason = '没有找到 .error.txt 原因文件。';
        try {
          reason = (await fsp.readFile(`${filePath}.error.txt`, 'utf8')).replace(/\s+/g, ' ').trim().slice(0, 400)
            || reason;
        } catch {
          // Keep the fallback reason.
        }
        items.push({ file: entry.name, failedAt: new Date(stat.mtimeMs).toISOString(), reason, mtimeMs: stat.mtimeMs });
      } catch {
        // Ignore a failure entry that vanished between readdir and stat.
      }
    }
    items.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return items.slice(0, limit).map(({ mtimeMs: _mtimeMs, ...item }) => item);
  }

  async listMods() {
    await this.ensureWorkspace();
    const installed = await this.scanInstalled();
    const inbox = await this.listInbox();
    const failed = await this.listFailed(20);
    const recentActivity = await this._readRecentLog(8);
    const lastFailure = failed[0]
      ? ` 最近失败：${failed[0].file}（${failed[0].reason.slice(0, 160)}）`
      : '';
    return {
      ok: true,
      modsDir: this.modsDir,
      inboxDir: this.inboxDir,
      gameVersion: this.config.gameVersion,
      loaderVersion: this.config.loaderVersion,
      total: installed.mods.length,
      mods: installed.mods.map(mod => ({
        file: mod.file,
        modId: mod.modId,
        name: mod.name,
        version: mod.version,
        size: mod.size,
      })),
      invalid: installed.invalid,
      inbox: inbox.map(item => ({ file: item.file, size: item.size })),
      failed,
      recentActivity,
      summary: `服务端 mods：${installed.mods.length} 个模组文件`
        + (installed.invalid.length ? `，${installed.invalid.length} 个无法识别` : '')
        + `；投放目录：${inbox.length} 个待处理 JAR；失败区：${failed.length} 个。${lastFailure}`,
    };
  }

  /**
   * Process a jar that is already in inbox. The original is moved to staging
   * before validation, then to installed/ or failed/. Returns null if the file
   * could not be claimed yet (for example because a writer still has it open).
   */
  async tryProcessInboxFile(fileName) {
    await this.ensureWorkspace();
    assertSimpleName(fileName);
    if (!/\.jar$/i.test(fileName) || fileName.startsWith('.')) return null;
    if (this._processing.has(fileName)) return null;
    this._processing.add(fileName);
    const sourcePath = path.join(this.inboxDir, fileName);
    const stagingName = `${timestampForFile()}-${shortRandom()}-${sanitizeFileName(fileName)}`;
    const stagingPath = path.join(this.stagingDir, stagingName);
    try {
      try {
        const stat = await fsp.stat(sourcePath);
        if (!stat.isFile()) return null;
        await fsp.rename(sourcePath, stagingPath);
      } catch (error) {
        if (['ENOENT', 'EBUSY', 'EPERM', 'EACCES'].includes(error.code)) return null;
        throw error;
      }

      let state = null;
      try {
        const buffer = await fsp.readFile(stagingPath);
        let info;
        try {
          info = inspectJarBuffer(buffer);
        } catch (error) {
          throw new Error(`不是有效的 NeoForge 1.21.1 模组：${error.message}`);
        }
        state = this._newState();
        const before = await this.scanInstalled();
        const beforeCompatibility = this.checkCandidate(info, before);
        state.warnings.push(...beforeCompatibility.warnings);
        if (!beforeCompatibility.compatible) {
          throw new Error(this._formatCompatibilityFailure(`「${info.mods[0].name || info.mods[0].modId}」`, beforeCompatibility));
        }

        let hashVersion = null;
        try {
          hashVersion = await findVersionByHash(sha1Hex(buffer));
        } catch (error) {
          state.warnings.push(`无法用文件哈希查询 Modrinth（${error.message}），跳过自动依赖解析。`);
        }
        if (hashVersion) {
          try {
            const project = await getProject(hashVersion.project_id);
            if (project.server_side === 'unsupported') {
              throw new Error(`Modrinth 项目「${project.title ?? hashVersion.project_id}」标记为仅客户端，不能安装到服务端。`);
            }
            state.visitedVersions.add(hashVersion.id);
            state.projectSelections.set(hashVersion.project_id, hashVersion.id);
            if (this.config.resolveDependencies) {
              for (const dependency of hashVersion.dependencies ?? []) {
                if (dependency?.dependency_type === 'required') {
                  await this._resolveRequiredDependency(dependency, state, 0);
                }
              }
            }
          } catch (error) {
            if (/仅客户端/.test(error.message)) throw error;
            state.warnings.push(`从 Modrinth 解析依赖失败：${error.message}`);
          }
        } else if (state.warnings.every(warning => !warning.includes('无法用文件哈希查询'))) {
          state.warnings.push('Modrinth 中找不到这个文件的哈希，无法自动解析必需依赖。');
        }

        const after = await this.scanInstalled();
        const afterCompatibility = this.checkCandidate(info, after);
        state.warnings.push(...afterCompatibility.warnings);
        if (!afterCompatibility.compatible) {
          throw new Error(this._formatCompatibilityFailure(`「${info.mods[0].name || info.mods[0].modId}」`, afterCompatibility));
        }
        this._recordMissingDependencies(state, info.mods[0].modId, afterCompatibility.missingDependencies);
        for (const missing of afterCompatibility.missingDependencies) {
          state.warnings.push(`「${info.mods[0].name || info.mods[0].modId}」声明依赖 ${missing.modId} ${missing.versionRange}，但在服务端模组中没有找到它。请补充投放该依赖。`);
        }
        const record = await this._installBuffer(buffer, fileName, info, {
          via: 'inbox',
          originalName: fileName,
        });
        state.installed.push(record);
        const processedPath = path.join(this.installedDir, `${timestampForFile()}-${shortRandom()}-${sanitizeFileName(fileName)}`);
        await moveFile(stagingPath, processedPath);
        const result = { ...this._finishResult(state), file: fileName, processedPath };
        await this._appendLog(`inbox processed ${fileName}: ${result.summary}`);
        return result;
      } catch (error) {
        const message = this._attachPartialInstallState(error, state).message;
        const failedPath = path.join(this.failedDir, `${timestampForFile()}-${shortRandom()}-${sanitizeFileName(fileName)}`);
        await moveFile(stagingPath, failedPath).catch(() => {});
        await fsp.writeFile(`${failedPath}.error.txt`, message, 'utf8').catch(() => {});
        await this._appendLog(`inbox failed ${fileName}: ${message}`);
        return {
          ok: false,
          file: fileName,
          error: message,
          failedPath,
          summary: `拒绝 ${fileName}：${message}`,
        };
      }
    } finally {
      this._processing.delete(fileName);
    }
  }

  /**
   * Immediate inbox scan for the agent tool. Uses a short stability wait so a
   * jar copied a moment ago is not consumed mid-copy.
   */
  async scanInboxNow({ settleMs = 800 } = {}) {
    await this.ensureWorkspace();
    const files = await this.listInbox();
    const processed = [];
    const pending = [];
    for (const item of files) {
      if (this._processing.has(item.file)) {
        pending.push(item.file);
        continue;
      }
      if (settleMs > 0) {
        await delay(settleMs);
        try {
          const stat = await fsp.stat(path.join(this.inboxDir, item.file));
          if (stat.size !== item.size || Math.trunc(stat.mtimeMs) !== Math.trunc(item.mtimeMs)) {
            pending.push(item.file);
            continue;
          }
        } catch {
          continue;
        }
      }
      const outcome = await this.tryProcessInboxFile(item.file);
      if (outcome) processed.push(outcome);
      else pending.push(item.file);
    }
    return {
      ok: true,
      processed,
      pending,
      summary: files.length === 0
        ? '投放目录里没有待处理的 .jar 文件。'
        : `处理了 ${processed.length} 个文件${pending.length ? `，${pending.length} 个仍在写入或暂忙` : ''}：`
          + (processed.map(item => item.ok
            ? `${item.file} 成功`
            : `${item.file} 失败：${item.error}`).join('；') || '无'),
    };
  }

  /** All installed mods that declare a missing required dependency, for the list tool. */
  async dependencyWarnings() {
    const scan = await this.scanInstalled();
    const warnings = [];
    for (const mod of scan.mods) {
      const result = checkCompatibility(
        { mods: [{ modId: mod.modId, version: mod.version, name: mod.name }], dependencies: mod.dependencies, embeddedMods: mod.embeddedMods },
        {
          gameVersion: this.config.gameVersion,
          loaderVersion: this.config.loaderVersion,
          // An installed jar can declare its own bundled sub-mods as
          // incompatible (Sable does this); those are not separate mods.
          installedMods: this.adaptInstalledForCompatibility(scan).filter(entry => entry.embeddedIn !== mod.file),
        },
      );
      for (const missing of result.missingDependencies) {
        warnings.push({ modId: mod.modId, file: mod.file, missing: missing.modId, range: missing.versionRange });
      }
    }
    return warnings;
  }
}
