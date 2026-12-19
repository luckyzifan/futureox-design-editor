# macOS editor window frame check

Use this development check on a Mac with Screen Recording permission, the
repository's hydrated 117.sketch fixture, installed client dependencies and an
already packaged desktop preview. Set `EDITOR` to its executable in Contents/MacOS.

```sh
run_dir=$(mktemp -d)
swiftc -parse-as-library -O tools/canvas-frame-meter/WindowFrames.swift -o "$run_dir/meter"
node tools/canvas-frame-meter/measure.mjs "$run_dir/meter" "$EDITOR" "$run_dir/run.json"
```

The test opens an isolated profile and requires hardware WebGPU, a ready GPU
presentation and nonempty compositor pixels. It drives Space-drag and Ctrl-wheel
through Chromium input events. Each trace contains 240 inputs paced at 120 Hz,
reversing halfway. A trial must move the camera and restore the full original
compositor RGBA digest. A separate idle control rejects unstable windows.

The Swift helper restricts ScreenCaptureKit to the single large window belonging
to the launched PID. It samples a 96 by 54 grid inside the center third of that
window, with the cursor excluded. At least 24 points must have an RGB absolute
difference sum of 9 or greater from the previous captured frame. The JSON
contains timing samples, counts and test fingerprints. No screen images are saved.

Report changing-window FPS as the number of qualifying frames divided by the
measured interval, alongside captured FPS and application requestAnimationFrame
cadence. ScreenCaptureKit can undersample a variable-refresh display. Its
[display time](https://developer.apple.com/documentation/screencapturekit/scstreamframeinfo/displaytime)
does not measure physical panel scanout. Camera observations can reflect a held
backing and do not count worker submissions. Settle time includes input release
and polling until the desktop frame contract is ready. Run both orders, away
from builds and competing GPU jobs. Keep failed runs separate and investigate
any missing content or pixel mismatches before comparing performance.

Append `--sustained` for the longer comparison. Discard the two trials marked
`warmup`, one per gesture. Each of the next four trials drives four complete
round trips over eight seconds. Check the entire compositor digest both on
native readiness and 400 ms later, outside the measured gesture.

Run separately with `--check-pan-release` to hold up to two real presentation
messages during each drag and deliver them after pointer release. The check
requires a projected image with a delayed response, rejects a false ready
state, and checks the final pixels twice. This mode does not record FPS.
