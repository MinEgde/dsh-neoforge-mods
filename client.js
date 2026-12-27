window.__ModuleLoader__.load({
  id: '@local/dsh-neoforge-mods',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useEffect, useState } = React;

    const NS = 'neoforge.settings';
    const API_BASE = '/dsh-neoforge-mods';

    const zh = {
      nav: '模组管家',
      title: 'NeoForge 模组管家',
      intro: '在这里修改服务器地址和服务端模组目录，不需要编辑配置文件。保存后，本插件的工具和投放目录监视会立即使用新设置。',
      serverTitle: '服务器连接',
      serverDesc: '用于「查询服务器状态」的只读连接，不登录游戏、不保存账号或密码。',
      host: '服务器地址',
      hostHint: '域名或 IP，不要在这里填写端口。端口填 25565 时会像 Minecraft 客户端一样自动跟随域名的 _minecraft._tcp SRV 记录。',
      port: '查询端口',
      portHint: 'Minecraft 默认是 25565。域名使用 SRV 记录时保持 25565 即可，插件会自动使用 SRV 指向的实际端口。',
      dirsTitle: '模组目录',
      dirsDesc: '把 .jar 放进投放目录后，后台会自动校验并复制到服务端的 mods 目录。修改目录不会自动搬迁旧文件。',
      inbox: '投放目录（inbox）',
      inboxHint: '必须是绝对路径。把 NeoForge 1.21.1 模组 JAR 放进这里；它的父目录还存放 installed、failed 和 .backups。新目录里已有的 JAR 会在保存后被自动处理。',
      mods: '服务端 mods 目录',
      modsHint: '必须是已经存在的绝对路径（本机或已挂载目录）。这是真实的服务端 mods 目录。',
      automationTitle: '自动处理',
      automationDesc: '这些选项保存后立即生效。',
      autoWatch: '监视投放目录并自动安装',
      autoWatchHint: '关闭后，只有手动使用 neoforge_scan_inbox 或 AI 工具才会处理投放文件。',
      resolve: '自动从 Modrinth 解析必需依赖',
      resolveHint: '按 JAR 的 SHA-1 查询；查不到时仍会安装，但会警告缺少的必需依赖。',
      poll: '扫描间隔（毫秒）',
      pollHint: '500–60000，默认 2500。',
      maxDownload: '单个下载上限（MB）',
      maxDownloadHint: '1–4096，默认 256。',
      versionsTitle: '目标版本',
      versionsDesc: '本插件面向 Minecraft 1.21.1 + NeoForge 21.1.268；搜索、兼容性检查和状态查询都按这组版本工作，因此这里只读显示。',
      gameVersion: 'Minecraft 版本',
      loaderVersion: 'NeoForge 加载器版本',
      enabled: '已开启',
      disabled: '已关闭',
      save: '保存并应用',
      saving: '保存中…',
      test: '测试服务器连接',
      testing: '正在连接…',
      loading: '正在读取设置…',
      overview: '概况（加载或保存时刷新）：{installed} 个已安装 JAR · {inbox} 个待处理 · {failed} 个失败',
      saved: '已保存并立即生效。',
      saveFailed: '保存失败：',
      readFailed: '读取设置失败：',
      loadWarn: '设置文件有警告：',
      settingsFile: '设置文件',
      notSaved: '还有未保存的更改。',
    };

    const en = {
      nav: 'Mod manager',
      title: 'NeoForge mod manager',
      intro: 'Change the server address and mod folders here without editing configuration files. Saving applies the new settings to the plugin tools and drop-folder watcher immediately.',
      serverTitle: 'Server connection',
      serverDesc: 'A read-only connection used by the server status check. It never logs in or stores accounts or passwords.',
      host: 'Server address',
      hostHint: 'Hostname or IP address. Do not include a port here. With port 25565 the plugin follows a domain’s _minecraft._tcp SRV record like the Minecraft client does.',
      port: 'Query port',
      portHint: 'Minecraft uses 25565 by default. Keep 25565 when the domain uses an SRV record; the plugin will use the actual SRV port automatically.',
      dirsTitle: 'Mod folders',
      dirsDesc: 'JAR files placed in the drop folder are checked and copied to the server mods folder automatically. Changing a folder does not move existing files.',
      inbox: 'Drop folder (inbox)',
      inboxHint: 'Must be an absolute path. Place NeoForge 1.21.1 mod JARs here. Its parent also stores installed, failed, and .backups. Existing JARs in a newly chosen folder are processed automatically after saving.',
      mods: 'Server mods folder',
      modsHint: 'Must be an existing absolute path on this computer or a mounted folder. This is the real server mods folder.',
      automationTitle: 'Automation',
      automationDesc: 'These options take effect immediately after saving.',
      autoWatch: 'Watch the drop folder and install automatically',
      autoWatchHint: 'When off, dropped JARs are only processed by neoforge_scan_inbox or an AI tool.',
      resolve: 'Resolve required dependencies from Modrinth',
      resolveHint: 'Looks up the JAR SHA-1. If it is not listed, the mod is still installed but missing required dependencies are reported as warnings.',
      poll: 'Scan interval (ms)',
      pollHint: '500–60000; default 2500.',
      maxDownload: 'Download limit per file (MB)',
      maxDownloadHint: '1–4096; default 256.',
      versionsTitle: 'Target versions',
      versionsDesc: 'This plugin targets Minecraft 1.21.1 + NeoForge 21.1.268. Search, compatibility checks, and the status check all follow those versions, so they are shown read-only here.',
      gameVersion: 'Minecraft version',
      loaderVersion: 'NeoForge loader version',
      enabled: 'On',
      disabled: 'Off',
      save: 'Save and apply',
      saving: 'Saving…',
      test: 'Test server connection',
      testing: 'Connecting…',
      loading: 'Loading settings…',
      overview: 'Snapshot (refreshed on load or save): {installed} installed JARs · {inbox} waiting in inbox · {failed} failed',
      saved: 'Saved and applied immediately.',
      saveFailed: 'Could not save: ',
      readFailed: 'Could not read settings: ',
      loadWarn: 'Settings file warning: ',
      settingsFile: 'Settings file',
      notSaved: 'There are unsaved changes.',
    };

    const CSS = `
      .nfm-page{box-sizing:border-box;width:100%;max-width:860px;margin:0 auto;padding:28px 24px 64px;color:var(--dsw-alias-label-primary);font:inherit}
      .nfm-title{margin:0 0 8px;font-size:24px;line-height:1.3;font-weight:650;letter-spacing:-.01em}
      .nfm-intro{margin:0;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1.65;max-width:68ch}
      .nfm-overview{margin:12px 0 0;padding:8px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.5}
      .nfm-card{margin-top:16px;padding:18px 20px 4px;border:1px solid var(--dsw-alias-border-l1);border-radius:14px;background:var(--dsw-alias-bg-layer-1)}
      .nfm-cardHead{margin-bottom:4px}
      .nfm-cardTitle{margin:0 0 4px;font-size:15px;line-height:1.4;font-weight:650}
      .nfm-cardDesc{margin:0 0 8px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.6}
      .nfm-row{display:grid;grid-template-columns:minmax(160px,220px) minmax(0,1fr);gap:18px;align-items:start;padding:13px 0;border-top:1px solid var(--dsw-alias-border-l1)}
      .nfm-label{min-width:0}
      .nfm-labelText{display:block;font-size:13px;line-height:1.5;font-weight:600;color:var(--dsw-alias-label-primary)}
      .nfm-hint{margin:4px 0 0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.55}
      .nfm-control{min-width:0}
      .nfm-input{box-sizing:border-box;display:block;width:100%;min-height:34px;padding:6px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:1.5;outline:none}
      .nfm-input:hover{border-color:var(--dsw-alias-label-secondary)}
      .nfm-input:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px;border-color:var(--dsw-alias-brand-primary)}
      .nfm-input[type=number]{font-variant-numeric:tabular-nums}
      .nfm-input[readonly]{opacity:.72;cursor:default;background:var(--dsw-alias-bg-layer-2)}
      .nfm-check{display:inline-flex;align-items:center;gap:8px;min-height:26px;font-size:13px;color:var(--dsw-alias-label-primary);cursor:pointer}
      .nfm-check input{width:16px;height:16px;margin:0;accent-color:var(--dsw-alias-brand-primary);cursor:pointer}
      .nfm-check:has(input:focus-visible){outline:2px solid var(--dsw-alias-brand-primary);outline-offset:3px;border-radius:4px}
      .nfm-checkNote{color:var(--dsw-alias-label-secondary);font-size:12px}
      .nfm-notice{margin-top:16px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;font-size:13px;line-height:1.6;overflow-wrap:anywhere}
      .nfm-notice--success{border-color:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary)}
      .nfm-notice--error{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
      .nfm-notice--warn{border-color:var(--dsw-alias-state-warn-primary);color:var(--dsw-alias-state-warn-primary)}
      .nfm-actions{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-top:20px}
      .nfm-btn{box-sizing:border-box;min-height:34px;padding:6px 14px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;cursor:pointer}
      .nfm-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2))}
      .nfm-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
      .nfm-btn:disabled{opacity:.55;cursor:default}
      .nfm-btn--primary{border-color:var(--dsw-alias-button-info-fill,var(--dsw-alias-brand-primary));background:var(--dsw-alias-button-info-fill,var(--dsw-alias-brand-primary));color:#fff}
      .nfm-btn--primary:hover:not(:disabled){background:var(--dsw-alias-button-info-hover,var(--dsw-alias-brand-primary))}
      .nfm-test{font-size:12px;line-height:1.55;overflow-wrap:anywhere}
      .nfm-test--success{color:var(--dsw-alias-state-success-primary)}
      .nfm-test--error{color:var(--dsw-alias-state-error-primary)}
      .nfm-dirty{color:var(--dsw-alias-state-warn-primary);font-size:12px;line-height:1.5}
      .nfm-meta{margin:18px 0 0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.55;overflow-wrap:anywhere}
      .nfm-loading{padding:28px 24px;color:var(--dsw-alias-label-secondary);font-size:13px}
      @media (max-width:680px){
        .nfm-page{padding:20px 16px 48px}
        .nfm-card{padding:16px 16px 4px}
        .nfm-row{grid-template-columns:1fr;gap:6px;padding:12px 0}
      }
    `;

    function errorMessage(error) {
      return error && typeof error.message === 'string' ? error.message : String(error);
    }

    async function requestJson(url, options) {
      let response;
      try {
        response = await fetch(url, options);
      } catch (error) {
        throw new Error(errorMessage(error));
      }
      let data = null;
      try {
        data = await response.json();
      } catch {
        // The status below is still useful when a proxy returns non-JSON.
      }
      if (!response.ok || !data || data.ok === false) {
        throw new Error((data && (data.summary || data.error)) || `HTTP ${response.status}`);
      }
      return data;
    }

    function toForm(config) {
      return {
        ...config,
        serverPort: String(config.serverPort),
        pollIntervalMs: String(config.pollIntervalMs),
        maxDownloadMB: String(config.maxDownloadMB),
      };
    }

    function Field(props) {
      return h('div', { className: 'nfm-row' },
        h('div', { className: 'nfm-label' },
          h('label', { className: 'nfm-labelText', htmlFor: props.id }, props.label),
          props.hint ? h('p', { className: 'nfm-hint' }, props.hint) : null),
        h('div', { className: 'nfm-control' }, props.children));
    }

    function Section(props) {
      return h('section', { className: 'nfm-card', 'aria-labelledby': props.titleId },
        h('div', { className: 'nfm-cardHead' },
          h('h2', { className: 'nfm-cardTitle', id: props.titleId }, props.title),
          h('p', { className: 'nfm-cardDesc' }, props.description)),
        props.children);
    }

    function NeoForgeSettingsSection(props) {
      const t = typeof props.t === 'function'
        ? props.t
        : key => (zh[key] !== undefined ? zh[key] : en[key] !== undefined ? en[key] : key);
      const [form, setForm] = useState(null);
      const [overview, setOverview] = useState(null);
      const [settingsFile, setSettingsFile] = useState('');
      const [loadError, setLoadError] = useState(null);
      const [notice, setNotice] = useState(null);
      const [testResult, setTestResult] = useState(null);
      const [loading, setLoading] = useState(true);
      const [saving, setSaving] = useState(false);
      const [testing, setTesting] = useState(false);
      const [dirty, setDirty] = useState(false);
      const busy = saving || testing;

      useEffect(() => {
        let cancelled = false;
        requestJson(API_BASE + '/settings')
          .then(data => {
            if (cancelled) return;
            setForm(toForm(data.config));
            setOverview(data.overview || null);
            setSettingsFile(String(data.settingsFile || ''));
            setLoadError(data.loadError || null);
            setDirty(false);
            setLoading(false);
          })
          .catch(error => {
            if (cancelled) return;
            setLoadError(errorMessage(error));
            setLoading(false);
          });
        return () => { cancelled = true; };
      }, []);

      useEffect(() => {
        if (!dirty) return undefined;
        const onBeforeUnload = event => {
          event.preventDefault();
          event.returnValue = '';
        };
        window.addEventListener('beforeunload', onBeforeUnload);
        return () => window.removeEventListener('beforeunload', onBeforeUnload);
      }, [dirty]);

      const setField = (key, value) => {
        setForm(current => (current ? { ...current, [key]: value } : current));
        setDirty(true);
        setTestResult(null);
        setNotice(null);
      };

      const handleSave = async event => {
        event.preventDefault();
        if (!form || saving) return;
        setSaving(true);
        setNotice(null);
        const payload = {
          ...form,
          serverPort: Number(form.serverPort),
          pollIntervalMs: Number(form.pollIntervalMs),
          maxDownloadMB: Number(form.maxDownloadMB),
        };
        try {
          const data = await requestJson(API_BASE + '/settings', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          setForm(toForm(data.config));
          setOverview(data.overview || null);
          setSettingsFile(String(data.settingsFile || settingsFile));
          setLoadError(null);
          setTestResult(null);
          setDirty(false);
          setNotice({ kind: 'success', text: t('saved') });
        } catch (error) {
          setNotice({ kind: 'error', text: t('saveFailed') + errorMessage(error) });
        } finally {
          setSaving(false);
        }
      };

      const handleTest = async () => {
        if (!form || testing || saving) return;
        setTesting(true);
        setTestResult(null);
        try {
          const data = await requestJson(API_BASE + '/test', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              serverHost: form.serverHost,
              serverPort: Number(form.serverPort),
              gameVersion: form.gameVersion,
              loaderVersion: form.loaderVersion,
            }),
          });
          setTestResult({ kind: 'success', text: String(data.summary || data.versionName || 'OK') });
        } catch (error) {
          setTestResult({ kind: 'error', text: errorMessage(error) });
        } finally {
          setTesting(false);
        }
      };

      if (loading) {
        return h('div', { className: 'nfm-page' }, h('style', null, CSS),
          h('p', { className: 'nfm-loading' }, t('loading')));
      }
      if (!form) {
        return h('div', { className: 'nfm-page' }, h('style', null, CSS),
          h('h1', { className: 'nfm-title' }, t('title')),
          h('div', { className: 'nfm-notice nfm-notice--error', role: 'alert' },
            t('readFailed') + (loadError || '')));
      }

      return h('form', { className: 'nfm-page', onSubmit: handleSave, noValidate: true },
        h('style', null, CSS),
        h('header', null,
          h('h1', { className: 'nfm-title' }, t('title')),
          h('p', { className: 'nfm-intro' }, t('intro'))),
        overview ? h('p', { className: 'nfm-overview' }, t('overview', {
          installed: overview.installedJars,
          inbox: overview.inboxJars,
          failed: overview.failedJars,
        })) : null,
        loadError ? h('div', { className: 'nfm-notice nfm-notice--warn', role: 'status' },
          t('loadWarn') + loadError) : null,

        h(Section, { titleId: 'nfm-server-title', title: t('serverTitle'), description: t('serverDesc') },
          h(Field, { id: 'nfm-server-host', label: t('host'), hint: t('hostHint') },
            h('input', {
              id: 'nfm-server-host', className: 'nfm-input', type: 'text', value: form.serverHost,
              autoComplete: 'off', spellCheck: false, disabled: busy,
              onChange: event => setField('serverHost', event.target.value),
            })),
          h(Field, { id: 'nfm-server-port', label: t('port'), hint: t('portHint') },
            h('input', {
              id: 'nfm-server-port', className: 'nfm-input', type: 'number', min: 1, max: 65535,
              value: form.serverPort, inputMode: 'numeric', disabled: busy,
              onChange: event => setField('serverPort', event.target.value),
            }))),

        h(Section, { titleId: 'nfm-dirs-title', title: t('dirsTitle'), description: t('dirsDesc') },
          h(Field, { id: 'nfm-inbox-dir', label: t('inbox'), hint: t('inboxHint') },
            h('input', {
              id: 'nfm-inbox-dir', className: 'nfm-input', type: 'text', value: form.inboxDir,
              autoComplete: 'off', spellCheck: false, disabled: busy,
              onChange: event => setField('inboxDir', event.target.value),
            })),
          h(Field, { id: 'nfm-mods-dir', label: t('mods'), hint: t('modsHint') },
            h('input', {
              id: 'nfm-mods-dir', className: 'nfm-input', type: 'text', value: form.modsDir,
              autoComplete: 'off', spellCheck: false, disabled: busy,
              onChange: event => setField('modsDir', event.target.value),
            }))),

        h(Section, { titleId: 'nfm-auto-title', title: t('automationTitle'), description: t('automationDesc') },
          h(Field, { id: 'nfm-auto-watch', label: t('autoWatch'), hint: t('autoWatchHint') },
            h('label', { className: 'nfm-check' },
              h('input', {
                id: 'nfm-auto-watch', type: 'checkbox', checked: form.autoWatchInbox,
                disabled: busy,
                onChange: event => setField('autoWatchInbox', event.target.checked),
              }),
              h('span', null, form.autoWatchInbox ? t('enabled') : t('disabled')))),
          h(Field, { id: 'nfm-resolve-deps', label: t('resolve'), hint: t('resolveHint') },
            h('label', { className: 'nfm-check' },
              h('input', {
                id: 'nfm-resolve-deps', type: 'checkbox', checked: form.resolveDependencies,
                disabled: busy,
                onChange: event => setField('resolveDependencies', event.target.checked),
              }),
              h('span', null, form.resolveDependencies ? t('enabled') : t('disabled')))),
          h(Field, { id: 'nfm-poll-ms', label: t('poll'), hint: t('pollHint') },
            h('input', {
              id: 'nfm-poll-ms', className: 'nfm-input', type: 'number', min: 500, max: 60000, step: 100,
              value: form.pollIntervalMs, inputMode: 'numeric', disabled: busy,
              onChange: event => setField('pollIntervalMs', event.target.value),
            })),
          h(Field, { id: 'nfm-max-download', label: t('maxDownload'), hint: t('maxDownloadHint') },
            h('input', {
              id: 'nfm-max-download', className: 'nfm-input', type: 'number', min: 1, max: 4096,
              value: form.maxDownloadMB, inputMode: 'numeric', disabled: busy,
              onChange: event => setField('maxDownloadMB', event.target.value),
            }))),

        h(Section, { titleId: 'nfm-versions-title', title: t('versionsTitle'), description: t('versionsDesc') },
          h(Field, { id: 'nfm-game-version', label: t('gameVersion') },
            h('input', {
              id: 'nfm-game-version', className: 'nfm-input', type: 'text', value: form.gameVersion,
              autoComplete: 'off', spellCheck: false, readOnly: true, 'aria-readonly': true,
            })),
          h(Field, { id: 'nfm-loader-version', label: t('loaderVersion') },
            h('input', {
              id: 'nfm-loader-version', className: 'nfm-input', type: 'text', value: form.loaderVersion,
              autoComplete: 'off', spellCheck: false, readOnly: true, 'aria-readonly': true,
            }))),

        notice ? h('div', {
          className: 'nfm-notice nfm-notice--' + notice.kind,
          role: notice.kind === 'error' ? 'alert' : 'status',
        }, notice.text) : null,
        testResult ? h('div', {
          className: 'nfm-test nfm-test--' + testResult.kind,
          role: testResult.kind === 'error' ? 'alert' : 'status',
          style: { marginTop: '12px' },
        }, testResult.text) : null,

        h('div', { className: 'nfm-actions' },
          h('button', {
            type: 'submit', className: 'nfm-btn nfm-btn--primary', disabled: saving || testing,
          }, saving ? t('saving') : t('save')),
          h('button', {
            type: 'button', className: 'nfm-btn', disabled: saving || testing, onClick: handleTest,
          }, testing ? t('testing') : t('test')),
          dirty && !busy ? h('span', { className: 'nfm-dirty', role: 'status' }, t('notSaved')) : null),

        settingsFile ? h('p', { className: 'nfm-meta' }, t('settingsFile') + ': ' + settingsFile) : null);
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }));
      const t = ctx.locale.bind(NS);
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'neoforge-mods',
        order: 35,
        label: () => t('nav'),
        inject: () => ({ t }),
      }, NeoForgeSettingsSection));
    }

    return { inject: ['slots', 'locale'], apply };
  },
});
