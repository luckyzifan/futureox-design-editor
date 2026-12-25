# 第九轮：大文档交互、导入/冷开、缩放帧路径、文本/玻璃保真与插件兼容

日期：2026-12-23。基线：`origin/main` `50df0c585`。本次只修改纯本地离线桌面仓库，未引入任何同步、协作或 Web 后端路径；未改变精确渲染/导出、序列化字节、失败关闭准入和诊断内容边界。未进行真实 Electron/GPU 实窗帧时或 Windows/Linux 真机验收。

## 主要改动

### 大文档复制 / 粘贴 / 重复 / 旋转手势
- `frontend/design-client/src/duplicate-graph.ts`、`commands/duplication-command.ts`：单次应用复制计划时不再对每个节点做第二次深拷贝（`ownedNodes` 路径，保留默认路径的不可变内容契约）；交互/动画行为改为按需检查，动画节点集合只收集复制根；同文档父矩阵走源父链快速路径，仍保留跨文档/目标变化回退；同容器多根插入改为一次按容器 flush，替代逐根 `indexOf` + `splice`；直接展开 6 元矩阵数组。
- `frontend/design-client/src/commands/selection-command.ts`：单一顶层选择不再遍历整页构造无用顺序表。
- `frontend/design-client/src/clipboard-core.ts`：拆分选区捕获与整文档克隆；`selectedDocument` 直接消费刚克隆的选区节点，不再在重映射前二次克隆；属性剪贴板不再克隆整个来源文档；闭合载体证明改为内存投影，去掉一次完整 JSON 往返；保留公开 `captureNodeGraph` 的整文档脱离契约。
- `frontend/design-client/src/paste-over-selection.ts`：缓存每个目标的交互路径和选择集合；按尾部切片快速移除输出根，无法证明时回退原过滤；将容量检查移到目标循环之后，避免每个目标扫描整个节点表。
- `frontend/design-client/src/selection-scale.ts`：多选缩放在已知父索引时将场景遍历收窄到所选顶层根，无法归位时回退整页遍历；预计算父索引复用传入结果。

### 文档加载 / SVG·FIG·Sketch 导入
- `frontend/design-client/src/document-admission.ts`：对 JSON 源文本做保守数字词法判定（不进入字符串；任何指数、`-0`/下溢风险、超长整数都回退完整图中检查），对证明稳定的输入跳过二次 `JSON.parse`/校验/全图扫描。
- `frontend/design-client/src/import-svg-core.ts`：滤镜/混合集合常量化，嵌入字体查询建索引，版本特性扫描复用一次节点数组。
- `frontend/design-client/src/import-fig-document.ts`：把不支持特性诊断并入已有的全记录扫描；无变量记录/消费映射/已有变量时跳过变量导入和透明度规范化；共享文本样式补齐垂直对齐、字体变轴、OpenType 特性和基线模式。
- `design-studio/crates/design-kernel/src/fig/document.rs`：变量负载先按精确 JSON 字节计数，超限时不复制也不构造整段序列化缓冲；无数值型变量时跳过透明度规范化。
- `design-studio/crates/design-kernel/src/fig_prototype.rs`：无原型字段时直接返回，原型覆盖无 `prototypeInteractions` 时跳过 alias/catalog/父图构建；覆盖帧只对有 overlay 字段的记录计算。
- `design-studio/crates/design-kernel/src/interop/sketch_symbols.rs`：无符号、无实例、无损坏覆盖的 Sketch 文档走快速返回，保留 `sketchCheckedLibraries` 清理。
- `design-studio/crates/design-kernel/src/interop/swatches.rs`：无自适应/外部色板候选时跳过节点元数据推断扫描。
- `design-studio/crates/design-kernel/src/abeezee_font.rs`：无 ABeeZee 字体时合并字体提及与未嵌入源扫描为一次文本节点遍历。

### 连续缩放 / 拖动 / 旋转帧路径
- `frontend/design-client/src/page-frame-chrome.ts`：按标题文本缓存原始测量结果（全文、省略号、按需前缀宽度），连续缩放改变显示宽度时不重复跑 `measureText` 二分测量；字体加载事件仍清空缓存。
- `frontend/design-client/src/kernel/gpu/compositor-modes.ts`：仅对不可变包节点表按场景标志组合缓存管线模式集合，每次返回新 `Set` 保留调用方可变语义。
- `frontend/design-client/src/kernel/gpu/exact-scene-reuse.ts`：节点复用时改用自有键遍历，避免每帧 `Object.entries` 元组数组。
- 另：开放 PR #5603 已占用 `kernel/render-worker.ts` 并包含像素契约提升等帧路径改动，本 PR 按冲突规避约定未修改该文件。

### 文本 / 玻璃保真
- `frontend/design-client/src/blur-settings.ts`：修复递减 Figma 渐变模糊切换关闭/开启时丢失 `endCount` 的问题；修复 Sketch 渐变模糊切回均匀/渐变时未恢复基准半径的问题。
- `design-studio/crates/design-kernel/src/interop/sketch_styles.rs`：非 Sketch 玻璃导出半径按 `2σ` 规则减半；旧版无参数霜冻玻璃导出为无光学扭曲的 clear 背景玻璃（type 4），不再误写成前景高斯模糊（type 0）。
- `design-studio/crates/design-kernel/src/fig/export.rs`：FIG 导出不再丢弃负 `paragraphIndent`。
- `frontend/design-client/src/import-fig-text.ts`：普通 FIG 文字区段保留水平对齐/段距/缩进的段落覆盖；显式 `NORMAL` OpenType 枚举不再被继承层特性覆盖，写入空特性清除列表。
- `frontend/design-client/src/import-fig-components.ts`、`design-studio/crates/design-kernel/src/fig/components.rs`：组件等比缩放支持负段落缩进范围 `[-10000, 10000]`，并同步缩放 `listSpacing` 与文字区段段落行高/间距/缩进。
- `frontend/design-client/src/text.ts`：`replaceText` 在区段边界使用与 `replaceTextRange` 相同的右偏继承规则。

### 插件运行时兼容与正确性
- `frontend/design-client/src/plugins/rich-host/plugin-data.ts`：`dropMissing` 保留仍存在页面的 `pageExportSettings`，清理已被删除页面。
- `frontend/design-desktop/src/plugin-source.mjs`：匿名 `export default class extends Base` 不再被误擦除 `export default`；`node_modules/` 虚拟模块按最长多段键解析（如 `culori/fn`）。
- `frontend/design-client/src/plugins/rich-host/parameter-values.ts`：参数记录整体通过有界 JSON 校验，补齐顶层字符串/键数量/总预算边界。
- `frontend/design-client/src/plugins/rich-host/network.ts`：插件 fetch 头名按 RFC token 校验，值拒绝所有 C0/DEL 控制字符，阻止原型污染键，并统一剥离 `transfer-encoding`、`upgrade`、`origin`、`referer` 等禁止头。
- `frontend/design-desktop/src/plugin-ui-network.mjs`：304 Not Modified 不再被当作重定向拒绝，返回空响应体。
- `frontend/design-desktop/src/plugin-storage-host.mjs`：存储注册表读取改为单一共享 Promise，持久化前等待读取完成，避免 `begin()` 抢先写回时覆盖已有 scopes。
- `frontend/design-client/src/plugins/rich-host/sketch-instance-overrides.ts`：一次实例覆盖列举内缓存来源校验、禁用字段和库存索引（按键/叶段索引保持首个匹配顺序），消除逐行全树扫描。
- `frontend/design-client/src/plugins/rich-host/sketch-resources.ts`：Sketch 资源准入按 `Map` 增量维护字节/图片计数，避免逐资源全表扫描；外部改动导致计数不一致时回退重算。

## 验证

- `bun x tsc --noEmit`：通过。
- `bun run --cwd frontend/design-client test:render-contracts`：132 passed，0 failed。
- 前端定向套件（`--maxWorkers=2`）：
  - `round9-optimizations.test.ts`：6 passed（`replaceText` 边界、FIG 区段段落/NORMAL 清除、共享文本样式、单选索引不遍历整页、插件数据/参数/请求头）。
  - `blur-settings.test.ts`：6 passed（含新增递减渐变与 Sketch 半径恢复用例）。
  - `text.test.ts`、`import-fig-text.test.ts`、`import-fig-components.test.ts`、`import-fig-issues-*`、`import-fig-nodes/properties`、FIG 变量套件：103 passed。
  - 复制/粘贴/选择/缩放/插件核心定向套件：通过（其中 `paste-over-selection.test.ts` 的真实 DOM 用例和 `clipboard-core.test.ts` 的超大字符串用例在 `origin/main` 上同样失败，分别受本机 JSDOM/字符串上限影响，非本轮引入；`import-svg-compatibility.test.ts` 的 `<style/>` 用例也在 `origin/main` 上同样失败，已用基线源码对照确认）。
- 桌面 Node 测试：既有 `plugin-source.test.mjs`、`plugin-storage.test.mjs`、`plugin-ui-network.test.mjs` 19 passed / 1 skipped；新增 `round9-plugin-contracts.test.mjs` 3 passed（匿名默认类、虚拟多段子路径、注册表预加载、304 响应）。
- Rust：
  - `CARGO_BUILD_JOBS=2 cargo check --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib`：通过。
  - `cargo test ... --lib`：`interop::convert::sketch_styles::tests::` 4 passed；`fig_prototype::tests::` 6 passed；`interop::convert::swatches::tests::` 2 passed；`fig::components::` 1 passed；`interop::convert::sketch_symbols::` 1 passed。
  - `fig::` 过滤运行：123 passed / 1 failed；失败用例 `fig::tests::wave_1217::paragraph_formatting_survives_a_fig_round_trip` 已在暂时恢复本轮 8 个 Rust 文件为 `HEAD` 后复现同一失败（`tests/unit/fig.rs:4492`），确认是基线问题；恢复本轮改动后重新 `cargo check` 通过。
- 仓库门禁：`node scripts/check-repo-contracts.mjs` 0 violations；`node scripts/check-ratchets.mjs` 15 ratchets held or fell，文件行预算通过；`git diff --check` 通过。

## 合成微基准（Bun，共享机器，仅 CPU，不代表真实帧时）

- `duplicateGraph`（2500 根 / 20k 节点）：基线约 35.8 ms（min）/ 36.9 ms（med）→ 本轮约 4.6–7.7 ms（min/med，机器负载有波动）。
- `selectedDocument`（3 节点 / 20k 节点）：约 19.5–22.1 ms → 11.0–12.8 ms；`serializeNodePacket`：约 15.5–17.6 ms → 10.9–11.2 ms。
- `captureNodeGraph` 仍按公开契约克隆完整来源文档，保持约 14.9–23.6 ms（未用契约换性能）。

## 未做的验收

- 未运行真实 Electron/GPU 帧时、Metal/WebGPU 呈现、真实 Figma/Sketch 窗口导入导出或 Windows/Linux 真机验证。
- 未改变任何精确渲染、PNG/readback、导出字节、序列化字节、资源/准入预算或诊断契约；所有缓存均受不可变快照/明确回退路径约束。
