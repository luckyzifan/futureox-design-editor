# Native CLI plugin ABI v1（2026-12-20）

本规范定义 Futureox Design 的本地原生插件包格式 `futureox.native-plugin@1`。它用**进程协议**支持任意语言编译出的原生可执行文件（Swift、C#、C++、Rust、Go 等），不把 `.dylib`/`.dll`/`.so` 直接加载进 Electron 主进程。

> 适用边界：v1 是**受宿主策略控制的进程插件 ABI**，不是操作系统内核级文件/网络沙箱。插件必须先在宿主策略文件中按插件 ID、平台、SHA-256（可选 Ed25519 签名）明确授权，才会执行；执行参数、超时、输出、权限和临时目录都由宿主控制。原生进程仍以当前 OS 用户身份运行，因此宿主策略应只信任经审计的原生二进制。若需要强制文件/网络隔离，应在更外层加上平台沙箱包装器（详见“安全模型”）。

## 1. 包格式

支持两种安装形式：

- 文件夹：`<name>.nativeplugin/`，根目录含 `manifest.json`；
- 归档：`<name>.nativeplugin`（ZIP，本地插件选择器识别 `.nativeplugin` 扩展名；归档解压限制仍为 4096 条目 / 16 MiB）。

```text
Native Echo.nativeplugin/
├── manifest.json
└── bin/
    ├── native-echo            # macOS / Linux 可执行文件
    └── native-echo.exe        # Windows 可执行文件
```

`manifest.json`：

```json
{
  "schema": "futureox.native-plugin@1",
  "id": "com.example.native.echo",
  "name": "Native Echo",
  "version": "1.0.0",
  "executables": {
    "darwin-arm64": "bin/native-echo",
    "darwin-x64": "bin/native-echo",
    "win32-x64": "bin/native-echo.exe",
    "win32-arm64": "bin/native-echo.exe",
    "linux-x64": "bin/native-echo",
    "linux-arm64": "bin/native-echo"
  },
  "permissions": ["notify"]
}
```

字段规则（桌面宿主与 renderer 都会校验）：

- `schema` 必须精确为 `futureox.native-plugin@1`。
- `id`：`^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`，不能用 `__proto__`/`constructor`/`prototype` 或保留的本地前缀 `futureox.local.folder:`。
- `name`：1–120 字符，不能有控制字符；`version` 默认 `1.0.0`。
- `executables`：1–16 项，键只能是 `darwin-arm64`、`darwin-x64`、`win32-x64`、`win32-arm64`、`linux-x64`、`linux-arm64`；值为包内可移植相对路径（统一 `/`，输入 `\` 会被规范化），拒绝绝对路径、盘符/冒号、`..`、空段、`__MACOSX`/`._*` 和控制字符。Windows 运行要求实际文件后缀为 `.exe`。
- `permissions`：可选，最多 8 项；v1 只定义 `notify`。清单声明只是上限，真正授权来自宿主策略文件，取两者交集。
- 可执行文件必须是包内普通文件，不能是符号链接（路径任一层都不能是符号链接）；POSIX 上必须有可执行位；文件夹插件单个可执行文件上限 64 MiB，归档还受 ZIP 归档 16 MiB 总解压上限约束。
- v1 要求可执行文件自包含（Swift 使用系统运行时/静态链接，C# 发布为 self-contained single-file apphost，C++/Rust/Go 链接所需系统库）。同一目录的旁路动态库不会自动复制到运行临时目录。

## 2. 宿主策略与签名

执行策略只来自宿主拥有的文件：

```text
<userData>/native-plugin-policy.json
```

路径由桌面宿主 `getProfileRoot()` + 固定文件名计算；插件清单、文档内容、renderer 请求和环境变量都不能设置它。每次执行重新读取，删除/撤销立即生效。文件上限 128 KiB，不能是符号链接。

```json
{
  "version": 1,
  "plugins": {
    "com.example.native.echo": {
      "enabled": true,
      "platforms": {
        "darwin-arm64": {
          "sha256": "<64 hex characters of executable bytes>",
          "permissions": ["notify"],
          "timeoutMs": 5000,
          "maxOutputBytes": 65536,
          "signature": {
            "algorithm": "ed25519",
            "publicKeySpkiBase64": "<DER SPKI public key, base64>",
            "signatureBase64": "<Ed25519 signature over exact executable bytes, base64>"
          }
        }
      }
    }
  }
}
```

- `enabled` 必须为 `true`；插件 ID 和当前 `platform-arch` 必须都在策略中。
- `sha256` 必须精确匹配可执行文件字节（timing-safe 比较），不匹配返回 `NATIVE_DIGEST_MISMATCH`。
- `signature` 可选；提供时必须是 32 字节 Ed25519 公钥（DER SPKI）和 64 字节签名，对**可执行文件原始字节**验证，失败返回 `NATIVE_SIGNATURE_DENIED`。公钥只接受宿主策略中的值，绝不从插件清单读取。
- `permissions`：只接受 `notify`；未在清单声明的权限会被忽略（窄化），实际响应里使用未授权权限会返回 `NATIVE_PERMISSION_DENIED`。
- `timeoutMs`：100–30000，默认 5000；`maxOutputBytes`：256–1048576，默认 65536（stdout/stderr 分别限制）。非法值使策略整体拒绝。

## 3. 进程协议 v1

宿主不传命令行参数、不经过 shell（`shell: false`），把可执行文件字节验证后写入每次运行独立的 0700 临时目录，并在独立的空工作目录中以净化环境变量启动：

- 保留的环境变量仅限 `PATH`/`Path`、`SystemRoot`/`SYSTEMROOT`、`ComSpec`、`PATHEXT`、`TEMP`/`TMP`/`TMPDIR`、`HOME`、`USERPROFILE`（存在时）；
- 额外提供 `FUTUREOX_NATIVE_PROTOCOL=1`、`FUTUREOX_NATIVE_PLUGIN_ID`、`FUTUREOX_NATIVE_PLATFORM`；
- 不提供 Node/Electron/用户配置或凭据环境；
- 运行结束后递归删除临时目录。

宿主向进程 stdin 写入一个 JSON（UTF-8，上限 64 KiB）并关闭：

```json
{
  "protocol": 1,
  "plugin": { "id": "com.example.native.echo", "name": "Native Echo", "version": "1.0.0" },
  "host": { "platform": "darwin", "arch": "arm64" },
  "input": { "command": "optional" }
}
```

`input` 来自桌面渲染进程发起的运行请求（例如 `{}` 或 `{ "command": "..." }`）或任意可序列化 JSON；它不携带执行策略，大小受 64 KiB 上限限制。

进程在 stdout 写回一个 JSON（UTF-8）：

```json
{
  "protocol": 1,
  "ok": true,
  "messages": [
    { "type": "notify", "text": "native echo done" }
  ],
  "result": { "any": "json" }
}
```

失败响应：

```json
{ "protocol": 1, "ok": false, "error": "human readable reason" }
```

规则：

- `protocol` 必须为 `1`；`ok` 必须为布尔值。
- `messages` 可选，最多 32 条；v1 只接受 `type: "notify"` 且 `text` 为 1–500 字符（不含控制字符）；返回 notify 需要宿主策略授予 `notify` 权限。
- `result` 可选，任意 JSON 值；返回给桌面面板，大小受 stdout 输出上限限制。
- 非零退出码、无效 JSON、错误协议形状、超时、输出超限、缺少授权都 fail-closed；stderr 只用于宿主侧有界计数，不原样透传到 UI（避免泄漏路径/原始诊断文本）。
- 桌面 `PluginPanel` 会列出本地插件并显示最近一条 `notify` 文本或插件名。

## 4. 语言示例

示例源码位于 `testing/fixtures/native-plugin/`（不提交编译产物）：

- C++17：`cpp/main.cpp`，`clang++ -std=c++17 -O2 cpp/main.cpp -o "Native Echo.nativeplugin/bin/native-echo"`
- Swift：`swift/main.swift`，`swiftc swift/main.swift -O -o "Native Echo.nativeplugin/bin/native-echo"`
- C#：`csharp/Program.cs`，发布为自包含单文件 apphost（例如 `dotnet publish -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true`），把生成的 `.exe` 放到清单的 Windows 路径。

每个示例读取 stdin 的 JSON 请求（示例可只消费输入），写回协议 JSON。C# 代码在本次验证机器上没有 `dotnet` 工具链，未做实际编译；协议本身不含语言运行时依赖，只要求平台可执行文件。

## 5. 安全模型与库插件

- **授权**：只有宿主策略文件明确列出且 `enabled: true` 的插件/平台才可执行；策略不随插件包分发。
- **完整性/签名**：每次执行读取并校验精确字节的 SHA-256；可选 Ed25519 签名公钥只来自宿主策略。
- **最小权限协议**：原生进程不能直接调用宿主 IPC、不能指定宿主路径、不能设置 policy；v1 只提供 `notify` 能力，且权限由策略授予并与清单取交集。
- **进程隔离**：无 shell、无调用方参数、无任意解释器路径、临时可执行副本和空工作目录、净化环境、超时和 stdout/stderr 字节上限。
- **未声称的能力**：v1 没有内核级文件系统/网络隔离，原生进程仍以当前用户权限运行；宿主策略应只信任经审计的二进制。未来可在平台层引入沙箱包装器（macOS Seatbelt/App Sandbox、Windows AppContainer/Job Object、Linux namespace/seccomp）作为策略要求的额外 gate。
- **不做进程内动态库加载**：`.dylib`/`.dll`/`.so` 不会被 `dlopen`/`LoadLibrary` 到 Electron 主进程，因为这会绕过子进程边界、超时、输出和权限协议。库形式应用需要提供 CLI 包装器实现上面的协议。
