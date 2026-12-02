# Figma Design 桌面功能对照 · 2026-12-03

本轮在 macOS 26.3、Apple M2 Pro 上核对本地编辑器的文件、布局、界面操作和渲染。最初冻结的 GitHub 主线为 `9c78f0976`，集成时合入提供分来源 PNG 导出的 `61c9e7474`。开发和测试均使用独立工作树。桌面实录、原始 .fig、固定 Figma PNG、当天 Figma 官方读图和 Futureox 运行时各自提供不同证据。[修复 PR](https://github.com/luckyzifan/futureox-design-editor/pull/1639)

另在 `bb31e4168` 的一次性检出中复制用户当前未提交的前端源码和它正在使用的 WASM，原样回放同一浏览器脚本。该副本完成首帧和跨框多选，随后 `⌘V` 实际得到两个 `Rectangle 1`，在预期 `Rectangle 2` 处失败。工作区快照的 `engine.ts` SHA-256 为 `8feee053e3e0fd16cb06498175e3f78a9aac2b694c04e8258bc975dafdc62028`，原有 WASM 为 `6b5ee2e491692beec297a0a390e444b9d57e2ad1c63b0344166406593f208cd4`。

## 功能与复现结果

| 功能 | 修复前 | 验证结果及范围 |
| --- | --- | --- |
| 画板裁剪和原型滚动 | 关闭 Clip content 的容器重新裁切。双向滚动和固定子层在往返后丢失 | 从磁盘重新导入后核对溢出区域的 alpha、滚动轴及固定属性。公开 sections、prototyping 两份原件可复跑。[#1618](https://github.com/luckyzifan/futureox-design-editor/issues/1618) · [#1619](https://github.com/luckyzifan/futureox-design-editor/issues/1619) |
| 实例、图片和标识 | 含实例名称覆盖的文件仅改标题便拒绝导出，TILE 模式也会阻断整份文件。新增页面、图层和变量可能与原 GUID 冲突 | 保留根及嵌套覆盖、图片字节、缩放、旋转、错排、裁剪和引用。测试包含公开 structure.fig、v106 的图片样例及合成的重复 GUID。[#1620](https://github.com/luckyzifan/futureox-design-editor/issues/1620) · [#1630](https://github.com/luckyzifan/futureox-design-editor/issues/1630) · [#1637](https://github.com/luckyzifan/futureox-design-editor/issues/1637) |
| Wrap、对齐、Fill、嵌套 | 自动行间距的画框无法关闭 Wrap。九点对齐器显示错误。可用宽度 300 且两个 Fill 的最小宽度为 20、100 时，内核给出 110、190。固定尺寸的子框无法单独添加自动布局 | 使用 stacks_wrap.fig 原始尺寸和位置对照 6 个画框内的 48 个矩形，以及切换对齐后的 32 次定位。Fill 修复后为 150、150。真实 Chrome 检查器另测 256 可用宽度，读取 128、128。将第二项最小宽度改为 180 后读取 76、180。固定子框横排、竖排、网格、移除、撤销期间同级位置一致。[#1621](https://github.com/luckyzifan/futureox-design-editor/issues/1621) · [#1622](https://github.com/luckyzifan/futureox-design-editor/issues/1622) · [#1632](https://github.com/luckyzifan/futureox-design-editor/issues/1632) · [#1635](https://github.com/luckyzifan/futureox-design-editor/issues/1635) |
| 粘贴、编号和历史 | 跨父级复制时默认图层名称重复，在旋转画框内 Paste here 后副本挂到页根 | 桌面实录 gaps4 的第 53、54 张给出两组同父图层 `1→2`、`2→3`。生产 App/Canvas 的 Chrome 回放用真实鼠标及快捷键通过 5 个检查点，覆盖单步撤销和重做。操作系统剪贴板由测试替身隔离。旋转框内的父级、局部坐标和动画关键帧另有 Editor/WASM 回归。[#1623](https://github.com/luckyzifan/futureox-design-editor/issues/1623) · [#1624](https://github.com/luckyzifan/futureox-design-editor/issues/1624) |
| 矢量、样式、组件、原型 | 扩展检查覆盖钢笔几何、布尔与蒙版、独立边线、文本属性、组件插槽及覆盖、变量、原型触发和播放 | 重放现有功能套件并区分内核、React/jsdom 与浏览器。测试计数描述本轮选择的场景，无法计算 Figma 产品整体功能覆盖率。 |

**文件样本。** 11 份仓库原件和 2 份本机原件经过导入、改名、写出、磁盘重开，共 30 页、9,670 个节点。1,223 个画板均能按原 GUID 配对，配对画板的裁剪值一致。另 1 份缺图像资源的文件按预期拒绝。817 原件重复导出 1440 × 1030 PNG，通过现有和 Figma 原图对照的像素容差与透明度检查。100 个图标的修改前后各导出 1×、2×、3× PNG，600 个产物逐个匹配独立 RGBA 模板，并验证 FD 重开。后者使用合成图标模板。[公开 .fig 夹具来源](../../testing/fixtures/fig-tools-public-20261106/SOURCE.json)

## 渲染与参考来源

| 严格参考检查 | 最终结果 |
| --- | --- |
| 固定的 20 张核心参考 | 20/20 在原定阈值内，11 张逐像素相同。 |
| 全库按导出来源比较 | 559 行中 344 行精确相同、54 行有差异、7 行缺文字原图、154 行缺严格等价场景或参数。无效输入和渲染错误均为 0。 |
| 按场景、参数和参考图去重 | 249 次独立比较中 216 次相同、33 次有差异。使用相同脚本、清单、字体和原图，将集成候选与同步后的主线逐行核对，559 行的状态、参考 SHA、输出 RGBA SHA、差异像素数和最大通道差均一致。严格全库命令在两版均退出 1。 |
| 统一 `figma` 配置的冻结摘要 | 最终 WASM 的 2 个线性渐变对照完全一致。其余 356 行独立按 Rust 回归同一规则计算结果摘要，SHA-256 为 `0f0c04b82118af7215da5b986a4d9e280365d0db9692e7264e00c30645d18a29`，匹配既有固定值。 |

主线参考产物 SHA-256 为 `58ee51adcfeaaad786c54db3827d6fbc82eb9c33e1f5ffb228cc63bfe6e92195`。来源提交 `79aa7b3b1` 与合入后的 `61c9e7474` 使用相同的完整 Git 树 `7a55240f3843aa0ed469b2ef2b73283b4c253e78`。上表的静态场景与下文的真实导入矩阵、GPU 合成分别验证。

历史浏览器 PNG 取自 Figma Chrome 中的 1× sRGB 导出。2026-12-03 通过 Figma 官方接口对同一份稿的 16 个原节点执行隔离读图，尺寸均为 128 × 128。另核查了纹理画板的当前颜色空间、两层的世界坐标、渲染边界与填充矩阵。两次读取纹理节点 `44:50`，以及读取相同内容的 `62:181`、`63:2`，所得 PNG 的 SHA-256 均为 `999bb67b8404b9a828ddc5e6e932be86f4d21c8086db255af14396fc4ed7ac69`。历史浏览器纹理 PNG 为 `5da4bf45fef28bec03af4a723ebd987a34e152327c27c6232e7a878bce6d5a86`，二者相差 6,847 像素，最大通道差 23。[校准画板](https://www.figma.com/design/KawVhUXCap10WDTprxYEmu/?node-id=44-50) · [当前读图残差](https://github.com/luckyzifan/futureox-design-editor/issues/1643)

基线三后端测试把省略 Rust 默认字段的参考场景直接交给 worker，在第一个矩形上读取空属性失败。修复后通过 Rust 图 API 展开场景，再以原 PNG 和未经放宽的逐通道比较测试生产后端。`figmaBrowser` 是主线提供的专用 CPU 导出目标。`figma` 和 `figmaSoftware` 可分别验证 CPU、WebGPU 与 WebGL2。[#1636](https://github.com/luckyzifan/futureox-design-editor/issues/1636)

两个独立的渲染差异来自不同的计算。导入得到的对角线性渐变矩阵与角度写法具有相同的颜色采样坐标，但有纹理的矩形曾偏离历史浏览器 PNG 3,540 像素，最大通道差 32。另一张半透明线性渐变在主线 CPU 上精确匹配，同一 profile 的 WebGPU 和 WebGL2 先写透明中间图，再合成到背景，各造成 2,453 个像素的一档通道差。验收分别使用真实 Figma 导入矩阵、负对照和两种 GPU 的 RGBA 读回。[导入矩阵 #1641](https://github.com/luckyzifan/futureox-design-editor/issues/1641) · [透明渐变 #1642](https://github.com/luckyzifan/futureox-design-editor/issues/1642)

在 Chrome 158、Apple M2 Pro Metal 和 `figma` 配置上，8 张 128 × 128 参考图 × 3 个后端由 22/24 精确匹配提升至 24/24。半透明渐变的三份读回 RGBA SHA-256 同为 `3327799c2a67fba6f6d14f4d17b762680d72b0f006f979b49874bd2760e3bf58`。另测不同角度、透明色标、分数裁剪、多填充和图层透明度等 8 个控制场景，两个 GPU 对 CPU 的 16 次比较均逐字节一致。

第一版集成 WASM 的 SHA-256 为 `0d992f4c73f872f72812f5f6b5f6a703bb8d65534de06ae67bbdb0fde048c3ff`。同一组几何图在集成 worker 中再次得到 24/24，单次导出的 `figmaBrowser` 选项另得到 CPU 8/8。使用真实导入矩阵和十六进制色标，纹理对历史 PNG 由 3,540/32 减为 0/0，88 × 52 的普通渐变由 2,204/2 减为 0/0。12 组非等价对照的 RGBA 哈希在前后两版一致，4 组退化矩阵继续被拒绝。

把原生导入器生成的整份 Paint 代入后，第一版集成仍出现 4,404 个差异像素。最终修复只在纹理捕获副本中识别与 8 位通道精确等值的浮点 sRGB 色标，保留文档中的原始颜色。以真实矩阵、真实色标和原始 PNG 复测，原主线、第一版集成、修复后三者的历史纹理结果依次为 3,540/32、4,404/32、0/0。当前 MCP 图对应的结果为 6,585/51、6,894/51、6,847/23。12 组非等价结果的字节哈希一致，4 组退化输入仍拒绝。原生纹理套件 11/11 通过，覆盖常量渐变、非字节色值、半透明、P3 和 HDR 对照。[原生回归记录](https://github.com/luckyzifan/futureox-design-editor/issues/1641#issuecomment-7354836330)

最终运行代码为 `20820b3b5`，从该提交重建的 WASM SHA-256 为 `fd25d170bc0a85d3b0ef61aafa0d0455b75b4ba2239da0fed42e629157d52e8c`。这份产物通过 `figma` 的 24 次三后端读回、`figmaBrowser` 的 8 次 CPU 读回、桌面首帧与 600 个图标 PNG 断言。提交前与后续主线 `6fdfb0c52` 的 Git 试合并成功。表中的复测数据使用前述固定主线。

Electron 44.7.0 在隔离用户目录启动构建后的前端、Rust 准备程序和 SQLite 后端，完成新建设计与 CPU 首帧呈现。宿主协议版本 1。首次临时组装运行遗漏 `design-prepare`，实际请求报告 ENOENT。补入本轮编译的程序后，同一桌面冒烟测试退出 0。

## 验收边界

当天额外取回零扰动、不同噪声尺寸、各向异性、X/Y 灰度斜坡等 8 张控制图。四份同内容纹理 PNG 完全一致。基础色彩的差异无法解释独立 X/Y 对照。中央 128 × 128 区域，现有默认纹理场对历史浏览器 X/Y 斜坡的相关系数均为 0.9994，对当天 MCP 读回分别为 −0.0027 和 0.0945。Perlin、Gabor、翻转、换轴及 ±32 像素的整像素平移均无法重现两张斜坡。#1643 保留独立验收条件，即在同一天从已加载的 Figma 编辑器用原生 Export 导出 `93:11` 和 `93:13`，保持 1×、同色彩配置和原裁切，从而区分导出端与版本变化。

另以 Figma 官方 `download_assets` 按节点自身导出配置获取纹理和两张斜坡图。三份解码 RGBA 均与当天 `get_screenshot` 结果相同。

本机 Figma 126.11.11 原生窗口显示了 File、Edit、Object 等菜单。对照稿和文件浏览器的内容区未载入，Finder 打开公开候选 sections.fig 后未观察到画布，Save Local Copy 也未出现保存对话框。文件往返的实测终点为 Futureox 生产导入器。桌面粘贴依据本机原有 Figma 实录，Figma 官方 PNG 和属性的实时读取单列在上文。

不同 minWidth 的双 Fill 验收使用 Figma 公开规则、独立 CSS Flexbox 和真实 Futureox 检查器。该案例在桌面 Figma 窗口的现场数值仍待核对。[Figma 关于 Flexbox 和 Fill 的说明](https://help.figma.com/hc/en-us/articles/42031586813719-Use-auto-layout-with-CSS-Flexbox-in-mind)

本轮覆盖单用户设计编辑和文中列出的功能。需要改变响应式父级分配尺寸、重组兄弟或修改实例内部结构等布局情形仍有约束。整窗工具栏及面板的逐像素对照、系统跨应用剪贴板、全部插件与多人协作操作仍待逐项验证。性能和 Sketch 属本次明确排除的范围。

## 重跑

功能分支分别执行了 179 项文件与导出测试、122 项前端布局测试以及 205 项界面与命令测试。集成分支另在 7 个直接相关套件中运行 152 项、跳过 11 项，并在 18 个扩展套件中运行 70 项、跳过 8 项。这些套件有交集。最终 TypeScript 类型检查通过。

最终原生定向回归共 71 项通过，包括 35 项 FIG 互操作、9 项 FIG 导出与原型、15 项布局、11 项纹理和 1 项 GPU 渐变资格判断。旧候选的未优化原生全历史运行在色标回归暴露后被后续验收替代。工具链为 Rust 1.99.1、wasm-bindgen 0.2.130、Node 26.0.0 和 Bun 1.4.0。

```sh
python3 design-studio/scripts/build-web.py --profile desktop-dev
cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel \
  --test fig_interop_contract --test grid_fig_export_prototype --test layout
cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel \
  --test texture_renderer --test figma_partial_gradient
node scripts/run-test.mjs -- node frontend/design-client/scripts/check-figma-frame-clipboard.mjs
node scripts/run-test.mjs -- bun run --cwd frontend/design-client test:matrix-icons
node scripts/run-test.mjs -- bun run --cwd frontend/design-client --silent test:figma-root-references
node scripts/run-test.mjs -- bun run --cwd frontend/design-client --silent test:figma-pixels --by-exporter
```

独立运行布局回归可用 `bun run --cwd frontend/design-client test src/figma-wrapped-layout-inspector.test.tsx`。三后端脚本从 `DESIGN_FIGMA_REFERENCES` 读取固定参考包，参数和严格退出条件见[本地测试说明](../../testing/README.md)。

以下命令重跑上面的 8 张原图。每张 PNG 仍由检查器按原清单校验 SHA-256。

```sh
node scripts/run-test.mjs -- sh -eu <<'SH'
src="$PWD/frontend/design-client/public/fidelity/browser-2026-10-07"
pack="$FUTUREOX_TEST_RUN_DIR/geometry"
mkdir "$pack"
names='["integer-rectangle","fractional-rectangle","ellipse","rotated-rectangle","smooth-corner","linear-gradient","multiply-opacity","outside-stroke"]'
jq --argjson names "$names" '[.[] | select(.id as $id | $names | index($id))]' "$src/cases.json" > "$pack/cases.json"
jq -r '.[].reference' "$pack/cases.json" | while IFS= read -r file; do
  cp "$src/$file" "$pack/$file"
done
DESIGN_FIGMA_REFERENCES="$pack" bun run --cwd frontend/design-client --silent test:figma-software --raster-profile=figma
SH
```
