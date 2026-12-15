//! A partial ellipse has two radial cuts. Fillet the intersections with
//! the outer and inner ellipse without tessellating the surviving arcs.
use super::{Command, EllipseArc, Path, Point, ellipse_arc};
use std::f64::consts::{FRAC_PI_2, TAU};

struct Join {
    trim: f64,
    tangent: Point,
    edge: Point,
    center: Point,
    radius: f64,
}

impl Join {
    fn turn(&self, from: Point, to: Point) -> Command {
        let angle = |p: Point| (p.y - self.center.y).atan2(p.x - self.center.x);
        let start = angle(from);
        let delta = angle(to) - start;
        Command::Arc {
            center: self.center,
            radius: Point::new(self.radius, self.radius),
            start,
            sweep: delta.sin().atan2(delta.cos()),
        }
    }
}

// The circle center lies on the normal to the ellipse and one radius
// from the radial line. Solve for the ellipse parameter, never the polar
// angle (these coincide only for a circle). Reserve half of each edge
// for its other corner. Too-large requested radii are clamped locally.
fn join(
    c: Point,
    a: f64,
    direction: f64,
    span: f64,
    hole: f64,
    inner: bool,
    requested: f64,
) -> Option<Join> {
    let scale = if inner { hole } else { 1.0 };
    let (rx, ry) = (c.x * scale, c.y * scale);
    let (vx, vy) = (c.x * a.cos(), c.y * a.sin());
    let len = vx.hypot(vy);
    if len <= 0. || rx <= 0. || ry <= 0. {
        return None;
    }
    let (ux, uy) = (vx / len, vy / len);
    let (nx, ny) = (-direction * uy, direction * ux);
    let max_trim = (span / 2.).min(FRAC_PI_2);
    let evaluate = |t: f64, r: f64| {
        let (sin, cos) = (a + direction * t).sin_cos();
        let (gx, gy) = (ry * cos, rx * sin);
        let length = gx.hypot(gy);
        let offset = if inner { r } else { -r } / length;
        let (x, y) = (rx * cos, ry * sin);
        let (cx, cy) = (x + offset * gx, y + offset * gy);
        let along = cx * ux + cy * uy;
        let join = Join {
            trim: t,
            tangent: Point::new(c.x + x, c.y + y),
            edge: Point::new(c.x + ux * along, c.y + uy * along),
            center: Point::new(c.x + cx, c.y + cy),
            radius: r,
        };
        (cx * nx + cy * ny - r, along, join)
    };
    let fit = |r: f64| {
        let (mut lo, mut hi) = (0., max_trim);
        if evaluate(hi, r).0 < 0. {
            return None;
        }
        for _ in 0..44 {
            let mid = (lo + hi) / 2.;
            if evaluate(mid, r).0 < 0. {
                lo = mid
            } else {
                hi = mid
            }
        }
        let (_, along, j) = evaluate(hi, r);
        let remaining = if inner {
            along - len * hole
        } else {
            len - along
        };
        (remaining >= 0. && remaining <= len * (1. - hole) / 2.).then_some(j)
    };
    let mut hi = requested.min(len * (1. - hole));
    if !inner {
        // Keep the inward parallel ellipse regular so the root is unique.
        hi = hi.min(rx.min(ry).powi(2) / rx.max(ry));
    }
    if let Some(j) = fit(hi) {
        return Some(j);
    }
    let mut best = None;
    let mut lo = 0.;
    for _ in 0..32 {
        let mid = (lo + hi) / 2.;
        if let Some(j) = fit(mid) {
            best = Some(j);
            lo = mid
        } else {
            hi = mid
        }
    }
    best
}

pub fn rounded_ellipse_arc(w: f64, h: f64, arc: EllipseArc, radius: f64) -> Path {
    let span = arc.sweep_angle.abs();
    if radius <= 0. || span == 0. || span >= TAU || arc.inner_radius >= 1. {
        return ellipse_arc(w, h, arc);
    }
    let c = Point::new(w / 2., h / 2.);
    let sign = arc.sweep_angle.signum();
    let start = arc.start_angle;
    let end = start + arc.sweep_angle;
    let pair = |inner| {
        Some((
            join(c, start, sign, span, arc.inner_radius, inner, radius)?,
            join(c, end, -sign, span, arc.inner_radius, inner, radius)?,
        ))
    };
    let Some((a, b)) = pair(false) else {
        return ellipse_arc(w, h, arc);
    };
    let mut commands = vec![
        Command::Move(a.edge),
        a.turn(a.edge, a.tangent),
        Command::Arc {
            center: c,
            radius: c,
            start: start + sign * a.trim,
            sweep: sign * (span - a.trim - b.trim).max(0.),
        },
        b.turn(b.tangent, b.edge),
    ];
    if arc.inner_radius > 0. {
        let Some((i, j)) = pair(true) else {
            return ellipse_arc(w, h, arc);
        };
        commands.extend([
            Command::Line(j.edge),
            j.turn(j.edge, j.tangent),
            Command::Arc {
                center: c,
                radius: Point::new(c.x * arc.inner_radius, c.y * arc.inner_radius),
                start: end - sign * j.trim,
                sweep: -sign * (span - i.trim - j.trim).max(0.),
            },
            i.turn(i.tangent, i.edge),
        ]);
    } else {
        commands.push(Command::Line(c));
    }
    commands.push(Command::Close);
    Path {
        commands,
        ..Path::default()
    }
}
