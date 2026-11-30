# Sketch 宿主字体按名称表解析（2026-11-30）

本记录只覆盖这次实际跑过的检查。它不关闭 #1263。117 的商业字体和原生 Sketch PNG 没有在这台机器上重测。

## 故障

`b9dbd144` 已经会按文档安装宿主字面，但候选文件只看来自文件名。文件名不含源字体名时，生产 `render_png` 仍用包内 NotoSansSC。

同一台 Linux 上，348 个系统字体里有 4 个字面的族名和 PostScript 名都对不上文件名：`wqy-microhei.ttc` 里的 WenQuanYi Micro Hei / Mono，以及两个 Noto Serif Hmong 文件。`AlibabaPuHuiTi-2-65-Medium` 这种带版本号的文件名也属于同一类。

## 改动

文件名仍先匹配。没有命中的名字只读 `name` 表，并缓存在进程内的字体索引上。读到的键与 `ttf-parser` 打开字面后的族名、样式和 PostScript 名一致。命中的字面仍走原来的安装、`host_fonts_v1` 和 WASM `load_local_fonts`。文档字体表和节点 `fontId` 不改，Sketch 回传仍保留源字体名。

文件名已经命中的字面不读名称表。缺失字体的名称表扫描只发生一次。

## 环境

- Ubuntu，Linux 6.12.113+，x86_64。没有 `/dev/dri`。
- rustc 1.99.1。链接时 `LIBRARY_PATH=/usr/lib/gcc/x86_64-linux-gnu/13`。
- 基线与候选都是 `b9dbd144` 加上这次工作区改动。基线像素在改动前重跑。
- Electron 44.7.0，`node scripts/build.mjs --fast`（`desktop-dev` 原生组件，release WASM）。窗口参数 `--desktop-gui-test --core-cpu-only --desktop-isolated-profile`。状态栏为 `CPU`。

## 命令与结果

工作目录 `design-studio`。改动前：

```sh
LIBRARY_PATH=/usr/lib/gcc/x86_64-linux-gnu/13 \
  cargo test -p futureox-design-kernel --lib -- --test-threads=1 --nocapture \
  each_document_gets_its_own_host_face linux_system_index
```

退出码 0。DejaVu 相对 Noto 的 >16 码像素 945，Arimo 相对 DejaVu 486。RGBA/PNG SHA-256 与 `SKETCH_HOST_FONTS_20261129` 相同。

改动后同一命令加上 `name_table_reader_matches renamed_source_face linux_wenquanyi`，退出码 0，5 项通过，1155 项被过滤，1.90s。DejaVu/Arimo/ABeeZee 的 SHA-256 与改动前相同。

| 检查 | 旧行为 | 新行为 |
| --- | --- | --- |
| 文件名是 `ABeeZee-Regular.ttf` | 不读名称表 | 名称表读取字节仍是 0 |
| `ABeeZee-Regular.ttf` 实际是 Italic，正文字在 `AlibabaPuHuiTi-2-65-Medium.ttf` 和 `优设标题黑.ttf` | 文件名匹配落到 Italic，名称表对不上就留在 Noto | 安装 Regular。`load_local_fonts` 的 PNG 与原生 `render_png` 逐字节相同，并与 Noto PNG 不同。256 KiB 空文件没有被整文件读入，名称表读取小于 64 KiB |
| `wqy-microhei.ttc`，源名 `WenQuanYi Micro Hei`，文字「称」40 pt | 文件名 `wqymicrohei` 不含 `wenquanyimicrohei`，像素留在 Noto | PostScript 名 `WenQuanYiMicroHei`。相对 Noto 的 >16 码像素 798。名称表 6394 字节，不是 5 MiB 字面 |
| `/usr/share/fonts` 上查找不存在的 `YouSheBiaoTiHei` | 文件名扫描后放弃 | 冷扫描 11 ms、798962 字节；第二次 0 ms，字节数不变 |
| ABeeZee、NotoSansSC、DejaVu、WenQuanYi、Hmong 的名称键 | — | 与 `Face::parse` 后的键相同。大于 1 MiB 的文件名称表读取小于 256 KiB |

WenQuanYi PNG SHA-256 `8e8e6e3c7470ad4880cb30f03904ebb84b1be09dd371d7014ad74424c18920de`。同场景 Noto PNG SHA-256 `e56303ff2511bbfc11709b7da4fc18631fd09ffa612a9d1287208a7ce04eba4e`。

## Electron 窗口

合成文件只含两行 64 pt 文字，不是 117：

- `称 WenQuanYi`，源字体 `WenQuanYi Micro Hei`
- `称 YouShe`，源字体 `YouSheBiaoTiHei`（本机没有）

`DISPLAY=:1`，Playwright 打开 Electron，文件选择器导入该 `.sketch`。窗口进入画布，图层为 missing face、host face、paper。状态栏第一次 `CPU · 25 ms · 5 图层`，重放 `CPU · 33 ms · 5 图层`。两行「称」裁成同样 99×55 后，通道差大于 16 的像素是 1217 / 5445。上面一行是已安装的 WenQuanYi，下面一行仍是缺失字体的包内回退。节点字体 id 仍是 `default`。

## 未运行

| 项 | 状态 | 原因 |
| --- | --- | --- |
| 117.sketch 与原生 Sketch PNG | NOT_RUN | 不上传私人设计。本机没有 YouSheBiaoTiHei、DINPro、阿里巴巴普惠体、Barlow，也没有 Sketch |
| macOS `Helvetica.ttc`、CoreText、DMG、签名公证 | NOT_RUN | 本机是 Linux |
| Windows ZIP | NOT_RUN | 本机是 Linux |
| 硬件 GPU | NOT_RUN | 没有 `/dev/dri`。窗口用 `--core-cpu-only` |
| G0–G2、G5 全矩阵 | NOT_RUN | 这次只改宿主字体查找 |
