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
The auxiliary `anyChangeMs` timestamps record even single-channel changes on
the sampled grid. Use them to distinguish weak motion from a stationary grid.
They never contribute to the changing-window FPS or override a failed gate.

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

## Paired local acceptance

For a desktop-dev run set `FUTUREOX_METER_DEV=1` and pass this checkout's
Electron executable as `EDITOR`. The runner verifies the current build before
launch. Leave the variable unset for a packaged executable. Use the same mode,
fixture, machine, display settings and sampling grid for both builds.

```sh
node tools/canvas-frame-meter/compare.mjs base-1.json candidate-1.json base-2.json candidate-2.json
```

Run the second pair in the opposite launch order. Keep the baseline first
in each argument pair. Compare files separately. The check fails on a different
opening or returned canvas, an incompatible capture, a drop in changing-window
rate over 3%, a p95 gap increase over 2 ms, additional gaps over 250 ms, or a
median first-change or settle delay increase over 16.67 ms. These are local
triage thresholds. Gaps over 50 ms also fail when they recur in at least
two gestures and both the count and the number of affected gestures increase.
Inspect any isolated long interval separately.
First change includes the capture handshake. It cannot establish input-to-photon
latency. Use the sustained modes to investigate borderline results.

In a separate run set `FUTUREOX_METER_SUBMITS=1` for a build that supports
developer diagnostics. Use `--matrix` or `--sustained`. Only complete, in-gesture
counter windows contribute to rates. The input latency field is the median of
nonempty window p95 histogram bounds for input to worker submission. Missing
correlations report null. The collector holds at most 180 records. Never mix
these observations with normal timing pairs.

## Metal motion verification on macOS

The following native checks require a development build implementing the
experimental shared-motion staging canvases and the native host contract
under review in [#7380](https://github.com/luckyzifan/futureox-design-editor/pull/7380).
A normal checkout can use the independent window meter and Chromium display
feedback without an addon. The instrumentation does not enable any shipping
render flags.

Keep experimental presentation off for a control build. For an opt-in
desktop-dev build set `VITE_DESIGN_SHARED_MOTION=1` in the trusted build
environment. Build the macOS addon from the very same source tree with
`cargo build --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-desktop-napi`
and stage the resulting dylib as a regular local `.node` file. For the
isolated measurement process set `FUTUREOX_METER_DEV=1` and pass the absolute
path in `FUTUREOX_METER_NATIVE_ADDON`. The meter enables the native host and
shared-texture transport only in that child. Keep the normal sample grid,
gesture counts, pixel checks and comparison thresholds.

The auxiliary surface becomes eligible after the exact display is ready
and the producer has finished an idle capture. When comparing steady motion,
use the same pre-gesture quiet interval in both builds and report it.
For example, set `FUTUREOX_METER_QUIET_MS=8000` on both sides. This
development-only wait defaults to zero and is excluded from open time. Measure
cold start separately. Failures to prepare a surface should remain visible
in the report. A cached surface alone does not prove that it was displayed.

- `nativeMotion` records pending, cached and rejected transitions.
- `camera.motion.visibleSamples` counts UI samples with an attached visible
  preview and matching chrome ownership. `changingSamples` requires different
  transforms on consecutive visible samples. These counts measure path use.
  Continue to use ScreenCaptureKit changes to report window motion.
- Each gesture checks the visibility of mounted titles on the first visible
  preview sample. Selections, guides, measurements and unsupported overlays
  retain the regular presenter. Release must restore the exact canvas.
- An opt-in trial fails on a rejected preview, a hidden title, a preview
  surviving release or missing visible motion. Preserve the JSON written
  for a failed trial for diagnosis and exclude it from accepted results.

When investigating zoom handoff, compare the **visible UI samples / total UI
samples** ratio from the same gesture profile. Count the first sample for
each trial as well as its recorded intervals. Report the moving transform
count separately. Motion coverage is not an FPS metric.

The idle producer reserves a wide image with a pan margin. It may sample
up to 11/8 of the anchor density on each axis. If there is sufficient
headroom, a second centered crop supplies higher zooms. Its dimensions
are 1.5 times the device viewport and its density is 2.4 times the
anchor. The crop first becomes eligible at 1.6 times the anchor zoom. After a crop loses coverage, the producer can wait for additional overlap before re-entering it.
The magnification limit for either image is 1.25 times the source density.
An off-center gesture must still fit entirely inside the chosen image.
Both surfaces stay within 8,388,608 pixels each and their total RGBA
storage, including 256-byte row padding, must fit the 64 MiB pool.
This is a surface budget, not an estimate of process or driver memory.

Compare each staged image to the full RGBA render for the same physical
camera before timing. Check that the projected image is never visible
alongside another native image. The subset of visible UI samples using
the sharper level is recorded in `camera.motion.detailSamples`.
During preparation there can be two distinct scene compilations for the
two cameras. Reprojection itself must not submit a new native frame.
A missing or unverified crop cannot displace the verified wide image.

Record concurrent compiler and swap activity. Pair runs in opposite orders
and keep long gestures, release probes and worker diagnostics separate.
A busy Mac can still provide useful timing data. Report that load with
the result and keep any repeats separate from the original samples.

### macOS display feedback and Metal handoff

For a paired run, set `FUTUREOX_METER_PRESENTATION=1` on **both** invocations.
The isolated target uses a short, in-memory Chromium trace around each gesture.
The meter retains at most 4,096 numeric samples per series. It measures display
link ticks, Viz draw and swap, Core Animation commits, and unique Chromium
display feedback timestamps. Multiple callbacks sharing a timestamp count once
toward cadence. Draw duration is a CPU span. The callbacks cannot establish
whether every scanout contained different artwork. Continue to check the
independent window change series and final pixels. Match tracing settings
across sides. An incomplete trace or missing feedback fails the comparison.
Window-only measurements remain available with tracing off.

The Swift meter accepts `FUTUREOX_METER_DISPLAY_CLOCK=1` to clock a single
window from its containing display using a window inclusion filter. The test
window must fit fully on one display. The default uses an independent window.
Use the same stream mode on both sides and inspect the actual capture rate.

In a **separate** diagnostic run with the native addon, set
`FUTUREOX_METER_STAGES=1`. This enables host diagnostics and GPU timestamps,
which can add synchronization. The two staging canvases report only bounded
durations in milliseconds and fixed failure classes. Compile is the initial
scene. Crops are part of encode. GPU spans are optional device timestamps
through the last draw/copy of each part, summed only for a complete set.
Present includes IOSurface preparation, blit and its completion wait.
Transfer includes import and sending the texture. Arrival and IPC reply
are relative to the same renderer request and can overlap. Paint is the
renderer draw call. These fields must not be summed. Timed diagnostic runs
are excluded from the A/B command.
