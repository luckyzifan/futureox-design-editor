# 原生 GPU 瓦片缓存二维空间格网、O(1) 序号哈希与 ReadbackMapping 析构修复验证报告（2026-12-20）

## 1. 商业架构借鉴与改动内容

本 PR（基于 `origin/main` `20e8e9c43`）参考 **Figma WebGPU Tile Cache**、**Affinity Designer 多瓦片空间哈希** 与 **Skia Graphite 零分配 Pass 哈希** 工程实践，针对 `design-studio/crates/design-gpu/src/tile_cache.rs` 中尚未优化的瓦片键生成与脏区索引热路径做精确等价改造，并修复实测暴露的 `wgpu 30.0.1` 读回析构崩溃：

1. **2D `(col, row)` 空间瓦片格网 + 超大节点溢出表（`InfluenceIndex`）**：
   - 原实现仅按 X 轴 1D 分列，在多画板/长页面场景中单列仍扫描全高所有节点，且一旦 `indexed > 2 * N` 即放弃索引退回 $O(N \times T)$ 全扫描。
   - 升级为受 `MAX_CACHE_TILES` 约束的 2D `(col, row)` 扁平 `Vec<Vec<u32>>` 格网，跨超过 8 块瓦片的背景/大画板节点归入独立有序 `large_nodes: Vec<u32>`，杜绝全画布背景拖垮格网。
   - 提供零分配流式查询 `for_each_influencer(tile, visit)`，对单格桶与 `large_nodes` 做严格升序双指针归并，输出顺序与原 `BTreeMap` 字典序 **100% 一致**、每个瓦片 **0 次 `Vec` 堆分配**。
2. **紧凑序号表替代双份 `BTreeMap` + 背景采样 AABB 联合剔除**：
   - 利用 `GpuScene.nodes` 本身已是字典序 `BTreeMap` 的特性，`node_keys_dense` 返回 `Vec<Key>`、`influence_rects` 返回有序 `Vec<(&str, Rect)>`，彻底消除每帧重建两棵 `BTreeMap` 及 `tile_key` 内每次 $O(\log N)$ 字符串查表。
   - 在 `influence_rects` 中预计算所有背景模糊/玻璃采样器捕获区域的并集 `capture_union`，在 $O(N \times S)$ 扫描前做 $O(1)$ 包围盒早退，并消除内层循环重复的 `scene.nodes.get(*sampler_id)` 与 `BTreeMap::get_mut`。
3. **单次哈希查表与原地指纹缓冲复用**：
   - `TileCache::fingerprint_for` 命中时合并 `get` + `get_mut` 为单次 `get_mut`；`remember` 更新已有节点时原地复用 `entry.witness` 的 `Vec` 容量且跳过 `id.to_owned()`，保持 `fingerprint_bytes` 字节账本完全精确。
4. **修复 `device.rs` 中 `ReadbackMapping::drop` 在 `wgpu 30.0.1` 下的真实 GPU 读回 panic**：
   - 原实现先执行 `Drop::drop` 里的 `self.buffer.unmap()` 后再析构字段 `self.view: wgpu::BufferView`，触发 `wgpu 30.0.1` 断言 `"You cannot unmap a buffer that still has accessible mapped views"`。改为 `view: Option<wgpu::BufferView>` 并在 `drop` 中先释放 `view` 再 `unmap()`（0 净增行）。

## 2. 性能对比与实机 Metal GPU 逐字节对拍

### A. 2,000 节点 / 30 瓦片（2560×3072）/ 8 个背景模糊面板 / 全画布背景（同进程 15 轮交替 A/B 中位数）

命令：`cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --lib tile_cache::tests::time_2d_spatial_influence_and_tile_key_vs_legacy -- --ignored --nocapture`

| 指标 | 原 1D 列索引 + `BTreeMap` | 本 PR 2D 格网 + 紧凑序号 + AABB 剔除 | 加速比 | 比特一致性 |
|---|---:|---:|---:|---|
| 30 瓦片影响与 SHA-256 键生成 | 0.861 ms | **0.483 ms** | **1.78×** | 30/30 瓦片 SHA-256 0 bit 差 |

### B. Apple M2 Pro 真实 Metal GPU 瓦片缓存实时逐字节对拍基准（`benches/tile_cache.rs`，1080p）

命令：`cargo bench --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --bench tile_cache`

| 场景 | 全帧重绘中位数 | 瓦片缓存中位数 | `key_ms` | 像素比对 |
|---|---:|---:|---:|---|
| `move-node`（500 节点，25 轮） | 16.88 ms | **8.67 ms**（11 缓存 / 1 重绘） | 0.93 ms | 逐字节 0 误差 |
| `fill-change`（500 节点，25 轮） | 16.19 ms | **8.17 ms**（11 缓存 / 1 重绘） | 0.94 ms | 逐字节 0 误差 |
| `move-node`（1,500 节点，15 轮） | 16.48 ms | **9.46 ms**（11 缓存 / 1 重绘） | 1.13 ms | 逐字节 0 误差 |
| `fill-change`（1,500 节点，15 轮） | 19.24 ms | **9.55 ms**（11 缓存 / 1 重绘） | 1.12 ms | 逐字节 0 误差 |

## 3. 验证记录

| 检查项 | 命令 | 结果 |
|---|---|---|
| `design-gpu` 全量单元测试 | `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --lib` | **通过（86 passed, 0 failed, 3 ignored）** |
| **Apple Metal 真实 GPU 硬件集成对拍** | `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --features hardware-tests --test native tile_cache -- --nocapture` | **通过（`dirty_tile_cache_matches_full_render_byte_for_byte` 8/8 步 0 byte 差）** |
| **Apple Metal 真实 GPU 实时基准对拍** | `cargo bench --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --bench tile_cache` | **通过（4 组场景全部 0 byte 差）** |
| 独立库编译检查 | `cargo check --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --lib` | **通过（`tile_cache.rs` 0 警告）** |
| 仓库契约检查 | `node scripts/check-repo-contracts.mjs` | **通过（0 违规）** |

## 4. 诚实验证边界

- 以上测试与基准均在 macOS Apple M2 Pro（Metal 真实 GPU，`desktop-dev` profile）本地执行，覆盖真实 GPU 脏瓦片读回、逐字节一致性与键生成微基准；
- 尚未在 Windows DX12 / Linux Vulkan 物理 GPU 上重复运行 `benches/tile_cache.rs` 或打包后 Electron 端到端基准。
