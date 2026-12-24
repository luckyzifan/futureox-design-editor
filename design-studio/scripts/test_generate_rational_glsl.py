from pathlib import Path
import re
import runpy
import subprocess
import sys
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

    def test_material_channel_selection_preserves_boolean_mask(self):
        shader = (generator['ROOT'] / 'frontend/design-client/src/kernel/gpu/vector.glsl').read_text()
        self.assertIn('vec4 materialSelect(vec4 a,vec4 b,bvec4 s){return mix(a,b,s);}', shader)
        self.assertIn('materialSelect(val,vec4(ray[ch]),bvec4(ch==0u,ch==1u,ch==2u,ch==3u))', shader)
        self.assertNotIn('vec4<bool>', shader)
        with self.assertRaises(ValueError):
            generator['translate']('return vec3<bool>(a, b, c);')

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

    def test_rational_filter_prechecked_tap_reuse_is_transcribed(self):
        # #5827: rfChannel certifies the constant-tap fast path by sampling the
        # first and last pixels before the big reduction, then reuses those
        # certified bit patterns inside the tap loop. The WebGL2 program must
        # mirror the WebGPU program statement for statement; a drift here
        # changes which texels feed the exact filter.
        wgsl = generator["SOURCE"].read_text()
        glsl = (generator["DEST"]).read_text()
        for wgsl_line, glsl_line in [
            ("var prechecked:bool=false;", "bool prechecked=false;"),
            ("var lastBits:u32=0u;", "uint lastBits=0u;"),
            ("lastBits=bitcast<u32>(rfSource(point+axis*f32(reach))[channel]);",
             "lastBits=floatBitsToUint(rfSource(point+axis*float(reach))[channel]);"),
            ("prechecked=true;", "prechecked=true;"),
            ("var sampleBits:u32;\n  if(tap==-reach){sampleBits=firstBits;}",
             "uint sampleBits;\n  if(tap==-reach){sampleBits=firstBits;}"),
            ("else if(prechecked&&tap==reach){sampleBits=lastBits;}",
             "else if(prechecked&&tap==reach){sampleBits=lastBits;}"),
            ("else{sampleBits=bitcast<u32>(rfSource(point+axis*f32(tap))[channel]);}",
             "else{sampleBits=floatBitsToUint(rfSource(point+axis*float(tap))[channel]);}"),
        ]:
            self.assertIn(wgsl_line, wgsl, "WGSL anchor missing: " + wgsl_line)
            self.assertIn(glsl_line, glsl, "generated GLSL anchor missing: " + glsl_line)
        self.assertEqual(glsl.count("sampleBits=firstBits;"), 1)
        self.assertEqual(glsl.count("sampleBits=lastBits;"), 1)
        self.assertEqual(glsl.count("prechecked&&tap==reach"), 1)

    def test_check_mode_regenerates_all_generated_shaders(self):
        result = subprocess.run(
            [sys.executable, str(generator["ROOT"] / "design-studio/scripts/generate-rational-glsl.py"), "--check"],
            capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr or result.stdout)

    def test_material_glass_center_is_typed_before_lowering(self):
        wgsl = (generator["ROOT"] / "design-studio/crates/design-gpu-packet/shaders/vector.wgsl").read_text()
        block = wgsl.split("// BEGIN GENERATED MATERIAL MATH SOURCE\n", 1)[1].split("// END GENERATED MATERIAL MATH SOURCE", 1)[0]
        self.assertIn("let center:vec2<f32>=u(11).zw;", block)
        self.assertIn("vec2 center=u[11].zw;", generator["translate"](generator["material_source"](block)))
        dx12 = (generator["ROOT"] / "design-studio/crates/design-gpu/src/dx12/vector.wgsl").read_text()
        self.assertIn("let center:vec2<f32>=u(11).zw;", dx12)

    def test_webgl2_vector_keeps_wgsl_modes_6_18_25_26_and_65(self):
        glsl = (generator["ROOT"] / "frontend/design-client/src/kernel/gpu/vector.glsl").read_text()
        self.assertEqual(glsl.count("rotatedBackdropPoint"), 3)
        self.assertEqual(glsl.count("if(u[13].y>.5)"), 2)
        self.assertEqual(glsl.count("if(u[13].w>.5)"), 2)
        self.assertIn("u[10].x>.5?mulRN(c,c):c", glsl)
        self.assertIn("u[10].x>.5?c*c:c", glsl)
        self.assertEqual(glsl.count("bool geo=u[10].z>.5&&u[9].w<=.5"), 2)
        self.assertEqual(glsl.count("scale=max(u[9].z,1./64.)"), 2)
        self.assertEqual(glsl.count("min(int(ceil(hi.y)),y0+66)"), 2)
        self.assertEqual(glsl.count("min(int(ceil(hi.x)),x0+66)"), 2)
        self.assertIn("uint tentSideQ24(float radius,uint offset)", glsl)
        tent = glsl[glsl.index("vec4 progressiveTent(vec2 p){"):glsl.index("float tri3Box(")]
        self.assertIn("tentSideQ24(radius,uint(tap))", tent)
        self.assertNotIn("tentWeight(", tent)

    def test_mode_60_color_control_rows_avoid_dynamic_vector_writes(self):
        root = generator["ROOT"]
        for relative in [
            "design-studio/crates/design-gpu-packet/shaders/vector.wgsl",
            "design-studio/crates/design-gpu/src/dx12/vector.wgsl",
            "frontend/design-client/src/kernel/gpu/vector.glsl",
        ]:
            code = (root / relative).read_text()
            start = code.index("ccRows(")
            end = code.find("colorControlsPixel(", start)
            body = code[start:end if end >= 0 else len(code)]
            self.assertNotIn("result[", body, relative)
            self.assertIn("u(base+2u)" if relative.endswith(".wgsl") else "u[base+2]", body, relative)
        checks = (root / "design-studio/crates/design-gpu/tests/cross_backend_shaders.rs").read_text()
        self.assertIn("for mode in [0, 3, 11, 14, 22, 34, 46, 60, 61, 62, 98]", checks)


if __name__ == "__main__":
    unittest.main()
