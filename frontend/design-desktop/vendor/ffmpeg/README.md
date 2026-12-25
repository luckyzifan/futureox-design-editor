# Bundled FFmpeg

Futureox Design encodes motion previews by spawning this binary. Chromium's
`libffmpeg` inside Electron is a decode library and is not used.

The packager copies `dist/bin` with `extraResource`, so `ffmpeg` (or
`ffmpeg.exe`) lands at `Resources/bin/ffmpeg` (macOS:
`Contents/Resources/bin/ffmpeg`) outside `app.asar`. `asarUnpack` is
unnecessary while the binary stays an extra resource.

`scripts/ffmpeg-bundle.mjs` copies the target triple into `dist/bin` during
`build.mjs` and validates the executable format and CPU architecture for that
triple. A vendored binary must be accompanied by the notices listed for its
platform in `ffmpegNoticeManifest` (Linux source builds: the complete source and
notice set; Windows/macOS vendored binaries: `LICENSE.txt`, `COPYING.GPLv3` and
`source.json`). Missing binaries warn for optional triples and fail closed when
`requiresBundledFfmpeg` requires one (Linux x64 always; Windows x64 under
`FUTUREOX_RELEASE_PACKAGING=1`; any platform with `FUTUREOX_FFMPEG_REQUIRED=1`).

| Triple | Packaged name | Delivery chain |
| --- | --- | --- |
| `linux-x64` | `ffmpeg` | Required. Committed GPL-3.0-or-later build from the tarballs in `linux-x64/sources/`. `rebuild.sh` is the build; `BUILD.txt` records the toolchain and configuration. libx264 and libvpx are static; glibc and libz stay dynamic. |
| `linux-arm64` | `ffmpeg` | Not committed. Build with the same `linux-x64` source recipe on an AArch64 Linux host (or cross toolchain), then place the binary plus the full Linux notice/source layout in `linux-arm64/`. Strict `FUTUREOX_FFMPEG_REQUIRED=1` packaging requires it; otherwise motion export is unavailable there. |
| `darwin-arm64` | `ffmpeg` | Not committed and no pinned archive. Vendor a verified local GPL build at `darwin-arm64/ffmpeg` with `LICENSE.txt`, `COPYING.GPLv3` and `source.json`. Dev builds may use Homebrew or `FUTUREOX_FFMPEG_PATH`; packaged apps never fall back to `PATH`. |
| `darwin-x64` | `ffmpeg` | Not committed and no pinned archive. Vendor a verified local GPL build at `darwin-x64/ffmpeg` with `LICENSE.txt`, `COPYING.GPLv3` and `source.json`. |
| `win32-x64` | `ffmpeg.exe` | Not committed. `win32-x64/source.json` pins the gyan.dev essentials archive URL, byte length, and SHA256; `node scripts/ffmpeg-fetch.mjs --download` verifies the archive and extracted PE x64 binary, writes `ffmpeg.exe`, `LICENSE.txt`, `COPYING.GPLv3` and `fetched.json`. Windows release packaging sets `FUTUREOX_RELEASE_PACKAGING=1` and runs this fetch before building. |
| `win32-arm64` | `ffmpeg.exe` | Not committed and no pinned archive. Vendor a verified local PE ARM64 GPL build at `win32-arm64/ffmpeg.exe` with `LICENSE.txt`, `COPYING.GPLv3` and a `source.json` that declares `"triple": "win32-arm64"`; `ffmpeg-fetch.mjs --arch=arm64 --download` can then fetch it without ever borrowing the x64 archive. `FUTUREOX_RELEASE_PACKAGING=1` keeps it optional and warns, while `FUTUREOX_FFMPEG_REQUIRED=1` fails closed until it exists. |

On Windows the binary stays out of the repository: run
`node frontend/design-desktop/scripts/ffmpeg-fetch.mjs --download` (HTTPS proxy via
`HTTPS_PROXY`) before packaging, or set `FUTUREOX_FFMPEG_REQUIRED=1` to make the
build fail when it is missing instead of warning. `build.mjs` verifies the
digest in `source.json` (`exeSha256` or `sha256`, when recorded) before copying.

Dev builds prefer `dist/bin/ffmpeg`. A `PATH` lookup is only a fallback when
that file is missing and the app is not packaged. A packaged app never uses
`PATH`.

The Rust entry is `futureox_design_kernel::ffmpeg_encode::encode_png_sequence`.
Electron resolves the path and the desktop sidecar method `video.encode`
passes it through. The renderer never receives a filesystem path.
