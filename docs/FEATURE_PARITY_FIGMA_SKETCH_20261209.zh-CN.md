# Figma / Sketch 最新版功能对照（2026-12-09）

本页把 Futureox Design 当前主线与 **Figma 2026 年 12 月发布说明**、**Sketch 2026.4.2** 逐项对照，标记已实现、降级与缺失，并把每个缺口指向已有 Issue 或本页新登记的 Issue。它是静态核验记录，不是桌面实窗、GPU 或像素验收。

## 对照基线

| 项目 | 版本 / 来源 |
| --- | --- |
| Futureox Design | 分支 `fix/windows-host-cleanup` @ `15045789`；能力清单来自 `frontend/design-client/src/automation/operation-coverage.ts`、`design-studio/crates/design-kernel` 与 `docs/verification/` |
| Figma | [Figma 发布说明](https://www.figma.com/release-notes/)（读取至 2026-12-04）；本机对照基线沿用既有 Issue 记录的 Figma `126.12.8` |
| Sketch | [Sketch 更新记录](https://www.sketch.com/updates/)：`2026.4.2`（2026-12-07）、`2026.4.1`（2026-11-26）、Ghent `2026.4`（2026-11-17）、Florence `2026.3`（2026-08-26） |

Sketch 2026.4.2 是 Ghent 的修复版，新增能力集中在 2026.4 与 2026.3：**Variants、Sections、Symbols 更名 Components、Stacks 最小/最大/相对尺寸、Glass+Fade 叠加（Glass 本身更早）、Figma 导入增强、Sketch MCP 评论管理**。Figma 2026 年 11–12 月的增量集中在 **原生 3D、Figma Agent 视频输入与多图生成、AI 图像编辑、Motion 物理弹簧与 Lottie 导出预览、MCP OAuth 白名单、ChatGPT 内画布协作**。

## 结论速览

- 画布、矢量、组件、变量、样式、原型引擎这些**核心能力已经存在**，大量细节缺口已由 #2113–#2117、#2156–#2172 等“功能对比”Issue 跟踪。
- 真正的**降级**集中在：GIF/视频填充、PDF 导出矢量精度、Dev Mode 代码生成、广色域/色深、原型过渡与弹簧参数、`.fig` 导出的少量 facet、Sketch 剪切与 EPS、本地 MCP 的协作语义。
- 2026 年 11–12 月的版本增量经复核后：Figma 的“3D”实际是 **3D Transform/Perspective 效果**（无 3D 资产，本仓库已有 `SpatialEffectsPanel`、FIG 导入与 Dev Mode CSS transform），原 #2174 作为误判关闭；真实新缺口是 AI 视频输入/单提示多图/对象级编辑（#2175，部分能力已存在）与协作分支合并（#2176）。
- 另发现两项此前未覆盖的 Figma 2026 能力：**Code Layers** 与 **Shader Fills**（#2238）。
- Figma 的“ChatGPT 内画布”“MCP OAuth 白名单”“克隆 GitHub 仓库”属于云端或多租户能力，本仓库当前架构（本地优先 + 独立协作服务）不在同一范围，未单独立项。

## 一、画布与矢量

| 能力 | Figma / Sketch | Futureox 现状 | 状态 | 跟踪 |
| --- | --- | --- | --- | --- |
| 钢笔、矢量网络、控制柄 | 两家均完整 | 对象模型与渲染支持；MCP 只能整网替换，无顶点级 patch | ✅ 编辑 / 🟡 自动化 | operation-coverage `vertex`/`handle` |
| 布尔运算 | 两家均完整 | `vector.boolean.create`、已验证填充、嵌套布尔 | ✅ | operation-coverage `group` |
| 蒙版 | 两家均完整 | UI 可创建、直接蒙版可随取消编组释放，嵌套蒙版保留 | ✅ | operation-coverage `ungroup` |
| 形状构建器 / 橡皮擦 | Figma Shape Builder；Sketch 无同名 | Shape Builder 与单矢量橡皮擦存在，无橡皮擦粗细 | 🟡 | operation-coverage `eraser` |
| 轮廓描边、偏移路径 | 两家均有 | `outlineStroke`、`pathOffset` 字段与命令 | ✅ | — |
| 吸附、标尺、参考线 | 两家均完整 | 吸附与参考线存在；标尺原点重设、参考线锁定缺失 | 🟡 | #2164 |
| 布局网格画布手柄 | Figma 可拖轨道与跨格手柄 | 只能检查器填数字，画布无轨道线/`+`/跨格手柄 | ❌ | #2116 |
| 智能选择 / 等距分布 | 两家均完整 | 对齐、分布、间距引擎存在；智能选择拖拽重排缺失 | 🟡 | operation-coverage `smartSelection` |
| 跨画框 Multi-edit | Figma 完整 | 仅扁平多选；对齐/翻转围绕全局并集，多文本无法同步编辑 | ❌ | #2116 |
| 测量标注 | 两家均有 | 只读几何可查，无测量覆盖层命令 | 🟡 | operation-coverage `measure` |

## 二、布局

| 能力 | Figma / Sketch | Futureox 现状 | 状态 | 跟踪 |
| --- | --- | --- | --- | --- |
| Auto Layout / Stacks | Figma wrap、min/max、绝对定位；Sketch 2026.3 增加 min/max、相对 %、负间距、z 序 | 水平/垂直布局、wrap、gap、padding、sizing min/max 已建模；画布已有 padding/gap/lineGap 与 grid gutter 手柄，缺 grid 轨道尺寸与跨格手柄 | ✅ / 🟡 | #2116、#2161 |
| Grid 布局 | Figma 轨道与跨格 | 检查器可填行列与跨格；画布缺轨道尺寸/跨格手柄（padding/gap 手柄已有） | 🟡 | #2116 |
| 约束 | 两家均完整 | 约束字段与缩放求解存在；带剪切的 Sketch 导出仍拒绝 | ✅ / 🟡 | #1679、#1687 |
| Frames / Artboards / Sections | 两家均完整 | 画框与分区均存在；Sketch 分区、发送到分区已验证 | ✅ | #1696、#1750 |
| 绝对定位 / 忽略布局 | 两家均有 | 布局属性与忽略布局存在 | ✅ | — |

## 三、组件与设计系统

| 能力 | Figma / Sketch | Futureox 现状 | 状态 | 跟踪 |
| --- | --- | --- | --- | --- |
| 组件、实例、嵌套实例 | 两家均完整 | 组件/实例/嵌套实例与原生重开已验证 | ✅ | #1696 |
| Variants | Figma 完整；Sketch 2026.4 新增 | 变体轴、组合为变体、Figma/Sketch 双模式存在 | ✅ | #2114 |
| 组件属性 | Figma 文本/布尔/实例切换 | 属性模型存在；暴露嵌套、首选值、描述/文档链接缺失 | 🟡 | #2114 |
| 覆写检查器 | Sketch 全量嵌套覆写 | 仅显示显式声明的 Figma 式属性；Sketch 全量覆写面板未接入检查器 | 🟡 | #2114 |
| 共享样式 | 两家均完整（Figma 含网格样式） | 颜色/文字/效果/布局网格本地共享样式支持创建、就地编辑、改名、更新、删除、应用/解除及样式级变量绑定；检查器、自动化/MCP/本地 AI 与 Figma 插件宿主共享同一文档样式；仍无团队/云端库样式或 Figma style key 导入 | 🟡 | #2114 |
| 变量、模式、作用域 | Figma 变量集合/模式/作用域/code syntax | 集合、模式、绑定存在；6 类作用域被内核拒绝，内联绑定仅 3 个字段，无页面级模式 | 🟡 | #2114 |
| 库 | 两家均完整 | 本地/外部库、刷新、替换、解除关联已验证 | ✅ | #1696 |
| 组件视图 | Sketch 2026.4 Assets 视图 | 资源视图三栏、缩略图、定位已验证；外部库展示仍有缺口 | 🟡 | #1916、#2161 |

## 四、文字

| 能力 | Figma / Sketch | Futureox 现状 | 状态 | 跟踪 |
| --- | --- | --- | --- | --- |
| 文本样式、自动宽高/固定 | 两家均完整 | 三种尺寸模式与样式存在；单击建字仍可能得到 100×100 固定框 | ✅ / 🟡 | #1977、#1905 |
| OpenType 与可变字体 | 两家均完整 | OpenType 区段、可变字体轴、命名实例内核支持；UI 需手输 4 字符轴标签 | 🟡 | #2116、#1741 |
| 混合样式 / 区段编辑 | 两家均完整 | 区段编辑与 Sketch API 等价能力存在 | ✅ | #1696 |
| 截断与 `maxLines` | Figma 有 maxLines；Sketch 有截断 | 内核与 `.fig` I/O 支持 `maxLines`，检查器无输入框 | 🟡 | #2116 |
| 垂直裁切、悬挂标点 | Figma 有 | Schema/内核/UI 均空缺 | ❌ | #2116 |
| 字距 % / px | Figma 支持 | 固定 px | 🟡 | #2116 |
| 文字路径 | 两家均支持 | `textPath` 字段存在，无指针挂接流程 | ✅ / 🟡 | operation-coverage `textPath` |
| CJK 与字体管理 | 两家均完整 | CJK 字体、缺字面板存在；大字体集补字与面板裁切仍有问题 | 🟡 | #2055–#2057、#2075 |

## 五、样式与效果

| 能力 | Figma / Sketch | Futureox 现状 | 状态 | 跟踪 |
| --- | --- | --- | --- | --- |
| 纯色 / 渐变填充 | 两家均完整 | 线性/径向/角度/菱形/网格渐变存在（网格导出到 `.fig` 被拒绝、到 `.sketch` 烘焙为 192px PNG）；渐变色标透明度已在颜色弹层提交时保留（本次修复），仍缺翻转/旋转 90° | 🟡 | #2113、#2117 |
| 图像填充 | 两家均完整 | Fill/Fit/Crop/Tile 四态不统一，画布实时裁剪框缺失 | 🟡 | #1927、#2060 |
| 阴影 / 内阴影 | 两家均完整 | 存在；`showShadowBehindNode` 与单效果混合模式无 UI | 🟡 | #2113、#2086 |
| 模糊 | Figma 图层/背景；Sketch 2026.3 图层/动感/缩放 | 图层/背景/动感/缩放模糊均已实现（`paint.rs` 动感相位、`export.rs` zoom-blur、Sketch 导入映射）；UI 精调有限 | ✅ | #2086 |
| 噪点 | Figma Mono/Duo/Multi、size、seed | 仅 amount/opacity，参数无 UI | 🟡 | #2113 |
| Glass 材质 | Sketch 2026.4 Glass+Fade；Figma Glass | Figma 模式已有光线角度/照明/折射/深度/色散与倒角宽度；Sketch 模式为扭曲/深度/色差 + 二态镜面高光；缺 Clear/Tinted 与玻璃染色 | 🟡 | #2113 |
| 混合模式 | 两家均完整 | 12 种已验证；`Plus Darker` 已保留名称并按线性加深渲染（本次修复），不再降级 | ✅ / 🟡 | #2113 |
| 广色域 / 色深 | Figma P3；Sketch P3 原型播放 | 广色域渲染与 P3 导入存在；吸管仍限 8-bit sRGB，无 8/16-bit 与色域选择 UI | 🟡 | #1891、#2160、#2008 |
| 图片调色 | Figma 7 项调整 | 7 项滑块存在，面板标签遮挡/重置裁切 | 🟡 | #2061、#1927 |

## 六、原型与动效

| 能力 | Figma / Sketch | Futureox 现状 | 状态 | 跟踪 |
| --- | --- | --- | --- | --- |
| 连线、Overlay、滚动、Sticky、设备框 | 两家均完整 | 引擎与预览存在；Overlay 遮罩、独立设备演示视图缺失 | ✅ / 🟡 | #1930 |
| 交互式组件、设置变量模式 | Figma 完整 | 引擎实现 `change-to`、`swap-overlay`、`open-link`、`SET_VARIABLE_MODE`，检查器无 UI | 🟡 | #2115 |
| Smart Animate | Figma 完整 | 插值存在，覆盖范围与收敛仍缺 | 🟡 | #1930 |
| 过渡与弹簧 | Figma 多过渡 + 物理弹簧预设；Sketch 原型播放 | 仅 none/dissolve/slide；缺 Move in/out、Push、Slide out；弹簧质量/刚度/阻尼硬编码 | 🟡 | #2115 |
| 动效时间轴 | Figma Motion（2026-11 物理弹簧、样式、Lottie 预览） | 时间轴、关键帧、预览模块存在；缺属性分轨、曲线编辑、主画布实时预览、Lottie/CSS 导出 | 🟡 | #2166 |
| 原型预览稳定性 | 两家均稳定 | 预览不绘制、标签缺失等实窗问题 | 🟡 | #2082、#2088 |

## 七、开发交付（Dev Mode / MCP / 插件）

| 能力 | Figma / Sketch | Futureox 现状 | 状态 | 跟踪 |
| --- | --- | --- | --- | --- |
| 检查与代码生成 | Figma CSS/Tailwind/iOS/Android；Sketch 复制 CSS | 仅 CSS/SCSS；iOS/Android code syntax 已存但 Dev Mode 未用 | 🟡 | #2115 |
| 标注与状态 | Figma 标注、Completed、Compare Changes | `dev-status.ts` 已有 ready/completed 与锁定校验、图层徽标与 MCP `devStatus`；缺属性级锚定与视觉对比 | 🟡 | #2115 |
| HTML 转化 | Figma 无原生，MCP/插件生态有 | 能力藏在自动化面板，组件/检查器/导出弹窗未接入 | 🟡 | #2158 |
| 本地 MCP | — | 语义操作、授权、审计覆盖完整；`fig.import`、`pdf.import`、`command.execute` 等显式未实现 | ✅ / 🟡 | operation-coverage、#84 |
| 插件宿主 | Figma 插件 API；Sketch 插件 API | Figma/Sketch 兼容层存在；UI 输入、Pattern 填充静默降级，256 KiB 图片上限 | 🟡 | #2168 |
| Code Connect / 代码链接 | Figma Code Connect | 未发现等价实现 | ❌ | 本页登记建议 |

## 八、AI

| 能力 | Figma / Sketch | Futureox 现状 | 状态 | 跟踪 |
| --- | --- | --- | --- | --- |
| 设计助手 | Figma Agent（视频仅作聊天参考、Dev Mode 内可用）；Figma Make/Edit image 支持单提示多图；Sketch MCP + AI 客户端 | 本地 `design-agent` 有会话、流式、技能、路由、隐私，并支持最多 4 张图片附件（png/jpeg/webp/gif）；无视频输入，生图单次 1 张 | 🟡 | #2169、[#2175](https://github.com/luckyzifan/futureox-design-editor/issues/2175) |
| AI 深度样式（共享样式与变量绑定） | Figma/Sketch AI 客户端可通过本地 MCP/插件读写共享样式 | 本地设计助手与 MCP 可通过 `design_style_list/get/create/update/delete/apply/unapply/bindVariable/unbindVariable` 原子管理颜色/文字/效果/布局网格共享样式及样式级变量绑定，`get_variable_defs` 展开引用样式上的变量依赖；布局网格样式仅绑定画框；无团队/云端库样式与 style key 导入 | 🟡 | 本页、`docs/verification/AI_DEEP_STYLE_PARITY_20261220.zh-CN.md` |
| AI 图像生成/编辑 | Figma Make/Edit image 可单提示生成 2/4/6 张或多模型并排；2026-11-06 对象点选限于 erase/isolate（macOS） | 宿主已有 Seedream 生图/图层分解/参考图编辑（`design-ai.mjs`、`design_image_generate`/`design_image_decompose`）；`DesignImageAssistant.tsx` 未挂载，UI 不可达；无对象点选式 erase/isolate（分解可近似 isolate） | 🟡 | [#2175](https://github.com/luckyzifan/futureox-design-editor/issues/2175) |
| 画布内协作 AI | Figma 在 ChatGPT 中打开实时画布 | 属云端多租户能力，本地架构不在同一范围 | — | 不单独立项 |

## 九、文件与格式

| 能力 | Figma / Sketch | Futureox 现状 | 状态 | 跟踪 |
| --- | --- | --- | --- | --- |
| 原生文档 | — | `.fd`（FXKD 二进制/JSON）保存、恢复、撤销 | ✅ | — |
| FIG 导入/导出 | 两家均支持 | 几何、文字、组件、变量往返大量验证；`.fig` 导出拒绝视频填充、网格渐变、已填充插槽、扩展原型触发器；FIG 兼容性标注为 source-only、未完整验收 | 🟡 | #2117、#1741、#1763/#1764 |
| Sketch 导入/导出 | Sketch 原生 | 74 个导入样本、75 个导出文件原生重开；残留剪切、广色域 SVG、EPS 预设不输出 | 🟡 | #1696 |
| SVG | 两家均支持 | 导入/导出存在；广色域/角度渐变/复杂描边仍有差（SVG 边缘最大 40/255） | 🟡 | #1696 |
| PDF | 两家均支持导入与矢量导出 | 导入已接入文件对话框、拖放与 worker（`import_pdf_report_json`）；PDF 导出存在（矢量 PDF 差最大 26/255） | ✅ / 🟡 | #1696 |
| PNG / JPEG / WebP / AVIF | 两家均支持多格式 | PNG 精确；JPEG/WebP 质量与透明底控制缺失；AVIF 仅接受 data URL 导入，无导出 | 🟡 | #2157、#2117 |
| 视频 / GIF 填充 | Sketch 支持视频填充；Figma 仅支持 GIF/动态图，视频只作 Agent 聊天参考、不可上画布 | 视频填充上限 8 MiB Base64，保存首帧海报；播放器运行时支持 poster/muted；无 autoplay/loop/裁剪起止，`mediaRuntime` 无写入方；GIF 冻结首帧 | 🟡 | #2117 |
| EPS / TIFF | Sketch 保留预设 | EPS 预设保留但不可执行；TIFF/WebP 预设尾项 | 🟡 | #1696、#1741 |

## 十、协作与版本

| 能力 | Figma / Sketch | Futureox 现状 | 状态 | 跟踪 |
| --- | --- | --- | --- | --- |
| 评论与评审 | 两家均完整 | 本地 `review.*` 增删改答复可解析；无时间戳展示、单条编辑、筛选/CSV | 🟡 | #2165 |
| 版本历史 | 两家均完整 | 本地历史存在；缺命名里程碑、任意两版对比、视觉差异 | 🟡 | #2165 |
| 多人实时 | Figma 完整；Sketch 仅 Mac app + 订阅，按操作同步而非像素级 | 云端协作走独立服务（futureox-desgin-server）；本地 MCP 的协作语义为 `backend:false`、`authenticatedActors:false`、`remoteApply:false`、`conflictMerge:false` | 🟡 | operation-coverage、#1944 |
| 分支与合并 | Figma Branching；Sketch 库/文档版本 | 未发现分支、合并或冲突解决实现 | ❌ | [#2176](https://github.com/luckyzifan/futureox-design-editor/issues/2176) |
| 文件锁与只读 | 两家均有 | 缺本地文件锁与外部变更检测，并发写冲突风险 | 🟡 | #1944 |

## 十一、3D

| 能力 | Figma / Sketch | Futureox 现状 | 状态 | 跟踪 |
| --- | --- | --- | --- | --- |
| 3D Transform / Perspective | Figma 2026-11-12 对任意图层做 X/Y/Z 旋转、深度、透视，并经 Dev Mode 交付 CSS transform；Sketch 无 | `SpatialEffectsPanel`、画布控件、FIG 3D/透视导入、嵌套 3D 保留、深度排序、CSS transform 输出（`automation/export.ts`） | ✅ | #523、#527、#623、#1772、#1781 |
| 3D 资产（网格/相机/格式） | 两家均无；Figma 不导入 GLB/OBJ/glTF | 无 3D 场景模型与 3D 格式读写，与两家现状一致 | — | 非缺口 |

## 十二、平台与性能

| 能力 | Figma / Sketch | Futureox 现状 | 状态 | 跟踪 |
| --- | --- | --- | --- | --- |
| 渲染后端 | — | WebGPU 或 CPU 路径；精确导出优先，实验路径严格 opt-in（`EXPERIMENTAL_OPT_IN_FLAGS`） | ✅ | `render-flag-policy.ts` |
| 连续缩放/变换 | 两家均流畅 | 实窗帧率低于 Figma 约 38%–46%，复杂画板松手收敛 390–912 ms | 🟡 | #1507 |
| Windows GPU 冷启动 | — | 8 秒预算触发 CPU 回退，空白画布冻结 82–90 秒 | 🟡 | #2048、#2047 |
| 深色主题 | 两家均支持 | Figma 模式锁定浅色，仅 Sketch 模式可切换 | 🟡 | #2117 |
| 窗口/菜单/标签 | 两家均完整 | 原生应用菜单已通过 `Menu.setApplicationMenu` 提供双套布局；缺标签分离/合并、界面缩放、最近关闭标签 | 🟡 | #2023、#2117 |
| 打印 | 两家均支持 | 缺打印与页面设置 | ❌ | #2164 |
| 10-bit / HDR | Figma P3；Sketch P3 | 无 10-bit 交换链、8-bit 无抖动 | 🟡 | #2008 |

## 十三、降级功能清单（明确被降级而非缺失）

1. **GIF 冻结首帧**、视频填充 8 MiB Base64 且无播放属性（#2117）。
2. **PDF 导出**矢量结果相对原生 PDF 仍有可见差（最大 26/255，`#1696`）。
3. **Dev Mode 代码生成**仅 CSS/SCSS，iOS/Android code syntax 被忽略（#2115）。
4. **吸管**限画布 8-bit sRGB，无拖动实时取色；色深/色域 UI 缺失（#2160、#1891）。
5. **原型过渡弹簧**质量/刚度/阻尼硬编码（动效时间轴已有质量/刚度/阻尼/初速度编辑，`AnimationPanel.tsx`）（#2115）。
6. **Sketch 剪切**：带剪切的导出被拒绝；21° 旋转 SVG 边缘差 40/255（#1696）。
7. **EPS** 预设保留但不可执行（#1696）。
8. **AVIF** 只接受 data URL 导入，导出缺失（#2117）。
9. **协作**：本地 MCP 无认证参与者、远程应用、冲突合并；云端协作依赖独立服务（operation-coverage）。

## 十四、2026 年版本增量与处理（重点 11–12 月）

| 新版本能力 | 对照结果 | 处理 |
| --- | --- | --- |
| Figma 3D Transform / Perspective（官方 2026-11-12） | 本仓库已有 3D 变换/透视、嵌套 3D、FIG 导入与 CSS transform 输出；Figma 未发布 3D 图层/资产或 GLB 导入 | #2174 按误判关闭 |
| Figma Agent 视频附件（官方 2026-12-04，MP4 ≤50 MB，仅聊天参考）、Make/Edit image 单提示多图（2026-11-18）、对象点选（2026-11-06） | agent 支持 ≤4 张图片附件；Seedream 生图/分解已实现但面板未挂载；缺视频输入、单提示多图与对象点选 erase/isolate | #2175（已复核更新） |
| Figma Motion：2026-09-30 自定义样式/音频/文字动画/Lottie/MP4/WebM；2026-11-10 物理弹簧参数与 Lottie 预览 | 时间轴存在；缺属性分轨、音频/文字动画、Lottie/CSS 导出与导出前预览 | 并入 #2166 |
| Figma Code Layers（Config 2026，2026-06-24） | 无“设计层→可交互代码层”模型与运行时 | 新 Issue #2238 |
| Figma Shader Fills（2026-11-02 GA，4096px 导出、可进代码层） | 无用户着色器填充；仅有渲染器内部 WGSL | 新 Issue #2238 |
| Figma 橡皮擦 + 拖拽填充/油漆桶（2026-08-24） | 橡皮擦与油漆桶均存在（`eraser`/`paintBucket` 覆盖） | 无缺口 |
| Figma 文本 Balance/Pretty 换行（2026-08-14） | 样式与 I/O 保留 `textWrapStyle`，检查器可选 balance；平衡换行布局未确认 | 并入 #2116 |
| Figma Auto Layout CSS 对齐 Between/Around/Evenly、vertical wrap、CSS gap（2026-07~09） | 内核 `Align::SpaceBetween/Around/Evenly` 与 wrap 已建模 | 无缺口 |
| Figma Variables 颜色不透明度（2026-09-03）、HTML to Design（2026-07-16） | 变量绑定缺口见 #2114；HTML 转化见 #2158 | 并入 #2114/#2158 |
| Figma Chrome 网页捕获（2026-06-11） | 已有 Web Clipper IR 导入路径（`import-web-ir.ts`） | 无缺口 |
| Figma 嵌套文件夹 / 桌面 Tab Groups（2026-08-03 / 2026-06-15） | 首页组织缺口见 #1897；标签管理见 #2117 | 并入 #1897/#2117 |
| Figma 协作分支与合并 | 无分支/合并/冲突解决 | 新 Issue #2176 |
| Figma MCP OAuth 白名单（官方 2026-11-17） | 本地 MCP 走宿主授权，无多租户 OAuth | 不单独立项 |
| Figma ChatGPT 内画布（2026-12-03） | 云端多租户能力 | 不单独立项 |
| Figma 克隆 GitHub 仓库并交付代码（2026-11-03） | 无 GitHub 连接；代码生成另见 #2115/#2158 | 并入 #2115/#2158 |
| Sketch 2026.4 Variants / Sections / Components 更名 | 变体、分区、组件视图已随 Ghent 对照实现 | 维持 #1696 |
| Sketch 2026.4 Figma 导入增强（变量、Overlay、hover/press） | Overlay、hover/press 导入已在 #1688 验证 | 维持 #1688 |
| Sketch 2026.4 MCP 评论管理 | 本地 `review.*` 等价能力存在 | 维持 #2165 |
| Sketch 2026.4.2 页面重排 API | `page.reorder` 已实现 | 无缺口 |
| Sketch 2026.1 Selection Colors、逐边独立边框、圆角平滑/Max 胶囊（04-07） | 圆角平滑与共享圆角已验证（#1679/#1731）；逐边边框与 Selection Colors 未逐项核验 | 维持 #1696，逐边边框并入检查 |
| Sketch 2026.2 Oklab/Oklch 渐变插值（06-23） | Sketch 渐变导出已覆盖鲜艳/感知线性（#1756/#1762） | 无缺口 |
| Sketch 2026.2 多目标 Paste / Copy Properties | `clipboard.pasteProperties` 存在；多目标粘贴未确认 | 并入 #2116/#2167 |
| Sketch Previews、Slack 集成（2026-01-27） | 云端分享/通知能力，依赖独立服务 | 不单独立项 |
| Sketch Mac 实时协作（订阅 + Workspace） | 云端协作走独立服务；本地 MCP 协作语义为 false | 维持 #2176/#2165 |

日期说明：Figma 官方条目日期普遍比第三方镜像早 1 天，本表采用 figma.com 条目页；Figma 2026 年 1–5 月发布说明未能分页抓取，可能仍有遗漏。Sketch 版本日期已按 sketch.com/updates 核对。

## 十五、本次修复（PR）

| 修复 | 行为 | 测试 |
| --- | --- | --- |
| 渐变色标透明度 | `InlineColorDialog` 提交时把不透明度合入颜色字符串，并按现有 alpha 初始化 | `color-field.test.ts` |
| `Plus Darker` 保留 | `.fig`/JSON 导入保留 `plus-darker`；CPU 按线性加深公式渲染，GPU 复用同一着色路径；导出写回 `PLUS_DARKER` | `blend_prepared_tests.rs`、`import-fig-properties.test.ts`、`fig.rs` 导入用例 |
| 文字共享样式更新 | 用选中图层更新文字样式时保留 `fontSize` | `shared-style-value.test.ts` |
| 变量作用域过滤 | 属性变量选择器按 `variableVisibleForBinding` 过滤；数值胶囊只在 `width` 绑定显示 | `variable-editing.test.ts` |
| AI/MCP 深度样式 | `style.*` 支持布局网格样式与样式级变量绑定；`style.apply/unapply` 支持 `layoutGrids`（仅画框，替换单值 `layoutGrid`）；变量删除/校验覆盖样式绑定 | `automation/design-system.test.ts`、`design-ai/deep-style-ai.test.ts`、`variable-editing.test.ts` |
| Figma 插件网格样式统一 | `figma.createGridStyle` / `getLocalGridStyles` / `getStyleById` / `FrameNode.gridStyleId` 读写文档 `designSystem.styles`（kind `grid`）与 `styleRefs.layoutGrids`，兼容读取旧插件数据；样式描述随文档持久化 | `plugins/rich-host/plugin-host-2168.test.ts` |
| AI 样式依赖读取 | Figma 兼容 `get_variable_defs` 与内置助手 `get_variable_defs` 展开共享样式上的 paint/text/effect 变量绑定并识别网格样式引用；内置助手上下文包含样式引用与布局网格摘要 | `figma-facade.test.mjs`、`design-ai/deep-style-ai.test.ts` |

上述改动只覆盖各自路径；未运行 Figma/Sketch 原生对照、GPU 实窗或安装包验收。

## 核验范围声明

- 本页基于源码静态核验（`operation-coverage.ts`、`render-flag-policy.ts`、内核模块、客户端注册表）、`docs/verification/` 历史记录、现有 GitHub Issue，以及 Figma/Sketch 官方发布说明。
- 未运行 Figma、Sketch 或 Electron 实窗；未重跑 GPU、像素或安装包验收。历史记录中的版本与环境仍属各自提交。
- “✅”只表示当前树中存在实现与验证记录，不代表完整交互、全平台或像素级一致；“🟡”表示存在显式降级或覆盖不全；“❌”表示未发现实现；“❓”表示本次无法确认。