Windows x64 FFmpeg. This directory commits only the source record.

`source.json` pins the upstream archive (version 9.1 essentials build), its
byte length, SHA256, and GPL license. Fetch and verify it with:

    node frontend/design-desktop/scripts/ffmpeg-fetch.mjs --download

The script downloads through `HTTPS_PROXY` when set, refuses an archive whose
length or SHA256 differs from the record, validates the extracted `ffmpeg.exe`
as PE x64, extracts `LICENSE.txt` and `COPYING.GPLv3`, and writes `fetched.json`
with the observed digests. `ffmpeg.exe` and `fetched.json` are git-ignored. The
strict release check requires `LICENSE.txt`, `COPYING.GPLv3`, and the committed
`source.json` to accompany the binary. Set `FUTUREOX_RELEASE_PACKAGING=1` or
`FUTUREOX_FFMPEG_REQUIRED=1` to make a Windows build fail instead of warning
when the binary is absent.
