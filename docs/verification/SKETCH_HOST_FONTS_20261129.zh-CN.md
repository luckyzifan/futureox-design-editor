# Sketch 宿主字体按文档安装（2026-11-29）

本记录只覆盖这次实际跑过的检查。它不关闭 #1263，也不把 117 文字帧残差标成已消除。

## 故障与调用链

#1263：未嵌入的 Sketch 源字体被改成 `default`，生产 `render_png` 用包内 NotoSansSC 收尾。#1274 被关闭是因为同一个 `RenderKernel` 复用了已完成的宿主字体 Promise，第二份文档不再请求 `host_fonts_v1`。#1282 的 Macintosh Roman 名称回退本身有效，但它叠在那条回归上。

这次从 `origin/main` `b8d76fb36872279a820eca4df212e7d7bafa28b7` 起：

1. 桌面 `design-prepare` 和 `design-gpu` 在每次 `load_document` 时，按当前文档保留的 `sketchSourceFonts` 从固定系统字体目录解析宿主字面。换文档会丢掉上一份文档的运行时字面再解析。
2. 原生 `host_fonts_v1` 只返回当前文档已经解析到的字面。渲染 worker 在每次 `load_document` / `load_source_snapshot` 之后重新请求，并把字节交给 WASM `load_local_fonts`。完成的 Promise 不再跨文档保存。
3. WASM `VectorEngine.render_png` 与原生 `Engine::render_png` 共用同一套造型。WASM 自己不扫磁盘；宿主通过 `load_local_fonts` 按文档替换字面。PDF 文字运算符仍只用可携带字体，不嵌入这些宿主文件。保存和 Sketch 回传仍保留原始字体名。
4. 内核名称解析在 Unicode 名称之后接受可打印 ASCII 的 Macintosh Roman 记录。真实 `Helvetica.ttc` 未在本机运行。

## 环境

- Ubuntu，Linux 6.12.113+，x86_64。
- rustc 1.99.1。链接时设置 `LIBRARY_PATH=/usr/lib/gcc/x86_64-linux-gnu/13`，否则 `rust-lld` 找不到 `libstdc++`。
- 系统字体：`/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf`、`/usr/share/fonts/truetype/croscore/Arimo-Regular.ttf`。
- 仓库字体：`frontend/design-client/public/fonts/abeezee/ABeeZee-Regular.ttf` 与 `ABeeZee-Italic.ttf`，以及包内 `NotoSansSC.ttf`。
- 构建：`cargo test` / `cargo check` 的 dev profile，不是 release WASM 包。

## 命令与结果

工作目录 `design-studio`：

```sh
LIBRARY_PATH=/usr/lib/gcc/x86_64-linux-gnu/13 \
  cargo test -p futureox-design-kernel --lib -- --test-threads=2 \
  each_document_gets_its_own_host_face linux_system_index host_font_request shared_protocol_dispatches
```

退出码 0。4 项通过，1127 项被过滤。随后：

```sh
LIBRARY_PATH=/usr/lib/gcc/x86_64-linux-gnu/13 \
  cargo check -p futureox-design-kernel --bin design-prepare
```

退出码 0。

```sh
node --test frontend/design-desktop/test/preparation-protocol.test.mjs
```

退出码 0。2 项通过。

### 按文档更换字面并改变像素

`each_document_gets_its_own_host_face_and_the_png_changes` 用同一段 “Ag”、160×72、`Engine::render` 与 `Engine::render_png`。通道差大于 16 的像素：ABeeZee Regular 相对 Noto 891；Italic 相对 Regular 417。两份 `host_fonts_v1` 载荷的 PostScript 名分别是 `ABeeZee-Regular` 和 `ABeeZee-Italic`，第二份不含第一份。`load_local_fonts` 的 JSON 替换会清掉上一份字面，空数组再清掉当前字面。文档 `fonts` 表仍为空，节点 `fontId` 仍是 `default`。

| 产物 | 字节 | SHA-256 |
| --- | ---: | --- |
| Noto PNG | 2888 | `88852106621447a29bf0b883718cb4480bd1e4a0584c2fe72c691605bf2787b6` |
| ABeeZee Regular PNG | 2628 | `7526764ac382b585727cea718c725e7adf72f84ed5d343b63d5224fb8c08e142` |
| ABeeZee Italic PNG | 2764 | `40584465ada1c07bf41aa9218d55ec109f6420e996d292f1cd1560f36673685b` |
| Noto RGBA | 46080 | `31cfb01f750aaa43cfc92b171c9e658194a02211a6f16cab4ff0feb43674e780` |
| Regular RGBA | 46080 | `18ec3c39d6b1c9c60b4df4f45a7ce38b55821eb4b671913fc783947d0beca973` |
| Italic RGBA | 46080 | `d3f11a548392286b9b239e33a28c7ae5e9021da96dd6bab68f307be7a5b49d86` |

墨迹像素：Noto 555，Regular 544，Italic 546。

### 系统目录上的生产加载路径

`linux_system_index_resolves_each_loaded_document` 不把字体拷进临时目录。`load_document` 自己从系统索引解析。第一份文档的载荷 PostScript 名是 `DejaVuSans`（不是 Bold）。第二份是 `Arimo`，且不含 `DejaVuSans`。通道差大于 16 的像素：DejaVu 相对 Noto 945；Arimo 相对 DejaVu 486。

| 产物 | 字节 | SHA-256 |
| --- | ---: | --- |
| DejaVu PNG | 2691 | `f895ae8c4ba2987d2a4784ed8da81792a9d05879a2c7451589393f3c8d99ba36` |
| Arimo PNG | 2646 | `cd558b78dc7691dcd4d46fcf89c32b8aed9268a16102de7957b004973664b9fa` |
| DejaVu RGBA | 46080 | `b48cfebb5343fe91b1ed411e731b6ec5b7b54b83bfe277d58ca5d7922f101f66` |
| Arimo RGBA | 46080 | `0b4a62d09f712615179e2b9a9b65eef6bfb5b59cb437425ffc541ec02f1701a1` |

Noto RGBA 与上一表相同。

## 未运行

| 项 | 状态 | 原因 |
| --- | --- | --- |
| 真实 macOS `Helvetica.ttc` face 0 | NOT_RUN | 本机没有该文件。可打印 ASCII Macintosh Roman 只在合成 name 记录上通过 |
| 117.sketch 文字帧 1×/2× 像素 | NOT_RUN | 没有 117 原件，也没有 YouSheBiaoTiHei、DINPro、阿里巴巴普惠体、Barlow |
| Electron GUI 与 `sketchtool` | NOT_RUN | 本机没有 Sketch，也没有打开桌面窗口 |
| `wasm32` 包和 Vitest `render-kernel.test.ts` | NOT_RUN | 未安装 `wasm32-unknown-unknown`，也没有生成的 WASM 绑定。上面的 `render_png` 是原生 `Engine::render_png`，与 WASM 导出调用的是同一个 Rust 函数；WASM 侧的 `load_local_fonts` 在这个原生测试里执行了替换语义 |
| G0–G2、G5 全矩阵、硬件 GPU、GUI 帧 | NOT_RUN | 不在这次范围 |

#1263 继续开着。117 的 106 个文字帧指标没有新的对照数字。
