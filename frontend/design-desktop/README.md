# Futureox Design desktop

Electron hosts the shared React editor and Rust/WASM kernel. The native backend owns local file authorization boundaries, validation, atomic writes, recovery, SQLite workspace revisions and the project directory catalog. This desktop app is strictly pure-local and offline—cloud collaboration and Web backend services live in the separate `futureox-design-web` repository (`AGENTS.md` Rule 1).

Open `.fd` for the native editable document. The file menu opens native `.fd` and JSON documents. Its import entry accepts Sketch, FIG, SVG, SVGZ, and PDF files and reports format-specific results. The original remains available while edits persist to an independent working copy. For product steps and platform responsibilities, see the [desktop guide](../../docs/USAGE.md) and [language boundaries](../../docs/LANGUAGE_BOUNDARIES.md).

## Develop and test

Prerequisites: the repository's Rust toolchain and `wasm32-unknown-unknown` target,
`wasm-bindgen-cli` **0.2.130**, Bun **1.5.0** (pinned in `.bun-version`), Node **26+**, and supported OS display libraries.
Electron is pinned to **44.7.0** and the official packager to **20.3.0**.

Each package owns its lockfile. From `frontend/`:

```sh
(cd design-client && bun install --frozen-lockfile)
cd design-desktop
bun install --frozen-lockfile
bun run dev
```

Windows (PowerShell), from the repository root:

```powershell
Push-Location frontend/design-client; bun install --frozen-lockfile; Pop-Location
Set-Location frontend/design-desktop
bun install --frozen-lockfile
bun run dev
```

`bun run dev` builds the renderer with `node scripts/build.mjs --fast`. The build
spawns tools as an argv array, so a checkout under a path containing spaces,
`&`, `^`, or `%` works without shell quoting. If `BUN_EXECUTABLE` names a
`.cmd` shim with no `.exe` beside it, arguments containing `%` are rejected
explicitly instead of being expanded by `cmd.exe`.

`install:runtime` runs Electron's official checked binary installer (the pinned package
provides `install.js`; a dependency-only install is not evidence the binary exists).
`dev` installs the pinned Electron runtime, rebuilds the WASM kernel, typechecks React, builds the renderer and native programs, and starts Electron. It serves the bundled files through `design-app://app/`. For existing build caches, set `CARGO_TARGET_DIR` before building;
`WASM_BINDGEN` may point to the exact installed binding-generator executable.

Native builds default to `release` (Thin LTO and one codegen unit). `bun run dev` passes
`--fast` instead, which selects the `desktop-dev` Cargo profile (opt-level 1, no LTO,
16 codegen units, incremental): much faster compiles at adequate runtime speed for daily
editing. Use `node scripts/build.mjs --debug` explicitly for a debug native build, and
`--release` for anything you package. The backend, GPU utility, and design agent
are built in one Cargo invocation. The agent is installed at
`dist/bin/futureox-design-agent` and the host loads that file (`resources/bin`
when packaged). `DESIGN_AGENT_BIN` still overrides it. Generated WASM remains a
release build.

```sh
bun run clean          # remove stale dist/, release/, and test-results/ inside the repo (--dry-run / --kernel / --cargo / --all)
bun run build:host
bun run test
bun run install:runtime
node scripts/build.mjs --fast
bun run test:smoke
# Start a normal editing session after the build
bun run start
```

Windows equivalents (`npm run` works the same; the scripts are Node, not shell):

```powershell
npm run build:host
npm run test
npm run install:runtime
node scripts/build.mjs --fast
npm run test:smoke
npm run start
# All desktop host suites, including packaged MCP and native plugin tests
npm run test:windows-ci
# Also exercise the current SQLite backend, native preparation and WASM bindings
npm run test:windows-integration
# Hardware acceptance on a Windows x64 desktop with Vulkan and Windows SDK DXC
npm run test:windows-render
```

`test:windows-ci` runs every `test/*.test.mjs` file. It requires the locked
desktop and client dependencies, current WASM bindings, a built design agent,
and the Windows .NET Framework 4 C# compiler for the native plugin fixtures.
Tests report individual skips. The packaged MCP test uses the verified Electron
ZIP from the local cache or downloads it through Electron Packager.

`test:windows-integration` refreshes and checks the desktop build before running
the same suites with the built agent, SQLite backend, and design-prepare. It also
compares native preparation against the current WASM bindings. Repository Sketch
fixtures require materialized Git LFS files.

`test:windows-render` refreshes the desktop build, runs the native checks below,
checks Windows appearance, then runs both isolated Electron profiles with byte-box
readback. To repeat just the native checks on a current build, use
`npm run test:windows-native-gpu`. It compares CPU, DX12/FXC, Vulkan, DX12/DXC and auto
PNG and RGBA bytes for a solid fill, linear gradient and glass with texture.
It verifies physical adapters, the automatic backend and the loaded SDK compiler.
On a machine with a verified matching Vulkan PCI device, set
`FUTUREOX_TEST_REQUIRE_AUTO_VULKAN=1` to catch a return to DX12 in auto mode.
This test setting is stripped from the renderer environment. Each fresh process
has a 1536 MiB working-set limit and a 60 s wall-clock limit (180 s for glass
with texture). The OS graphics driver may reuse its shader cache.

For Windows byte-renderer changes, run
`node scripts/check-windows-native-gpu.mjs --byte-glass` from this directory.
It adds a 48 × 48 fractional glass lens over a three-stop gradient to all five
backends. The four-plane byte resolve has its own 180 s process deadline and
must match both CPU outputs byte for byte. Run separately with
`FUTUREOX_TEST_GPU_PREFERENCE=discrete` and `integrated` on dual-GPU hosts.
The same preference works with `node scripts/check-render-backends.mjs --windows-interaction`.
On a mixed-vendor machine set `FUTUREOX_TEST_GPU_VENDOR` to the expected WebGPU
vendor for that run. The test checks the active canvas label and the adapter.
A vendor alone cannot distinguish two GPUs from the same manufacturer.

The Windows Electron pass also runs `--check-windows-samplers`. It builds
the managed material, point and index samplers in both orders on separate
hardware devices and compares all RGBA32F words for integer and fractional
coordinates, including taps outside the image. An integer sample must agree
with the input texture. A fourth probe covers 20 blend modes and the
transparent source and destination boundaries. The two orders check 68 cases
(17,408 float words). A separate Windows backdrop comparison checks the
normal and dynamic blend entries in both orders over 64 cases (16,384 float
words), varying fractional origins, clipping, opacity, backdrop base and squared
coverage. Probe build times include driver cache effects.

For the optional Windows interaction benchmark, obtain the full LFS fixture
`117.sketch`, build the desktop and run the following command from this directory
at least three times with other workloads idle.

```sh
node scripts/check-render-backends.mjs --windows-interaction
```

Each run uses a fresh profile. Report median time from file selection to
the first visible exact CPU or GPU picture, then to a validated native-density
GPU frame. The 30-step Space-drag reports input and post-release catch-up
separately. Measurements use DOM state. They exclude application launch and
do not measure monitor refresh or physical frame presentation. Driver caches
can survive between runs. Keep the separate CPU and GPU acceptance checks.

Test nested child moves separately from panning. From this directory run

```sh
node test/check-windows-child-drag.mjs
node test/check-windows-child-drag.mjs --figma
node test/check-windows-child-drag.mjs --cpu-only
node test/check-windows-child-drag.mjs --cpu-only --figma
node test/check-windows-child-drag.mjs --full
node test/check-windows-child-drag.mjs --full --figma
```

The first two commands select the nested ellipse in `117.sketch` through the layer tree
in an isolated Windows profile. They compare content at two held positions,
verify that the same layer translated without resizing, undo and check the
restored GPU pixels. A GPU-first launch skips the CPU interval. The durations
include test input and readback, so they are unsuitable for FPS estimates.

The `--cpu-only` runs require the host CPU policy, two held CPU samples,
a full-density changed frame on release and byte-identical pixels on undo.
The separate `--full` runs require hardware WebGPU. They zoom to each of five
children with Shift+2, move, rotate, move again and undo three times. The
checks cover hierarchy, effects, transforms, camera and restored content.
For the nested ellipse, each release must change the exact content pixels.
Each undo must reproduce the matching intermediate frame, including the
rotated pose. Release times include waiting for the exact frame.

A visible Windows CPU reference owns moves during WebGPU startup, on
CPU-only launches and after an exact CPU fallback commits.
It coalesces pending positions, rendering up to 480,000 pixels per temporary
move preview. These frames cannot establish exact readiness. During startup
the GPU keeps preparing the last complete page. Release, cancellation or a changed camera
invalidates the move samples and the ordinary full-resolution request resumes.
Once WebGPU takes over, Windows can prepare one capture for a selected nested
group or blur layer on a settled viewport of at most 4,194,304 device pixels.

The Windows shell uses a single opaque background for the Sketch sidebars
at desktop widths and the Figma floating toolbar. Dialogs keep a dimming
layer without blurring the entire window. Forced colors retain system styling.

Run the same FIG fixture in two isolated Electron profiles from this directory.
The first launch uses `--core-cpu-only` and requires a nonempty CPU bitmap.
The second requires native-density GPU presentation and a hardware WebGPU
adapter. Both verify the host policy and reject automatic fallback.

```sh
node scripts/check-render-backends.mjs
```

Run `node scripts/check-windows-appearance.mjs` on Windows to verify Home
contrast in light and dark mode, dark file menus, settings, export dialogs,
color pickers and drawing tools in both layouts, and clearance between the CPU
status and help button at five window widths.

The smoke test starts with its own hidden window and the normal Chromium sandbox. It opens a new design from Home, waits for a completed WASM-backed CPU canvas frame, checks the preload API and Rust health, and prints the frame result. The test wrapper removes the isolated profile and screenshot when it exits. Host unit tests exercise the package's Node paths. Run packaged GUI and GPU checks separately. [Local test commands](../../testing/README.md) · Package acceptance

### Optional GPU working-set ceiling

For an existing build, launch from the repository's `frontend/design-desktop` directory:

```sh
CORE_GPU_WORKING_BUDGET_MIB=4096 npm start
```

This host-only setting accepts a decimal integer from 256 through 4096 MiB.
Omitting it or setting it to `auto` selects 2048 MiB on Apple silicon Macs
with at least 16 GiB of unified memory and 4 GiB available at startup. The
other configurations use the 1024 MiB WebGPU default. An explicit value
takes precedence. Invalid values fail with a clear launch error. Documents,
renderer settings and MCP cannot set this option.

4096 MiB is an optional **4 GiB admission ceiling**, not a preallocation or a cap on
the application's total GPU/process memory. It changes no single-texture/buffer
device limit or separate cache budget. Actual allocation, memory-pressure handling
and device failure still follow the existing renderer rules. The main process
validates the value and forwards a frozen optional preload policy field; there is
no additional settings UI.

### Optional GPU adapter choice

On Windows, Chromium ignores a page's WebGPU `powerPreference`: the canvas device
follows whichever adapter the GPU process selected at launch. Hybrid laptops
usually select the integrated adapter. The host can name one before the first
window:

```sh
CORE_GPU_PREFERENCE=discrete npm start
```

`auto` (the default) keeps Chromium's own choice on every platform, `integrated`
passes `--force_low_power_gpu` and `discrete` passes `--force_high_performance_gpu`.
Invalid values fail with a clear launch error. A strict `--core-cpu-only` launch
adds no GPU switch. The setting is host-only: documents, renderer settings and
MCP cannot select an adapter. The renderer's canvas `requestAdapter` calls follow
the same choice: `discrete` requests `powerPreference: 'high-performance'`,
`integrated` requests `powerPreference: 'low-power'`, and `auto` sends no
preference at all, so the render worker and the display presenter stay on the
same adapter.

The choice is a trade-off, not an upgrade. A discrete adapter draws more
power, and in the measured runs it compiled this product's first canvas program
more slowly than the integrated adapter (155 s against 74–102 s on a cold
program cache), which delays the first GPU-backed frame further. Measure both
on the target hardware before setting it.

### Windows architecture support

The Windows product is verified on x64 only:

- **win32-x64** — supported, built and accepted on hardware.
- **win32-arm64** — the build chain is available but no arm64 machine has
  accepted it. `node scripts/build.mjs --release --target aarch64-pc-windows-msvc`
  (or `CARGO_BUILD_TARGET`) passes the triple to cargo, stages
  `target/aarch64-pc-windows-msvc/release/`, and records the target in
  `build-manifest.json`; the package, release record, and installer then name
  `win32-arm64`. Staged Windows binaries are PE-checked against the target
  architecture, so a stale x64 binary cannot be labelled arm64.
- **i686 (32-bit Windows)** — native components only. Install the MSVC x86
  tools and `rustup target add i686-pc-windows-msvc`, then build with
  `--target i686-pc-windows-msvc` and a separate `--out-dir=...`. The kernel
  uses serde JSON on this target. The [optional C and C# pixel library](../../design-studio/crates/design-native-accel/windows/README.md)
  also supports Win32. [Electron 44 dropped Windows ia32 binaries](https://www.electronjs.org/docs/latest/breaking-changes/).
  There is no x86 desktop installer or bundled x86 FFmpeg.

Motion video export needs the vendored FFmpeg, which exists only for win32-x64,
so an arm64 or x86 sidecar has no video export; the build prints that and
continues.

### Windows first-frame cold-start budget

Two different render paths compile shaders on Windows, and they do not share a
compiler:

- The **Rust native render loop** (`design-render`, including `--serve`) in
  Windows `--backend auto` mode ranks DX12 devices using the host GPU preference.
  It tries Vulkan first when exactly one Vulkan adapter matches the selected
  physical GPU by PCI address, vendor, device and GPU class. This avoids long FXC
  compilation of glass and texture shaders. Ambiguous or missing matches keep
  DX12. A Vulkan initialization error retries DX12 within the original startup
  timeout. The timeout and automatic CPU fallback policy still apply.
  Explicit backend choices and native library clients keep their existing paths.

  On Windows, byte solid, source-over and four-target sample batches compile
  on first use under the same frame budget as other lazy pipelines. A float
  frame can avoid all three. The per-mode WGSL sent to wgpu retains every
  reachable helper for the vertex, fragment and four-plane entries. If the
  built-in module cannot be indexed, the renderer keeps the full per-mode
  shader. The [Direct3D 12 pipeline cache](https://learn.microsoft.com/en-us/windows/win32/direct3d12/pipeline-state-cache)
  and OS driver state can affect a fresh process. Compare the first observed
  run separately from repeated process launches.

  DX12 defaults to **FXC**. Setting `FUTUREOX_DX12_COMPILER` keeps the DX12
  preference in auto mode, including when explicitly set to `fxc`.
  The host can select a compiler at launch with
  `FUTUREOX_DX12_COMPILER` (case-insensitive, outer whitespace ignored):
  `fxc` (default), `auto` (`wgpu`'s automatic choice), `dxc` (loads
  `dxcompiler.dll` beside the process), `dxc:<path>` (a named
  `dxcompiler.dll`; the path is preserved after the colon), and `static-dxc` or
  `static`. Static DXC is honoured only when the sidecar was built with the
  `static-dxc` cargo feature; otherwise the value falls back to FXC. An empty
  `dxc:` path or any unknown value also falls back to FXC. The main process
  forwards `FUTUREOX_DX12_COMPILER` to `design-render` only when it is set in
  the trusted host environment.

  Static DXC is an opt-in build feature for Windows x86_64 MSVC builds only
  (`x86_64-pc-windows-msvc`). Setting `FUTUREOX_DX12_STATIC_DXC=1` while
  running `scripts/build.mjs` adds `futureox-design-gpu/static-dxc` to the
  cargo features on that target (it downloads and links DXC at build time;
  leave it unset for ordinary builds). Other targets and non-`1` values ignore
  the switch and keep FXC. The feature list is recorded in
  `build-manifest.json`, so `--if-stale` rebuilds when the opt-in changes. Then
  launch with the runtime selector:

  ```powershell
  $env:FUTUREOX_DX12_STATIC_DXC = '1'
  node scripts/build.mjs --release
  Remove-Item Env:FUTUREOX_DX12_STATIC_DXC
  $env:FUTUREOX_DX12_COMPILER = 'static'
  npm start
  ```

  Only the exact value `1` enables the build feature; any other value keeps the
  default FXC build.
- The **browser canvas** (WebGPU in Chromium) never uses this switch: Chromium's
  Dawn stack translates WGSL through Tint to HLSL and compiles it with its own
  DX compiler and the display driver.

Two further Rust-side switches are diagnostics/throughput opt-ins and stay off by
default. `FUTUREOX_GPU_TIMESTAMPS=1` requests timestamp queries when the adapter
supports them and prints one bounded `gpu_timings encode_us=… copy_us=… readback_us=…`
line; without support it logs `gpu_timings unavailable=adapter` once.
`FUTUREOX_PIPELINED_READBACK=1` overlaps the next band's GPU copy with the current
band's CPU mapping when a frame needs multiple readback bands. Neither switch
changes returned pixels, and an unset value keeps the previous code path exactly.

The budget below is measured on the browser canvas path. On a cold program cache
the backend translator inlines every call before folding pipeline constants; on
the exact (non-display-math) compositor module that made one generic entry with
all blend modes cost 74–155 s in the measured runs, and several programs of the
first frame did not finish within eight minutes. The canvas worker is silent
while it waits, so the ordinary 30-second preview bound reset it and handed the
surface to the exact CPU canvas.
The result was a correct picture after a long blank wait, never a wrong one.

On Windows (`CORE_GPU_COLD_START_PROGRAMS=auto`, enabled on Windows GPU launches,
strictly disabled on macOS, Linux, and `--core-cpu-only` so Metal/Vulkan keep
their unrolled sampling shaders, native pipeline constants, and eager
first-frame `analyticSolidFragment` / `exactShadowOver` batching) the compositor
module also carries specialized entries, compacts the four-call `bsBilinear4` /
`exactShadowOver` expressions into single-call loops for DXC, and lets the first
displayed frame run ahead of `exactShadowOver` and `analyticSolidFragment`:

```sh
CORE_GPU_COLD_START_PROGRAMS=off npm start   # generic entries and eager first-frame batching on Windows
CORE_GPU_COLD_START_PROGRAMS=on npm start    # explicit enable on Windows GPU launches
```

Both Windows paths specialize the material sampler when the draw uses exact
floating-point sampling. The native renderer keeps distinct pipeline slots for
the general and exact texture and analytic glass cases. The WebGPU compositor
uses the managed flag pinned by `PaintBindings` to fold the same branch and the
point and index variants, including scalar coverage. Each variant retains the
four taps, coordinate computation and exact reduction. Byte draws keep their
original selection. Managed shading and compositing also omit branches
excluded by the same pinned flag. Channel blends and four-lane arithmetic
loop over the same scalar operations. The four non-separable blend modes
select their inputs before one shared luminosity adjustment. This limits expansion of unused code during translation
to HLSL. See Microsoft's [HLSL optimization guidance](https://learn.microsoft.com/en-us/windows/win32/direct3dhlsl/dx-graphics-hlsl-optimize)
and [pipeline state overview](https://learn.microsoft.com/en-us/windows/win32/direct3d12/managing-graphics-pipeline-state-in-direct3d-12).

On the Windows specialization path, each worker retains up to four compositor
transformations keyed by the full WGSL and ordered entry bindings, with a
combined limit of 2,097,152 source, signature and result characters.
[WebGPU shader modules](https://www.w3.org/TR/webgpu/#shader-module-creation)
and in-flight validation are shared only within one device, with up to four
sources of at most 524,288 characters each. Validation errors, rejection and
device loss invalidate the corresponding entries. Pipelines and layouts stay
with their driver. This cache is in memory and expires with the worker.

When the host selects an exact CPU picture during GPU preparation, this
reference surface has first use of the matching import worker. Otherwise
the progressive GPU surface keeps its usual claim on the worker. Ownership
is transferred only once for the matching navigation and document.

The desktop kernel loader reads each response once. For known lengths it
fills one contiguous buffer while passing admitted views to
[`WebAssembly.compileStreaming`](https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/JavaScript_interface/compileStreaming_static).
The same bytes support identity checks and buffered compilation if the streaming
compiler stops early. The 64 MiB Wasm ceiling applies to actual bytes even when
a header is absent or inaccurate. An aborted fetch cannot publish a module.

The Wasm shadow path uses [Rust wasm32 SIMD](https://doc.rust-lang.org/core/arch/wasm32/index.html)
when built with `simd128`. It checks four alpha values per iteration and
multiplies the four paint channels together for each pixel. Portable builds
keep the scalar path. Run `node design-studio/scripts/check-wasm-shadow.mjs`
from the repository root to compare both modules on strided rows and tails.

For every pipeline constant the driver binds (a compositor mode) and every
literal argument it passes, the module keeps a clone of the entry with the
decided branches removed, and the pipeline selects that clone. The generic
entries stay for the fallback. The module is validated once with the clones; a
backend that rejects them keeps the generic programs and their constants.
`VITE_DESIGN_SHADER_SPECIALIZATION=0` builds without the clones or loop
compaction.

On Windows the host therefore forwards a launch budget of 8000 ms. A preview whose
worker has announced that it is constructing GPU programs is reset at that budget
instead, and the same one-way exact CPU handoff follows. The first compiled
region, submitted work or tile proves the programs exist and restores the
ordinary 30-second bound, so a slow document never falls back merely because it
is large. Other platforms forward no budget unless one is named:

```sh
CORE_GPU_COLD_START_FALLBACK_MS=off npm start      # keep the ordinary 30 s bound
CORE_GPU_COLD_START_FALLBACK_MS=20000 npm start    # wait longer for a cold cache
```

The value accepts `auto`, `off` or a decimal integer from 1000 through 29000 ms,
below the ordinary bound. An explicit value, including `off`, wins on every
platform; invalid values fail with a clear launch error. The budget changes no
pixel: CPU fallback is the same exact renderer used for exports, and PNG, readback
and reference output do not pass through it. It shortens only the wait before the
first frame. It does not make the GPU finish compiling, and it never applies to
exports, native reference requests or a strict CPU launch.

On hosts with a cold-start launch policy, the reset that hands over to the CPU
canvas (or closes a surface while a worker is still building GPU programs) does
not immediately hard-`terminate()` a render worker that announced GPU program
construction. Instead it asks the worker to `quiesce`—wait until every
asynchronous pipeline build has settled and then close itself (bounded by a
180 s safety deadline, while holding its GPU permit until settled). Dropping a
`GPUDevice` with Dawn/DXC builds in flight stalls Chromium's GPU compositor
thread—which also presents CPU canvases—until those builds end; quiescing lets
the replacement exact CPU worker present immediately while the retired worker
drains in the background.

On Windows the exact CPU reference can keep the canvas visible while the
first GPU pipelines compile. A worker with asynchronous pipeline builds
pending for its current request reports progress every two seconds. The
client renews its silence timer only for fresh reports from a live preview.
This covers both device startup and later on-demand pipelines. The Windows
default with CPU reference enabled caps the extension at 120 seconds per
preview. Finishing or cancelling the preview removes its deadline. Stalled
workers still time out after the ordinary silence budget.

Set `CORE_GPU_COLD_START_HOLD_MS=off` to use the silence budget alone, or
provide a decimal integer from 1000 through 180000 ms. Invalid values fail
at startup. The host forwards no hold when the launch budget is off or on
a strict CPU launch.

For a Windows GPU launch, set `CORE_GPU_SHADER_CACHE_LIMITS=on` to opt into
Chromium's `AggressiveShaderCacheLimits` feature (doubling Chromium's GPU disk
cache limits from 6 MiB / 768 KiB per entry to 12 MiB / 1.5 MiB per entry so
larger compiled WebGPU shaders can be retained across restarts). `auto`, `off`,
and an unset value keep Chromium's normal cache policy on every platform, and
non-Windows or `--core-cpu-only` launches never modify Chromium's feature flags.
The setting applies before the first window and respects an explicit Chromium
`disable-features` entry.

### Windows: the CPU picture first, then the GPU

On Windows GPU launches the host enables
`CORE_GPU_COLD_START_REFERENCE=auto`, letting the exact CPU reference display
the document immediately while the first GPU programs compile, with the GPU
taking over seamlessly once its first exact frame is ready:

```sh
CORE_GPU_COLD_START_REFERENCE=off npm start   # GPU is the only display on Windows
CORE_GPU_COLD_START_REFERENCE=on npm start    # explicit enable on Windows GPU launches
```

The value accepts `auto` (enabled on Windows GPU launches), `on`, or `off`;
invalid values fail closed with a launch error on Windows. macOS, Linux, and
`--core-cpu-only` launches never enable or forward this flag.

- The reference is the exact CPU canvas a fallback uses. It shows a page until
  the GPU has presented that page; from then on the ordinary GPU display
  applies unchanged.
- The cold-start budget keeps its meaning: when it expires while the reference
  already displays the document, the fallback commits immediately with no blank
  flash and releases only the GPU surface. When the GPU presents first, the
  reference unmounts at once and late CPU frames cannot take the display back.
- Under the build hold a worker that keeps reporting programs in flight renews
  the budget, so the reference may display for most of the hold; the first GPU
  frame still ends it, and a build that outlives the hold commits the fallback.
- An HDR host whose reference and GPU displays require different capabilities
  for a color-managed document keeps the GPU as the only display.
- While the reference displays, its status label describes the canvas and the
  preparing GPU surface hides its duplicate status indicator.

### Refresh-rate-aware tile frame budget

The background tile fill scheduler paces off-screen rasterizations with a
per-frame time budget. The host owns this budget: the main process reads the
refresh rate of the display that hosts the placed editor window
(`screen.getDisplayMatching(placement.bounds)` at launch and
`screen.getDisplayMatching(window.getBounds())` live) and forwards it to the
preload as `--desktop-display-frequency=<Hz>` (a decimal from 1 to 1000 with
at most 3 fractional digits, e.g. `59.94` or `119.88`; OS float noise near a
whole Hz is normalized to that integer, and unknown or out-of-range values
are not forwarded). The renderer derives `min(16 ms, 1000/Hz)` from it, so a
60 Hz display keeps the exact 16 ms product default while 120 Hz paces to
~8.33 ms (119.88 Hz to ~8.34 ms). When the window moves to another display,
a display is added/removed or its metrics change, or the host resumes, the
host re-sends the validated frequency over the
`design-desktop:display-frequency` channel; the next fill uses it. Renderer
storage, documents and render requests can never set this budget, and a web
(non-Electron) host always keeps the 16 ms default.

For A/B measurement the derived value can be pinned at launch:

```sh
CORE_TILE_FRAME_BUDGET_MS=8 npm start    # pin 8 ms instead of the derivation
CORE_TILE_FRAME_BUDGET_MS=auto npm start # keep the refresh-rate derivation
```

The value accepts `auto` (or unset) or a decimal integer from 1 through 34 ms;
invalid values fail with a clear launch error. This is a measurement pin only:
it changes scheduling pace, never pixels, and exports, PNG, readback and
reference output do not pass through it.

Navigation refinement reuses the same host-reported frequency: the burst
budget for exact-screen-density tile turns is one display frame clamped to
[4, 16] ms, so a 144 Hz panel no longer runs a 16 ms burst across 2–3 of its
6.9 ms frames, and hosts that report no frequency keep the exact 16 ms
default. While `CORE_RENDER_DIAGNOSTICS` is on (the existing switch that owns
the frame measurements), a small fixed HUD in the lower-right corner shows the
software rAF cadence, the UI frame-interval P95 and the input-to-present P95;
those are bounded observation numbers, not the physical display rate, and
they carry no document or node identity. With the switch off the HUD renders
nothing and no extra sampling runs.

## Native render loop (design-render serve mode)

`bun run build` also compiles `futureox-design-gpu`'s `design-render` binary, stages it
at `dist/bin/design-render` with the CJK text font at `dist/fonts/NotoSansSC.ttf`
(copied from `../design-client/public/fonts/`), and packaging carries both as extra
resources (`resources/bin/`, `resources/fonts/`). The main process
(`src/native-render.mjs`, the `.mjs` port of the design-client
`kernel/electron/native-render-*` modules — the Electron main has no TS loader) spawns
it in `--serve` JSON-lines mode and exposes `native-render:load/frame/stats/stop` over
IPC; the preload surfaces them as `coreDesktop.nativeRender` plus
`coreDesktop.nativeRenderStats()` (latest E6 four-bucket GPU memory breakdown JSON, or
null before the first native frame). The backend is Metal on macOS and `auto`
elsewhere; `--core-cpu-only` forces the CPU tiled host. This is an opt-in diagnostic
probe (`localStorage forma-render-backend=native` or `VITE_DESIGN_NATIVE=1` runs
`window.__nativeRenderProbe()` from `kernel/native-render-session.ts`), not the ordinary
canvas presentation path. The SDR canvas uses Electron's local WebGPU device for
both raster work and resident presentation, retaining exact desktop arithmetic;
it does not send frame pixels through the sidecar. A missing utility binary is not fatal: the IPC handlers
report `{ ok: false }` and the editor stays on the worker path.

On Windows, the host can configure the request bound for one serve-mode command.

```sh
CORE_NATIVE_RENDER_TIMEOUT_MS=120000 npm start    # strict two-minute request bound
CORE_NATIVE_RENDER_TIMEOUT_MS=600000 npm start    # very slow cold program cache
```

The Windows default is 240000 ms to accommodate first-time native program
compilation. macOS and Linux use the fixed 120000 ms bound. On Windows the
value accepts `auto` or a decimal integer from 10000
through 600000 ms; an unset value or `auto` selects the default, and any other value
fails closed with a launch error instead of silently falling back. The bound applies
to every `native-render:load/frame/stats` request and only decides when the host
stops waiting and retires the sidecar. It changes no pixel and never relaxes an
export, readback or reference path.

### Native frame protocol

The desktop bridge and `design-render --serve` default to `frb1`. Send one JSON
line per command with a stable session (1–64 ASCII letters, digits or hyphens)
and an increasing positive safe integer `id`. Each reply starts with `FRB1`
and two little-endian u32 lengths for UTF-8 JSON metadata and raw RGBA8 pixels.
Metadata echoes the session and id. Control replies have no pixels. Frames
carry at most 48 MiB of pixels and 64 KiB of metadata.

For legacy JSON lines with Base64 pixels, set `CORE_NATIVE_RENDER_PROTOCOL=json`
in the desktop host or pass `--serve-protocol json` to the CLI. Unknown protocol
names fail at startup. Neither protocol changes the selected rendering backend.

### Experimental frame slot transport

Set `CORE_FRAME_TRANSPORT=shm` to move FRB1 pixel data from stdout to a
host-owned file. This experiment is off by default. The renderer uses safe
file I/O through the OS cache. Under legacy JSON the host ignores the setting
and warns once.

```sh
CORE_FRAME_TRANSPORT=shm npm start
```

For each spawn the host creates a `futureox-shm-*` directory under the OS temp
directory with a preallocated 48 MiB `frame.rgba` and passes `--frame-shm <path>`.
The renderer only opens that file (read/write, never create or truncate): a
missing, relative, non-regular or undersized slot is a startup error. A frame
reply is written to slot offset 0 before stdout carries a 12-byte `FRS1` header
(metadata length, pixel length) plus metadata; no pixels cross stdout. The host
reads through the same OS file cache, so no per-frame fsync is performed. `loaded`, `stats` and `error` replies keep the `FRB1` wire. The bridge
keeps exactly one request pending, so one serial slot is sufficient, and the
host removes the directory after the child exits (retrying on Windows).

This changes only the transport: pixels, encoding, export, readback and
reference paths are identical, and the default path creates no files.

Use `design-render --cpu-tiled` with `--backend auto` or `--backend cpu` to
select the CPU tile host before native GPU initialization. A batch render with
`--compare-cpu` requires a native GPU frame. On Windows, an `auto` comparison
returns the GPU initialization error when the adapter or its programs fail to
start. Ordinary `auto` retains the Windows CPU fallback.

Isolated shared-renderer checks can be built and opened without a remote debugger:

```sh
node scripts/build-render-checks.mjs /absolute/private/check-bundle
node node_modules/electron/cli.js . --desktop-isolated-profile \
  --desktop-render-check=interaction \
  --desktop-render-check-root=/absolute/private/check-bundle \
  --desktop-render-check-fixture=/absolute/private/sample.fd \
  '--desktop-render-check-query=continuous&dependent&glass&fixedPoses&midOracle&oracle&pixels'
```

Other entries are `zoom`, `alignment`, `seams`, `order`, `optical`, and `reference`.
The tool prints its private result directory. These pages have no ordinary editor
IPC authority. Test windows disable occlusion throttling, while normal window policy
is unchanged; counter-instrumented measurements are not input-to-photon or production
FPS. Serve the same bundle for Web checks with
`node ../design-client/scripts/serve-render-checks.mjs <bundle> <fixture> <private-output>`;
the server owns a loopback ephemeral port. Real import/edit/save journeys still use
the normal application and are recorded separately from these controlled scenes.

The explicit `--desktop-smoke` flag also works on a packaged executable. It always
uses a new temporary profile, enforces the CPU-only policy, records a completed
frame and screenshot, and exits its own test window. Ordinary launches do not
enable this mode.

For a manual native GUI journey on a development checkout, run
`./node_modules/.bin/electron . --desktop-gui-test` from this directory. The flag
creates a fresh temporary `userData` profile; add `--core-cpu-only` to test the
strict CPU path. Open a `.fd` file through the native picker, then press
`Cmd/Ctrl+Shift+9` to save `desktop-gui-test.png` in that isolated profile. The
test-only screenshot command appears only when this flag is passed, including
when validating a native development bundle. Ordinary starts omit it.
Run the manual command through `node ../../scripts/run-test.mjs --` to close owned processes and clear its profile when the command ends.

## CPU-only launch and local catalog

For an explicitly authorized CPU-only launch on a supported host, pass
`--core-cpu-only` to Electron (for example `electron . --core-cpu-only`). The plain
`start` script does not add that flag. Main applies the launch policy before ready,
disables hardware acceleration plus GPU/software-rasterizer paths, and pins the
policy through preload and the render worker. Local render preferences cannot
relax it. PNG export remains CPU-only. This source contract and pure policy tests
are not proof of a native launch; the 2026-10-09 cloud cohort ran no Electron,
browser or GPU-related checks, including software-GPU substitutes.

The Rust sidecar stores projects, selected roots and bounded direct-child file
metadata in `userData/catalog-v1.sqlite3`. It does not store document content or
restore filesystem authority from rows. Each process requires native directory
reselection; React receives opaque session handles and display metadata. The
catalog supports at most 32 registered roots, 512 files/root and 2,048 visited
entries/scan, and reports truncation. Host session grants are separately limited
to 16. Invalid/corrupt/future catalog databases are preserved; catalog calls fail
explicitly while ordinary file-dialog and recovery operations remain available.
See the [backend runtime/catalog contract](../../design-studio/crates/design-desktop-backend/README.md).

## Native development bundle

Build and verify the current host's unsigned development bundle:

```sh
bun run package:native
bun run verify:package
```

For an independent macOS local bundle, use a new tag each time:

```sh
node scripts/build.mjs --release
node scripts/package.mjs --local --build-tag=local-review
node scripts/verify-package.mjs --local --build-tag=local-review
```

The regular variant is under `release/` and the tagged local variant under `release/local/<build-tag>/`. Verification checks the package's JS, WASM and native identity and runs real-child file and SQLite cases. Keep the package and its verification files together while testing. The macOS packaged interaction check accepts the absolute executable path and an optional output directory:

```sh
bun run test:canvas-interaction --app=/absolute/tagged/Bundle.app/Contents/MacOS/futureox-desgin
```

Pass `--output=/absolute/new-directory` to retain the screenshots and results for review. The check keeps its Electron profile in disposable storage. The release documentation lists the separate target-platform and signing requirements. Historical macOS results are available in early desktop validation. Release package acceptance

### Windows package, installer, signature, and update feed

The Windows package uses the same build and packager and adds three
host-owned steps. None of them downloads a previous release, and none of them
claims a signature that was not verified:

```powershell
# 1. Optional FFmpeg: the binary is never committed. The pinned archive is
#    verified by SHA256 before extraction.
node scripts/ffmpeg-fetch.mjs --download

node scripts/build.mjs --release
node scripts/package.mjs --build-tag=local
# 2. Portable ZIP plus release-verification.json with digests computed here.
node scripts/release-windows-current.mjs --package-dir=release/local/futureox-design-win32-x64 --out-dir=release/current --version=0.1.0 --profile=release
# 3. Per-user NSIS installer (uninstall entry, .fd/.fig/.sketch associations,
#    AppUserModelID). Without makensis the artifact is script-only and says so.
node scripts/windows-installer.mjs --package-dir=release/local/futureox-design-win32-x64 --out-dir=release/current/installer
# 4. Authenticode. Without WINDOWS_CERT_PFX_BASE64/WINDOWS_CERT_SHA1 the report
#    is `unsigned`; with a certificate every executable is signed, timestamped,
#    and re-verified before the report is `signed`.
node scripts/windows-sign.mjs --root=release/local/futureox-design-win32-x64 --require-signed
# 5. Update feed metadata; the emitted configuration is disabled by default.
node scripts/windows-update-feed.mjs --zip=release/current/futureox-design-0.1.0-windows-x64.zip --out-dir=release/current --version=0.1.0
```

makensis writes the setup executable after step 4, so it is not covered by that
signature. Sign it separately with the same configuration; `--file` verifies the
result with `signtool verify /pa` and reports the digest it verified:

```powershell
node scripts/windows-sign.mjs --file=release/current/installer/futureox-design-setup-0.1.0-x64.exe --require-signed
```

The release workflow does exactly this after compiling the installer, and only
when a certificate is configured. The inventoried steps report the architecture:
`windows-installer.mjs --arch=arm64` names the installer for an arm64 tree, and
`release-windows-current.mjs --arch=arm64` writes `win32-arm64`.

The installer writes per-user data only (`$LOCALAPPDATA\Programs\Futureox Design`)
and registers `com.futureox.design` plus an uninstall entry under HKCU. It
advertises `.fd`, `.fig`, and `.sketch` through `OpenWithProgids`, so an existing
Figma or Sketch default is not taken over. `windows-update-feed.mjs` refuses a
plain-HTTP feed and requires an explicit `--enable --base-url=https://…` before
enabling; the shipped `update-config.json` is disabled. The runtime AUMID call
and update client are host concerns tracked separately.

If the official Electron ZIP is available locally, use `ELECTRON_ZIP_DIR` to name its directory. The package script matches `electron-v<version>-<platform>-<arch>.zip` to the pinned Electron checksum.

## Local file and security contract

- Main process dialogs select `.fd` destinations; the renderer receives opaque
  capabilities and file display names, never arbitrary filesystem access.
- Local files are checked against the Rust model. Document payloads are bounded to
  **a trusted startup memory allowance**, stdio frames to **64 MiB**, and pending RPC requests to eight. Larger admitted documents use ordered 1 MiB multipart chunks, not larger frames. See document capacity.
- Saving uses the last observed hash and rejects external changes. Save As obtains a
  new destination baseline; when adding an extension changes the selected destination,
  an existing normalized target needs its own explicit replacement confirmation.
- Local windows keep their own document session and window-bound grants. New, open, recover and close use the renderer's lifecycle boundary. Close requests carry unique IDs and ignore stale replies. A stalled
  renderer gets an explicit native Keep open / Close without saving fallback, bound to
  its originating request and window so a delayed answer cannot settle a later close.
- Recovery is under Electron's per-user `userData/recovery-v1` directory, at most 16
  snapshots with Rust-enforced quotas. Recover opens an unsaved copy; the original
  snapshot remains intact until the renderer explicitly confirms successful adoption
  and later save/discard. A full store still allows restoring/saving a snapshot.
  If damaged snapshots coexist with usable ones, every recovery choice displays a
  preservation warning; the damaged files are never silently removed.
- Existing PNG/SVG/JSON/component-library exports use renderer-owned Blob downloads,
  exact originating-window checks, known extensions, a native Save dialog and a 64 MiB
  bound. Remote downloads and navigation are denied.
- Node integration is off; context isolation, sandbox and web security are on. IPC
  checks the exact owning webContents, main frame and app URL. Permissions, popups,
  subframe navigation, webviews and network fetches are denied. CSP allows same-origin
  scripts and WASM compilation; inline styles remain necessary for the existing React
  styles. Custom-protocol resource resolution rejects symlink/path escapes.
- Backend loss preserves the canvas and reports file/recovery failure. Writes are never
  automatically retried after timeout. Shutdown waits for termination, escalating an
  unresponsive owned child to SIGKILL after one second, with a bounded reap wait.

## Sources

- [Electron security recommendations](https://www.electronjs.org/docs/latest/tutorial/security)
- [Electron stable releases](https://releases.electronjs.org/?channel=stable)
- [Electron process sandboxing](https://www.electronjs.org/docs/latest/tutorial/sandbox)
- [Electron custom protocols](https://www.electronjs.org/docs/latest/api/protocol)

See [architecture & data flow](../../docs/ARCHITECTURE.md) and [dev workflow & verification](../../docs/DEV_WORKFLOW.md) for current boundaries.

## Legacy native archive admission and bounded read-only preview

The former "Inspect Native Sketch File" menu item is retired. Its internal no-argument
preload method opens a trusted native dialog; only the host sends the selected
path to `sketch.inspect`. The Rust sidecar applies a 64 MiB bounded read and the
shared design kernel's native ZIP/tree adapter validation. The renderer receives
a scoped kernel/schema/document/epoch identity, page/layer counts and a bounded
first-page display list, never
filesystem paths, archive bytes, Forma save handles or a converted Figma document.
Unknown contracts and stale responses fail closed. Cancelling the inspection
leaves the existing canvas and its pending saves unchanged.

The temporary native session compiles only the first page into the shared v7 GPU
scene (at most 2 MiB); host and renderer validate identity, revision zero, epoch,
finite arrays and area-program indices. The separate canvas reuses the existing
WebGPU renderer without converting to a Figma document. Page name and 512×384
viewport at origin (0,0), document scale 1:1 are explicit; this is not a fit-to-page
or whole-file preview. Unsupported content rejects the page instead of omitting
it. GPU policy/adapter/device failure is shown as unavailable. Closing the dialog
invalidates pending work and releases its device/bitmap/canvas resources.

Full-document `editable` and `renderable` remain false; the separate `preview`
status only means that a bounded scene was compiled, not that GPU drawing passed.
The inspection UI does not expose editing or durable save. `.fd` admission and
saving remain unchanged. CPU bridge/transport tests are available in the isolated
`testing/standalone/sketch-inspection` harness and desktop test directory.
Actual desktop WebGPU presentation remains pending hardware verification.


### Legacy native archive editing session

The former "Open Standalone Sketch Editing Session..." dialog is retired from the product menu. Its retained adapter lists
native pages/layers (first 512 entries, truncation explicitly shown) and offers
rename, supported leaf frames, native instance text overrides, undo, redo,
owner-scoped status reconciliation and Save As to a new
`.sketch` file. No Figma document conversion or Forma save handle is involved.
The frozen preload exposes only these named methods; file paths come exclusively
from trusted native Open/Save dialogs. No generic renderer command IPC is exposed.

The backend owns one native Session and process-scoped source path. Commands
validate owner/schema/epoch/revision and return bounded native summaries plus
history counts. Pending UI actions disable repeated submissions. A failed edit
is not replayed: the UI reads status and pauses editing when identity/state cannot
be verified. The session page selector requests a bounded read-only preview from the held
native Session, including unsaved edits. Each snapshot is fenced by owner, epoch,
revision and page ID. Rename/undo/redo changes its key; save-only state does not.
It reuses the same shared WebGPU consumer as file inspection. Old results and late
failures are retired, and Unsupported content is explicit. The 512×384 origin
viewport remains 1:1, not fit-to-page. Separate file inspection still reads files.

Save As holds the session lock through native archive export and publication.
It refuses every existing target. The helper publishes a same-directory synced
temporary file with a no-clobber hard link, then confirms directory durability.
Only a confirmed outcome updates the saved revision. A published-but-unconfirmed
outcome reports a warning and retains dirty state. Process restart loses unsaved
memory; no durable session/recovery or overwrite-save capability is claimed.

Dirty close requires `discard:true` and native confirmation with Keep open as
default. Normal window close and unresponsive-renderer close use the same guard.
A cancelled dialog does not alter the native session or the existing Forma canvas.

Three targeted CPU cases exercise the real store (rename/undo/redo/new-file save
and native reload), injected host routing/confirmation, and pure UI pending/
identity/reconciliation state. These do not verify Electron presentation, native
OS dialogs, the full sidecar, complete TypeScript types, or GPU execution.


Live-session preview adds two focused CPU cases: real unsaved rename/undo snapshots
and actual-frame transport/request ownership. GPU display remains unverified.
Open/close response loss has two additional targeted lifecycle cases. Retried
opening reconciles the already-owned slot through read-only status. A closed
owner has a typed `active:false` tombstone; only that exact owner-bound status,
not a network error or generic “not found”, permits close recovery. An unknown
open remains visible as uncertain and cannot silently dismiss the retained slot.

### Native leaf position and size

The selected-layer panel queries the independent kernel's read-only frame
capability before enabling numeric inputs. `leafFrame` and `setLeafFrame` are
separate named bridge methods; no raw native JSON or generic command is accepted.
Coordinates are local to the native parent, not screen/global coordinates. X/Y
are finite within ±1e9 and width/height within 0.5–1e9. Only kernel-approved
rectangle/oval/shapePath/bitmap leaves are enabled; unsupported ancestry, locks,
layout and transforms are rejected by the shared kernel validator.

Apply uses the existing owner/revision, pending, failure/status reconciliation
and history flow. An uncommitted failure retains the input draft and does not
mark the document dirty. Successful edits, undo and redo update the live-session
preview through revision changes. Native normalized path data remains authoritative.
Saving remains Save As to a new file only. No GPU runtime validation is implied.

### Native instance text-override editing

`setTextOverride` is a fixed preload/host/backend bridge to the existing independent
Sketch `Session::apply(SetTextOverride)` command. The selected native layer ID is
the instance; the user supplies a direct-child ID path from its local Symbol master,
such as `GROUP_ID/TEXT_ID` or `NESTED_INSTANCE_ID/TEXT_ID`, without the
`_stringValue` suffix. This is a native identity path, never a filesystem path or
generic command. Paths have at most 64 components, with 128 UTF-8 bytes per ID.
Text retains whitespace, newlines and Unicode, bounded by the kernel's 100,000
UTF-16-unit limit. Empty replacement requires an explicit clear choice in the UI.

The existing owner/kernel/schema/epoch/revision, pending and history guards apply.
The native kernel resolves supported unswapped local nested paths and rejects
unsupported targets; the bridge does not flatten Symbol masters, resolve external
masters, add swap semantics or change master text/rich-text runs. An uncommitted
failure preserves the same-revision input; uncertain outcomes reconcile status
without mutation replay. Drafts reset on selection/owner/revision change and are
not saved until Apply. Current values/target discovery and a complete Symbol editor
are not implemented. Text/Symbol preview remains unsupported by the render adapter.

2026-10-12 focused verification: one real backend/kernel leaf test covers native
resolution, rejection atomicity, cancellation, owner/revision fences, UTF-16 limits,
undo/redo, explicit empty text, source preservation and new-file save/reload; two
Node tests exercise the real fixed preload/host route and UI controller/draft guards
with injected transport. TSX transpilation is syntax-only. No full TypeScript check,
current Electron/sidecar/WASM build, native GUI, real Sketch app roundtrip or GPU
acceptance is implied. ResizeLegacyContainer is still not exposed by this bridge.

### Bounded alpha-only linear-gradient transport

The desktop preview gate additionally accepts exactly the native adapter's
axis-aligned, normalized linear gradients with 2–16 finite, strictly increasing
unique stops. Every stop must resolve through the managed color table to the
same RGB; only alpha varies. Horizontal/vertical forward and reverse axes are
allowed. Other gradient kinds, diagonal/degenerate transforms, extra gradient
planes, constant-color shortcuts, images and effects remain rejected.

The existing shared fixed-gradient DTO is checked for precision bits, u16 word
shape, signed integer arithmetic budget and coefficient consistency with the
paint/node transforms. This is boundary validation, not a new renderer or shader.
A real Rust inspect fixture covers four axis directions plus 2/16-stop limits;
one CPU validator case also rejects malformed stops/colors/transforms/programs.
Actual desktop GPU gradient presentation remains unverified.

### Local preview with dependency attribution

Use `node scripts/build.mjs --fast --if-stale --with-source-maps` before
`node scripts/package.mjs --preview` and `node scripts/verify-package.mjs --preview`.
The maps identify bundled JS dependencies and omit source contents.
The map choice participates in reuse checks. Ordinary fast builds omit the maps.
