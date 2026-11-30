# 2026-11-29 已发布 0.0.0.1 安装包验收

本轮范围是 GitHub release `v0.0.0.1` 的真实安装包，对应 #84、#85、#88。没有新 tag，没有重构建，没有改安装包字节。验收脚本所在提交是 `b8d76fb36872279a820eca4df212e7d7bafa28b7`。安装包的发布源是 `58f0d7542fb7e7bfcc4ab48fecf82b96727b7ea0`，Git tree `a2af8a70e5d79725a77318b8f6266846498c93e1`。

本轮不处理渲染故障。G0–G9 的渲染完成判定是 `NOT_APPLICABLE`。桌面会话带 `--core-cpu-only`，这台机器没有 `/dev/dri`。硬件 GPU 是 `NOT_RUN`。打开记录里的 `data-renderer` 是 null。这不是 G2/G5 通过。

`releaseAcceptance` 保持 `not_closed`。`confirmedRuntimeFault` 为 false。许可缺口是已发布包里的归属记录，不是这次新观察到的运行故障。

## 主机

| 项 | 值 |
| --- | --- |
| 系统 | Ubuntu 24.04.5 LTS，Linux 6.12.113+，x86_64 |
| 显示 | X11 `:1`。用户命名空间可以建立。没有 `/dev/dri` |
| 运行验收的 Node | v22.23.4 |
| 包内 Electron | 44.7.0，Chromium 152.0.7977.130，包内 Node 24.21.0 |
| 清单用的 Rust | rustc/cargo 1.99.1。`cargo tree` 解析了 `x86_64-unknown-linux-gnu`、`aarch64-apple-darwin`、`x86_64-pc-windows-gnullvm` 和 `wasm32-unknown-unknown` |
| 下载目录 | `/tmp/fx-v0001`。三个安装包都对上附件 `SHA256SUMS.txt`（该文件 SHA-256 `5bed3da215500c4e8c12a5243c28b21f43a075a5b542d6a473a8ddb589c344df`） |
| 发布记录 | `release-verification.json`，SHA-256 `fd7194488d35c53e7cc9911904b3ea2395dedc486e2041ba7bc0c7e572127c3e` |

| 安装包 | 字节 | SHA-256 | 本机执行 |
| --- | --- | --- | --- |
| `futureox-design-0.0.0.1-linux-x64.deb` | 208,568,564 | `092798551707d6c4016127afcded7404a37ada975a06262ae3b93a0877ff300c` | `dpkg --root` 安装并启动 |
| `futureox-design-0.0.0.1-macos-arm64.dmg` | 254,910,636 | `730207741e9edcfa73716d1a04c327423414d37afffeaf06001864fa0ecb5aec` | 安装与启动 `NOT_RUN`。只解出 HFS 载荷做字节清单 |
| `futureox-design-0.0.0.1-windows-x64.zip` | 260,965,346 | `921e1799445c31f9c521a63b825c0d2e69e0741b9e3d4d306fa2e920dcb0eaa1` | 安装与启动 `NOT_RUN`。只解压做字节清单 |

DMG 在 Linux 上用 7-Zip 解出 HFS。7-Zip 拒绝了指向 `/Applications` 的符号链接，解压后再按原目标重建这个链接，并删掉 7-Zip 写出的 `com.apple.provenance` 旁路文件。处理后的目录身份 SHA-256 是 `76227d1ead2b50368f5356bd76371d2c4dd17ab9a101a08583e5c57d711c8b72`，747 个普通文件，与 2026-11-28 在 macOS 上只读挂载得到的身份相同。这不是 `hdiutil` 挂载，也不是 macOS 启动。

## 结论

| Issue | 本机结果 |
| --- | --- |
| #84 | Linux 已安装包的 stdio 适配器完成握手、读取、编辑、截图、撤销和停用后拒绝旧资源。Claude Code、Codex、Kimi Code CLI、Kimi CLI 1.x、DeepSeek Harness 在这台机器上是 `missing_environment`，六步都是 `NOT_RUN`。macOS DMG 与 Windows ZIP 的客户端会话是 `NOT_RUN` |
| #85 | Linux deb 的打开、导航、编辑、撤销、自动保存、关闭重开、原生导出和原件不变通过，`packageFlow` 是 `executed_unsigned_release`。macOS DMG 与 Windows ZIP 的安装启动是 `NOT_RUN`。签名、公证、Authenticode 是 `NOT_RUN` |
| #88 | 三个安装包都按包内字节生成了组件与 notice 清单。Linux 与 macOS 清单和已提交文件一致。Windows x64 清单是这次补上的。三份清单都有阻断性许可缺口，`--require-package` 退出码 1 |

## #85 Linux deb 桌面流程

```bash
node frontend/design-desktop/scripts/release-desktop-session.mjs \
  --package=/tmp/fx-v0001/futureox-design-0.0.0.1-linux-x64.deb \
  --verification=/tmp/fx-v0001/release-verification.json \
  --output=/tmp/fx-v0001/desktop-session
```

退出码 0。会话报告 SHA-256 `406622147e6ff5393ab3e6f1c3d59dbc05c401a61bc33eeb4d3d969469a5f0e7`。`failed` 为 false。

| 步骤 | 状态 |
| --- | --- |
| 冻结安装包、记录哈希和平台、安装 | passed |
| 打开、导航、编辑、撤销、自动保存、关闭重开、原生导出 | passed |
| 原件 SHA 不变、区分开发包与正式包 | passed |

- 安装方式是 `dpkg --root`，安装器记录是 `linux_deb_installed`。启动的是安装根里的 `opt/futureox-desgin/futureox-desgin`，可执行文件 SHA-256 `10a14d05c6ff4f94075cfb3eeb6ed6571be33ebcc08cbd675b5ce9ff84706564`。
- 安装后目录身份 SHA-256 `7482de5c607a93ee6d92953b15421ae71ae608035615a309ee86444f4c1867d5`，568 个普通文件。会话前后相同，并且和 deb 哈希不同。
- `app.asar` SHA-256 `0a4f07f291ebe64c61ab3d52d65eb62f181c760cd285573683580ce7242f8164`。sidecar SHA-256 `050c3484cb33731bfa92ef14734e5bf3c259c6ffb2125c0a8ea978120defec9b`。发布记录状态是 `matched_release_verification`。
- 运行时：`isPackaged` 真，sandbox、contextIsolation、webSecurity 真，nodeIntegration 假。进程参数没有 `--no-sandbox`。用户数据在验收私有 `HOME`，profile 来源是 `private-home`。
- 打开方式是「打开设计文件」。文档名 `Futureox / original F-D brand icon`，3 个图层。缩放从 1 到 1.25。名称加上 `acceptance` 后撤销回原名。状态是「已自动保存到工作副本」。关闭后用同一个私有家目录重开，名称和图层键相同。
- 原生导出先走 Electron 保存边界，再写出独立 `.fd`。包内 sidecar 打开该文件，魔数 `FXDK`，内容 SHA-256 `19c5306e4eb304e20288eb13d6caba11be4e63dc6e24f0d084da93d82bdbf66d`，与只读原件相同，路径不同。仓库原件 `docs/branding/futureox-desgin.fd` 会话前后都是这个哈希。
- 证据类别是 `unsigned_release_profile_bundle`，`formalRelease` 是 false，`signature.status` 是 `not_run`。报告说明这是没有签名检查的 release profile 包。
- 同一份报告把 macOS 签名公证和 Windows Authenticode 标成 blocked，因为这台 Linux 机器没有执行这两项。`.dmg`、`.pkg`、`.msi`、`.exe`、`.rpm` 的安装启动是 `NOT_RUN`。

## #84 已安装 Linux 包上的 MCP

先用只探测的清单脚本。它不启动安装包，也不启动客户端：

```bash
FUTUREOX_RELEASE_EXECUTABLE=/tmp/fx-v0001/desktop-session/dpkg-root-RXy7Wv/opt/futureox-desgin/futureox-desgin \
  node frontend/design-desktop/scripts/mcp-client-acceptance.mjs
```

退出码 0。五个客户端都是 `missing_environment`。脚本把安装包记成 `path_supplied_not_launched`。这一步本身不是安装包验收。

接着用当前提交的 GUI 夹具启动上面同一个已安装可执行文件：

```bash
node frontend/design-desktop/test/packaged-local-mcp.mjs \
  /tmp/fx-v0001/desktop-session/dpkg-root-RXy7Wv/opt/futureox-desgin/futureox-desgin \
  --live-clients --clients
```

退出码 0。夹具从已安装应用的原生菜单复制 stdio 配置，并断言配置里的 `command` 解析后就是这个已安装可执行文件。包内适配器字节是这次安装树里的文件：`resources/design-mcp/src/cli.mjs` SHA-256 `d5fe76c5d5fe4105eee04f316b09e06a0a9522ce9bbcb7a4afcc17f1b6c7a75e`，`figma-cli.mjs` SHA-256 `0c628d3d553dd740604b5f878162bc9c82b3f695cbf3379a7b01cd6424a3aa77`。启动参数含 `--desktop-gui-test` 和 `--core-cpu-only`。报告没有写入 token。

| 已安装包上的适配器步骤 | 状态 | 观测 |
| --- | --- | --- |
| 握手并列出工具 | passed | 只读授权 39 个工具，含 `design_document_get`；读写授权 147 个工具，含创建、截图、保存和设置 |
| 读取 | passed | `design_node_get` 读到新建矩形的名称；HTTP 门面读到 HTML 和 CSS 资源 |
| 编辑 | passed | 批量创建矩形，再经 `use_figma` 把 x/y 写成 100/200 |
| 截图 | passed | `design_preview_capture` 返回 PNG |
| 撤销 | passed | `design_history_undo` 后平移回到 0,0 |
| 停用后拒绝旧资源 | passed | 停用后 `resources/read` 的错误码是 `-32000` |

这是已安装 Electron 和它导出的 stdio/HTTP 配置。`externalClientAcceptance` 仍是 false，因为下面的外部客户端没有会话。

| 客户端 | 本机状态 | 六步 |
| --- | --- | --- |
| Claude Code | `missing_environment` | `NOT_RUN` |
| Codex | `missing_environment` | `NOT_RUN` |
| Kimi Code CLI | `missing_environment` | `NOT_RUN` |
| Kimi CLI 1.x | `missing_environment` | `NOT_RUN` |
| DeepSeek Harness | `missing_environment` | `NOT_RUN` |

`--live-clients` 对 Claude Code 和 Kimi CLI 1.x 的结论同样是 `missing_environment`。停用后的 Kimi 复查也是 `missing_environment`。2026-11-18 文档里的 macOS 客户端记录仍只属于那一次；这台 Linux 机器没有重跑 DMG，也没有这些客户端，所以那次记录不计入本次。

macOS DMG 和 Windows ZIP 的 MCP 会话是 `NOT_RUN`。没有在这两份安装包上启动 Electron。

## #88 三个安装包的组件与 notice 清单

清单生成器用发布源的干净检出做 `--source-root`，并用下载的 `release-verification.json` 核对 ASAR、内核 WASM、原生文件和安装包 SHA-256。

```bash
node frontend/design-desktop/scripts/release-component-inventory.mjs \
  --source-root=/tmp/fx-release-src \
  --release-dir=/tmp/fx-v0001/unpack/futureox-desgin-linux-x64 \
  --release-verification=/tmp/fx-v0001/release-verification.json \
  --installer=/tmp/fx-v0001/futureox-design-0.0.0.1-linux-x64.deb \
  --require-package \
  --write-report=/tmp/fx-v0001/inventory-linux-x64-full.json
```

macOS 目录是 `futureox-desgin-darwin-arm64`，安装包参数是 DMG。Windows 目录是 `futureox-desgin-win32-x64`，安装包参数是 ZIP。三次 `--require-package` 都退出 1。失败原因是许可或分类缺口。安装包哈希、ASAR、内核 WASM 和发布记录里的原生文件都对上了。

| 测量 | Linux deb | macOS DMG 载荷 | Windows ZIP |
| --- | --- | --- | --- |
| 普通文件 / 含 asar 条目 | 568 / 786 | 747 / 965 | 555 / 773 |
| 目录身份 SHA-256 | `7482de5c607a93ee6d92953b15421ae71ae608035615a309ee86444f4c1867d5` | `76227d1ead2b50368f5356bd76371d2c4dd17ab9a101a08583e5c57d711c8b72` | `8033aec7d9be90f41357c53b4c6078bb127f04337a56ebda67414cf3d173e8cf` |
| Rust 目标 | `x86_64-unknown-linux-gnu` | `aarch64-apple-darwin` | `x86_64-pc-windows-gnullvm` |
| 组件行 | 293 | 297 | 304 |
| Electron 运行时文件 / 归属 notice | 71 / 2 | 263 / 0 | 72 / 2 |
| 生产 JS / 有 notice | 16 / 16 | 16 / 16 | 16 / 16 |
| JS 开发依赖 / 泄漏进包 | 204 / 0 | 204 / 0 | 204 / 0 |
| 分发 Rust crate / 有包内 notice | 223 / 221 | 227 / 218 | 235 / 233 |
| 仅编译期 crate | 13 | 13 | 15 |
| lock 名不在本包图里 | 106 | 102 | 92 |
| Cargo.lock `name` 条数 | 346 | 346 | 346 |
| 字体可追溯 | 23 / 23 | 23 / 23 | 23 / 23 |
| 图标可追溯 | 0 / 16 | 0 / 17 | 0 / 16 |
| color fixture 可追溯 | 0 / 3 | 0 / 3 | 0 / 3 |
| native / WASM | 4 / 6 | 4 / 6 | 4 / 6 |
| Linux FFmpeg | 可追溯 | 不在本包 | 不在本包 |
| 阻断性缺口 / 全部缺口 | 29 / 32 | 39 / 42 | 29 / 32 |

Linux 与 macOS 的组件行、Electron 运行时文件、缺口和 `notDistribution` 与已提交清单一致。已提交文件的 SHA-256 仍是 Linux `2349c96a42c0a7d671ae1f42c1edaf1ec93b67fdd38b9b23b8ccec3b86288a90`、macOS `9c7eb1ab39bb0658ed269c18d453479716dc9bed861c2446c13bd70325635644`。这次没有改这两份文件。

Windows 清单是 [release-component-inventory-0.0.0.1-win32-x64.json](../publication/release-component-inventory-0.0.0.1-win32-x64.json)，SHA-256 `fd49b361b2d9513cc7c96e7e90e893e4495fc7937b066dc933e164cdc4a1831a`。每个组件行有版本、来源、许可证、包内路径、SHA-256、分发类别、notice 路径和缺口。开发依赖在 `notDistribution`。清单里另外两个平台的 `not_built` 表示它们不在这一份 ZIP 目录里；那两份安装包另有自己的清单。ZIP 的安装和启动仍是 `NOT_RUN`。发布记录里的 Windows `codeSigning` 是 `unsigned`，这台机器没有做 Authenticode 检查。

三份包共同的阻断项：`profiling@1.0.18` 和 `spirv@0.4.0+sdk-1.4.341.0` 没有包内许可文本；4 个 native 和 2 个内核 WASM 追不到项目 `LICENSE`；图标追不到项目许可；3 张 color fixture 没有来源记录；`canvas-chrome-verify.html` 和 `sdf-shadow-verify.html` 仍在包内。macOS 包另外没有 Electron `LICENSE` 和 `LICENSES.chromium.html`，并缺 9 个 `objc2`/`block2` crate 的许可文本。这些缺口留在 0.0.0.1 的字节里。当前源码后来补过 notice，不能把未重建的安装包说成已经补齐。

## 仍缺的验收

| 项 | 状态 |
| --- | --- |
| Claude Code、Codex、Kimi Code CLI、Kimi CLI 1.x、DeepSeek Harness 在安装包上的六步 | `NOT_RUN`。这台机器没有这些命令 |
| macOS DMG 的安装、打开、编辑、撤销、自动保存、关闭重开、原生导出、MCP | `NOT_RUN` |
| Windows ZIP 的安装、打开、编辑、撤销、自动保存、关闭重开、原生导出、MCP | `NOT_RUN` |
| macOS 签名与公证、Windows Authenticode | `NOT_RUN` |
| 硬件 GPU | `NOT_RUN` |
| 0.0.0.1 包内许可文本补齐 | 清单已标出缺口。没有新包可以复验 |
