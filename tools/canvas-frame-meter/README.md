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

## Additional documents

Use `--matrix` to run two 2-second warmups followed by two measured 4-second
segments per gesture. Use `--sustained` for the longer version. Supply a local
Sketch or FIG document and its pinned SHA-256 after the mode. For comparisons,
pass the control's `open.hash` as the last argument. The tool checks the file
digest before and after the run. It checks the opening pixels and the returned
frame independently of the camera motion.

```sh
node tools/canvas-frame-meter/measure.mjs "$run_dir/meter" "$EDITOR" "$run_dir/control.json" --matrix "$INPUT" "$INPUT_SHA256"
control=$(node -p 'require(process.argv[1]).open.hash' "$run_dir/control.json")
node tools/canvas-frame-meter/measure.mjs "$run_dir/meter" "$CANDIDATE" "$run_dir/candidate.json" --matrix "$INPUT" "$INPUT_SHA256" "$control"
```

External drawings may contain very few black pixels. Check non-white pixels
and visible edges together for these files. The original dark-area check still
applies to 117.sketch. If a drawing lacks enough contrast or camera movement,
inspect it separately and report the failure. The projected live X coordinate
can demonstrate motion while a worker acknowledgement remains stationary.
The window samples still determine the observed change rate.
