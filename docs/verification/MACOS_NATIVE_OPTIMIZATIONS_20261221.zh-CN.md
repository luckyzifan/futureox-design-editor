# macOS 原生优化与原生边界验证（2026-12-21）

基线：`origin/main` `30bb3ae9d`（隔离 worktree `perf/macos-native-1221`）。
主机：macOS 15.5 / Darwin 24.5.0 arm64（Apple Silicon，Apple M4 16 GiB），Rust 1.99.1，Node v26.8.2（测试运行）；桌面运行时为 Electron 44.7.0（自带 Node v24.21.0）。Chromium/Electron 侧测试使用 Node `node:test`。

## 1. 多智能体分析结论

并行分析了四个边界：桌面 shell（窗口/菜单/显示/电源/最近文档）、Metal/wgpu 原生 GPU 路径、Apple Silicon 原生加速与 Apple 框架、macOS 原生 UI/Swift/AppKit 可行性。结论：

- 画布、选择/矢量浮层、手柄、GPU 呈现与命中测试继续由 Rust/WASM + WebGPU 负责；迁到 SwiftUI/AppKit 会复制相机、命中与场景语义，破坏逐像素精确性与跨平台测试，收益不可信。
- Electron 已将 macOS 菜单、保存/打开面板、剪贴板、拖拽带出、`representedFilename`、Dock 进度与标签页分组接入原生能力；无需为这些功能新增 Swift/ObjC 壳。
- `coretext_outline.c` 已缓存 CoreText 字体与 LRU 字形路径；`apple_iosurface.c` 已提供 IOSurface 共享槽；`wgpu` 30.0.1 的 `PipelineCache` 在 Metal 后端仍是空桩，不能靠它持久化 MSL 二进制。
- 明确未纳入本次默认路径的候选：macOS 本机 Vision 抠图的 Swift 预编译 helper（本环境 `/usr/bin/swift(c)` 编译/解释进程异常缓慢，无法诚实验证；且属打包流程变更）；macOS 屏幕能力同步探测（会在启动关键路径新增同步子进程）；Metal eager pipeline 延迟编译、读回 staging 复用与批量化（需要受信 opt-in 与真实 Metal 对照，本次仅记录为后续）。

## 2. 已落地改动

### 2.1 macOS 原生菜单撤销/重做标签就地更新

- `frontend/design-desktop/src/application-menu.mjs`：新增 `editHistoryMenuLabels` 与 `applyEditHistoryMenuLabels`，模板构建和原地更新共用同一格式化逻辑（含英文界面过滤中文操作名的既有语义、`撤销`/`重做` 本地化前缀）。
- `frontend/design-desktop/src/app-menu-template.mjs`：撤销/重做菜单项复用该格式化函数，输出与原模板/本地化结果一致。
- `frontend/design-desktop/src/main.mjs`：`set-edit-history` 在 `hostReady` 后优先就地修改已索引的 `MenuItem.label` 并调用已有的 `refreshEditorMenu()`；仅当索引项缺失（如首次建窗前）才回退到完整 `rebuildApplicationMenu()`。
- 效果：macOS 活跃编辑时不再为每次撤销/重做状态变化重建整套原生 `NSMenu`（Figma/Sketch 模板各有数百项），保留启用态与命令绑定不变。
- 验证：`frontend/design-desktop/test/native-menu-dialog-consistency-2815.test.mjs` 新增标签格式化/缺失回退单测，以及 `set-edit-history` 在 darwin/win32/linux 下 `Menu.setApplicationMenu` 调用计数为 0、菜单对象不变、英文与中文标签正确的宿主测试。

### 2.2 macOS Dock 图标缓存与打包态跳过

- `frontend/design-desktop/src/window-integration.mjs` 新增 `applyMacDockIcon`：仅未打包的 darwin 会话把品牌 PNG 解码并缩放为 512 px；结果按路径缓存，窗口重建不再重复同步解码/缩放。打包应用使用包内多分辨率 `.icns`，跳过对 Electron 默认图标的覆盖。
- `frontend/design-desktop/src/main.mjs` 在 `buildWindow()` 中调用该 helper。
- 验证：`frontend/design-desktop/test/branding.test.mjs` 新增 helper 单测（非 darwin/打包态不创建、darwin 两次调用只创建/缩放一次、空图不覆盖 Dock）并更新已有源码契约断言。

### 2.3 macOS 跳过未使用的最近文档 JSON 镜像

- `frontend/design-desktop/src/main.mjs`：`RecentDocumentsStore` 在 darwin 上传 `filePath: undefined`，保留 `app.addRecentDocument` / `app.clearRecentDocuments` 与内存列表 API；Windows/Linux 继续读写 `recent-documents-v1.json`。
- 效果：macOS 原生菜单使用 Electron `role: 'recentDocuments'`，不再需要启动读取 JSON 镜像，也不在每次打开/保存文档时执行 `fsync` + 原子重命名。
- 验证：`frontend/design-desktop/test/recent-documents-persist.test.mjs` 新增无 `filePath` 存储不落盘且保留内存/系统列表的用例，并校对主进程 darwin 分支。

### 2.4 原生 Mach VM 统计替换 Rust 侧 `/usr/bin/vm_stat` 子进程

- `design-studio/crates/design-native-accel/csrc/platform_shm.c/.h` 新增 `futureox_host_available_memory_bytes()`：macOS 上通过 `host_page_size` + `host_statistics64(HOST_VM_INFO64)` 计算 `free_count + inactive_count` 页字节数，溢出或失败返回 0；仍严格排除 speculative/purgeable/compressor 队列，与原有 `vm_stat` 解析口径一致。
- `design-studio/crates/design-native-accel/src/platform_shm.rs` / `lib.rs` 提供安全包装 `host_available_memory_bytes()`；`design-runtime` 继续 `#![forbid(unsafe_code)]`。
- `design-studio/crates/design-runtime/src/capacity.rs` 的 `macos_available_memory_bytes()` 改为进程内查询，移除 `Command::new("/usr/bin/vm_stat")`；解析器保留为测试 oracle，启动环境变量覆盖顺序与失败回退 `512 MiB` 不变；Node 侧 `document-capacity.mjs` 的异步 `vm_stat` 口径按既有报告保持不变。
- 验证：`cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-runtime --lib capacity::`（含新增 `macos_native_available_memory_matches_vm_stat_accounting` 与既有解析器用例）；`futureox-design-native-accel --lib`（含新增 `host_available_memory_matches_platform_support`）。

### 2.5 Apple Silicon NEON 无除法 UNORM 换算（位级等价）

对已证明结果为整数 `0..=255` 的四个 NEON 路径，用补偿乘法 `fl(x * r_lo + x * r_hi)`（`r_hi = 1.0f/255.0f`、`r_lo = -2.319175824e-10f`）替换每像素/每通道的 `vdivq_f32(..., 255.0f)`：

| 文件/符号 | 路径 | 说明 |
| --- | --- | --- |
| `csrc/pixel_simd.cpp` `unorm255_f32x4_neon` | `futureox_cpp_simd_quantize_rgba8_f32x4`、`futureox_cpp_simd_rgba8_to_premul_f32` | 量化仅对有限整数通道走乘法，NaN/Inf 车道保留原除法以保持 NaN 位型；`-0.0` 车道保留符号位 |
| `csrc/image_mipmap_simd.cpp` `v_unorm255` | `mipmap_byte_pixel` | 输入为有限整数 `0..=255`，保留 `-0.0` 符号 |
| `csrc/bilinear_tint_simd.cpp` `unorm255` | `futureox_cpp_simd_apply_tint_f32x4` PlusLighter 量化 | 保留 `-0.0` 符号；Normal 路径既有的 AArch64 汇编不变 |

- 除上述 NEON 分支外，x86/SSE2/标量/WASM 路径保持原实现；`-ffp-contract=off` 与显式 `vfmaq` 单次舍入语义不变。
- 验证：`cargo test ... -p futureox-design-native-accel --lib` **84 passed / 0 failed**（含新增 `cpp_simd_unorm255_conversion_matches_division_for_every_byte`，覆盖每字节 0..=255 × 代表 alpha，逐位比较；既有 quantize/mipmap/tint 特殊位、±0、NaN/Inf 用例全部通过）；`-p futureox-design-color --lib image_mipmap` **9 passed**；`node scripts/check-native-memory-safety.mjs` 通过（ASan + UBSan）；`node scripts/verify-native-accel-cross.mjs` 38 个目标编译通过、1 跳过（本机无 Zig）。

## 3. 已执行验证与边界

| 检查 | 结果 |
| --- | --- |
| `node scripts/check-repo-contracts.mjs` | 0 violations |
| `node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs` | 由仓库既有 ratchet 基线违反项失败；`node scripts/check-ratchets.mjs` 在 `origin/main` 干净基线同样报告 21 项（包括 `main.mjs` 既有 3512 行超限），本 PR 未新增 ratchet 规则违反项 |
| `bun run --cwd frontend/design-desktop build:host` | 通过（183 个宿主模块语法检查） |
| `node --test frontend/design-desktop/test/branding.test.mjs frontend/design-desktop/test/native-menu-dialog-consistency-2815.test.mjs frontend/design-desktop/test/recent-documents-persist.test.mjs frontend/design-desktop/test/recent-documents-windows.test.mjs frontend/design-desktop/test/print-window-integration-2164.test.mjs frontend/design-desktop/test/display-policy.test.mjs frontend/design-desktop/test/native-menu-parity-1979.test.mjs frontend/design-desktop/test/figma-menubar-1527.test.mjs frontend/design-desktop/test/sketch-menubar-1264.test.mjs frontend/design-desktop/test/sketch-2026-menus-2240-2245-2246.test.mjs frontend/design-desktop/test/figma-native-menus-4644-4647.test.mjs` | 全部通过 |
| `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-native-accel --lib` | 84 passed / 0 failed |
| `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-native-accel --tests` | 全部通过（含 leak_accounting、pixel_composite_simd、raster_oracles） |
| `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-runtime --lib capacity::` | 6 passed / 0 failed |
| `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-color --lib image_mipmap` | 9 passed / 0 failed |
| `node scripts/check-native-memory-safety.mjs` | PASSED（address, undefined） |
| `node scripts/verify-native-accel-cross.mjs` | PASSED：38 target builds，1 skipped（无 Zig） |

**未运行/未声称**：未启动真实 Electron 窗口做截图或帧时 A/B；未在 Windows/Linux/Android/iOS 实机运行；未验证 `check-ratchets` 的 21 项既有基线债务修复；`desktop-lifecycle-menus-2643.test.mjs` 的 `#2643.2`（`processExitReason is not defined`）与 `editable-context-menu.test.mjs` 的 `ENOTEMPTY` 清洗错误在 `git stash` 后的干净基线上同样复现，属既有失败，不计入本次改动。
