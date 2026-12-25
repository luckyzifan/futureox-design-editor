# 2026-12-04 组件文本属性实例文案的 FIG / Sketch 导出

关联 [#1773](https://github.com/luckyzifan/futureox-design-editor/issues/1773)。本记录只覆盖这次在 Linux 云端虚拟机上实际跑过的内核测试和 Electron 菜单导出。官方 Figma Desktop 与官方 Sketch 2026.4.1 没有在这台机器上运行。

## 环境

- 平台：Linux x86_64，无 `/dev/dri`
- 基线：`b1dcf8258aea502bbc8499be30036fd3d77b36d6`
- 工具链：rustc 1.99.1，`CARGO_BUILD_JOBS=1`，`LIBRARY_PATH=/usr/lib/gcc/x86_64-linux-gnu/13`
- Electron 44.7.0，Bun 1.4.5。渲染器用已构建的 dev WASM（`python3 design-studio/scripts/build-web.py --profile dev`），本机后端是 debug `futureox-design-desktop-backend`
- 启动：`xvfb-run -a` 下的 Electron，参数 `--core-cpu-only --desktop-isolated-profile`

## 基线失败

在修复前，同一份 Orbit 夹具的 Sketch 导出测试失败：

```text
assertion `left == right` failed
  left: []
  right: ["Launch scan", "Launch scan"]
```

只写了 `propertyValues.caption = "Launch scan"` 的实例没有可执行的 `stringValue`。FIG 写出当时只把显式 `overrides` 放进 `symbolOverrides`，属性文案只留在 `componentPropAssignments`。

## 内核

命令：

```sh
cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --test component_property_text_export -- --test-threads=1
```

修复后结果：`property_only_caption_is_an_executable_fig_text_override` 与 `property_only_caption_is_an_executable_sketch_text_override` 均通过，退出码 0。

夹具同时包含：

- Ocean：只有 Caption 属性 `Launch scan`，并绑定 caption 与 note 两个文字层
- Violet：属性值 `From property`，显式子层覆盖 `Review results`
- Quiet：属性值等于主组件文字 `Hold`

断言包括：FIG 的 Ocean `symbolOverrides` 为两条 `Launch scan`，赋值仍是 `Launch scan`；Violet 的覆盖是 `Review results`，赋值仍是 `From property`；Quiet 不另写文本覆盖。去掉 `componentPropDefs` 后回读会报告 `property assignment`，两条实例文案仍在，实例仍指向主组件。Sketch 在去掉 `userInfo` 后同样保留这两条文案和符号关系。Futureox 自己的 Sketch 回读仍把 Ocean 保持为属性值，而不把合成覆盖写回编辑模型。

另跑已有用例：`canonical_components_keys_properties_variants_and_overrides_survive_real_zip_roundtrip`、`component_properties_target_real_layers_and_execute_assigned_literals`，均通过。

## Electron 菜单

打开编辑器后，用文件选择框导入 Orbit JSON，文档名变为 Orbit。Figma 布局下使用文件菜单「导出 Figma（原生 .fig）」，再切到 Sketch 布局，使用「导出 Sketch（兼容格式）」。两次都由菜单按钮进入现有导出函数，并取到生成的 Blob。

- `Orbit.fig` 5715 字节，ZIP 内有 `canvas.fig`（`fig-kiwi`）。解压后的消息里，Ocean 实例一段出现三次 `Launch scan`，Violet 为 `Review results` 与 `From property`，Quiet 实例一段只有一次 `Hold`
- `Orbit.sketch` 中三个符号实例的 `symbolID` 分别等于对应主组件。Ocean 的 `_stringValue` 为 `Launch scan`、`Launch scan`，Violet 为 `Review results`，Quiet 没有文本覆盖

画布中央显示「画布暂未绘制完成」，并有 `native-prepare` 调用错误。这次启动关闭了硬件加速和软件光栅，虚拟机也没有 `/dev/dri`。因此没有画布像素、帧时间或官方桌面对照。

## 门槛

| 门 | 状态 | 说明 |
| --- | --- | --- |
| G1 | PASS | Electron 菜单导出走到 Rust/WASM 的 FIG 与 Sketch 写出，产物含上述文案 |
| G3 | PASS | 仅限本夹具的导出、回读和去定义后的文案保留。不是全格式验收 |
| G2 | NOT_RUN | 画布没有完成绘制，无像素或帧时间 |
| 官方 Figma Desktop / Sketch 2026.4.1 | NOT_RUN | 这台 Linux 虚拟机不能运行这两个 macOS 客户端 |
