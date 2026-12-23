# 2026-12-24 发布组件清单与 Staged 验收检查记录（#88 / #85）

- **基准提交**：`50df0c5858726f0874ee99f36ed41edca607704d`（`main`，干净工作树）
- **验证主机**：macOS arm64（`darwin/arm64`）、Node `v26.8.2`、Bun `1.5.0`、Electron `44.7.0`
- **诚实边界（`AGENTS.md` Rule 6）**：本轮只执行当前提交的打包输入组件清单、本机已有历史 `0.0.0.1` DMG 哈希复核、无包/缺侧车时的 fail-closed 检查与自动化测试。**没有**构建当前提交的正式签名/公证 macOS、Windows、Linux 安装包，**没有**执行任何平台正式安装包的 GUI 桌面验收，**没有**把历史 `0.0.0.1` 记录当作当前提交证据。因此两份票均保持开放，`releaseAcceptance: "not_closed"`，相关代码引用为 `Refs #85` / `Refs #88`。

## 1. 当前 `main` 组件与 Notice 清单（#88）

实跑：

```bash
node scripts/release-component-inventory.mjs \
  --write-report=<absolute/inventory.json>
```

退出码 `0`；输出字段与结果：

- `producedFrom: "packaging_inputs"`、`scope: "packaging_inputs_not_a_signed_release"`；
- `releaseAcceptance: "not_closed"`、`formalSignedPackage: "not_supplied"`、`signature: "not_run"`、`macElectronMetal: "not_run"`；
- `measurement.environment: "darwin/arm64"`、`traceableThirdPartyComponents: 444`；
- 三方 Rust crate **`306 / 306`** 具备随包许可证文本（`rustGaps: []`，含 Linux/macOS/Windows x64+arm64/WASM 目标树）；
- 运行时 JavaScript 包 **`13 / 13`** 具备许可文本；`177` 个开发期依赖被隔离（`javascriptDevelopmentOnly: 177`）；
- 字体 **`124 / 124`**、图标 **`16 / 16`** 具备来源/版本/哈希/许可；参考许可 **`2 / 2`**（`desigma@bb09ba87b1b7e7246b5dfbf916d75e3f12abe870`、`nomi-ai@e615ff5377a996cccd03ea38889fea7beceb6463`）；
- 运行时 npm 许可文本 **`14 / 14`** 与 `frontend/design-client/public/licenses/inventory.json` 一致；
- `THIRD_PARTY_NOTICES.md` 存在，SHA-256 `c69d1987d3dadad89ee14d4bbb06b830680f7ad658a64c4067062a68d4001da9`（`14666` 字节）；
- FFmpeg `7.0.2`，SHA-256 `18b5fd65ba4de2754c548b6b3f38ec92fb8863b36f1b034d9175248aa78c3317`，`traceable: true`；
- `Cargo.lock` `381` 个名称条目仅作为构建输入，`58` 个未随包分发；
- `gaps: 7`：`5` 个未构建原生二进制（`sidecar/futureox-design-desktop-backend`、`bin/design-render`、`bin/design-prepare`、`bin/futureox-design-agent`、`bin/design-display-probe`）、`formal-installer not_supplied`、`electron 44.7.0 chromium_binary_not_in_checkout`；`nativeBinariesHashed: 0`、`electronDistributionFiles: 0`；
- 写入的完整报告 SHA-256：`c2014de6297f2a348b003b9f0f79fb0184d3fb3b0759c2a7d4301053f2003df0`。

对空包 fail-closed 复核：

```bash
node frontend/design-desktop/scripts/release-component-inventory.mjs --require-package
```

退出码 `1`，`producedFrom: "packaging_inputs"`，`packageProblems: ["inventory was not read from release package bytes"]`，没有把锁文件或打包输入冒充签名安装包。

## 2. 本机现有历史发布包（`0.0.0.1`，来源提交 `58f0d754`，非当前提交）

`docs/publication/release-component-inventory-0.0.0.1-*.json` 记录的是历史三平台真实包；本机临时目录中仅有历史 `futureox-design-0.0.0.1-macos-arm64.dmg`，重新计算 SHA-256 与记录一致；`linux-x64` DEB 与 `win32-x64` ZIP 不在本机，因此其哈希只引用已提交历史记录，本轮未重新计算包字节。三份记录引用的 `release-verification.json` SHA-256 为 `fd7194488d35c53e7cc9911904b3ea2395dedc486e2041ba7bc0c7e572127c3e`（本机存在同哈希记录）。

共同来源：`sourceCommit: 58f0d7542fb7e7bfcc4ab48fecf82b96727b7ea0`、`sourceGitTree: a2af8a70e5d79725a77318b8f6266846498c93e1`、profile `release`；以下记录均**不是**当前 `50df0c585` 的证据：

| 平台 | 历史安装包文件名 | 字节数 | 安装包 SHA-256 | 包目录树 SHA-256 | 历史组件数 | 历史 gaps | 签名/验收状态（历史记录） |
| --- | --- | ---: | --- | --- | ---: | ---: | --- |
| `darwin-arm64` | `futureox-design-0.0.0.1-macos-arm64.dmg` | `254910636` | `730207741e9edcfa73716d1a04c327423414d37afffeaf06001864fa0ecb5aec` | `76227d1ead2b50368f5356bd76371d2c4dd17ab9a101a08583e5c57d711c8b72` | `297` | `42` | `ad_hoc_validated`；`notarization: not_run`；`declaredVersusBytes: mismatch` |
| `linux-x64` | `futureox-design-0.0.0.1-linux-x64.deb` | `208568564` | `092798551707d6c4016127afcded7404a37ada975a06262ae3b93a0877ff300c` | `7482de5c607a93ee6d92953b15421ae71ae608035615a309ee86444f4c1867d5` | `293` | `32` | `signature: not_run`；历史记录称在 Ubuntu 24.04 模拟容器安装通过，但 GUI 因容器沙箱命名空间被标记 `blocked` |
| `win32-x64` | `futureox-design-0.0.0.1-windows-x64.zip` | `260965346` | `921e1799445c31f9c521a63b825c0d2e69e0741b9e3d4d306fa2e920dcb0eaa1` | `8033aec7d9be90f41357c53b4c6078bb127f04337a56ebda67414cf3d173e8cf` | `304` | `32` | `unsigned`；`nativeRuntime: not_run`；未安装/未启动；`notarization: not_run` |

历史三份清单合计仍有 `106` 项 package 级 gap（`42 + 32 + 32`），且均绑定在 `58f0d754`，不能用于关闭当前 `main` 的 #85/#88。

## 3. Staged 桌面验收（#85）与 CLI 缺口修复

当前工作树没有 `frontend/design-desktop/dist/sidecar/futureox-design-desktop-backend`，因此实跑：

```bash
node frontend/design-desktop/scripts/verify-staged-release-acceptance.mjs
```

退出码 `0`，结果 `status: "skipped_missing_artifacts"`，`missing: ["sidecarBinary (futureox-design-desktop-backend)"]`，`platform: "darwin"`、`arch: "arm64"`、`formalReleaseInstaller: "not_supplied"`、`signedInstallerGuiLaunched: false`、`releaseAcceptance: "not_closed"`。强制要求产物时：

```bash
node scripts/verify-staged-release-acceptance.mjs --require-artifacts
```

退出码 `2`，stderr：`Missing required staged runtime artifacts: sidecarBinary (futureox-design-desktop-backend)`。生成的内核 WASM（`design_kernel_bg.wasm`）存在，但没有构建侧车，故没有伪造完整 staged 工作流或任何平台 GUI 通过结论。

同时修复了文档已给出的 staged 验收参数此前被 CLI 静默忽略的问题：`verify-staged-release-acceptance.mjs` 现在真正解析 `--bundle-dir=` 与 `--electron-dist=`，从显式 bundle 目录解析侧车与内核 WASM/JS，从显式 Electron 分发目录解析当前平台可执行文件；显式 Electron 分发目录不存在或缺少当前平台可执行文件时 fail-closed。新增回归测试覆盖显式路径优先于检出默认路径、缺失 bundle 时保持 `skipped_missing_artifacts`、无效/空 Electron 目录参数失败。

## 4. 自动化门禁结果

| 命令 | 结果 |
| --- | --- |
| `node --test frontend/design-desktop/test/release-inventory-records.test.mjs frontend/design-desktop/test/release-acceptance.test.mjs frontend/design-desktop/test/release-notice-companion.test.mjs frontend/design-desktop/test/release-staged-bundle-inventory.test.mjs frontend/design-desktop/test/notice-runtime-versions.test.mjs frontend/design-desktop/test/release-acceptance-harness.test.mjs frontend/design-desktop/test/staged-release-acceptance.test.mjs` | `40` 项：`38` 通过、`0` 失败、`2` 跳过（未提供 `FUTUREOX_ELECTRON_DIST`；完整 staged 工作流因缺侧车跳过） |
| `node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs` | `45` 通过、`0` 失败 |
| `bun run --cwd frontend/design-desktop test:release-harness` | `15` 项：`14` 通过、`0` 失败、`1` 跳过（完整 staged 工作流因缺侧车跳过） |
| `node scripts/check-repo-contracts.mjs` | `PASSED`，`0` violations |
| `node scripts/check-ratchets.mjs` | `PASSED`，`15` ratchets held or fell，文件行预算通过 |

## 5. 未闭合阻塞项（必须保留，不能由本记录关闭）

1. 当前 `50df0c585` 没有三平台正式签名/公证发布包：缺 macOS Developer ID 签名与公证 `.dmg`、Windows Authenticode 签名安装包、Linux `.deb`/`.rpm`/`.AppImage` 正式产物；现有历史包来自 `58f0d754` 且带 `106` 项 gap。
2. 没有在正式签名安装包上执行 #85 的 12 步桌面 GUI 流程与 `--full-gui-journey`；本机没有 Windows/Linux 实机 GUI 验收，也不能用 staged 缺侧车跳过结果外推任何 GUI 通过。
3. 没有对当前提交构建完整桌面产物（本轮没有本机 `dist/sidecar` 及正式安装包），因此 `releaseAcceptance` 继续为 `not_closed`；`releaseComponentInventory --require-package` 继续对缺少包字节 fail-closed。
4. 关闭 #88 需要在绑定当前提交与干净工作树的三平台正式包产出后，对真实解包目录执行 `release-component-inventory.mjs --release-dir=... --release-verification=... --installer=... --require-package`，并执行 `release-notice-companion.mjs` 生成最终伴随 Notice 清单；关闭 #85 需要同一正式包上的 `release-desktop-session.mjs` 与完整 GUI 旅程实跑证据。

复现空包/缺产物检查：

```bash
node scripts/release-component-inventory.mjs
node frontend/design-desktop/scripts/release-component-inventory.mjs --require-package
node frontend/design-desktop/scripts/verify-staged-release-acceptance.mjs
node scripts/verify-staged-release-acceptance.mjs --require-artifacts
```
