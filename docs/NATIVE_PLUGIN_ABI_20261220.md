# Native CLI Plugin ABI (Protocol v1 / v2, 2026-12-20)

[Chinese (docs/zh)](zh/NATIVE_PLUGIN_ABI_20261220.md)

This specification defines the Futureox Design local native plugin package format `futureox.native-plugin@1`. It uses a **process protocol** to support native executables compiled from any language (Swift, C#, C++, Rust, Go, etc.) without loading `.dylib`/`.dll`/`.so` binaries directly into the Electron main process.

> Security boundary: The host policy file controls execution approval, exact executable SHA-256 digest (plus optional Ed25519 signature), permission intersection, timeout/output limits, allowed network domains, and optional OS sandbox wrapper. Without a configured `sandbox` wrapper, isolation is strictly a host-policy-controlled process boundary. Never add unaudited native binaries to the host policy.

## 1. Package Format

Supports either a directory `<name>.nativeplugin/` or a ZIP archive `<name>.nativeplugin` (the native picker recognizes `.nativeplugin`; archives remain bounded to 4,096 entries and 16 MiB decompressed total).

```text
Native Echo.nativeplugin/
├── manifest.json
└── bin/
    ├── native-echo            # macOS / Linux
    └── native-echo.exe        # Windows
```

`manifest.json`:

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

- `schema` must be `futureox.native-plugin@1`; `id` matches `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$` and rejects `__proto__`, `constructor`, `prototype`, and the reserved prefix `futureox.local.folder:`.
- `name` is 1–120 characters; `version` defaults to `1.0.0`.
- `protocol` defaults to `1`; accepts `1` (legacy single request/response) or `2` (bidirectional host RPC).
- `executables` maps 1–16 `platform-arch` keys (`darwin-arm64`, `darwin-x64`, `win32-x64`, `win32-arm64`, `linux-x64`, `linux-arm64`) to portable package-relative paths (`/` normalized; rejects absolute paths, drive letters/colons, `.`/`..`, `__MACOSX`/`._*`, and control characters). Windows requires a `.exe` suffix.
- `permissions` (optional, up to 16 entries): `notify`, `document.read`, `document.write`, `storage`, `network`, `ui`. Manifest permissions are only a request ceiling; effective permissions are the intersection with host policy.
- `networkDomains` (optional, up to 40 entries): requested public HTTPS domain/subdomain/path patterns; effective allowlist is the intersection with host policy `networkDomains`, re-validated by `plugin-ui-network`.
- The executable must be a regular file inside the package with no symlinks along any path segment, POSIX executable mode set, and <=64 MiB for folder packages (or <=16 MiB total unpacked ZIP limit). v1 requires self-contained executables (e.g., C# self-contained single-file apphost; Swift/C++/Rust/Go linked against standard system libraries).

## 2. Host Policy, Signatures, Permissions & Optional Sandbox

Policy is read exclusively from `<userData>/native-plugin-policy.json` (re-read on every launch; <=128 KiB; symlinks rejected; group/world-writable POSIX permissions rejected; unknown or misspelled fields fail-closed the entire policy). It can never be supplied by plugins, documents, the renderer, or environment variables:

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

- `enabled` must be `true`; plugin ID and active `platform-arch` must match.
- `sha256` must match exact executable bytes (timing-safe comparison) or fail with `NATIVE_DIGEST_MISMATCH`.
- `signature` is optional; when present, verifies Ed25519 (DER SPKI public key / 64-byte signature) over raw executable bytes (`NATIVE_SIGNATURE_DENIED` on failure). Public keys come solely from policy.
- `permissions` accepts only the 6 permission names above; permissions omitted from the manifest are never granted (intersection). Calling an unauthorized method returns an error response.
- Effective `networkDomains` is the intersection with manifest domains; empty intersection returns `NATIVE_NETWORK_DENIED` on `network.fetch`.
- `timeoutMs`: 100–30000 (default 5000); `maxOutputBytes`: 256–1048576 (default 65536, capping final result line and stderr in v2; individual host-request frames have their own frame limit).
- `sandbox` (optional): host policy specifies `{ "command": [absPath, ...args] }`; host spawns `command[0]` with `[...args, executable]` directly (no shell). Path must be an existing regular executable file (`NATIVE_POLICY_DENIED` on invalid config). macOS can configure `/usr/bin/sandbox-exec -p <profile>`; Linux can configure `bwrap`; Windows requires a host-provided wrapper (such as a restricted-token launcher). Omitting `sandbox` uses the standard process boundary.

## 3. Process Protocol v1 (Compatible)

The host passes zero CLI arguments, invokes no shell, writes verified executable bytes into a fresh `0700` temp directory with an empty working directory, strips the environment to a minimal OS set plus `FUTUREOX_NATIVE_PROTOCOL` (`1` for v1, `2` for v2), `FUTUREOX_NATIVE_PLUGIN_ID`, and `FUTUREOX_NATIVE_PLATFORM`, kills the entire process tree on timeout/cancellation, and removes the temp directory on exit.

- Host writes one JSON payload (<=64 KiB) to stdin and closes it: `{ "protocol": 1, "plugin": {...}, "host": { "platform": "darwin", "arch": "arm64" }, "input": ... }`.
- Process writes one JSON payload to stdout: `{ "protocol": 1, "ok": true, "messages": [{ "type": "notify", "text": "..." }], "result": ... }` or `{ "protocol": 1, "ok": false, "error": "..." }`.
- `messages` holds at most 32 entries; `notify` text must be 1–500 characters and requires `notify` permission.

## 4. Process Protocol v2 (Bidirectional Host RPC)

With `protocol: 2`, stdin and stdout operate as duplex JSON Lines:

### 4.1 Initial Request & Final Result

Host writes one line:
```json
{"protocol":2,"plugin":{"id":"...","name":"...","version":"..."},"host":{"platform":"darwin","arch":"arm64"},"input":{}}
```
Process finishes with one line:
```json
{"type":"result","protocol":2,"ok":true,"messages":[{"type":"notify","text":"done"}],"result":{"any":"json"}}
```
On failure: `ok:false, error:"..."`. Exit code must be 0; missing result, invalid JSON/lines, duplicate IDs, >256 host requests, or response lines >256 KiB fail closed. The final result line validates `messages` length/permissions and `maxOutputBytes` as in v1.

### 4.2 Host Request / Response

During execution, the process writes a host-request line:
```json
{"type":"host-request","id":"1","method":"document.read","params":{"limit":100}}
```
Host replies with:
```json
{"type":"host-response","id":"1","ok":true,"result":{"...":"..."}}
```
or:
```json
{"type":"host-response","id":"1","ok":false,"code":"NATIVE_PERMISSION_DENIED","error":"..."}
```
`id` must be unique per run (string or number, <=80 chars). Individual RPC frames are capped at 4 MiB (accommodating JSON-escaped 512 KiB `ui.open` HTML), cumulative stdout per run is capped at 32 MiB, and final result line + stderr are separately bounded by policy `maxOutputBytes`. `params` and `result` must be JSON-serializable.

Supported host methods (all gated by intersection permissions and policy):

| Method | Permission | Params -> Result | Notes |
| --- | --- | --- | --- |
| `document.read` | `document.read` | `{ pageId?, nodeIds?, limit? }` -> `{ id, name, pageId, pages, selection, nodes, truncated }` | Reads active document snapshot via desktop renderer; explicit nonexistent `pageId` returns structured `PAGE_NOT_FOUND` (no silent fallback); capped at 500 nodes / 100 IDs; omits image data URLs and retains only `hasImage`. |
| `document.write` | `document.write` | `{ operations: [...] }` -> `{ applied, createdIds, revision }` | Executes 1–64 operations atomically in a single editor undo transaction (whole-batch rejection on error); supports `update` (`name/text/visible/locked/opacity/width/height/x/y`) and `create` (`rectangle/ellipse/frame/text`, optional `parentId`). |
| `storage.get` | `storage` | `{ key }` -> `{ found, value }` | Local host file `<userData>/native-plugin-storage.json` (atomic temp replace, `0600`); not cloud storage. |
| `storage.set` | `storage` | `{ key, value }` -> `{ saved:true }` | Single value JSON <=128 KiB; per-plugin total <=1 MiB; <=512 keys; whole file <=4 MiB. |
| `storage.delete` | `storage` | `{ key }` -> `{ deleted }` | Deletes key with atomic file replacement. |
| `storage.keys` | `storage` | `{}` -> `{ keys }` | Sorted lexicographically, up to 512 keys. |
| `network.fetch` | `network` + effective `networkDomains` | `{ url, method, headers?, body? }` -> `{ status, headers, url, base64 }` | Proxied through host `plugin-ui-network`: public HTTPS allowlist, no credentials/redirects, <=1 MiB response, <=1 MiB request body; disallowed domains fail with `NATIVE_NETWORK_DENIED`. |
| `ui.open` | `ui` | `{ html, width?, height?, title?, visible? }` -> `{ opened:true }` | Opens the existing sandboxed plugin window via `plugins.openUi` (`contextIsolation`, no Node, default `connect-src 'none'`; HTML <=512 KiB). |
| `ui.post` | `ui` | `{ message }` -> `{ posted:true }` | Delivers `pluginMessage` to the sandboxed UI window. |
| `ui.close` | `ui` | `{}` -> `{ closed:true }` | Closes the UI window and unsubscribes message listeners. |
| Any other method | — | Error `NATIVE_PROTOCOL_ERROR` | Unlisted methods are rejected. |

The desktop renderer serves document/UI requests via `desktop.plugins.onNativeHostRequest` / `respondNativeHostRequest`; Electron main validates session token, sender, and request ID so the renderer cannot spoof another session. Native plugins have zero direct access to Electron IPC or host file paths.

### 4.3 Host Events

The host may write events to a protocol v2 process:
```json
{"type":"host-event","event":"ui.message","payload":{"...":"..."}}
```
When the `ui.open` window posts a `pluginMessage`, the renderer forwards it through the host as `ui.message`. Event names are capped at 80 chars, payloads at 256 KiB, and write failures never leak file or document paths.

## 5. Language Examples

`testing/fixtures/native-plugin/` includes minimal protocol v1 examples in C++17, Swift, and C# (compiled binaries are not committed):

- C++17: `clang++ -std=c++17 -O2 cpp/main.cpp -o "Native Echo.nativeplugin/bin/native-echo"`
- Swift: `swiftc swift/main.swift -O -o "Native Echo.nativeplugin/bin/native-echo"`
- C#: `dotnet publish -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true` and copy the generated `.exe` to the Windows manifest path (not locally compiled where `dotnet` is unavailable).

Protocol v2 simply reads and writes JSON Lines over stdin/stdout and can be implemented in any language.

## 6. Security Model

- **Authorization & integrity**: Host policy explicitly approves `enabled`, platform, exact SHA-256, and optional Ed25519 signature; policy is never bundled inside plugins.
- **Least-privilege RPC**: Every document/storage/network/UI method checks intersection permissions and returns structured errors without escalating privileges.
- **Process isolation**: No shell, no caller CLI args, sanitized environment, ephemeral executable copy and empty working directory, strict timeouts and byte/request quotas.
- **Optional OS sandbox**: Enabled when `sandbox.command` is configured in policy; without it, isolation is strictly a process/policy boundary (no claim of kernel filesystem/network sandboxing). macOS `sandbox-exec` wrapper has been tested locally; Linux/Windows wrappers are host-provided and require target-platform verification.
- **Storage & network**: Storage is a scoped local host file; network traffic passes exclusively through the host proxy; UI reuses the existing Electron sandbox window.
- **No in-process library plugins**: `.dylib`/`.dll`/`.so` plugins are intentionally not loaded in-process so process and permission boundaries cannot be bypassed; libraries must expose a CLI wrapper speaking this protocol.
