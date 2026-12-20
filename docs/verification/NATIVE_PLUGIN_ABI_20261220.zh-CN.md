# 原生 CLI 插件 ABI v2 与插件支持矩阵 · 2026-12-20

## 范围与基线

- 分支：`fix/sketch-plugin-compat-1219`（在 #4203 的 Sketch 资源/进程兼容与原生 ABI v1 提交之上继续提交）。
- 机器：macOS arm64（Apple Silicon），Node 24，离线 QuickJS / Node 测试；未在真实 Electron 窗口、Windows/Linux 实机或 Sketch/Figma 应用运行。
- 文档：[插件格式/API/平台支持矩阵与缺口清单](../PLUGIN_SUPPORT_MATRIX_20261220.zh-CN.md)、[Native CLI plugin ABI（协议 v1/v2）](../NATIVE_PLUGIN_ABI_20261220.zh-CN.md)。
- 示例源码：`testing/fixtures/native-plugin/`（C++17、Swift、C#，不提交编译产物）。

## 本轮新增实现

1. **Native 协议 v2 双向 host RPC**（`native-plugin-host.mjs`）
   - manifest 新增 `protocol: 1|2`（默认 1 保持 v1 兼容）和请求域名 `networkDomains`；权限扩展为
     `notify`、`document.read`、`document.write`、`storage`、`network`、`ui`。
   - v2 使用 JSON Lines 双工：初始请求、`host-request`/`host-response`、`host-event`、最终
     `result`；行/响应上限 256 KiB、单次最多 256 个宿主请求、唯一 id、退出码/协议校验 fail-closed。
   - 宿主方法：
     - `document.read` / `document.write`：通过桌面 renderer 的 `onNativeHostRequest` /
       `respondNativeHostRequest` 转发；读取快照最多 500 节点并省略图片 data URL；写入 1–64 个
       update/create operation，在同一 editor undo 事务中执行，非法操作整体拒绝；
     - `storage.get/set/delete/keys`：宿主文件 `<userData>/native-plugin-storage.json`，原子临时文件替换、
       0600、单值 128 KiB、单插件 1 MiB、最多 512 keys、整文件 4 MiB；
     - `network.fetch`：只经宿主 `plugin-ui-network` 代理，有效 allowlist 为清单与策略
       `networkDomains` 交集，沿用 public HTTPS/无凭据/无重定向/1 MiB 限制；
     - `ui.open/ui.post/ui.close`：复用现有 Electron 沙箱插件窗口（隔离/无 Node），支持
       `ui.message` host-event 事件转发。
   - 桌面主进程维护 session token，仅转发给发起窗口 `webContents`；响应 IPC 校验 token/id/sender，
     `onWindowClosed` 清理 pending 请求。
2. **宿主策略与可选内核沙箱包装器**
   - 策略条目新增 `networkDomains`、`permissions` 交集和可选 `sandbox: { command: [...] }`；
     wrapper 命令必须为宿主策略提供的绝对可执行路径，宿主以无 shell argv 方式
     `command[0] [...args, executable]` 启动；缺失/非法配置 `NATIVE_POLICY_DENIED`。
   - 本机 macOS 使用 `/usr/bin/sandbox-exec -p '(version 1)(allow default)(deny network*)'` 实测通过；
     Linux bwrap/Windows 包装器需要目标平台提供并验证，本轮未声称实机验证。
3. **客户端与桌面桥**
   - 新增 `native-plugin-rpc.ts` 文档快照/受限写入实现及单元测试；`PluginPanel` 在 native 运行期间
     订阅宿主请求、处理 document/UI 请求、转发 `ui.message` 事件并在结束时清理 UI 订阅/窗口。
   - `desktop.ts`、`preload.cjs` 暴露 `onNativeHostRequest`、`respondNativeHostRequest`、
     `sendNativeHostEvent`；`ipc-plugin-handlers.mjs` 新增 `plugins-native-host-response`、
     `plugins-native-event` 与宿主 session 管理；`security.mjs` 新增 native storage/network/host
     错误码的中英文消息。
4. **支持矩阵与缺口修正**
   - 更新支持矩阵的 native 列（文档读写/UI/storage/network/宿主沙箱）与剩余缺口；仍明确
     Figma/Sketch 是独立兼容适配器、不是上游 API 完整一致；协作/云端/Web 后端不支持。
   - Sketch 私有 Objective-C 文档对象和 `print-export` 原生 Xcode framework/nib 仍需独立原生宿主或
     宿主替代实现，本轮没有伪造这些能力。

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
bun run --cwd frontend/design-client test -- --maxWorkers=1 --reporter=dot \
  src/plugins/native-plugin-rpc.test.ts src/plugins/rich-host/native-plugin.test.ts
```

- `native-plugin-host.test.mjs`：**7 passed**；覆盖清单/schema/路径/权限校验、策略缺失/禁用、
  SHA-256/Ed25519、权限与域名交集、storage 读写 keys、network.fetch 代理回调、document/UI 回调、
  v2 host-request/response/event 顺序、macOS `sandbox-exec` 包装器成功与非法策略拒绝、归档 `.nativeplugin`、
  桌面 IPC session 转发与响应校验；Windows 上 POSIX shebang 执行用例按平台跳过。
- 桌面 native + plugin-host + 资源 + 对话框 4 文件：**30 passed**；preload + storage：
  **53 passed, 1 skipped**。
- 客户端 `rich-host`：**28 files / 260 tests passed**（含前轮 Figma/Sketch 夹具与资源/进程桥、
  native 清单解析）。
- 插件面板/覆盖/UI 5 文件：**30 passed**（新增 native 插件运行、document.write + UI open 宿主桥、
  `ui.message` 事件转发）。
- 客户端 native RPC/清单定向：**4 passed**（`native-plugin-rpc.test.ts` 2 项 + `native-plugin.test.ts` 2 项）。
- `tsc --noEmit` 通过；`check-repo-contracts.mjs` 0 violations；`check-ratchets.mjs` 15 项 held/fell；
  `build:host` 174 个 host 模块语法检查通过。
- 前轮手工编译验证保留：C++17 `clang++` 与 Swift `swiftc` 示例二进制通过宿主策略执行返回预期 notify；
  本机没有 `dotnet`，C# 示例只保留源码与构建命令，未声称编译/运行。
- 本机 macOS `sandbox-exec` 包装器已通过实际进程运行；Linux/Windows 包装器未在本机验证。

## 保留边界

- 未在真实 Electron 窗口、Windows/Linux 实机、Sketch/Figma 应用中验收；native 协议 v2 的真实系统
  集成只做了 Node 离线进程/IPC 模拟。
- Native v2 文档写入仍是受限 update/create 字段集合，不是完整 Figma/Sketch 节点/组件/变量 API；
  UI 仅 `ui.open/post/close` 与 `ui.message` 事件，UI 窗口不授予网络；storage 是本机 JSON 文件而非
  SQLite 事务存储；没有进程内动态库插件加载（CLI 包装器为唯一支持方式）。
- 内核沙箱只有宿主策略显式配置 `sandbox.command` 才启用；未提供默认跨平台 profile，Linux/Windows 需
  宿主环境提供包装器并实机验证。
- Figma/Sketch partial/unsupported API、Sketch 私有 Objective-C 文档对象、`print-export` 原生
  framework/nib、真实 action 自动派发与文件拖放事件合成仍未完全实现；缺口以支持矩阵和 `coverage.ts` 为准。
- 协作、云端团队库、Web 后端和 PWA 不在本仓库支持范围。
