# 验证结论

- [2026-12-24 Sketch 蒙版操作与框选蒙版链（#5834）](SKETCH_MASK_OPS_MARQUEE_5834_20261224.zh-CN.md)（二次 ⌃⌘M 拆解蒙版组而非升级外层蒙版、Flatten 保留自身 mask/maskType/maskChain 并提 schema 门槛、框选/套索改用与引擎点击和渲染链对齐的 `owningSiblingMask`（多蒙版/隐藏 shape 蒙版/空 alpha/页面级）；新增 5 例 jsdom 回归（main 3 失败→改后 5 通过），蒙版/框选/展平既有套件与三类 Node 契约失败集合与 main 相同，tsc/契约/ratchet 通过；未做真实 Electron 实窗与桌面 Sketch 本机对照）
- [2026-12-24 Sketch 布局 ⇧H/⇧V 保持画框/画板正立（#5830）](SKETCH_FLIP_FRAMES_UPRIGHT_5830_20261224.zh-CN.md)（`keepFramesUpright` 去掉 `uiMode === 'figma'` 限制使 #5060 机制覆盖 Sketch 布局：容器正立、子层镜像、Stack 反转排列流；新增 5 例 jsdom 回归（main 4 失败→改后 5 通过）、触及翻转的既有套件失败集合与 main 相同、tsc/契约/ratchet 通过、`engine.ts` 保持 5298 行；未做真实 Electron 实窗与桌面 Sketch 本机对照）
- [2026-12-24 Sketch 多选混合数值框方向键微调后 ⌘Z/⇧⌘Z 被吞（#5831）](SKETCH_MIXED_FIELD_HISTORY_KEYS_20261224.zh-CN.md)（`DraftInput` 新增 opt-in `forwardHistoryKeys`：`data-document-number` + `ownsTarget` + 干净草稿态 ⌘Z/⇧⌘Z 转发，与单值框 #5381 判定逐条一致；混合分支 `MixedNumberField` 启用，其余 58 处 DraftInput 用法不受影响；新测试 4 用例 main 上 3 失败改后 4/4，相关 14 个测试文件失败集合与 main 既有失败完全相同，tsc/契约/ratchet/脚本测试通过；未做真实 Electron 实窗验证）
- [2026-12-24 着色器构建回归：重新生成 rational-filter.glsl 同步 prechecked 首尾像素复用（#5827）](SHADER_GLSL_RATIONAL_PRECHECKED_20261224.zh-CN.md)（`generate-rational-glsl.py --check` 在 main `59c464799` 退出码 1，重跑生成器同步 WGSL `rfChannel` 的 `prechecked`/`firstBits`/`lastBits` 结构并新增生成器转写锚点测试；生成器 12/12、render-contracts 132、renderer-contracts 56、shader-module-isolation 4 全通过且 main 基线失败集合不变，tsc 0 错误；未做真实 GPU/WebGPU/WebGL2 实窗像素对比，未重建 WASM（GLSL 仅经 `?raw` 进 TS WebGL2 驱动））
- [2026-12-24 Sketch 热区禁止进入矢量点编辑并拒绝实例内部/含主源图层转换（#5835）](SKETCH_HOTSPOT_5835_20261224.zh-CN.md)（`canEnterOutlineEdit` 系排除 `isSketchHotspot`，Canvas/SketchWindowTools/LargeDocumentWorkspace 调用点传 doc 且 `Canvas.tsx` 行数不变；`hotspotSource` 补 `instanceOrigin`/组件主源守卫；真实 Canvas+Editor 5 例新增测试 main 4 失败、改后 5/5 过；83 文件 609 用例失败集合与基线既有失败完全一致；tsc、契约与 ratchet 通过；未做 Electron 实窗与原生 Sketch 对照）
- [2026-12-24 Sketch 转为轮廓不再产生画框并保留 maskChain/sketchFade（#5832）](SKETCH_OUTLINE_FRAME_5832_20261224.zh-CN.md)（`buildGeometryOutlinePlan` 在 Sketch 布局用普通编组包裹、两分支补拷 `maskChain`/`sketchFade`；真实 Editor+WASM 几何内核 4 例新增测试 main 全失败、改后全过；54 个相关测试文件失败集合与 main 持平（5 例既有失败）；tsc、渲染/节点契约、仓库契约与 ratchet 通过；未做 Electron 实窗与原生 Sketch 对照）
- [2026-12-24 组件主源「允许覆盖」清单补全与实时对账（#5841）](SKETCH_SOURCE_OVERRIDE_ALLOW_5841_20261224.zh-CN.md)（新建 Symbol Master 覆盖清单补 textStyle/layerStyle/fillColor/tintColor/isVisible，首次勾选后与主源当前子节点合并对账：新增子层出现、取消勾选保留、死路径剔除、重复条目与 10000 上限保持；3 个新用例 main 失败→改后通过，组件/覆盖/桌面宿主 1619 项回归与 main 基线失败集合一致，tsc/契约/ratchet 通过；未做 Electron 实窗与原生 Sketch 对照）
- [2026-12-24 制作网格拖拽预览确认丢弃与堆栈文本换行（#5840）](SKETCH_MAKE_GRID_DRAG_PREVIEW_WRAP_5840_20261224.zh-CN.md)（Make Grid 对话框订阅预览通道同步画布拖拽并按通道值提交，堆栈 Size to Fill 宽度轴与面板 setRelativeSize 补 text wrap（#5431 同语义）；4 个新用例 main 失败→改后通过，make-grid/sizing/布局相关回归、tsc、渲染/Node 合约 461 项、契约与 ratchet 通过；未做 Electron 实窗与原生 Sketch 对照）
- [2026-12-24 自定义快捷键方案隔离、保留键、全部重置与报错修正（#5943）](SHORTCUT_PROFILE_5943_20261224.zh-CN.md)（`shortcutOverrides` 按 `figma`/`sketch` 方案分槽位并迁移旧扁平数据；补齐原生窗口/标签/系统保留键及中英文冲突来源；设置面板新增「重置全部快捷键」；自录默认键清除覆盖；`⌘Enter` 给出不支持主键文案；基线新增用例 6 failed→6 passed，13 文件 187 passed，typecheck/契约/ratchet 通过；未做 Electron 实窗与跨平台实机验收）
- [2026-12-24 发布组件清单与 Staged 验收检查记录（#88 / #85）](RELEASE_ACCEPTANCE_INVENTORY_20261224.zh-CN.md)（当前 `main` `50df0c585` 无包组件清单 `306/306` Rust、`13/13` JS、`124` 字体、`16` 图标、`2/2` 参考许可，`14/14` 通知一致；历史 `0.0.0.1` 三平台包哈希仅作历史记录；staged 缺侧车 fail-closed；补齐 `--bundle-dir`/`--electron-dist` 解析与测试；未做签名包及跨平台 GUI 验收，`releaseAcceptance: not_closed`）
- [2026-12-23 精确认证、SIMD/SWAR 扫描与原生并行热路径](ROUND7_EXACT_CERTIFIED_SIMD_20261223.zh-CN.md)（sRGB 显示精确 float-bit 桶+直接写入、WGSL/GLSL 精确 divideRN/sqrtRN 估计+整数认证+回退、渐进式 JPEG 原生 DCT 块并行、不透明帧跳过反预乘、栅格/文本/Base64/几何微路径、Go fastscan MCP JSON SIMD/SWAR 扫描、前端/桌面/MCP 分配削减；Metal 109,629 语料 0 差异与配对 GPU/JPEG/Go/JS 测量，Rust/Go/TS 定向测试与类型检查通过；未做 Electron/跨平台实机验收）
- [2026-12-24 连续缩放精修滤波列支持的场景计划短路](FILTER_COLUMN_SUPPORT_PLAN_SKIP_20261224.zh-CN.md)（`compiledFilterColumnSupport` 对已绑定原生场景计划用 `hasFilters`/`hasPrefixFilter` 能力位短路整场景扫描，回退扫描去掉逐节点过滤数组；合成 9,403 节点 Bun CPU 微基准无滤镜绑定路径 0.12346 → 0.00001 ms/调用、合格 blur 路径 0.14247 → 0.04353 ms/调用，新旧结果一致；定向 Vitest/typecheck/渲染契约/仓库契约/ratchet 通过；未做 Electron/GPU 实窗验收）
- [2026-12-23 第八轮：分页编辑 O(1) 拓扑继承、Canvas 重复计算、插件/桌面/MCP 与 Rust 热路径](ROUND8_PAGED_HOTPATHS_20261223.zh-CN.md)（分页文档编辑/校验/共享文档不物化节点表、PoseTopology transition 内 O(1) 继承、pixelSourceContract 快路径、Alt 测量/几何去分配、插件 SHA-1/Base64/Drop、桌面 codec/native 插件单次序列化、MCP artifact 去二次 JSON、Rust 大型文档借用 ID/排序二分与 GPU 零拷贝；`Editor.update` 5k/22k 节点配对基准 0.13–0.19 ms vs base 1.37–7.76 ms；tsc、定向 Vitest、渲染契约 132、桌面 69、MCP 264、契约/ratchet、cargo check 与 plugin_storage 测试通过；未做真实 Electron/GPU 帧时或跨平台实机验收）
- [2026-12-23 多 agent 汇编/SIMD、测试加速与编译资源优化](ROUND8_ASM_TEST_BUILD_20261223.zh-CN.md)（扩展 ColorDodge/ColorBurn/SoftLight 精确 NEON/SSE2 混合模式、修复 x86 SSE2 straight RGBA8 舍入、HEIC memchr 扫描；Vitest worker 字体预热与假时钟；WASM-first 桌面构建、`--if-stale`、GPU 最小 dev 特性、增量缓存清理与 CI 去重/缓存；定向 Rust/JS/ASan/Rosetta 对拍与契约通过，未做真实 GPU/Electron/Windows 实机）
- [2026-12-22 第六轮精确输出与前端编码热路径](ROUND6_EXACT_OUTPUT_HOTPATH_20261222.zh-CN.md)（默认 sRGB 显示精确阈值表替代逐像素 powf、字体测量缓存 Arc 去深克隆、文本换行断点有序 Vec+二分、GPU 缓存键显式投影、SVG %g 栈缓冲/预分配与重复路径复用、Sketch 文本投影去整层克隆、UTF-8 分块编码长度与 Base64 规范校验；定向 Rust/前端测试、差分 oracle、契约与 ratchet 通过；未做真实 GPU/Electron/WASM 验收）
- [2026-12-22 文档校验的 schema 门控单次遍历节点表](SCHEMA_GATE_SINGLE_WALK_20261222.zh-CN.md)（`validateDocument` 的十六个 schema 门控由各自遍历整张节点表合为一轮、异常延迟到原门控位置重抛，不改任何校验、消息或抛错顺序；Apple M4 Node V8 共享负载下同进程交替：27 000 节点 schema 2 单次校验 40.2 → 22.4 ms（1.80×，中位 1.95×），schema 42 与 30／500 节点文档持平；与 main 整函数对拍 6 万 + 2 万份文档 0 差异（含 4 000 余份校验内抛 `TypeError` 的畸形文档）、引用 `validateDocument` 的 217 个测试文件失败集合与 main 相同、typecheck／契约／ratchet／渲染契约／MCP 通过；逐字符 uuid 校验实测更慢已撤回；未做 Electron 实窗、真实文档或帧时验收）
- [2026-12-22 第六轮多层精确优化：补偿 FMA 原生内核、着色器索引、恢复/HEIC 单缓冲与前端零拷贝](ROUND6_EXACT_FMA_ZEROCOPY_GPU_20261222.zh-CN.md)（x86 AVX2/AVX512+FMA 补偿 unorm255 转换、Normal 合成/量化快速通道、单位 alpha 精确行 skip 快路径、GPU 图集/前缀索引与 uniform 复用、恢复源哈希复用与 HEIC 单缓冲、矢量几何校验/解码去重、CPU 瓦片/FIG stored 零拷贝与 JSON 键遍历去分配；Rust/前端定向测试、Naga 组合校验、x86_64 语法检查与契约/ratchet 通过，未做真实 GPU/Electron 帧时）
- [2026-12-22 桌面错误上报补全、批量清理、FFI 对齐与 GPU 包热路径](DESKTOP_ERROR_FFI_PACKET_20261222.zh-CN.md)（共享主机错误词表补齐/客户端启动与后台失败单行摘要、localEmptyTrash 单事务批量清理、Home 并发预览合并、DesktopSession 销毁清理、移动 FFI 不透明句柄对齐 fail-closed、GPU 帧包请求键借用/去深拷贝与显示预算缓存键借用；Rust FFI/packet、客户端/主机定向测试、typecheck、`verify-mobile-bindings`、仓库契约与真实 Electron 连续操作 5 项 + 产品回归 5 步通过；未测 Windows/Linux/Android/iOS 实机）
- [2026-12-21 前端、原生 x86_64、着色器与存储热路径多语言优化](POLYGLOT_FRONTEND_NATIVE_PIPELINE_20261221.zh-CN.md)（`sceneRgb`/选择缓存/JSON 提升/Inspector 切片/进度 IPC 合并、字节盒/帐篷前缀着色器 8KiB 工作组与重复加载、x86_64 SSE2 合成/Q12/直读、foldhash/Fx 映射、字体测量 scratch 且大型 JSON 非改名编辑跳过导航重建；Rosetta 2 对拍 0 差异，未测真实 Intel/AMD/Electron 帧时）
- [2026-12-22 深层热路径优化：原生扫描/差分、字体/阴影/栅格与 GPU 前端缓存](ROUND5_DEEP_HOTPATH_20261222.zh-CN.md)（零分配 lattice/水平滤镜、冻结 ramp/plan 缓存、Node UTF-8 保存跳过重复 isUtf8、C11/C++17 movemask+ctz 扫描与 diff、font 借用/懒克隆、foldhash compositor 与克隆消除、线程本地 RasterWorkspace、源位图 LUT/不可变借用；交叉编译 38 目标、Rosetta x86 对拍与前端测试通过，未做真实 Intel/Electron 帧时验收）
Markdown 结论记录一次实际运行能够支持的范围。复现入口见[本地测试使用方式](../../testing/README.md)，提交标准见[贡献指南](../../CONTRIBUTING.md)。

日常快跑、已构建产物的实窗对照和用例索引见[本地回归与实窗性能验收](LOCAL_REGRESSION_FLOW.zh-CN.md)。

## 一条结论需要的信息

- 日期、平台与架构。涉及画面或计时时，再记录系统、设备、驱动、DPR、窗口、构建 profile 和相关开关。
- 待测源码的提交或工作区差异，工具链和实际 WASM／原生构建来源，夹具标识与哈希。基线和候选分别注明。
- 运行的命令、输入、可复用脚本、预期断言、实际结果和边界。写清通过、失败、跳过或未运行的具体范围。
- 画质、性能或发布结论写明该次执行的对应门槛、测量结果和拒绝条件。需要追溯的日志、截图、trace 可保留摘要、关键数值与哈希。调试原件在复核后清理。

- [2026-12-24 Sketch Guides 2.5.2 原包 11 条命令的受限本地支持（#5773）](SKETCH_GUIDES_5773_20261224.zh-CN.md)（定位 6 组缺失调用（currentArtboard/coscript.setShouldKeepAround/标尺数据面/rulerBase/parentObject+convertRect+frame.rect/NSClassFromString），guest 标尺桥 + `sketchGuidesChange` 宿主操作走既有 page.update/node.update；新增 11 用例全过（页/画框、保留旧线、作用域清除、撤销/冷开/隔离/明确拒绝），rich-host 套件失败集合与 main 相同（9 例既有）；tsc/契约/ratchet/脚本测试通过；未做 WASM 重编、实窗与跨平台验收）
- [2026-12-24 LayerRenamer 1.3 原包三条命令的受限本地支持（#5579）](SKETCH_LAYER_RENAMER_5579_20261224.zh-CN.md)（探针定位 object/forKey_ 等下划线选择器、COSAlertWindow surface、MOClassDescription 下划线别名、select_byExtendingSelection_/indexOfLayer_、NSStringFromClass、NSPasteboard 显式拒绝；Rename/Select 真实生效（撤销/冷开/隔离断言），Outline 于剪贴板处明确 fail-closed；新增 4 用例全过，rich-host 失败集合为 main 既知子集；NSUserDefaults 跨运行持久化与 3 按钮表单中间选项未支持，已在记录中说明）
## 记录

- [2026-12-24 Sketch 受限本地面板补齐 web-view 插件构造链（#5788，Resize 2.1.0）](SKETCH_RESIZE_WEB_VIEW_PANEL_5788_20261224.zh-CN.md)（定位首个失败调用为 `addInstanceMethodWithSelector_function_`（cocoascript-class ObjCClass 构造 WindowDelegateClass）；补该别名、`registerClass` 返回已注册类、面板根 contentView 有界 superview、threadDictionary `removeObjectForKey`；3 项新测试复刻原包构造/提交/取消流程，main 上恰报 issue 的 `not a function`、改后全过，定向 Vitest 173+16、tsc、契约与 ratchet 通过；未跑原包 ZIP、Electron 实窗与 desktop 宿主套件未验）
- [2026-12-24 Sketch 同步提示的有界重放桥兼容（#5787，Scale all in place 3.1.2）](SKETCH_SCALE_ALL_IN_PLACE_SYNC_PROMPT_5787_20261224.zh-CN.md)（`sketch`/`sketch/ui` 的 `getStringFromUser` 接入既有 `promptInputSync` 挂起—异步提示—记忆化重放桥：答案同步返回、取消回初始值、无处理器或 fallbackAsync 仍显式拒绝；4 项新测试覆盖正数/零/负/取消/多图层自中心取整/文本排除/撤销/FD 冷重开，main 上 3/4 失败改后全过，定向 Vitest 64+21、tsc、契约与 ratchet 通过；更新 #4672 先例测试语义并记录并行 stash 竞态；未跑原包 ZIP、Electron 实窗提示 UI 未验）
- [2026-12-24 Sketch 原生框架加载 fail-closed（#5785，A Lion 0.1.1）](SKETCH_A_LION_NATIVE_FRAMEWORK_5785_20261224.zh-CN.md)（`Mocha.sharedRuntime().loadFrameworkWithName_inDirectory` 由假装成功改为结构化 `unsupported_api`（含框架名、不执行 Mach-O、迁移方向），补 `context.plugin.url()` 与 `NSBundle.resourceURL()` 只读虚拟 URL 让原脚本到达该入口；原包逐字 `go` 脚本测试 main 上失败、改后通过且文档字节不变，定向 Vitest 62、tsc、渲染契约 132、契约与 ratchet 通过；未跑原包 ZIP、未做对齐等价实现、Electron/真实 Sketch/action 分发未验）
- [2026-12-24 Figma 严格 PNG 参考门禁：纹理斜坡映射与无 Pillow 解码](FIGMA_STRICT_PNG_2478_20261224.zh-CN.md)（`test:figma-pixels --by-exporter` 在 CPU/WASM 上把 4 张 `texture-ramps` 参考由不可比转为 0 字节一致：403 一致/96 不可比 → 407/92，53 差异与 7 文字模板缺图保持不变；PNG 解码改为内置纯 JS 并补确定性回归测试，未关闭 #2478，未做真实 Electron/GPU 验收）
- [2026-12-23 汇总跟踪单 #1696 / #91 / #131 核对与 #3238 依赖](TRACKER_AUDIT_1696_91_131_20261223.zh-CN.md)（基于 `main` @ `50df0c585` 的 GitHub 状态、提交祖先与现有测试核对；#1696/#91/#131 建议继续开启并更新旧复选框，未运行 Sketch/Figma/Electron 原生验收或签名包）
- [2026-12-23 布尔轮廓提取改用稠密索引：整函数逐位对拍 20,166 例与共享负载下的交替基准](GEOMETRY_BOOLEAN_CONTOUR_INDEX_20261223.zh-CN.md)（`boolean_with_rules` 的轮廓游走由每步 `BTreeMap`/`BTreeSet` 查找改为按键序的稠密索引（前缀和 + `Vec<bool>`），浮点表达式逐字不变；与 `origin/main` 整函数逐位对拍 20,166 例 0 差异（基准五种工作负载、随机凸/自交多边形、共边、微偏移、退化与非有限输入，277,443 次转向比较），9 处反向注入 7 处被抓、另 2 处只在精确平局下改变结果而语料 0 平局；共享负载 M2 Pro 上同窗交替进程：`rings` 中位 10.74 → 8.33 ms（1.29×）、`stack` 9.80 → 7.66 ms（1.27×）、`pair` 1.41×、`stripes` 1.03×、`columns` 持平；几何 crate 121 项、内核 `suite_core_1` 126 项与 `--lib` 1487 项单元测试（另 9 项在本机对基线同样失败）、内核 WASM 目标类型检查、clippy／契约／ratchet 通过；未构建或运行 WASM 产物，未做真实 Electron 窗口与其它平台验收）
- [2026-12-23 大文档索引回放跳过碰不到记录字段的标量编辑](LARGE_DOCUMENT_INDEX_EDIT_LOG_SKIP_20261223.zh-CN.md)（`DiskIndex::entry_from` 用最远字段末端过滤编辑日志，内层回放循环与错误文本未改；与逐字保留的旧循环和带计数的模型三方差分：24,000 份文档、701 万个经 `scalar_edit`/`replace_branch` 的编辑、47.2 万次记录读取 0 差异，生产跳过数等于模型；注入 8 处缺陷 7 处被抓住、1 处是等价变异；共享负载的 Apple M2 Pro 上进程内配对交替计时，编辑都在记录之后时 128 条记录 10.2 → 0.40 ms（25×），都在之前时慢 1.4–2.0%；`large_document` 127 通过、整 crate 244 通过，ratchet 与仓库契约通过；未在 Electron 实窗、真实文档、WASM 或其他平台验证）
- [2026-12-23 Hug 文本锚点在结果不变时跳过 bidi 分析](LAYOUT_TEXT_ANCHOR_BIDI_SKIP_20261223.zh-CN.md)（`text_anchor_factor` 只在 `start` / `end` 对齐时做 UAX#9，`resize` / `would_resize_noop` 在宽度差为 0 时不再求锚点，布局输出逐位不变；与 `origin/main` 差分 63,196 例、695,156 次比较 0 差异，注入的 5 处缺陷全部被捕获，4 条内核测试命令的失败名单与基线相同；Apple M2 Pro 重载下合成 2,000 个 Hug 文本节点的 `resolve` 最快 1.8–3.8×（400 字符段落 203.5 → 53.8 ms）；未做 Electron 实窗、真实文档或 WASM 运行时验收）
- [2026-12-23 覆盖层目标框只计算所在根的子树](CLIENT_SINGLE_NODE_LOOKUPS_20261223.zh-CN.md)（`SketchCanvasOverlay` 的目标框由整页 `scene()` 改为只访问目标所在的页面根：与旧表达式在 900 份通过 `validateStructure` 的文档上对拍 87,054 次 0 差异，注入的 4 处缺陷全部被抓住；Apple M2 Pro Node V8 合成夹具 10 万节点小根 81 → 0.17 ms（482×）、大根 112 → 1.8 ms（61×）、一个根几乎就是整页 1.68×，改后的下限是页面的根数；同心圆角父级查找核实后未改，因为刚加载的快照没有变更见证、`allParents` 每次重建与旧扫描持平；未做 Electron 实窗、真实文档或帧时验收）
- [2026-12-23 同心圆角参考线的父级查找不再扫描整张节点表](CONCENTRIC_PARENT_LOOKUP_20261223.zh-CN.md)（`concentricParentRadius` 改读 `editor.parentMap(chromeDocument)` 的父级索引，每次渲染取一次；页面 id 与节点 id 相同的文档能通过校验，故加一行守卫；与旧首中扫描差分：700 份随机文档 18 333 次加 277 份同 id 文档 7 521 次查找 0 差异，真实 `Editor` 的 10 个发布快照上索引等于 `allParents`，9 处注入缺陷全部被捕获；共享高负载 Apple M2 Pro Node V8 两遍：选中 500 个图层的一次渲染在 5 000 / 20 000 / 100 000 节点上由扫描 1.0–1.1 s / 3.5–9.3 s / 69–77 s 降到索引实测 0.07–0.48 ms；定向 Vitest、typecheck、契约与 ratchet 通过；未做 Electron 实窗、真实文档或帧时验收）
- [2026-12-23 结构编译只全量索引 before、after 按 diff 范围读取](OP_SYNC_STRUCTURAL_COMPILE_SCOPE_20261223.zh-CN.md)（`compile()` 不再对 after 做全量 `augment`、也不再复制全部子节点表：before 仍全量索引一次，after 与模拟器只覆盖 diff 点名、被移动或被操作触及的记录，记录读 `after.nodes`、删除读 after 自己的键，读不准的输入回到原全量路径；Apple M2 Pro Node V8 共享负载下同进程交替：20 291 节点七种结构编辑每次调用少用 36–56% 的时间（min 比值 1.57–2.28×），102 611 节点少用 45–59%；与 main 整模块对拍 531 万余对 0 差异，注入 23 处缺陷 20 处被抓到、3 处不改变输出；定向 node/Bun/vitest 测试、typecheck、契约与 ratchet 通过；未做 Electron 实窗、真实文档或帧时验收）
- [2026-12-23 桌面桥接帧只编码一次](DESKTOP_BRIDGE_FRAMES_ENCODE_ONCE_20261223.zh-CN.md)（design-render stdin 与自动化桥回复的 JSON 行由拼字符串再交给流改为一次编码成 Buffer 写入，字节与字节记账和旧写法逐项相同：新增 7 项差分用例，旧源码正向对照 118/0/1，7 处注入缺陷全部被发现；Apple M2 Pro Node V8 共享负载下 ABBA 微基准，纯 ASCII 帧同步编码 + 写入的 CPU 64 KiB 13 → 8 µs、1 MiB 186 → 106 µs、8 MiB 1.50 → 0.84 ms、16 MiB 4.5 → 1.7 ms，含中文或 emoji 的帧只有 1.04–1.24×，一两百字节的交互帧持平；契约、ratchet、定向与全量桌面测试通过；未做 Electron 实窗验收）
- [2026-12-22 `fast-rgba8` 行编码器在 Apple M4 上的实测与启用](FAST_RGBA8_M4_20261222.zh-CN.md)（C++ NEON 与 Rust 行编码器 11 个用例输出逐字节相同；高负载下按进程 CPU 时间配对共 22 轮，半透明与带步幅行 Rust 每调用少 23–25% 且 22/22 更低，不透明行约 −2%，`outside` 与 `png` 两个未改动路径略慢约 0.04–0.15 ms 且未定位；桌面构建只为 `aarch64-apple-darwin` 目标传入该特性，`design-color` 带/不带特性各 84 项通过；无空闲机器墙钟数据，无其他机型与其他平台数据）
- [2026-12-22 通用编辑入口按记录起草](RECORD_DRAFT_PRODUCER_20261222.zh-CN.md)（`produceDocumentDraft` 在已有分页节点表的文档上逐条起草记录、只复制受影响的一页：Apple M4 Node V8 合成夹具上单条记录编辑 5 000 节点 170 µs → 9 µs、108 000 节点 5.3 ms → 5 µs，真实 `Editor.update` 改名 1.5–1.8×；与旧实现差分 8 万余例 0 差异，全量 vitest 失败名单与 main 相同；一条配方里展开复制大量已有记录慢 5–19%；未做 Electron 实窗与真实文档验收）
- [2026-12-22 第四轮多层优化：CPU 精确滤波、归档/FIG 导入、WASM 导出单次校验、GPU 着色器与前端热路径](ROUND4_CPU_GPU_IMPORT_FRONTEND_20261222.zh-CN.md)（精确区间/通道前缀融合、噪声双通道单遍历与旋转三角缓存、WASM 单次解析校验、FIG 延时索引/零克隆、Sketch 脏页保存、着色器位运算与四采样 helper、前缀 128 位展开、前端 dataset/缓存/校验热路径；定向单测、Naga 编译、渲染契约与仓库契约通过；保留既有失败项，未做真实 GPU/Electron 帧时）
- [2026-12-22 深度优化第二轮验证](DEEP_OPTIMIZATIONS_ROUND2_20261222.zh-CN.md)（QuickJS 宿主 ArrayBuffer Base64/image/postMessage 二进制桥、文档紧凑 JSON 显式投影替代 `JSON.stringify` replacer、颜色管理 ICC/宽色域行带并行；含旧实现差分 1000 份 0 差异、Rust 位级并行对拍与高负载下配对墙钟方向性记录）
- [2026-12-21 项目级库与算法优化验证](LIBRARY_ALGORITHM_OPTIMIZATIONS_20261221.zh-CN.md)（memchr/simdutf8 格式扫描、LibDeflate PDF FlateDecode、foldhash 读缓存与 large_json 去重指纹、既有 SIMD Base64 与硬件 SHA-256 接线、zlib slicing-by-8 CRC 与 NMAX Adler-32；含论文/上游基准与未采用候选，Rust/WASM/TS 定向测试）
- [2026-12-21 性能热点与优化面调研](PERF_HOTSPOT_SURVEY_20261221.zh-CN.md)（合成 2.2 万／10.9 万节点文档上的真实 WASM 阶段计时与 V8 CPU 剖析：加载 5.5 s 在 JS 侧的校验／紧凑编解码／深冻结；通用编辑入口 `produceDocumentDraft` 因 Immer 复制整张节点表而线性增长到 57 ms，拖动旁路 0.01 ms；C／C++、Electron、GPU、Rust 构建、SQLite、竞争项目各项的只读调研与优先级；紧凑 JSON 编码器实验输出一致但无收益，已撤回；未做 Electron 实窗与 GPU 验收）
- [2026-12-22 宿主内存与磁盘派生的动态资源预算（#4818）](DYNAMIC_RESOURCE_LIMITS_4818_20261222.zh-CN.md)（客户端/宿主/Rust 共用选择器，移除 30+ 固定产品上限；受信任启动内存与本地卷容量驱动，非法读数失败关闭；类型检查、定向 Vitest、宿主与 Rust 容量/字体/GPU 测试及契约/ratchet 通过；未做 Windows/Linux 实机或完整 GPU 帧时验收）
- [2026-12-21 macOS 原生优化与原生边界验证](MACOS_NATIVE_OPTIMIZATIONS_20261221.zh-CN.md)（原生菜单撤销/重做就地更新、Dock 图标缓存与打包态跳过、macOS 最近文档跳过无用 JSON 镜像、Mach `host_statistics64` 替换 Rust `vm_stat` 子进程、Apple Silicon NEON UNORM 无除法补偿乘法；多智能体分析结论与 Swift/AppKit/Metal 边界；单测、Rust 位级/ASan/UBSan/交叉编译通过，未做 Electron 实窗与跨平台实机）
- [2026-12-21 子节点重排编译不再 splice](OP_SYNC_REORDER_NO_SPLICE_20261221.zh-CN.md)（`reorderOps` 对 ≥ 512 个子节点的列表改为先 `indexOf`、扫描超过 4n 才建索引、计数代替 splice，操作序列与原扫描逐个相同；Apple M4 Node V8 合成夹具：单层移动持平（与 511 对照同一噪声带），反转 5×（512）到 119×（20000 个子节点，176 → 1.6 ms）；仓库内 26 项 + 差分 7 万余组 0 差异；未做 Electron 实窗、真实文档或其它引擎验收）
- [2026-12-21 第三轮多层优化：CPU 滤波/采样、WASM 编码、GPU 着色器与导入路径](ROUND3_CPU_GPU_IMPORT_PREVIEW_20261221.zh-CN.md)（精确滤波 support 扫描上提与 RGBA8 内部 texel 快路径、wasm simd128 编码对拍、WGSL/GLSL 循环/加载去重与共享覆盖 header、流式 tile cache 全局键、PDF/FIG schema 缓存与单次归档读取、前端成员集合缓存；CPU/WASM/前端定向测试与契约通过，未做真实 GPU/Electron 帧时）
- [2026-12-21 WGSL 有理滤波/精确前缀加载与商估计优化](WGSL_RATIONAL_FILTER_LOADS_20261221.zh-CN.md)（`rational-filter`/`certified-rational` 维度提升、连续字增量寻址与精确认证快速商；`certified-prefix`/`prefix-int256` 系数复用与 256 位快速商；Apple M2 Pro Metal wgpu 微基准 1.15–2.32×、两次独立运行逐字节一致；保留了既有协议的精确回退；Windows/Linux 与其他 GPU 未运行）
- [精确覆盖与采样 WGSL 的固定循环展开和常量位运算](WGSL_COVERAGE_SAMPLING_LOOPS_20261221.zh-CN.md)（`coverage64.wgsl`/`sampling.wgsl` 固定循环展开、常量无符号除模改位运算；Metal 硬件 oracle 逐字节一致，配对 compute 微基准覆盖约 2.40–2.55×/完整解析覆盖约 1.31×/精确采样 1.66–1.71×，未测 Windows/Vulkan/WebGL 实窗）
- [滑窗盒式模糊的无除法分块装载与 8 KiB 工作组数组](WGSL_SLIDE_BLUR_LOADER_20261220.zh-CN.md)（`loadSlideTile` 每线程固定一行、按 16 步进 tap 并上提行相关计算；`shared_rgba8` stride 132→128、2112→2048 u32 避开 Metal/Naga 单工作组数组 >8 KiB 慢路径；真实 Metal wgpu 18 组 ABBA 中位改善 94.4%–98.0%，Electron/Tint 1.9%–36.6%，旧/新与 CPU oracle 逐字节一致；未测其他 GPU/帧时）
- [2026-12-21 AArch64 汇编精确 8×8 DCT-II 量化与渐进式 JPEG 编码](AARCH64_DCT_JPEG_20261221.zh-CN.md)（渐进式导出 opt-in 路径：CPU 剖析 DCT 占典型 1080p 45%–52%；新增 `aarch64_dct_kernels.S` 叶子内核，内核 32,400 块中位 159.75→125.1 ns/块约 1.278×，完整 `encode_progressive_jpeg` 在 512/1024/1080p flat/UI/photo q80 降 10%–13%、高熵 photo/noise q100 降 4%–6%；24 个夹具逐字节一致、2600 组特殊值/异常 cos/quant 与标量 oracle 0 差异、ASan/UBSan 与 187 项 Zig 交叉编译通过；未在 Linux/Windows/iOS/Android 实机、Electron 或默认非渐进路径运行）
- [原生硬件 SHA-1（ARMv8 SHA1 / x86 SHA-NI）](NATIVE_SHA1_HARDWARE_20261220.zh-CN.md)（C11 标量 oracle、ARMv8 SHA1 与 x86 SHA-NI intrinsics、Sketch/FIG 生产调用接线；NIST 向量/填充边界/集成套件/Zig 六目标/ASan/UBSan 通过；Apple M2 Pro 微基准硬件最快约 1.94 GB/s，较 Rust `sha1` 软实现约 2.31×，实际 Sketch/FIG 集成路径导入约 −9.35%；x86 SHA-NI 实机未运行）
- [桌面错误日志、渲染回退输出与热切换缓存](DESKTOP_ERROR_CACHE_SWITCH_20261221.zh-CN.md)（共享主机有界错误日志与插件/Figma MCP 封装、WebGPU 回退单行日志与本地诊断、工作区 zswap 快照保留/流式解码/`isWellFormed` 快路径、Home 预览状态回收；补充客户端单行失败摘要与抑制、插件存储注册表原子串行写入、最近文档批量写入、skills 状态缓存键修正、Home 元数据/预览 LRU 边界；单元测试、typecheck、desktop-dev 构建与真实 Electron Metal 连续操作 5 项通过；未测 Windows/Linux/Android/iOS）
- [视口批绘和导航预览的回收](VIEWPORT_GPU_ZOOM_DEFAULT_20261220.zh-CN.md)

- [选择预热的时机和边界](IDLE_WARM_SELECTION_DEFAULT_20261220.zh-CN.md)
- [跨容器拖动和切页取消](DEFER_DRAG_REPARENT_DEFAULT_20261220.zh-CN.md)
- [2026-12-20 多语言边界与共享着色器同源验证](POLYGLOT_SHADER_BOUNDARIES_20261220.zh-CN.md)（3×4 颜色控制 SIMD、Swift/Kotlin smart-guide 入口、Android JNI/ABI Zig 交叉检查、Go 工具 CI、WGSL/GLSL 生成器同源与显示显式 mip 采样）
- [2026-12-19 原生平台字体匹配、精确渐变场与十六进制颜色 LUT](NATIVE_FONT_COLOR_DATA_20261219.zh-CN.md)（CoreText / DirectWrite / fontconfig / Android AFontMatcher 名称到路径加速与 grapheme 安全截断、逐位等价稠密渐变场、8-bit 十六进制颜色 LUT；宿主单测与 Zig 交叉编译，未在 Windows / Linux / Android / iOS 实机、Electron 或 GPU 上运行）
- [2026-12-20 复杂矢量、滤镜、半透明与高刷新率合成](VIEWPORT_VECTOR_FILTERS_20261220.zh-CN.md)（WebGPU 实窗、窗口变化采样、呈现器峰值、分页编码与临时工作区验证）
- [2026-12-19 分页编辑、超预算增量编码与缩放停稳](LARGE_DOCUMENTS_SETTLE_20261219.zh-CN.md)（普通文档、SQLite 临时工作区和 Mac 实窗的隔离对照，包含连续输入与呈现器占用边界）
- [2026-12-19 普通编辑、增量保存与视口驻留](LARGE_DOCUMENTS_P0_P1_20261219.zh-CN.md)
- [2026-12-20 AI 深度样式与 Sketch/Figma 对齐验证](AI_DEEP_STYLE_PARITY_20261220.zh-CN.md)（共享样式/布局网格/样式变量绑定与 Figma 插件/AI/MCP 读取；离线 QuickJS/Node/Vitest/TypeScript 验证，未做真实 Electron/Sketch/Figma 实窗验收）
- [2026-12-19 工作集分块传输与版本查询](LARGE_DOCUMENTS_NODE_READS_20261219.zh-CN.md)
- [2026-12-19 超大文档的增量编辑、版本存储与单点查询](LARGE_DOCUMENTS_PHASE3_20261219.zh-CN.md)
- [2026-12-19 空间索引、AI 编辑和可编辑文件交付](SOA_EDITABLE_EXPORT_20261219.zh-CN.md)
- [2026-12-19 桌面原生 PGO 与 Zig 交叉编译](NATIVE_PGO_AND_ZIG_20261219.zh-CN.md)

- [2026-12-19 Windows 字体注册表目录：避免宿主重复查询](WIN_FONT_REGISTRY_DISCOVERY_20261219.zh-CN.md)（Windows host spec 不再同步启动 reg.exe；活注册表目录仍由 Rust Win32 system_roots 合并；未在 Windows 实机运行）
- [2026-12-19 客户端整图/整瓦片 RGBA 字节复制消除](CLIENT_COPY_ELIMINATION_20261219.zh-CN.md)（WebGPU straight 上传紧凑 bytesPerRow、CPU 瓦片与 importPresentation 借用 ImageData 视图；JS 单测、typecheck、契约/ratchet 与 helper 微基准；未测真实 Electron/WebGPU 上传与帧时）
- [2026-12-19 滑窗模糊的倒数除法实验](SHADER_BOX_MEAN_DIVISION_20261219.zh-CN.md)（集成版本按奇数窗口取最近整数，包含穷举和 Metal 读回验证。）
- [2026-12-19 WASM 构建输入与解压后端对照](WASM_INPUT_GRAPH_20261219.zh-CN.md)（保留字体指纹、原生文件排除与直接依赖清理。集成时保留 zlib-rs。）
- [2026-12-19 字体启动状态与字形覆盖缓冲共享](FONT_CACHE_SHARING_20261219.zh-CN.md)（pristine 时两条 preparation lane 共享 `Fonts` 字节与全部派生缓存、平台 fallback 只扫描一次，非 pristine 仍逐 lane 配置；`GlyphBitmap.coverage` 改为 `Arc<[u8]>`，缓存命中零复制；单测与 wasm/移动 FFI 编译检查；未测真实 CoreText/fontconfig/DirectWrite、Electron/GPU 与启动计时）
- [2026-12-19 托管 8-bit PNG 行解码的精确 sRGB8 LUT](IMAGE_ROW_SRGB_LUT_20261219.zh-CN.md)（8-bit RGB/RGBA 的非 encoded-P3 `Settings` 行与 band window 复用 256 项表；default/非默认设置逐位对拍、encoded-P3 负对照；灰度因 `image` crate 的 1 ulp 归一化差异保留原路径；沿用 1024² CPU 微基准，未测 Electron/GPU）
- [2026-12-19 第二阶段画布并行与呈现](PHASE2_PRESENT_20261219.zh-CN.md)

- [2026-12-19 固定渐变 locate 跳过未使用的仿射坐标映射](FIXED_GRADIENT_COORDINATES_20261219.zh-CN.md)（用 `inverse_device_limit` 证书方形跳过固定渐变无用的 `inverse.point`，方形外/非有限 device 保留原 gate；bit-level 对拍、95 个 paint 单测、gradient_3881_3876、1024×800 CPU 单函数微基准与 radial 对照；未测 GPU/Electron/WASM 运行，`gradient_grid`/`far_gradient_axes` target 未注册）
- [2026-12-19 页面驻留缓存淘汰的增量驻留账本](RESIDENCY_CACHE_ACCOUNTING_20261219.zh-CN.md)（内置 `estimatedTileResidencyBytes` 时复用 `values()`/`bytes` 快照并失效，`trim` 每轮只建一次 `TileResidencyLedger` 并 O(1) 读取；淘汰顺序、回调与退休时机不变；共享 buffer/GPU/bitmap 随机对拍、typecheck/contracts/ratchets；Bun CPU 微基准 trim 约 2.5–2.9×、bytes 约 32–37×，调用方 `overBudget` 枚举未计入该复杂度，未测 Electron/GPU 帧时）
- [2026-12-19 文本 ending truncation 的两处索引化扫描](TEXT_TRUNCATION_LINEAR_SCAN_20261219.zh-CN.md)（可见行 glyph 过滤 O(G·L)→O(G log L)；LTR 尾空白 trim O(W·G)→O(G)；保留半开区间与重复 cluster 首个匹配语义、旧输出摘要对拍；仅 Rust font lib 单测，未做微基准，未测 Electron/GPU 帧时）
- [2026-12-19 组件实例解析的单次索引](COMPONENT_INSTANCE_INDEX_20261219.zh-CN.md)（每轮 resolve 复用 component-set/模板索引，验证与 Builder 不再按实例重建模板或全表扫描 owner；1000 实例共享 set 与旧 oracle 对照、无 set 回归、跨页变体 `.fig` page 导出；Rust 单测范围，未测 Electron/GPU 帧时）
- [2026-12-19 字体 fallback 候选惰性解析](FONT_FALLBACK_LAZY_CHAIN_20261219.zh-CN.md)（primary miss 后不再按 cluster 构造完整 fallback 链；按原顺序惰性探测 + `HashSet` 等价 platform 去重，保留 `style.fallbacks` 重复、nearest-then-rest 权重平手与 default 条件；font 单测 117 passed、suite_text 44 passed、desktop-dev/wasm32 check、契约/ratchet/rustfmt 通过；未做 CPU 微基准，未跑实窗/GPU/真实 Windows 字体目录）
- [2026-12-20 原生 CLI 插件 ABI v2 与插件支持矩阵](NATIVE_PLUGIN_ABI_20261220.zh-CN.md)（`.nativeplugin` 协议 v1/v2、宿主策略/SHA-256/可选 Ed25519 签名、document/storage/network/UI host RPC、可选宿主沙箱包装器；native 桌面 7 项 + 相关 30 项、rich-host 28 files/260 tests、面板 30 项；macOS sandbox-exec 实测，C++17/Swift 编译验证，C# 仅源码，未跑 Windows/Linux 实机）
- [2026-12-19 Figma / Sketch 真实插件安装与兼容性](REAL_PLUGIN_COMPAT_20261219.zh-CN.md)（含 Figma/Sketch 官方夹具、Sketch 资源管线与 PDF 栅格化、grant 资源读取与受限进程桥、NSTask/child_process 兼容、1240 文件归档上限；离线 rich-host 258 项 + 面板 28 项 + 桌面 21 项；未覆盖真实 Electron/Sketch/Figma 窗口、Paddy 原生图层编辑、print-export Xcode framework 与文件拖放投递）
- [2026-12-19 常见混合模式的 C++17 SIMD 合成](BLEND_MODE_SIMD_20261219.zh-CN.md)（NEON/SSE2/portable scalar；multiply、screen、overlay、darken、lighten、hard-light、difference、exclusion、linear-burn/plus-darker、linear-dodge、plus-lighter；逐位对拍、wasm 编译检查与 1024×1024 CPU 合成微基准；x86_64 仅交叉编译与 Rosetta 临时 SSE2 harness，未跑 x86 Rust 测试，未测 Electron/GPU 帧时）
- [2026-12-19 渐变模糊复合与端点插值的 C++17 SIMD 内核](GRADIENT_BLUR_SIMD_20261219.zh-CN.md)（aarch64 NEON 与运行时 FMA 的 x86_64 SSE/FMA 路径；逐位 parity 测试、交叉编译与 1024×1024 CPU 微基准；未测 x86_64 运行、其他 arm64 平台与 Electron）
- [2026-12-18 画布数据通路性能分析与三平台优化](CANVAS_DATA_PATH_PERF_20261218.zh-CN.md)（线程搬运、CPU↔GPU、着色器、缓存与调度的静态审计；蒙版键缓存、WebGL 回退上传镜像与一处逐位等价的着色器删减；真实 Metal 上原生侧完整语料、网页侧定向输入与 22 例语料的基线/候选原始像素逐字节一致，网页侧其余语料因系统 Chrome 的 GPU Hang 未完成；未测 Windows / Linux 与帧时间）
- [2026-12-15 原生 GPU 浮点上传借用字节视图](GPU_FLOAT_UPLOAD_BORROW_20261215.zh-CN.md)（小端跳过临时 `Vec<u8>` 分配与复制、大端保留显式转换；Rust 单测范围，未测真实 GPU / 帧时）
- [2026-12-15 离桶精确视口的有界稳定复用](OFF_BUCKET_EXACT_VIEWPORT_20261215.zh-CN.md)（#3112：离桶 analytic 相机第二次 miss 才准入 exact viewport cache；连续相机不写整帧、诚实复用/重栅格统计；未测实窗/GPU）
- [2026-12-15 WebGPU 上传视图复用](WEBGPU_UPLOAD_VIEW_20261215.zh-CN.md)（非托管上传跳过整图复制、共享缓冲保留快照；JS 单测范围，未测实窗帧时）
- [2026-12-12 文件内设计助手验收跟踪（#2566–#2599）](AI_ASSISTANT_ACCEPTANCE_20261212.zh-CN.md)（自动化覆盖、本机扩图/矢量化边界与未运行的实窗范围）
- [2026-12-12 Figma Desktop 渲染、文件往返与 Agent 对照](FIGMA_DESKTOP_PARITY_20261212.zh-CN.md)
- [2026-12-12 Figma 与 Sketch 桌面组件、文件往返及 Agent 性能](DESKTOP_COMPONENT_PARITY_20261212.zh-CN.md)
- [2026-12-11 Rust 编译设置与休眠高性能特性优化](RUST_COMPILE_AND_FEATURE_OPTIMIZATION_20261211.zh-CN.md)（panic=abort、快速链接器、target-cpu、sonic/rkyv/thin-vec 转默认、持久扫描线池、现代 wasm-opt）
- [2026-12-11 全栈火焰图 profiling 基础设施与构建 profile](FULL_STACK_FLAMEGRAPH_PROFILING_20261211.zh-CN.md)（`[profile.profiling]`、`scripts/profile-flame.mjs` 四目标入口、CDP tracing 默认关闭开关；基础设施记录，非实测结论）
- [拖拽帧预算门禁（阈值与变体说明）](DRAG_FRAME_BUDGET_GATES.zh-CN.md)（基准脚本指标定义、§8 阈值表、变体运行方式；实测记录见文内引用）
- [2026-12-08 #131 覆盖对账](ISSUE_131_COVERAGE_20261208.zh-CN.md)（对照当时的 main 与开放 Issue；不替代更早记录）
- [2026-12-04 CPU 叶子拖拽跟手](CPU_LEAF_DRAG_FOLLOW_20261204.zh-CN.md)
- [2026-12-04 组与多图层拖拽预览](GROUP_DRAG_PREVIEW_20261204.zh-CN.md)
- [2026-12-04 FIG 透视与 3D 变换导入](FIG_SPATIAL_IMPORT_1772_20261204.zh-CN.md)
- [2026-12-04 组件文本属性实例文案的 FIG / Sketch 导出](COMPONENT_PROPERTY_TEXT_EXPORT_20261204.zh-CN.md)
- [2026-12-04 Sketch 矩形导出闭合标记](SKETCH_RECTANGLE_CLOSED_1777.zh-CN.md)
- [2026-12-04 Sketch 布局删除组内图层后接续选中下一同级](SKETCH_DELETE_SUCCESSOR_1770_20261204.zh-CN.md)
- [2026-12-04 Figma Desktop 字号区段、字体来源与 Drafts 往返](FIG_DESKTOP_ROUND_TRIP_20261204.zh-CN.md)
- [2026-12-04 Sketch 2026.4.1 广色域描边、区段字重与文件回读](SKETCH_GAMUT_WEIGHT_FIG_20261204.zh-CN.md)
- [2026-12-04 Sketch 2026.4.1 选择、原型起点、渐变描边和 FIG 区段轴](SKETCH_SELECTION_PREVIEW_INTEROP_20261204.zh-CN.md)
- [2026-12-05 Windows Electron 画布 GPU 冷启动与首帧回退](WINDOWS_GPU_COLD_START_20261205.zh-CN.md)
- [2026-12-07 整视口原子精修、PNG 分带缓存、直连编译端口与 GPU 表面回收](FAST_ATOMIC_REFINEMENT_20261207.zh-CN.md)
- [2026-12-07 交互缩放、平移、拖拽跟手与超大 PNG 性能验收](INTERACTIVE_5X_DRAG_PAN_ZOOM_20261207.zh-CN.md)
- [2026-12-08 索引 #91 与 main 的对照](ISSUE_INDEX_91_20261208.zh-CN.md)
- [2026-12-08 #1696 勾选与当前提交对照](SKETCH_1696_INDEX_20261208.zh-CN.md)
- [2026-12-11 原生 C/C++ 加速库、共享 LUT mmap 与多模式二进制](NATIVE_CPP_LIBS_AND_LUT_MMAP_20261211.zh-CN.md)
- [2026-12-11 Electron 冷启动瀑布消除与 V8/WASM 缓存](ELECTRON_STARTUP_AND_CACHING_OPTIMIZATION_20261211.zh-CN.md)
- [2026-12-12 验收基础设施、质量门禁与发布清单对照](INFRA_TRACKING_20261212.zh-CN.md)
- [2026-12-11 内核拆分与 Bun 原生工具链](KERNEL_SPLIT_AND_BUN_TOOLCHAIN_20261211.zh-CN.md)
- [2026-12-11 后端 IPC / SQLite / design-agent 并发与零拷贝优化验证](BACKEND_IPC_SQLITE_AGENT_CONCURRENCY_20261211.zh-CN.md)
- [2026-12-06 交互流畅度与存量 Issue 修复验证纪要](INTERACTIVE_FLUENCY_AND_ISSUES_20261206.zh-CN.md)
- [2026-12-04 孤立整屏拖拽的即时缓存预览](IMMEDIATE_DRAG_PREVIEW_20261204.zh-CN.md)
- [#2463 混合 FIG 与 Sketch 的桌面帧耗时](MIXED_FIG_SKETCH_CANVAS_2463.zh-CN.md)


历史结论适用于各自的提交、机器、输入和工具链。当前发布按[标准化验收流程](../testing/STANDARD_ACCEPTANCE_FLOW.md)取证。
