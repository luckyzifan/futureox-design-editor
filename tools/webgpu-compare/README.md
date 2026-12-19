# WebGPU blur comparison

This optional development target tests the same WGSL that the native wgpu
device loads. It builds separately from the editor. The desktop app ships
neither Dawn binaries nor the reference buffers.

Use a [Dawn release](https://github.com/google/dawn/releases) matching the
machine and the C++ headers shipped with that build. The tested macOS arm64
SDK was v20261217.201829. Verify the release archive digest before unpacking.
CMake locates the [Dawn package](https://dawn.googlesource.com/dawn/+/refs/heads/main/docs/quickstart-cmake.md)
via the prefix containing lib/cmake/Dawn.

From the repository root, with Bun dependencies and Electron installed, run

```sh
cmake -S tools/webgpu-compare -B .local/dawn-compare -DCMAKE_BUILD_TYPE=Release -DCMAKE_PREFIX_PATH="$DAWN_PREFIX"
cmake --build .local/dawn-compare --config Release
frontend/design-desktop/node_modules/.bin/electron tools/webgpu-compare/electron.cjs .local/dawn-compare/compare-blur design-studio/crates/design-gpu-packet/shaders/slide-blur.wgsl
```

On Windows use the Release/compare-blur.exe path for multi-config generators
and electron.cmd. The native target requires a hardware Metal adapter on macOS,
D3D12 on Windows or Vulkan on Linux. A missing adapter is a failed check.
The Electron sandbox stays enabled. A hardware session with a display is required.

For native-only checks invoke compare-blur with the shader path and a new
output directory. It writes deterministic CPU fixtures there. The combined
runner uses a temporary directory and removes it on exit.

The 509 × 387 input exercises partial workgroups and padded rows. The 32
cases cover both axes, transparent and clamped boundaries, and radii on
both sides of the 24 and 56 cutoffs. Native compares every non-padding
byte with the CPU result. Electron compares a digest of the same unpadded
bytes. After one warm-up, each lane records nine dispatch-to-map samples
per case, including queueing, copy and synchronization. P95 here is the
largest of nine samples. The output describes this isolated compute and
readback workload. It cannot measure physical presentation or editor FPS.
