# 验证结论

Markdown 结论记录一次实际运行能够支持的范围。复现入口见[本地测试使用方式](../../testing/README.md)，提交标准见[测试贡献指南](../TESTING_CONTRIBUTIONS.zh-CN.md)。

## 一条结论需要的信息

- 日期、平台与架构。涉及画面或计时时，再记录系统、设备、驱动、DPR、窗口、构建 profile 和相关开关。
- 待测源码的提交或工作区差异，工具链和实际 WASM／原生构建来源，夹具标识与哈希。基线和候选分别注明。
- 运行的命令、输入、可复用脚本、预期断言、实际结果和边界。写清通过、失败、跳过或未运行的具体范围。
- 画质、性能或发布结论写明该次执行的对应门槛、测量结果和拒绝条件。需要追溯的日志、截图、trace 可保留摘要、关键数值与哈希。调试原件在复核后清理。

## 记录

- [2026-12-01 编辑器冷启动、文件导入和跨重启缓存](EDITOR_STARTUP_CACHE_20261201.zh-CN.md)
- [2026-12-01 Figma 网格、项目回访、画布命中、WebGPU 瓦片与 SQLite 保存](FIGMA_EDITOR_PERFORMANCE_ROUND2_20261201.zh-CN.md)
- [2026-12-01 可见范围准备与位姿帧复用](CANVAS_DEMAND_RETAINED_FRAMES_20261201.zh-CN.md)
- [2026-12-01 绘制准备与文档算法复杂度优化](ALGORITHM_COMPLEXITY_OPTIMIZATIONS_20261201.zh-CN.md)
- [2026-12-01 Figma 33 项严格参考收口：31/32 密度背景模糊、双通道假半值修复与随机抖动上界证明](FIGMA_STRICT_PARITY_180_20261201.zh-CN.md)
- [2026-12-01 Figma 文档切换、导入和渲染开销](FIGMA_WORKSPACE_RENDER_PERFORMANCE_20261201.zh-CN.md)
- [2026-12-01 Sketch 残余项收口：macOS 系统字体级联、自由曲线阴影扩散、5 组图标 1×/2× 与前端 WebGPU 同步](SKETCH_RESIDUAL_CLOSURES_20261201.zh-CN.md)
- [2026-12-01 Figma UI3 紧凑面板密度、属性布局与原生菜单补齐](FIGMA_UI3_FULL_COMPACTION_AND_MENUS_20261201.zh-CN.md)
- [2026-12-01 macOS 安装包组件清单、桌面会话与外部 MCP 客户端捕获验收](MACOS_RELEASE_INVENTORY_AND_MCP_20261201.zh-CN.md)
- [2026-12-01 Figma 组件圆角导出、外阴影裁切边界与图层模糊 Q19 抖动对齐](FIGMA_STRICT_BLUR_SHADOW_GLASS_1331_20261201.zh-CN.md)
- [2026-12-01 Sketch 宿主字体接入、USWDS 全板对拍与 1× 矢量图标边缘归因](SKETCH_FONTS_USWDS_AND_ICON_EDGES_20261201.zh-CN.md)
- [2026-12-01 Sketch 18 类阴影矩阵、解析圆角/旋转扩散与径向渐进模糊 GPU 切片](SKETCH_SHADOW_MATRIX_AND_PROGRESSIVE_OPTICS_20261201.zh-CN.md)
- [2026-12-01 连续滚轮缩放队列抢占、清晰焦点垫层与解析局部重绘收敛](ZOOM_BURST_FPS_AND_TRANSFORM_SETTLE_20261201.zh-CN.md)
- [2026-12-01 Figma UI3 界面布局、检查器共享样式与原生菜单对照](FIGMA_UI3_LAYOUT_INSPECTOR_MENUS_20261201.zh-CN.md)
- [2026-12-01 Sketch 2025.1.3 界面布局、组件视图与检查器对照](SKETCH_2025_UI_INSPECTOR_COMPONENTS_20261201.zh-CN.md)
- [2026-12-01 Figma 与 Sketch 操作流、快捷键与路径工具对照](OPS_AND_SHORTCUTS_PARITY_20261201.zh-CN.md)
- [2026-12-01 Figma 图像裁切、阴影扩散、噪点纹理、混合效果与文本装饰渲染](FIGMA_CROP_SHADOW_NOISE_TEXT_FIDELITY_20261201.zh-CN.md)
- [2026-12-01 Sketch 径向渐进模糊、色调合成、逐角圆角与轮廓蒙版渲染](SKETCH_RADIAL_BLUR_TINTS_CORNERS_MASK_20261201.zh-CN.md)
- [2026-12-01 Figma 四边独立描边模型、导入与渲染（Schema 38）](FIGMA_INDIVIDUAL_STROKES_20261201.zh-CN.md)
- [2026-12-01 Electron 大型 FIG 编解码与 design-prepare FGSC 曲线包预算](ELECTRON_LARGE_FIG_RUNTIME_20261201.zh-CN.md)
- [2026-12-01 页面驻留回收与逐页独立相机记忆](PAGE_RESIDENCY_AND_CAMERA_1506.zh-CN.md)
- [2026-12-01 页面优先级受限驻留与连续滚轮缩放去重投射](PAGE_RESIDENCY_AND_ZOOM_COMPOSITING_20261201.zh-CN.md)
- [2026-11-30 Figma-817 Products 组件集渲染与检查器 PNG 导出对齐](FIGMA_817_PRODUCTS_EXPORT_FIDELITY_20261130.zh-CN.md)
- [2026-11-30 Figma 原型交互组件、覆盖层切换与 .fig 动作导入](FIGMA_PROTOTYPE_INTERACTIVE_COMPONENTS_20261130.zh-CN.md)
- [2026-11-30 Shape Builder 主画布直接交互与描边/填色输入映射](SHAPE_BUILDER_MAIN_CANVAS_20261130.zh-CN.md)
- [2026-11-30 Figma Draw 画笔、参数化 .fig 导入与动态描边](FIGMA_DRAW_BRUSHES_DYNAMIC_STROKE_20261130.zh-CN.md)
- [2026-11-30 FIG 大归档/万级矢量/组件展开容量准入与文字变量绑定](FIG_IMPORT_CAPACITY_AND_TEXT_VARS_20261130.zh-CN.md)
- [2026-11-30 Sketch 2025.1.3 菜单栏、交互检查器、命令栏与快捷键](SKETCH_2025_UI_MENUS_SHORTCUTS_20261130.zh-CN.md)
- [2026-11-30 渐进背景模糊对拍与 Figma 20 项根像素门禁](PROGRESSIVE_BACKDROP_BLUR_AND_ROOT_GATE_20261130.zh-CN.md)
- [2026-11-30 SQLite 自动保存异常退出、存储失败与迁移恢复](SQLITE_AUTOSAVE_CRASH_RECOVERY_20261130.zh-CN.md)
- [2026-11-30 MCP Streamable HTTP、FigmaFacade 契约与本地 Weave 运行时](MCP_FIGMA_FACADE_STREAMABLE_WEAVE_20261130.zh-CN.md)
- [2026-11-30 Sketch 单边钉扎、堆栈溢出裁剪与 Smart Layout 重排](SKETCH_LAYOUT_PINNING_STACK_SMART_20261130.zh-CN.md)
- [2026-11-30 IPC 位姿精确传输、Figma B 快捷键与 Sketch Tidy 负间距](IPC_SHORTCUT_SKETCH_TIDY_20261130.zh-CN.md)
- [2026-11-30 常驻工作线程池、WebGPU GPURenderBundle 缓存与半精度显示层候选](WORKER_POOL_WEBGPU_BUNDLE_FP16_20261130.zh-CN.md)
- [2026-11-30 WGSL 着色器模块物理隔离与未接线原型清理](SHADER_MODULE_ISOLATION_20261130.zh-CN.md)
- [2026-11-30 已发布 deb 的 MCP 会话头验收](MCP_PACKAGED_SESSION_20261130.zh-CN.md)
- [2026-11-30 分数相位手形平移复用上一帧](EXACT_PAN_FRAME_20261130.zh-CN.md)
- [2026-11-30 Sketch 宿主字体按名称表解析](SKETCH_HOST_FACE_NAMES_20261130.zh-CN.md)
- [2026-11-30 圆角矩形 1× / 2× PNG 边缘](ROUNDED_RECT_PNG_1331_20261130.zh-CN.md)
- [2026-11-30 get_screenshot 默认画布裁切](GET_SCREENSHOT_CANVAS_CROP_20261130.md)
- [2026-11-30 叠影显示条与解析帧](SKETCH_SHADOW_CHAIN_BAND_20261130.zh-CN.md)
- [2026-11-30 Sketch 内阴影窗口与整帧](SKETCH_INNER_SHADOW_TILE_20261130.zh-CN.md)
- [2026-11-30 裁切位姿曲线包与手形平移测量](POSE_PACKET_U16_20261130.zh-CN.md)
- [2026-11-30 Linux 签名 sidecar 的自动保存故障](SIGNED_PACKAGE_AUTOSAVE_20261130.zh-CN.md)
- [2026-11-29 桌面 serve_frame 重复帧复用](DESKTOP_SERVE_FRAME_REUSE_20261129.zh-CN.md)
- [2026-11-29 Sketch 宿主字体按文档安装](SKETCH_HOST_FONTS_20261129.zh-CN.md)
- [2026-11-29 瓦片指纹精确见证复用](TILE_FINGERPRINT_WITNESS_20261129.zh-CN.md)
- [2026-11-29 Sketch 渐进模糊核与阴影矩阵](SKETCH_BLUR_SHADOW_OPTICS_20261129.zh-CN.md)
- [2026-11-29 Figma PNG 残留：50% 蒙版、圆角与 Products](FIGMA_PNG_RESIDUAL_20261129.zh-CN.md)
- [2026-11-29 策略 1 均匀盒默认整数前缀](POLICY1_BOX_PREFIX_20261129.zh-CN.md)
- [2026-11-30 已发布 0.0.0.1 的外部客户端与 Linux 复跑](RELEASE_ACCEPTANCE_20261130.zh-CN.md)
- [2026-11-29 已发布 0.0.0.1 安装包验收](RELEASE_ACCEPTANCE_20261129.zh-CN.md)
- [2026-11-28 0.0.0.1 release 包验收复核](RELEASE_ACCEPTANCE_20261128.zh-CN.md)
- [2026-11-26 117.sketch 原生 Sketch 对照](SKETCH_117_NATIVE_20261126.zh-CN.md)
- [2026-11-25 开放 PR 与真实文件回归](PR_BATCH_20261125.zh-CN.md)
- [2026-11-24 117.sketch 高倍缩放和画板交互](117_HIGH_ZOOM_20261124.zh-CN.md)
- [2026-11-23 测试清理与复跑](TESTING_CLEANUP_20261123.zh-CN.md)
- [2026-10 早期桌面与渲染验证](HISTORICAL_ACCEPTANCE_202610.zh-CN.md)
- [2026-11-10 八个 PR 的复核](../PR_REVIEW_20261110.zh-CN.md)
- [2026-11-10 Linux FFmpeg 构建](FFMPEG_SOURCE_20261110.md)
- [2026-11-10 USWDS 文本基线](USWDS_COLORS_TEXT_20261110.md)
- [2026-11-09 精修调度与准备窗口](REFINE_SCHEDULING_20261109.zh-CN.md)
- [2026-11-09 Sketch sRGB 合成](SKETCH_SRGB_COMPOSITE_20261109.zh-CN.md)

历史结论适用于各自的提交、机器、输入和工具链。当前发布按[本地验收说明](../LOCAL_RELEASE_ACCEPTANCE.zh-CN.md)取证。
