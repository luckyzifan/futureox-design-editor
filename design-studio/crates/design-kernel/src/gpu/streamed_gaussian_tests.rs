use super::*;
use serde_json::json;
fn document() -> Document {
    serde_json::from_value(json!({"schemaVersion":20,"id":"large-blur","name":"large-blur","colorManagement":{"documentSpace":"srgb","referenceWhiteNits":203,"peakLuminanceNits":1000},
            "pages":[{"id":"p","name":"p","children":["ellipse"],"background":"#ffffff"}],"nodes":{"ellipse":{"id":"ellipse","kind":"ellipse","width":477.1432495117188,"height":264.1494750976562,
            "fills":[{"kind":"solid","color":"#59aeff"}],"effects":[{"kind":"gaussian-blur","radius":10.77823925018311,"color":"#000000"}]}}})).unwrap()
}
#[test]
fn wide_gaussian_streams_source_under_original_intermediate_budget() {
    let d = document();
    let mut e = Engine::new();
    e.load_document(&serde_json::to_string(&d).unwrap())
        .unwrap();
    let mut r = json!({"pageId":"p","width":514,"height":514,"view":{"x":-15000.,"y":-2000.,"zoom":64.},"rasterProfile":"figmaSubpixel","gpuViewport":{"x":0,"y":0,"w":514,"h":514}});
    assert!(e.compile_gpu_request(&r.to_string()).is_err());
    r["gpuGaussianRegions"] = json!(true);
    let scene = e.compile_gpu_request(&r.to_string()).unwrap();
    let plan = scene.nodes["ellipse"].gaussian_region.as_ref().unwrap();
    assert!(scene.extent.pixels() < 1_000_000);
    assert!(plan.source.pixels() > 16_777_216);
    assert!(u64::from(plan.source.w - 2 * plan.radii[0]) * u64::from(plan.source.h) <= 16_777_216);
    assert_eq!(
        plan.radii,
        crate::effects::gaussian_box_radii_region(10.77823925018311 * 64.).unwrap()
    );
    assert!(crate::effects::gaussian_box_radii(10.77823925018311 * 64.).is_err());
    assert!(crate::rational_filter::RationalKernel::uniform_box(plan.radii[0]).is_err());
    assert!(crate::rational_filter::RationalKernel::regional_box(plan.radii[0]).is_ok());
    r["view"]["y"] = json!(-8000.);
    let interior = e.compile_gpu_request(&r.to_string()).unwrap();
    assert!(interior.nodes["ellipse"].gaussian_region.is_none());
    assert!(interior.nodes["ellipse"].effects.is_empty());
    assert!(interior.nodes["ellipse"].rect.pixels() < 1_000_000);
    assert_eq!(
        e.doc.as_ref().unwrap().nodes["ellipse"].effects.len(),
        1,
        "authored effect stays intact"
    );
}
#[test]
fn reduced_gaussian_keeps_native_output_and_only_admits_broad_convex_sdr_sources() {
    let d = document();
    let original = serde_json::to_string(&d).unwrap();
    let mut e = Engine::new();
    e.load_document(&original).unwrap();
    let mut r = json!({"pageId":"p","width":514,"height":514,"view":{"x":-15000.,"y":-2000.,"zoom":64.},"rasterProfile":"figmaSubpixel",
            "gpuViewport":{"x":0,"y":0,"w":514,"h":514},"gpuGaussianRegions":true});
    // Factor 2 would exceed this recipe's unchanged 4M source-pixel cap.
    r["gpuGaussianReduction"] = json!(2);
    assert_eq!(
        e.compile_gpu_request(&r.to_string()).unwrap().nodes["ellipse"]
            .gaussian_region
            .as_ref()
            .unwrap()
            .factor,
        None
    );
    for factor in [4, 8] {
        r["gpuGaussianReduction"] = json!(factor);
        let scene = e.compile_gpu_request(&r.to_string()).unwrap();
        let node = &scene.nodes["ellipse"];
        let plan = node.gaussian_region.as_ref().unwrap();
        assert_eq!(plan.factor, Some(factor));
        assert_eq!(plan.full_output, Some(Rect::new(0, 0, 514, 514)));
        assert!(plan.source.pixels() <= 4_194_304);
        assert!(!node.fill.rect.empty());
        assert_eq!(node.fill.rect.intersect(plan.source), node.fill.rect);
        assert_eq!(node.effects[0].radius, d.nodes["ellipse"].effects[0].radius);
        assert_eq!(
            serde_json::to_string(e.doc.as_ref().unwrap()).unwrap(),
            original
        );
    }
    for invalid in [json!(1), json!(3), json!(-1), json!(true)] {
        r["gpuGaussianReduction"] = invalid;
        assert!(e.compile_gpu_request(&r.to_string()).is_err());
    }
    let mut hdr = d.clone();
    hdr.nodes.get_mut("ellipse").unwrap().fills[0].color = "color(srgb-linear 2 0 0)".into();
    e.load_document(&serde_json::to_string(&hdr).unwrap())
        .unwrap();
    r["gpuGaussianReduction"] = json!(4);
    assert_eq!(
        e.compile_gpu_request(&r.to_string()).unwrap().nodes["ellipse"]
            .gaussian_region
            .as_ref()
            .unwrap()
            .factor,
        None
    );
    let n = &d.nodes["ellipse"];
    let matrix = Transform([64., 0., 0., 64., 0., 0.]);
    let plan = gaussian_region_plan(n, matrix, Rect::new(0, 0, 32, 32)).unwrap();
    let mut thin = n.clone();
    thin.width = 1.;
    let paths = thin.paths().unwrap();
    assert!(reduced_gaussian_source(&thin, matrix, &plan, &paths.0, 4).is_none());
}
#[test]
fn wide_image_gaussian_preserves_source_support_and_never_uses_a_reduced_image_grid() {
    use base64::Engine as _;
    let mut png = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png, 2, 2);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&[
                255, 0, 0, 255, 0, 255, 0, 127, 0, 0, 255, 63, 255, 255, 255, 0,
            ])
            .unwrap();
    }
    let uri = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(png)
    );
    let mut d = document();
    let n = d.nodes.get_mut("ellipse").unwrap();
    n.fills[0].kind = "image".into();
    n.fills[0].image = Some(uri.into());
    n.transform = Transform([-1., 0., 0., 1., 477.1432495117188, 0.]);
    let original = serde_json::to_string(&d).unwrap();
    let mut e = Engine::new();
    e.load_document(&original).unwrap();
    let mut r = json!({"pageId":"p","width":514,"height":514,"view":{"x":-15000.,"y":-2000.,"zoom":64.},"rasterProfile":"figmaSubpixel","gpuViewport":{"x":0,"y":0,"w":514,"h":514}});
    assert!(e.compile_gpu_request(&r.to_string()).is_err());
    r["gpuGaussianRegions"] = json!(true);
    r["gpuGaussianReduction"] = json!(8);
    let scene = e.compile_gpu_request(&r.to_string()).unwrap();
    let node = &scene.nodes["ellipse"];
    let plan = node.gaussian_region.as_ref().unwrap();
    assert_eq!(plan.factor, None);
    assert_eq!(node.fills[0].kind, "image");
    assert_eq!(
        plan.radii,
        crate::effects::gaussian_box_radii_region(d.nodes["ellipse"].effects[0].radius * 64.)
            .unwrap()
    );
    assert!(scene.extent.pixels() < 1_000_000);
    assert!(plan.source.pixels() > 16_777_216);
    r["view"]["y"] = json!(-8000.);
    let interior = e.compile_gpu_request(&r.to_string()).unwrap();
    assert!(
        interior.nodes["ellipse"].gaussian_region.is_some(),
        "constant geometry cannot prove constant image colour"
    );
    assert_eq!(interior.nodes["ellipse"].effects[0].kind, "gaussian-blur");
    assert_eq!(
        serde_json::to_string(e.authored_document().unwrap()).unwrap(),
        original
    );
}
#[test]
fn dependent_and_oversized_streams_do_not_inherit_new_admission() {
    let d = document();
    let n = &d.nodes["ellipse"];
    let m = Transform([64., 0., 0., 64., 0., 0.]);
    let output = Rect::new(0, 0, 514, 514);
    assert!(gaussian_region_plan(n, m, output).is_some());
    let mut masked = n.clone();
    masked.mask = true;
    assert!(gaussian_region_plan(&masked, m, output).is_none());
    let mut clipped = n.clone();
    clipped.clip = true;
    assert!(gaussian_region_plan(&clipped, m, output).is_none());
    assert!(gaussian_region_plan(n, Transform([128., 0., 0., 128., 0., 0.]), output).is_none());
    assert!(gaussian_region_plan(n, m, Rect::new(0, 0, 1024, 1024)).is_none());
    assert!(gaussian_region_plan(n, m, Rect::new(1_048_000, 0, 514, 514)).is_none());
}
#[test]
fn imported_closed_ellipse_network_uses_reduced_gaussian() {
    let n: Node = serde_json::from_str(include_str!(
        "../../../../../testing/fixtures/design/topology-gaussian-leaf.json"
    ))
    .unwrap();
    let matrix = Transform([64., 0., 0., 64., 729000., 425000.]);
    let plan = gaussian_region_plan(&n, matrix, Rect::new(729087, 425471, 514, 514)).unwrap();
    let path = n.paths().unwrap().0;
    assert!(reduced_gaussian_source(&n, matrix, &plan, &path, 4).is_some());
}
#[test]
fn medium_gaussian_reduction_declines_thin_sources_without_changing_the_original_plan() {
    let mut d = document();
    d.nodes.get_mut("ellipse").unwrap().effects[0].radius = 4.619245529174805;
    let mut e = Engine::new();
    e.load_document(&serde_json::to_string(&d).unwrap())
        .unwrap();
    let mut options = json!({"pageId":"p","width":514,"height":514,"view":{"x":-15000.,"y":-200.,"zoom":64.},"rasterProfile":"figmaSubpixel",
            "gpuViewport":{"x":0,"y":0,"w":514,"h":514},"gpuGaussianRegions":true});
    assert!(
        e.compile_gpu_request(&options.to_string()).unwrap().nodes["ellipse"]
            .gaussian_region
            .is_none()
    );
    options["gpuGaussianReduction"] = json!(4);
    assert_eq!(
        e.compile_gpu_request(&options.to_string()).unwrap().nodes["ellipse"]
            .gaussian_region
            .as_ref()
            .unwrap()
            .factor,
        Some(4)
    );
    d.nodes.get_mut("ellipse").unwrap().width = 0.5;
    e.load_document(&serde_json::to_string(&d).unwrap())
        .unwrap();
    options["view"]["x"] = json!(0.);
    assert!(
        e.compile_gpu_request(&options.to_string()).unwrap().nodes["ellipse"]
            .gaussian_region
            .is_none()
    );
}
#[test]
fn source_filter_crop_keeps_the_shadow_and_native_sharp_geometry_separate() {
    let mut d = document();
    let n = d.nodes.get_mut("ellipse").unwrap();
    n.effects[0].kind = "inner-shadow".into();
    n.effects[0].radius = 60.;
    n.fills[0].opacity = 0.9;
    let mut engine = Engine::new();
    let authored = serde_json::to_string(&d).unwrap();
    engine.load_document(&authored).unwrap();
    let mut request = json!({"pageId":"p","width":514,"height":514,"view":{"x":-15000.,"y":-200.,"zoom":64.},
            "rasterProfile":"figmaSubpixel","gpuViewport":{"x":0,"y":0,"w":514,"h":514},"gpuGaussianRegions":true,"gpuSourceFilterFields":true});
    let plan = engine.compile_gpu_request(&request.to_string()).unwrap();
    let node = &plan.nodes["ellipse"];
    let field = node.source_filter_field.as_ref().unwrap();
    assert!(field.factor > 1 && field.input.pixels() <= 524288 && !field.masks.is_empty());
    assert!(node.rect.w < 1024 && node.rect.h < 1024);
    assert_eq!(node.effects[0].radius, 60.);
    assert_eq!(
        serde_json::to_string(engine.doc.as_ref().unwrap()).unwrap(),
        authored
    );
    request["gpuSourceFilterFields"] = json!(false);
    if let Ok(reference) = engine.compile_gpu_request(&request.to_string()) {
        assert!(
            reference
                .nodes
                .values()
                .all(|n| n.source_filter_field.is_none())
        );
    }
}
#[test]
fn overlapping_soft_children_keep_their_separate_gaussians_in_painter_order() {
    let mut doc = document();
    let mut group = doc.nodes["ellipse"].clone();
    group.id = "group".into();
    group.kind = "group".into();
    group.fills.clear();
    group.children = vec!["ellipse".into(), "second".into()];
    group.effects[0].radius = 8.24;
    let mut second = doc.nodes["ellipse"].clone();
    second.id = "second".into();
    second.fills[0].color = "color(srgb 1 0 0.125 / 0.53)".into();
    second.effects[0].radius = 6.;
    doc.pages[0].children = vec![group.id.clone()];
    doc.nodes.insert(group.id.clone(), group);
    doc.nodes.insert(second.id.clone(), second);
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let options = json!({"pageId":"p","width":514,"height":514,
            "view":{"x":-15000.,"y":-200.,"zoom":64.},"rasterProfile":"figmaSubpixel",
            "gpuViewport":{"x":0,"y":0,"w":514,"h":514},"gpuGaussianRegions":true,"gpuSourceFilterFields":true});
    let scene = engine.compile_gpu_request(&options.to_string()).unwrap();
    let field = scene.nodes["group"].source_filter_field.as_ref().unwrap();
    assert!(field.gaussian && field.input.pixels() <= 524288);
    assert_eq!(field.group_roots, ["ellipse", "second"]);
    assert!(scene.nodes["group"].children.is_empty());
    assert!(scene.nodes["second"].matrix.max_scale() < 64.);
    assert_eq!(scene.nodes["second"].effects[0].radius, 6.);
    assert_eq!(
        scene.nodes["second"].fills[0].color,
        "color(srgb 1 0 0.125 / 0.53)"
    );
    assert!(scene.colors.contains_key("color(srgb 1 0 0.125 / 0.53)"));
    assert_eq!(scene.nodes["second"].fill.sample_count, Some(4));
}
#[test]
fn a_group_shadow_samples_the_small_silhouette_and_draws_its_native_child() {
    let mut doc = document();
    let mut group = doc.nodes["ellipse"].clone();
    group.id = "shadow-group".into();
    group.kind = "group".into();
    group.fills.clear();
    group.children = vec!["ellipse".into()];
    group.effects[0].kind = "shadow".into();
    group.effects[0].radius = 5.;
    group.effects[0].x = 4.;
    let child = doc.nodes.get_mut("ellipse").unwrap();
    child.effects.clear();
    child.fills[0].opacity = 0.6;
    doc.pages[0].children = vec![group.id.clone()];
    doc.nodes.insert(group.id.clone(), group);
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let req = json!({"pageId":"p","width":514,"height":514,"view":{"x":-15000.,"y":-200.,"zoom":64.},
            "rasterProfile":"figmaSubpixel","gpuViewport":{"x":0,"y":0,"w":514,"h":514},
            "gpuGaussianRegions":true,"gpuSourceFilterFields":true});
    let scene = engine.compile_gpu_request(&req.to_string()).unwrap();
    let parent = &scene.nodes["shadow-group"];
    let field = parent.source_filter_field.as_ref().unwrap();
    assert!(!field.gaussian && field.factor > 1 && field.sharp_halo == 0);
    assert_eq!(parent.children, ["ellipse"]);
    assert_eq!(scene.nodes["ellipse"].matrix.max_scale(), 64.);
    assert_eq!(field.group_roots.len(), 1);
    assert_eq!(
        scene.nodes[&field.group_roots[0]].matrix.max_scale(),
        64. / f64::from(field.factor)
    );
    assert_eq!(engine.doc.as_ref().unwrap().nodes.len(), 2);
}
#[test]
fn pointwise_colour_controls_do_not_widen_a_siblings_source_shadow() {
    let mut doc = document();
    let mut adjusted = doc.nodes["ellipse"].clone();
    adjusted.id = "adjusted".into();
    adjusted.effects[0].kind = "color-controls".into();
    adjusted.effects[0].radius = 0.;
    adjusted.effects[0].color_controls = Some(crate::color_controls::ColorControls {
        brightness: 0.1,
        ..Default::default()
    });
    doc.pages[0].children.push(adjusted.id.clone());
    doc.nodes.insert(adjusted.id.clone(), adjusted);
    let node = doc.nodes.get_mut("ellipse").unwrap();
    node.effects[0].kind = "shadow".into();
    node.effects[0].radius = 60.;
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let req = json!({"pageId":"p","width":514,"height":514,"view":{"x":-15000.,"y":-200.,"zoom":64.},
            "rasterProfile":"figmaSubpixel","gpuViewport":{"x":0,"y":0,"w":514,"h":514},
            "gpuGaussianRegions":true,"gpuSourceFilterFields":true});
    let scene = engine.compile_gpu_request(&req.to_string()).unwrap();
    assert!(scene.extent.pixels() < 1_000_000);
    assert!(scene.nodes["ellipse"].source_filter_field.is_some());
    assert_eq!(scene.nodes["adjusted"].effects[0].kind, "color-controls");
}
#[test]
fn source_filter_stacks_preserve_order_and_reject_dependent_translucent_masks() {
    let mut doc = document();
    let node = doc.nodes.get_mut("ellipse").unwrap();
    let mut shadow = node.effects[0].clone();
    shadow.kind = "inner-shadow".into();
    shadow.radius = 8.;
    node.effects = vec![shadow.clone(), shadow.clone()];
    node.effects[0].spread = 2.;
    node.effects[1].radius = 15.;
    let request = json!({"pageId":"p","width":514,"height":514,
            "view":{"x":-15000.,"y":-200.,"zoom":64.},"rasterProfile":"figmaSubpixel",
            "gpuViewport":{"x":0,"y":0,"w":514,"h":514},"gpuGaussianRegions":true,"gpuSourceFilterFields":true});
    let compile = |doc: &Document| {
        let mut engine = Engine::new();
        engine
            .load_document(&serde_json::to_string(doc).unwrap())
            .unwrap();
        engine.compile_gpu_request(&request.to_string())
    };
    let scene = compile(&doc).unwrap();
    let field = scene.nodes["ellipse"].source_filter_field.as_ref().unwrap();
    assert_eq!(
        (field.effect_index, field.additional[0].effect_index),
        (0, 1)
    );
    assert_eq!(field.additional.len(), 1);
    doc.nodes.get_mut("ellipse").unwrap().fills[0].opacity = 0.5;
    let node = &doc.nodes["ellipse"];
    assert!(!source_filter::eligible(
        node,
        Transform([64., 0., 0., 64., 0., 0.]),
        Rect::new(0, 0, 514, 514)
    ));

    let node = doc.nodes.get_mut("ellipse").unwrap();
    node.effects[0].spread = 0.;
    node.effects[0].radius = 0.;
    node.effects[0].x = 3.;
    node.effects[1].kind = "shadow".into();
    let scene = compile(&doc).unwrap();
    let field = scene.nodes["ellipse"].source_filter_field.as_ref().unwrap();
    assert_eq!(field.effect_index, 1);
    assert!(field.additional.is_empty() && field.sharp_halo >= 192);

    doc.nodes.get_mut("ellipse").unwrap().effects[1].kind = "gaussian-blur".into();
    let scene = compile(&doc).unwrap();
    let field = scene.nodes["ellipse"].source_filter_field.as_ref().unwrap();
    assert!(field.gaussian && field.effect_index == 1 && field.sharp_halo == 0);
}
#[test]
fn diagonal_contours_certify_only_the_side_with_constant_winding() {
    let poly = crate::path::Contour {
        closed: true,
        points: vec![
            Point::new(0., 0.),
            Point::new(2000., 2000.),
            Point::new(2000., 0.),
        ],
    };
    assert_eq!(
        constant_contours(
            std::slice::from_ref(&poly),
            false,
            Rect::new(1200, 100, 16, 16)
        ),
        Some(true)
    );
    assert_eq!(
        constant_contours(
            std::slice::from_ref(&poly),
            false,
            Rect::new(100, 1200, 16, 16)
        ),
        Some(false)
    );
    assert_eq!(
        constant_contours(&[poly], false, Rect::new(400, 399, 16, 16)),
        None
    );
}
