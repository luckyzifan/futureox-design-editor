# 原生 GPU 浮点上传借用字节视图 · 2026-12-15

## 范围

本次改动对应[跨平台渲染审查](../../doc/futureox-cross-platform-rendering-audit.zh-CN.md) §4.2 与[下一步计划](../../doc/futureox-next-steps.zh-CN.md) §4.2 尚未完成的原生 `floats` 临时数组借用：原生 GPU 在同步提交 `&[f32]` 上传前先由 `floats()` 分配一份 `Vec<u8>` 并复制，再交给 `Queue::write_buffer` / `Queue::write_texture`。小端主机的 `f32` 内存已经是精确的 IEEE-754 小端字节，可以直接只读借用；大端主机必须保留显式 `to_le_bytes` 转换。

## 改动

- [gpu_buffer_simd.rs](../../design-studio/crates/design-native-accel/src/gpu_buffer_simd.rs) 新增并在 [lib.rs](../../design-studio/crates/design-native-accel/src/lib.rs) 导出的 `f32_le_bytes(&[f32]) -> Option<&[u8]>`：
  - 小端返回与输入同地址、同长度（`len * 4` 字节）的只读视图，不分配也不复制。
  - 大端返回 `None`；唯一的 `unsafe`（`core::slice::from_raw_parts`）留在 `design-native-accel` 内部并带 SAFETY 注释，调用方无需 `unsafe`。
- [device.rs](../../design-studio/crates/design-gpu/src/device.rs) 新增私有 `upload_float_bytes` / `upload_float_bytes_for`：小端优先返回 `Cow::Borrowed`，helper 返回 `None` 或强制大端路径时用 `floats()`（`extend_f32_le_bytes` 的显式转换）返回 `Cow::Owned`。
- 下列同步浮点上传点改用该字节视图，不再由调用方生成临时 `Vec<u8>`：
  - `sync_curves` 的新建 buffer 全量上传、`DESIGN_GPU_FULL_UPLOAD` 全量上传与按脏页 span 的 `write_buffer`；
  - `upload_f32` 的全量分支与脏 span 分支；
  - `upload_parameters`（`upload_linear` 经由它上传）；
  - `rewrite_parameters`；
  - `upload_replay_parameters`。
- 把浮点字节累积到自有缓冲区的路径（`extend_floats` 拼 uniform arena、`upload_bytes` 的 `u8` 上传等）保持不变。

## 不变量

- 上传字节与改动前逐位一致，覆盖 `-0.0`、subnormal、NaN payload 以及非 4 倍数的 float 元素个数；不经过数值转换，只改变字节来源。
- 原有有限值及长度/`rect` 校验、校验先于提交顺序、`rewrite_parameters` 先 `submit()` 再写入、脏区 mirror 的按位比较与更新（`resident_curves` / `mirror`）、队列写入偏移、空输入提前返回以及图像键/调整语义均未改变。
- 借用只跨越单次同步 `Queue::write_buffer` / `Queue::write_texture` 调用；wgpu 在该调用内复制上传字节，返回后调用方仍可按原逻辑修改输入。没有新增依赖，也没有修改文件格式、预算或排队顺序。
- 大端仍走 `floats()` 的显式 `to_le_bytes` 回退路径。

## 验证

环境：macOS arm64，rustc 1.99.1（`58cf8f9c3 2026-10-13`），基于 `2593f3ac6` 的隔离 worktree；使用 `--locked --offline --profile desktop-dev`。

```sh
cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-native-accel --lib gpu_buffer_simd
cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --lib
node scripts/check-repo-contracts.mjs
```

结果：`futureox-design-native-accel` 过滤后 **5 passed / 0 failed / 16 filtered out**；`futureox-design-gpu --lib` **77 passed / 0 failed / 2 ignored / 0 filtered out**（2 项 ignored 为真实 GPU adapter 与 release 计时测试，未执行）；仓库契约 **0 violations**。

新增测试：

1. `gpu_buffer_simd::tests::f32_le_bytes_borrows_exact_bits_without_copying_for_edge_values_and_tail_lengths`：对空切片、长度 1/2/3/4/5/7 与 `-0.0`、最小/最大 subnormal、两种 NaN payload 等位型，断言小端视图与 `extend_f32_le_bytes` 及 `to_le_bytes` 逐字节一致，且 `as_ptr()` 与输入 `&[f32]` 相同。
2. `device::tests::upload_float_bytes_borrows_little_endian_and_keeps_explicit_fallback_bytes`：断言小端默认路径是 `Cow::Borrowed` 且地址等于输入、字节与 `floats` / `extend_floats` 一致；用 `upload_float_bytes_for(..., false)` 在本机强制覆盖大端显式转换回退为 `Cow::Owned` 且字节逐位一致；并覆盖空和奇数元素个数。

## 未覆盖

- 未运行真实 GPU 硬件测试、Electron 或整帧基准；没有测量帧时 FPS 或端到端上传耗时。本记录只证明字节视图地址借用与逐位一致性。
- 未在大端实机编译/执行；大端分支由 `upload_float_bytes_for(..., false)` 单测强制路径覆盖，`f32_le_bytes` 的 `None` 分支仅以 `cfg` 条件保留。
- 未改变也不重新验证图像键、预算、生命周期、文件格式或精确导出的其它路径。
