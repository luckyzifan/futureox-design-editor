from pathlib import Path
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

    def test_portable_atan2_lowers_to_the_glsl_builtin(self):
        self.assertEqual(generator["angular_source"]("if(ca>=0.000004){ha=atan2RN(a.z,a.y);}"),
                         "if(ca>=0.000004){ha=atan(a.z,a.y);}")
        self.assertNotIn("atan2RN", generator["translate"](
            generator["angular_source"]("if(ca>=0.000004){ha=atan2RN(a.z,a.y);}")))

    def test_unknown_declaration_and_array_are_rejected(self):
        for text in ["let x=other();", "fn x()->array<vec4<u32>,5>{}"]:
            with self.assertRaises((KeyError, ValueError)):
                generator["translate"](generator["material_source"](text))


if __name__ == "__main__":
    unittest.main()
