#!/usr/bin/env python3
"""Build the production kernel with standard wasm simd128.

Relaxed SIMD stays disabled. `--no-simd` builds the portable scalar module.
Release builds enable fat LTO and modern Binaryen (`wasm-opt -O3` with
explicit reference-types, multivalue, bulk-memory and simd flags when
Binaryen >= MIN_BINARYEN_VERSION is installed; pass `--no-wasm-opt` to skip).
Older Binaryen releases rewrite the wasm-bindgen externref table and are
rejected before they can run.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shlex
import shutil
import subprocess
import sys
import tempfile

# Binaryen 108 rewrote the wasm-bindgen externref table so the optimized
# module failed to instantiate. Release 120+ handles externref tables
# correctly when reference types stay explicitly enabled.
MIN_BINARYEN_VERSION = 120

ROOT = Path(__file__).resolve().parents[2]
# Windows executables carry .exe; the fallback path below is used when the tool
# is not on PATH, so it has to name the real file on this host.
EXE = '.exe' if os.name == 'nt' else ''
GENERATED_ARTIFACTS = (
    'design_kernel.js',
    'design_kernel.d.ts',
    'design_kernel_bg.wasm.d.ts',
    'design_kernel_bg.wasm',
)
STAMP_NAME = '.build-stamp.json'
KERNEL_INPUT_FILES = (
    'design-studio/Cargo.toml',
    'design-studio/Cargo.lock',
    'design-studio/crates/design-foundation/Cargo.toml',
    'design-studio/crates/design-noise/Cargo.toml',
    'design-studio/crates/design-noise/build.rs',
    'design-studio/crates/design-geometry/Cargo.toml',
    'design-studio/crates/design-color/Cargo.toml',
    'design-studio/crates/design-raster/Cargo.toml',
    'design-studio/crates/design-native-accel/Cargo.toml',
    'design-studio/crates/design-native-accel/build.rs',
    'design-studio/crates/design-runtime/Cargo.toml',
    'design-studio/crates/design-formats/Cargo.toml',
    'design-studio/crates/design-gpu-packet/Cargo.toml',
    'design-studio/crates/design-text/Cargo.toml',
    'design-studio/crates/design-model/Cargo.toml',
    'design-studio/crates/design-kernel/Cargo.toml',
    'design-studio/crates/design-kernel/build.rs',
    # Inputs outside Cargo's source tree read by build.rs and fig/export.rs.
    'frontend/design-desktop/src/preparation-methods-v1.ts',
    'frontend/design-desktop/assets/branding/futureox-desgin-32.png',
    # Fonts embedded with include_bytes! by abeezee_font.rs and pdf_import.rs.
    'frontend/design-client/public/fonts/abeezee/ABeeZee-Italic.ttf',
    'frontend/design-client/public/fonts/abeezee/ABeeZee-Regular.ttf',
    'frontend/design-client/public/fonts/inter/Inter-Regular.ttf',
    'design-studio/scripts/build-web.py',
    'rust-toolchain.toml',
    '.cargo/config.toml',
    'vendor/moxcms/Cargo.toml',
    'vendor/flo_curves/Cargo.toml',
    'vendor/ttf-parser/Cargo.toml',
)
KERNEL_INPUT_DIRS = (
    'design-studio/crates/design-foundation/src',
    'design-studio/crates/design-noise/src',
    'design-studio/crates/design-geometry/src',
    'design-studio/crates/design-color/src',
    'design-studio/crates/design-raster/src',
    'design-studio/crates/design-native-accel/src',
    # Native-only C/C++ is not read by cargo's wasm32 build. Its build.rs,
    # manifest, Rust fallback and build config remain fingerprinted.
    'design-studio/crates/design-runtime/src',
    'design-studio/crates/design-formats/src',
    'design-studio/crates/design-gpu-packet/src',
    'design-studio/crates/design-text/src',
    'design-studio/crates/design-model/src',
    'design-studio/crates/design-kernel/src',
    'design-studio/crates/design-gpu-packet/shaders',
    'vendor/moxcms/src',
    'vendor/flo_curves/src',
    'vendor/ttf-parser/src',
)
# Rust files under KERNEL_INPUT_DIRS that only compile on the other side of a
# target cfg (or a descendant of such a module). They are absent from the
# wasm32 `cargo check` dep-info, so their edits cannot change the WASM kernel.
# Keep the files that declare these modules fingerprinted; list leaf files
# only. Build scripts stay fingerprinted; test-only modules and binaries are
# filtered separately by `_is_test_or_binary_source`.
KERNEL_INPUT_EXCLUDES = (
    # design-color/src/blend.rs gates this with any(test,
    # all(feature = "fast-rgba8", target_os = "macos", target_arch = "aarch64")).
    'design-studio/crates/design-color/src/rgba8_rows.rs',
    # design-text/src/lib.rs uses not(target_arch = "wasm32").
    'design-studio/crates/design-text/src/local_sources.rs',
    'design-studio/crates/design-text/src/local_sources/matching.rs',
    # design-kernel/src/font.rs uses target_os = "macos".
    'design-studio/crates/design-kernel/src/font/macos_outlines.rs',
    # design-kernel/src/lib.rs uses not(target_arch = "wasm32").
    'design-studio/crates/design-kernel/src/font_splash.rs',
    # design-kernel/src/interop/convert.rs uses not(target_arch = "wasm32").
    'design-studio/crates/design-kernel/src/interop/source_size.rs',
    # design-kernel/src/paint.rs uses not(target_arch = "wasm32").
    'design-studio/crates/design-kernel/src/paint/rotated_window.rs',
    # design-kernel/src/preparation.rs uses not(target_arch = "wasm32").
    'design-studio/crates/design-kernel/src/preparation/source_hit.rs',
    'design-studio/crates/design-kernel/src/preparation/source_snapshot.rs',
    # design-kernel/src/lib.rs uses not(target_arch = "wasm32").
    'design-studio/crates/design-kernel/src/prepare_bin/mod.rs',
    # design-kernel/src/renderer.rs uses not(target_arch = "wasm32").
    'design-studio/crates/design-kernel/src/renderer/source_bands.rs',
    # design-kernel/src/lib.rs uses not(target_arch = "wasm32").
    'design-studio/crates/design-kernel/src/scene_demand.rs',
    'design-studio/crates/design-kernel/src/scene_store.rs',
    # scene_store.rs (itself not(target_arch = "wasm32")) declares these.
    'design-studio/crates/design-kernel/src/scene_store/archive.rs',
    'design-studio/crates/design-kernel/src/scene_store/archive_envelope.rs',
    'design-studio/crates/design-kernel/src/scene_store/dense.rs',
    'design-studio/crates/design-kernel/src/scene_store/node_json.rs',
    'design-studio/crates/design-kernel/src/scene_store/record_node.rs',
    'design-studio/crates/design-kernel/src/scene_store/render_metadata.rs',
    # design-model/src/lib.rs uses not(target_arch = "wasm32").
    'design-studio/crates/design-model/src/source_bitmap_pixels.rs',
    'design-studio/crates/design-kernel/src/source_compile.rs',
    # source_compile.rs (itself not(target_arch = "wasm32")) declares this
    # for feature = "mapped-source-snapshot".
    'design-studio/crates/design-kernel/src/source_compile/lazy.rs',
    'design-studio/crates/design-kernel/src/text_drag_profile.rs',
    # design-native-accel/src/lib.rs uses not(target_arch = "wasm32").
    'design-studio/crates/design-native-accel/src/cpu_features.rs',
    # design-noise/src/lib.rs uses not(target_arch = "wasm32").
    'design-studio/crates/design-noise/src/lut_resource.rs',
    # design-runtime/src/lib.rs uses not(target_arch = "wasm32"); ffmpeg_encode
    # adds feature = "video-export".
    'design-studio/crates/design-runtime/src/document_transport.rs',
    'design-studio/crates/design-runtime/src/ffmpeg_encode.rs',
    'design-studio/crates/design-runtime/src/worker_pool.rs',
)


def _uleb(data, offset):
    value = 0
    for shift in range(0, 35, 7):
        if offset >= len(data):
            raise ValueError('Truncated WebAssembly section length')
        byte = data[offset]
        offset += 1
        if shift == 28 and byte > 15:
            raise ValueError('Invalid WebAssembly u32 length')
        value |= (byte & 127) << shift
        if byte < 128:
            return value, offset
    raise ValueError('Invalid WebAssembly section length')


def strip_names(data):
    """Remove only the optional name section; code/data/exports stay byte exact."""
    if data[:8] != b'\0asm\1\0\0\0':
        raise ValueError('Invalid WebAssembly header')
    output = bytearray(data[:8])
    offset = 8
    while offset < len(data):
        start = offset
        kind = data[offset]
        length, payload = _uleb(data, offset + 1)
        end = payload + length
        if end > len(data):
            raise ValueError('Truncated WebAssembly section')
        name = None
        if kind == 0:
            size, text = _uleb(data, payload)
            if text + size > end:
                raise ValueError('Invalid WebAssembly custom section')
            name = data[text:text + size]
        if name != b'name':
            output.extend(data[start:end])
        offset = end
    return bytes(output)


def build_environment(simd, source=None):
    env = dict(os.environ if source is None else source)
    if simd:
        flags = (env['CARGO_ENCODED_RUSTFLAGS'].split('\x1f')
                 if env.get('CARGO_ENCODED_RUSTFLAGS') else shlex.split(env.get('RUSTFLAGS', '')))
        flags += ['-C', 'target-feature=+simd128']
        env['CARGO_ENCODED_RUSTFLAGS'] = '\x1f'.join(flags)
        env.pop('RUSTFLAGS', None)
    return env


def _tool(variable, name, fallback=None):
    value = os.environ.get(variable) or shutil.which(name) or fallback
    if not value or not Path(value).is_file():
        raise RuntimeError(f'{name} is required; configure {variable} with its executable path')
    return str(value)


def _atomic_write(path, data):
    if path.is_file() and path.stat().st_size == len(data) and path.read_bytes() == data:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=path.name + '.', delete=False) as stream:
        temporary = Path(stream.name)
        stream.write(data)
    try:
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def reject_unisolated_experiment(args):
    """Minimal-core builds may not overwrite the full desktop kernel."""
    if getattr(args, 'minimal_core', False) and args.output_dir is None:
        raise ValueError('minimal-core Web builds require --output-dir so full desktop interop bindings stay intact')


def _optional_modern_optimizer(fallback=None):
    """Return an installed Binaryen >= MIN_BINARYEN_VERSION executable, or None."""
    value = os.environ.get('WASM_OPT') or shutil.which('wasm-opt') or fallback
    if not value or not Path(value).is_file():
        return None
    try:
        if optimizer_version(str(value)) >= MIN_BINARYEN_VERSION:
            return str(value)
    except (OSError, RuntimeError, subprocess.CalledProcessError):
        return None
    return None


def resolve_wasm_opt(args, optimizer_fallback=None):
    """Resolve explicit `--wasm-opt`/`--no-wasm-opt` or auto-enable for release
    when modern Binaryen (>= MIN_BINARYEN_VERSION) is available."""
    mode = getattr(args, 'wasm_opt', None)
    if mode is True:
        return True, _tool('WASM_OPT', 'wasm-opt', optimizer_fallback)
    if mode is False:
        return False, None
    if getattr(args, 'profile', 'release') == 'release':
        found = _optional_modern_optimizer(optimizer_fallback)
        if found:
            return True, found
    return False, None


def optimizer_version(optimizer):
    """Read the Binaryen release number from `wasm-opt --version`."""
    result = subprocess.run([optimizer, '--version'], check=True, capture_output=True, text=True)
    match = re.search(r'version\s+(\d+)', result.stdout)
    if not match:
        raise RuntimeError('Cannot parse wasm-opt version; Binaryen >= '
                           f'{MIN_BINARYEN_VERSION} is required for wasm-opt experiments')
    return int(match.group(1))


def optimizer_command(optimizer, wasm, optimized, simd, keep_names):
    """Modern Binaryen invocation that keeps the wasm-bindgen externref table
    intact: reference types, multivalue and bulk memory stay explicitly
    enabled, simd128 only when the module was built with it, and the name
    section survives optimization for --keep-names profiling."""
    version = optimizer_version(optimizer)
    if version < MIN_BINARYEN_VERSION:
        raise RuntimeError(
            f'wasm-opt version {version} is too old: Binaryen >= {MIN_BINARYEN_VERSION} is required '
            'because older releases rewrite the wasm-bindgen externref table and the optimized '
            'module fails to instantiate')
    command = [optimizer, str(wasm), '-O3',
               '--enable-reference-types', '--enable-multivalue', '--enable-bulk-memory',
               '-o', str(optimized)]
    if simd:
        command.append('--enable-simd')
    if keep_names:
        command.append('--debuginfo')
    return command


def _sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def _sha256_file(path):
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1 << 20), b''):
            digest.update(chunk)
    return digest.hexdigest()


def _is_test_or_binary_source(relative):
    """True for workspace Rust files that `cargo rustc --lib` on wasm32 never
    compiles: test-only modules and `src/bin` targets. Vendor sources stay
    fingerprinted because their helper modules are production code."""
    prefix = 'design-studio/crates/'
    if not relative.startswith(prefix):
        return False
    parts = relative[len(prefix):].split('/')
    if len(parts) < 3 or parts[1] != 'src':
        return False
    source = parts[2:]
    if source[0] == 'bin':
        return True
    name = source[-1]
    if name == 'tests.rs' or name.endswith('_tests.rs'):
        return True
    return any(part in ('tests', 'renderer_tests') for part in source[:-1])


def _kernel_input_paths(root):
    """Collect input files with scandir; symlinked files stay inputs, symlinked
    directories are not traversed (matching Path.rglob defaults)."""
    paths = []
    excluded = set(KERNEL_INPUT_EXCLUDES)
    for rel in KERNEL_INPUT_FILES:
        file_path = root / rel
        if file_path.is_file():
            paths.append((rel, file_path))
    for rel_dir in KERNEL_INPUT_DIRS:
        base = root / rel_dir
        if not base.is_dir():
            continue
        pending = [base]
        while pending:
            directory = pending.pop()
            with os.scandir(directory) as entries:
                for entry in entries:
                    if entry.is_dir(follow_symlinks=False):
                        pending.append(Path(entry.path))
                    elif entry.is_file():
                        file_path = Path(entry.path)
                        relative = file_path.relative_to(root).as_posix()
                        if relative in excluded or _is_test_or_binary_source(relative):
                            continue
                        # Only the native wgpu device includes this source. All
                        # shared and future shaders remain hashed by default.
                        if relative == 'design-studio/crates/design-gpu-packet/shaders/slide-blur.wgsl':
                            continue
                        paths.append((relative, file_path))
    paths.sort(key=lambda item: item[0])
    return paths


def _fastscan_binary():
    """Older auto-discovered scanners lack the WASM protocol. Require opt-in."""
    if os.environ.get('FUTUREOX_FASTSCAN') != '1':
        return None
    override = os.environ.get('FUTUREOX_FASTSCAN_BIN')
    if override:
        return override if os.path.isfile(override) and os.access(override, os.X_OK) else None
    exe = 'fastscan.exe' if os.name == 'nt' else 'fastscan'
    local = ROOT / 'tools/fastscan' / exe
    if local.is_file() and os.access(local, os.X_OK):
        return str(local)
    cache_root = os.environ.get('FUTUREOX_BUILD_CACHE_DIR')
    if cache_root == '0':
        return None
    base = Path(cache_root).expanduser() if cache_root else Path.home() / '.cache' / 'futureox-build'
    host = sys.platform
    arch = {'aarch64': 'arm64', 'arm64': 'arm64', 'x86_64': 'x64', 'amd64': 'x64'}.get(
        platform.machine().lower(), platform.machine().lower())
    cached = base / 'tools' / f'{host}-{arch}-{exe}'
    if cached.is_file() and os.access(cached, os.X_OK):
        return str(cached)
    return None


def _fastscan_fingerprint(root, options_text, files):
    binary = _fastscan_binary()
    if binary is None:
        return None
    request = json.dumps({'root': str(Path(root).resolve()), 'options': options_text, 'files': files}).encode('utf-8')
    try:
        completed = subprocess.run(
            [binary, '--wasm-fingerprint'],
            input=request,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
            timeout=120,
        )
    except OSError as error:
        raise RuntimeError(f'fastscan wasm-fingerprint failed to start: {error}') from error
    if completed.returncode != 0:
        detail = completed.stderr.decode('utf-8', 'replace').strip()
        raise RuntimeError(f'fastscan wasm-fingerprint exited {completed.returncode}'
                           + (f': {detail}' if detail else ''))
    try:
        digest = completed.stdout.decode('ascii', 'strict').strip()
    except UnicodeDecodeError as error:
        raise RuntimeError('fastscan wasm-fingerprint returned non-ASCII output') from error
    if len(digest) != 64 or any(char not in '0123456789abcdef' for char in digest):
        raise RuntimeError('fastscan wasm-fingerprint returned an invalid digest')
    return digest


def kernel_input_fingerprint(args, root=ROOT, *, wasm_opt_enabled=None):
    """Hash all Rust/vendor/config inputs and build options affecting the WASM kernel."""
    if wasm_opt_enabled is None:
        wasm_opt_enabled = bool(getattr(args, 'wasm_opt', False))
    options = {
        'profile': args.profile,
        'simd': bool(args.simd),
        'wasmOpt': bool(wasm_opt_enabled),
        'fatLto': args.profile == 'release',
        'keepNames': bool(args.keep_names),
        'minimalCore': bool(getattr(args, 'minimal_core', False)),
    }
    options_text = json.dumps(options, sort_keys=True)
    paths = _kernel_input_paths(root)
    fast = _fastscan_fingerprint(root, options_text, [rel for rel, _ in paths])
    if fast is not None:
        return fast
    digest = hashlib.sha256()
    digest.update(options_text.encode('utf-8'))
    digest.update(b'\0')
    for rel, file_path in paths:
        digest.update(rel.encode('utf-8'))
        digest.update(b'\0')
        digest.update(_sha256_file(file_path).encode('ascii'))
        digest.update(b'\n')
    return digest.hexdigest()


def _read_verified_artifacts(directory, expected_fingerprint):
    stamp_path = directory / STAMP_NAME
    if not stamp_path.is_file():
        return None
    try:
        stamp = json.loads(stamp_path.read_text('utf-8'))
    except (OSError, ValueError):
        return None
    if stamp.get('format') != 1 or stamp.get('inputSha256') != expected_fingerprint:
        return None
    expected_outputs = stamp.get('outputs')
    if not isinstance(expected_outputs, dict):
        return None
    contents = {}
    for name in GENERATED_ARTIFACTS:
        target = directory / name
        if not target.is_file():
            return None
        try:
            data = target.read_bytes()
        except OSError:
            # A concurrent build may prune this entry while it is being read.
            return None
        if _sha256_bytes(data) != expected_outputs.get(name):
            return None
        contents[name] = data
    return stamp, contents


def _can_reuse_existing(output, public, expected_fingerprint):
    stamp_path = output / STAMP_NAME
    if not stamp_path.is_file():
        return None
    try:
        stamp = json.loads(stamp_path.read_text('utf-8'))
    except (OSError, ValueError):
        return None
    if stamp.get('format') != 1 or stamp.get('inputSha256') != expected_fingerprint:
        return None
    expected_outputs = stamp.get('outputs')
    if not isinstance(expected_outputs, dict):
        return None
    for name in GENERATED_ARTIFACTS:
        target = output / name
        if not target.is_file() or _sha256_file(target) != expected_outputs.get(name):
            return None
    if public is not None:
        pub_wasm = public / 'design_kernel_bg.wasm'
        if not pub_wasm.is_file() or _sha256_file(pub_wasm) != expected_outputs.get('design_kernel_bg.wasm'):
            return None
    return stamp


def _shared_cache_slot(fingerprint, isolated_output):
    raw = os.environ.get('FUTUREOX_BUILD_CACHE_DIR')
    if raw == '0':
        return None
    if raw:
        return Path(raw).expanduser().resolve() / 'wasm' / fingerprint
    if isolated_output:
        return None
    return Path.home() / '.cache' / 'futureox-build' / 'wasm' / fingerprint


def _hydrate_from_shared_cache(slot, output, public, expected_fingerprint):
    if slot is None or not slot.is_dir():
        return None
    verified = _read_verified_artifacts(slot, expected_fingerprint)
    if verified is None:
        return None
    stamp, contents = verified
    for name, data in contents.items():
        _atomic_write(output / name, data)
    if public is not None:
        _atomic_write(public / 'design_kernel_bg.wasm', contents['design_kernel_bg.wasm'])
        for name in ['design_kernel.js', 'design_kernel.d.ts', 'design_kernel_bg.wasm.d.ts']:
            (public / name).unlink(missing_ok=True)
    _atomic_write(output / STAMP_NAME, (json.dumps(stamp, indent=2) + '\n').encode('utf-8'))
    _touch(slot / STAMP_NAME)
    return stamp


def _populate_shared_cache(slot, contents, stamp_bytes):
    """Store one build and return the entries pruned to keep the cache bounded."""
    if slot is None:
        return []
    try:
        for name, data in contents.items():
            _atomic_write(slot / name, data)
        _atomic_write(slot / STAMP_NAME, stamp_bytes)
        _touch(slot / STAMP_NAME)
        return _prune_shared_cache(slot.parent, shared_cache_entries())
    except OSError:
        return []


# Complete entries kept in the shared WASM cache (about 32 MB each).
SHARED_CACHE_ENTRIES = 24
_CACHE_ENTRY = re.compile(r'[0-9a-f]{64}')


def shared_cache_entries(source=None):
    """Bound on complete shared WASM cache entries; 0 keeps every entry."""
    raw = (os.environ if source is None else source).get('FUTUREOX_WASM_CACHE_ENTRIES')
    if raw is None:
        return SHARED_CACHE_ENTRIES
    if not raw.isdecimal():
        raise ValueError('FUTUREOX_WASM_CACHE_ENTRIES must be a non-negative integer')
    return int(raw)


def _touch(path):
    try:
        os.utime(path, None)
    except OSError:
        pass


def _prune_shared_cache(root, keep):
    """Delete the least recently used complete entries beyond `keep`. Only
    fingerprint-named directories that hold a stamp are candidates, so an entry
    another build is still writing is left alone; a build that loses its slot
    while hydrating verifies the bytes and falls back to compiling."""
    if keep <= 0 or not root.is_dir():
        return []
    entries = []
    for entry in root.iterdir():
        stamp = entry / STAMP_NAME
        if entry.is_dir() and _CACHE_ENTRY.fullmatch(entry.name) and stamp.is_file():
            entries.append((stamp.stat().st_mtime, entry))
    entries.sort(key=lambda item: item[0], reverse=True)
    removed = []
    for _, entry in entries[keep:]:
        shutil.rmtree(entry, ignore_errors=True)
        removed.append(entry.name)
    return removed


def build(args):
    reject_unisolated_experiment(args)
    isolated = args.output_dir is not None
    output = args.output_dir or ROOT / 'frontend/design-client/src/generated/design-kernel'
    public = None if isolated else ROOT / 'frontend/design-client/public/kernel'
    tools_bin = ROOT / '.local/design-tools/bin'
    optimizer_fallback = str(tools_bin / 'wasm-opt.exe') if os.name == 'nt' else None
    wasm_opt_enabled, optimizer = resolve_wasm_opt(args, optimizer_fallback)
    fingerprint = kernel_input_fingerprint(args, wasm_opt_enabled=wasm_opt_enabled) if getattr(args, 'if_stale', False) or not isolated else None
    cache_slot = _shared_cache_slot(fingerprint, isolated) if fingerprint else None
    if getattr(args, 'if_stale', False):
        reused = _can_reuse_existing(output, public, fingerprint)
        if reused is not None:
            return {
                'profile': args.profile,
                'simd': args.simd,
                'wasmOpt': bool(wasm_opt_enabled),
                'reused': True,
                'bytes': (output / 'design_kernel_bg.wasm').stat().st_size,
                'output': str(output),
            }
        hydrated = _hydrate_from_shared_cache(cache_slot, output, public, fingerprint)
        if hydrated is not None:
            return {
                'profile': args.profile,
                'simd': args.simd,
                'wasmOpt': bool(wasm_opt_enabled),
                'reused': True,
                'cacheHit': True,
                'bytes': (output / 'design_kernel_bg.wasm').stat().st_size,
                'output': str(output),
            }
    binder = _tool('WASM_BINDGEN', 'wasm-bindgen', str(tools_bin / f'wasm-bindgen{EXE}'))
    env = build_environment(args.simd)
    wasm_target_override = env.get('FUTUREOX_WASM_CARGO_TARGET_DIR', '').strip()
    if wasm_target_override:
        env['CARGO_TARGET_DIR'] = str(Path(wasm_target_override).expanduser().resolve())
    target = Path(env['CARGO_TARGET_DIR']).resolve() if env.get('CARGO_TARGET_DIR') else ROOT / 'design-studio/target'
    profile_dir = 'debug' if args.profile == 'dev' else args.profile
    # Preserve the WASM `target_features` custom section so wasm-bindgen keeps
    # `+simd128` metadata; strip_names() below removes only the optional `name` section.
    # Emit `cdylib` only for wasm32 so native builds never link an unused ~45 MiB dylib/dll.
    cargo_cmd = ['cargo', 'rustc', '--locked', '--profile', args.profile,
                 '--config', f'profile.{args.profile}.strip="none"',
                 '--crate-type=cdylib',
                 '--manifest-path', str(ROOT / 'design-studio/Cargo.toml'),
                 '-p', 'futureox-design-kernel', '--lib', '--target', 'wasm32-unknown-unknown']
    if args.profile == 'release':
        cargo_cmd.extend(['--config', 'profile.release.lto="fat"'])
    if getattr(args, 'minimal_core', False):
        cargo_cmd.append('--no-default-features')
    subprocess.run(cargo_cmd, check=True, env=env)
    with tempfile.TemporaryDirectory(prefix='design-kernel-bindings-') as directory:
        staged = Path(directory)
        subprocess.run([binder, str(target / 'wasm32-unknown-unknown' / profile_dir / 'futureox_design_kernel.wasm'),
                        '--target', 'web', '--out-dir', str(staged), '--out-name', 'design_kernel'], check=True)
        wasm = staged / 'design_kernel_bg.wasm'
        if optimizer:
            optimized = staged / 'optimized.wasm'
            command = optimizer_command(optimizer, wasm, optimized, args.simd, args.keep_names)
            subprocess.run(command, check=True)
            wasm.write_bytes(optimized.read_bytes())
        original_bytes = wasm.stat().st_size
        if not args.keep_names:
            wasm.write_bytes(strip_names(wasm.read_bytes()))
        contents = {name: (staged / name).read_bytes() for name in GENERATED_ARTIFACTS}
        for name, data in contents.items():
            _atomic_write(output / name, data)
        if public is not None:
            _atomic_write(public / 'design_kernel_bg.wasm', contents['design_kernel_bg.wasm'])
            for name in ['design_kernel.js', 'design_kernel.d.ts', 'design_kernel_bg.wasm.d.ts']:
                (public / name).unlink(missing_ok=True)
        if fingerprint is None:
            fingerprint = kernel_input_fingerprint(args, wasm_opt_enabled=wasm_opt_enabled)
        stamp = {
            'format': 1,
            'profile': args.profile,
            'simd': bool(args.simd),
            'inputSha256': fingerprint,
            'outputs': {name: _sha256_bytes(data) for name, data in contents.items()},
        }
        stamp_bytes = (json.dumps(stamp, indent=2) + '\n').encode('utf-8')
        _atomic_write(output / STAMP_NAME, stamp_bytes)
        pruned = _populate_shared_cache(_shared_cache_slot(fingerprint, isolated), contents, stamp_bytes)
        return {'profile': args.profile, 'simd': args.simd, 'wasmOpt': bool(optimizer),
                'reused': False, 'originalBytes': original_bytes, 'bytes': wasm.stat().st_size, 'output': str(output),
                **({'prunedCacheEntries': len(pruned)} if pruned else {})}


def argument_parser():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--profile', default='release')
    parser.add_argument('--output-dir', type=Path)
    parser.add_argument('--simd', action=argparse.BooleanOptionalAction, default=True,
                        help='Standard simd128 (default). --no-simd keeps the portable scalar module. Never enables relaxed-simd.')
    parser.add_argument('--wasm-opt', action=argparse.BooleanOptionalAction, default=None,
                        help=f'Run installed wasm-opt (Binaryen >= {MIN_BINARYEN_VERSION}) at -O3 with explicit '
                             'reference-types/multivalue/bulk-memory feature flags (auto-enabled on release when '
                             'Binaryen >= 120 is installed; pass --no-wasm-opt to skip)')
    parser.add_argument('--keep-names', action='store_true',
                        help='Retain function names for profiling (skips name stripping and keeps names through wasm-opt)')
    parser.add_argument('--minimal-core', action='store_true',
                        help='Build lightweight Web/Mobile-Web render core (--no-default-features, excluding PDF/Sketch-Plist/HEIC/video interop); requires --output-dir')
    parser.add_argument('--if-stale', action='store_true',
                        help='Skip cargo/wasm-bindgen when existing generated bindings match current Rust kernel inputs')
    return parser


def main():
    result = build(argument_parser().parse_args())
    print(f"Kernel built: {result}")


if __name__ == '__main__':
    main()
