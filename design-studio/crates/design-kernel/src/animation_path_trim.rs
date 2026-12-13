use crate::{
    animation::Easing,
    math::Point,
    path::{Command, Path},
    scene::Node,
};
use flo_curves::{
    Coord2,
    bezier::{BezierCurve, BezierCurveFactory, Curve, curve_length},
};
use serde::{Deserialize, Serialize};

const MAX_COMMANDS: usize = 4096;
const LENGTH_ERROR: f64 = 0.0001;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TrimKeyframe {
    pub time_ms: f64,
    pub value: f64,
    #[serde(default)]
    pub easing: Easing,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PathTrimTrack {
    pub node_id: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub start: Vec<TrimKeyframe>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub end: Vec<TrimKeyframe>,
}

impl PathTrimTrack {
    pub(crate) fn validate(
        &self,
        node: &Node,
        track: Option<&crate::animation::Track>,
        duration_ms: f64,
    ) -> Result<usize, String> {
        let valid_stroke = !has_non_centered_visible_stroke(&node.strokes)
            && track.is_none_or(|t| {
                t.keyframes
                    .iter()
                    .all(|key| !has_non_centered_visible_stroke(&key.value.strokes))
            })
            && (centered_stroke(node)
                || track.is_some_and(|t| {
                    t.keyframes
                        .iter()
                        .any(|key| centered_stroke_strokes(&key.value.strokes))
                }));
        if !matches!(node.kind.as_str(), "vector" | "line")
            || node.boolean_operation.is_some()
            || node.vector_brush.is_some()
            || node.dynamic_stroke.is_some()
            || node.path_offset != 0.
            || !valid_stroke
            || self.start.is_empty() && self.end.is_empty()
        {
            return Err("Path trim requires a vector path with a centered stroke".into());
        }
        let (_, stroke) = node.paths()?;
        if stroke.commands.len() < 2 || stroke.commands.len() > MAX_COMMANDS {
            return Err("Path trim requires a nonempty contour within the command budget".into());
        }
        for keys in [&self.start, &self.end] {
            if keys.len() > 256 {
                return Err("Path trim keyframe budget exceeded".into());
            }
            let mut previous = -1.;
            for key in keys {
                if !key.time_ms.is_finite()
                    || key.time_ms < 0.
                    || key.time_ms <= previous
                    || key.time_ms > duration_ms
                    || !(0. ..=1.).contains(&key.value)
                {
                    return Err("Invalid path trim keyframe".into());
                }
                key.easing.validate()?;
                previous = key.time_ms;
            }
        }
        Ok(self.start.len() + self.end.len())
    }

    pub(crate) fn sample(&self, time_ms: f64) -> Option<[f64; 2]> {
        fn value(keys: &[TrimKeyframe], time: f64, default: f64) -> f64 {
            let after = keys.partition_point(|key| key.time_ms <= time);
            match (after, keys.len()) {
                (_, 0) => default,
                (0, _) => keys[0].value,
                (i, len) if i == len => keys[i - 1].value,
                (i, _) => {
                    let a = &keys[i - 1];
                    let b = &keys[i];
                    let span = b.time_ms - a.time_ms;
                    let t = a.easing.sample((time - a.time_ms) / span, span);
                    (a.value + (b.value - a.value) * t).clamp(0., 1.)
                }
            }
        }
        let interval = [value(&self.start, time_ms, 0.), value(&self.end, time_ms, 1.)];
        (interval != [0., 1.]).then_some(interval)
    }
}

pub(crate) fn centered_stroke_strokes(strokes: &[crate::scene::Stroke]) -> bool {
    let mut visible = strokes.iter().filter(|stroke| stroke.visible && stroke.width > 0.);
    visible.next().is_some_and(|stroke| stroke.align == "center")
        && visible.all(|stroke| stroke.align == "center")
}

pub(crate) fn has_non_centered_visible_stroke(strokes: &[crate::scene::Stroke]) -> bool {
    strokes
        .iter()
        .any(|stroke| stroke.visible && stroke.width > 0. && stroke.align != "center")
}

pub(crate) fn centered_stroke(node: &Node) -> bool {
    centered_stroke_strokes(&node.strokes)
}

#[derive(Clone, Copy)]
enum Segment {
    Line(Point, Point),
    Cubic(Curve<Coord2>),
}

fn coord(point: Point) -> Coord2 {
    Coord2(point.x, point.y)
}

fn point(coord: Coord2) -> Point {
    Point::new(coord.0, coord.1)
}

impl Segment {
    fn length(self) -> f64 {
        match self {
            Self::Line(a, b) => (b - a).x.hypot((b - a).y),
            Self::Cubic(curve) => curve_length(&curve, LENGTH_ERROR),
        }
    }

    fn range(self, from: f64, to: f64, length: f64) -> (Point, Command) {
        match self {
            Self::Line(a, b) => (a.lerp(b, from / length), Command::Line(a.lerp(b, to / length))),
            Self::Cubic(curve) => {
                let parameter = |distance: f64| {
                    if distance <= 0. {
                        return 0.;
                    }
                    if distance >= length {
                        return 1.;
                    }
                    let (mut lo, mut hi) = (0., 1.);
                    for _ in 0..32 {
                        let t = (lo + hi) / 2.;
                        if curve_length(&curve.section(0., t), LENGTH_ERROR) < distance {
                            lo = t;
                        } else {
                            hi = t;
                        }
                    }
                    (lo + hi) / 2.
                };
                let slice = curve.section(parameter(from), parameter(to));
                let (a, b) = slice.control_points();
                (point(slice.start_point()), Command::Cubic(point(a), point(b), point(slice.end_point())))
            }
        }
    }
}

/// Measure the authored traversal and split only the boundary curves.
/// Untrimmed samples never call this function and retain the original path.
pub(crate) fn trim(path: &Path, [start, end]: [f64; 2]) -> Result<Path, String> {
    if end <= start {
        return Ok(Path::default());
    }
    if path.commands.len() > MAX_COMMANDS {
        return Err("Path trim command budget exceeded".into());
    }
    let mut segments = Vec::with_capacity(path.commands.len());
    let mut current = Point::default();
    let mut origin = current;
    let mut new_contour = true;
    let mut total = 0.;
    for command in &path.commands {
        let (next, edge) = match *command {
            Command::Move(next) => {
                origin = next;
                current = next;
                new_contour = true;
                continue;
            }
            Command::Close => (origin, Segment::Line(current, origin)),
            Command::Line(next) => (next, Segment::Line(current, next)),
            Command::Quad(control, next) => (
                next,
                Segment::Cubic(Curve::from_points(
                    coord(current),
                    (coord(current.lerp(control, 2. / 3.)), coord(next.lerp(control, 2. / 3.))),
                    coord(next),
                )),
            ),
            Command::Cubic(a, b, next) => (
                next,
                Segment::Cubic(Curve::from_points(coord(current), (coord(a), coord(b)), coord(next))),
            ),
            _ => return Err("Path trim needs an authored line, quadratic, or cubic contour".into()),
        };
        let length = edge.length();
        if length > 0. {
            segments.push((total, length, new_contour, edge));
            total += length;
            new_contour = false;
        }
        current = next;
    }
    let mut output = Path::default();
    let (from, to) = (total * start, total * end);
    for (offset, length, contour, edge) in segments {
        let a = offset.max(from);
        let b = (offset + length).min(to);
        if a < b {
            let (point, command) = edge.range(a - offset, b - offset, length);
            if contour || output.commands.is_empty() {
                output.commands.push(Command::Move(point));
            }
            output.commands.push(command);
        }
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cuts_both_bounds_by_distance_and_keeps_subpaths_separate() {
        let path = Path {
            commands: vec![
                Command::Move(Point::new(0., 0.)),
                Command::Line(Point::new(40., 0.)),
                Command::Move(Point::new(50., 30.)),
                Command::Line(Point::new(50., 90.)),
            ],
            ..Path::default()
        };
        assert_eq!(trim(&path, [0.2, 0.8]).unwrap().commands, vec![
            Command::Move(Point::new(20., 0.)),
            Command::Line(Point::new(40., 0.)),
            Command::Move(Point::new(50., 30.)),
            Command::Line(Point::new(50., 70.)),
        ]);
        assert!(trim(&path, [0.8, 0.2]).unwrap().commands.is_empty());
    }

    #[test]
    fn a_trimmed_cubic_keeps_controls_and_splits_at_physical_distance() {
        let path = Path {
            commands: vec![Command::Move(Point::new(0., 0.)),
                Command::Cubic(Point::new(0., 80.), Point::new(100., 80.), Point::new(100., 0.))],
            ..Path::default()
        };
        let result = trim(&path, [0., 0.5]).unwrap();
        let Command::Cubic(a, b, end) = result.commands[1] else { panic!("The trim flattened its input") };
        assert!((end.x - 50.).abs() < 1e-5 && (end.y - 60.).abs() < 1e-5);
        assert!(a.y > 0. && b.x < end.x);
    }
}
