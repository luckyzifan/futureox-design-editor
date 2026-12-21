//! Glyphs remain rigid Bézier outlines placed along a shared arc-length table.
use crate::{
    math::{Point, Transform},
    path::{Command, Path},
    scene::Network,
};
use serde::{Deserialize, Serialize};
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TextPath {
    pub network: Network,
    #[serde(default)]
    pub offset: f64,
    #[serde(default)]
    pub normal: f64,
    #[serde(default)]
    pub reverse: bool,
}
pub struct Baseline {
    points: Vec<Point>,
    lengths: Vec<f64>,
    pub length: f64,
    pub closed: bool,
}
impl Baseline {
    pub fn new(binding: &TextPath) -> Result<Self, String> {
        if !binding.offset.is_finite()
            || !binding.normal.is_finite()
            || binding.offset.abs() > 1e7
            || binding.normal.abs() > 1e7
            || binding.network.vertices.len() > 10000
            || binding.network.edges.len() > 10000
        {
            return Err("Invalid text path".into());
        }
        let (_, path) = binding.network.paths()?;
        let contours = path.flatten(Transform::default(), 0.0001)?;
        if contours.len() != 1 || contours[0].points.len() < 2 {
            return Err("Text requires one continuous path".into());
        }
        let closed = contours[0].closed;
        let mut points = contours[0].points.clone();
        if closed {
            points.push(points[0])
        }
        if binding.reverse {
            points.reverse()
        }
        let mut lengths = vec![0.];
        for pair in points.windows(2) {
            lengths.push(lengths.last().unwrap() + (pair[1] - pair[0]).length())
        }
        let length = *lengths.last().unwrap();
        if length < 1e-9 {
            return Err("Text path is empty".into());
        }
        Ok(Self {
            points,
            lengths,
            length,
            closed,
        })
    }
    pub fn pose(&self, distance: f64, normal: f64) -> Transform {
        let at = distance.clamp(0., self.length);
        let i = self
            .lengths
            .partition_point(|v| *v < at)
            .clamp(1, self.lengths.len() - 1);
        let a = self.points[i - 1];
        let b = self.points[i];
        let length = (b - a).length().max(1e-12);
        let tangent = (b - a) * (1. / length);
        let point =
            a + tangent * (at - self.lengths[i - 1]) + Point::new(-tangent.y, tangent.x) * normal;
        Transform([
            tangent.x, tangent.y, -tangent.y, tangent.x, point.x, point.y,
        ])
    }
}
pub fn transform_outline(path: &mut Path, m: Transform) {
    for command in &mut path.commands {
        match command {
            Command::Move(p) | Command::Line(p) => *p = m.point(*p),
            Command::Quad(a, b) => {
                *a = m.point(*a);
                *b = m.point(*b)
            }
            Command::Cubic(a, b, c) => {
                *a = m.point(*a);
                *b = m.point(*b);
                *c = m.point(*c)
            }
            Command::Close => {}
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::font::Fonts;
    use crate::scene::Node;
    use serde_json::json;

    fn loaded_fonts() -> Fonts {
        let mut fonts = Fonts::new();
        fonts
            .load(
                &std::fs::read(concat!(
                    env!("CARGO_MANIFEST_DIR"),
                    "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
                ))
                .unwrap(),
            )
            .unwrap();
        fonts
    }

    #[test]
    fn closed_path_wraps_overflow_and_negative_offsets_modulo_length() {
        let fonts = loaded_fonts();
        let circle: Node = serde_json::from_value(json!({
            "id": "c",
            "kind": "ellipse",
            "width": 100.0,
            "height": 100.0,
            "transform": [1, 0, 0, 1, 0, 0]
        }))
        .unwrap();
        let (fill, _) = circle.paths().unwrap();
        let curves = crate::curve_boolean::curves(&fill, Transform::default()).unwrap();
        let net = crate::curve_boolean::network(curves);
        for offset in [240.0, -50.0] {
            let n: Node = serde_json::from_value(json!({
                "id": "t",
                "kind": "text",
                "text": "ABCDEFGHIJKLMN",
                "width": 300.0,
                "height": 40.0,
                "fontSize": 18.0,
                "textPath": {
                    "offset": offset,
                    "normal": 0.0,
                    "reverse": false,
                    "network": net
                }
            }))
            .unwrap();
            let layout = fonts.node_layout(&n, Some(n.width)).unwrap();
            let placed = layout
                .glyphs
                .iter()
                .filter(|g| g.path_transform.is_some())
                .count();
            assert_eq!(
                placed, 14,
                "closed path at offset={offset} must wrap all 14 glyphs, got {placed}"
            );
        }
    }

    #[test]
    fn caret_and_hit_test_follow_the_rendered_path_pose() {
        let fonts = loaded_fonts();
        let vertical = json!({
            "vertices": [{"id": "a", "x": 10.0, "y": 10.0}, {"id": "b", "x": 10.0, "y": 210.0}],
            "edges": [{"id": "e", "from": "a", "to": "b"}]
        });
        let n: Node = serde_json::from_value(json!({
            "id": "p",
            "kind": "text",
            "text": "ABCDEFGH",
            "width": 120.0,
            "height": 220.0,
            "fontSize": 18.0,
            "textPath": { "offset": 0.0, "normal": 0.0, "reverse": false, "network": vertical }
        }))
        .unwrap();
        let layout = fonts.node_layout(&n, Some(n.width)).unwrap();
        let glyph = layout.glyphs.iter().find(|g| g.cluster == 4).unwrap();
        let pose = glyph.path_transform.expect("path glyph");
        let caret = fonts.caret_at(&n, 4).unwrap();
        assert!(caret.tilt);
        assert!(
            caret.x > 10.0 + glyph.size * 0.5,
            "caret x sits at glyph top along the vertical path normal: {caret:?}"
        );
        assert!(
            caret.y > 40.0 && caret.y < 90.0,
            "caret y advances along the path: {caret:?}"
        );
        assert!(
            (caret.height - layout.lines[0].height).abs() < 1e-6,
            "path caret keeps the full line height: {caret:?}"
        );
        assert_eq!(fonts.hit_caret(&n, caret.x, caret.y).unwrap(), 4);
        let centre = pose.point(Point::new(
            glyph.x + glyph.advance / 2.0,
            glyph.y - glyph.size / 2.0,
        ));
        let hit = fonts.hit_caret(&n, centre.x, centre.y).unwrap();
        assert!(hit == 4 || hit == 5, "clicked glyph 4 boundary, got {hit}");
        // The flat pre-fix baseline sits at y = 0; hitting there must not
        // resolve to the middle of the rendered vertical run.
        assert_ne!(fonts.hit_caret(&n, 60.0, 10.0).unwrap(), 5);
    }

    #[test]
    fn horizontal_path_caret_uses_glyph_top_above_the_baseline() {
        let fonts = loaded_fonts();
        let horizontal = json!({
            "vertices": [{"id": "a", "x": 0.0, "y": 50.0}, {"id": "b", "x": 300.0, "y": 50.0}],
            "edges": [{"id": "e", "from": "a", "to": "b"}]
        });
        let n: Node = serde_json::from_value(json!({
            "id": "p",
            "kind": "text",
            "text": "ABCDEFGH",
            "width": 300.0,
            "height": 80.0,
            "fontSize": 18.0,
            "textPath": { "offset": 0.0, "normal": 0.0, "reverse": false, "network": horizontal }
        }))
        .unwrap();
        let layout = fonts.node_layout(&n, Some(n.width)).unwrap();
        let line = &layout.lines[0];
        let ascent = line.height - line.baseline_offset.unwrap();
        let caret = fonts.caret_at(&n, 4).unwrap();
        assert!(caret.tilt);
        assert!(
            (caret.y - (50.0 - ascent)).abs() < 1e-6,
            "horizontal path caret y is the glyph top above baseline 50: {caret:?}"
        );
        assert!(
            caret.y < 40.0,
            "caret must not sit on/below the path baseline: {caret:?}"
        );
        assert_eq!(fonts.hit_caret(&n, caret.x, caret.y).unwrap(), 4);
        assert_eq!(
            fonts
                .hit_caret(&n, caret.x, caret.y + caret.height / 2.0)
                .unwrap(),
            4
        );
    }

    #[test]
    fn multiline_and_vertical_text_on_path_do_not_collapse_glyphs_onto_one_point() {
        let fonts = loaded_fonts();
        let line_net = json!({
            "vertices": [{"id": "a", "x": 0.0, "y": 50.0}, {"id": "b", "x": 300.0, "y": 50.0}],
            "edges": [{"id": "e", "from": "a", "to": "b"}]
        });
        // Multiline text on path: second line must offset along the path normal.
        let multi: Node = serde_json::from_value(json!({
            "id": "m",
            "kind": "text",
            "text": "Hello\nWorld",
            "width": 300.0,
            "height": 80.0,
            "fontSize": 20.0,
            "textPath": { "offset": 0.0, "normal": 0.0, "reverse": false, "network": line_net }
        }))
        .unwrap();
        let m_layout = fonts.node_layout(&multi, Some(multi.width)).unwrap();
        let h_glyph = m_layout.glyphs.iter().find(|g| g.cluster == 0).unwrap();
        let w_glyph = m_layout.glyphs.iter().find(|g| g.cluster == 6).unwrap();
        let h_pt = h_glyph
            .path_transform
            .unwrap()
            .point(Point::new(h_glyph.x, h_glyph.y));
        let w_pt = w_glyph
            .path_transform
            .unwrap()
            .point(Point::new(w_glyph.x, w_glyph.y));
        assert!(
            (w_pt.y - h_pt.y).abs() > 10.0,
            "multiline line 2 must offset along normal: H={h_pt:?}, W={w_pt:?}"
        );

        // Vertical writing mode on path: glyphs must advance along the path instead of piling up.
        let vert: Node = serde_json::from_value(json!({
            "id": "v",
            "kind": "text",
            "text": "中文测试",
            "width": 300.0,
            "height": 80.0,
            "fontSize": 20.0,
            "textStyle": { "writingMode": "vertical" },
            "textPath": { "offset": 0.0, "normal": 0.0, "reverse": false, "network": line_net }
        }))
        .unwrap();
        let v_layout = fonts.node_layout(&vert, Some(vert.width)).unwrap();
        assert_eq!(v_layout.glyphs.len(), 4);
        let xs: Vec<f64> = v_layout
            .glyphs
            .iter()
            .map(|g| g.path_transform.unwrap().point(Point::new(g.x, g.y)).x)
            .collect();
        for pair in xs.windows(2) {
            assert!(
                pair[1] - pair[0] > 5.0,
                "vertical glyphs on path must advance monotonically: {xs:?}"
            );
        }
    }

    #[test]
    fn issue_4676_gpu_packet_and_cpu_render_update_when_text_path_attaches_edits_and_detaches() {
        let font_bytes = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
        ))
        .unwrap();
        let ellipse: Node = serde_json::from_value(json!({
            "id": "e1",
            "kind": "ellipse",
            "width": 180.0,
            "height": 180.0,
            "transform": [1, 0, 0, 1, 40, 40],
            "strokes": [{"paint": {"kind": "solid", "color": "#cccccc"}, "width": 1.0}]
        }))
        .unwrap();
        let kappa = (4.0 / 3.0) * (std::f64::consts::FRAC_PI_8).tan();
        let (rx, ry) = (90.0, 90.0);
        let (kx, ky) = (rx * kappa, ry * kappa);
        let circle_net = json!({
            "vertices": [
                {"id": "v0", "x": 180.0, "y": ry},
                {"id": "v1", "x": rx, "y": 180.0},
                {"id": "v2", "x": 0.0, "y": ry},
                {"id": "v3", "x": rx, "y": 0.0}
            ],
            "edges": [
                {"id": "e0", "from": "v0", "to": "v1", "c1": {"x": 180.0, "y": ry + ky}, "c2": {"x": rx + kx, "y": 180.0}},
                {"id": "e1", "from": "v1", "to": "v2", "c1": {"x": rx - kx, "y": 180.0}, "c2": {"x": 0.0, "y": ry + ky}},
                {"id": "e2", "from": "v2", "to": "v3", "c1": {"x": 0.0, "y": ry - ky}, "c2": {"x": rx - kx, "y": 0.0}},
                {"id": "e3", "from": "v3", "to": "v0", "c1": {"x": rx + kx, "y": 0.0}, "c2": {"x": 180.0, "y": ry - ky}}
            ],
            "fillRule": "evenodd"
        });
        let doc_before: crate::scene::Document = serde_json::from_value(json!({
            "schemaVersion": 20,
            "id": "doc-4676",
            "name": "doc-4676",
            "pages": [{"id": "p1", "name": "Page 1", "background": "#ffffff", "children": ["e1", "t1"]}],
            "nodes": {
                "e1": ellipse,
                "t1": {
                    "id": "t1",
                    "kind": "text",
                    "text": "Curved Path Text 曲线文字",
                    "fontSize": 14.0,
                    "width": 180.0,
                    "height": 20.0,
                    "sizing": {"width": "hug", "height": "hug"},
                    "transform": [1, 0, 0, 1, 40, 40],
                    "fills": [{"kind": "solid", "color": "#111111"}]
                }
            }
        }))
        .unwrap();
        let gpu_req = json!({
            "pageId": "p1",
            "width": 300,
            "height": 300,
            "view": {"x": 0, "y": 0, "zoom": 1},
            "rasterProfile": "analytic"
        })
        .to_string();

        // Warm Engine with plain horizontal Hug text first (this populates Engine::paths["t1"]).
        let mut engine = crate::renderer::Engine::new();
        engine.load_font(&font_bytes).unwrap();
        engine
            .load_document(&serde_json::to_string(&doc_before).unwrap())
            .unwrap();
        let plain_gpu = engine.compile_gpu_request(&gpu_req).unwrap();
        let plain_rect = plain_gpu.nodes["t1"].rect;
        assert!(
            plain_rect.y < 70 && plain_rect.h < 40,
            "pre-attach horizontal text sits near top of circle: {plain_rect:?}"
        );

        // Attach textPath (same transform as ellipse), edit offset/normal/reverse, and detach.
        let mut doc_prev = doc_before.clone();
        for (label, next_tp) in [
            (
                "attach",
                Some(
                    json!({"network": circle_net, "offset": 0.0, "normal": 0.0, "reverse": false}),
                ),
            ),
            (
                "offset",
                Some(
                    json!({"network": circle_net, "offset": 90.0, "normal": 0.0, "reverse": false}),
                ),
            ),
            (
                "normal",
                Some(
                    json!({"network": circle_net, "offset": 90.0, "normal": -12.0, "reverse": false}),
                ),
            ),
            (
                "reverse",
                Some(json!({"network": circle_net, "offset": 0.0, "normal": 0.0, "reverse": true})),
            ),
            ("detach", None),
        ] {
            let mut doc_next = doc_prev.clone();
            let t = doc_next.nodes.get_mut("t1").unwrap();
            t.width = 180.0;
            t.height = 180.0;
            t.text_path = next_tp.map(|v| Box::new(serde_json::from_value::<TextPath>(v).unwrap()));
            let patch = crate::editing::DocumentPatch::between(&doc_prev, &doc_next).unwrap();
            engine.apply_document_patch_with_damage(&patch).unwrap();
            let patched_gpu = engine.compile_gpu_request(&gpu_req).unwrap();

            let mut fresh = crate::renderer::Engine::new();
            fresh.load_font(&font_bytes).unwrap();
            fresh
                .load_document(&serde_json::to_string(&doc_next).unwrap())
                .unwrap();
            let fresh_gpu = fresh.compile_gpu_request(&gpu_req).unwrap();

            assert_eq!(
                patched_gpu.nodes["t1"].rect, fresh_gpu.nodes["t1"].rect,
                "GPU rect for step '{label}' must match fresh curved render"
            );
            assert_eq!(
                serde_json::to_value(&patched_gpu.nodes["t1"].fill).unwrap(),
                serde_json::to_value(&fresh_gpu.nodes["t1"].fill).unwrap(),
                "GPU fill area program for step '{label}' must match fresh curved render"
            );
            let cpu_opts: crate::renderer::RenderOptions = serde_json::from_str(&gpu_req).unwrap();
            assert_eq!(
                engine.render(&cpu_opts).unwrap(),
                fresh.render(&cpu_opts).unwrap(),
                "CPU render pixels for step '{label}' must match fresh curved render"
            );
            if label == "attach" {
                let curved_rect = patched_gpu.nodes["t1"].rect;
                assert!(
                    curved_rect.y > 100 && curved_rect.h > 70,
                    "attached curved text must move into bottom-right arc, not stay flat at top: {curved_rect:?}"
                );
            }
            doc_prev = doc_next;
        }
    }
}
