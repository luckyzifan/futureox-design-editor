# 原生 CLI 插件 ABI 与插件支持矩阵 · 2026-12-20

## 范围与基线

- 分支：`fix/sketch-plugin-compat-1219`（在 #4203 的 Sketch 资源/进程兼容提交之上继续提交）。
- 机器：macOS arm64（Apple Silicon），Node 24，离线 QuickJS / Node 测试；未在真实 Electron 窗口、Windows/Linux 实机或 Sketch/Figma 应用运行。
- 新增文档：[插件格式/API/平台支持矩阵与缺口清单](../PLUGIN_SUPPORT_MATRIX_20261220.zh-CN.md)、[Native CLI plugin ABI v1](../NATIVE_PLUGIN_ABI_20261220.zh-CN.md)。
- 新增示例源码：`testing/fixtures/native-plugin/`（C++17、Swift、C#，不含编译产物）。

## 实现

1. **原生 CLI 插件格式 `.nativeplugin`**
   - 包：文件夹或 ZIP，`manifest.json` 使用 `futureox.native-plugin@1`，按 `platform-arch` 声明包内可执行文件；桌面宿主与 renderer 分别校验 schema、ID、可移植路径、平台键、权限和大小。
   - 仅允许当前平台、包内普通可执行文件（无符号链接/路径越界；POSIX 要求可执行位；Windows 要求 `.exe`）；归档在 `takeArchive` 保留声明可执行文件字节。
   - 本地插件扫描、`PluginPanel` 目录、桌面 grant、`publicDeclaredPlugin` 和 `plugins-list` 支持 native 元数据；文件选择器新增 `.nativeplugin` 归档扩展名。
2. **宿主策略、签名与权限**
   - 策略只读自 `<userData>/native-plugin-policy.json`（每次运行重读，128 KiB 上限，禁止符号链接）；插件清单/文档/renderer 不能提供策略。
   - 强制 `enabled: true`、插件 ID + 当前平台存在、可执行文件精确 SHA-256（timing-safe）；可选 Ed25519 签名按原始可执行字节验证，公钥 DER SPKI 只来自宿主策略。
   - v1 权限只有 `notify`，由策略与清单取交集；`timeoutMs`（100–30000，默认 5000）和 `maxOutputBytes`（256–1048576，默认 65536）有宿主上限。
3. **进程协议与隔离边界**
   - stdin 一个 JSON 请求（上限 64 KiB）：`protocol: 1`、`plugin`、`host`、调用方 `input`；stdout 一个 JSON 响应：`ok`、可选 `messages`（最多 32 条 `notify`，每条 1–500 字符）和 `result`；也支持 `{ protocol:1, ok:false, error }`。
   - 宿主无 shell、无命令行参数、净化环境变量、独立临时可执行副本（0700）和空工作目录、超时/输出上限、退出码/无效 JSON/协议错误 fail-closed；stderr 只做有界计数，不原样透传。
   - 明确不做进程内 `.dylib`/`.dll`/`.so` 加载；库形式需 CLI 包装器。明确 v1 **不是** OS 内核级文件/网络沙箱，原生进程仍以当前用户权限运行（详见 ABI 文档安全模型）。
4. **桌面 → renderer 链路**
   - 新增 `plugins-native-run` IPC 与 `preload.runNative`、`desktop.ts` 类型、`catalog.ts` native 清单验证/收录；`PluginPanel` 通过 `runNative` 执行并显示最后一条 `notify` 或插件名，错误显示有本地化映射。
   - 新增 native 错误码的 `security.mjs` 中英文消息（`NATIVE_POLICY_DENIED`、`NATIVE_DIGEST_MISMATCH`、`NATIVE_SIGNATURE_DENIED`、`NATIVE_PERMISSION_DENIED`、`NATIVE_TIMEOUT` 等）。
5. **支持矩阵与缺口**
   - 固定 Figma / Sketch / Native CLI 三种本地插件格式的入口、能力、限制；记录 Figma/Sketch 公共 API 仍是两套独立兼容适配器，不等于上游完整一致；记录桌面原生层是 Electron + Rust/WASM + C11/C++17 平台文件，Swift 只在移动 FFI，仓库没有 C# 桌面实现。
   - 明确缺口：Figma partial/unsupported API、Sketch 私有 ObjC 文档对象/print-export/action 自动派发/drop 合成、native v1 无文档 RPC/UI/storage/network/OS 内核沙箱、Windows/Linux 实机验收与原生插件签名管理 UI。

## 实际测试（离线）

```sh
bun run --cwd frontend/design-client typecheck
node scripts/check-repo-contracts.mjs
node scripts/check-ratchets.mjs
bun run --cwd frontend/design-desktop build:host
node --test frontend/design-desktop/test/native-plugin-host.test.mjs \
  frontend/design-desktop/test/plugin-host.test.mjs \
  frontend/design-desktop/test/plugin-resources.test.mjs \
  frontend/design-desktop/test/plugin-dialog-titles-3953.test.mjs
node --test frontend/design-desktop/test/preload.test.mjs frontend/design-desktop/test/plugin-storage.test.mjs
bun run --cwd frontend/design-client test -- --maxWorkers=2 --reporter=dot src/plugins/rich-host
bun run --cwd frontend/design-client test -- --maxWorkers=1 --reporter=dot \
  src/plugins/plugin-panel.test.tsx src/plugins/plugin-panel-host.test.tsx \
  src/plugins/plugin-panel-coverage-3982-3983.test.tsx \
  src/plugins/plugin-panel-coverage-4011-4013.test.tsx src/plugins/plugin-ui-2168.test.tsx
```

- `native-plugin-host.test.mjs`：4 passed；覆盖清单 schema/路径/权限校验、扫描/授予、无策略拒绝、SHA-256 摘要不匹配、Ed25519 签名成功/失败、权限交集、禁用策略、超时、输出上限、无效协议、非零退出、输入上限、ZIP `.nativeplugin` 归档、IPC `plugins-native-run` 请求形状与目录元数据；Windows 上 POSIX shebang 执行用例按平台跳过，测试不声称 Windows 实机执行。
- 桌面相关 4 个测试文件（含前轮 Sketch 资源/对话框回归）：**27 passed**；`preload.test.mjs` + `plugin-storage.test.mjs`：**53 passed, 1 skipped**。
- 客户端 `rich-host`：**28 files / 260 tests passed**（含前轮 Figma/Sketch 夹具、资源/进程桥、native 清单解析）。
- 插件面板/覆盖/UI 5 个文件：**29 passed**（新增 native 插件通过桌面桥运行并在面板显示 `notify` 状态）。
- `tsc --noEmit` 通过；`check-repo-contracts.mjs` 0 violations；`check-ratchets.mjs` 15 项 held/fell；`build:host` 174 个 host 模块语法检查通过。
- 手工编译验证：
  - C++17 `clang++ -std=c++17 -O2 testing/fixtures/native-plugin/cpp/main.cpp` 编译产物放进 `.nativeplugin` 包并通过 `createPluginDirectoryHost().take` + `runNative` 执行，返回 `{"messages":[{"type":"notify","text":"native cpp ok"}],"result":{"language":"cpp"}}`。
  - Swift `swiftc testing/fixtures/native-plugin/swift/main.swift -O` 编译产物通过同一宿主策略执行，返回 `native swift ok`。
  - 本机没有 `dotnet` 工具链，C# 示例只保留源码并记录构建命令，未声称已编译/运行。

## 保留边界

- 没有在 Windows/Linux 实机、真实 Electron 窗口或 Sketch/Figma 应用中验收；跨平台可执行文件由目标平台构建。
- 原生 v1 没有操作系统级文件/网络隔离；它是宿主策略/摘要/签名/权限/进程限制模型。要强制文件系统隔离需额外平台沙箱包装器。
- 原生 v1 不提供文档读写、UI、storage、network host RPC；如需这些能力应作为协议 v2 设计，并继续从宿主策略取权限。
- 原生库插件（`.dylib`/`.dll`/`.so`）有意不支持进程内加载；需包装为 CLI 可执行文件。
- Figma/Sketch 上游 API 未完全实现，缺口见支持矩阵与 `coverage.ts`；本 PR 不声称全部上游插件兼容。
