# Futureox Design Architecture & Data Flows

This document describes the system architecture and core data flows of the Futureox Design mainline codebase (pure-local offline Electron desktop client). Architectural tradeoffs and mechanical gates are governed by [AGENTS.md](../AGENTS.md), [scripts/check-repo-contracts.mjs](../scripts/check-repo-contracts.mjs), and [scripts/check-ratchets.mjs](../scripts/check-ratchets.mjs).

> Related reading: [Chinese (docs/zh)](zh/ARCHITECTURE.md) · [Dev workflow, isolated worktrees & tiered verification](DEV_WORKFLOW.md) · [Language & shader boundaries](LANGUAGE_BOUNDARIES.md) · [Standardized 7-stage acceptance flow](testing/STANDARD_ACCEPTANCE_FLOW.md)

---

## 1. Product Scope & Six Architectural Invariants

This repository **exclusively builds the pure-local offline Electron desktop client and local SQLite workspace**. Standalone browser Web editors, cloud workspaces, PostgreSQL/HTTP backends, and real-time collaboration live strictly in the separate `futureox-design-web` repository and are mechanically blocked here by `scripts/check-repo-contracts.mjs` (`pure-local-desktop-only`).

| Principle | Architectural Meaning | Enforcing Gate / Key Entry Point |
| --- | --- | --- |
| **1. Pure-local offline desktop** | Files and workspaces remain on the local machine; no cloud sync, cursor chat, or Web backend services. | `scripts/check-repo-contracts.mjs` (`pure-local-desktop-only`) |
| **2. Exact output first** | PNG/SVG/PDF export, readback, HDR, and software-reference paths never yield to interactive optimizations; experimental render flags default off. | `frontend/design-client/src/kernel/render-flag-policy.ts` |
| **3. Host-owned policy** | Refresh rate, GPU budgets, adapter preference, file grants, and plugin permissions are owned solely by the trusted Electron main process, never derived from documents or callers. | `frontend/design-desktop/src/display-policy.mjs`, `gpu-working-budget.mjs`, `gpu-preference.mjs` |
| **4. Fail closed & atomic** | Reject unknown fields and unauthorized operations; disk writes use optimistic hash locking plus same-directory atomic replacement with no silent skips or partial commits. | `design-studio/crates/design-desktop-backend/src/protocol.rs`, `frontend/design-desktop/src/atomic-replace.mjs` |
| **5. Content-free, bounded diagnostics** | Local diagnostics are disabled by default, memory-bounded, and never emit document/node IDs, local paths, payloads, or raw exception text. | `frontend/design-client/src/kernel/frame-measurements.ts`, `frontend/design-desktop/src/host-diagnostic-log.mjs` |
| **6. Honest verification scope** | Unit, jsdom, CPU, or object-compilation runs prove only those paths and are never extrapolated into real-GPU Electron or device acceptance. | [STANDARD_ACCEPTANCE_FLOW.md](testing/STANDARD_ACCEPTANCE_FLOW.md) · [LOCAL_REGRESSION_FLOW.md](testing/LOCAL_REGRESSION_FLOW.md) |

---

## 2. Layered System Architecture

Futureox Design uses a **single Rust semantic kernel + trusted Electron host + sandboxed React renderer + optional out-of-process/in-process native engines** architecture:

```mermaid
flowchart TB
    subgraph Ext["External Local Clients (Same Machine, Same User)"]
        AICli["Claude / Codex / Kimi / DSH"]
        MCP["frontend/design-mcp\nstdio / Loopback HTTP adapter"]
        AICli <--> MCP
    end

    subgraph Renderer["Electron Renderer Process (sandbox on / nodeIntegration off / contextIsolation)"]
        UI["React UI / Layers / Inspector / Canvas.tsx"]
        Auto["Shared Automation Transaction Layer\nsrc/automation/ + Editor.change"]
        PluginHost["QuickJS Plugin Host\nsrc/plugins/ (no unsafe-eval)"]
        RenderSched["Canvas Scheduling & Presentation\nProgressiveSurface / tile-scheduler / WebGPU & CPU Workers"]
        Wasm["design-kernel WASM\n(Document / Layout / History / Scene Compile / Exact CPU Reference)"]
        UI --> Auto
        PluginHost --> Auto
        Auto --> Wasm
        UI --> RenderSched
        RenderSched --> Wasm
    end

    subgraph Main["Electron Main Process (Trusted Host: frontend/design-desktop)"]
        HostPolicy["Host Policy Center\nRefresh rate / GPU budget / Memory admission / Window policy"]
        Dialogs["Native File & Directory Grants\nworkspace-roots / host-file-picker"]
        AutoBridge["Local Automation Bridge\nautomation-bridge (Unix Socket / Named Pipe)"]
        NativeBridge["Native Render & N-API Bridge\nnative-render (FRB1/FRS1) / native-napi-bridge"]
        PluginProc["Native Plugin & UI Network Broker\nnative-plugin-host / plugin-ui-network"]
    end

    subgraph Native["Rust Native Processes & In-Process Acceleration (design-studio)"]
        Backend["design-desktop-backend\nstdio 64 MiB frames / SQLite / Atomic writes / recovery-v1"]
        GPU["design-gpu (design-render)\nwgpu Metal, DX12, Vulkan / CPU Tiled (tokio-free)"]
        Napi["design-native-napi (opt-in)\nIn-process Node-API v8 kernel bridge"]
        Agent["design-agent\nStandalone local Tokio agent process"]
        Probe["design-display-probe\nWide gamut / SDR white level / ICC digest probe"]
        NativeCli["Native CLI Plugin Subprocess\nfutureox.native-plugin@1 (ABI v1/v2)"]
    end

    subgraph Disk["Local Persistent Storage"]
        FD[".fd / .fig / .sketch / .svg / .pdf"]
        SQLite["SQLite Workspace & Catalog\ncatalog-v1.sqlite3 / clientStorage"]
        Recovery["Crash Recovery Store\nuserData/recovery-v1 (<=16 snapshots)"]
    end

    MCP <-->|"Local Socket + ephemeral token"| AutoBridge
    AutoBridge <-->|"IPC routing (method allowlist)"| Auto
    HostPolicy -->|"Launch args + frozen preload policy"| RenderSched
    UI <-->|"Opaque capability handles IPC"| Dialogs
    Dialogs <-->|"JSON-Lines stdio"| Backend
    RenderSched -.->|"opt-in probe / native render IPC"| NativeBridge
    NativeBridge <-->|"FRB1 / FRS1 SHM"| GPU
    NativeBridge -.->|"FUTUREOX_NATIVE_NAPI=1"| Napi
    HostPolicy --> Probe
    Main <--> Agent
    PluginProc <-->|"SHA-256 policy check + process protocol"| NativeCli
    Backend <--> FD
    Backend <--> SQLite
    Backend <--> Recovery
```

### 2.1 Mainline Module Map

Toolchain baseline: Rust `1.99.1` (see [rust-toolchain.toml](../rust-toolchain.toml)), `wasm-bindgen-cli 0.2.130`, Bun `1.5.0` (see [.bun-version](../.bun-version)), Node `26+`, Electron `44.7.0`.

#### Frontend & Local Automation Packages (`frontend/`)

| Package Path | Responsibilities & Boundaries |
| --- | --- |
| `frontend/design-client` | Shared React UI, tool state machines, automation transaction engine (`src/automation/`), QuickJS plugin runtime (`src/plugins/`), canvas scheduler and WebGPU/CPU workers (`src/kernel/`); core runtime code has zero Node/Electron imports. |
| `frontend/design-desktop` | Electron main process, frozen preload capability bridge, host policy (refresh rate / GPU working budget / cold-start backoff / memory cleanup), native file authorization, Rust sidecar lifecycle, local MCP socket bridge, isolated plugin windows, and packaging scripts. |
| `frontend/design-mcp` | Local MCP protocol adapter (stdio / loopback HTTP) exposing `design_*` and controlled compatibility facades, forwarding to main-process `automation-bridge.mjs` without maintaining a second document model or evaluating plugin code. |

#### Rust Workspace Crates (`design-studio/Cargo.toml`, 19 crates)

| Layer | Crate | Responsibilities & Safety Properties |
| --- | --- | --- |
| **Foundation & Acceleration** | `design-foundation` | Canonical error codes (`error_codes.rs`), core math, RGBA8 sampling primitives, cancellation tokens, and memory ledgers. |
| | `design-native-accel` | C11 byte scanning and hardware SHA-1/256, C++17 SIMD pixel/color/GPU-buffer diff kernels, cross-platform mmap frame slots, CoreText/DirectWrite glyph outline bridges; every kernel has a Rust/WASM scalar oracle. |
| | `design-noise` | Deterministic compressed numerical LUTs, clip weight tables, and Gabor displacement fields. |
| **Core Engine** | `design-geometry` | 2D vector paths, rational curves, Boolean operations, snapping, smart guides, and tile/zoom planning. |
| | `design-color` | Extended linear / Display-P3 / HDR color spaces, ICC/cICP decoding, premultiplied compositing, gradients, mipmaps, and certified filters (audited vendored `vendor/moxcms`). |
| | `design-raster` | CPU scanline coverage, analytic span programs, raster masks, and drag phase performance counters. |
| | `design-text` | Pure-Rust font model, OpenType/AAT shaping (`harfrust`/`skrifa`), and unhinted glyph outline measurement. |
| | `splash-glyph` | Bundled FreeType grayscale glyph rasterization (aligned with Poppler Splash load flags). |
| | `design-runtime` | Host-owned capacity admission, streaming large-JSON indexing, bounded render telemetry, native worker pools, and FFmpeg video encoding bridge. |
| | `design-formats` | Bounded Sketch archives and history, FIG Kiwi streams, and PDF object parsing (decoupled from scene and renderers). |
| | `design-gpu-packet` | Shared v7 GPU scene packet DTOs and the **single editable WGSL shader source** (`shaders/`), `#![forbid(unsafe_code)]`. |
| | `design-model` | Document schema, paged node storage, and hot-path SoA projections, `#![forbid(unsafe_code)]`. |
| **Kernel & Rendering** | `design-kernel` | Single editing kernel: document model, auto layout, undo history, format interoperability, scene graph, WASM exports, and exact CPU reference rendering, `#![forbid(unsafe_code)]`. |
| | `design-gpu` | Native `wgpu` (Metal / DX12 / Vulkan) and CPU tiled rendering binary `design-render`; production binary does not link `tokio`, `#![forbid(unsafe_code)]`. |
| **Host & Cross-Platform** | `design-desktop-backend` | Local file sessions, SQLite catalog and workspace revisions, atomic saves, crash recovery, and plugin storage sidecar, `#![forbid(unsafe_code)]`. |
| | `design-native-napi` | Optional opt-in in-process Node-API v8 kernel bridge (`FUTUREOX_NATIVE_NAPI=1`), eliminating stdio framing and subprocess hops; panics are caught with `catch_unwind` and returned as structured errors. |
| | `design-agent` | Standalone local Tokio agent core for page generation, detail editing routing, and tool protocol adaptation. |
| | `design-display-probe` | Trusted host display capability probe (Windows advanced color, SDR white level, and ICC digest). |
| | `design-mobile-ffi` | Zero-JSON C ABI mobile host bridge (Apple Swift + IOSurface, Android Kotlin + C++17 JNI/NDK). |

#### Local Development & Verification Tools (`tools/`)

- `tools/fastscan` (Go): Content-Defined Chunking and local fingerprinting/CAS acceleration tool.
- `tools/rendercheck` (Go): Local render inspection and comparison tool (CI runs `go vet` and `go test -race` on both Go tools).
- `tools/canvas-frame-meter`, `tools/desktop-render-ab`, `tools/architecture-probes`, `tools/webgpu-compare`: Frame-interval capture, alternating A/B performance matrices, micro-benchmarks, and WebGPU comparison harnesses.

---

## 3. Four Core Data Flows

### 3.1 Data Flow 1: Editing Transactions, History, and Local Persistence

All mutating entry points (pointer/keyboard interaction, Inspector inputs, AI Agent, QuickJS plugins, external MCP clients) **converge onto one shared editing transaction channel**, preserving document invariants, undo granularity, and persistence consistency.

```mermaid
sequenceDiagram
    participant Caller as UI / Plugin / MCP / Agent
    participant Auto as automation/ Transaction Router
    participant Editor as Editor.change & WASM Kernel
    participant Host as Electron Main (Grants / Hash Check)
    participant Backend as design-desktop-backend (Rust)
    participant FS as Local Disk (.fd / SQLite / recovery-v1)

    Caller->>Auto: Structured operation request (with expectedRevision)
    Auto->>Auto: Allowlist validation / reject unknown fields / permission intersection
    Auto->>Editor: Atomic transaction commit (batch.apply / Editor.change)
    Editor->>Editor: Rust model validation -> layout resolve -> SoA projection -> single undo step
    Editor-->>Caller: Return new revision and affected scope

    Note over Editor,FS: Explicit save or recovery snapshot (async chunked, never blocks interactive frames)
    Editor->>Host: Save request (opaque file handle + last observed content hash)
    Host->>Backend: stdio JSON-Lines (<=64 MiB frame; 1 MiB ordered chunks for large docs; <=8 in flight)
    Backend->>FS: Verify target disk hash against external edits -> same-dir temp file fsync -> atomic replace
    Backend->>FS: Update SQLite catalog metadata / write recovery-v1 (<=16 snapshot quota)
    Backend-->>Host: Return new content hash and durability receipt
    Host-->>Editor: Clear dirty state only after confirmed persistence
```

Key hard constraints:
- **Single-source semantics**: UI, MCP, and plugins never construct a second node model or mutate raw document JSON directly; canonical error codes are maintained in `design-studio/crates/design-foundation/src/error_codes.rs` and `frontend/design-client/src/kernel/error-codes.ts`.
- **Concurrency & optimistic locking**: Saves carry the last observed on-disk hash and reject silent overwrites of external modifications; if damaged snapshots coexist with usable snapshots in `recovery-v1`, the host warns and preserves them rather than silently deleting them.
- **Opaque capability boundary**: `catalog-v1.sqlite3` stores only bounded workspace catalog metadata (up to 32 roots / 512 files per root / 2,048 visited entries per scan), never document payloads and never persistent filesystem grants across restarts—each new process re-authorizes directories via native OS pickers.

---

### 3.2 Data Flow 2: Canvas Rendering, Frame Pacing, and Exact Export

The rendering pipeline strictly separates the **interactive display path** from **exact export/readback paths**, and keeps four timing metrics distinct.

```mermaid
flowchart LR
    HostPol["Host Policy Injection\n--desktop-display-frequency (Hz)\nCORE_GPU_WORKING_BUDGET_MIB\nCORE_GPU_PREFERENCE"] --> Sched

    Scene["WASM design-kernel\nDocument state + dirty regions + tile planning"] --> Sched["Render Scheduler\nProgressiveSurface.tsx\ntile-scheduler.ts\nnavigation-refinement.ts\ngpu/raster-queue-pacer.ts"]

    Sched -->|"Normal interactive display (default)"| WebGPU["WebGPU Worker\nv7 GPU scene packet + shared WGSL\nLocal WebGPU resident presentation"]
    Sched -->|"--core-cpu-only / fallback / Windows cold-start first frame"| CPU["Exact CPU Tile Worker\nSame software reference as export"]
    Sched -.->|"opt-in probe / native render IPC"| NativeGPU["design-render --serve\nMetal / DX12(FXC|DXC) / Vulkan / CPU Tiled\nFRB1 (<=48 MiB) or FRS1 SHM"]
    Sched -.->|"opt-in FUTUREOX_NATIVE_NAPI=1"| NapiPath["design-native-napi\nIn-process Node-API v8 zero-hop bridge"]

    Scene -->|"PNG / SVG / PDF / HDR / Readback"| Exact["Exact Export & Software Reference Path\n(Unaffected by interactive budgets or cold-start timeouts)"]
```

Key pacing & pipeline constraints:
1. **Host-refresh-driven tile budget**: Main process reads the display refresh rate hosting the window via `screen.getDisplayMatching(...)` and pushes live updates over `design-desktop:display-frequency`. The renderer derives $\min(16\text{ ms},\ 1000/\text{Hz})$ per frame (16 ms at 60 Hz, ~8.33 ms at 120 Hz), with navigation refinement clamped to `[4, 16] ms`. `CORE_TILE_FRAME_BUDGET_MS` (1–34 ms) pins the budget for A/B testing.
2. **Single editable WGSL shader source**: `design-studio/crates/design-gpu-packet/shaders/` is the single editable shader source. GLSL ES 3.00 for WebGL2 fallback is generated by constrained Python scripts verified via `--check`; Metal MSL, DX12 HLSL, and Vulkan SPIR-V are validated via `naga` in tests.
3. **Seamless Windows cold-start handoff**: Windows GPU launches enable `CORE_GPU_COLD_START_PROGRAMS=auto` (specialized shader entry points) and `CORE_GPU_COLD_START_REFERENCE=auto` (showing the exact CPU first frame while Dawn/DXC compiles asynchronously in the background, handing off seamlessly once the first exact GPU frame is ready, and draining retired workers with `quiesce` so Chromium's compositor thread does not stall).
4. **Native sidecar frame wire protocols**:
   - `FRB1` (default): 4-byte magic `"FRB1"` + 4-byte LE metadata length (<=64 KiB) + 4-byte LE pixel length (<=48 MiB) + UTF-8 JSON metadata + raw RGBA8 pixels, validating matching `session` and strictly increasing `id`.
   - `FRS1` (opt-in `CORE_FRAME_TRANSPORT=shm`): Host preallocates a 48 MiB `frame.rgba` slot; `design-render` writes pixels at offset 0 and sends only a 12-byte `FRS1` header plus metadata over stdout, avoiding pixel pipe copies.
5. **Four distinct timing metrics (never conflated; see `frame-measurements.ts`)**:
   - **UI rAF callback interval**: Main-thread `requestAnimationFrame` cadence; not equivalent to physical display refresh or actual redraw rate.
   - **Worker queue submission rate**: Rate at which render jobs are dispatched to GPU/CPU workers.
   - **Input-to-submit / changed-camera submit latency**: Elapsed time from input arrival to dispatching a new camera frame.
   - **Release-to-exact latency**: Elapsed time from drag/zoom pointer-up to presenting the final native-density exact frame.

---

### 3.3 Data Flow 3: File Import, Format Interoperability, and Safety Admission

```mermaid
flowchart LR
    Picker["Electron Native Picker\nshowOpenDialog / showSaveDialog\n(Only the host holds real absolute paths)"] --> Cap["Host Capacity & Protocol Admission\ndocument-capacity.mjs\nkernel-admission.mjs"]
    Cap --> Parse["Rust Format Parsing & Validation\ndesign-formats + design-kernel\n.fd / .fig (Kiwi) / .sketch (ZIP) / .svg / .pdf"]
    Parse --> Guards["Fail-Closed Boundary Guards\nFinite numbers / hierarchy cycles / SVG <use> cycles\nZip-bomb & decompressed byte caps"]
    Guards -->|"Valid"| Copy["Produce Independent Local Working Copy\nSource file stays read-only and untouched"]
    Guards -->|"Out of bounds or corrupt"| Reject["Reject with Structured Error Code\nActive canvas and unsaved state stay clean"]
```

- **Open vs. import separation**: Opening native `.fd` binds a file session directly; importing `.fig`, `.sketch`, `.svg`, `.svgz`, or `.pdf` produces an independent local working copy while keeping the source file untouched.
- **Zero arbitrary filesystem access in renderer**: Blob exports enforce originating-window verification, an extension allowlist, a native Save dialog, and a 64 MiB cap; remote downloads and subframe navigation are denied.

---

### 3.4 Data Flow 4: Plugin Sandboxes & Local MCP Isolation

```mermaid
flowchart TB
    subgraph JSPlugin["Figma / Sketch-Style JS Plugins"]
        Manifest["manifest.json Validation\n(api 1.0.0 / path escape rejection / <=16 UI pages <=512 KiB)"]
        QJS["QuickJS Sandbox\n(Fixed host op set, no unsafe-eval)"]
        UIWin["Isolated Plugin UI Window\nconnect-src 'none' / nodeIntegration off"]
        NetBroker["plugin-ui-network.mjs\nPublic IPv4 HTTPS broker\nBlocks private IPs / redirects / credentials\n<=32 reqs/window, <=4 concurrent, <=1 MiB/response"]
        Manifest --> QJS
        QJS <-->|"postMessage"| UIWin
        UIWin -->|"Explicit fetch()"| NetBroker
    end

    subgraph NativePlugin["Native CLI Plugins (futureox.native-plugin@1)"]
        Policy["Host Policy Verification\nSHA-256 / optional Ed25519 / permission intersection / optional OS sandbox wrapper"]
        Proc["Isolated Native Subprocess (Swift / Rust / C++ / Go / C#)\nProtocol v1 (one-shot) or v2 (bidirectional host RPC)"]
        Policy --> Proc
    end

    subgraph LocalMCP["Local MCP Automation (frontend/design-mcp)"]
        McpClient["External AI Clients (stdio / Loopback HTTP)"]
        Socket["automation-bridge.mjs\nLocal socket + per-session token\n<=4 connections / <=8 concurrent / 8-32 MiB frames"]
        Grant["Scoped Permission Grants\nDocument RO vs RW / workspace library / app prefs confirmed separately\nRevocation disconnects immediately and invalidates cached resources"]
        McpClient <--> Socket
        Socket --> Grant
    end

    SharedTx["Shared Automation Transaction Layer + Editor.change\n(Single undo step / atomic failure rollback)"]
    SQLiteStore["Local SQLite\nplugin clientStorage"]

    QJS --> SharedTx
    QJS <--> SQLiteStore
    Proc --> SharedTx
    Grant --> SharedTx
```

Detailed protocol contracts and boundaries:
- Plugin compatibility matrix: [PLUGIN_SUPPORT_MATRIX_20261220.md](PLUGIN_SUPPORT_MATRIX_20261220.md)
- Figma plugin host v1 contract: [FIGMA_PLUGIN_HOST_V1.md](FIGMA_PLUGIN_HOST_V1.md)
- Native CLI plugin ABI v1/v2: [NATIVE_PLUGIN_ABI_20261220.md](NATIVE_PLUGIN_ABI_20261220.md)
- Local MCP setup & revocation: [ELECTRON_LOCAL_MCP.md](ELECTRON_LOCAL_MCP.md) · [FIGMA_MCP_FACADE.md](FIGMA_MCP_FACADE.md)

---

## 4. Key Contracts & Executable Sources of Truth

| Topic | Authoritative File / Command |
| --- | --- |
| Repo boundaries, Electron hygiene, Markdown links & skill frontmatter | `node scripts/check-repo-contracts.mjs` |
| Code debt ratchets & 3000-line file budgets | `node scripts/check-ratchets.mjs` + `scripts/ratchet-baseline.json` |
| Render flag polarity & default-off experiments | `frontend/design-client/src/kernel/render-flag-policy.ts` |
| Automation / MCP operation coverage manifest | `frontend/design-client/src/automation/operation-coverage.ts` |
| Canonical error code registries | `design-studio/crates/design-foundation/src/error_codes.rs` · `frontend/design-client/src/kernel/error-codes.ts` |
| Standardized 7-stage acceptance & OS matrix | `node scripts/run-acceptance.mjs --dry-run` · `node scripts/run-platform-matrix.mjs --dry-run` |
