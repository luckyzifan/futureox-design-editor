# 原生平台字体匹配、精确渐变场与十六进制颜色 LUT

日期：2026-12-19。宿主：macOS arm64（Apple M2 Pro），Rust 1.99.1、Zig 0.16.0、Swift 6.2.3。以下计时只代表 `desktop-dev` profile 的单函数 CPU 探针，不代表 Electron、GPU 或真实帧时；Windows / Linux / Android / iOS 未在本机实机运行。

## 目标与边界

保持纯本地桌面客户端定位、文档与宿主根目录隔离、精确导出 / 读回 / HDR / 软件参考路径不变。所有新增原生接口只接受固定宿主路径或已编译的字体名；返回路径必须落在 `standard_system_font_roots()` 规范化根目录内，并继续经过现有 OpenType `name` 表与面名称验证。任何平台 API 不可用、返回替代字体、路径越界或名称不匹配时都回退到现有的有界目录 / `name` 表扫描。

## 实现内容

### 原生字体匹配与移动 / 桌面边界

- **macOS / iOS CoreText**：新增 `futureox_macos_match_system_font`，通过 [`CTFontCreateWithName`](https://developer.apple.com/documentation/coretext/ctfontcreatewithname(_:_:_:)) 解析字体，校验实际 PostScript / family / full name（ASCII 紧凑化后精确相等，拒绝系统 fallback 替代字体），再读取 [`kCTFontURLAttribute`](https://developer.apple.com/documentation/coretext/kctfonturlattribute) 与 [`CTFontCopyAttribute`](https://developer.apple.com/documentation/coretext/ctfontcopyattribute(_:_:)) 的文件 URL。
- **Windows DirectWrite**：新增 `IDWriteFactory3::GetSystemFontSet` + [`IDWriteFontSet::GetMatchingFonts`](https://learn.microsoft.com/en-us/windows/win32/api/dwrite_3/nf-dwrite_3-idwritefontset-getmatchingfonts(dwrite_font_propertyconst_uint32_idwritefontset)) 直接按 PostScript / full name 过滤，使用 `IDWriteFontFaceReference::CreateFontFace` 创建面；路径通过 [`IDWriteFontFile::GetLoader`](https://learn.microsoft.com/en-us/windows/win32/api/dwrite/nf-dwrite-idwritefontfile-getloader) 查询 `IDWriteLocalFontFileLoader` 并调用 [`GetFilePathFromKey`](https://learn.microsoft.com/en-us/windows/win32/api/dwrite/nf-dwrite-idwritelocalfontfileloader-getfilepathfromkey) 获得。Win10 以前的系统保留原 family / informational-string 扫描。缓存字体项时同时缓存 `GetGlyphCount()`，避免每次提取轮廓重复查询。
- **Linux fontconfig**：在既有 `android_font_ndk.c` 的可移植编译单元和 Rust 包装中新增 `futureox_linux_match_system_font`，运行期用 `dlopen("libfontconfig.so.1")` 解析 [`FcInit`](https://www.freedesktop.org/software/fontconfig/fontconfig-devel/fcinit.html)、[`FcPatternCreate`](https://www.freedesktop.org/software/fontconfig/fontconfig-devel/fcpatterncreate.html)、[`FcConfigSubstitute`](https://www.freedesktop.org/software/fontconfig/fontconfig-devel/fcconfigsubstitute.html)、[`FcDefaultSubstitute`](https://www.freedesktop.org/software/fontconfig/fontconfig-devel/fcdefaultsubstitute.html)、[`FcFontMatch`](https://www.freedesktop.org/software/fontconfig/fontconfig-devel/fcfontmatch.html) 等官方 API；无链接期依赖，CSS 字重映射到 fontconfig 权重，返回 `FC_FILE` 与 `FC_INDEX`。
- **Android NDK**：修复文档审计指出的样本截断问题。`android_match_system_font` 使用 `unicode-segmentation` 以完整扩展字符簇截断到 32 个 UTF-16 单元，不再切开代理对、组合附加符或 ZWJ emoji；新 C ABI `futureox_android_match_system_font_run` 返回 NDK [`AFontMatcher_match`](https://developer.android.com/ndk/reference/group/font) 的 `runLengthOut`（有界校验并夹在样本长度内）。旧文件 / 索引包装保持兼容。`standard_system_font_roots()` 增加 Android 固定根目录（`/system/fonts` 等）。
- **桌面字体索引**：`local_sources::system()` 在主文件名 stem 未命中时才调用平台匹配；路径规范化后必须位于固定根目录内，并且读取到的 OpenType `name` 表必须包含请求的紧凑名称，否则忽略并回退现有 `name_table_candidates` 扫描。私有目录或显式目录索引保持原扫描契约。目录扫描改用 `DirEntry::file_type()` 并在规范化前跳过非字体普通文件，减少不必要的 stat / `realpath`。
- **CoreText / DirectWrite 轮廓缓存**：缓存每个命中的 `glyph_count`，轮廓提取不再每次调用 `CTFontGetGlyphCount` / `IDWriteFontFace::GetGlyphCount`；其余轮廓命令、单位和前进宽度语义不变。

### 精确渐变参数场

`figma_gradient::field_with_raster`（以及 `field`）在已验证的正对角线性渐变域内预计算每列 `u`、每行 `v` 与 512 相位抖动索引：

- 保留原始 f64 仿射运算顺序：先算非零的 `m[0] * px`，再加零系数的 `m[2] * py`（±0），最后加平移；因非零项加 ±0 不改变位型，可按列缓存。非对角系数不为零、样本仿射项为零 / 非有限或超预算时直接回退原逐像素路径。
- 8 个方向复用原始 `(u + v) * 0.5`、`1 - u` 等 f32 表达式；输出仍是 `[t, noise, 0, 0]`，不缓存颜色，不改变 GPU / 导出调用方。
- 新增逐位对拍测试覆盖 8 个 45° 倍数方向、多组尺寸 / 正对角矩阵（含抵消平移）/ 采样相位 / 负坐标 / 大坐标 / 两种栅格模式。

### 十六进制颜色精确 LUT

`ColorSettings::parse_straight` 与 `unmanaged_straight` 对 `#RRGGBB` 使用 256 项静态表：

- `srgb8_linear_lut` 用原 `srgb_decode(f64::from(byte as f32 / 255.)) as f32` 表达式生成；`srgb8_encoded_lut` 保存原 `byte as f32 / 255.` 值。表项与原通用 `parse -> to_working -> as f32` 管线逐位一致。
- 仅在 `!uses_encoded_p3()` 且文档空间为 `Srgb` / `LinearSrgb` 时走线性 / 编码快速路径；encoded-P3、广色域和 `color(...)` 表达式保持原路径。
- 全部 256 字节值逐位对拍，并保留非法长度 / 非法字符的原错误行为。

## 本机实际验证

- `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-native-accel --lib`：47 passed（新增 Android 截断测试、macOS CoreText 实机路径匹配与拒绝缺失字体测试；原 45 项保留通过）。
- `cargo test --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-color --lib color::`：15 passed（含新增十六进制逐位对拍）。
- `cargo test --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib figma_gradient::`：2 passed（含新增位型对拍）。
- `cargo test --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib font::local_sources`、`font::font_tests::tests::renamed_source_face...`、`font::font_tests::tests::name_table_reader...`：现有改名 / 名称表测试全部通过。
- `node scripts/verify-native-accel-cross.mjs --require-zig --json`：`ok=true`，89 项通过，0 跳过（host C/C++、CoreText、Swift 类型检查、macOS / Linux / Windows GNU 双架构 C/C++/汇编交叉编译，包含修改后的 `android_font_ndk.c`、`coretext_outline.c`、`dwrite_outline.cpp`）。
- 额外手工编译：`zig cc -target x86_64-linux-gnu -D__ANDROID__ ... android_font_ndk.c` 覆盖 Android 分支语法（无真实 Android NDK sysroot）；`cc ... coretext_outline.c` 与 `zig c++ -target aarch64-windows-gnu ... dwrite_outline.cpp` 在 `-Wall -Wextra -Werror` 下通过。
- 微基准探针（仅本机 `desktop-dev` CPU，单函数重复，不构成端到端帧时）：4096 个随机 `#RRGGBB` × 20 次，`parse -> to_working` 7.93 ms → `parse_straight` 1.78 ms（约 4.45×）；1024×768 稠密渐变场 × 20 次，0° 231.83 ms → 106.01 ms（约 2.19×），45° 170.26 ms → 111.01 ms（约 1.53×）。临时探针已移除。

## 未运行范围

- 未在 Windows、Linux、Android 真机或 iOS 真机运行平台字体匹配；仅有 Zig 目标文件交叉编译、宿主 macOS CoreText 实际测试及纯函数 / 字节测试。
- 未在真实 Electron、GPU / WebGPU / WebGL 或导出端验证性能变化；渐变场输出保持逐位一致，未改着色器或 GPU 路径。
- 未启用 C# 绑定（本机无 `dotnet`，仓库也没有 C# 宿主）；Android / iOS 的字体匹配尚未接入移动 FFI 会话入口。

## 已评估但暂缓的候选

- **DirectWrite `IDWriteFontFallback` / `IDWriteFontFallbackBuilder` 脚本回退**：输出依赖宿主语言与系统配置，会改变 fallback 面选择；当前只做精确名称到文件路径的加速，回退选择继续由现有确定性链决定。
- **CoreText `CTFontCreateForString` / 字体描述符枚举扩展系统 fallback**：属于行为变更，需独立验收字体替代差异。
- **GPU 线性渐变的一维 `t` 与着色器内 512 抖动取模**：可减少上传字段，但涉及 `vector.glsl`（与开放 PR 重叠）和着色器浮点顺序验收，未纳入本 PR。
- **`phase_field` 四相构建的可分离线性快速路径**：需要证明四个采样相位与残差编码逐位一致，复杂度高，暂缓。
- **`ColorControls` 接入 C++ `color_matrix_pixels_3x3` SIMD**：需保留 3×4 bias 项、alpha=0 像素不改写和现有 `pixel_simd.cpp` 归属（开放 PR 重叠），暂缓。
- **移动 FFI 暴露字体匹配与 `runLength`**：Android / iOS 原生绑定应在此之前用真实 NDK / Xcode SDK 构建，并设计不依赖 JNI `byte[]` 的不可变路径 / 运行长度结构；当前先修复底层解析器与 C ABI。
- **C# P/Invoke 绑定**：没有 C# 宿主与工具链验证，避免提交未经编译的绑定。
- **字体 `name` 表反向索引与跨文档缓存**：系统索引首次未命中已优先走平台匹配；私有 / 显式目录仍保留有界扫描与每字体 `OnceLock` 缓存。
- **Linux fontconfig 路径缓存与自定义目录**：自定义目录索引保持原 `index(dirs)` 扫描；仅进程级系统索引启用原生匹配，避免改变测试 / 主机显式目录语义。
