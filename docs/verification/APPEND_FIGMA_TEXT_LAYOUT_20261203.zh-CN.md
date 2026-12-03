# 一页同时显示真实 Sketch 与 Figma 的排版验证

在桌面文件菜单选择“追加到当前画布…”会把每个有内容的源页放入独立可移动组。以 `117.sketch` 为接收文档，追加 `Figma-817-native-original.fig` 后，同一页有 10,158 个节点。原有 Sketch 占 752 个节点，Figma 带来 9,403 个节点和 3 个页组。

旧版给追加的节点分配新 UUID 后，遗漏了 Figma 在 `textSourceLayouts` 中保存的原始测量。Rust 布局因此重新算了一遍 Hug 文本。带原生内嵌字体的 Electron 对照显示 1,333 个文字节点的几何与单独打开相同源文件时不同。第一张原稿与追加后的尺寸差异会改变画板内部的真实排版。

现在把 Figma 文字与实例的测量依据移到目标 UUID，同时保留未显式指定键的组件模板身份。修改文字内容或字体后，现有 Rust 签名检查会恢复正常测量。原有目标记录、源文件和其他追加副本分别保持独立。经实际两个原件和发布内核检查，9,403 个节点的名字、类型、宽高、完整局部变换和子层顺序与单独打开时逐层相同；既有 Sketch 节点的身份与几何保持。另有回归覆盖同源 UUID 碰撞、两次追加、改字重排和有专属字体及位置的派生实例。

## 复跑

实际几何回归会校验输入哈希。Sketch 输入 SHA-256 为 `d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70`，Figma 输入为 `5b49ec3664b509059cb9fac9a6316331f13c19b203c4d786ef93f17c5c453783`。

```sh
FIGMA_APPEND_TEST_FILE=/absolute/path/Figma-817-native-original.fig \
SKETCH_FIXTURE=/absolute/path/117.sketch \
node scripts/run-test.mjs -- bun run --cwd frontend/design-client test \
  src/append-document.test.ts src/import-fig-overrides.test.ts src/import-fig-fidelity.test.ts --maxWorkers=1
```

图形回放先单独打开 Figma，记录已准备模型，再打开 Sketch，通过文件菜单将 Figma 追加到 Sketch 当前页。Sketch 的“117”画板世界边界为 `(-410, 358, 1922, 1080)`，第一张 Figma “01_Dashboard”画板为 `(1632, 358, 1440, 1640)`，两画板间隔 120。分别选中这两层，再多选并适配视图。保持同一相机，分别隐藏一个图层并撤销，比较原生密度 WebGPU 图像、另一图层覆盖的像素区域和还原后的整帧。
