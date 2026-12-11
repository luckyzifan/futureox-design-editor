# 原生 C/C++ 加速库、共享 LUT mmap 与多模式二进制（2026-12-11）

本分支在**不改变任何渲染像素 / 导出 / 读回 / HDR / 软件参考输出**的前提下，把重负载交给最擅长该领域的原生库，并消除原生进程间的重复静态数据与私有堆解压。Go 控制面重构按要求不在本分支范围内。

## 1. mimalloc 全局分配器（仅原生）

- `design-desktop-backend`、`design-agent`、`design-gpu`（`design-render`）与 `design-prepare` 在 `#[cfg(not(target_arch = "wasm32"))]` 下挂载 `mimalloc::MiMalloc` 为 `#[global_allocator]`。
- 仅改变分配策略，不改变文档语义或渲染数学；WASM 目标保持 rustc 默认分配器，线性内存模型不变。
- 收益方向：场景图 / JSON / SQLite 大量短生命周期小分配的多线程吞吐与内存归还。

## 2. C libdeflate 解压加速（`.fig` inflate，仅原生）

- `design-kernel/src/fig.rs::zlib_inflate` 在原生侧改用 `libdeflater::Decompressor`（C libdeflate），WASM 侧保留 `miniz_oxide`。
- **仅解压加速**：inflate 输出字节由输入唯一决定，解码器选择不可能改变文档内容；所有产生线字节的压缩器（`.fig` writer、ZIP、PNG）保持不变。
- 保留与原实现一致的 **256 MiB 硬输出上限**（解压炸弹窗口）：重试缓冲按 `min(capacity*2, LIMIT)` 增长， tiny 输入绝不会分配超过上限。

## 3. design-noise 11 张数值 LUT：单一共享只读资源 + mmap

- `design-noise/build.rs` 把 11 张原始数值表打包为单个资源文件 `futureox-noise-luts.v1.bin`（`FNL1` 魔数 + 版本 + 每资产 48 字节记录 + SHA-256 清单）。
- `design-noise/src/lut_resource.rs` 经 `design-native-accel::ReadOnlyMapping` 只读映射该文件；映射字节对照与 WASM 路径相同的已发布 SHA-256 常量校验，**任何不匹配 fail-closed（响亮 panic，绝不静默替换不同数值）**。
- 查找顺序：`<exe dir>/` → `<exe dir>/../`（dev `dist/` 根与打包 `Contents/Resources/` 根，使 sidecar 与 bin 子进程共享同一 inode）→ 构建机 `OUT_DIR/texture_noise/`（覆盖 `cargo test`/benches/直接 target 运行）。
- 收益：消除每个原生二进制 `.rodata` 内 ~11.6 MiB 压缩表重复，以及每进程首次触发 ~28.8 MiB 私有堆解压；OS 页缓存仅持一份物理副本，由 backend/prepare/render 共享。
- `build.mjs` 从 cargo build-script 输出定位该资源（host 与 cross-target 根均搜索，取最新非空文件），原子 rename 安装到运行时根；`package.mjs` 将其列入 `extraResource`；`verify-package.mjs` 校验打包字节与构建输出逐位一致且魔数为 `FNL1`；`release-package-bytes.mjs` / `release-package-resources.mjs` 将其归类为 `lut-resource`（数据，非可执行）。

## 4. macOS CoreText 进程内 C ABI（退役外部 Swift 子进程）

- `design-kernel/src/font/macos_outlines.rs` 改为经 `design-native-accel` 的审计 CoreText C 桥（`CTFontCreatePathForGlyph` + `CGPathApply`，`pthread_once` 缓存 PingFang UI face）进程内读取字形轮廓。
- 完全替代原外部 Swift helper `futureox-sketch-font-outlines`（原走 stdin/stdout JSON、固定尺寸字形选择器协议）：**无子进程、无管道超时、无 JSON 往返**。请求仍只含 face 选择器与 glyph 编号，字体文件与文档文本不出进程。
- `build.mjs` 移除 `xcrun swiftc` 编译步骤；打包/校验/资源清单同步移除该 helper。

## 5. 多模式二进制角色分发（基础设施已落地）

- `design-foundation/src/multi_call.rs`：纯函数、有界、`OsString` 端到端的角色分发。角色选择顺序：① 首参 `--role=<backend|prepare|render>`（仅检查首参，绝不与后续选项值混淆）；② 可执行文件名（`design-render`/`design-prepare`，支持硬链接/改名副本）；③ 调用方默认角色。未知角色 fail-closed，绝不静默替换；非 UTF-8 参数对 String 角色 fail-closed。
- `design-desktop-backend/src/main.rs` 为**完整多模式二进制**：链接 backend + prepare(kernel) + render(design-gpu) 三角色，单一物理可执行文件可替代三个子进程并共享 OS 代码页。`bin_entry.rs` 保留各角色原有有界 tokio 运行时与参数契约。
- `design-gpu`/`design-prepare` 的可执行壳为薄分发层：未链接的角色 fail-closed（`design-prepare` 仅链接 kernel，`--role=render/backend` 在此二进制报错而非静默替换）。
- **诚实范围**：本分支落地了多模式分发基础设施与薄壳；`build.mjs` 仍构建并安装三个独立原生二进制（`verify-package` 仍按三名分别校验）。把打包切换为「仅构建 backend 多模式二进制 + 硬链接 `design-render`/`design-prepare` 名」以实际兑现 ~100 MiB 安装包瘦身与代码页共享，涉及 release 验收 / PE 架构校验 / 宿主按名 spawn / packager 硬链接解引用等边界，作为后续独立改动，未在本分支盲改。LUT mmap 已兑现运行时内存共享收益。

## 验证范围（macOS arm64）

- `node scripts/check-repo-contracts.mjs`
- `node scripts/check-license-coverage.mjs`（新增依赖 license notices 覆盖）
- `CARGO_TARGET_DIR=<worktree>/design-studio/target cargo check/test --locked --profile desktop-dev -p futureox-design-noise -p futureox-design-desktop-backend -p futureox-design-gpu -p futureox-design-agent` 及 `--bin design-prepare`
- `bun run --cwd frontend/design-desktop build:host`
- `bun run --cwd frontend/design-client test:render-contracts`

未运行：真实 GPU Electron 验收、打包签名公证、Windows/Linux 实机、启动耗时与内存实测前后对比。上述均待真机复跑，不在本分支 extrapolate。
