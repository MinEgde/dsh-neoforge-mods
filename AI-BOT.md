# MinEgdeAI — AI 玩家与模组管家

`G:\MinEgdeAI` 本身是一个可直接安装的 DeepSeek Harness 插件包（根目录有 `package.json` 与 `cordis.patch.yml`）。在 **插件 → 添加新插件** 中输入目录 `G:\MinEgdeAI` 即可安装。
同目录还包含常驻 AI 玩家运行时与所需的服务器模组。

## 目录

| 目录 / 文件 | 说明 |
| --- | --- |
| `package.json`、`cordis.patch.yml`、`index.js`、`client.js`、`lib/`、`locale/`、`scripts/`、`test/`、`icon.svg`、`README.md` | DSH Host 插件「NeoForge 模组管家」本身。 |
| `neoforge-ai-bot/` | Mineflayer AI 玩家运行代码和 `node_modules`。入口 `neoforge-daemon.cjs`；连接逻辑 `neoforge-join.cjs`；LittleSkin 认证 `login-test.cjs`。 |
| `neoforge-mods/` | 插件的 mod 投放目录：`inbox/`、`installed/`、`.backups/` 等（当前投放目录已指向这里）。 |
| `botcompat-1.2.0.jar` | 服务端 BotCompat 1.2.0。已上传到服务器 `mods`；SHA-256：`b85dc715f66e60c9eb19e31592ac5901aada379ceb7c7a6e5b7eb69712167954`。 |
| `neoforge-mods-settings.json` | DSH 插件当前配置快照。 |

## 服务器侧依赖

- Minecraft 1.21.1，NeoForge 21.1.268
- 服务端 `mods/` 必须有 `botcompat-1.2.0.jar`
- 服务器地址 `minegdemcserver.cc.cd`，SRV 指向 `jp-tyo-bgp-1.ofalias.net:43593`
- 服务器有 AuthMe 风格登录插件：角色 `MinEgdAl` 已注册，重连后需要 `/login`
- 服务器还需接受 LittleSkin 第三方账号的 Velocity 登录；BotCompat 不会绕过账号认证

## 机器人已处理的兼容点

`neoforge-join.cjs` 包含这台服务器专用的适配：

- LittleSkin Yggdrasil 登录并选择角色 `MinEgdAl`
- BotCompat 零通道模式
- TACZ `tacz:acknowledge` 配置握手，协商后重置为零通道
- NeoForge 的注册表同步、数据地图、扩展枚举、Feature Flags 等配置回复
- 忽略包含模组方块状态/物品组件而无法解码的包（否则会在 `declare_recipes` 处断开）

## 启动常驻机器人

密码不写进这个文件夹；在 PowerShell 中用环境变量传入：

```powershell
$env:MINE_USER = '你的 LittleSkin 邮箱'
$env:MINE_PASSWORD = '你的 LittleSkin 密码'
$env:MINE_GAME_PASSWORD = '游戏内 /login 密码'
$env:MINE_PROFILE = 'MinEgdAl'
$env:ELECTRON_RUN_AS_NODE = '1'
& 'G:\DeepSeekHarness\DeepSeek Harness.exe' 'G:\MinEgdeAI\neoforge-ai-bot\neoforge-daemon.cjs'
```

常驻脚本会每 5 秒尝试重连、在线时更新 `neoforge-ai-bot/daemon-status.json`，每 60 秒在 `daemon.log` 写心跳。

> 这是本地目录安装：DSH 的插件来源会显示 `link:G:\MinEgdeAI`。原 `C:\Users\MinEgde\Desktop\123` 下的旧副本还在，但新的插件安装应指向这里。
> `neoforge-ai-bot` 里的 `daemon.log`、`daemon-status.json`、`daemon.pid` 是之前测试留下的快照，启动后会重写。
