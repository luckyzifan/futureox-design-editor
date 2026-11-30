# 2026-11-29 瓦片指纹精确见证复用

## 范围

原生 `TileCache` 的每节点 SHA-256 仍是 `serde_json` 命令文本加上被引用曲线字的 `to_bits`。缓存只在一份完整 witness 与上次产生该 key 的 witness 逐字节相等时复用这个 key。Witness 记录每一次 `Serialize` 事件的类型、整数宽度、浮点位型（含 `-0`）和字符串字节，再附上同一段曲线字。不相等、写不出或超过 16 MiB 上限时重新计算 JSON key，不用摘要准入。

这不改变合成器、WGSL 或 WebGPU 画布路径。已有瓦片像素预算和内核程序预算没有提高。

## 来源与环境

- 基线：`b8d76fb36872279a820eca4df212e7d7bafa28b7`（`origin/main`，本次 fetch 未前移）。
- 候选实现：`68075f906cb7602f757f59267930dc39facc4620`。
- 工具链：`rustc 1.99.1 (58cf8f9c3 2026-10-13)`。
- 平台：Linux 6.12.113+ x86_64。无 `/dev/dri`，无 `vulkaninfo`。
- 链接：本机需要 `LIBRARY_PATH=/usr/lib/gcc/x86_64-linux-gnu/13` 才能找到 `libstdc++`。该环境设置不进入源码。

## 已运行

默认测试（debug，27 通过，1 个计时用例按 `#[ignore]` 跳过）：

```text
LIBRARY_PATH=/usr/lib/gcc/x86_64-linux-gnu/13 \
  cargo test -p futureox-design-gpu --lib
```

结果：`27 passed; 0 failed; 1 ignored`。其中准入回归包括：

- JSON 变化（含 `0.0`/`-0.0`、相邻 `f64` 位、曲线索引不变时的曲线字）时 witness 字节必须变化。
- 篡改已保存 witness 的一个字节后，不得返回被替换的旧 key，必须等于当场 `node_key`。
- witness 逐字节相等时才返回已保存 key。
- 64 个矩形里，未改节点复用已保存 key，被改节点重新等于 `node_key`。
- 超过字节预算或节点消失时不保留旧 key。

计时（`desktop-dev`，`opt-level = 1`，无 LTO；500 个 `figmaSubpixel` 矩形，960×540；不是 release，也不是硬件帧）：

```text
LIBRARY_PATH=/usr/lib/gcc/x86_64-linux-gnu/13 \
  cargo test --profile desktop-dev -p futureox-design-gpu --lib time_exact_witness \
  -- --ignored --nocapture
```

结果：`compiled=500 cold_ms=2.888 warm_ms=0.684 full_node_key_ms=1.819 witness_bytes=569890 entries=500`。冷路径同时写 witness 并计算 JSON key。暖路径只比较 witness。同一 500 个节点的冷路径 key 与 `node_key` 逐个相等。该数字只说明这条 CPU 指纹路径，不代表瓦片合成或交互帧时间。

## 未运行

- Mac / Metal：`NOT_RUN`。未执行 `design-render --backend metal --compare-cpu`。
- 硬件 GPU 像素、Vulkan、软件 GPU 呈现：`NOT_RUN`（本机没有 GPU 设备节点）。
- 官方 WebGPU 画布：`NOT_RUN`。本改动没有 WGSL 或浏览器画布路径。
- 真实 117、十份导入、G2、G5、GUI：`NOT_RUN`。
- release + Thin LTO 的指纹计时：`NOT_RUN`。上面的毫秒数来自 `desktop-dev`。

像素结论限于：交给瓦片缓存的节点 key 与改动前的 `node_key` 一致，因此脏瓦片集合与改动前的精确 key 算法一致。这不是一次硬件读回。
