# Figma 严格 PNG 参考门禁：纹理斜坡映射与无 Pillow 解码（2026-12-24）

- 关联议题：`Refs #2478`（不关闭总单）
- 基线：`main` @ `50df0c5858726f0874ee99f36ed41edca607704d`
- 环境：macOS arm64；CPU/WASM `desktop-dev`（`simd128`）内核
- 输出内核 SHA-256：首次基线 `9e90dd3ebdb5a23d36b3e88061b3a2b3e90724ac4ce251a3bfa489992c044d1e`；由当前源码重建后 `e42e028da4b2ff29d38e415e2910c91d34d1b553ade73d8fb7da474970958997`，两者在本页统计上一致
- 字体：`NotoSansSC.ttf`（SHA-256 `a3041811a78c361b1de50f953c805e0244951c21c5bd412f7232ef0d899af0da`）

## 改动范围

1. **静态像素门禁移除 Python/Pillow 依赖**：把 PNG 到 RGBA8 的解码提取到 `frontend/design-client/scripts/lib/png-rgba.ts`，同时供 `check-figma-pixels.ts` 与 `check-figma-root-references.ts` 使用。支持 8 位灰度、RGB、RGBA 与五种 PNG 行滤波，校验签名、IHDR、CRC、IDAT 与 IEND；不改变任何逐字节比较或退出码语义，也不放宽阈值。
2. **补齐 `texture-ramps-2026-10-08` 的直接场景映射**：依据仓库内 `frontend/design-client/scripts/check-grain-reference.ts` 中既有场景定义（线性渐变、`radius=64`、`amount=0`、未裁剪纹理、`noiseSize` 8/16）和 `provenance.json` 的原始 PNG 哈希，把原先列为不可比的 4 张参考 `TextureRamp-x-8/x-16/y-8/y-16` 编目为严格比较项；四张均在 `figmaBrowser` 下逐字节一致。
3. **保留文字模板缺失项与来源**：新增 `text-2026-10-09/provenance.json`，记录 7 项文字模板的生成脚本、字体、画板尺寸、1×/2× 导出设置与“缺少真实 Figma 导出”的状态；不伪造参考图，7 项继续逐项报告为 `missing` 并使门禁失败。
4. **确定性回归测试**：新增 `figma-png-decoder.test.ts`（合成 RGBA/RGB/灰度与滤波/损坏校验，另解码仓库真实灰度样本）和 `figma-texture-ramp-references.test.ts`（校验 6 张纹理斜坡的清单、哈希、provenance 与逐字节渲染）。

## 实测对照

命令：`bun run --cwd frontend/design-client test:figma-pixels --by-exporter`（CPU/WASM，退出码 1 表示仍有差异/缺图）

| 状态 | 基线（50df0c） | 改动后 | 说明 |
| --- | ---: | ---: | --- |
| `match` | 403 | 407 | +4：`TextureRamp-x-8/x-16/y-8/y-16` 以 0 字节差异通过 |
| `different` | 53 | 53 | 未放宽任何阈值；28 对唯一差异，25 行为复用比较 |
| `missing` | 7 | 7 | 全部为 `text-2026-10-09` 文字模板缺真实 Figma 参考 PNG |
| `uncomparable` | 96 | 92 | -4：剩余 92 项无清单映射（含 `figma-draw-brushes` 4 项显式 `strictComparable:false`） |
| `invalid` | 0 | 0 | — |
| `render-error` | 0 | 0 | — |
| 清单行合计 | 559 | 559 | — |
| `uniqueComparisons` | 277 | 281 | +4 个新执行比较 |
| `uniqueDifferentPairs` | 28 | 28 | 无新增差异对 |
| `repeatedDifferentRows` | 25 | 25 | — |

分包结果未变化：`root` 12 一致 / 8 差异；`browser-2026-10-07` 13/3；`mcp-2026-10-06` 1/3；`blur-threshold-2026-10-08` 6/10；`combined-2026-10-08` 60/21；`materials-2026-10-08` 25/8；其余包一致；`text-2026-10-09` 7 缺图。

## 未关闭边界（保持诚实）

- **53 条非零差异**仍全部集中在模糊/阴影/背景模糊残差：18 个 `BlurQA`/`BlurThreshold` 参考与根/浏览器/组合包复用项最大通道差 1；根组模糊、投影、半透明穿透、multi-radius 与 captured backdrop 最大差 2；3 条历史 MCP 参考相差 565/2、2843/2、3974/3。未修改渲染算法或阈值，也未用 `figmaSoftware`、容差或重生成参考替代。
- **7 条文字模板缺参考 PNG**：当前主机没有 Figma 桌面/插件导出链路，无法真实补采；`missing` 继续使严格门禁失败，未生成合成替身。
- **92 条不可比**：其中 4 条 `figma-draw-brushes` 明确标注为已知算法差距；其余 88 条（`capture-bounds` 25、`capture-extent-controls` 3、`exact-controls` 32、`gradient-quantization` 6、`markers` 2、`numeric-controls` 4、`numeric-refined` 8、`resolve-controls` 2、`rgb-lookup-controls` 2、`spectral-pair-controls` 2、`texture-alpha-controls` 2）没有可直接授权的场景文档；`capture-extent-controls` 的来源文件还明确声明不计入验收分。继续按原始来源和原因列出，不计为通过。
- 本次仅证明 CPU/WASM 静态像素门禁与纯 JS 解码；未执行真实 Electron/WebGPU 验收，也未改变 HDR/软件读回精度要求。
