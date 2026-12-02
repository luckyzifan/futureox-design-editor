# 深层贝塞尔控制点的父索引

普通画布的顶点及手柄拖动在 `Canvas.tsx` 的指针移动处理器把屏幕位置换算为图层局部位置。之前移动顶点会计算两次世界矩阵；按住 Shift 拖手柄会计算四次。对一份还没有编辑转换记录的文档，每个默认调用都会重新扫描所有图层来建立父子表。

现在每次指针采样向编辑器取得当前已发布文档的父节点索引，沿祖先链计算一次世界矩阵和一次逆矩阵。顶点起点只在移动顶点时计算。新的采样仍读取当前文档，因此不同页面、切换文档或新的预览有各自的几何依据。

## 本地核验

2026-12-03，macOS 26.3、Apple M2 Pro、16 GiB。实际挂载 React Canvas、派发 Shift 加指针移动和松手，使用真实 Editor、WASM 和八个嵌套父组；图形同时带翻转、剪切及小数坐标。旧代码在首个预览发布前执行 4 次全节点枚举，新的处理器执行 0 次。验收同时核验约束后的贝塞尔控制点、整个文档的撤销与重做。测试使用 jsdom，在渲染设备边界替换了画布表面。

下表是独立坐标换算探针的一次采样。每份真实文件取最深的可编辑矢量图层，对同一组坐标运行 10 次，保留每次的结果并逐值比较。已构建父索引，两端共用同一输入，耗时不含导入、绘制和索引首次构建。这里的节点数来自原始导入结果，Figma 文件进入桌面编辑器后会进一步规范化。

| 输入 | 节点 / 深度 | 旧计算总毫秒 | 复用父索引和矩阵总毫秒 | 坐标差异 |
| --- | --- | ---: | ---: | ---: |
| 117.sketch | 752 / 5 | 27.40 | 0.28 | 0 |
| Figma-817-native-original.fig | 9,063 / 9 | 564.65 | 9.76 | 0 |

同机还有其他任务，调度会影响这些耗时。端到端交互的可重复证据是普通画布入口的扫描计数和精确几何。此次没有对贝塞尔手柄单独测量 GPU 帧率。

```sh
CANVAS_REPRO_ADD_PAGE=1 node scripts/run-test.mjs -- bun run --cwd frontend/design-client test \
  src/canvas-event-batching.test.tsx src/pen-geometry.test.ts --maxWorkers=1
bun frontend/design-client/scripts/check-vector-handle-conversions.ts \
  /absolute/path/117.sketch /absolute/path/Figma-817-native-original.fig
```
