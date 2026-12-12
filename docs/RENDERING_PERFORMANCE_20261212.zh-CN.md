# 画布渲染性能分析 · 2026-12-12

审阅从 `73e6fada5` 开始，提交已与主线 `536b43e36` 合并，其中 WGSL 由共享的 `design-gpu-packet` 包提供。大选区最值得追的是松手到原生密度清晰帧的尾延迟。旋转和多文件布局还要看首次捕获、编译和资源上传，单看 GPU 着色时间会漏掉这些成本。本次沿正常编辑器入口修改了算法和数据传递，只审阅源码与既有测量，当前补丁没有新的帧时或像素对照结果。

## 现有测量能定位什么

| 场景与版本 | 已记录的结果 | 对本次分析的意义 |
| --- | --- | --- |
| 3,000 图形，100 项拖拽，`ba9dcdf5a` | 两次进程的 rAF 间隔 P95 为 20.1、21.0 ms，最慢热态松手为 480.5、495.9 ms。同次归档的单选松手为 81.7、96.2 ms | 在相同图形数下，选区规模和松手路径值得单独分析 |
| 20,000 图形，500 项拖拽，`f0a563d2f` 与当时未推送的本地补丁 | 两次基线最慢热态松手为 2,205.085、943.429 ms，本地候选为 537.134、422.788 ms，均超过 400 ms 门槛。候选 rAF P95 为 43.73、41.49 ms，空窗 P95 为 9.3 ms | 应同时看输入期间与松手后的耗时。120 Hz 空窗本身也有调度抖动 |
| 752 节点 Sketch，`ba9dcdf5a`，成功复测轮 | 50% 缩放到精确帧 8,904 ms，17 个新瓦片。单条 Worker 回复的 compileMs 最大 2,794.9 ms，graphMs 最大 736.7 ms。随后 100% 缩放为 551 ms，当步没有新瓦片 | 相同文档的冷热路径差异明显。单条回复峰值不能相加作为整帧分解 |
| 20,082 节点 FIG 和两份 Sketch，`e5af3476a` | 稀疏顶点上传候选 0 次，共节省 0 字节，曲线缓冲累计上传 217.4 MiB。CPU 瓦片嵌套并行保护合并六轮后，交互中位数从 3,368.20 增至 3,856.55 ms | GPU 侧优先追实际有字节流量的缓冲。并行调度还需检查松手尾延迟 |
| 3200% 玻璃拐角，`f0a563d2f` → `c72a60831` | 原生直接绘制中位数从 2,991.44 降到 627.27 ms，同时合成峰值从 59.7 增到 94.7 MiB | 优化玻璃时要同时追踪背景依赖、合成内存与回读一致性 |

前两份本地归档均来自 Apple M2 Pro、macOS arm64 上的既有工作，Electron 44.7.0、DPR 2、120 Hz、`desktop-dev`。拖拽取预热后两轮中较慢的松手。3,000 图形与 Sketch 分项见 `output/pdf/futureox-canvas-rendering-evidence-2026-12-11.zip` 的 `desktop/`，SHA-256 前缀 `9799ad8b20298235`。20,000/500 见 `output/canvas-gesture-1211/verification.zip` 的 `summary.json` 和 `strict/finalEdit{1,2}-20000-multi-500.json`，归档摘要前缀 `9d201aa76d2f89fa`。这些文件留在本地。其他两组的配对方法、硬件和原有像素比较见[大文件及玻璃对照记录](../tools/desktop-render-ab/README.zh-CN.md)和[拖拽指标定义](verification/DRAG_FRAME_BUDGET_GATES.zh-CN.md)。

## 输入、场景与传输

- **缩放。** 交互合成器在准备预览时会判断整页的 zoom-blur 采样与大滤镜依赖是否可能同时出现。新逻辑跳过没有效果的叶节点，一旦两项俱全便返回。对已由编辑器深冻结的节点表和页面根列表，完整遍历若证实没有可见 zoom-blur，下一相机可以直接复用这个结论。每份节点表最多保留一页。含 zoom-blur 的页面仍按当次倍率、DPR、变换和视口计算外扩。[缩放准入](../frontend/design-client/src/kernel/zoom-source-preview.ts)
- **拖动与多选。** 吸附准备通过场景条目的直接父节点识别同级，避免为了读最后一级而展开所有静止节点的祖先链。开始定向手势时按集合核对选区，从最坏 O(S²) 到 O(S)，S 为选区大小。当前文档与已呈现文档分别计算多选的世界坐标四角，旋转框、GPU 覆盖层与 DOM 复用同一快照的结果。相机仍负责屏幕投影与高倍率裁剪。[Canvas](../frontend/design-client/src/Canvas.tsx)、[吸附目标](../frontend/design-client/src/canvas-smart-guides.ts)、[选区轮廓](../frontend/design-client/src/selection-outline.ts)
- **旋转。** 对深度 D 的祖先链，从外向内求每个裁剪前缀一次，前缀计算由最坏 O(D²) 降为 O(D)。邻居矩形在手势捕获时打包一次，每个角度仍逐个判定遮挡。WASM 直接遍历四个 f64 一组的输入，省去内部每个候选 32 字节的元组副本。Rust 在每次查询中复用原始与目标角度的四角、正弦和余弦，保留包含、绕数、边交叉和零度中心相对运算的顺序。JS 与 WASM 之间仍有调用和传参成本。[前端旋转预览](../frontend/design-client/src/rotation-source-preview.ts)、[几何判定](../design-studio/crates/design-geometry/src/rotation_preview.rs)
- **多文件同画布。** 正常追加入口为每个来源页生成一组，下一次渲染处理同一文档的这些组。现有实现遍历场景的每个条目，再线性查找页面根节点。建立根 ID 集合后，N 个可见条目与 R 个根的成员筛选从最坏 O(NR) 变为平均 O(N+R)。目的页根列表也只过滤一次。测量仍取场景解析后的边界，包括普通组的子层并集。视觉覆盖无需查实例交换目标，带类型的属性覆盖仍在重映射前解析原依赖。这个改动影响追加准备时间。多个独立窗口的呈现和组合文档后续的绘制是另两个成本。[追加布局](../frontend/design-client/src/append-document.ts)、[组件引用](../frontend/design-client/src/components.ts)
- **多层布局与区域绘制。** Sketch Smart Layout 的全幅背景必须比其余可见兄弟都长。先选最长候选，再执行原覆盖及容差判定，k 个孩子的背景识别从最坏 O(k²) 降到 O(k)，原有稳定位置排序仍为 O(k log k)。CPU 有界绘制原先在同一父组逆序推导两次子层输出区域。现在把首次推导出的矩形直接交给正序绘制，尤其可省下对子玻璃背景采样范围的重复计算。[Sketch 布局](../design-studio/crates/design-kernel/src/sketch_smart_layout.rs)、[CPU 区域合成](../design-studio/crates/design-kernel/src/renderer.rs)

## 着色器、阴影与图片上传

| 路径 | 省去的工作 | 精度条件 |
| --- | --- | --- |
| WGSL / GLSL 矩形覆盖 | 严格内部像素直接取覆盖值 1，免读四个端点记录并跳过 53 位尾数乘积。八条扫描线中的完整区间免读两端记录 | 边界像素继续读取 binary64 残差。内部扫描线按原顺序用 `addRN` 累加可精确表示的 1/8 |
| 四采样平面阴影 | 浏览器与原生合成器在满足条件的硬阴影上，省去一次合并四张采样面的整层 pass 和它的输出纹理 | 半径与扩散为零、变换后偏移为整数，且已有路径逐相位读取原剪影。小数平移、显式滤镜、扩散路径与受 paint alpha 影响的 knockout 仍走相应处理 |
| 原生字节高斯 | 滑动方框滤镜从半径推导分母，该计算路径可以省去未绑定的系数纹理及上传 | 沿用内核推导的三个半径、两轴次序及边缘处理。读取系数纹理的片元路径继续绑定原系数 |
| 原生 RGBA32F 独立纹理 | 按像素直接写小端上传缓冲，去掉整幅中间 f32 数组。2048² × 16 字节对应一份 64 MiB 临时数据。收集图片按 URI 与 mip 层级去重，保持首次出现的提交顺序 | 四通道位模式、小端字节序及原 mip 选择均由原路径决定。64 MiB 是该数组的大小，进程峰值和设备传输耗时另计 |

以上数字是源码中删去的工作量。驱动实际会做哪些纹理读取、寄存器分配和指令调度，还需设备计时。[解析覆盖 WGSL](../design-studio/crates/design-gpu-packet/shaders/area.wgsl)、[采样覆盖 WGSL](../design-studio/crates/design-gpu-packet/shaders/sample-coverage.wgsl)、[WebGL2 GLSL](../frontend/design-client/src/kernel/gpu/area.glsl)、[浏览器合成器](../frontend/design-client/src/kernel/gpu/renderer.ts)、[原生合成器](../design-studio/crates/design-gpu/src/compositor.rs)

## 仍可能限制帧时的地方

1. **组合画布的首帧与拖拽收敛。** 现有条件用例检查 752 节点 Sketch 加 9,403 个 FIG 节点和 3 个分组后的 10,158 个节点，覆盖布局、顺序和撤销。历史 50 份素材的实窗验证是逐文件运行。需要同一组合画布的首个清晰帧、旋转、跨组拖动和相同相机像素记录，才能确定改动是否达到端到端目标。[混合追加用例](../frontend/design-client/src/append-document.test.ts)、[已有实窗范围](verification/INTERACTIVE_FLUENCY_AND_ISSUES_20261206.zh-CN.md)、[跟踪 issue](https://github.com/luckyzifan/futureox-design-editor/issues/2463)
2. **文档发布到绘制包。** 现有准备通道能直接发送合格的画布编译请求，排队和进行中的作业总数上限为 128。取消后的物理请求要等实际回复才能解除顺序约束。完整 ArrayBuffer 可移交所有权，子视图只复制实际字节范围。内核按需共享已解析节点，但部分场景仍要复制舞台子列表、筛选依赖，并在 GPU 包恢复完整舞台顺序。定位下一轮收益，应分别记录队列等待、编译、曲线缓冲实际上传和 GPU 完成时间。[准备通道](../frontend/design-client/src/kernel/preparation-channel.ts)、[原生回复](../frontend/design-client/src/kernel/native-preparation.ts)、[按需场景](../design-studio/crates/design-kernel/src/scene_demand.rs)、[GPU 发包](../design-studio/crates/design-kernel/src/gpu.rs)
3. **背景依赖与深层拖拽。** 多个玻璃、遮罩或半透明效果叠放时，上层实际采样下层，重排、缩小 halo 或降低分辨率都可能改变边缘。组拖拽的首次捕获还会逐节点向祖先聚合范围，活动空间索引的多画板姿态更新仍可能浅复制页条目列表。这些路径适合分别测首轮与热态，尤其要保留当前绘制顺序、裁剪和底图证据。[组拖拽捕获](../frontend/design-client/src/group-drag-preview.ts)、[场景快照](../frontend/design-client/src/canvas-scene-snapshots.ts)

## 合并前定向验证

首次提交仅做静态审阅。随后在 Apple M2 Pro、macOS arm64、Electron 44.7.0 上补做定向验证。两份用来比较软件输出的内核分别由主线 `484343334`、候选 `893d61593` 构建，均为 `desktop-dev` 标准 SIMD128。最终前端组合 `838d7f7d1` 复用该候选 WASM，并保留随后主线合入的 #2144 和 #2485。

- **软件精确输出。** 36 份 RGBA、PNG、线性浮点、Display P3 和 Rec.2100 PQ 样本共 865,613 字节，两份 WASM 输出逐字节一致。另对两种嵌套玻璃组、三档相机和 RGBA／PNG 共 12 份输出做对照，差异为零。[软件对照入口](../tools/architecture-probes/precision.mjs)
- **Electron 硬件读回。** 同一场景包下比较原始和候选着色器。整数／分数偏移硬阴影、软阴影链、HDR 阴影链、WebGPU 和 WebGL2 解析覆盖、3200% 高倍阴影共 7 组 RGBA32F 哈希全部相同。整数偏移样本含 3 个阴影，resolve 从 4 次减至 1 次，总绘制从 58 次减至 55 次。分数偏移对照保持 4 次 resolve 与 58 次绘制。另用真实指针完成 400% 缩放、拖动、旋转和撤销，四步均到达清晰帧。
- **原生 Metal。** 候选的 `desktop-dev` 硬件测试共 19 项通过。解析区间的 83,028 个像素和 coverage64 的 3,654 个向量逐位匹配参考值。原生阴影、图像与滤镜的 59 个对照逐字节匹配 CPU，另开零相位开关复测 9 帧也逐字节相同。Sketch 光学套件按原有每通道差值最多 1 的容差独立判断。[面积覆盖测试](../design-studio/crates/design-gpu/tests/area.rs)、[光学测试](../design-studio/crates/design-gpu/tests/sketch_shadow_and_progressive_metal.rs)
- **旋转片段耗时。** Node 在同一进程交错调用两版 WASM，预热 4 对并保留 20 对。每轮 8 个角度，另比较含命中与未命中的 96 个判定，结果一致。256 个邻居矩形下，每角度墙钟中位数为 0.0313 → 0.0217 ms。3,000 个邻居下为 0.4803 → 0.2997 ms，进程 CPU 中位数为 0.3753 → 0.2619 ms。计时范围为旋转准入和绑定传参。
- **文档与交互。** 两份 WASM 对两个轴、隐藏状态和临界尺寸共 160 种 Sketch 布局的修改回执逐字节一致，其中 110 种改变了组的尺寸。最终组合的 36 项定向 Vitest、14 项吸附测试和完整 TypeScript 检查通过。哈希匹配的真实 FIG 与 Sketch 共 10,158 个节点，逐层核对原坐标、层序、撤销及重做。仓库契约零违规，25 项入口契约、108 项渲染契约通过。候选另通过 66 项渲染器／阴影断言和 210 项 MCP 测试。[混合文件用例](../frontend/design-client/src/append-document.test.ts)

这些样本覆盖 macOS 上特定软件及硬件路径。Windows、Linux、签名发布包、整次大选区操作的延迟以及多文件组合首帧的配对时延仍缺少本轮验收。
