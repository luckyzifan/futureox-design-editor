# 统一六阶段分层端到端回归测试流水线验证（2026-12-03）

## 1. 环境与构建基准

- **日期**：2026-12-03
- **平台与架构**：macOS（`darwin/arm64`），Apple Silicon Metal WebGPU
- **基础提交**：`origin/main` @ `4b4b26404084262a627a0732cb3e893a343481cf`（已合入 `#1607`、`#1639`、`#1647`、`#1660`、`#1661`、`#1663`、`#1664`、`#1666`–`#1673`、`#1675`）
- **桌面宿主与生产构建**：Electron `44.7.0`（Chromium `152.0.7977.130`，`sandbox=true` / `contextIsolation=true` / `webSecurity=true`），`node frontend/design-desktop/scripts/build.mjs --release`（生产 WASM SHA-256：`d67f9df7b74b29fd2212de73189a05f499d5b58484f6a30cc43109de715b02f6`）
- **只读夹具守护**：运行前后逐字节校验 `fig-interop-v106.fig`、`canvas-spatial-blur.sketch`、`sketch-explicit-clipped-group.sketch`、`futureox-desgin.fd` 与 `free-sketch-bootstrap5-ui-kit.sketch` 的 SHA-256（`fixturesUnchanged = true`）

---

## 2. 流水线分层设计与证据边界

新增顶层编排器 `scripts/run-regression-suite.mjs`（配套单测 `scripts/run-regression-suite.test.mjs`）与桌面真窗全旅程脚本 `frontend/design-desktop/test/check-e2e-product-regression.mjs`（`bun run --cwd frontend/design-desktop test:e2e-regression`），按 `fast` / `standard` / `full` 三档显式报告 `PASSED` / `FAILED` / `NOT_RUN`（缺前置构建、未知参数或只读夹具漂移立即以非零状态失败，绝不静默跳过）：

| 阶段 ID | 证据边界 | 覆盖内容 | `--tier=full` 实测耗时 | 结果 |
| --- | --- | --- | ---: | --- |
| `static-and-runner-contracts` | 静态类型、渲染契约与运行器/开源准备审计 | `tsc --noEmit`、`test:render-contracts`、`test:renderer-contracts`、`test:node-entries`、`test-entrypoints.test.mjs`、`opensource-prep.test.mjs`、`run-regression-suite.test.mjs`、`fixture-policy.test.mjs`、`test-runner.test.mjs` | `51.4 s` | **PASSED** |
| `rust-kernel-and-interop` | Rust 内核、Nomi Agent 与 Figma/Sketch 互操作 | `futureox-design-agent`（38 项）+ `futureox-design-kernel`（`sketch_override_admission`、`fig_interop_contract`、`figma_partial_gradient`、`layer_blur_threshold`） | `212.5 s` | **PASSED** |
| `client-domain-vitest` | 客户端与生产 WASM 领域逻辑 | 11 组核心 Vitest 套件（`.fig` 布局、Sketch 容器转换/裁剪/暂停/层级、悬空覆盖提示、Nomi Phase 2、连续缩放清晰垫层与导航底图、根画板收敛、Figma 20 项根门禁） | `21.4 s` | **PASSED** |
| `desktop-host-and-mcp` | Electron 宿主/菜单/预加载与真实 Unix Socket MCP | `build:host`、`preload.test.mjs`、`main.test.mjs`、`sketch-menubar-1264.test.mjs`、`high-zoom-acceptance.test.mjs`、`sketch-native-migrate.test.mjs`、`design-mcp`（190 项协议单测 + 6 项真实 Socket/HTTP 桥接集成测试） | `10.2 s` | **PASSED** |
| `electron-product-ui-e2e` | 真实沙箱 Electron `BrowserWindow` + Metal WebGPU + SQLite sidecar 全旅程 | `check-e2e-product-regression.mjs`：冷启动与沙箱核验 → `.fig`（手形平移 + 连续正反向滚轮突发峰值 `17.81×` + `3200%` `28ms` 清晰往返）与 `.sketch`（空间模糊 `200%` + 裁剪编组 `3200%` `92ms`）只读导入 → 画布绘制/拖拽、检查器 `220×140`、Auto Layout、撤销/重做、Nomi `/mcp` 状态卡片 → SQLite 自动保存（`135,168 B`）+ 完整杀进程重启 + 首页目录重开 → `.fd`（`FXDK` v2 + sidecar 复读）、`1×`/`2×` PNG、原生 `.fig`（实时重导入）与 `.sketch` 导出 | `20.2 s` | **PASSED** |
| `electron-sketch-and-figma-calibration-e2e` | 真实 Electron Sketch 复杂互操作与 Figma 校准画板导出 | `sketch-issues-ui-e2e.mjs`（`#1628` Bootstrap 12 页悬空覆盖 UI 提示 + 编辑 + 40MB `.sketch` 导出/`sketchtool` 复核、`#1652` 单子编组 `Select Children ×2 + Move Up + Undo`、`#1648` `Arrange > Container` 转换）+ `check-figma-calibration-electron.mjs`（10 块校准画板 Metal WebGPU 渲染 + 20 张 UI `1×`/`2×` PNG 导出与 `VectorEngine` 逐像素 `0/0` 一致） | `138.2 s` | **PASSED** |

---

## 3. 复现命令

```sh
node frontend/design-desktop/scripts/build.mjs --release
SKETCHTOOL=/Applications/Sketch.app/Contents/MacOS/sketchtool \
  node scripts/run-test.mjs -- node scripts/run-regression-suite.mjs --tier=full
```

日常快速回归可使用 `build.mjs --fast` 搭配默认 `--tier=standard`（含阶段 1–5 真实 Electron 产品全旅程 E2E）或 `--tier=fast`（仅静态/Rust/Vitest/MCP 合约，显式将未运行的 GUI 阶段标为 `NOT_RUN`）。本流水线证明当前源码在 macOS `arm64` 硬件 WebGPU 沙箱窗口与本地后端上的端到端行为，不替代多平台签名安装包的最终发版验收。
