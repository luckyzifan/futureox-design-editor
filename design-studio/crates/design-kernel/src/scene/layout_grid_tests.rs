use super::*;

#[test]
fn tracks_derive_from_extent_with_margin_and_gutter() {
    let grid = LayoutGrid {
        axis: "column".into(),
        count: 3,
        gutter: 10.,
        margin: 20.,
        color: "#ff0000".into(),
        visible: true,
        opacity: 1.,
        alignment: None,
        section_size: None,
    };
    // (100 - 2*20 - 2*10) / 3 = 40/3
    let tracks = grid.tracks(100.);
    assert_eq!(tracks, vec![40. / 3., 10., 40. / 3., 10., 40. / 3.]);
    // uniform grids repeat the derived square cell on both axes
    let uniform = LayoutGrid {
        axis: "uniform".into(),
        count: 4,
        gutter: 0.,
        margin: 0.,
        ..grid
    };
    assert_eq!(uniform.tracks(200.), vec![50., 0., 50., 0., 50., 0., 50.]);
}

#[test]
fn validate_rejects_open_ranges_and_bad_colors() {
    let base = LayoutGrid {
        axis: "column".into(),
        count: 12,
        gutter: 20.,
        margin: 0.,
        color: "#00ff00".into(),
        visible: true,
        opacity: 0.5,
        alignment: None,
        section_size: None,
    };
    assert!(base.validate(None).is_ok());
    for bad in [
        LayoutGrid {
            axis: "diagonal".into(),
            ..base.clone()
        },
        LayoutGrid {
            count: 0,
            ..base.clone()
        },
        LayoutGrid {
            count: 65,
            ..base.clone()
        },
        LayoutGrid {
            gutter: -1.,
            ..base.clone()
        },
        LayoutGrid {
            gutter: f64::NAN,
            ..base.clone()
        },
        LayoutGrid {
            margin: f64::INFINITY,
            ..base.clone()
        },
        LayoutGrid {
            opacity: 1.5,
            ..base.clone()
        },
        LayoutGrid {
            color: "nope".into(),
            ..base.clone()
        },
    ] {
        assert!(bad.validate(None).is_err(), "{:?}", bad.axis);
    }
}
