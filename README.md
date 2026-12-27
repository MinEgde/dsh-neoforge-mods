# NeoForge 模组管家

这个文件夹本身就是一个可以安装的 DeepSeek Harness 插件包：
在 DeepSeek Harness 的 **插件 → 添加新插件** 中，直接输入目录 **`G:\MinEgdeAI`** 即可安装。
同目录还包含 AI 玩家运行文件，说明见 [AI-BOT.md](./AI-BOT.md)。

为 Minecraft **1.21.1 + NeoForge 21.1.268** 服务端准备。它会通过状态协议查询服务器，并把经过校验的模组安装到服务端 `mods` 目录。

## 设置页面

在 DeepSeek Harness 打开 **设置 → 模组管家**（插件详情页也会出现配置入口），即可用表单修改：

- 服务器地址和查询端口（「测试服务器连接」可直接验证）；
- 投放目录 `inboxDir` 和服务端 `modsDir`；
- 是否自动处理投放目录、是否自动解析 Modrinth 必需依赖；
- 扫描间隔、单个下载上限、目标 Minecraft / NeoForge 版本。

点 **保存并应用** 后立即生效，不需要重启 DSH，也不需要手动编辑配置文件。设置页会显示已安装、待处理和失败 JAR 的数量，保存后的偏好写入当前 DSH profile 的 `neoforge-mods/settings.json`（设置页底部显示完整路径）。它覆盖 bundle 里提供默认值；`cordis.patch.yml` 的 `config` 只在还没有保存过设置时使用。

## 现在的配置

| 项目 | 当前值 |
| --- | --- |
| 服务器地址 | `minegdemcserver.cc.cd:25565`（只读状态查询） |
| 投放目录 | `G:\MinEgdeAI\neoforge-mods\inbox` |
| 服务端模组目录 | `G:\MinEgdeMCServer\mods` |
| 目标版本 | Minecraft `1.21.1`，NeoForge `21.1.268` |

投放目录在资源管理器中打开后，把 NeoForge 1.21.1 的 `.jar` 直接拖进去即可。后台每 2.5 秒检查一次，文件大小稳定后：

1. 检查 `META-INF/neoforge.mods.toml` 以及 Minecraft / NeoForge 版本依赖；
2. 用文件 SHA-1 查询 Modrinth；找得到时尝试自动解析并安装必需的依赖；
3. 复制到服务端 `mods` 目录。同 `modId` 的旧版本会移入 `.backups` 备份，不直接删除；
4. 原文件移到 `installed/`；未通过校验的文件移到 `failed/`，旁边的 `.error.txt` 写明原因。

**新模组只有在服务端重启后才会加载。本插件不会自动重启服务端。**

建议先停止服务端再投放、替换或移除模组；至少不要在服务端运行时替换 `mods` 中的 JAR。处理失败时可以问 AI“看看投放目录最近的失败记录”，`neoforge_mods_list` 会返回最近失败的时间、文件和原因；`neoforge_scan_inbox` 也会直接说明失败原因。

## 对话中直接使用

安装好后，在 DeepSeek Harness 里直接说，例如：

> 搜索并安装 FerriteCore 服务端模组。

> 看一下服务器在线状态和已经装了哪些模组。

> 把刚刚放进投放目录的模组处理一下。

AI 可以调用以下工具：

| 工具 | 用途 |
| --- | --- |
| `neoforge_server_status` | 用 Minecraft 状态协议查询在线状态、MOTD、版本/协议、玩家数和延迟 |
| `neoforge_search_mods` | 搜索 Modrinth 上适用于 NeoForge 1.21.1 服务端的模组 |
| `neoforge_install_mod` | 通过 Modrinth slug/链接、`.jar` 直链或本地 JAR 安装，解析必需依赖并校验兼容性 |
| `neoforge_mods_list` | 列出已安装模组、待投放文件、失败项、日志摘要和缺失依赖提示 |
| `neoforge_scan_inbox` | 立即处理投放目录里的 JAR，或重试 |
| `neoforge_remove_mod` | 安全移除模组并备份到 `.backups` |

## 配置

插件的 Host 配置项。推荐在设置页修改；下面是同一份配置的含义：

- `inboxDir`：投放目录的 `inbox` 路径；它的父目录用于 `installed/`、`failed/`、`.backups/` 和 `.state/`。
- `modsDir`：真正的服务端 `mods` 目录，必须是本机路径或已经挂载的目录。
- `serverHost` / `serverPort`：只读状态查询使用的地址和端口。
- `gameVersion` / `loaderVersion`：模组兼容性和 Modrinth 版本筛选的目标；默认 `1.21.1` / `21.1.268`。
- `pollIntervalMs`：投放目录扫描间隔，默认 `2500` 毫秒。
- `autoWatchInbox`：是否启用后台自动处理，默认 `true`。
- `resolveDependencies`：是否通过 Modrinth 自动解析必需依赖，默认 `true`。
- `maxDownloadMB`：单个下载文件上限，默认 `256`。

要换到另一台服务器时，在设置页把 `modsDir` 改成那台服务器在本机可见（或已挂载）的 `mods` 目录，并把 `serverHost` / `serverPort` 改成对应的游戏地址，保存即可。

## 边界与验证

- 只做服务端模组管理；不登录游戏、不发送玩家名、不保存账号或服务器密码。
- 只安装带 `META-INF/neoforge.mods.toml` 的 NeoForge JAR。Fabric、旧版 Forge JAR 会被拒绝。
- 自动依赖解析依赖 Modrinth 的版本和文件哈希信息。离线或 Modrinth 没有收录的手动投放 JAR 仍会做本地元数据检查，但缺失的必需依赖只能给出警告，需要手动补投放。
- Modrinth 标记为 `server_side: unsupported` 的项目会被拒绝；标记为 `unknown` 的只给警告，需要腐竹自行确认。
- 状态查询只能证明服务器可达和报告的信息；当前服务器不在线时工具会返回 `ok: false` 和原因，不会误报在线。
- 安装后重启服务器才会生效；如果服务端运行中，请用你自己的启动方式重启（例如 `G:\MinEgdeMCServer\run.bat`）。
- 如果服务器在远程面板/主机上，而本机看不到它的 `mods` 目录，需要先把该目录映射为本地/网络共享目录，或改 `modsDir` 指向这样的目录。插件不会通过面板 API 或 SSH 上传。

## 结果、备份与恢复

- **缺少必需依赖**：`neoforge_install_mod` / `neoforge_scan_inbox` 的结果会带 `complete: false`，`summary` 和 `warnings` 会点名缺少哪个依赖。文件仍会写入服务端，所以服务端可能无法启动或该模组无法加载；补上依赖后再重启。手动投放且 Modrinth 无法按哈希查到依赖时，只会给出这个警告。
- **版本选择**：默认只选择 Modrinth 的 `release`。如果项目只有 beta/alpha，会报错并提示最新测试版的版本号；确认可用时用 `version` 参数显式指定。必需依赖没有 release 时会选用最新测试版，并在 `warnings` 里标明。
- **替换和备份**：同 `modId` 的旧 JAR 会移到投放目录的 `.backups/<时间戳>/`，不会删除。要恢复时，先停服，再把对应备份文件复制回 `modsDir` 并移除同名的新版 JAR。插件不会自动清理旧备份，需要时请自行整理。
- **移除保护**：如果其他已安装模组声明依赖要移除的模组，`neoforge_remove_mod` 会拒绝并列出受影响的模组；确认要承担风险时才带 `force: true` 重试。
- **部分失败**：如果安装依赖后主模组才失败，错误信息会列出失败前已写入或替换的文件，以及备份所在目录，不会假装什么都没发生。

除了 **设置 → 模组管家** 页面，所有入口仍是上述对话工具和你可以直接打开的投放目录。
