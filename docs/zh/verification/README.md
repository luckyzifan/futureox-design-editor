# 验证结论

Markdown 结论记录一次实际运行能够支持的范围。复现入口见[本地测试使用方式](../../../testing/README.md)，提交标准见[贡献指南](../CONTRIBUTING.md)。

日常快跑、已构建产物的实窗对照和用例索引见[本地回归与实窗性能验收](LOCAL_REGRESSION_FLOW.zh-CN.md)。

## 一条结论需要的信息

- 日期、平台与架构。涉及画面或计时时，再记录系统、设备、驱动、DPR、窗口、构建 profile 和相关开关。
- 待测源码的提交或工作区差异，工具链和实际 WASM／原生构建来源，夹具标识与哈希。基线和候选分别注明。
- 运行的命令、输入、可复用脚本、预期断言、实际结果和边界。写清通过、失败、跳过或未运行的具体范围。
- 画质、性能或发布结论写明该次执行的对应门槛、测量结果和拒绝条件。需要追溯的日志、截图、trace 可保留摘要、关键数值与哈希。调试原件在复核后清理。

## 记录

- [2026-12-27 FIG 解析、GPU 增量编译、画布局部更新和拖动预览实测](FIG_SCENE_INTERACTION_20261227.zh-CN.md)
- [2026-12-27 大文件首屏、GPU 场景编译、画板与复杂组件编辑的 Electron 对照](COLD_OPEN_COMPONENT_EDITS_20261227.zh-CN.md)
- [2026-12-23 汇总跟踪单 #1696 / #91 / #131 核对与 #3238 依赖](TRACKER_AUDIT_1696_91_131_20261223.zh-CN.md)（基于 `main` @ `50df0c585` 的 GitHub 状态、提交祖先与现有测试核对；#1696/#91/#131 建议继续开启并更新旧复选框，未运行 Sketch/Figma/Electron 原生验收或签名包）
- [2026-12-22 `fast-rgba8` 行编码器在 Apple M4 上的实测与启用](FAST_RGBA8_M4_20261222.zh-CN.md)（C++ NEON 与 Rust 行编码器 11 个用例输出逐字节相同；高负载下按进程 CPU 时间配对共 22 轮，半透明与带步幅行 Rust 每调用少 23–25% 且 22/22 更低，不透明行约 −2%，`outside` 与 `png` 两个未改动路径略慢约 0.04–0.15 ms 且未定位；桌面构建只为 `aarch64-apple-darwin` 目标传入该特性，`design-color` 带/不带特性各 84 项通过；无空闲机器墙钟数据，无其他机型与其他平台数据）
- [2026-12-18 画布数据通路性能分析与三平台优化](CANVAS_DATA_PATH_PERF_20261218.zh-CN.md)（线程搬运、CPU↔GPU、着色器、缓存与调度的静态审计；蒙版键缓存、WebGL 回退上传镜像与一处逐位等价的着色器删减；真实 Metal 上原生侧完整语料、网页侧定向输入与 22 例语料的基线/候选原始像素逐字节一致，网页侧其余语料因系统 Chrome 的 GPU Hang 未完成；未测 Windows / Linux 与帧时间）
- [拖拽帧预算门禁（阈值与变体说明）](DRAG_FRAME_BUDGET_GATES.zh-CN.md)（基准脚本指标定义、§8 阈值表、变体运行方式；实测记录见文内引用）
- [2026-12-04 CPU 叶子拖拽跟手](CPU_LEAF_DRAG_FOLLOW_20261204.zh-CN.md)
- [2026-12-04 Figma Desktop 字号区段、字体来源与 Drafts 往返](FIG_DESKTOP_ROUND_TRIP_20261204.zh-CN.md)
- [2026-12-05 Windows Electron 画布 GPU 冷启动与首帧回退](WINDOWS_GPU_COLD_START_20261205.zh-CN.md)
- [2026-12-07 整视口原子精修、PNG 分带缓存、直连编译端口与 GPU 表面回收](FAST_ATOMIC_REFINEMENT_20261207.zh-CN.md)
- [大文档编辑和连续缩放的五项性能优化](EDITOR_P0_INCREMENTAL_20261226.zh-CN.md)
- [大稿编辑性能实测 · 组件、布局、局部重绘与 GPU 常驻](RESIDENT_COMPONENT_LAYOUT_GPU_20261226.zh-CN.md)
- [大文档增量编辑、缩放与复杂画板交互实测](ATOMIC_EDITS_CAMERA_20261226.zh-CN.md)
- [本地回归与实窗性能验收](LOCAL_REGRESSION_FLOW.zh-CN.md)
- [已发布安装包外部 AI 客户端 MCP 复测记录（#84）](INSTALLED_PACKAGE_MCP_ACCEPTANCE_20261224.zh-CN.md)
- [Windows 适配 · 精确材质、显存压力和 Vulkan 启动](WINDOWS_NATIVE_P1_20261226.zh-CN.md)
- [Windows 适配 · 原生双显卡与精确覆盖](WINDOWS_NATIVE_P0_20261226.zh-CN.md)
- [Windows P4 双显卡、x86/x64 预览与 CUDA 实测](WINDOWS_NATIVE_P4_20261227.zh-CN.md)
- [Windows P3 双 GPU 验证与性能对照](WINDOWS_NATIVE_P3_20261226.zh-CN.md)
- [Windows 适配 · FXC 精确舍入、Vulkan 分配与滤镜首次编译](WINDOWS_NATIVE_P2_20261226.zh-CN.md)

[清理前的历史验证记录](https://github.com/luckyzifan/futureox-design-editor/tree/ccf417636c40628cadc924e285c0638238f54e4f/docs/zh/verification)保留在对应的 Git 版本中。当前发布按[标准化验收流程](../testing/STANDARD_ACCEPTANCE_FLOW.md)取证。
