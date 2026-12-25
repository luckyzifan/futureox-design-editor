Windows ARM64 FFmpeg. This directory does not contain a binary or a pinned
archive record.

Vendor a verified GPL-licensed PE ARM64 build here:

- `win32-arm64/ffmpeg.exe` (PE arm64)
- `win32-arm64/LICENSE.txt`
- `win32-arm64/COPYING.GPLv3`
- `win32-arm64/source.json` with `"triple": "win32-arm64"` and pinned archive
  metadata (URL, byte length, SHA256, GPL license)

`ffmpeg-fetch.mjs --arch=arm64 --download` can fetch into this directory only
when such a source record is pinned; it never borrows the win32-x64 archive.
`build.mjs` validates the PE format and arm64 architecture when present.
`FUTUREOX_RELEASE_PACKAGING=1` warns and packages without FFmpeg until those
files exist; set `FUTUREOX_FFMPEG_REQUIRED=1` to fail closed on Windows ARM64.
