//! Native GPU execution for baked Schema 44 `kind == "shader"` layer effects.
//! Reuses existing compositor modes (12, 2, 15, 1, 3/plus-lighter) to compute
//! exact Porter-Duff source-atop (`sample * opacity * dst.a + dst * (1 - sample.a * opacity)`),
//! matching `shader_eval::apply_effect` across byte and float surfaces.
use super::Compositor;
use crate::device::Surface;
use foldhash::{HashMap, HashMapExt};
use futureox_design_kernel::gpu::{GpuNode, GpuPaint};

impl Compositor<'_, '_, '_> {
    fn shader_effect_paint<'a>(&self, n: &'a GpuNode, effect_index: usize) -> Option<&'a GpuPaint> {
        n.shader_effects
            .iter()
            .find(|entry| entry.index == effect_index)
            .map(|entry| &entry.paint)
            .filter(|paint| paint.visible && paint.opacity > 0. && paint.kind == "image")
    }

    fn apply_shader_effect_surface(
        &mut self,
        n: &GpuNode,
        paint: &GpuPaint,
        layer: Surface,
        sample: usize,
    ) -> Result<Surface, String> {
        let full = self.frame.run(12., n.rect, &[], |u| {
            u[48..52].copy_from_slice(&[1., 1., 1., 1.]);
        })?;
        let s_full = self.paint(n, paint, full, sample)?;
        let source = self
            .frame
            .run(15., n.rect, &[s_full, s_full, layer], |u| {
                u[18] = 1.;
                u[19] = 1.;
            })?;
        let keep_mask = self.frame.run(1., n.rect, &[full, s_full], |u| {
            u[36] = 1.;
        })?;
        let scaled_dst = self
            .frame
            .run(15., n.rect, &[layer, layer, keep_mask], |u| {
                u[18] = 1.;
                u[19] = 1.;
            })?;
        let out = self.compose(source, scaled_dst, "plus-lighter", 1., None)?;
        self.frame
            .release(&[full, s_full, source, keep_mask, scaled_dst]);
        Ok(out)
    }

    pub(super) fn apply_shader_effect_scalar(
        &mut self,
        n: &GpuNode,
        effect_index: usize,
        layer: Surface,
    ) -> Result<Surface, String> {
        let Some(paint) = self.shader_effect_paint(n, effect_index).cloned() else {
            return Ok(layer);
        };
        let next = self.apply_shader_effect_surface(n, &paint, layer, 4)?;
        if next.id != layer.id {
            self.frame.release(&[layer]);
        }
        Ok(next)
    }

    pub(super) fn apply_shader_effect_planes(
        &mut self,
        n: &GpuNode,
        effect_index: usize,
        planes: Vec<Surface>,
    ) -> Result<Vec<Surface>, String> {
        let Some(paint) = self.shader_effect_paint(n, effect_index).cloned() else {
            return Ok(planes);
        };
        let mut outputs = Vec::with_capacity(planes.len());
        let mut shared = HashMap::new();
        for (sample, plane) in planes.iter().enumerate() {
            let key = (plane.id, sample);
            let next = if let Some(next) = shared.get(&key) {
                *next
            } else {
                let next = self.apply_shader_effect_surface(n, &paint, *plane, sample)?;
                shared.insert(key, next);
                next
            };
            outputs.push(next);
        }
        self.frame.release(&planes);
        Ok(outputs)
    }
}

#[cfg(test)]
mod tests {
    use crate::compositor::solid_batch::batchable;
    use futureox_design_kernel::{Engine, RenderOptions, shader::SHADER_CODE_LAYER_SCHEMA};
    use serde_json::json;

    const GRADIENT_WGSL: &str = "\
@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {\n\
    let rgb = mix(vec3<f32>(1.0, 0.2, 0.2), vec3<f32>(0.2, 0.4, 1.0), uv.x);\n\
    return vec4<f32>(rgb, 1.0);\n\
}\n";

    #[test]
    fn native_gpu_scene_bakes_shader_fill_and_effect_without_unknown_paint_kind() {
        let doc = json!({
            "schemaVersion": SHADER_CODE_LAYER_SCHEMA,
            "id": "native-shader",
            "name": "Native GPU Shader",
            "pages": [{"id": "p", "name": "Page 1", "children": ["fillNode", "fxNode"], "background": "#ffffff"}],
            "nodes": {
                "fillNode": {
                    "id": "fillNode", "kind": "rectangle",
                    "transform": [1, 0, 0, 1, 10, 10], "width": 64, "height": 64,
                    "fills": [{
                        "kind": "shader",
                        "color": "#000000",
                        "shader": {"id": "s1", "name": "Grad", "language": "wgsl", "source": GRADIENT_WGSL}
                    }]
                },
                "fxNode": {
                    "id": "fxNode", "kind": "rectangle",
                    "transform": [1, 0, 0, 1, 90, 10], "width": 64, "height": 64,
                    "fills": [{"kind": "solid", "color": "#2563eb"}],
                    "effects": [{
                        "kind": "shader", "visible": true, "opacity": 0.5, "color": "#000000",
                        "shader": {"id": "s2", "name": "Overlay", "language": "wgsl", "source": GRADIENT_WGSL}
                    }]
                }
            }
        });
        let options: RenderOptions = serde_json::from_value(json!({
            "pageId": "p", "width": 200, "height": 120, "transparent": true,
            "rasterProfile": "figma", "view": {"x": 0, "y": 0, "zoom": 1}
        }))
        .unwrap();
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let scene = engine.compile_gpu(&options).unwrap();

        let fill_node = &scene.nodes["fillNode"];
        assert_eq!(fill_node.fills.len(), 1);
        assert_eq!(fill_node.fills[0].kind, "image");
        assert!(fill_node.fills[0].image.is_some());
        assert!(!batchable(&scene, fill_node));

        let fx_node = &scene.nodes["fxNode"];
        assert_eq!(fx_node.effects.len(), 1);
        assert_eq!(fx_node.effects[0].kind, "shader");
        assert_eq!(fx_node.shader_effects.len(), 1);
        assert_eq!(fx_node.shader_effects[0].index, 0);
        assert_eq!(fx_node.shader_effects[0].paint.kind, "image");
        assert!(fx_node.shader_effects[0].paint.image.is_some());
        assert!(!batchable(&scene, fx_node));
    }
}
