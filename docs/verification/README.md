# 验证结论

Markdown 结论记录一次实际运行能够支持的范围。复现入口见[本地测试使用方式](../../testing/README.md)，提交标准见[测试贡献指南](../TESTING_CONTRIBUTIONS.zh-CN.md)。

## 一条结论需要的信息

- 日期、平台与架构。涉及画面或计时时，再记录系统、设备、驱动、DPR、窗口、构建 profile 和相关开关。
- 待测源码的提交或工作区差异，工具链和实际 WASM／原生构建来源，夹具标识与哈希。基线和候选分别注明。
- 运行的命令、输入、可复用脚本、预期断言、实际结果和边界。写清通过、失败、跳过或未运行的具体范围。
- 画质、性能或发布结论写明该次执行的对应门槛、测量结果和拒绝条件。需要追溯的日志、截图、trace 可保留摘要、关键数值与哈希。调试原件在复核后清理。

## 记录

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
- [2026-12-05 Windows Electron 画布着色器入口特化与采样结构](WINDOWS_GPU_SHADER_SPECIALIZATION_20261205.zh-CN.md)
- [2026-12-06 Windows 画布首帧程序编排：两个慢程序移出首帧等待](WINDOWS_GPU_FIRST_FRAME_20261206.zh-CN.md)
- [2026-12-06 Windows 画布的 Chromium 程序缓存：上限、实测与宿主开关](WINDOWS_GPU_COLD_TO_WARM_20261206.zh-CN.md)
- [2026-12-07 Windows 桌面应用实测：CPU 回退后的停顿、worker 退让与缓存淘汰](WINDOWS_GPU_REAL_APP_20261207.zh-CN.md)
- [2026-12-07 Windows 桌面应用实测：启动时 CPU 先出画面、GPU 首帧就绪后接管](WINDOWS_GPU_COLD_START_REFERENCE_20261207.zh-CN.md)


历史结论适用于各自的提交、机器、输入和工具链。当前发布按[本地验收说明](../LOCAL_RELEASE_ACCEPTANCE.zh-CN.md)取证。
