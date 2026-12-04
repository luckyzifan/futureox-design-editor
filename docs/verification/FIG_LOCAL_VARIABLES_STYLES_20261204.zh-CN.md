# FIG 本地变量与填充样式

2026-12-04，Linux 云端虚拟机，x86_64。基线 `b1dcf8258aea502bbc8499be30036fd3d77b36d6`。无 `/dev/dri`。官方 Figma Desktop 与 Sketch 2026.4.1 未安装。

## 问题

Electron 菜单导出的 FIG 自解码能看到 `VARIABLE_SET`、`VARIABLE`、两个模式颜色和矩形 `colorVar`，但官方 Figma 的本地变量与本地填充样式 API 为空。填充样式节点根本没有写出。变量和样式字段使用了顺序编号，而 `figma-materials-native-2026-10-08.fig` 里 Figma Desktop 126 使用的编号是 `NodeType.VARIABLE = 28`、`VARIABLE_SET = 31`、`VariableResolvedDataType.COLOR = 4`、`Paint.colorVar = 21`、`NodeChange.styleType = 163`、`inheritFillStyleID = 158`、`variableSetModes = 312`、`key = 319`。

## 修复

变量集合和变量都挂在文档根上，键为 40 位小写十六进制，并写入版本、排序和可发布标记。颜色变量保留每个模式的颜色。本地填充、描边、效果和文字样式写成带 `styleType` 的文档子节点，图层用 `inheritFillStyleID` 等字段绑定。无法表示的变量范围和 Sketch 共享圆角会拒绝导出。

## 本机结果

`LIBRARY_PATH=/usr/lib/gcc/x86_64-linux-gnu/13`，`CARGO_BUILD_JOBS=1`。

```bash
cargo test --manifest-path design-studio/Cargo.toml --locked -p futureox-design-kernel \
  --lib local_variables_and_styles_use_figma_desktop_field_ids -- --test-threads=1
cargo test --manifest-path design-studio/Cargo.toml --locked -p futureox-design-kernel \
  --test fig_local_assets_export --test fig_interop_contract --test grid_fig_export_prototype -- --test-threads=1
```

Orbit 样本通过：一个集合 Orbit palette、变量 Orbit/Accent、Day `#14ACC3`、Night `#B99AF0`、矩形 `colorVar`、主组件上的填充样式 Orbit/Violet surface。再导入后集合、两个模式、变量绑定和样式引用仍在。字段编号测试与既有 FIG 导出测试通过。

## 未运行

- 官方 Figma Desktop 导入、模式切换和 Save Local Copy：**NOT_RUN**。本机没有 macOS 客户端，不能报官方帧时间或像素。
- Electron 菜单点击：**NOT_RUN**。本机没有 bun、wasm32 目标或 Electron。菜单「导出 Figma（原生 .fig）」调用的是同一套 `export_fig` / `export_fig_json`，这次只在原生测试里执行了这条路径。
- GitHub Actions：提交含 `[skip ci]`，未启用。
