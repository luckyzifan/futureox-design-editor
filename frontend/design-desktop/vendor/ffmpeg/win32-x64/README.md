Windows x64 FFmpeg. This directory commits only the source record.

`source.json` pins the upstream archive (version 9.1 essentials build), its
byte length, SHA256, and GPL license. Fetch and verify it with:

    node frontend/design-desktop/scripts/ffmpeg-fetch.mjs --download

The script downloads through `HTTPS_PROXY` when set, verifies archive length
and SHA256, and checks the extracted `ffmpeg.exe` architecture and digest.
The essentials archive supplies the entire GPLv3 text in `LICENSE.txt`.
Only when its digest matches `gplv3Sha256` can it also supply the required
`COPYING.GPLv3` notice. The script writes `fetched.json`
with the observed digests. `ffmpeg.exe` and `fetched.json` are git-ignored. The
strict release check requires `LICENSE.txt`, `COPYING.GPLv3`, and the committed
`source.json` to accompany the binary. Set `FUTUREOX_RELEASE_PACKAGING=1` or
`FUTUREOX_FFMPEG_REQUIRED=1` to make a Windows build fail instead of warning
when the binary is absent.
