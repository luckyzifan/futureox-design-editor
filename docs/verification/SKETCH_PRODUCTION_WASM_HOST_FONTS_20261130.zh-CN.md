# 生产 WASM 解析已安装的 Sketch 字面（2026-11-30）

本记录只覆盖这次实际跑过的检查。它不关闭 #1263，也不把 117 文字帧相对原生 Sketch 的 93.7% 残差标成已消除。

## 故障与调用链

#1263：未嵌入的 Sketch 源字体被改成 `default`，生产 `import_sketch_json` 之后的 `render_png` 用包内 NotoSansSC 收尾。#1381 让桌面 `design-prepare` / `design-gpu` 按文档解析宿主字面，但生产 WASM 没有读本机字体目录，117 文字帧和 macOS Helvetica 仍是 NOT_RUN。

这次从 `91d59264b3f068030d8f5af3e4d7d186e924e078` 起：

1. 生产 `VectorEngine` 在构造时打开按文档解析。`load_document` 更换保留的 `sketchSourceFonts` 时丢掉上一份运行时字面，再从固定系统字体目录解析。浏览器没有 Node 的 `process.versions.node`，这一步得到空索引，仍用包内字体。
2. 目录遍历和名字表核对在 Rust 里。原生用 `std::fs`。WASM 只在 Node 提供 `fs` / `path` 内建模块时读取同样的固定根目录，不接受文档里的路径。
3. 原生导出继续由 `enable_local_source_fonts` 走同一套解析。这次的原生测试按 `import_sketch_report`、加载 Noto、打开解析、`render_png` 调用，与 `design-gpu` / `design-prepare` 的开关相同。
4. 导入后的源字体名在 `nodeMetadata`。Sketch 回传现在从这里读回名字。文档字体表仍为空，宿主文件不写入 `.sketch`。

同一段 “Ag”、160×72、`rasterProfile: analytic` 下，没有装上的源字体与关闭解析的 Noto 导出逐字节相同。装上的 DejaVu Sans、Arimo 与 Noto 的 PNG 不同。生产 WASM 与这次原生导出的三张 PNG 逐字节相同。

## 环境

- Ubuntu，Linux 6.12.113+，x86_64。
- rustc 1.99.1（58cf8f9c3 2026-10-13）。Node v22.23.4。wasm-bindgen 0.2.130。
- 链接原生测试时设置 `LIBRARY_PATH=/usr/lib/gcc/x86_64-linux-gnu/13`。
- 已安装并被解析：`/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf`、`/usr/share/fonts/truetype/croscore/Arimo-Regular.ttf`。
- 未安装：YouSheBiaoTiHei、DINPro-Medium、DINPro-Regular、Alibaba PuHuiTi、Alibaba PuHuiTi Regular、Alibaba PuHuiTi Medium、Alibaba PuHuiTi Bold、Barlow-Medium、Helvetica。本机没有 `Helvetica.ttc`。
- 包内字体：`frontend/design-client/public/fonts/NotoSansSC.ttf`。
- 基线提交 `91d59264b3f068030d8f5af3e4d7d186e924e078`。运行时工作区含本次源码改动。本记录自身不计入下面的源码哈希。

| 文件 | SHA-256 |
| --- | --- |
| `design-studio/crates/design-kernel/src/font/local_sources.rs` | `7753bcaa1183c589995ad5004b9ec6d6ff0891b7e2ebdfa00972b0f8d0f69173` |
| `design-studio/crates/design-kernel/src/font.rs` | `730f804f5e07249334053a928dbe21313ba3866954f25601ee23110a94d04cbb` |
| `design-studio/crates/design-kernel/src/lib.rs` | `dd8c7ef3f64335e85c57b1bb8667e3987988c7374165717eeeffb2a0d395f839` |
| `design-studio/crates/design-kernel/src/interop.rs` | `4c1560bfeea11d3d4bd747594e754d9a1577a9c2252724c2ea05983cc8779e3a` |
| `design-studio/scripts/production-wasm-host-fonts.test.mjs` | `0f6fe8f62c6e25bc1d12458db1778ce7d8502afbad2de66225018300d8007170` |

生产 WASM 是 release、非 SIMD、未跑 wasm-opt。`design_kernel_bg.wasm` 42,686,955 字节，SHA-256 `416f626867918274c6d56193bcf7ffc4bde0ec75dfe9e423e5b86573254c1603`。输出在 `design-studio/target/production-wasm-host-fonts/`，不提交。

## 命令与结果

```sh
LIBRARY_PATH=/usr/lib/gcc/x86_64-linux-gnu/13 \
  cargo test -p futureox-design-kernel --lib -- --test-threads=2 \
  native_export_uses_an_installed_sketch_face missing_sketch_faces_stay_on_noto \
  each_document_gets_its_own_host_face linux_system_index mac_roman_name host_font_request
```

退出码 0。6 项通过，1152 项被过滤。随后同一过滤器加 `--nocapture` 复跑两项新测试，退出码 0。

```sh
LIBRARY_PATH=/usr/lib/gcc/x86_64-linux-gnu/13 \
  cargo test -p futureox-design-kernel \
  --test sketch_legacy_layers --test sketch_import_admission --test sketch_text_attrs -- \
  --test-threads=2 legacy_semantic export_settings_and_unembedded behaviour_keys full_key
```

退出码 0。4 项通过。

```sh
CARGO_BUILD_JOBS=4 python3 design-studio/scripts/build-web.py --profile release \
  --output-dir design-studio/target/production-wasm-host-fonts
node --test design-studio/scripts/production-wasm-host-fonts.test.mjs
```

构建退出码 0。Node 测试退出码 0，3 项通过。

### 已安装字面改变生产导出

输入是最小 `.sketch`：一页、一个固定文字框、字符串 “Ag”、36 pt、源字体名分别为 DejaVu Sans 与 Arimo。导入后 `fontId` 仍是 `default`，`fonts` 为空，`sketchSourceFonts` 保留源名字。关闭解析时画的是 Noto。打开解析后字形 id 以 `\0host:` 开头。

通道差大于 16 的像素：DejaVu 相对 Noto 960；Arimo 相对 DejaVu 463。墨迹像素：Noto 551，DejaVu 583，Arimo 518。回传后再导入，源名字仍在，字体表仍空，归档小于 100,000 字节，再次解析仍落到宿主字面。换到 YouSheBiaoTiHei 后 DejaVu 被丢掉，PNG 与关闭解析的 Noto 逐字节相同。

生产 WASM 的 `import_sketch_json`、`VectorEngine.load_font`、`load_document`、`render_png` 得到同一组字节。

| 产物 | 字节 | SHA-256 |
| --- | ---: | --- |
| Noto / 未装上的源字体 PNG | 2832 | `8ecca5e8ac7e5aa28e3738c6d703f70de8e5f1887e4b30644a4416f33429ab1f` |
| DejaVu PNG | 2681 | `b53259e1fa2bc91f95f862c2adcec35b568d99e3c72ef544fe0a9359a0829e40` |
| Arimo PNG | 2638 | `b379e24bd4cdf9f59d87b6c1c354827cd52ba9f3563cc05c808bd08c3722bb96` |
| Noto RGBA | 46080 | `12e217bf1ceb9113458bd6cb806d4dcae8748a5c1b139cc03adcf8803e0fb38e` |
| DejaVu RGBA | 46080 | `20ca5252d57390c7ce385727b5697570cbb9476b4cda654c6243d1e571aa0851` |
| Arimo RGBA | 46080 | `8b51d7d4c0b6324d01722f62637e32a0919f131a619646624d9a1198629622e2` |

### 本机没有的 117 字体仍用包内字体

九个名字各自导入并导出：YouSheBiaoTiHei、DINPro-Medium、DINPro-Regular、Alibaba PuHuiTi、Alibaba PuHuiTi Regular、Alibaba PuHuiTi Medium、Alibaba PuHuiTi Bold、Barlow-Medium、Helvetica。解析结果为空，字形留在 `default`，RGBA 与 PNG 都与上表的 Noto 逐字节相同。Sketch 回传仍含原来的名字，字体表仍空。

因此在这台没有上述字面的机器上，117 那种未嵌入文字帧仍由 NotoSansSC 绘制。#1263 记录的 106 个文字帧、50,820 个 >16 码像素没有新的整画板对照，不能改写 93.7% 这个比例。

## 未运行

| 项 | 状态 | 原因 |
| --- | --- | --- |
| 真实 macOS `Helvetica.ttc` face 0 | NOT_RUN | 本机没有该文件。Linux 上的名字 `Helvetica` 只证明没有被别的已安装字面冒充 |
| 117.sketch 文字帧 1×/2× 相对 `sketchtool` | NOT_RUN | 仓库没有该原件，也没有 YouSheBiaoTiHei、DINPro、阿里巴巴普惠体、Barlow |
| 官方 Sketch 桌面与 `sketchtool` | NOT_RUN | 本机没有 Sketch |
| 浏览器里的生产 WASM | NOT_RUN | 没有打开浏览器。无 Node `fs` 时索引为空是代码路径，这次没有在浏览器里执行 |
| Electron GUI、硬件 GPU | NOT_RUN | 没有打开桌面窗口，也没有测 GPU |
| PDF 文字运算符 | NOT_RUN | 这次没有跑 PDF。宿主字面仍不进入文档字体表 |
| G0–G2、G5 全矩阵 | NOT_RUN | 不在这次范围 |

#1263 继续开着。已安装的 Sketch 字面可以被生产 WASM 和原生导出使用；这台云电脑上的 117 源字体仍然没有，对应文字帧继续落在包内 Noto。
