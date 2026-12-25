# 2026-12-19 WASM 输入指纹收窄与 zlib-rs 原生限定验证

**集成结论**　#4141 的原方案在 M2 Pro 上缩小了 104,721 字节，但 117.sketch 的 WASM 导入中位耗时在两轮对照中均增加。第一轮从 66.65 ms 增至 67.75 ms，反向复测从 65.48 ms 增至 67.83 ms。集成保留原来的 zlib-rs 解压路径、输入指纹修正和五项直接依赖清理。下文记录试验分支。

## 1. 范围与环境

- **日期**：2026-12-19。
- **平台**：macOS 26.3 arm64（12 核，16 GiB）；多智能体并发负载下使用 `CARGO_BUILD_JOBS=4`、`CARGO_INCREMENTAL=0`、`RUST_TEST_THREADS=2`。Cargo 目标目录为 worktree 内的 `design-studio/target`。
- **工具链**：rustc 1.99.1（LLVM 23.1.1）、cargo 1.99.1、Python 3.14.4、Node v24.12.0。
- **基线**：`origin/main` `70a0646cb`。**候选**：隔离 worktree `/Users/Apple/project/design-kernel/.local/worktrees/perf-wasm-input-graph-20261219`，分支 `perf/wasm-input-graph-20261219`（本地提交，不 push）。
- **边界**：只改构建指纹、Cargo 清单/锁文件、单元测试和验证文档；没有改运行时 Rust 代码。全部 `cargo check/test/tree` 命令带 `--locked --offline`。

## 2. 改动与依据

### 2.1 补入 3 个 `include_bytes!` 字体

| 字体 | 字节 | 生产引用 |
| --- | ---: | --- |
| `frontend/design-client/public/fonts/abeezee/ABeeZee-Italic.ttf` | 47,012 | `design-studio/crates/design-kernel/src/abeezee_font.rs:19-22`，`BUNDLED_ITALIC` |
| `frontend/design-client/public/fonts/abeezee/ABeeZee-Regular.ttf` | 46,016 | `design-studio/crates/design-kernel/src/abeezee_font.rs:23-26`，`BUNDLED_REGULAR` |
| `frontend/design-client/public/fonts/inter/Inter-Regular.ttf` | 411,640 | `design-studio/crates/design-kernel/src/pdf_import.rs:835-839`，`Builder::ensure_helvetica_substitute`（在 `#[cfg(test)]` 之前） |

三个文件合计 **504,668 字节**，已加入 `KERNEL_INPUT_FILES`。测试 `test_embedded_fonts_invalidate_the_reuse_key_individually` 对每个字体逐个断言：写入/修改内容都会改变指纹。当前构建器对缺失的可选指纹文件不抛 Python 异常，而是把它从输入列表里省去，因此删除字体同样会改变指纹，`--if-stale` 不能复用旧产物；之后 cargo 编译会在 `include_bytes!` 处 fail-closed 失败。测试断言了删除前后指纹不同以及真实 checkout 中三个文件确实被哈希。

### 2.2 `KERNEL_INPUT_EXCLUDES`：27 个仅 native 的 Rust 源文件

新增逐文件的 `KERNEL_INPUT_EXCLUDES`，共 **27 个文件 / 387,460 字节**（均在 `KERNEL_INPUT_DIRS` 内，注释逐项说明声明它的模块和 cfg）：

| crate | 文件数 | 字节 |
| --- | ---: | ---: |
| design-kernel | 21 | 295,276 |
| design-runtime | 3 | 57,291 |
| design-native-accel | 1 | 17,602 |
| design-noise | 1 | 12,521 |
| design-color | 1 | 4,770 |

依据是当前源码的模块门控和 wasm32 `cargo check` 的 dep-info：

- `design-kernel/src/lib.rs` 用 `#[cfg(not(target_arch = "wasm32"))]` 门控 `font_splash`、`prepare_bin`、`scene_demand`、`scene_store`、`source_bitmap_pixels`、`source_compile`、`text_drag_profile`；`scene_store.rs` 再声明 `archive`、`archive_envelope`、`dense`、`node_json`、`record_node`、`render_metadata`，`source_compile.rs` 声明 `lazy`。
- `font.rs` 门控 `font/local_sources.rs`（not wasm32）和 `font/macos_outlines.rs`（`target_os = "macos"`）；`interop/convert.rs` 门控 `source_size.rs`；`paint.rs` 门控 `rotated_window.rs`；`preparation.rs` 门控 `source_hit.rs`、`source_snapshot.rs`；`renderer.rs` 门控 `source_bands.rs`。
- `design-color/src/blend.rs` 只在 `test` 或 `feature = "fast-rgba8" + macOS aarch64` 下声明 `rgba8_rows.rs`，wasm32 永不满足。`design-native-accel/src/lib.rs` 门控 `cpu_features.rs`；`design-noise/src/lib.rs` 门控 `lut_resource.rs`；`design-runtime/src/lib.rs` 门控 `document_transport.rs`、`worker_pool.rs` 和（再加 `feature = "video-export"`）`ffmpeg_encode.rs`。
- 2026-12-19 在最终工作树重跑 wasm32 默认特性 `cargo check --profile desktop-dev`，全部 `.d` 的并集命中 `KERNEL_INPUT_DIRS` 内 **529 个 `.rs`**，与排除集合交集为 **0**；`--no-default-features` wasm32 check 命中 **521 个**，交集也是 **0**。native 默认特性 check 的并集覆盖 527 个当前已哈希输入 `.rs`，并覆盖 27 个排除文件中的 26 个（余下 `rgba8_rows.rs` 仅在 `fast-rgba8` macOS aarch64 下编译）。排除后 native 有而 wasm 没有的已哈希 `.rs` 为 **0**。
- 仍有 154 个已哈希 `.rs` 未被 wasm 默认构建引用（53 个 vendor 文件，另 101 个是测试、二进制、`cfg(test)`/未被启用的 feature 模块）。它们不是本轮的 native/wasm cfg 分支，按最小集合原则继续留在指纹里。**没有排除任何 `mod` 声明文件本身**；测试断言 `lib.rs`、`font.rs`、`preparation.rs`、`renderer.rs`、`interop/convert.rs`、`paint.rs`、`blend.rs` 以及各 crate 的 `lib.rs` 仍在哈希输入中。测试还逐文件断言新增、修改、删除任一排除文件都不改变 wasm 指纹。

### 2.3 指纹规模

| 指标 | 基线 `70a0646cb` | 候选 |
| --- | ---: | ---: |
| 哈希输入文件数 | 759 | 735 |
| 哈希输入总字节 | 45,429,089 | 45,551,029 |
| 其中 `.rs` | 710 | 683 |
| 新增字体 | — | 3 个 / 504,668 B |
| 排除 native-only 源文件 | — | 27 个 / 387,460 B |

文件数净变化为 `+3 - 27 = -24`。字节数不只受字体和排除影响：`build-web.py` 自身也在 `KERNEL_INPUT_FILES` 中（脚本自身增加 3,853 B），`Cargo.toml`/`Cargo.lock` 的改动也会计入。

### 2.4 zlib-rs 只留在 native 图

- `design-studio/Cargo.toml` 的 workspace `zip` 从 `features = ["deflate-flate2-zlib-rs"]` 改为 `features = ["deflate-flate2"]`。
- `design-kernel` 和 `design-formats` 都在 `[target.'cfg(not(target_arch = "wasm32"))'.dependencies]` 下新增 `zip = { workspace = true, features = ["deflate-flate2-zlib-rs"] }`。Cargo 统一合并特性：native 仍是 zlib-rs，wasm32 只剩 miniz_oxide。
- `zip` 的 `deflate-flate2` 只拉入 flate2、不选择后端。主图里 png/tiff 的 flate2 默认特性提供 `rust_backend`；为了让独立的 `futureox-design-formats --no-default-features --target wasm32-unknown-unknown` 仍能编译，`design-formats` 另加 **仅 wasm32** 的 `flate2`（`default-features = false, features = ["rust_backend"]`，不是 zlib-rs）。它只作为 zip 的后端特性载体，不直接调用；`[package.metadata.cargo-machete] ignored = ["flate2"]` 带注释说明，避免把 cargo-machete 的“未直接使用”误当成坏依赖。这个配置没有可选的 zlib-rs 回退，native 的 no-default 构建已验证仍走 zlib-rs。
- `design-desktop-backend/Cargo.toml` 的直接 `flate2`（未使用，且无条件启 zlib-rs）已删除。

特征图证据（最终树，`--locked --offline`）：

```text
$ cargo tree --locked --offline --manifest-path design-studio/Cargo.toml \
    --target wasm32-unknown-unknown -p futureox-design-kernel -e normal,build -i zlib-rs
warning: nothing to print.
（stdout 为空，退出码 0）

$ cargo tree --locked --offline --manifest-path design-studio/Cargo.toml \
    -p futureox-design-kernel -e normal,build -i zlib-rs
zlib-rs v0.6.8
└── flate2 v1.1.10
    ├── png v0.18.1
    ...
    ├── tiff v0.11.3
    ...
    └── zip v9.4.1
        ├── futureox-design-formats v0.1.0 (...)
        └── futureox-design-kernel v0.1.0 (...)
```

`futureox-design-formats` 的 wasm32 `-i zlib-rs` 同样只打印“nothing to print.”，native 同样保留 zlib-rs。`cargo tree ... -i flate2 -f '{p} {f}'` 显示 wasm32 的 flate2 特性为 `any_impl,default,miniz_oxide,runtime_detection,rust_backend`（没有 `any_zlib`/`zlib-rs`），native 为 `any_impl,any_zlib,default,miniz_oxide,runtime_detection,rust_backend,zlib-rs`。ZIP 的 API、`CompressionMethod::Stored/Deflated` 选择未改。

### 2.5 清理确认未使用的直接依赖

`cargo machete .`（0.9.2）基线报告 6 个未使用的直接依赖，均已确认源码中无引用（含 tests）后删除：

- `design-kernel`：`zmij`（仍由 `design-gpu-packet` 和 `serde_json` 的依赖引入）。
- `design-runtime`：`sha2`（仍由 `design-native-accel` 引入）。
- `design-desktop-backend`：`flate2`（见 §2.4）。
- `design-mobile-ffi`：`futureox-design-foundation`、`futureox-design-runtime`、`serde_json`（仍经 `futureox-design-kernel` 传递）。

清理后 `cargo machete .` 通过。Cargo.lock 只更新了这些包的 dependencies 列表（6 行删除、1 行新增：`flate2` 从 backend 的依赖列表移到了 formats 的依赖列表）；380 个包的版本和包集合没有变化，因此**不声称编译时间或体积收益**。

## 3. 实际验证

| 命令 | 结果 |
| --- | --- |
| `python3 -m unittest discover -s design-studio/scripts -p test_build_web.py` | 通过：20 tests，0.827s |
| `node --test frontend/design-desktop/test/build-inputs.test.mjs` | 通过：8 pass / 0 fail（未改该文件，仅复验） |
| `node scripts/check-repo-contracts.mjs` | 通过：0 violations |
| `node scripts/check-ratchets.mjs` | 通过：15 ratchets held or fell |
| `git diff --check` | 通过 |
| `cargo check --locked --offline --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib --no-default-features --target wasm32-unknown-unknown` | 通过（dev） |
| `cargo check --locked --offline --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib` | 通过（dev，默认特性） |
| `cargo check --locked --offline --manifest-path design-studio/Cargo.toml -p futureox-design-formats --lib` | 通过（dev，默认特性） |
| `cargo check --locked --offline --manifest-path design-studio/Cargo.toml -p futureox-design-formats --lib --target wasm32-unknown-unknown` | 通过（dev，默认特性） |
| `cargo check --locked --offline --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib --target wasm32-unknown-unknown --profile desktop-dev` | 通过（默认特性，用于重生成 wasm dep-info） |
| 同上 `-p futureox-design-formats --no-default-features`（native / wasm32） | 均通过（确认 flate2 后端特性在独立构建里完整） |
| `cargo check ... -p futureox-design-runtime --lib` / `-p futureox-design-desktop-backend --lib` / `-p futureox-design-mobile-ffi --lib` | 均通过（确认删直接依赖未破坏这些 crate 的 manifest） |
| `cargo test --locked --offline --manifest-path design-studio/Cargo.toml -p futureox-design-formats --lib` | 通过：35 passed（含 `native_fig_inflater_matches_raw_deflate_reference`） |
| `cargo test ... -p futureox-design-kernel --test suite_fig sketch_117_preserves_the_complete_legacy_kiwi_message` | 通过：1 passed，138 filtered out（Sketch 导入 → FIG 导出 ZIP → ZIP 读回） |
| `cargo test ... -p futureox-design-kernel --test suite_image sketch_bitmap_colors_match_native_reference_and_roundtrip_edits` | 通过：1 passed，90 filtered out（Sketch 导出 ZIP → 读回） |
| `cargo machete .`（在 `design-studio` 目录） | 通过：无未使用直接依赖 |
| `cargo tree ... --target wasm32-unknown-unknown ... -i zlib-rs`（kernel 和 formats） | stdout 为空、退出码 0；native 仍保留 zlib-rs（§2.4） |

说明：`design-kernel` 的 `autotests = false`，所以独立测试文件没有各自的 Cargo test target；`fig_wire_compatibility.rs` 通过 `suite_fig` 编译，`color_controls.rs` 通过 `suite_image` 编译。定向测试用测试名过滤运行，未跑完整 suite。

## 4. 未覆盖

- 没有跑全量 `cargo test`、完整 CI 或所有 suite；没有跑 `wasm-bindgen`/`build-web.py` 的生产 WASM 构建，也没有跑 Node/WASM `render-contracts`、Electron、真实 GPU 或实窗验收。
- 没有测 Windows/Linux/iOS/Android 目标；实机范围只有 macOS arm64。未取得编译时间或二进制体积收益测量。
- 没有在 wasm 运行时里实际执行 ZIP 压缩并比较切换 flate2 后端后的压缩字节；只验证了 API/压缩方法未变、依赖图符合预期以及 native ZIP/FIG/Sketch 的定向测试。`cargo tree` 的包集合未因清理未用依赖而减少。
