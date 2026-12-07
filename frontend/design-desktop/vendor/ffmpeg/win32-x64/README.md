Windows x64 FFmpeg. This directory commits only the source record.

`source.json` pins the upstream archive (version 9.1 essentials build), its
byte length, SHA256, and GPL license. Fetch and verify it with:

    node frontend/design-desktop/scripts/ffmpeg-fetch.mjs --download

The script downloads through `HTTPS_PROXY` when set, refuses an archive whose
length or SHA256 differs from the record, extracts `bin/ffmpeg.exe`, and writes
`fetched.json` with the observed digests. `ffmpeg.exe` and `fetched.json` are
git-ignored. Set `FUTUREOX_FFMPEG_REQUIRED=1` to make a Windows build fail
instead of warning when the binary is absent.
