import { ModManager } from './lib/manager.js';
import { pingServer } from './lib/status.js';
import { searchProjects } from './lib/modrinth.js';
import { loadEffectiveConfig, settingsPathFor, writeSettingsFile } from './lib/settings.js';
import { registerSettingsRoute } from './lib/settings-route.js';

export const name = 'neoforge-mods';
export const inject = ['tools', 'webServer'];

const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
  },
  additionalProperties: true,
};

function renderResult(_args, value) {
  if (value === null || typeof value !== 'object') {
    return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }];
  }
  const summary = typeof value.summary === 'string' ? value.summary : '';
  const details = { ...value };
  delete details.summary;
  let detailText = Object.keys(details).length > 0 ? JSON.stringify(details, null, 2) : '';
  if (detailText.length > 40000) detailText = `${detailText.slice(0, 40000)}\n…（输出过长，已截断）`;
  const text = [summary, detailText].filter(Boolean).join('\n\n');
  return [{ type: 'text', text: text || summary || JSON.stringify(value) }];
}

function registerTool(ctx, definition) {
  const dispose = ctx.tools.register({
    host: 'independent',
    output: {
      schema: OUTPUT_SCHEMA,
      render: renderResult,
    },
    ...definition,
  });
  ctx.effect(() => dispose);
}

function failureMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

export function apply(ctx, rawConfig = {}) {
  const settingsFile = settingsPathFor();
  const loaded = loadEffectiveConfig(rawConfig, settingsFile);
  let settingsLoadError = loaded.error;
  let manager = new ModManager(loaded.config);
  let wakeWatcher = null;
  // A failed workspace setup is reported when a tool runs or in the activity log.
  void manager.ensureWorkspace().catch(error => {
    void manager._appendLog(`workspace setup failed: ${failureMessage(error)}`);
  });

  registerTool(ctx, {
    name: 'neoforge_server_status',
    description: '用 Minecraft 状态协议查询已配置的 1.21.1 NeoForge 服务器（不登录、不发送玩家名）。返回是否在线、MOTD、版本/协议、在线玩家、延迟以及是否像 NeoForge；离线时 ok 为 false。',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    isConcurrencySafe: () => true,
    async execute(_args) {
      return pingServer(manager.config.serverHost, manager.config.serverPort, {
        timeoutMs: 6000,
        gameVersion: manager.config.gameVersion,
        loaderVersion: manager.config.loaderVersion,
      });
    },
  });

  registerTool(ctx, {
    name: 'neoforge_search_mods',
    description: '在 Modrinth 搜索适用于 Minecraft 1.21.1 + NeoForge 的服务端模组，返回 slug、标题、简介、下载量和是否支持服务端。把选中的 slug 或链接交给 neoforge_install_mod 安装。',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '搜索词，例如模组名称或用途，例如 "jei" 或 "性能优化"。',
        },
        limit: {
          type: 'integer',
          description: '返回多少条候选，1 到 20，默认 5。',
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const query = String(args?.query ?? '').trim();
      if (!query) throw new Error('query 不能为空。');
      const data = await searchProjects(query, {
        limit: args?.limit ?? 5,
        signal: exec.signal,
        gameVersion: manager.config.gameVersion,
      });
      const names = data.results.slice(0, 5).map(result => `${result.title} (${result.slug})`).join('、');
      return {
        ok: true,
        query,
        totalHits: data.totalHits,
        results: data.results,
        summary: data.results.length > 0
          ? `在 Modrinth 找到 ${data.results.length} 个候选（共 ${data.totalHits} 个）：${names}。`
          : `没有找到匹配「${query}」的 NeoForge 1.21.1 服务端模组。`,
      };
    },
  });

  registerTool(ctx, {
    name: 'neoforge_install_mod',
    description: '把模组安装到已配置服务端的 mods 目录。source 可为 Modrinth 项目 slug、Modrinth 页面/版本链接、.jar 直链、本地 .jar 路径或足够精确的名称。默认选择最新的 NeoForge 1.21.1 release（不会自动选 beta/alpha，除非显式传 version）并安装必需的 Modrinth 依赖；下载后校验哈希、JAR 元数据和模组兼容性，同 modId 的旧 jar 会备份到投放目录的 .backups。建议先停服再改动，安装后必须重启服务器才会加载新模组；如果缺少必需依赖，结果会是 complete:false 并在 summary/warnings 中说明。',
    parameters: {
      type: 'object',
      properties: {
        source: {
          type: 'string',
          description: 'Modrinth slug 或链接、.jar 直链、本地 .jar 路径，或模组名称（名称不够精确时会返回候选）。',
        },
        version: {
          type: 'string',
          description: '可选，仅用于指定 Modrinth 项目的版本号或版本 id；不填则选择最新 release。',
        },
      },
      required: ['source'],
      additionalProperties: false,
    },
    async execute(args, exec) {
      return manager.installFromSource(String(args?.source ?? ''), {
        version: args?.version ? String(args.version) : undefined,
        signal: exec.signal,
      });
    },
  });

  registerTool(ctx, {
    name: 'neoforge_mods_list',
    description: '列出服务端 mods 目录中已安装的模组、投放目录 inbox 里待处理的 JAR、最近失败项和活动日志摘要，并报告已安装模组声明的缺失必需依赖。只读。',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    isConcurrencySafe: () => true,
    async execute() {
      const result = await manager.listMods();
      const missingDependencies = await manager.dependencyWarnings();
      result.missingDependencies = missingDependencies;
      if (missingDependencies.length > 0) {
        result.summary += ` 发现 ${missingDependencies.length} 项缺失的必需依赖。`;
      }
      return result;
    },
  });

  registerTool(ctx, {
    name: 'neoforge_scan_inbox',
    description: '立即处理投放目录 inbox 中已写入完成的 .jar：校验 NeoForge 1.21.1 兼容性，尝试从 Modrinth 解析并安装必需依赖，再复制到服务端 mods 目录。成功文件移到 installed，失败文件移到 failed 并附 .error.txt。后台监视器通常会自动完成；此工具用于立即触发或重试。',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    async execute() {
      return manager.scanInboxNow({ settleMs: 800 });
    },
  });

  registerTool(ctx, {
    name: 'neoforge_remove_mod',
    description: '按 modId、显示名称或 .jar 文件名移除服务端 mods 目录中的模组。文件会被移动到投放目录的 .backups 备份而不是删除；重启服务器后生效。如果其他已安装模组依赖它，会拒绝移除并列出受影响的模组；只有明确确认风险时才用 force:true 重试。',
    parameters: {
      type: 'object',
      properties: {
        mod: {
          type: 'string',
          description: '要移除的模组的 modId、显示名称或完整 .jar 文件名。',
        },
        force: {
          type: 'boolean',
          description: '仅在确认要承担其他模组缺少必需依赖的风险时设为 true。默认 false。',
        },
      },
      required: ['mod'],
      additionalProperties: false,
    },
    async execute(args) {
      return manager.removeMod(args?.mod, { force: args?.force === true });
    },
  });

  const applyConfig = async candidate => {
    const next = new ModManager(candidate);
    await next.ensureWorkspace();
    await writeSettingsFile(settingsFile, next.config);
    manager = next;
    settingsLoadError = null;
    wakeWatcher?.();
    return next.config;
  };

  ctx.effect(() => registerSettingsRoute(ctx.webServer, {
    getManager: () => manager,
    applyConfig,
    settingsFile,
    getLoadError: () => settingsLoadError,
    wakeWatcher: () => wakeWatcher?.(),
  }));

  // The watcher is a single self-rescheduling loop. It reads the live manager
  // each tick, so saving settings takes effect without reloading the plugin.
  ctx.effect(() => {
    let disposed = false;
    let busy = false;
    let timer = null;
    const pending = new Map();

    const schedule = delay => {
      if (disposed) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void tick();
      }, Math.max(0, delay));
      timer.unref?.();
    };

    const tick = async () => {
      if (disposed || busy) return;
      busy = true;
      try {
        const current = manager;
        if (!current.config.autoWatchInbox) return;
        await current.ensureWorkspace();
        if (disposed) return;
        const files = await current.listInbox();
        const present = new Set(files.map(item => item.file));
        for (const name of pending.keys()) {
          if (!present.has(name)) pending.delete(name);
        }
        for (const item of files) {
          if (disposed) return;
          if (current._processing.has(item.file)) continue;
          const previous = pending.get(item.file);
          if (previous && previous.size === item.size && Math.trunc(previous.mtimeMs) === Math.trunc(item.mtimeMs)) {
            pending.delete(item.file);
            await current.tryProcessInboxFile(item.file);
          } else {
            pending.set(item.file, { size: item.size, mtimeMs: item.mtimeMs });
          }
        }
      } catch (error) {
        await manager._appendLog(`watcher error: ${failureMessage(error)}`);
      } finally {
        busy = false;
        if (!disposed) schedule(manager.config.pollIntervalMs);
      }
    };

    const wake = () => {
      if (disposed) return;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (!busy) schedule(0);
    };
    wakeWatcher = wake;
    schedule(0);

    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      if (wakeWatcher === wake) wakeWatcher = null;
    };
  });
}
