Linux AArch64 FFmpeg. This directory does not contain a binary.

Build from the same pinned tarballs recorded in `../linux-x64/source.json`
using an AArch64 toolchain, then vendor the binary and complete Linux
notice/source set here:

- `linux-arm64/ffmpeg` (ELF arm64, no `.exe`)
- `linux-arm64/LICENSE.txt`
- `linux-arm64/BUILD.txt`
- `linux-arm64/rebuild.sh`
- `linux-arm64/COPYING.GPLv2`
- `linux-arm64/COPYING.GPLv3`
- `linux-arm64/COPYING.LGPLv2.1`
- `linux-arm64/COPYING.LGPLv3`
- `linux-arm64/x264-COPYING`
- `linux-arm64/libvpx-LICENSE`
- `linux-arm64/source.json`
- `linux-arm64/sources/` (the pinned FFmpeg, libvpx, and x264 tarballs)

`build.mjs` validates the ELF format and arm64 architecture when present.
Strict `FUTUREOX_FFMPEG_REQUIRED=1` packaging requires it.
