use super::*;
use crate::facet::sample_node;
use std::collections::BTreeMap;

fn stack_doc(gap: f64, padding: [f64; 4], sizing: Sizing) -> Document {
    let mut doc = Document {
        reviews: Vec::new(),
        design_system: None,
        prototype: None,
        fd_compatibility: None,
        schema_version: 1,
        color_management: None,
        raster_profile: None,
        id: "d".into(),
        name: "d".into(),
        pages: Vec::new(),
        nodes: Default::default(),
        fonts: BTreeMap::new(),
        animations: Vec::new(),
    };
    let mut frame = sample_node("f", "frame");
    frame.sizing = Some(sizing);
    frame.layout = Some(Box::new(Layout {
        mode: Flow::Vertical,
        gap,
        padding,
        ..Default::default()
    }));
    let mut a = sample_node("a", "rectangle");
    a.width = 100.;
    a.height = 50.;
    let mut b = sample_node("b", "rectangle");
    b.width = 120.;
    b.height = 70.;
    frame.children = vec!["a".into(), "b".into()];
    doc.nodes.insert("f".into(), frame);
    doc.nodes.insert("a".into(), a);
    doc.nodes.insert("b".into(), b);
    doc.pages.push(crate::scene::Page {
        guides: vec![],
        id: "p".into(),
        name: "P".into(),
        children: vec!["f".into()],
        background: "#ffffff".into(),
        variable_modes: Default::default(),
    });
    doc
}

fn plain_hug() -> Sizing {
    Sizing {
        width: SizeMode::Hug,
        height: SizeMode::Hug,
        ..Default::default()
    }
}

#[test]
fn hug_fits_children_plus_gap_and_padding() {
    let mut doc = stack_doc(10., [5., 6., 7., 8.], plain_hug());
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    let f = &doc.nodes["f"];
    // padding = [top, right, bottom, left]: width pads = 8+6, height pads = 5+7.
    // cross (width): max(100,120) + 14 = 134; main (height): 50+70+10 + 12 = 142.
    assert!((f.width - 134.).abs() < 1e-9, "width {}", f.width);
    assert!((f.height - 142.).abs() < 1e-9, "height {}", f.height);
}

#[test]
fn hug_grows_to_minimum() {
    // containerMinSizeGrowth: min height 200 > intrinsic 142 → 200.
    let sizing = Sizing {
        min_height: 200.,
        ..plain_hug()
    };
    let mut doc = stack_doc(10., [0.; 4], sizing);
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    assert!(
        (doc.nodes["f"].height - 200.).abs() < 1e-9,
        "height {}",
        doc.nodes["f"].height
    );
}

#[test]
fn hug_caps_at_maximum() {
    let sizing = Sizing {
        max_width: 60.,
        ..plain_hug()
    };
    let mut doc = stack_doc(10., [0.; 4], sizing);
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    assert!(
        (doc.nodes["f"].width - 60.).abs() < 1e-9,
        "width {}",
        doc.nodes["f"].width
    );
}
