# Hug 文本锚点在结果不可能改变时跳过 bidi 分析 · 2026-12-23

## 范围与基线

- 分支 `perf/layout-skip-zero-delta-text-anchor-1223`，基线 `origin/main` `50df0c5858726f0874ee99f36ed41edca607704d`；实现、差分测试、基准测试与本文档在同一提交。
- 平台：macOS（arm64）、Apple M2 Pro（12 核）、16 GB，与其它构建和类型检查共用，并且重载：测试与计时期间 1 分钟负载均值在 13 到 64 之间，交换区接近用满。rustc 1.99.1，`desktop-dev` profile，`CARGO_BUILD_JOBS=4 RUST_TEST_THREADS=2`。Node v26.0.0 只用于仓库门禁脚本。
- 改动只在 `design-studio/crates/design-kernel/src/layout.rs` 的三个函数：`text_anchor_factor`、`resize`、`would_resize_noop`（基线第 609–668 行，分支第 609–683 行）。文件 3369 → 3385 行（ratchet 记录的上限是 3387）。与 #5609 改动的区域（第 9 行、1892–2820、3049–3240 行）不相交；#5609 保留了同样的 `would_resize_noop(cur, cur.width, cur.height)` / `resize(n, n.width, n.height)` 重放写法，所以两者可以叠加。
- 差分与基准测试在 `src/layout/text_anchor_direction_tests.rs`，沿用它已有的 `#[cfg(test)]` 挂载方式。测试代码不计入 ratchet。
- 测量跨过了本地午夜；文件名沿用任务指定的日期。

## 改动

成本从哪里来（读代码得出）：

- `TextStyle` 默认 `align: "start"`、`direction: "auto"`（`design-model/src/text_types.rs`），所以 `text_anchor_factor` 每次被调用都对 `n.text` 做一遍完整的 UAX#9（`unicode_bidi::BidiInfo::new`，带分配），不管结果会不会被读到。
- 调用点：`resize` 在 `layout.rs` 有 19 处（`size_text_cached` 2、`resize_axis` 2、`flex` 4、`resize_graphic_member` 1、`constrain_transparent_group_members` 3、`constrain` 5、`resolve_with_smart_layout` 2）；`would_resize_noop` 在 `layout.rs` 的 `initial_size` 与定点迭代里各 1 处，加 `component_updates/pose.rs` 1 处。`text_anchor_factor` 另有 `renderer.rs` 与 `interop/sketch_export.rs` 各 1 处直接调用。
- 一次 `resolve_with_smart_layout` 里，对一个宽度在 clamp 范围内的横向 Hug 文本节点，默认样式下共 4 遍 UAX#9：`initial_size` 里 `would_resize_noop(cur, cur.width, cur.height)` 与 `resize(n, n.width, n.height)` 各 1 遍（宽度差都是 0）；`size_text_cached` 按实测宽度 `resize` 1 遍（宽度差通常非 0，只有这一遍真的读段落方向）；第 1 个定点迭代里 `size_text_cached` 再按同一个实测宽度 `resize` 1 遍（宽度差 0）。随后收敛返回。

两处改动：

1. `text_anchor_factor`：`rtl` 只在 `align` 是 `start` 或 `end` 时求值（`matches!` 加 `&&` 短路）。原来的 `rtl` 表达式逐字保留，只是包在短路里；后面的 `match` 一字未动。
2. `resize` 与 `would_resize_noop`：先算 `delta = n.width - w`；`delta == 0.` 时 `shift` 取 `0.`，否则仍是 `delta * text_anchor_factor(n)`，也就是同一次减法、同一次乘法、同样的操作数顺序。

## 等价性

### 逐步对照代码

改动 1：

1. 旧代码里 `rtl` 只被 `"end" if !rtl` 与 `"start" if rtl` 两个守卫读取。`match` 共四个分支，`"center"` 与 `_` 都不读它。
2. `align` 为 `start` 或 `end` 时 `start_or_end` 为真，`true && X` 就是 `X`，而 `X` 与旧表达式逐字相同，所以同值。
3. 其它 `align` 下旧值是某个布尔、新值是 `false`，没有分支读它，返回值不变（`center` 恒为 0.5，其余恒为 0）。
4. 唯一可能的副作用是 `BidiInfo::new` panic。读 unicode-bidi 0.3.18 源码（默认特性 `std`、`hardcoded-data`）：`new_with_data_source` → `compute_initial_info`（没有 panic 点）→ `compute_bidi_info_for_para` → `explicit::compute`（`stack.last().unwrap()`：栈底的初始项从不弹出，弹出只在 `valid_isolate_count > 0` 或 `stack.len() >= 2` 时发生）、`prepare::isolating_run_sequences`（`assert!` 与 `stack.pop().unwrap()` 都由同一函数维护的栈不变量守护）、`implicit::resolve_levels`（`raise(1)` / `raise(2)` 后的 `expect`：显式阶段把层级限制在 `MAX_EXPLICIT_DEPTH = 125`，`raise` 允许到 `MAX_IMPLICIT_DEPTH = 126`，所以不会触发）。这是阅读结论，不是证明。新代码只在旧代码也会调用的输入子集上调用它，所以 panic 只可能减少，不会增加。
5. 没有文本样式、竖排两个提前返回不变。`renderer.rs` 与 `sketch_export.rs` 拿到同样的值。

改动 2：

1. `delta == 0.` 为假时（包括 NaN 与 ±inf），新代码算的就是 `(n.width - w) * text_anchor_factor(n)`，逐位相同。
2. `delta == 0.` 为真时 `delta` 是 `+0.0` 或 `-0.0`。`text_anchor_factor` 的返回值只可能是 `0.`、`0.5`、`1.`，都是有限值，所以旧 `shift = ±0.0 × factor` 是 `±0.0`，新 `shift` 是 `+0.0`：数值相等，最多只差零的符号位，不会出现 NaN。
3. `shift` 的全部读者：`resize` 里只有 `if shift != 0.`（±0.0 都为假，不做变换更新），`would_resize_noop` 里只有 `shift == 0.`（±0.0 都为真）。两个函数里 `shift` 都是局部量，没有别的使用。所以零的符号不可观测。
4. `delta == 0.` 对 NaN 与 ±inf 为假，它们照旧走乘法路径，包括 `inf × factor`，以及 `inf − inf = NaN` 进入变换。
5. `text_anchor_factor(n)` 仍在 `crate::mutation::resize(n, w, h)` 之前求值（它落在 `shift` 的初始化式里），取 `&Node` 不改节点；变换的两行算术没动。`w`、`h`、`s` 的计算也没动，`clamp` 对 NaN 与 inf 的行为照旧。

### 仓库内差分测试

`layout::text_anchor_direction_tests::anchor_factor_shift_resize_and_noop_match_origin_main_bits` 保留三个函数在 `origin/main` 的逐字副本（只改可见性），对每个用例比较 11 项：`text_anchor_factor` 的 `to_bits()`、`shift` 表达式的值、`would_resize_noop` 的布尔值、`resize` 之后的 width、height 与 6 个变换分量的 `to_bits()`。

语料分四组，每组是所列维度的叉积，合计 63,196 个用例（不是所有维度的全叉积）：

1. 全部文本样式 × 全部文本，Hug 文本、宽度差为 0：46 种文本各自配上“没有文本样式”与 10 × 7 × 5 种样式，再加 40、400、4000 字符的混合文本配全部样式，17,196 个。
2. 全部文本样式 × 10 种文本 × 2 种书写模式（`horizontal`、`vertical`）× 全部 23 种宽度差，Hug 文本、没有 `textPath`，32,200 个。
3. `start` / `center` / `end` × `auto` / `rtl` × 4 种文本 × `kind` × `textPath` × 4 种宽度模式 × 全部 23 种宽度差，8,832 个。
4. `start` / `center` / `end` × `auto` / `rtl` / `ltr` × 4 种文本 × 6 种变换 × 全部 23 种宽度差，Hug 文本，4,968 个。

各维度的取值：

- `align` 10 种：`start`、`center`、`end`、`left`、`right`、`justify`、空串、`Start`、`top`、`end␠`。
- `direction` 7 种：`auto`、`ltr`、`rtl`、空串、`RTL`、`auto␠`、`Auto`。
- `writingMode` 5 种：`horizontal`、`vertical`、空串、`Vertical`、`horizontal␠`。
- 文本 46 种：空串、空白、ASCII、希伯来、阿拉伯、带数字与标点的混合、首字符是强 RTL 后接 LTR、首字符是数字后接 RTL / LTR、CJK、韩文、带组合符与 ZWJ 的 emoji、国旗、`\n`、U+2029、U+2028、只有段落分隔符、RLM / LRM、RLI / FSI / PDI、RLE / LRE / PDF、括号配对、制表与换行控制符、NBSP、未分配码位、阿拉伯数字与 AN、超过显式深度上限的嵌套（63 层 LRE、63 层 RLE、70 层 LRI、200 层交替）、不配对的 PDI / PDF。另加 40、400、4000 字符的混合文本。
- 宽度差 23 种：让 `n.width - w` 等于 `+0.0`、`-0.0`、`+1e-12`、`-1e-12`、`+1`、`-1`、NaN、`+inf`、`-inf`、`inf − inf`，clamp 生效与不生效，min 把宽度压到 0，max 为 `+0`，高度 clamp 生效与 NaN。min 大于 max 或 min / max 为 NaN 会让 `clamp` panic，两边一样，语料不含。
- `kind` text / rectangle，`textPath` 有 / 无，宽度模式 unsized / fixed / hug / fill。
- 6 种变换矩阵：单位阵、旋转加剪切、镜像、全零、会溢出的量级（1e300）、45°。

合计 63,196 个用例、695,156 次比较（每个用例 11 次），0 处差异。其中 1,640 个用例的 `shift` 从 `origin/main` 的 `-0.0` 变成 `+0.0`：只在节点宽为 `-0.0`、clamp 后为 `+0.0`、且是 Hug 文本时出现（第 2 组 1,400、第 3 组 24、第 4 组 216），测试单独计数，并要求它们恰好就是这些用例；对应的 `would_resize_noop` 与 `resize` 之后的结果逐位相同。改动前在基线上跑同一测试，得到同样的 63,196 / 695,156 / 1,640，说明语料本身不会在 `clamp`、零符号或 panic 上误报。

`shift` 不是这两个函数的返回值，测试里比较的是 `shift` 表达式的副本（分别调用 `origin/main` 与当前版本的 `text_anchor_factor`）；函数本身的输出通过 `would_resize_noop` 的布尔值和 `resize` 之后的节点比较，走的是真实调用。

### 反向对照

向真实的 `layout.rs` 逐个注入 5 处缺陷，每次只注入一处，构建并运行差分测试，然后从保存的副本恢复并核对 sha256。5 处全部被捕获，每次恢复后的 sha256 都等于分支文件的 `334d9d56bb444bc133028a416c5e5f1ff4c60b4346ec37e73453d1fd8deaa37e`。表里的数字是有差异的比较次数（一个用例最多报 11 次）：

| 缺陷 | 注入后的写法 | 有差异的比较 | 第一处差异 |
| --- | --- | --- | --- |
| 1 | 守卫取反写错：`!(delta > 0. \|\| delta < 0.)`，NaN 也走跳过分支 | 9,840 | `start` / `auto`，节点宽 NaN：`transform[4]` 在 `origin/main` 是 NaN，缺陷下仍是 10 |
| 2 | 用 epsilon：`delta.abs() < 1e-11`，把 ±1e-12 也跳过 | 984 | `start` / `rtl`，宽度差 `+1e-12`：`transform[4]` 在 `origin/main` 是 10.000000000001492，缺陷下仍是 10 |
| 3 | 只在 `end` 时求段落方向 | 6,362 | 空文本，`start` / `rtl`：`text_anchor_factor` 在 `origin/main` 是 1，缺陷下是 0 |
| 4 | `center` 配 `rtl` 时落到 0 | 3,806 | 空文本，`center` / `rtl`：`text_anchor_factor` 在 `origin/main` 是 0.5，缺陷下是 0 |
| 5 | 用 `n.width == w` 代替 `delta == 0.` | 3,280 | 节点宽与请求宽都是 `inf`（宽度差 NaN）：`transform[4]` 在 `origin/main` 是 NaN，缺陷下仍是 10 |

缺陷 1、5 在宽度差为 NaN 的用例里只能通过函数输出被发现：`would_resize_noop` 的布尔值在这些用例上本来就为假（`w.is_finite()` 或位数不等先把它变假），所以靠的是 `resize` 之后变换里的 NaN。这也说明为什么差分测试要比较 `resize` 之后的节点，而不只是 `shift` 表达式。

同一组缺陷跑了两遍：第一遍之后我只改了断言的提示文字（把“cases differ”改成“comparisons differ”，因为 `failures` 记的是比较次数），第二遍在最终的测试文件上重跑，5 处注入后的 sha256 与结果和第一遍相同。

## 性能

两半回答不同的问题，都写在同一个 `#[ignore]` 的测试 `bench_zero_delta_anchor_shift` 里，运行方式：

```sh
cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml \
  -p futureox-design-kernel --lib layout::text_anchor_direction_tests::bench -- --ignored --nocapture
```

- (a) 在同一个进程里，把 `origin/main` 的副本和当前函数交替计时，每一轮交换先后，所以是配对的：宽度差为 0 时一次 `would_resize_noop` 加一次 `resize`。在 `origin/main` 上这一对是两遍 UAX#9。
- (b) 一次完整的 `resolve` 只会走到当前函数，无法在进程内配对。所以把同一个测试分别按基线代码和分支代码各构建一次，两个可执行文件交替运行，一次一个进程，共 6 对。文档是 2,000 个独立的 Hug 文本节点（宽高都 hug，默认样式 `start` / `auto`），文本由真实字体引擎测量（`Fonts::load` 载入内置的 DejaVu Sans，字体测试也是这样载入的）；`changes` 另外含 JSON 解析、校验与序列化。

(a) 纳秒 / 次调用，6 次运行 × 24 轮 = 144 轮：

| 文本长度 | align / direction | origin/main min | origin/main 中位数的中位数 | 分支 min | 分支 中位数的中位数 | 分支更快的轮数 |
| --- | --- | --- | --- | --- | --- | --- |
| 40 | start / auto | 5,267 | 8,203 | 10.1 | 10.8 | 144 / 144 |
| 40 | center / auto | 5,236 | 7,270 | 10.1 | 10.6 | 144 / 144 |
| 400 | start / auto | 48,457 | 65,127 | 10.7 | 13.4 | 144 / 144 |
| 400 | center / auto | 48,532 | 78,478 | 10.7 | 14.4 | 144 / 144 |
| 4000 | start / auto | 475,345 | 626,638 | 16.7 | 39.0 | 144 / 144 |
| 4000 | center / auto | 477,351 | 694,071 | 17.5 | 42.0 | 144 / 144 |

对照：基线可执行文件跑同一个 (a)，两侧是同一份代码，各配置 min 比值都是 1.00，单次运行的“中位数比值”在 0.92–1.06 之间，“当前一侧更快”70–75 / 144 轮，也就是一半左右。这就是这台机器上这个夹具的噪声带。

(b) 毫秒，`resolve` 每次都在文档的新副本上运行，每个进程每份文档 10 轮（另有 1 轮热身不计）：

| 文档 | `resolve` 基线 min → 分支 min | min 比值 | 按对配对的中位数比值（范围） | `resolve` 更快的对数 | `changes` 基线 min → 分支 min | `changes` min 比值 |
| --- | --- | --- | --- | --- | --- | --- |
| 2,000 个短标签 | 7.36 → 4.12 | 1.79× | 1.83×（1.30–5.78） | 6 / 6 | 15.18 → 11.61 | 1.31× |
| 2,000 段 400 字符 | 203.5 → 53.8 | 3.78× | 5.12×（3.40–7.09） | 6 / 6 | 214.3 → 64.8 | 3.31× |
| 1,000 个标签 + 1,000 段 400 字符 | 106.0 → 29.1 | 3.64× | 4.04×（2.85–6.91） | 6 / 6 | 115.7 → 37.5 | 3.08× |

中位数受负载影响很大（同一侧各次运行的 `resolve` 中位数，2,000 段这一份在 204.9 到 588.8 ms 之间），所以表里以 min 为主，中位数只作参考。

读法：

- **省下的时间与单遍成本对得上**。(a) 里 400 字符的一次调用是两遍，所以一遍最少约 24 µs；每个节点一次 `resolve` 少 3 遍，3 × 2,000 × 24 µs ≈ 145 ms，与 (b) 里 2,000 段省下的 203.5 − 53.8 ≈ 150 ms 相符。
- **剩下的那一遍是必要的**：`size_text_cached` 按实测宽度 `resize` 时宽度差非零，锚点真的参与变换。分支在这一步仍然做 UAX#9。
- **文档是合成的**：全部是独立的 Hug 文本节点，没有自动布局、没有换行（`wrap` 关闭）、没有约束，所以文本测量和锚点几乎就是全部工作。真实文档里还有别的开销，省下的时间在整次 `resolve` 里的占比会更小。
- **机器重载**：绝对值偏高、噪声大，只有 6 对。交替运行让两侧承受同样的负载，所以方向可信，倍数不要直接搬到别的机器上。

## 其它检查

基线（改动前）与分支（最终代码）各运行一次；分支在只改了断言提示文字之前还跑过一次，结果相同：

| 命令 | 基线 `50df0c585` | 分支 | 说明 |
| --- | --- | --- | --- |
| `cargo test … -p futureox-design-kernel --lib layout::` | 54 通过 / 0 失败 / 0 忽略 | 55 通过 / 0 失败 / 1 忽略 | 新增差分测试通过；新增的 1 项忽略是基准测试。另有 1449 项被过滤，两边相同 |
| `cargo test … --test suite_text` | 43 通过 / 1 失败 / 0 忽略 | 43 / 1 / 0，同一项 | `text_face_reuse::forty_weight_rich_text_preserves_baseline_geometry_and_outlines`，`tests/text_face_reuse.rs:31` 哈希不等，两边的 left / right 值相同 |
| `cargo test … --test suite_domains_2` | 135 通过 / 1 失败 / 0 忽略 | 135 / 1 / 0，同一项 | `layout::grid_spans_and_hug_rows`，`tests/layout.rs:36`，`64 != 59`，两边相同 |
| `cargo test … --test suite_layout` | 25 通过 / 0 失败 / 0 忽略 | 25 / 0 / 0 | |
| `node scripts/check-ratchets.mjs --json` | ok，0 违规；15 项计数 8 持平、7 下降 | ok，0 违规；15 项计数与基线逐项相同 | `layout.rs` 3385 ≤ 3387；测试文件不计入 |
| `node scripts/check-repo-contracts.mjs` | PASSED，0 违规 | PASSED，0 违规，输出与基线相同 | |
| `node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs` | 45 / 45 | 45 / 45 | Node v26.0.0 |
| `rustfmt --edition 2024 --config skip_children=true --check`（改动的两个文件） | `layout.rs` 有 1 处既有差异（第 1930 行） | 同一处既有差异，现在在第 1946 行；测试文件无差异 | 既有的差异在 `resize_graphic_member` 一带，属于 #5609 的区域，没有动 |
| `cargo check … -p futureox-design-kernel --lib --no-default-features --target wasm32-unknown-unknown` | — | 通过，退出码 0，6.09 s | 检查了 5 个一方 crate，第三方依赖已有缓存。内核有 28 条既有警告，`layout.rs` 没有。只做类型检查 |

四条测试命令的完整形式都是 `CARGO_BUILD_JOBS=4 RUST_TEST_THREADS=2 cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml`。失败项的名字与失败信息（去掉耗时）在基线和分支之间逐字相同。忽略项的名字用 `-- --list --ignored` 列出，不执行被忽略的测试。

构建墙钟时间（同一台重载的机器）：基线单元测试二进制 416 s 与 693 s 两次（基准测试改过一次），分支单元测试二进制 421 s，分支的 `suite_text` 命令 183 s（含非测试库与三个集成测试二进制的构建）。负载降到 15 左右之后，同样的单元测试二进制 121 s，每次缺陷注入 107–127 s，WASM 类型检查 6 s。另外有两次失败的尝试，都是我的测试文件有编译错误：一次 27 分钟后才被发现，已手动终止；一次 1068 s 后以编译错误结束。都没有重新编译第三方依赖。

## 未验证的范围

- 全部性能数字来自一台重载的 Apple M2 Pro 上的合成文档，衡量的是 Rust 原生代码里的一次 `resolve`。没有在 Electron 窗口、真实文档或 WASM 运行时里测量，也不是帧时间或输入延迟。
- 文本测量用的是真实引擎加内置 DejaVu Sans，它没有 CJK 字形，混合文本里的中文与 emoji 落到 .notdef。短标签只有 7 种。
- 没有单独计时 `renderer.rs` 与 `interop/sketch_export.rs` 对 `text_anchor_factor` 的直接调用：对齐不是 `start` / `end` 时它们不再做 UAX#9，其余情况照旧。
- `BidiInfo::new` 对任意 `&str` 不 panic 是阅读源码的结论，不是证明；语料里的 49 种文本（46 种短文本加 40、400、4000 字符的混合文本）在两边都没有 panic。
- 没有运行 `bun run --cwd frontend/design-client test:render-contracts` 与 `bun run --cwd frontend/design-mcp test`，本改动不触及前端。
- 只在本机 macOS arm64 上运行；未在 Windows、Linux、x86 上运行。WASM 只有类型检查。
- 基准测试是 `#[ignore]` 的本地测量，不是验收数字；6 对样本不足以给出稳定的倍数。
- 没有做真实 GPU / 实窗验收，本次改动不涉及渲染，布局输出逐位不变。
- CI 的 `rust-format` 作业按整文件检查本 PR 改动的 Rust 文件，所以会报出 `layout.rs` 里上面那一处既有的格式差异。本 PR 没有顺手重排它：那段代码在 #5609 正在重写的函数里，重排还会把文件推过 ratchet 记录的 3387 行上限。#5609 合并之后 rebase 即可通过；`main` 目前没有分支保护，这项检查不阻塞合并。
