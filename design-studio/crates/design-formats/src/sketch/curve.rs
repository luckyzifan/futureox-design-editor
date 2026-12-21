use crate::sketch::{Error, Layer, LayerKind, Result};
use serde_json::Value;

/// A neutral coordinate payload, not a second geometry implementation.
pub type Point = [f64; 2];
#[derive(Debug, Clone, PartialEq)]
pub struct CurvePoint {
    pub point: Point,
    /// Outgoing control point (Sketch curveFrom), in local pixel coordinates.
    pub outgoing: Option<Point>,
    /// Incoming control point (Sketch curveTo), in local pixel coordinates.
    pub incoming: Option<Point>,
}
#[derive(Debug, Clone, PartialEq)]
pub struct CurveContour {
    points: Vec<CurvePoint>,
    closed: bool,
}
/// Backend-owned path construction. Shared geometry/font/WebGPU adapters can
/// implement this interface without importing a Figma document or copying math.
/// Coordinates are layer-local; frame/rotation/paint/layout stay with the layer.
pub trait PathSink {
    type Error;
    fn move_to(&mut self, point: Point) -> std::result::Result<(), Self::Error>;
    fn line_to(&mut self, point: Point) -> std::result::Result<(), Self::Error>;
    fn cubic_to(
        &mut self,
        c1: Point,
        c2: Point,
        end: Point,
    ) -> std::result::Result<(), Self::Error>;
    fn close(&mut self) -> std::result::Result<(), Self::Error>;
}
fn number(value: Option<&Value>, name: &str) -> Result<f64> {
    value
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && v.abs() <= 1e7)
        .ok_or_else(|| Error::Invalid(format!("finite coordinate required: {name}")))
}
fn point(value: &Value) -> Result<Point> {
    if let Some(text) = value.as_str() {
        let text = text
            .trim()
            .strip_prefix('{')
            .and_then(|s| s.strip_suffix('}'))
            .ok_or_else(|| Error::Invalid("normalized point string".into()))?;
        let values: Vec<_> = text.split(',').collect();
        if values.len() != 2 {
            return Err(Error::Invalid("normalized point arity".into()));
        }
        let parse = |s: &str| {
            s.trim()
                .parse::<f64>()
                .ok()
                .filter(|v| v.is_finite() && v.abs() <= 1e7)
                .ok_or_else(|| Error::Invalid("normalized point coordinate".into()))
        };
        Ok([parse(values[0])?, parse(values[1])?])
    } else {
        Ok([number(value.get("x"), "x")?, number(value.get("y"), "y")?])
    }
}
impl CurveContour {
    pub fn points(&self) -> &[CurvePoint] {
        &self.points
    }
    pub fn is_closed(&self) -> bool {
        self.closed
    }
    pub fn from_layer(layer: &Layer) -> Result<Self> {
        if layer.kind() != LayerKind::ShapePath {
            return Err(Error::Unsupported("layer is not a native shapePath".into()));
        }
        let fields = layer.fields();
        let frame = fields
            .get("frame")
            .ok_or_else(|| Error::Missing("shape frame".into()))?;
        let width = number(frame.get("width"), "width")?;
        let height = number(frame.get("height"), "height")?;
        if width < 0. || height < 0. {
            return Err(Error::Invalid("negative shape size".into()));
        }
        let raw = path_field(fields, "points")
            .and_then(Value::as_array)
            .ok_or_else(|| Error::Missing("curve points".into()))?;
        if raw.len() > 10_000 {
            return Err(Error::Limit("curve points"));
        }
        let scaled = |v: &Value| -> Result<Point> {
            let p = point(v)?;
            let out = [p[0] * width, p[1] * height];
            if out.iter().any(|v| !v.is_finite() || v.abs() > 1e7) {
                return Err(Error::Limit("local coordinate"));
            }
            Ok(out)
        };
        let mut points = Vec::with_capacity(raw.len());
        for value in raw {
            let position = scaled(
                value
                    .get("point")
                    .ok_or_else(|| Error::Missing("curve point".into()))?,
            )?;
            let control = |flag: &str, key: &str| -> Result<Option<Point>> {
                let enabled = match value.get(flag) {
                    None => false,
                    Some(v) => v
                        .as_bool()
                        .ok_or_else(|| Error::Invalid(format!("{flag} is not boolean")))?,
                };
                if enabled {
                    Ok(Some(scaled(
                        value.get(key).ok_or_else(|| Error::Missing(key.into()))?,
                    )?))
                } else {
                    Ok(None)
                }
            };
            points.push(CurvePoint {
                point: position,
                outgoing: control("hasCurveFrom", "curveFrom")?,
                incoming: control("hasCurveTo", "curveTo")?,
            });
        }
        let closed = match path_field(fields, "isClosed") {
            None => false,
            Some(v) => v
                .as_bool()
                .ok_or_else(|| Error::Invalid("isClosed is not boolean".into()))?,
        };
        Ok(Self { points, closed })
    }
    pub fn emit<S: PathSink>(&self, sink: &mut S) -> std::result::Result<(), S::Error> {
        let Some(first) = self.points.first() else {
            return Ok(());
        };
        sink.move_to(first.point)?;
        let edges = if self.closed {
            self.points.len()
        } else {
            self.points.len().saturating_sub(1)
        };
        for index in 0..edges {
            let start = &self.points[index];
            let end = &self.points[(index + 1) % self.points.len()];
            match (start.outgoing, end.incoming) {
                (Some(c1), Some(c2)) => sink.cubic_to(c1, c2, end.point)?,
                (Some(h), None) | (None, Some(h)) => {
                    // Sketch (MSPath / CoreGraphics) evaluates single-handle
                    // segments as quadratic Bezier Q(P0, H, P1); degree-elevate
                    // to the exact equivalent cubic Bezier.
                    let c1 = [
                        start.point[0] + (h[0] - start.point[0]) * (2. / 3.),
                        start.point[1] + (h[1] - start.point[1]) * (2. / 3.),
                    ];
                    let c2 = [
                        end.point[0] + (h[0] - end.point[0]) * (2. / 3.),
                        end.point[1] + (h[1] - end.point[1]) * (2. / 3.),
                    ];
                    sink.cubic_to(c1, c2, end.point)?;
                }
                (None, None) => sink.line_to(end.point)?,
            }
        }
        if self.closed {
            sink.close()?;
        }
        Ok(())
    }
}

/// Older Sketch archives wrap shape path points and closure in a path object.
/// Modern top-level fields stay authoritative when both forms are present.
pub fn path_field<'a>(fields: &'a serde_json::Map<String, Value>, key: &str) -> Option<&'a Value> {
    fields.get(key).or_else(|| fields.get("path")?.get(key))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct Recorder(Vec<(&'static str, Vec<Point>)>);
    impl PathSink for Recorder {
        type Error = ();
        fn move_to(&mut self, p: Point) -> std::result::Result<(), ()> {
            self.0.push(("M", vec![p]));
            Ok(())
        }
        fn line_to(&mut self, p: Point) -> std::result::Result<(), ()> {
            self.0.push(("L", vec![p]));
            Ok(())
        }
        fn cubic_to(&mut self, c1: Point, c2: Point, end: Point) -> std::result::Result<(), ()> {
            self.0.push(("C", vec![c1, c2, end]));
            Ok(())
        }
        fn close(&mut self) -> std::result::Result<(), ()> {
            self.0.push(("Z", vec![]));
            Ok(())
        }
    }

    #[test]
    fn single_handle_segments_degree_elevate_quadratic_bezier() {
        let contour = CurveContour {
            points: vec![
                CurvePoint {
                    point: [0., 0.],
                    outgoing: None,
                    incoming: None,
                },
                CurvePoint {
                    point: [90., 0.],
                    outgoing: Some([90., 60.]),
                    incoming: Some([30., 60.]),
                },
                CurvePoint {
                    point: [90., 90.],
                    outgoing: None,
                    incoming: None,
                },
            ],
            closed: false,
        };
        let mut sink = Recorder::default();
        contour.emit(&mut sink).unwrap();
        assert_eq!(sink.0.len(), 3);
        // Edge 0: P0=(0,0), H=(30,60), P1=(90,0) -> C1=(20,40), C2=(50,40)
        assert_eq!(sink.0[1].0, "C");
        assert_eq!(sink.0[1].1, vec![[20., 40.], [50., 40.], [90., 0.]]);
        // Edge 1: P0=(90,0), H=(90,60), P1=(90,90) -> C1=(90,40), C2=(90,70)
        assert_eq!(sink.0[2].0, "C");
        assert_eq!(sink.0[2].1, vec![[90., 40.], [90., 70.], [90., 90.]]);
    }
}
