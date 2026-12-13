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
        let h_pt = h_glyph.path_transform.unwrap().point(Point::new(h_glyph.x, h_glyph.y));
        let w_pt = w_glyph.path_transform.unwrap().point(Point::new(w_glyph.x, w_glyph.y));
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
}
