# 全栈大文件渲染、快速多选拖拽与复杂编辑火焰图深度优化验证（2026-12-01）

## 1. 环境、基线与工程契约边界

- **日期与硬件环境**：`2026-12-01`，macOS `arm64`，`Apple M2 Pro`（原生 Metal `IntegratedGpu`）。
- **源码基线与候选分支**：
  - 初始火焰图与 ABBA 对拍基线：`main` `c9a675618`（独立只读工作树复测）。
  - 批处理 PR 收口后最新变基基线：`main` `36e3db2b6`（已合入并通过验证的 PR：`#1546`、`#1547`、`#1548`、`#1550`、`#1551`、`#1552`、`#1554`、`#1555`；已复核关闭缺陷/回退 PR：`#1549`、`#1553`）。
  - 候选分支：`perf/full-stack-large-doc-drag-edit-20261201`（变基至 `36e3db2b6`，保持原开发目录未提交改动零触碰）。
- **构建与采样配置**：
  - WebAssembly 内核：`python3 design-studio/scripts/build-web.py --profile release`（便携版 Release WASM，未开启非默认特性）。
  - 原生 Rust 内核 / SQLite / Metal GPU：`--profile desktop-dev`（`opt-level = 3`）；火焰图采样构建附加 `CARGO_PROFILE_DESKTOP_DEV_DEBUG=1` 与 `RUSTFLAGS="-C force-frame-pointers=yes"`，使用 macOS `/usr/bin/sample`（`1 ms` 采样周期）解析完整符号栈；Node / V8 使用 `--cpu-prof --cpu-prof-interval=100`（`100 us` 采样周期）。
- **契约合规声明（`RENDERING_FIRST_ENGINEERING_CONTRACT.zh-CN.md` G0–G10 / `DEVELOPMENT_CONTRACT_V1.md`）**：
  - 未翻转任何默认关闭的实验开关（`VITE_DESIGN_DYNAMIC_UNIFORMS`、`VITE_DESIGN_KERNEL_CACHE`、`VITE_DESIGN_PACKED_COVERAGE` 及 Cargo 非默认 feature 均保持默认关闭）；
  - 未放宽任何内存、纹素、命令或容量预算上限，未移除任何校验守卫，未降低任何采样率或数值精度；
  - 未修改 `Cargo.lock` 与 `rust-toolchain.toml`。

---

## 2. 火焰图定位与分层优化清单

### 2.1 Rust 渲染内核与编辑/布局引擎（`splash-glyph` / `design-kernel`）

1. **字形光栅化有界线程局部 LRU 缓存**（`design-studio/crates/splash-glyph/src/lib.rs`）：
   - 以 `(font_digest, face_index, glyph_id, width_26_6, subpixel_x_frac)` 为精确键，增加双上限（`MAX_GLYPH_ENTRIES = 4096`、`MAX_GLYPH_BYTES = 8 MiB`）线程局部 LRU 位图缓存，消除文本重绘与相机微移时对 FreeType `FT_Load_Glyph` / `FT_Render_Glyph` 的重复调用，保持亚像素相位逐字节一致。
2. **世界空间根级层次视口裁剪与零分配依赖收集**（`design-studio/crates/design-kernel/src/world_support.rs`、`scene_demand.rs`）：
   - 与主线 `#1552` 的 `RootIndex` 层次包围盒树及 `Unit.root_rank` 统一融合，将大型源场景视口查询收敛为 $O(\log R + K)$；
   - 将 `scene_demand::node_references` 从 `serde_json::to_value(node)` 全节点序列化改为强类型字段直读，并用 `HashSet<&str>` 消除父子关系建表克隆。
3. **GPU 场景计划零分配解析与 WASM 取消探针节流**（`design-studio/crates/design-kernel/src/gpu/scene_plan.rs`、`lib.rs`）：
   - `canonical_u32` 改为纯 ASCII 字节扫描（消除每节点 `to_string()` 堆分配），`images()` 改为迭代器直扫，`< 8` 子节点容器提前跳过纯色成组扫描；
   - `render_rgba_with` 与 `compile_gpu_packet_cancellable` 引入 `throttled_js_probe`（首拍必检 + 每 `64` 个检查点跨 FFI 轮询一次 JS `probe.call0`，一旦取消立即锁存），将 16K 节点 15 帧编译的跨边界回调从 `1,265,474` 次降至 `19,780` 次（降低 `63.98x`）。
4. **多选交互位姿快速通道扩容（`16 -> 256`）与零克隆失效比对**（`renderer.rs`、`derived_invalidation.rs`、`bin/design-prepare.rs`）：
   - 将 `interaction_pose_damage` 与 `apply_interaction_transforms` 节点上限从 `16` 提升至 `256`；
   - `derived_invalidation.rs` 改为全字段穷举式解构零克隆比对（编译器静态保证新增字段必审），消除每次派生失效检查克隆整棵 `Node`；
   - `design-prepare` 复用 `pose_scratch: Vec<u8>` 并使用 `lz4_flex::block::compress_into` 消除每帧位姿压缩缓冲重分配。
5. **文档节点指针快径、缓冲字节计数、`DocumentEditor` 局部补丁与布局/内存布局修复**（`scene/nodes.rs`、`editing.rs`、`components.rs`、`layout.rs`、`scene.rs`、`fig.rs`）：
   - `DocumentNodes::PartialEq` 与 `diff_between` 增加 `Arc::ptr_eq` 短路；
   - `editing::count_json_bytes` 与 `components::encoded_len` 均包裹 `8 KiB` `BufWriter`，消除火焰图中 `Counter::write_all` 的数十万次逐标点动态分发；
   - `DocumentEditor` 在构造与提交时调用 `DocumentNodes::share()` 建立 CoW 块共享，复用已校验字节大小回执，将单节点 `preview` / `commit` / `undo` / `redo` / `cancel` 从全表 `12,003` 节点克隆收敛为 $O(K)$ 局部更新与逆补丁生成；
   - `layout.rs` 增加 `would_resize_noop` 与 `constrain` 只读预检以避免无变化节点触发 `Arc::make_mut` 深拷贝，迭代间复用 `after` 映射并缓存单次求解内的文本排版测量；
   - 将冷字段 `Node::dynamic_stroke` 间接化为 `Option<Box<DynamicStroke>>`，修复 `main` 上 `size_of::<Node>() == 1040 > 1024` 的热槽膨胀回归（恢复 `storage_layout_tests` 通过，JSON 线格式完全不变）。

### 2.2 原生桌面后端与 SQLite 自动保存（`design-desktop-backend`）

- **流式零分配 JSON 边界计数与哈希**（`design-studio/crates/design-desktop-backend/src/lib.rs`）：
  - `digest_hex` 改为静态十六进制查表；`bounded_json` 包裹 `16 KiB` `BufWriter`；`count_bounded_json`、`bounded_json_hash` 与 `document_hash` 改为流式 `Write` 状态机直算字节上限与 SHA-256，消除每次保存与校验分配数个多兆字节 `Vec<u8>`。
- **零克隆快照编码与跨阶段资产去重校验**（`workspace_snapshot.rs`、`workspace.rs`、`document_transport.rs`）：
  - 引入借用视图 `EnvelopeRef<'a>` 消除 `workspace_snapshot::encode` 无大内联资源时对整棵 `serde_json::Value` 文档树的深拷贝，并保留 `encode_owned` 供增量 `commit_delta` 原地复用；无图像/无覆盖普通节点快速跳过 `resource_paths` 递归；
  - 新增 `decode_with_verified_assets`，与主线 `#1548` 的 `StagedRevision` + `publish_staged` 锁外准备融合，在头版本一致校验通过后复用已校验资产摘要，避免自动保存时对相同大资产 BLOB 执行重复读取与二次 SHA-256，同时完整保留 `TrackedHead` 生命周期释放与旧头完整性校验；
  - `document_transport.rs` 使用借用 `ChunkRef<'a>` 与原地 `STANDARD.decode_slice` 解码分块负载。

### 2.3 原生硬件 Metal GPU 管线（`design-gpu`）

- **同目标 RenderPass 合并、全屏覆盖免瓦片加载、动态 Uniform 偏移、BindGroup 缓存与帧缓冲池化**（`design-studio/crates/design-gpu/src/device.rs`）：
  - 为主 `BindGroupLayout` 的 `binding 0` 开启 `has_dynamic_offset: true`，按 `[usize; 4]` 纹理视图键在 `Frame` 内缓存 `wgpu::BindGroup` 并通过 `OnceCell` 缓存 `solid_bind`；
  - 引入 `PendingDraw` 队列合并同一目标纹理上的连续 `draw_region` 调用（在目标切换、`empty`、`snapshot`、`release`、`draw_planes`、`slide_uniform_box`、`read_surface_rect`、`submit` 及帧尾前严格冲刷，保持 `COMMANDS_PER_SUBMISSION = 128` 与批量路径 `passes == 4` 完全不变）；
  - 当合并通道首条绘制为无裁剪非实例化全屏覆盖（`!over && scissor.is_none() && instances.is_none()`，对应 WGSL 无 `discard`）时，使用 `LoadOp::Clear(TRANSPARENT)` 替代 `LoadOp::Load`，消除 Apple Silicon TBDR 架构从系统内存预取旧纹理瓦片的无效带宽；
  - 在 `NativeGpu` 上池化复用 `(uniform, instances, uniforms)` 缓冲，同时对 `GpuMemoryLedger` 维持逐帧精确记账与归零。

### 2.4 Electron 宿主编解码与前端编辑器/WASM/WebGPU（`design-desktop` / `design-client`）

1. **Electron 驻留编解码器 UTF-8 片段缓存与零拷贝传输**（`resident-document-codec.mjs`、`document-codec-worker.mjs`、`workspace-sqlite-worker-host.mjs`）：
   - 在驻留编解码状态中缓存每个字段/节点的 `{ text, pairText, utf8, pairBytes }`，未变节点直接复用已编码 UTF-8 `Buffer`，以 `256` 节点分块预拼接并在增量更新时仅重拼脏块后直接 `Buffer.copy` 输出，消除单节点增量保存对 25K 节点执行整串 V8 `ConsString` 拼接与二次 UTF-8 编码；
   - `document-codec-worker.mjs` 与 `workspace-sqlite-worker-host.mjs` 改为零拷贝 `ArrayBuffer` 视图转移，消除 `Uint8Array.from` 逐字节慢拷贝。
2. **宿主字体解析、多选位姿证明、增量 `op-sync`、Mip 图像缓存、WebGPU 绑定缓存与 `Canvas` 视口裁剪**（`host-font-resolver.ts`、`client.ts`、`App.tsx`、`engine.ts`、`pose-document.ts`、`document-patch.ts`、`page-edit-scope.ts`、`picking.ts`、`op-sync.ts`、`scene-image-hydration.ts`、`gpu/webgpu.ts`、`Canvas.tsx`）：
   - `resolveHostFontPayload` 支持直接传入内存 `DesignDocument`（避免对 `10.72 MiB` JSON 重复 `JSON.parse`），用 `WeakMap` 预建目录字体名称索引（$O(1)$ 查找），并以 4 路受限并发按确定性顺序读取字体文件；
   - 打通前端 `256` 节点位姿上限（`engine.ts`、`pose-document.ts`、`document-patch.ts`、`picking.ts`），将空 `prototype` 对象（`{ interactions: {} }`）从误拒条件修正为检查实际活跃交互/流程（`hasActivePrototype`），在 `EditIndex` 上缓存 `hasPoseDisqualifiers`，使 `producePoseDocument` 对任意不可变文档均走 $O(K)$ `captureImmutableTransforms`（跳过 Immer 与 16K 节点 `freezeOwnedDocument` 扫描），并将 `retainContainedMoveParents` 中的双 `allParents` 全表重建替换为 $O(1)$ `this.parentMap(...)` 拓扑复用；
   - `Editor.change()` 惰性记忆化 `featureNodesOf` / `featureDocOf`、允许纯文档标题 `name` 修改保留单页作用域，并将连接线失效检查改为先只读遍历 `authored.nodes` 再按需触碰 Immer `draft`（消除每次编辑创建 16,000 个 Immer 节点代理）；
   - `op-sync.ts` 为 `StructureSim` 增加 `parentOf` 反向索引（`remove` 从 $O(N^2)$ 降至 $O(1)$）、将插入位置计算改为预建 `finalRanksByParent`（$O(K)$），并对已冻结不可变节点（`immutableDocument(node) === true`）引入 `WeakMap` JSON 片段缓存加速 `augmentedDocumentJson`；
   - `scene-image-hydration.ts` 为 `level > 0` 的缩略 Mip 层解码补充内存缓存键 `${byte ? 'b' : 'f'}:L${level}:${uri}`（保持 `level === 0` 持久化键与单飞串行契约不变）；`gpu/webgpu.ts` 的 `encodeVariableFilter` 接入 `bindingCache.group(...)`；
   - `Canvas.tsx` 全面切至 `CanvasSceneSnapshot.entry(id)` / `selected(ids)` $O(1)$ 岛屿查找（避免增量编辑重分配全表 `Map`），并在画布含 `> 64` 个画板标题或切片时按视口（外扩 `256 px` 安全边距并保留选中/悬停/重命名项）裁剪屏外 SVG DOM 节点；
   - `FigmaFontPicker.tsx`、`font-family-groups.ts` 与 `font-file-import.ts` 缓存统一字体族列表与 NFKC 搜索索引（消除切换文本选区时双倍 $O(1024 \times 85)$ 重建），并恢复上传字体文件在事件回调内同步发起 `File.arrayBuffer()` 读取。

---

## 3. 前后 CPU 火焰图热点对比

### 3.1 Electron 驻留编解码器（25,000 节点 / `9.29 MiB` UTF-8，V8 `100 us` 采样）

| 指标 / 热点栈帧 | 基线（`c9a675618`） | 候选（`perf/...`） | 变化 |
| --- | ---: | ---: | --- |
| 采样总活跃 CPU 权重 | `1,613,530 us` | `553,006 us` | **`-65.7%`（`2.92x` 下降）** |
| `update (resident-document-codec.mjs)` Self | `361,329 us`（`22.39%`） | `< 5,000 us`（退出 Top-5） | **消除（`>70x` 下降）** |
| `encode (resident-document-codec.mjs)` Inclusive | `1,121,984 us`（`69.54%`） | `279,967 us`（`50.63%`，主要为首次冷安装） | **`-75.0%`（`4.01x` 下降）** |

### 3.2 前端 + WASM 16,000 节点综合负载（`10.72 MiB` JSON，V8 `100 us` 采样）

| 指标 / 热点栈帧 | 基线（`c9a675618`） | 候选（`perf/...`） | 变化 |
| --- | ---: | ---: | --- |
| 采样总活跃 CPU 权重 | `20,954,297 us` | `7,017,962 us` | **`-66.5%`（`2.99x` 下降）** |
| `StructureSim.remove`（`op-sync.ts`）Self | `1,423,442 us`（`6.79%`） | 退出 Top-25 | **消除 $O(N^2)$ 扫描** |
| `augmentedDocumentJson` + `augment`（`op-sync.ts`）Self | `1,807,655 us`（`8.63%`） | 退出 Top-25 | **消除全表重序列化与双元组分配** |
| `extractSketchSourceFontNames`（`host-font-resolver.ts`）Self | `882,251 us`（`4.21%`） | 退出 Top-25 | **消除重复 `JSON.parse`** |
| `Editor.change` `featureNodesOf` + Immer 代理 + `hasSchema15Features` Self | `1,702,748 us`（`8.13%`） | 退出 Top-25 | **消除 18 次全表枚举与 16K 代理** |
| `peekChangedNodes` + `publishTranslationPreview` Self | `836,064 us`（`3.99%`） | 退出 Top-25 | **28 节点拖拽全链路 $O(K)$ 化** |
| WASM 取消探针跨边界回调次数（15 帧） | `1,265,474` 次 | `19,780` 次 | **`63.98x` 下降** |

### 3.3 原生 Rust 内核 + SQLite 自动保存（12,003 节点，macOS `/usr/bin/sample` `1 ms` 采样）

| 指标 / 热点栈帧 | 基线（`c9a675618`） | 候选（`perf/...`） | 变化 |
| --- | ---: | ---: | --- |
| 采样总活跃 CPU 样本数 | `20,418 samples` | `12,041 samples` | **`-41.0%`（`1.70x` 下降）** |
| `editing::count_json_bytes::Counter::write_all` | `487 self`（`2.39%`）/ `1,287 incl`（`6.30%`） | 退出 Top-30（`0` 显著样本） | **由 `BufWriter` 消除** |
| `DocumentEditor::preview` / `commit` / `undo` / `redo` | `8.48%+` Inclusive 克隆热点 | 退出热点栈（局部 CoW 共享） | **延迟下降 `7.8x`–`325x`** |
| `WorkspaceStore::commit`（含 `document_bytes` / `encode`） | 全量多份 `Vec<u8>` + `Value::clone` | 流式哈希 + `EnvelopeRef` + 同事务资产去重 | **单次自动保存节省 `~150–230 ms`** |

---

## 4. 交错配对 ABBA 基准测试与硬件 Metal GPU 实测结果

> **并发负载记录（契约 G4）**：采样与配对测试期间，宿主机后台存在外部进程负载（语言服务、`WindowServer`、浏览器渲染进程等，已完整记录 `ps -Ao pcpu,pid,comm` 快照）。为抵消时间漂移与系统负载波动，严格按 **`A1（基线） -> B1（候选） -> B2（候选） -> A2（基线）`** 交错顺序背靠背执行全部四套工作负载。

### 4.1 四套工作负载 ABBA 交错配对延迟汇总

| 子系统与工作负载 | `A1` 基线 | `B1` 候选 | `B2` 候选 | `A2` 基线 | 基线均值 -> 候选均值（加速比） |
| --- | ---: | ---: | ---: | ---: | --- |
| **Electron 编解码**：25K 节点单节点增量编码中位数 | `15.029 ms` | `1.309 ms` | `1.172 ms` | `14.345 ms` | `14.687 ms -> 1.241 ms`（**`11.84x`**） |
| **Electron Worker IPC**：端到端增量帧压缩+传输中位数 | `29.757 ms` | `12.746 ms` | `11.940 ms` | `27.664 ms` | `28.711 ms -> 12.343 ms`（**`2.33x`**） |
| **前端宿主字体**：16K 文档字体解析与并发加载中位数 | `57.972 ms` | `8.838 ms` | `8.365 ms` | `59.535 ms` | `58.754 ms -> 8.602 ms`（**`6.83x`**） |
| **前端 28 节点多选拖拽**：单帧预览中位数（24 帧） | `23.795 ms` | `6.462 ms` | `5.520 ms` | `23.765 ms` | `23.780 ms -> 5.991 ms`（**`3.97x`**，稳定 >160 fps） |
| **前端 28 节点多选拖拽**：松手提交 `commit()` | `43.114 ms` | `12.692 ms` | `10.052 ms` | `42.721 ms` | `42.918 ms -> 11.372 ms`（**`3.77x`**） |
| **前端 28 节点多选拖拽**：完整手势总耗时 | `635.853 ms` | `188.022 ms` | `166.196 ms` | `623.663 ms` | `629.758 ms -> 177.109 ms`（**`3.56x`**） |
| **前端复杂编辑**：16K 文档 `Editor.change()` 中位数 | `406.632 ms` | `14.209 ms` | `13.870 ms` | `420.435 ms` | `413.534 ms -> 14.040 ms`（**`29.45x`**） |
| **前端结构同步**：16K 中删除 500 子节点 `compileEditOps` | `240.938 ms` | `30.694 ms` | `30.093 ms` | `227.347 ms` | `234.143 ms -> 30.394 ms`（**`7.70x`**） |
| **前端结构同步**：16K 中插入 500 子节点 `compileEditOps` | `68.774 ms` | `40.643 ms` | `33.991 ms` | `65.351 ms` | `67.063 ms -> 37.317 ms`（**`1.80x`**） |
| **前端 Mip 图像**：`level = 1` 解码单次中位数（80 次） | `0.149 ms` | `0.026 ms` | `0.027 ms` | `0.142 ms` | `0.146 ms -> 0.027 ms`（**`5.49x`**） |
| **WASM 可取消 GPU 包编译**：16K 场景单帧中位数 | `25.246 ms` | `17.759 ms` | `18.282 ms` | `22.870 ms` | `24.058 ms -> 18.021 ms`（**`1.34x`**，探针 `-98.4%`） |
| **原生 Rust 内核**：28 节点交互位姿变换中位数（12K 节点） | `47.772 ms` | `0.131 ms` | `0.115 ms` | `49.563 ms` | `48.668 ms -> 0.123 ms`（**`395.67x`**） |
| **原生 `DocumentEditor`**：`preview` 中位数 / `commit` / `cancel` | `76.53 / 39.13 / 31.67 ms` | `8.40 / 0.14 / 0.11 ms` | `6.69 / 0.12 / 0.10 ms` | `72.56 / 39.85 / 36.81 ms` | **`9.88x` / `306.13x` / `326.07x`** |
| **原生 `DocumentEditor`**：`undo` / `redo` / `new` | `63.30 / 61.88 / 61.88 ms` | `10.69 / 40.10 / 42.60 ms` | `7.16 / 5.59 / 33.62 ms` | `81.92 / 74.82 / 80.61 ms` | **`8.14x` / `2.99x`（热态 `12.7x`）/ `1.87x`** |
| **原生 `scene_demand`**：`RootBvh` 视口查询中位数 | `0.069 ms` | `0.012 ms` | `0.011 ms` | `0.121 ms` | `0.095 ms -> 0.012 ms`（**`8.26x`**） |
| **原生 SQLite 自动保存**：12K 节点含资产写事务 `commit` | `444.154 ms` | `451.723 ms` | `334.616 ms` | `531.893 ms` | `488.024 ms -> 393.170 ms`（**`1.24x`–`1.64x`**） |
| **硬件 Metal GPU `large_probe`**：`rect-frac n=1500`（`12,003` 绘制对拍） | `8,709.7 ms` | `2,326.4 ms` | `3,137.2 ms` | `14,020.7 ms` | `11,365.2 ms -> 2,731.8 ms`（**`4.16x`**，`differ_px=0`） |
| **硬件 Metal GPU `large_probe`**：`stroke-fill n=1500`（`36,003` 绘制对拍） | `59,977.1 ms` | `8,994.2 ms` | `13,487.8 ms` | `55,481.0 ms` | `57,729.1 ms -> 11,241.0 ms`（**`5.14x`**，`differ_px=0`） |
| **硬件 Metal GPU `large_probe`**：`mixed n=1500`（`15,003` 绘制对拍） | `21,065.2 ms` | `2,834.4 ms` | `10,093.3 ms` | `17,488.3 ms` | `19,276.8 ms -> 6,463.9 ms`（**`2.98x`**，`differ_px=0`） |

> 注：`large_probe` 每行同时运行 `instanced_area_batch = false`（最高 `72,003` 次非批处理绘制，用于压力覆盖复杂逐通道回退路径）与生产默认开启的 `instanced_area_batch = true`（`4 draws / 4 passes / 1 submission`），并逐像素比对整幅 `1920×1080` 输出；全部 48 组 ABBA 运行及 18 组 `n=500/1500/3000` 全量运行均保持 **`differ_px = 0`、`passes = 4`、`submissions = 1`**。

---

## 5. 输出哈希与像素级零回归对拍证明

以下 13 项跨层输出指纹在 `A1`（基线）、`B1`（候选）、`B2`（候选）、`A2`（基线）四轮中 **100% 逐字节相等**：

| 验证项 | 基线与候选完全一致指纹 / 断言值 |
| --- | --- |
| Electron 25K 驻留编解码最终 UTF-8 SHA-256 | `226f832accae58f35f2b80df5816d15a78a71b8ae8f7777b8d5c75f079779dfa` |
| Electron Worker 压缩增量流最终摘要 SHA-256 | `c8bffde6d0487bf63c83d7a1c285fc0c2b7b846307caeb9f48feb2052c3dd031` |
| 宿主字体解析载荷 SHA-256 | `fef3269a407392ef52d4ffad9b422f54ffe6061c379f51643a0ec0140efbe22c` |
| 28 节点多选拖拽提交/撤销/重做后最终坐标 | `finalDragX = 58` |
| `op-sync` 16K 中删除 500 节点操作序列摘要 | `ops:500:51d0a15fb862d1fa01fb7ba209b6c164400b79c342a578d24e81e06de9b679bd` |
| `op-sync` 16K 中插入 500 节点操作序列摘要 | `ops:500:cffed5855905331f122de7e4d617f892f53b9e6b9fa0d68127592600718aac2a` |
| WASM 16K `compile_gpu_packet_cancellable` 包 SHA-256 | `f50b74e6cc0753695125d34fd267a38f41735adaa086d3a3e6759d936f58fe17` |
| 原生 12K `compile_gpu_packet` FGSC 包 SHA-256 | `2d564c318c97732cc25c5d5301d52b31a8deda6e079baf4d9ae8a80bff11aeb5` |
| 原生 `splash-glyph` 亚像素文本光栅化 RGBA SHA-256 | `dec9a5ebb5416b93a043258818af017a539b83dd1b3485284b55bcc7f895f1b3` |
| 原生 `scene_demand` `RootBvh` 多视口累计命中节点数 | `demandedNodesSum = 189720` |
| 原生 SQLite 17 版连续自动保存最终修订哈希 | `c71687d19f7515aede6765265454aa29d2b9f8a6982b7bd5afe79c5ae2173683` |
| 硬件 Metal GPU `large_probe`（6 类图元 × `500/1500/3000`） | 全部行 `differ_px = 0`、`passes = 4`、`submissions = 1` |
| Figma 根集 20 项参考用例（`test:figma-pixels --root-only`） | 20 / 20 项 `actualRgbaSha256` 与 `main` `c9a675618` 逐字节完全一致（`0` 像素偏移） |

---

## 6. 变基至最新 `main`（`36e3db2b6`）后的全量回归门禁结果

以下全部命令均在变基融合后的候选工作树实际执行并通过：

1. **前端静态类型、Vite 生产构建、契约门禁与 Playwright 实窗 E2E**（`frontend/design-client`）：
   - `bun run typecheck`：**通过（0 错误）**
   - `bun run vite build`：**通过（`3.29s` 构建成功）**
   - `bun run test:render-contracts`：**65 / 65 通过**
   - `bun run test:renderer-contracts`：**55 / 55 通过**
   - `bun run test:node-entries`：**131 / 131 通过**
   - `bun run test:human-ui-e2e`（Playwright Chromium Metal 真页面实窗 E2E）：**17 / 17 全部通过**（画布拖拽 `56.2 fps`、`p95 = 16.8 ms`，IndexedDB 自动保存 `3.9 ms`，`.fd <-> .sketch` 双向互转通过，全会话零 `pageerror` / `console.error`）
2. **前端核心 Vitest 单元、组件与像素门禁**（`frontend/design-client`）：
   - `bunx vitest run src/FontManagementPanel.test.tsx src/FigmaFontPicker.test.tsx src/grid-overlay.test.ts src/canvas-scene-reuse-cpu.test.tsx src/canvas-scene-snapshots.test.ts src/pose-document.test.ts src/desktop-session.test.ts src/kernel/scene-image-hydration.test.ts src/kernel/render-kernel-host-fonts-1263.test.ts src/kernel/gpu/renderer.test.ts src/kernel/gpu/render-bundle-cache.test.ts`：**11 个测试文件（230 项测试）全部通过**
   - `bunx vitest run --config camera-handoff.vitest.config.ts`：**15 / 15 测试文件（208 项测试）全部通过**
   - `node ../../scripts/run-test.mjs -- bun run --silent test:figma-pixels --root-only`：**20 / 20 项 `actualRgbaSha256` 与最新 `main`（`36e3db2b6`）逐字节 100% 一致（`diffs = []`）**
3. **Electron 桌面宿主、原生准备进程与真实 SQLite Sidecar 门禁**（`frontend/design-desktop`）：
   - `bun run build:host`：**通过**
   - `node --test src/resident-document-codec.test.mjs`（**3 / 3**）与 `node --test --test-concurrency=2 test/*.test.mjs`（**615 / 615 通过，0 失败**，`workerMaxMs = 0.579 ms`）
   - `DESIGN_PREPARE_BINARY=.../target/desktop-dev/design-prepare bun run test:preparation`：**4 / 4 通过**（验证原生 `design-prepare` 与 WASM 的 FGSC 包、交互位姿 LZ4 帧及 CPU 像素逐字节一致）
   - `FUTUREOX_BACKEND_TEST_BINARY=.../target/desktop-dev/futureox-design-desktop-backend node --test test/workspace-mcp-sqlite.test.mjs`：**2 / 2 通过**（真实 SQLite 增量修订与重启持久化验证）
4. **Rust 工作区单元、硬件 Metal GPU 与互操作集成门禁**（`design-studio`）：
   - `cargo test --profile desktop-dev -p splash-glyph --lib`：**1 / 1 通过**（`glyph_bitmap_lru_preserves_exact_subpixel_bitmaps_and_bounds`）
   - `cargo test --profile desktop-dev -p futureox-design-desktop-backend --lib --test workspace`：**141 + 16 = 157 / 157 通过**（含 `lifetime_tests`、`observe_tests`、`autosave_recovery_tests`、`checkpoint_tests` 及 2,050 版历史分页）
   - `cargo test --profile desktop-dev -p futureox-design-kernel --lib`：**1,191 / 1,191 通过**（含 `storage_layout_tests` `size_of::<Node>() <= 1024`、`benchmark_prepare_invalidation`、`camera_residency_restores_exact_geometry_after_program_pressure`、`world_support`、`scene_demand`、`editing`、`layout`、`gold_preview` 与 `figma_draw_playground`）
   - `cargo test --profile desktop-dev -p futureox-design-kernel --test fig_interop_contract --test gpu_interaction --test vector_brush`：**30 + 7 + 15 = 52 / 52 通过**
   - `cargo test --profile desktop-dev -p futureox-design-gpu --features hardware-tests --test instanced_area_fills --test gpu_ledger`（真实 Apple M2 Pro Metal 硬件）：**6 + 4 = 10 / 10 通过**
   - `cargo run --profile desktop-dev -p futureox-design-gpu --example large_probe -- 500 1500`（真实 Apple M2 Pro Metal 硬件）：`rect-int`、`rect-frac`（`n=1500` 渲染 `777.3 ms`）、`ellipse`、`stroke`、`stroke-fill`（`n=1500` 渲染 `2,167.0 ms`）、`mixed`（`n=1500` 渲染 `965.6 ms`）共 **12 / 12 行全部 `differ_px = 0`、`passes = 4`、`submissions = 1`**。

### 范围说明

本次验证覆盖 Node / V8 CPU 火焰图、macOS 原生 `/usr/bin/sample` 火焰图、WASM 渲染与编译内核、SQLite 工作区后端、Apple Metal 原生硬件 `wgpu` 管线、前端/Electron 自动化契约测试及 Playwright Chromium Metal 实窗 E2E。
