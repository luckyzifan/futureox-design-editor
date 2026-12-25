import importlib.util
import json
import os
import shutil
import sys
from pathlib import Path
import unittest
import tempfile
import subprocess
from types import SimpleNamespace
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('build_web', Path(__file__).with_name('build-web.py'))
build_web = importlib.util.module_from_spec(spec)
spec.loader.exec_module(build_web)


def leb(value):
    out = bytearray()
    while True:
        byte = value & 127
        value >>= 7
        out.append(byte | (128 if value else 0))
        if not value:
            return bytes(out)


def section(kind, payload):
    return bytes([kind]) + leb(len(payload)) + payload


def custom(name, payload):
    return section(0, leb(len(name)) + name + payload)


class BuildWebTests(unittest.TestCase):
    def test_wasm_fingerprint_ignores_native_only_csrc_but_not_contract_inputs(self):
        args = build_web.argument_parser().parse_args([])
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            csrc = root / 'design-studio/crates/design-native-accel/csrc/pixel_simd.hpp'
            csrc.parent.mkdir(parents=True)
            csrc.write_text('native only', encoding='utf8')
            key = build_web.kernel_input_fingerprint(args, root)
            csrc.write_text('native only edit', encoding='utf8')
            self.assertEqual(key, build_web.kernel_input_fingerprint(args, root))
            for relative in (
                'design-studio/crates/design-native-accel/build.rs',
                'design-studio/crates/design-native-accel/Cargo.toml',
                'design-studio/crates/design-native-accel/src/pixel_simd.rs',
                'design-studio/Cargo.lock',
                '.cargo/config.toml',
                'rust-toolchain.toml',
            ):
                with self.subTest(relative=relative):
                    path = root / relative
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_bytes(b'original')
                    before = build_web.kernel_input_fingerprint(args, root)
                    path.write_bytes(b'edited')
                    self.assertNotEqual(before, build_web.kernel_input_fingerprint(args, root))
            toggled = build_web.argument_parser().parse_args(['--no-simd'])
            self.assertNotEqual(build_web.kernel_input_fingerprint(args, root),
                                build_web.kernel_input_fingerprint(toggled, root))

    def test_native_slide_shader_is_not_a_wasm_dependency(self):
        args = build_web.argument_parser().parse_args([])
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            shaders = root / 'design-studio/crates/design-gpu-packet/shaders'
            shaders.mkdir(parents=True)
            before = build_web.kernel_input_fingerprint(args, root)
            (shaders / 'slide-blur.wgsl').write_text('native', encoding='utf8')
            self.assertEqual(before, build_web.kernel_input_fingerprint(args, root))
            (shaders / 'new.wgsl').write_text('new', encoding='utf8')
            self.assertNotEqual(before, build_web.kernel_input_fingerprint(args, root))
        # If a WASM input starts referencing it, restore it to the fingerprint.
        for relative, path in build_web._kernel_input_paths(build_web.ROOT):
            if relative.endswith('.rs'):
                self.assertNotIn(b'slide-blur.wgsl', path.read_bytes(), relative)

    def test_external_and_gpu_packet_inputs_invalidate_the_reuse_key(self):
        args = build_web.argument_parser().parse_args([])
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for relative in ('frontend/design-desktop/src/preparation-methods-v1.ts',
                             'frontend/design-desktop/assets/branding/futureox-desgin-32.png',
                             'design-studio/crates/design-gpu-packet/Cargo.toml',
                             'design-studio/crates/design-gpu-packet/src/frame_wire.rs',
                             'design-studio/crates/design-gpu-packet/shaders/vector.wgsl',
                             'design-studio/crates/design-text/Cargo.toml',
                             'design-studio/crates/design-text/src/lib.rs',
                             'design-studio/crates/design-model/Cargo.toml',
                             'design-studio/crates/design-model/src/lib.rs'):
                with self.subTest(relative=relative):
                    path = root / relative
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_bytes(b'original')
                    key = build_web.kernel_input_fingerprint(args, root)
                    path.write_bytes(b'modified')
                    self.assertNotEqual(key, build_web.kernel_input_fingerprint(args, root))
                    path.write_bytes(b'original')
                    self.assertEqual(key, build_web.kernel_input_fingerprint(args, root))
                    path.unlink()
                    self.assertNotEqual(key, build_web.kernel_input_fingerprint(args, root))

    def test_embedded_fonts_invalidate_the_reuse_key_individually(self):
        args = build_web.argument_parser().parse_args([])
        fonts = (
            'frontend/design-client/public/fonts/abeezee/ABeeZee-Italic.ttf',
            'frontend/design-client/public/fonts/abeezee/ABeeZee-Regular.ttf',
            'frontend/design-client/public/fonts/inter/Inter-Regular.ttf',
        )
        for relative in fonts:
            self.assertIn(relative, build_web.KERNEL_INPUT_FILES)
            self.assertNotIn(relative, build_web.KERNEL_INPUT_EXCLUDES)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            empty = build_web.kernel_input_fingerprint(args, root)
            for relative in fonts:
                with self.subTest(relative=relative):
                    path = root / relative
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_bytes(b'original font')
                    original = build_web.kernel_input_fingerprint(args, root)
                    self.assertNotEqual(empty, original)
                    path.write_bytes(b'edited font')
                    self.assertNotEqual(original, build_web.kernel_input_fingerprint(args, root))
                    # A removed font cannot reuse the old WASM artifacts; the
                    # following cargo build then fails closed on include_bytes!.
                    path.unlink()
                    self.assertEqual(empty, build_web.kernel_input_fingerprint(args, root))
        # The real checkout must hash all three embedded fonts.
        hashed = {relative for relative, _ in build_web._kernel_input_paths(build_web.ROOT)}
        for relative in fonts:
            self.assertTrue((build_web.ROOT / relative).is_file(), relative)
            self.assertIn(relative, hashed)

    def test_native_only_rust_sources_are_excluded_from_the_wasm_fingerprint(self):
        args = build_web.argument_parser().parse_args([])
        excluded = build_web.KERNEL_INPUT_EXCLUDES
        self.assertEqual(len(excluded), len(set(excluded)))
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            before = build_web.kernel_input_fingerprint(args, root)
            for relative in excluded:
                with self.subTest(relative=relative):
                    path = root / relative
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_bytes(b'native-only source')
                    self.assertEqual(before, build_web.kernel_input_fingerprint(args, root))
                    path.write_bytes(b'edited native-only source')
                    self.assertEqual(before, build_web.kernel_input_fingerprint(args, root))
                    path.unlink()
        hashed = {relative for relative, _ in build_web._kernel_input_paths(build_web.ROOT)}
        for relative in excluded:
            with self.subTest(relative=relative):
                self.assertTrue(relative.endswith('.rs'))
                self.assertTrue((build_web.ROOT / relative).is_file())
                self.assertTrue(any(relative.startswith(directory + '/')
                                    for directory in build_web.KERNEL_INPUT_DIRS))
                self.assertNotIn(relative, hashed)
                self.assertNotIn(relative, build_web.KERNEL_INPUT_FILES)
        # Files that contain the cfg-gated `mod` declarations are WASM inputs.
        for relative in (
            'design-studio/crates/design-color/src/blend.rs',
            'design-studio/crates/design-kernel/src/font.rs',
            'design-studio/crates/design-kernel/src/interop/convert.rs',
            'design-studio/crates/design-kernel/src/lib.rs',
            'design-studio/crates/design-kernel/src/paint.rs',
            'design-studio/crates/design-kernel/src/preparation.rs',
            'design-studio/crates/design-kernel/src/renderer.rs',
            'design-studio/crates/design-native-accel/src/lib.rs',
            'design-studio/crates/design-noise/src/lib.rs',
            'design-studio/crates/design-runtime/src/lib.rs',
        ):
            with self.subTest(declarer=relative):
                self.assertIn(relative, hashed)

    def test_test_only_and_binary_sources_are_excluded_from_the_wasm_fingerprint(self):
        args = build_web.argument_parser().parse_args([])
        samples = (
            'design-studio/crates/design-kernel/src/renderer_tests/cpu_frame.rs',
            'design-studio/crates/design-kernel/src/font/tests/ending_truncation_tests.rs',
            'design-studio/crates/design-kernel/src/paint/tests.rs',
            'design-studio/crates/design-color/src/blend_prepared_tests.rs',
            'design-studio/crates/design-kernel/src/bin/render.rs',
        )
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            before = build_web.kernel_input_fingerprint(args, root)
            for relative in samples:
                with self.subTest(relative=relative):
                    path = root / relative
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_text('test-only source', encoding='utf8')
                    self.assertTrue(build_web._is_test_or_binary_source(relative))
                    self.assertEqual(before, build_web.kernel_input_fingerprint(args, root))
                    path.write_text('edited test-only source', encoding='utf8')
                    self.assertEqual(before, build_web.kernel_input_fingerprint(args, root))
            # Production sources in the same directories remain inputs.
            for relative in (
                'design-studio/crates/design-kernel/src/lib.rs',
                'design-studio/crates/design-kernel/src/renderer.rs',
            ):
                with self.subTest(relative=relative):
                    self.assertFalse(build_web._is_test_or_binary_source(relative))
            prod = root / 'design-studio/crates/design-kernel/src/renderer.rs'
            prod.write_text('production', encoding='utf8')
            self.assertNotEqual(before, build_web.kernel_input_fingerprint(args, root))
            # Vendor helper macros are production code even if their filename starts with test_.
            self.assertFalse(build_web._is_test_or_binary_source(
                'vendor/flo_curves/src/test_assert.rs'))
        hashed = {relative for relative, _ in build_web._kernel_input_paths(build_web.ROOT)}
        for relative in samples:
            self.assertTrue((build_web.ROOT / relative).is_file(), relative)
            self.assertNotIn(relative, hashed)
        for relative in (
            'design-studio/crates/design-kernel/src/lib.rs',
            'design-studio/crates/design-kernel/src/renderer.rs',
            'design-studio/crates/design-kernel/src/paint.rs',
            'vendor/flo_curves/src/test_assert.rs',
        ):
            self.assertIn(relative, hashed)

    def test_do_not_invoke_old_scanners_without_wasm_opt_in(self):
        with patch.dict(os.environ, {'FUTUREOX_FASTSCAN_BIN': sys.executable}):
            os.environ.pop('FUTUREOX_FASTSCAN', None)
            self.assertIsNone(build_web._fastscan_binary())
            os.environ['FUTUREOX_FASTSCAN'] = '0'
            self.assertIsNone(build_web._fastscan_binary())
            os.environ['FUTUREOX_FASTSCAN'] = '1'
            self.assertEqual(build_web._fastscan_binary(), sys.executable)

    def test_optional_fastscan_fingerprint_uses_request_and_fails_closed(self):
        if os.name == 'nt':
            self.skipTest('fake executable helper uses a POSIX shebang')
        args = build_web.argument_parser().parse_args([])
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / 'repo'
            source = root / 'design-studio/crates/design-foundation/src/lib.rs'
            source.parent.mkdir(parents=True)
            source.write_text('pub fn canonical() {}', encoding='utf8')
            capture = Path(directory) / 'request.json'
            fake = Path(directory) / 'fastscan'
            fake.write_text(
                f'#!{sys.executable}\n'
                'import json, pathlib, sys\n'
                f'pathlib.Path({str(capture)!r}).write_bytes(sys.stdin.buffer.read())\n'
                "print('a' * 64)\n",
                encoding='utf8')
            fake.chmod(0o755)
            with patch.dict(os.environ, {'FUTUREOX_FASTSCAN_BIN': str(fake), 'FUTUREOX_FASTSCAN': '1'}):
                self.assertEqual(build_web.kernel_input_fingerprint(args, root), 'a' * 64)
            request = json.loads(capture.read_text('utf8'))
            self.assertEqual(request['root'], str(root.resolve()))
            self.assertEqual(request['files'], ['design-studio/crates/design-foundation/src/lib.rs'])
            options = json.loads(request['options'])
            self.assertEqual(options['profile'], 'release')
            self.assertFalse(options['simd'] is None)
            with patch.dict(os.environ, {'FUTUREOX_FASTSCAN': '0'}):
                python_key = build_web.kernel_input_fingerprint(args, root)
            self.assertEqual(python_key, build_web.kernel_input_fingerprint(args, root))
            fake.write_text(
                f'#!{sys.executable}\n'
                'import sys\nsys.exit(7)\n', encoding='utf8')
            fake.chmod(0o755)
            with patch.dict(os.environ, {'FUTUREOX_FASTSCAN_BIN': str(fake), 'FUTUREOX_FASTSCAN': '1'}):
                with self.assertRaises(RuntimeError):
                    build_web.kernel_input_fingerprint(args, root)
            fake.write_text(
                f'#!{sys.executable}\n'
                "print('not-a-digest')\n", encoding='utf8')
            fake.chmod(0o755)
            with patch.dict(os.environ, {'FUTUREOX_FASTSCAN_BIN': str(fake), 'FUTUREOX_FASTSCAN': '1'}):
                with self.assertRaises(RuntimeError):
                    build_web.kernel_input_fingerprint(args, root)

    @unittest.skipUnless(shutil.which('go'), 'Go toolchain unavailable')
    def test_go_fastscan_wasm_fingerprint_matches_python_fallback(self):
        args = build_web.argument_parser().parse_args([])
        with tempfile.TemporaryDirectory() as directory:
            binary = Path(directory) / 'fastscan'
            subprocess.run(
                ['go', 'build', '-o', str(binary), '.'],
                cwd=str(build_web.ROOT / 'tools/fastscan'),
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            with patch.dict(os.environ, {'FUTUREOX_FASTSCAN': '0'}):
                expected = build_web.kernel_input_fingerprint(args)
            with patch.dict(os.environ, {'FUTUREOX_FASTSCAN': '1', 'FUTUREOX_FASTSCAN_BIN': str(binary)}):
                actual = build_web.kernel_input_fingerprint(args)
            self.assertEqual(actual, expected)

    def test_only_optional_names_removed(self):
        header = b'\0asm\1\0\0\0'
        kept = [section(1, b'\0'), section(7, b'\0'), custom(b'target_features', b'features'),
                custom(b'producers', b'compiler'), section(11, bytes(range(256)) * 3)]
        source = header + kept[0] + custom(b'name', b'function names' * 30) + b''.join(kept[1:])
        self.assertEqual(build_web.strip_names(source), header + b''.join(kept))
        self.assertEqual(build_web.strip_names(header + b''.join(kept)), header + b''.join(kept))

    def test_malformed_input_is_not_published(self):
        for source in [b'', b'\0asm\1\0\0\0\0', b'\0asm\1\0\0\0\0\5\6name',
                       b'\0asm\1\0\0\0\1\xff\xff\xff\xff\xff']:
            with self.assertRaises(ValueError):
                build_web.strip_names(source)

    def test_simd_keeps_existing_flags_and_never_enables_relaxed_math(self):
        source = {'RUSTFLAGS': '-C opt-level=3 --cfg \'name="a b"\''}
        env = build_web.build_environment(True, source)
        flags = env['CARGO_ENCODED_RUSTFLAGS'].split('\x1f')
        self.assertEqual(flags, ['-C', 'opt-level=3', '--cfg', 'name="a b"', '-C', 'target-feature=+simd128'])
        self.assertIn('RUSTFLAGS', source)
        self.assertNotIn('RUSTFLAGS', env)
        self.assertNotIn('relaxed-simd', env['CARGO_ENCODED_RUSTFLAGS'])
        self.assertEqual(build_web.build_environment(False, source), source)
        encoded = {'CARGO_ENCODED_RUSTFLAGS': '-C\x1fdebuginfo=0', 'RUSTFLAGS': 'ignored'}
        self.assertTrue(build_web.build_environment(True, encoded)['CARGO_ENCODED_RUSTFLAGS'].startswith('-C\x1fdebuginfo=0\x1f'))

    def test_wasm_opt_may_publish_when_modern_binaryen_is_available(self):
        for simd in (True, False):
            build_web.reject_unisolated_experiment(SimpleNamespace(simd=simd, wasm_opt=True, output_dir=None))
            with self.assertRaises(ValueError):
                build_web.reject_unisolated_experiment(SimpleNamespace(simd=simd, wasm_opt=False, minimal_core=True, output_dir=None))

    def test_simd128_may_publish_the_production_kernel(self):
        for simd in (True, False):
            build_web.reject_unisolated_experiment(SimpleNamespace(simd=simd, wasm_opt=False, output_dir=None))

    def test_production_parser_enables_simd128_and_auto_wasm_opt_without_relaxed_math(self):
        args = build_web.argument_parser().parse_args([])
        self.assertTrue(args.simd)
        self.assertIsNone(args.wasm_opt)
        no_opt = build_web.argument_parser().parse_args(['--no-wasm-opt'])
        self.assertFalse(no_opt.wasm_opt)
        force_opt = build_web.argument_parser().parse_args(['--wasm-opt'])
        self.assertTrue(force_opt.wasm_opt)
        scalar = build_web.argument_parser().parse_args(['--no-simd'])
        self.assertFalse(scalar.simd)
        explicit = build_web.argument_parser().parse_args(['--simd'])
        self.assertTrue(explicit.simd)

    def test_optimizer_failure_leaves_existing_output_untouched(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            (output / 'design_kernel_bg.wasm').write_bytes(b'previous')
            def run(command, **_):
                if command[0] == 'binder':
                    staged = Path(command[command.index('--out-dir') + 1])
                    (staged / 'design_kernel_bg.wasm').write_bytes(b'\0asm\1\0\0\0')
                elif command[0] == 'optimizer':
                    raise subprocess.CalledProcessError(1, command)
            args = SimpleNamespace(simd=False, wasm_opt=True, output_dir=output, profile='release', keep_names=False)
            with patch.object(build_web, '_tool', side_effect=['optimizer', 'binder']), patch.object(build_web.subprocess, 'run', side_effect=run):
                with self.assertRaises(subprocess.CalledProcessError):
                    build_web.build(args)
            self.assertEqual((output / 'design_kernel_bg.wasm').read_bytes(), b'previous')

    def _stage_bindings(self, staged, wasm):
        for name in ['design_kernel.js', 'design_kernel.d.ts', 'design_kernel_bg.wasm.d.ts']:
            (staged / name).write_text('binding')
        (staged / 'design_kernel_bg.wasm').write_bytes(wasm)

    def test_old_binaryen_is_rejected_before_optimization(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            (output / 'design_kernel_bg.wasm').write_bytes(b'previous')
            def run(command, **_):
                if command[0] == 'binder':
                    staged = Path(command[command.index('--out-dir') + 1])
                    self._stage_bindings(staged, b'\0asm\1\0\0\0')
                elif command[0] == 'optimizer':
                    self.assertIn('--version', command)
                    return subprocess.CompletedProcess(command, 0, stdout='wasm-opt version 108\n', stderr='')
            args = SimpleNamespace(simd=True, wasm_opt=True, output_dir=output, profile='release', keep_names=False)
            with patch.object(build_web, '_tool', side_effect=['optimizer', 'binder']), patch.object(build_web.subprocess, 'run', side_effect=run):
                with self.assertRaisesRegex(RuntimeError, 'externref'):
                    build_web.build(args)
            self.assertEqual((output / 'design_kernel_bg.wasm').read_bytes(), b'previous')

    def test_unparseable_binaryen_version_fails_closed(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            def run(command, **_):
                if command[0] == 'binder':
                    staged = Path(command[command.index('--out-dir') + 1])
                    self._stage_bindings(staged, b'\0asm\1\0\0\0')
                elif command[0] == 'optimizer':
                    return subprocess.CompletedProcess(command, 0, stdout='not a version banner\n', stderr='')
            args = SimpleNamespace(simd=False, wasm_opt=True, output_dir=output, profile='release', keep_names=False)
            with patch.object(build_web, '_tool', side_effect=['optimizer', 'binder']), patch.object(build_web.subprocess, 'run', side_effect=run):
                with self.assertRaisesRegex(RuntimeError, 'Cannot parse wasm-opt version'):
                    build_web.build(args)
            self.assertFalse((output / 'design_kernel_bg.wasm').exists())

    def test_modern_binaryen_gets_explicit_feature_flags_and_o3(self):
        for simd in (True, False):
            with tempfile.TemporaryDirectory() as directory:
                output = Path(directory)
                optimized_wasm = b'\0asm\1\0\0\0' + custom(b'name', b'labels') + custom(b'producers', b'compiler')
                commands = []
                def run(command, **_):
                    if command[0] == 'binder':
                        staged = Path(command[command.index('--out-dir') + 1])
                        self._stage_bindings(staged, b'\0asm\1\0\0\0')
                    elif command[0] == 'optimizer':
                        if '--version' in command:
                            return subprocess.CompletedProcess(command, 0, stdout='wasm-opt version 133\n', stderr='')
                        commands.append(command)
                        Path(command[command.index('-o') + 1]).write_bytes(optimized_wasm)
                args = SimpleNamespace(simd=simd, wasm_opt=True, output_dir=output, profile='release', keep_names=False)
                with patch.object(build_web, '_tool', side_effect=['optimizer', 'binder']), patch.object(build_web.subprocess, 'run', side_effect=run):
                    result = build_web.build(args)
                self.assertEqual(len(commands), 1)
                self.assertIn('-O3', commands[0])
                for flag in ['--enable-reference-types', '--enable-multivalue', '--enable-bulk-memory']:
                    self.assertIn(flag, commands[0])
                self.assertEqual('--enable-simd' in commands[0], simd)
                self.assertNotIn('--debuginfo', commands[0])
                self.assertEqual((output / 'design_kernel_bg.wasm').read_bytes(), build_web.strip_names(optimized_wasm))
                self.assertTrue(result['wasmOpt'])

    def test_keep_names_retains_names_through_wasm_opt(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            named_wasm = b'\0asm\1\0\0\0' + custom(b'name', b'labels') + custom(b'target_features', b'+simd128')
            commands = []
            def run(command, **_):
                if command[0] == 'binder':
                    staged = Path(command[command.index('--out-dir') + 1])
                    self._stage_bindings(staged, named_wasm)
                elif command[0] == 'optimizer':
                    if '--version' in command:
                        return subprocess.CompletedProcess(command, 0, stdout='wasm-opt version 120\n', stderr='')
                    commands.append(command)
                    Path(command[command.index('-o') + 1]).write_bytes(named_wasm)
            args = SimpleNamespace(simd=True, wasm_opt=True, output_dir=output, profile='release', keep_names=True)
            with patch.object(build_web, '_tool', side_effect=['optimizer', 'binder']), patch.object(build_web.subprocess, 'run', side_effect=run):
                build_web.build(args)
            self.assertIn('--debuginfo', commands[0])
            self.assertEqual((output / 'design_kernel_bg.wasm').read_bytes(), named_wasm)

    def test_successful_isolated_build_strips_names_after_binding_generation(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            wasm = b'\0asm\1\0\0\0' + custom(b'name', b'labels') + custom(b'producers', b'compiler')
            def run(command, **_):
                if command[0] == 'binder':
                    staged = Path(command[command.index('--out-dir') + 1])
                    for name in ['design_kernel.js', 'design_kernel.d.ts', 'design_kernel_bg.wasm.d.ts']:
                        (staged / name).write_text('binding')
                    (staged / 'design_kernel_bg.wasm').write_bytes(wasm)
            args = SimpleNamespace(simd=False, wasm_opt=False, output_dir=output, profile='release', keep_names=False)
            with patch.object(build_web, '_tool', return_value='binder'), patch.object(build_web.subprocess, 'run', side_effect=run):
                result = build_web.build(args)
            self.assertEqual((output / 'design_kernel.js').read_text(), 'binding')
            self.assertEqual((output / 'design_kernel_bg.wasm').read_bytes(), build_web.strip_names(wasm))
            self.assertLess(result['bytes'], result['originalBytes'])

    def test_if_stale_reuses_unchanged_outputs_and_rebuilds_on_drift(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            wasm = b'\0asm\1\0\0\0' + custom(b'target_features', b'+simd128') + custom(b'name', b'labels')
            calls = []
            def run(command, **_):
                calls.append(command[0])
                if command[0] == 'cargo':
                    self.assertEqual(command[1], 'rustc')
                    self.assertIn('profile.desktop-dev.strip="none"', command)
                    self.assertIn('--crate-type=cdylib', command)
                    self.assertNotIn('--', command)
                if command[0] == 'binder':
                    staged = Path(command[command.index('--out-dir') + 1])
                    for name in ['design_kernel.js', 'design_kernel.d.ts', 'design_kernel_bg.wasm.d.ts']:
                        (staged / name).write_text('binding')
                    (staged / 'design_kernel_bg.wasm').write_bytes(wasm)
            args = SimpleNamespace(simd=True, wasm_opt=False, output_dir=output, profile='desktop-dev', keep_names=False, if_stale=True)
            with patch.object(build_web, '_tool', return_value='binder'), \
                 patch.object(build_web, 'kernel_input_fingerprint', return_value='fp-1'), \
                 patch.object(build_web.subprocess, 'run', side_effect=run):
                first = build_web.build(args)
                second = build_web.build(args)
            self.assertFalse(first['reused'])
            self.assertTrue(second['reused'])
            self.assertEqual(calls, ['cargo', 'binder'])
            # Tampering with an output invalidates reuse.
            (output / 'design_kernel.js').write_text('tampered')
            with patch.object(build_web, '_tool', return_value='binder'), \
                 patch.object(build_web, 'kernel_input_fingerprint', return_value='fp-1'), \
                 patch.object(build_web.subprocess, 'run', side_effect=run):
                third = build_web.build(args)
            self.assertFalse(third['reused'])
            self.assertEqual(calls, ['cargo', 'binder', 'cargo', 'binder'])

    def test_shared_cache_hydrates_second_worktree_without_cargo_and_rejects_tamper(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            cache_dir = root / 'cache'
            worktree_a = root / 'wt-a'
            worktree_b = root / 'wt-b'
            worktree_c = root / 'wt-c'
            wasm = b'\0asm\1\0\0\0' + custom(b'target_features', b'+simd128')
            calls = []
            def run(command, **_):
                calls.append(command[0])
                if command[0] == 'binder':
                    staged = Path(command[command.index('--out-dir') + 1])
                    for name in ['design_kernel.js', 'design_kernel.d.ts', 'design_kernel_bg.wasm.d.ts']:
                        (staged / name).write_text('binding-v1')
                    (staged / 'design_kernel_bg.wasm').write_bytes(wasm)
            with patch.dict(build_web.os.environ, {'FUTUREOX_BUILD_CACHE_DIR': str(cache_dir)}), \
                 patch.object(build_web, '_tool', return_value='binder'), \
                 patch.object(build_web, 'kernel_input_fingerprint', return_value='fp-shared'), \
                 patch.object(build_web.subprocess, 'run', side_effect=run):
                built = build_web.build(SimpleNamespace(simd=True, wasm_opt=False, output_dir=worktree_a, profile='desktop-dev', keep_names=False, if_stale=True))
                hydrated = build_web.build(SimpleNamespace(simd=True, wasm_opt=False, output_dir=worktree_b, profile='desktop-dev', keep_names=False, if_stale=True))
                self.assertFalse(built['reused'])
                self.assertTrue(hydrated['reused'])
                self.assertTrue(hydrated.get('cacheHit'))
                self.assertEqual(calls, ['cargo', 'binder'])
                self.assertEqual((worktree_b / 'design_kernel.js').read_text(), 'binding-v1')
                # Tamper with cached file -> must reject cache and re-invoke cargo
                (cache_dir / 'wasm' / 'fp-shared' / 'design_kernel.js').write_text('corrupted')
                rebuilt = build_web.build(SimpleNamespace(simd=True, wasm_opt=False, output_dir=worktree_c, profile='desktop-dev', keep_names=False, if_stale=True))
                self.assertFalse(rebuilt['reused'])
                self.assertEqual(calls, ['cargo', 'binder', 'cargo', 'binder'])

    def test_shared_cache_keeps_only_the_most_recently_used_complete_entries(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            cache_dir = root / 'cache'
            slots = cache_dir / 'wasm'
            fingerprints = [character * 64 for character in 'abcdef']
            wasm = b'\0asm\1\0\0\0' + custom(b'target_features', b'+simd128')

            def run(command, **_):
                if command[0] == 'binder':
                    staged = Path(command[command.index('--out-dir') + 1])
                    for name in ['design_kernel.js', 'design_kernel.d.ts', 'design_kernel_bg.wasm.d.ts']:
                        (staged / name).write_text('binding')
                    (staged / 'design_kernel_bg.wasm').write_bytes(wasm)

            def build(fingerprint, output, keep='3'):
                with patch.dict(build_web.os.environ, {'FUTUREOX_BUILD_CACHE_DIR': str(cache_dir),
                                                       'FUTUREOX_WASM_CACHE_ENTRIES': keep}), \
                     patch.object(build_web, '_tool', return_value='binder'), \
                     patch.object(build_web, 'kernel_input_fingerprint', return_value=fingerprint), \
                     patch.object(build_web.subprocess, 'run', side_effect=run):
                    return build_web.build(SimpleNamespace(simd=True, wasm_opt=False, output_dir=output,
                                                           profile='desktop-dev', keep_names=False, if_stale=True))

            a, b, c, d, e, f = fingerprints
            self.assertFalse(build(a, root / 'wt-a')['reused'])
            self.assertFalse(build(b, root / 'wt-b')['reused'])
            self.assertFalse(build(c, root / 'wt-c')['reused'])
            self.assertEqual(build(d, root / 'wt-d')['prunedCacheEntries'], 1)
            self.assertFalse((slots / a).exists())
            self.assertTrue(all((slots / fingerprint / build_web.STAMP_NAME).is_file() for fingerprint in (b, c, d)))

            # Hydration counts as use: b becomes the newest entry and survives the next prune.
            for offset, fingerprint in enumerate((b, c, d)):
                os.utime(slots / fingerprint / build_web.STAMP_NAME, (1000 + offset, 1000 + offset))
            hydrated = build(b, root / 'wt-b-again')
            self.assertTrue(hydrated['reused'] and hydrated['cacheHit'])
            # Foreign directories and an entry that never received its stamp are not candidates.
            (slots / 'not-a-fingerprint').mkdir()
            (slots / ('0' * 64)).mkdir()
            self.assertFalse(build(e, root / 'wt-e')['reused'])
            self.assertFalse((slots / c).exists())
            self.assertTrue(all((slots / fingerprint).exists() for fingerprint in (b, d, e)))
            self.assertTrue((slots / 'not-a-fingerprint').is_dir() and (slots / ('0' * 64)).is_dir())

            self.assertFalse(build(f, root / 'wt-f', keep='0')['reused'])
            self.assertTrue(all((slots / fingerprint).exists() for fingerprint in (b, d, e, f)))
            self.assertEqual(build_web.shared_cache_entries({}), build_web.SHARED_CACHE_ENTRIES)
            self.assertEqual(build_web.shared_cache_entries({'FUTUREOX_WASM_CACHE_ENTRIES': '0'}), 0)
            with self.assertRaises(ValueError):
                build_web.shared_cache_entries({'FUTUREOX_WASM_CACHE_ENTRIES': '-1'})

            # A slot a concurrent build prunes while it is being read is a miss, not a failed build.
            read_bytes = Path.read_bytes
            def vanishing(path):
                if path.name == 'design_kernel_bg.wasm' and path.parent.name == b:
                    raise FileNotFoundError(path)
                return read_bytes(path)
            with patch.object(Path, 'read_bytes', vanishing):
                lost = build(b, root / 'wt-b-lost')
            self.assertFalse(lost['reused'])
            self.assertTrue((slots / b / build_web.STAMP_NAME).is_file())


if __name__ == '__main__':
    unittest.main()
