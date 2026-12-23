macOS Intel FFmpeg. This directory does not contain a binary.

Expected layout when vendored:

- `darwin-x64/ffmpeg` (Mach-O x64, no `.exe`)
- `darwin-x64/LICENSE.txt`
- `darwin-x64/COPYING.GPLv3`
- `darwin-x64/source.json`

`build.mjs` copies the binary and notices to `dist/bin` when present and
validates both the Mach-O format and x64 architecture. Until then, a macOS
package has no `Resources/bin/ffmpeg` and motion export stays unavailable.
