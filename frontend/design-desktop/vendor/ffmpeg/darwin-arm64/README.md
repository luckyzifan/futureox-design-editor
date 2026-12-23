macOS Apple silicon FFmpeg. This directory does not contain a binary.

Expected layout when vendored:

- `darwin-arm64/ffmpeg` (Mach-O arm64, no `.exe`)
- `darwin-arm64/LICENSE.txt`
- `darwin-arm64/COPYING.GPLv3`
- `darwin-arm64/source.json`

`build.mjs` copies the binary and notices to `dist/bin` when present and
validates both the Mach-O format and arm64 architecture. Until then, a macOS
package has no `Resources/bin/ffmpeg` and motion export stays unavailable.
