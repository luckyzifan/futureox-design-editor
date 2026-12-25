# Windows 字体注册表目录：避免宿主重复查询 · 2026-12-19

## 范围

基线：`origin/main` `edafa9229`。目标：Windows 字体 fallback 目录发现。

`frontend/design-desktop/src/font-fallbacks.mjs` 默认的 Windows
`platformFontFallbackSpec()` 会对 `HKLM` / `HKCU` 的 Fonts 注册表键各启动一次
同步 `reg.exe query` 子进程（每键上限 1500 ms，整包 `maxBuffer` 2 MiB），
缓存只在单个 Node 模块实例内生效。该模块同时被主进程
`native-render.mjs` 和 preparation worker 顶层 `preparation-worker.mjs` 引用；
两个 realm 各自执行一次，因此一次启动最多产生 4 个同步子进程，阻塞主线程或
worker 的事件循环。

Rust 字体目录早已通过 Win32 API（`winreg` 读取同样的 HKLM/HKCU Fonts 键）
发现这些根目录：`install_platform_fallbacks_json` 在调用
`local_sources::index(&dirs)` 前会追加 `system_roots()`，并保留已有的
目录去重与 8 目录上限。宿主 JS 再查一次注册表既重复，又引入子进程。

## 改动

- 删除 `font-fallbacks.mjs` 的 `execFileSync` 导入、Windows Fonts 注册表键常量及
  `readLiveWindowsRegistryFontValues()`。默认 Windows spec 只提供由环境变量
  推导出的受信任标准目录（`WINDIR\Fonts`、`USERPROFILE/LOCALAPPDATA` 下的
  per-user Fonts）；活注册表目录继续由 Rust `system_roots()` 读取并去重。
- 保留显式 `registryValues` / `readRegistry` 注入接口和
  `windowsRegistryFontDirectories` 的边界/上限逻辑，供测试和未来的宿主显式
  数据路径使用；没有删掉解析函数，也不改变任何目录/字体的准入规则。
- `frontend/design-desktop/test/font-fallbacks.test.mjs`：
  - 默认 Windows spec 不传 `registryValues` 也能生成标准目录；
  - 源码形状断言该模块不再导入/启动子进程，也不再有旧的注册表查询缓存；
  - 显式 `registryValues` 仍会经同一个有界规范化器合并。

## 行为边界

- 目录选择、`WINDOWS_FAMILIES` 顺序、script fallback 顺序、`MAX_FALLBACK_DIRS=8`
  与 Windows 原生 fallback 的最终字体字节/face 选择均未改。
- 对安装到 Windows 注册表自定义目录的字体，Rust `system_roots()` 仍会补入
  其目录；正常 Windows 环境至少提供 `WINDIR` 才会生成 host spec，此条件与
  之前一致。
- 未触碰文档/节点输入、权限策略或字体资源输出；宿主仍然只能给受信任目录与
  家族列表，内核限制读取大小、数量与目录深度。

## 验证

macOS arm64 / Node 24.12.0，基线 `edafa9229`：

```sh
node --test frontend/design-desktop/test/font-fallbacks.test.mjs
node --test frontend/design-desktop/test/font-fallbacks.test.mjs \
  frontend/design-desktop/test/native-render-frame.test.mjs \
  frontend/design-desktop/test/native-render-shm.test.mjs
node scripts/check-repo-contracts.mjs
node scripts/check-ratchets.mjs
```

- `font-fallbacks.test.mjs`：6 passed。
- 与 native-render frame/shm 一并运行：25 passed。
- 仓库契约 0 violations，15 个 ratchets held，文件行预算满足。

未运行 Windows 实机、Windows registry 集成/e2e、Electron 主进程或 preparation
worker 真实启动计时。因此准确的范围是“删除每 realm 两次同步子进程查询和重复
注册表解析”；没有给出启动毫秒收益。相关官方文档：
[reg query](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/reg-query)、
[RegEnumValue](https://learn.microsoft.com/en-us/windows/win32/api/winreg/nf-winreg-regenumvaluew)。
