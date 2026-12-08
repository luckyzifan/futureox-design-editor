---
name: futureox-windows-ai-testing
description: Windows Electron and GUI AI-testing rules for Futureox Design. Use whenever running, writing, or debugging automated or AI-driven desktop tests on Windows — including Playwright Electron launches, packaged EXE checks, file open/save/export flows, or desktop UI changes — to guarantee the default workspace (默认工作区) is always selected automatically and Windows native modal dialogs (原生弹窗) are avoided or cleanly intercepted.
---

# Futureox Design: Windows AI Testing (Default Workspace & No Native Dialogs)

On Windows, native Win32 modal dialogs block `app.firstWindow()`, freeze Electron main/renderer loops, steal desktop focus, and cannot be controlled reliably by AI or Playwright DOM selectors. Every AI-driven Windows test must automatically enter the default workspace and avoid spawning uncontrolled OS dialogs.

## 1. Always Select the Default Workspace Automatically

In `frontend/design-desktop/src/workspace-roots.mjs`, `WorkspaceRoots.startup({ isolated })` opens a blocking native `dialog.showMessageBox` titled `选择本地工作区` (`打开原默认工作区` / `选择本地目录…` / `退出`) whenever `isolated` is `false` and no readable `workspace-selection-v1.json` exists.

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
  - `WorkspaceRoots.startup({ isolated: false })` reads this seed and opens the default workspace (`原默认工作区`) directly without showing `选择本地工作区`.
  - Do not rely on PowerShell / Windows UI Automation clicking `打开原默认工作区` unless the test is specifically auditing first-run native chooser behavior.
- **Profile isolation & cleanup**: Always isolate temp directories with `createTestScratch` (`scripts/lib/test-scratch.mjs`), verify local build freshness with `assertCurrentDesktopBuild` (`frontend/design-desktop/scripts/build-inputs.mjs`), and close via `closeTestElectron` / `stopTestTree` in `finally` so no orphan Electron window or sidecar remains on Windows.

## 2. Avoid Windows Native Dialogs in AI Tests

Keep production security intact: never add test bypasses to host policy (`AGENTS.md` Principle 2) and never mock `window.coreDesktop` or fake `BrowserWindow` (`scripts/check-repo-contracts.mjs`). Intercept or bypass native dialog boundaries strictly from the Electron test harness:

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
- Reserve native OS pickers (`showOpenDialog` / `showSaveDialog`) for host-owned file and directory grants only, and report exact tested scope honestly (`AGENTS.md` Principle 5).
