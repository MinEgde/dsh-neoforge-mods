import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { normalizeConfig } from './manager.js';

export const EDITABLE_KEYS = [
  'inboxDir',
  'modsDir',
  'serverHost',
  'serverPort',
  'gameVersion',
  'loaderVersion',
  'pollIntervalMs',
  'autoWatchInbox',
  'resolveDependencies',
  'maxDownloadMB',
];

export function settingsPathFor(env = process.env) {
  const profileDir = env.DSH_PROFILE_DIR
    || path.join(os.homedir(), '.dsh', 'profiles', env.DSH_PROFILE || 'desktop');
  return path.join(profileDir, 'neoforge-mods', 'settings.json');
}

export function readSettingsFile(filePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { saved: null, error: '设置文件不是 JSON 对象。' };
    }
    return { saved: parsed, error: null };
  } catch (error) {
    if (error?.code === 'ENOENT') return { saved: null, error: null };
    return { saved: null, error: `读取设置文件失败：${error.message}` };
  }
}

function pickEditable(config) {
  const picked = {};
  for (const key of EDITABLE_KEYS) picked[key] = config[key];
  return picked;
}

function isInside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/**
 * Validate a complete settings object. Messages are user-facing and mention
 * the field by its form label, because they are shown straight in the settings page.
 */
export function validateSettings(input) {
  const errors = [];
  const candidate = { ...input };
  const text = (key, label) => {
    if (typeof candidate[key] !== 'string' || candidate[key].trim() === '') {
      errors.push(`${label}不能为空。`);
      return '';
    }
    candidate[key] = candidate[key].trim();
    return candidate[key];
  };

  const inboxDir = text('inboxDir', '投放目录');
  const modsDir = text('modsDir', '服务端 mods 目录');
  for (const [value, label] of [[inboxDir, '投放目录'], [modsDir, '服务端 mods 目录']]) {
    if (value && !path.isAbsolute(value)) errors.push(`${label}必须是绝对路径。`);
  }
  if (inboxDir && modsDir && path.resolve(inboxDir).toLowerCase() === path.resolve(modsDir).toLowerCase()) {
    errors.push('投放目录不能和服务端 mods 目录是同一个路径。');
  } else if (inboxDir && modsDir && isInside(inboxDir, modsDir)) {
    errors.push('服务端 mods 目录不能放在投放目录里面；请分别使用独立目录。');
  } else if (inboxDir && modsDir && isInside(modsDir, inboxDir)) {
    errors.push('投放目录不能放在服务端 mods 目录里面，否则已安装的 JAR 会被再次当作待投放文件。');
  }

  const host = text('serverHost', '服务器地址');
  if (host && (host.length > 253 || /[\s/]/.test(host))) errors.push('服务器地址不能包含空白或斜杠；端口请填到单独的输入框。');

  const gameVersion = text('gameVersion', '目标游戏版本');
  const loaderVersion = text('loaderVersion', 'NeoForge 加载器版本');
  for (const [value, label] of [[gameVersion, '目标游戏版本'], [loaderVersion, 'NeoForge 加载器版本']]) {
    if (value && (value.length > 40 || !/^[0-9A-Za-z._+-]+$/.test(value))) {
      errors.push(`${label}只能包含版本号字符（数字、字母、点、横线、加号）。`);
    }
  }

  const integerInRange = (key, label, min, max) => {
    const value = candidate[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
      errors.push(`${label}必须是 ${min} 到 ${max} 之间的整数。`);
      return;
    }
  };
  integerInRange('serverPort', '服务器端口', 1, 65535);
  integerInRange('pollIntervalMs', '扫描间隔', 500, 60000);
  integerInRange('maxDownloadMB', '单个下载上限', 1, 4096);

  for (const [key, label] of [['autoWatchInbox', '自动处理投放目录'], ['resolveDependencies', '自动解析必需依赖']]) {
    if (typeof candidate[key] !== 'boolean') errors.push(`${label}必须是开启或关闭。`);
  }

  if (errors.length > 0) return { ok: false, config: null, errors };
  return { ok: true, config: normalizeConfig(candidate), errors: [] };
}

export function loadEffectiveConfig(rawConfig, filePath = settingsPathFor()) {
  const base = normalizeConfig(rawConfig);
  const { saved, error } = readSettingsFile(filePath);
  if (error) return { config: base, error };
  if (!saved) return { config: base, error: null };
  const merged = { ...base };
  for (const key of EDITABLE_KEYS) {
    if (Object.hasOwn(saved, key) && saved[key] !== undefined) merged[key] = saved[key];
  }
  const validated = validateSettings(merged);
  if (!validated.ok) {
    return { config: base, error: `设置文件无效，已使用默认配置：${validated.errors.join('；')}` };
  }
  return { config: validated.config, error: null };
}

export async function writeSettingsFile(filePath, config) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const data = JSON.stringify(pickEditable(config), null, 2) + '\n';
  await fsp.writeFile(temp, data, 'utf8');
  try {
    await fsp.rename(temp, filePath);
  } catch (error) {
    await fsp.unlink(temp).catch(() => {});
    throw error;
  }
}

export function publicSettings(config) {
  return pickEditable(config);
}
