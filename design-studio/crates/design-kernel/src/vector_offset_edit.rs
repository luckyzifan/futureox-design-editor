use crate::{
    boolean::{Operation, boolean_with_rules},
    bounds::{Bounds, paths_bounds},
    math::Transform,
    path::{Command, Path},
    scene::Node,
    stroke::outline,
    vector_geometry::VectorGeometry,
};
use serde::Serialize;

#[derive(Serialize)]
pub(crate) struct PreparedOffset {
    bounds: Bounds,
    geometry: VectorGeometry,
}

fn square_path(source: &Node, amount: f64) -> Result<Path, String> {
    const TOLERANCE: f64 = 0.005;
    let (fill, stroke) = source.paths()?;
    let contours = fill.flatten(Transform::default(), TOLERANCE)?;
    let lines = stroke.flatten(Transform::default(), TOLERANCE)?;
    let outline = outline(&lines, amount.abs() * 2., "round", "miter", TOLERANCE)?;
    let contours = if contours.is_empty() {
        if amount < 0. {
            return Err("Open paths require a positive offset".into());
        }
        boolean_with_rules(&[outline], Operation::Union, &[false])?
    } else {
        let operation = if amount > 0. {
            Operation::Union
        } else {
            Operation::Subtract
        };
        boolean_with_rules(
            &[contours, outline],
            operation,
            &[source.fill_even_odd(), false],
        )?
    };
    let mut path = Path::default();
    for contour in contours {
        path.commands
            .extend(Path::polygon(&contour.points, true).commands);
    }
    Ok(path)
}

pub(crate) fn prepare(source: &Node, amount: f64, square: bool) -> Result<PreparedOffset, String> {
    if !amount.is_finite() || amount == 0. || amount.abs() > 10000. {
        return Err("Invalid path offset".into());
    }
    if source.vector_brush.is_some()
        || source.dynamic_stroke.is_some()
        || !source.children.is_empty()
    {
        return Err("Offset requires independent path geometry".into());
    }
    let mut probe = source.clone();
    probe.path_offset = 0.;
    let mut path = if square {
        square_path(&probe, amount)?
    } else {
        // Use the existing round offset geometry and its export tolerances.
        probe.path_offset = amount;
        probe.paths()?.0
    };
    let bounds = paths_bounds(&path, &path, Transform::default())
        .filter(|bounds| bounds.width > 0. && bounds.height > 0.)
        .ok_or("Offset leaves no path")?;
    for command in &mut path.commands {
        match command {
            Command::Move(point) | Command::Line(point) => {
                point.x -= bounds.x;
                point.y -= bounds.y;
            }
            Command::Close => {}
            _ => return Err("Unexpected offset geometry".into()),
        }
    }
    let rule = if probe.fill_even_odd() {
        "evenodd"
    } else {
        "nonzero"
    };
    Ok(PreparedOffset {
        bounds,
        geometry: VectorGeometry::from_paths(&path, &path, rule)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_offset_joins_fit_the_rectangle_and_only_round_adds_arc_samples() {
        let mut source = crate::facet::sample_node("offset", "rectangle");
        source.width = 100.;
        source.height = 90.;
        let round = prepare(&source, 5., false).unwrap();
        let square = prepare(&source, 5., true).unwrap();
        assert!(round.geometry.fill.len() > square.geometry.fill.len());
        for result in [round, square] {
            let Bounds {
                x,
                y,
                width,
                height,
            } = result.bounds;
            for (actual, expected) in [x, y, width, height]
                .into_iter()
                .zip([-5., -5., 110., 100.])
            {
                assert!((actual - expected).abs() < 1e-6);
            }
        }
        let inset = prepare(&source, -5., true).unwrap().bounds;
        assert!((inset.width - 90.).abs() < 1e-6);
        assert!((inset.height - 80.).abs() < 1e-6);
        assert!(prepare(&source, -100., true).is_err());
    }
}
