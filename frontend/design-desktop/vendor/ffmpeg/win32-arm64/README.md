Windows ARM64 FFmpeg. This directory does not contain a binary or a pinned
archive record.

Vendor a verified GPL-licensed PE ARM64 build here:

- `win32-arm64/ffmpeg.exe` (PE arm64)
- `win32-arm64/LICENSE.txt`
- `win32-arm64/COPYING.GPLv3`
- `win32-arm64/source.json`

`build.mjs` validates the PE format and arm64 architecture when present.
`FUTUREOX_RELEASE_PACKAGING=1` and `FUTUREOX_FFMPEG_REQUIRED=1` fail closed for
Windows ARM64 packaging until those files exist.
