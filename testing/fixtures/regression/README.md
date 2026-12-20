# 固定回归输入

这些文件由回归脚本直接读取，属于输入和参考实现。

| 文件 | 来源和用途 |
| --- | --- |
| `export.before.tsx.txt`、`import-svg.before.ts.txt` | 从 `4ca0b6a74` 和 `b6238b7a3` 恢复原始导出与 SVG 路径解析源码。测试直接校验原 SHA-256 |
| `composite-draw-plan.before.ts.txt` | 从 `fd7555469` 的旧验证目录移入。软件合成计划测试以原 SHA-256 校验 |
| `Canvas.before.tsx.txt`、`exact-image-range.before.ts.txt` | 从 `5f5ad9bd9^` 恢复前序 Canvas 与图片范围实现，分别供历史场景复用负对照和图像范围 CPU 基准使用 |
| `sketch-text-layout-flow.sketch` 与 `sketch-text-layout-flow/` | 从 `0ee084a8c` 恢复的原有 Sketch 文本、原型和组件库合成夹具。Rust 与客户端共享输入 |
| `sketch-explicit-clipped-group.sketch` | 项目自建的两个矩形，经 Sketch 2025.1.3（203472）把已剪裁的画框转为图形、再转为编组后保存。验证容器类型、剪裁状态与归档回存（#1655） |
| `canvas-spatial-blur.sketch` | 从 `5f5ad9bd9^` 恢复的小型位图模糊用例，含三张合成位图，用于比较 Sketch 导入后 CPU 与 WebGPU 预览 |
| `fig-v106-schema-1cf04ce62.bin` | 由项目 MIT 版本 `1cf04ce62` 的 FIG 导出器在所有扩展关闭时生成。仅含容器头和压缩 Kiwi schema，不含文档内容。用其重编码当前导出记录，校验历史 SHA-256 |

恢复时逐字节沿用 Git 中封存的输入。新增夹具记录来源和许可信息。测试贡献指南
| `plugin-compat-20261219/` | 2026-12-19 下载的 Figma plugin-samples / 社区插件与 SketchAPI 官方示例构建夹具（MIT；来源提交见该目录 README），供真实插件安装/执行兼容测试 |
