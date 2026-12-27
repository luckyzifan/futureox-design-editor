---
name: futureox-windows-ai-testing
description: Windows native GPU, Electron and GUI testing for Futureox Design. Use whenever running, writing, or debugging automated or AI-driven desktop tests on Windows — including DX12, FXC, DXC, Vulkan, desktop WebGPU, CPU rendering, Playwright Electron launches, packaged EXE checks, file open/save/export flows, or desktop UI changes — to guarantee the default workspace is always selected automatically and Windows native modal dialogs are avoided or cleanly intercepted.
---

# Futureox Design: Windows AI Testing

On Windows, native Win32 modal dialogs block `app.firstWindow()`, freeze Electron main/renderer loops, steal desktop focus, and cannot be controlled reliably by AI or Playwright DOM selectors. Every AI-driven Windows test must automatically enter the default workspace and avoid spawning uncontrolled OS dialogs.

## 1. Always Select the Default Workspace Automatically

In `frontend/design-desktop/src/workspace-roots.mjs`, `WorkspaceRoots.startup({ isolated })` opens a blocking native `dialog.showMessageBox` workspace chooser (offering options to open the original default workspace, select a local directory, or quit) whenever `isolated` is `false` and no readable `workspace-selection-v1.json` exists.

- **Default choice — launch with an isolated desktop flag** so `frontend/design-desktop/src/main.mjs` passes `isolated: true` to `workspaceRoots.startup` and prepares the profile's default workspace root immediately with zero popup:
  - `--desktop-acceptance-profile=<abs-dir>` (or env `FUTUREOX_ACCEPTANCE_PROFILE=<abs-dir>`, never both; never combine with `--desktop-smoke`, `--desktop-gui-test`, or `--desktop-isolated-profile`; `<abs-dir>` must be an existing real directory, never the default `userData` or home directory — enforced by `frontend/design-desktop/src/release-launch.mjs`). Use this when verifying persistence across close and relaunch.
  - `--desktop-isolated-profile` for single-session GUI, canvas, or GPU checks (creates a fresh temporary profile).
  - `--desktop-gui-test` or `--desktop-smoke` for scripted GUI/smoke checks.
  - Build Windows Electron launch arguments via `electronAppDirectory` and `electronLaunchArgs` (`frontend/design-desktop/scripts/lib/electron-app-path.mjs`) so trailing backslashes do not break Playwright quoting.
- **When testing non-isolated startup (e.g., packaged EXE with `--user-data-dir=<private-dir>` and no `--desktop-*` flag)**:
  - Pre-seed `<userData>/workspace-selection-v1.json` before launching Electron:
    ```json
    {"version":1,"kind":"default"}
    ```
  - `WorkspaceRoots.startup({ isolated: false })` reads this seed and opens the default workspace directly without showing the native local workspace chooser dialog.
  - Do not rely on PowerShell / Windows UI Automation clicking the default-workspace button unless the test is specifically auditing first-run native chooser behavior.
- **Profile isolation & cleanup**: Always isolate temp directories with `createTestScratch` (`scripts/lib/test-scratch.mjs`), verify local build freshness with `assertCurrentDesktopBuild` (`frontend/design-desktop/scripts/build-inputs.mjs`), and close via `closeTestElectron` / `stopTestTree` in `finally` so no orphan Electron window or sidecar remains on Windows.

## 2. Avoid Windows Native Dialogs in AI Tests

Keep production security intact: never add test bypasses to host policy (`AGENTS.md` Principle 3) and never mock `window.coreDesktop` or fake `BrowserWindow` (`scripts/check-repo-contracts.mjs`). Intercept or bypass native dialog boundaries strictly from the Electron test harness:

- **File open / import (`dialog.showOpenDialog`)**:
  - Prefer passing absolute `.fd`, `.fig`, or `.sketch` fixture paths on argv (`launchFilesFromArgv` in `release-launch.mjs` supports Windows) when testing initial document loading.
  - When a test must click a UI trigger that calls `dialog.showOpenDialog`, install a **one-shot, self-restoring** override in the main process right before clicking:
    ```js
    await app.evaluate(({ dialog }, targetPath) => {
      const original = dialog.showOpenDialog.bind(dialog)
      dialog.showOpenDialog = async () => {
        dialog.showOpenDialog = original
        return { canceled: false, filePaths: [targetPath] }
      }
    }, fixturePath)
    ```
- **File save / export (`dialog.showSaveDialog` and downloads)**:
  - Before triggering Save As / Save Copy / Export `.fd`/`.zip`/`.sketch`, install a one-shot, self-restoring `dialog.showSaveDialog` override returning `{ canceled: false, filePath: targetPath }` inside the scratch directory. Include the exact extension on a non-existing path so `main.mjs` does not open a secondary overwrite `dialog.showMessageBox`.
  - For renderer-initiated downloads (e.g., PNG/SVG export), register a one-shot `will-download` listener on `session.fromPartition('persist:forma-desktop')` that calls `item.setSavePath(destinationPath)` before clicking export so Chromium/Windows does not open an OS Save dialog.
- **Native message boxes (`dialog.showMessageBox`) and Explorer**:
  - Verify build freshness before launch so the Rust sidecar starts cleanly and never opens the `backendUnavailableTitle` error dialog.
  - Stay on the default workspace and avoid triggering workspace switching, recovery prompts, or `shell.showItemInFolder` (which opens an unmanaged Windows Explorer window) during unrelated tests.
  - Prevent `closeFallback` unsaved-change modals on shutdown by leaving a responsive renderer or resolving in-app close prompts before calling `closeTestElectron`.
  - If a test intentionally exercises a `dialog.showMessageBox` path, install a one-shot self-restoring override via `app.evaluate`, assert the expected response, and state clearly in the verification report that the native modal boundary was stubbed.
- **Renderer `window.confirm` / `window.alert`**:
  - Register `page.once('dialog', d => d.accept())` (or `page.on('dialog', ...)`) before triggering UI actions that invoke browser dialogs (for example, page deletion `confirm(...)` in `frontend/design-client/src/PageList.tsx` or image error `alert(...)` in `frontend/design-client/src/Inspector.tsx`).

## 3. UI & Feature Authoring Guidance for Windows

- Prefer in-app DOM modals, inline confirmations, and non-blocking banners/toasts over `dialog.showMessageBox`, `window.alert`, and `window.confirm` whenever an OS-mediated file-system permission grant is not strictly required.
- Reserve native OS pickers (`showOpenDialog` / `showSaveDialog`) for host-owned file and directory grants only, and report exact tested scope honestly (`AGENTS.md` Principle 6).

## 4. Windows x64 rendering acceptance

Check the current commit and worktree, then use the commands in this checkout from the repository root. Follow `futureox-rendering-first` for exact output and timing claims. Use `futureox-incremental-test-runner` for focused checks.

- For monitor and policy changes run `node --test frontend/design-desktop/test/windows-native-gpu.test.mjs`. Run `bun run --cwd frontend/design-desktop test:windows-ci` for all desktop host suites. No suite is excluded. Report case-level skips separately. The native plugin tests compile a disposable C# executable with Windows .NET Framework 4 and exercise protocol 1 and 2, cancellation, and subprocess cleanup.
- For Windows file handling, SQLite, large documents or native preparation run `bun run --cwd frontend/design-desktop test:windows-integration`. This refreshes and verifies the local build and selects the corresponding backend, agent and preparation executables. Verify that the native tests ran and report missing LFS fixtures separately. Keep this run separate from GPU timing.
- For Figma-mode file exports, open the brand menu and expand `[data-figma-menu-section="file"] > summary` before selecting the export menu item. Verify the archive contents after the intercepted save. In Sketch mode select the export directly. After relaunching, double-click the saved home card to reopen the document. A single click selects it.
- After native shader, backend selection, compositor or desktop rendering changes run `bun run --cwd frontend/design-desktop test:windows-render` on a physical Windows x64 machine. Have both a Vulkan driver and the Windows SDK x64 DXC installed. Keep the desktop session available. Avoid concurrent builds and GPU benchmarks while measuring. The command refreshes the desktop build, tests the shipped native CLI, checks Windows appearance and launches isolated CPU and hardware WebGPU profiles with byte-box readback.
- For a focused repeat after a current build run `bun run --cwd frontend/design-desktop test:windows-native-gpu`. The harness checks build freshness and selects an absolute x64 SDK DLL. Keep backend defaults clean. Forcing `FUTUREOX_NATIVE_PER_MODE_COMPOSE`, substituting a software adapter or silently skipping DXC invalidates acceptance. The hardware run must observe the SDK DLL loaded in the DXC process.
- Exercise `--backend auto` alongside CPU, DX12/FXC, Vulkan and DX12/DXC. Check the selected API and require the same hardware class as DX12. On a host where the preferred physical device has a unique matching Vulkan PCI identity, set `FUTUREOX_TEST_REQUIRE_AUTO_VULKAN=1` for this test invocation. The harness must strip this flag before launch. Missing or ambiguous PCI identity can legitimately keep DX12. Keep explicit FXC as a timing control and report auto separately.
- Preserve exact CPU reference RGBA **and** PNG bytes for solid, linear gradient and combined glass/texture fixtures. Run every backend in a separate process with tile cache disabled. The monitor stops its own child above 1536 MiB peak working set or the case limit (60 seconds for solid and gradient, 180 seconds for glass/texture). Treat missing samples, timeouts, unexpected fallbacks and mismatches as failures. Keep the OS driver cache intact.
- For managed sampling, require the Electron `--check-windows-samplers` step in `test:windows-render`. Confirm both program orders on hardware and all 84 sampler cases (21,504 float words), including negative offsets, HDR values, exact integer taps, 20 blend modes and both transparent boundaries. Also require both orders of normal backdrop replacement (64 cases) and compare the original managed paint entry to the split fill and image entries (12 cases, 3,072 float words). Report build-time pairs as shader probes. Driver caches can survive device replacement. Never equate those times with application startup or display latency.
- To check FXC uniform reuse on a physical discrete DX12 and Vulkan adapter, run `cargo test --locked --profile desktop-dev -p futureox-design-gpu --lib device::windows_program::exact_round_tests:: -- --ignored --test-threads=1` from `design-studio` with process-local `CORE_GPU_PREFERENCE=discrete` and `FUTUREOX_DX12_COMPILER=fxc`. Keep this separate from automatic backend selection. The linear material comparison must pass on one device per backend across changing dispersion and a texture-only draw.
- For nested drag changes, run `node frontend/design-desktop/test/check-windows-child-drag.mjs` and repeat with `--figma` using the full LFS object for `117.sketch`. Verify two different content samples **while the button is down**, translation of the selected child, Ctrl+Z and exact GPU undo. Require `first: 'cpu'` and both timings for a cold-reference claim. A GPU-first result covers only the GPU. The test uses an isolated, offscreen Electron window and its timings include pixel checks. Do not use a canvas pan as evidence of child dragging.
- Repeat both modes with `--cpu-only` for a strict CPU launch. Require changed held pixels, changed full-density release pixels and exact undo under the host CPU policy. Test hardware WebGPU separately with `--full` and `--full --figma`. These zoom to five children (including text, blurred shapes and a blurred image), exercise two moves and a rotation, then undo each step. Keep the exact final pixel comparison, including at fractional Windows scaling. A timeout, fallback or changed byte fails the WebGPU run.
- Run `node frontend/design-desktop/test/check-windows-child-drag.mjs --figma --backdrop` for magnified backdrop changes. After Shift+2 on the blurred ellipse, require a content change at each of two held positions, translation, and exact Ctrl+Z recovery. Keep the pixel polling time out of release measurements. When measuring a change, compare the same desktop profile and DPR on both revisions, interleave or repeat controls, and report concurrent compiler load.
- For the nested ellipse and the background-blurred ellipse in both Windows `--full` runs, retain the per-step checks. Each edit must change the certified frame and each undo must match the corresponding earlier frame. Report move, rotate and second move release times separately with the zoom and import mode. Keep release latency separate from held motion and first picture.
- For Windows first-picture and interaction work, use a current desktop build and the full LFS object for `117.sketch`. From the repository root run `node frontend/design-desktop/scripts/check-render-backends.mjs --windows-interaction` in at least three separate invocations. Report medians for first picture (name the backend), GPU readiness, input duration and post-release catch-up. Keep this separate from the required CPU and GPU acceptance runs. Compare platforms only with matching revisions, builds, fixture, viewport, scale and cache conditions. These are DOM observations, never physical FPS.
- For repeated pan use `node frontend/design-desktop/scripts/check-render-backends.mjs --windows-interaction --repeat-pan`. Keep the first pan and the four subsequent 30-step pans separate. Compare the distribution of per-pan input plus catch-up across alternating builds. For a hybrid laptop set `FUTUREOX_TEST_GPU_PREFERENCE` and `FUTUREOX_TEST_GPU_VENDOR` together, verify the canvas adapter and clear the process-scoped overrides afterwards.
- Run the Rust adapter simulations in `design-studio` with `cargo test --locked --profile desktop-dev -p futureox-design-gpu --lib device::initialization::` and `cargo test --locked --profile desktop-dev -p futureox-design-native-accel --lib --features windows-adapter windows_pipeline::`. On Windows repeat the native acceptance matrix with integrated and discrete preferences where available. Report the OS build and actual driver versions separately from simulated identities, capabilities and cache keys. Never infer a vendor or version from a power hint.
- When measuring native first use, record the initial sample and the median of at least three subsequent fresh processes separately. Keep the driver cache intact. With a disposable host-selected `FUTUREOX_PIPELINE_CACHE_DIR`, inspect the per-program timings to distinguish compilation from process wall time. A managed float-only case should have no byte solid batch entries. Also exercise `gpu_ordered_batches_survive_command_pages` with the bounded hardware harness after changes to byte batch pipelines.
- For Windows shader reuse, run `node --import ./scripts/node-ts-local-resolver.mjs --test src/kernel/gpu/windows-shader-cache.test.mjs` from `frontend/design-client`. Set `FUTUREOX_TEST_SHADER_TIMINGS=1` for this invocation to compare CPU specialization and lookup. Check deterministic output, cache limits, disabled controls, device loss and failed validation. Report mock device assertions separately from the Electron hardware probes.
- For Wasm shadow operations, run `node design-studio/scripts/check-wasm-shadow.mjs` from the repository root with the Rust `wasm32-unknown-unknown` target. Require word equality including negative zero, subnormal alpha, unaligned row lengths and untouched padding. Report portable, scalar-in-SIMD and SIMD medians separately. Rebuild the shipped kernel and check the SIMD setting before Electron tests.
- For Wasm loading, run the client module lifecycle tests with the local TypeScript resolver. Exercise inaccurate lengths, streaming compiler cancellation, HTTP and byte limits and the one-fetch fallback. Keep the CPU and WebGPU Electron acceptance runs to cover the desktop protocol.
- For changes to shader math or readback also run the hardware tests from `design-studio` in a bounded test process. Check that each filter selects one test. Repeat the managed test with the host's absolute SDK `FUTUREOX_DX12_COMPILER=dxc:<absolute-dll-path>` for the DXC case, then restore the prior environment. Both filtered and unfiltered results must have zero different float words.
  ```powershell
  cargo test --locked --profile desktop-dev -p futureox-design-gpu --test native -- --ignored --exact managed_float_preserves_hdr_gamut_alpha_and_filter_energy --nocapture
  cargo test --locked --profile desktop-dev -p futureox-design-gpu --lib -- --ignored --exact device::tests::pipelined_readback_is_byte_identical_to_serial
  ```
- Report per-case process wall time, observed peak working set, adapter type, compiler and byte equality. Separate native CLI results from Electron CPU/WebGPU acceptance, worker submission and physical presentation. A fresh process can reuse driver caches. Record missing hardware or SDK coverage explicitly. Never attach private inputs, raw paths, or unrestricted renderer errors to test reports.
