from pathlib import Path
import re
import runpy
import unittest

generator = runpy.run_path(str(Path(__file__).with_name("generate-rational-glsl.py")))


class MaterialTests(unittest.TestCase):
    def test_indices_and_all_plane_order_survive_lowering(self):
        program = generator["material_source"](
            "planes[j][i] taps[2] array<array<vec4<u32>,4>,4>(a,b,c,d)"
        )
        self.assertEqual(program, "planes.rows[j].colors[i] taps.colors[2] ColorPlanes(ColorTaps[4](a,b,c,d))")

    def test_both_reductions_use_vector_builtins(self):
        self.assertEqual(generator["translate"]("any(a!=b) && all(start<(limit+span))"),
                         "any(notEqual(a,b)) && all(lessThan(start,(limit+span)))")

    def test_rounded_angle_is_defined_before_material_hue_calls(self):
        wgsl = (generator['SOURCE'].parent / 'vector.wgsl').read_text()
        angle = wgsl[wgsl.index('fn atan2RN('):wgsl.index('fn gradientT(')]
        shader = (generator['ROOT'] / 'frontend/design-client/src/kernel/gpu/vector.glsl').read_text()
        self.assertEqual(shader.count('float atan2RN('), 1)
        self.assertIn(generator['translate'](angle), shader)
        self.assertLess(shader.index('float atan2RN('), shader.index('ha=atan2RN('))

    def test_round_lowers_to_deterministic_glsl_round_even(self):
        self.assertEqual(generator['translate']('return round(x);'), 'return roundEven(x);')
        for path in sorted((generator['ROOT'] / 'frontend/design-client/src/kernel/gpu').glob('*.glsl')):
            self.assertIsNone(
                re.search(r'\bround\(', path.read_text()),
                f'{path.name} uses implementation-defined GLSL round',
            )

    def test_glsl_es_reserved_sample_identifier_is_renamed(self):
        translated = generator['translate']('let sample:f32=1.0; return sample;')
        self.assertNotRegex(translated, r'\bsample\b')
        self.assertIn('texel', translated)
        for path in sorted((generator['ROOT'] / 'frontend/design-client/src/kernel/gpu').glob('*.glsl')):
            code = re.sub(r'//[^\n]*', '', path.read_text())
            self.assertIsNone(
                re.search(r'\bsample\b', code),
                f'{path.name} keeps the reserved GLSL sample identifier',
            )

    def test_unknown_declaration_and_array_are_rejected(self):
        for text in ["let x=other();", "fn x()->array<vec4<u32>,5>{}"]:
            with self.assertRaises((KeyError, ValueError)):
                generator["translate"](generator["material_source"](text))


if __name__ == "__main__":
    unittest.main()
