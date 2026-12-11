# 跨语言性能与渲染精度验证

基线为 `306aebb022c0cd77d67704c163cef5ceb2fc6c18`。基线和候选均使用默认渲染策略，只有明确标注的实验单独开启。主分支的产品代码无需依赖这些脚本。

## 变更和边界

1. **构建与分帧**。将 [准备方法表](../../frontend/design-desktop/src/preparation-methods-v1.ts) 和 [FIG 备用缩略图](../../frontend/design-desktop/assets/branding/futureox-desgin-32.png) 纳入 [WASM 输入指纹](../../design-studio/scripts/build-web.py)。各自变化时，基线错误复用了同一键，候选改变了键。准备请求按含换行的 68 MiB 限额发送，恰好 71,303,168 字节的正文从一条超限行变成 68 个合法分块。前后各 1 字节的对照通过。SQLite 通道仍按正文计算 64 MiB。
2. **桌面响应**。[Sidecar](../../frontend/design-desktop/src/sidecar.mjs) 依据校验完成后的总长度选择解码线程。SQLite Worker 接管分块拼接、整包 JSON 解析和文档序列化。继续在主线程检查独立的分块信封、偏移和字节预算。等待解码时对 stdout 施加背压，同次读取的后续回执保持顺序。失败不能发布后续成功消息。
3. **原生传输**。后端和准备进程共用 [runtime 接收器](../../design-studio/crates/design-runtime/src/document_transport.rs)。借用 JSON 字段，直接解码进目标缓冲区，复用已存在的 C SIMD 规范 Base64 校验。保留每个进程的独立行上限、分块顺序、填充位和按到达量分配的约束。
4. **编辑快照**。在已认证且不可变的变换链上复用键顺序，保留普通对象、自有属性和冻结语义。相同的活动预览只有在当前编辑器、源快照和全部矩阵逐项吻合时才能复用。提交后回执失效。新变换仍需浅复制节点表，成本随节点数增长。负零和组件引用所有者保守地回到正常求解。
5. **GPU 与 CPU**。`VITE_DESIGN_SPARSE_VERTEX_UPLOAD=1` 仅允许显示路径在相同大小的顶点缓冲区上尝试分段写入。比较 IEEE 位模式，最多 8 段，过密或过碎时使用原单段写入。失败后丢弃镜像。读回、HDR 和软件参考不启用。`CORE_TILE_SERIAL_SCANLINES=1` 在多个原生瓦片工作线程已并行时，限制每个瓦片内的额外扫描线线程。两项都默认关闭。取消检查、采样、着色器和内存预算保持原样。
6. **格式与渲染模块**。[ZIP32 目录预检](../../design-studio/crates/design-kernel/src/interop/archive_io.rs) 由枚举与解压共用，继续拒绝超预算、伪造长度、重复路径和符号链接。FIG 改写只读取一次压缩包，原生导入直接移动已解压的图片缓冲区。将[后续图层的绘制依赖计算](../../frontend/design-client/src/kernel/gpu/suffix-demand.ts)移出渲染器，保留原导出接口。

## 复测方式

在候选仓库根目录运行。需要与仓库匹配的客户端和桌面依赖、Rust 工具链和 wasm-bindgen。两个 Python 对照脚本从 Git 中读取基线源码，浅克隆需包含基线提交。所有文档负载均为合成输入。测试脚本不接受远程文档、执行策略或权限参数。

### 前后对照

`BASE` 指向已检出基线的本地仓库根目录，须有前端依赖。按 A、B、B、A 顺序成对运行，第一组预热丢弃。每行 measurements 的第一个对象是基线，第二个是候选。姿态每档 16 次，响应每档 6 次，时间为中位数。

```sh
node tools/architecture-probes/paired.mjs "$BASE" pose
node tools/architecture-probes/paired.mjs "$BASE" transport
python3 tools/architecture-probes/inputs.py
node tools/architecture-probes/bench.mjs framing
python3 tools/architecture-probes/scanners.py
python3 tools/architecture-probes/fig-images.py
```

- `publishMs` 在姿态测试中是调用变换生产函数的时间，`repeatMs` 是同一活动预览重复到达的时间。两者都不包括 React、GPU 或整次手势。
- 在响应测试中，`finalMs` 是最后一条已分帧数据交给 Sidecar 到调用返回的时间。`publishMs` 是已经得到回复后获取文档字符串的时间。`finalToPublishedMs` 覆盖从最后一条数据交给 Sidecar 到字符串可用的全部等待，包含 Worker 往返。它不含前序分块、读取磁盘或数据库查询。两侧都检查相同的 SHA-256。
- `scanners.py` 比较校验函数，不包含解码或文件 I/O。`fig-images.py` 比较 ZIP 解压之后的 8 份 512 KiB 图片移交，检查实际地址和内容。两者均丢弃预热后各取 12 个批次的中位数。

### 浮点、PNG、设备和并行验证

在基线和候选中分别用 `python3 design-studio/scripts/build-web.py --profile desktop-dev --if-stale` 构建对应内核。保持相同 profile、标准 SIMD 和工具链。

```sh
node tools/architecture-probes/precision.mjs \
  "$BASE/frontend/design-client/src/generated/design-kernel" \
  frontend/design-client/src/generated/design-kernel
node tools/architecture-probes/bench.mjs geometry
frontend/design-desktop/node_modules/.bin/electron tools/architecture-probes/electron-geometry.cjs
cargo run --offline --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml \
  -p futureox-design-color --example nested_bands
```

- WASM 两个独立实例直接比较 36 组非空输出。三档缩放下覆盖解析、Figma 和软件光栅的 RGBA 和 PNG，以及带超白值的线性浮点、Display-P3 和 Rec.2100 PQ PNG。要求每个字节一致。
- Electron 探针使用临时本地配置和实际 WebGPU 设备。比较 4 MiB 顶点缓冲区的首尾变更，验证画面在编辑后确实改变，再对照两种上传方式的结果。它使用独立的双三角形场景，不代表完整编辑器交互验收。
- CPU 探针使用四个并行的 512 × 512 合成瓦片，比较内层扫描线调度开、关两种方式，逐个比较浮点通道的位模式。它不包含解析、布局或设备呈现。

## 正确性门槛

不要用单个微基准推广实验开关。除仓库契约和相关单测外，变更默认显示路径前还要按[拖拽帧预算门禁](../../docs/verification/DRAG_FRAME_BUDGET_GATES.zh-CN.md)检查真实窗口的帧间隔、松手收敛及像素哈希。跨平台收益需要分别测试。
