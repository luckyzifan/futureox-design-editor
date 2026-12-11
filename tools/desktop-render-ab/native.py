"""Stage a private, counter-instrumented copy of the native desktop targets."""
from pathlib import Path
import os
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / '.local' / 'ab' / 'native'
if OUT.exists():
    raise SystemExit('Use a fresh staging directory')
OUT.mkdir(parents=True)


def replace(path, original, changed):
    file = OUT / 'design-studio/crates' / path
    source = file.read_text(encoding='utf-8')
    if source.count(original) != 1:
        raise ValueError(f'Unexpected probe site in {path}')
    file.write_text(source.replace(original, changed), encoding='utf-8')


# The actual app uses the normal checked-out WASM, not this native-only tree.
for name in ('.cargo', 'vendor', 'design-studio/crates', 'frontend/design-client/public/fonts',
             'frontend/design-desktop/assets/branding'):
    shutil.copytree(ROOT / name, OUT / name)
for name in ('design-studio/Cargo.toml', 'design-studio/Cargo.lock', 'rust-toolchain.toml',
             'frontend/design-desktop/src/preparation-methods-v1.ts'):
    dest = OUT / name
    dest.parent.mkdir(exist_ok=True, parents=True)
    shutil.copy2(ROOT / name, dest)

replace('design-color/src/scanline_parallel.rs', 'const MIN_ROWS: u32 = 32;', '''
// Only in the staging copy. Count decisions, never rows, keys or payloads.
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
pub static BATCHES: AtomicUsize = AtomicUsize::new(0);
pub static SERIAL: AtomicUsize = AtomicUsize::new(0);
pub static ELIGIBLE: AtomicUsize = AtomicUsize::new(0);
pub static SUPPRESSED: AtomicUsize = AtomicUsize::new(0);
thread_local! { pub static IN_BATCH: Cell<bool> = const { Cell::new(false) }; }
const MIN_ROWS: u32 = 32;''')
replace('design-color/src/scanline_parallel.rs', '    if FORCE_SERIAL.with(|flag| flag.get()) {', '''
    if rows >= MIN_ROWS && pixels >= MIN_PIXELS && IN_BATCH.with(Cell::get) {
        ELIGIBLE.fetch_add(1, Relaxed);
        if FORCE_SERIAL.with(Cell::get) { SUPPRESSED.fetch_add(1, Relaxed); }
    }
    if FORCE_SERIAL.with(|flag| flag.get()) {''')
replace('design-kernel/src/tiled_renderer.rs', '        let serial_bands =\n', '''
        use crate::scanline_parallel as probe;
        if worker_count > 1 { probe::BATCHES.fetch_add(1, Ordering::Relaxed); }
        let serial_bands =
''')
replace('design-kernel/src/tiled_renderer.rs', '                    let _bands = serial_bands.then', '''
                    if worker_count > 1 { probe::IN_BATCH.with(|slot| slot.set(true)); }
                    if serial_bands { probe::SERIAL.fetch_add(1, Ordering::Relaxed); }
                    let _bands = serial_bands.then''')
replace('design-kernel/src/bin/design-prepare.rs', '        let pack = metadata', '''
        if matches!(request.method.as_str(), "render_cpu_frame" | "render_linear") {
            use futureox_design_color::scanline_parallel as probe;
            use std::sync::atomic::Ordering::Relaxed;
            let counts = [probe::BATCHES.swap(0, Relaxed), probe::SERIAL.swap(0, Relaxed),
                probe::ELIGIBLE.swap(0, Relaxed), probe::SUPPRESSED.swap(0, Relaxed)];
            eprintln!("FUTUREOX_AB_CPU {} {} {} {} {} {}", counts[0], counts[1], counts[2], counts[3],
                usize::from(metadata["cpuFrameMode"] == "tiled-exact-aligned"),
                usize::from(request.method == "render_linear"));
        }
        let pack = metadata''')
profile = sys.argv[1] if len(sys.argv) > 1 else 'desktop-dev'
if profile not in ('desktop-dev', 'release'):
    raise SystemExit('Expected desktop-dev or release')
args = ['cargo', 'build', '--locked', '--profile', profile]
for package, binary in [('kernel', 'design-prepare'), ('desktop-backend', 'futureox-design-desktop-backend')]:
    args.extend(['-p', 'futureox-design-' + package, '--bin', binary])
env = dict(os.environ, CARGO_TARGET_DIR=str(ROOT/'design-studio/target'))
subprocess.run(args, cwd=OUT / 'design-studio', env=env, check=True)
(OUT / 'profile').write_text(profile, encoding='utf-8')
