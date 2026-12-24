# Native CLI plugin ABI（协议 v1 / v2，2026-12-20）

本规范定义 Futureox Design 的本地原生插件包格式 `futureox.native-plugin@1`。它用**进程协议**支持任意语言编译出的原生可执行文件（Swift、C#、C++、Rust、Go 等），不把 `.dylib`/`.dll`/`.so` 直接加载进 Electron 主进程。

> 安全边界：宿主策略文件决定是否执行、精确可执行字节的 SHA-256（可选 Ed25519 签名）、权限集合、超时/输出限制、网络域名和可选平台沙箱包装器。它仍是宿主策略控制的进程边界；只有策略配置 `sandbox` 时才会通过宿主提供的沙箱包装器运行。不要把未审计的原生二进制加入策略。

## 1. 包格式

支持文件夹 `<name>.nativeplugin/` 或 ZIP 归档 `<name>.nativeplugin`（本地选择器识别 `.nativeplugin`；归档仍受 4096 条目 / 16 MiB 解压上限限制）。

```text
Native Echo.nativeplugin/
├── manifest.json
└── bin/
    ├── native-echo            # macOS / Linux
    └── native-echo.exe        # Windows
```

`manifest.json`：

```json
{
  "schema": "futureox.native-plugin@1",
  "id": "com.example.native.echo",
  "name": "Native Echo",
  "version": "1.0.0",
  "protocol": 2,
  "executables": {
    "darwin-arm64": "bin/native-echo",
    "win32-x64": "bin/native-echo.exe",
    "linux-x64": "bin/native-echo"
  },
  "permissions": ["notify", "document.read", "document.write", "storage", "network", "ui"],
  "networkDomains": ["https://api.example.test"]
}
```

- `schema` 必须为 `futureox.native-plugin@1`；`id` 匹配 `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`，不能是 `__proto__`/`constructor`/`prototype` 或保留前缀 `futureox.local.folder:`。
- `name` 1–120 字符，`version` 默认 `1.0.0`。
- `protocol` 默认 `1`，可选 `1`（旧版单请求/单响应）或 `2`（双向宿主 RPC）。省略时保持 v1 兼容。
- `executables` 为 1–16 个 `platform-arch` 键：`darwin-arm64`、`darwin-x64`、`win32-x64`、`win32-arm64`、`linux-x64`、`linux-arm64`；值为包内可移植相对路径（统一 `/`，输入 `\` 会规范化），拒绝绝对路径、盘符/冒号、`.`/`..`、`__MACOSX`/`._*` 和控制字符。Windows 运行要求实际文件后缀 `.exe`。
- `permissions`（可选，最多 16 项）：`notify`、`document.read`、`document.write`、`storage`、`network`、`ui`。清单声明只是请求上限，实际权限是它与宿主策略的交集。
- `networkDomains`（可选，最多 40 项）：请求的 public HTTPS 域名/子域名/路径模式；实际允许列表是它与宿主策略 `networkDomains` 的交集，并由现有 `plugin-ui-network` 代理再次校验。
- 可执行文件必须是包内普通文件，路径任一层不能是符号链接；POSIX 需可执行位；文件夹单文件上限 64 MiB（归档受 ZIP 16 MiB 总解压上限约束）。v1 要求自包含可执行文件（C# 用 self-contained single-file apphost；Swift/C++/Rust/Go 链接所需系统库）。

## 2. 宿主策略、签名、权限与可选沙箱

策略只读自 `<userData>/native-plugin-policy.json`（每次执行重读；上限 128 KiB；禁止符号链接；POSIX 下拒绝 group/world-writable 权限位；未知或拼错字段整份策略 fail-closed 拒绝），不能由插件、文档、renderer 或环境变量提供：

```json
{
  "version": 1,
  "plugins": {
    "com.example.native.echo": {
      "enabled": true,
      "platforms": {
        "darwin-arm64": {
          "sha256": "<64 hex characters of executable bytes>",
          "permissions": ["notify", "document.read", "document.write", "storage", "network", "ui"],
          "networkDomains": ["https://api.example.test"],
          "timeoutMs": 5000,
          "maxOutputBytes": 65536,
          "signature": {
            "algorithm": "ed25519",
            "publicKeySpkiBase64": "<DER SPKI public key, base64>",
            "signatureBase64": "<Ed25519 signature over exact executable bytes, base64>"
          },
          "sandbox": {
            "command": ["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)(deny network*)"]
          }
        }
      }
    }
  }
}
```

- `enabled` 必须为 `true`；插件 ID 和当前 `platform-arch` 必须匹配。
- `sha256` 必须匹配精确可执行字节（timing-safe），否则 `NATIVE_DIGEST_MISMATCH`。
- `signature` 可选；提供时验证 Ed25519（公钥 DER SPKI / 64 字节签名）对可执行文件原始字节，失败 `NATIVE_SIGNATURE_DENIED`；公钥只来自策略。
- `permissions` 只接受上面 6 种权限；未在清单请求的权限不会生效（交集）。实际调用未授权方法返回错误响应。
- `networkDomains` 与清单声明的交集作为有效网络 allowlist；无有效域名时 `network.fetch` 返回 `NATIVE_NETWORK_DENIED`。
- `timeoutMs`：100–30000，默认 5000；`maxOutputBytes`：256–1048576，默认 65536（v2 下限制最终结果行与 stderr；单条 host-request 帧使用独立的单帧上限）。
- `sandbox` 可选：宿主策略提供 `{ "command": [absPath, ...args] }`；宿主以 `command[0] [...args, executable]` 直接 `spawn`（无 shell）。路径必须存在且为可执行普通文件；失败/非法配置返回 `NATIVE_POLICY_DENIED`。macOS 可配置 `/usr/bin/sandbox-exec -p <profile>`；Linux 可配置 `bwrap`；Windows 需宿主提供包装器（例如受限令牌启动器）。不配置时走普通进程边界。

## 3. 进程协议 v1（兼容）

宿主不传命令行参数、不经过 shell，验证后的可执行文件字节写入每次运行独立 0700 临时目录，空工作目录运行，环境变量仅保留系统最小集并注入与协商协议一致的 `FUTUREOX_NATIVE_PROTOCOL`（v1 为 `1`，v2 为 `2`）、`FUTUREOX_NATIVE_PLUGIN_ID`、`FUTUREOX_NATIVE_PLATFORM`；超时/取消回收整个子进程树；运行结束删除临时目录。

- 宿主向 stdin 写入一个 JSON（上限 64 KiB）并关闭：`{ "protocol": 1, "plugin": {...}, "host": { "platform": "darwin", "arch": "arm64" }, "input": ... }`。
- 进程在 stdout 写一个 JSON：`{ "protocol": 1, "ok": true, "messages": [{ "type": "notify", "text": "..." }], "result": ... }`，或 `{ "protocol": 1, "ok": false, "error": "..." }`。
- `messages` 最多 32 条，`notify` 文本 1–500 字符且需要 `notify` 权限。

## 4. 进程协议 v2（双向宿主 RPC）

`protocol: 2` 时 stdin/stdout 使用 JSON Lines 双工：

### 4.1 初始请求与最终结果

宿主写入一行：
```json
{"protocol":2,"plugin":{"id":"...","name":"...","version":"..."},"host":{"platform":"darwin","arch":"arm64"},"input":{}}
```
进程最后写一行：
```json
{"type":"result","protocol":2,"ok":true,"messages":[{"type":"notify","text":"done"}],"result":{"any":"json"}}
```
失败时 `ok:false, error:"..."`。退出码必须为 0；无 result、非法 JSON/行、重复 id、超过 256 次 host 请求、响应行超过 256 KiB 都会 fail-closed。单行结果与 v1 一样验证 `messages` 长度/权限和输出上限。

### 4.2 Host request / response

进程在运行中写一行 host 请求：
```json
{"type":"host-request","id":"1","method":"document.read","params":{"limit":100}}
```
宿主执行后写回：
```json
{"type":"host-response","id":"1","ok":true,"result":{"...":"..."}}
```
或：
```json
{"type":"host-response","id":"1","ok":false,"code":"NATIVE_PERMISSION_DENIED","error":"..."}
```
`id` 在单次运行内必须唯一（字符串或数字，最多 80 字符）；单条 RPC 帧上限 4 MiB（可容纳 512 KiB `ui.open` HTML 的 JSON 转义），单次运行 stdout 累计上限 32 MiB，最终结果行与 stderr 另受策略 `maxOutputBytes` 限制；`params`/`result` 必须是 JSON 可序列化值。

支持的宿主方法（全部受上面权限与策略限制）：

| 方法 | 权限 | 参数/返回值 | 说明 |
| --- | --- | --- | --- |
| `document.read` | `document.read` | `{ pageId?, nodeIds?, limit? }` → `{ id, name, pageId, pages, selection, nodes, truncated }` | 通过桌面 renderer 读取当前文档快照；显式传入不存在的 `pageId` 返回结构化 `PAGE_NOT_FOUND`，不静默回退；会限制 500 节点/100 ids，省略图片 data URL 只保留 `hasImage` |
| `document.write` | `document.write` | `{ operations: [...] }` → `{ applied, createdIds, revision }` | 1–64 个 operation 在一个 editor undo 事务内执行并整体拒绝失败；支持 `update`（`name/text/visible/locked/opacity/width/height/x/y`）和 `create`（`rectangle/ellipse/frame/text`，可带 `parentId`） |
| `storage.get` | `storage` | `{ key }` → `{ found, value }` | 持久化在本机宿主文件 `<userData>/native-plugin-storage.json`（原子临时文件替换，0600），不是云端存储 |
| `storage.set` | `storage` | `{ key, value }` → `{ saved:true }` | 单值 JSON ≤128 KiB；单插件 total ≤1 MiB；最多 512 keys；整文件 ≤4 MiB |
| `storage.delete` | `storage` | `{ key }` → `{ deleted }` | 删除键；文件仍受原子写入保护 |
| `storage.keys` | `storage` | `{}` → `{ keys }` | 按英文序返回，最多 512 个 |
| `network.fetch` | `network` + 有效 `networkDomains` | `{ url, method, headers?, body? }` → `{ status, headers, url, base64 }` | 由现有 `plugin-ui-network` 宿主代理执行：public HTTPS allowlist、无凭据/重定向限制、响应上限 1 MiB、请求体上限 1 MiB；非允许域名 `NATIVE_NETWORK_DENIED` |
| `ui.open` | `ui` | `{ html, width?, height?, title?, visible? }` → `{ opened:true }` | 通过桌面 `plugins.openUi` 打开现有沙箱窗口（`contextIsolation`/无 Node、默认 `connect-src 'none'`；HTML ≤512 KiB） |
| `ui.post` | `ui` | `{ message }` → `{ posted:true }` | 向该沙箱窗口发送 `pluginMessage` |
| `ui.close` | `ui` | `{}` → `{ closed:true }` | 关闭窗口并取消消息订阅 |
| `anything else` | — | error `NATIVE_PROTOCOL_ERROR` | 未列出方法拒绝 |

桌面 renderer 通过 `desktop.plugins.onNativeHostRequest` / `respondNativeHostRequest` 响应 document/UI 请求；桌面主进程 IPC 校验 session token/sender/id，renderer 不可伪造成其他 session。原生插件无法直接访问 Electron IPC 或文件路径。

### 4.3 Host event

宿主可向协议 v2 进程写：
```json
{"type":"host-event","event":"ui.message","payload":{"...":"..."}}
```
`ui.open` 打开的窗口收到 UI `pluginMessage` 后，renderer 通过宿主转发为 `ui.message` 事件。事件名最多 80 字符；payload ≤256 KiB；写入失败不泄露文件/文档路径。

## 5. 语言示例

`testing/fixtures/native-plugin/` 提供 C++17、Swift、C# 的最小协议 v1 示例（不提交编译产物）：

- C++17：`clang++ -std=c++17 -O2 cpp/main.cpp -o "Native Echo.nativeplugin/bin/native-echo"`
- Swift：`swiftc swift/main.swift -O -o "Native Echo.nativeplugin/bin/native-echo"`
- C#：`dotnet publish -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true`，把生成的 `.exe` 放到清单的 Windows 路径（本机无 `dotnet`，未编译验证）。

协议 v2 只需按 JSON Lines 读写 stdin/stdout；任意语言都可实现 host-request/response 循环。

## 6. 安全模型

- **授权与完整性**：宿主策略明确 `enabled`、平台、精确 SHA-256、可选 Ed25519 签名；策略不随插件包分发。
- **最小权限 RPC**：document/storage/network/UI 都按交集权限逐方法检查；权限拒绝返回结构化错误，不提升权限。
- **进程隔离**：无 shell、无调用方参数、净化环境、临时可执行副本与空工作目录、输入/输出/请求超时和数量上限。
- **可选内核沙箱**：配置 `sandbox.command` 后通过宿主策略指定的沙箱包装器启动；不配置时明确仅为进程/策略边界，不声称内核文件/网络隔离。macOS `sandbox-exec` 包装器已在本机测试；Linux/Windows 包装器由宿主环境提供并需在对应平台验证。
- **存储与网络**：storage 为本机宿主文件且受 scope 限制；network 必须经宿主代理（不直接信任插件声明）；UI 窗口复用现有 Electron 沙箱。
- **库插件**：不加载进程内 `.dylib`/`.dll`/`.so`（避免绕过进程边界和权限协议）；库需提供 CLI 包装器实现本协议。
