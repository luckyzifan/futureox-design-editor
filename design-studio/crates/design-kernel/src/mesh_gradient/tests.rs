use super::*;

fn sample_mesh_paint() -> Paint {
    Paint {
        transform: None,
        id: "m1".into(),
        kind: "mesh".into(),
        color: "#ff0000".into(),
        opacity: 1.0,
        visible: true,
        angle: 0.0,
        stops: Vec::new(),
        image: None,
        video: None,
        video_settings: None,
        fit: "cover".into(),
        blend: "normal".into(),
        adjust: None,
        tile: None,
        color_interpolation: None,
        spread_method: None,
        source_node_id: None,
        mesh: Some(Box::new(MeshGradient {
            rows: 2,
            columns: 2,
            points: vec![
                MeshPoint {
                    x: 0.0,
                    y: 0.0,
                    color: "#ff0000".into(),
                    opacity: 1.0,
                },
                MeshPoint {
                    x: 1.0,
                    y: 0.0,
                    color: "#00ff00".into(),
                    opacity: 1.0,
                },
                MeshPoint {
                    x: 0.0,
                    y: 1.0,
                    color: "#0000ff".into(),
                    opacity: 1.0,
                },
                MeshPoint {
                    x: 1.0,
                    y: 1.0,
                    color: "#ffff00".into(),
                    opacity: 1.0,
                },
            ],
        })),
        shader: None,
    }
}

#[test]
fn mesh_sampler_matches_corners_and_warped_interior() {
    let mut p = sample_mesh_paint();
    // Warp top-right corner inward to (0.7, 0.2)
    p.mesh.as_mut().unwrap().points[1].x = 0.7;
    p.mesh.as_mut().unwrap().points[1].y = 0.2;
    let sampler = MeshSampler::new(
        &p,
        None,
        [100.0, 100.0],
        Transform::default(),
        Rect::new(0, 0, 100, 100),
        None,
    )
    .unwrap();
    let tl = sampler.sample_uv(Point::new(0.0, 0.0));
    assert!((tl.0[0] - 1.0).abs() < 1e-4 && tl.0[1].abs() < 1e-4);
    let tr = sampler.sample_uv(Point::new(0.7, 0.2));
    assert!(tr.0[0].abs() < 1e-4 && (tr.0[1] - 1.0).abs() < 1e-4);
    let uri = rasterize_mesh_png_data_uri(&p, None, 64, 64).unwrap();
    assert!(uri.starts_with("data:image/png;base64,"));
}

#[test]
fn issue_2637_mesh_gpu_keeps_high_res_and_hdr_colors_above_pq_ceiling() {
    let mut p = sample_mesh_paint();
    for pt in &mut p.mesh.as_mut().unwrap().points {
        pt.color = "color(srgb-linear 100 0 0)".into();
    }
    let settings = ColorSettings::default();
    let uri = rasterize_mesh_png_data_uri(&p, Some(settings), 32, 32)
        .expect("HDR vertex color above PQ ceiling must bake cleanly");
    let raw = STANDARD.decode(uri.split_once(',').unwrap().1).unwrap();
    let (decoded, _bytes) = decode_extended_hdr_png_chunk(&raw, settings, |_, _| Ok(()))
        .expect("lossless foXf HDR chunk should decode")
        .expect("foXf chunk should be present");
    assert_eq!((decoded.rect.w, decoded.rect.h), (32, 32));
    assert!(
        (decoded.pixels[0].0[0] - 100.0).abs() < 1e-3 && decoded.pixels[0].0[3] == 1.0,
        "decoded HDR pixel={:?}",
        decoded.pixels[0]
    );

    let doc_json = serde_json::json!({
        "schemaVersion": 38,
        "id": "mesh-hdr-2637",
        "name": "mesh-hdr-2637",
        "colorManagement": {
            "documentSpace": "srgb",
            "referenceWhiteNits": 203.0,
            "peakLuminanceNits": 1000.0
        },
        "pages": [{ "id": "p", "name": "p", "children": ["card"], "background": "#ffffff" }],
        "nodes": {
            "card": {
                "id": "card",
                "kind": "rectangle",
                "width": 1000.0,
                "height": 1000.0,
                "fills": [p]
            }
        }
    })
    .to_string();
    let mut engine = crate::Engine::new();
    engine.load_document(&doc_json).unwrap();
    let opts: crate::RenderOptions = serde_json::from_value(serde_json::json!({
        "pageId": "p",
        "width": 1000,
        "height": 1000,
        "view": { "x": 0.0, "y": 0.0, "zoom": 1.0 },
        "transparent": false,
        "grid": false,
        "rasterProfile": "analytic"
    }))
    .unwrap();
    let gpu = engine
        .compile_gpu(&opts)
        .expect("compile_gpu must succeed for 1000x1000 HDR mesh");
    let gpu_uri = gpu.nodes["card"].fills[0].image.as_deref().unwrap();
    let gpu_raw = STANDARD.decode(gpu_uri.split_once(',').unwrap().1).unwrap();
    let reader = png::Decoder::new(std::io::Cursor::new(&gpu_raw))
        .read_info()
        .unwrap();
    assert_eq!(
        (reader.info().width, reader.info().height),
        (1000, 1000),
        "1000x1000 mesh should not be downsampled to 256x256"
    );
}

#[test]
fn resized_mesh_preserves_rgb_of_transparent_vertices() {
    let mesh = MeshGradient {
        rows: 2,
        columns: 2,
        points: vec![
            MeshPoint {
                x: 0.0,
                y: 0.0,
                color: "#ff0000".into(),
                opacity: 0.0,
            },
            MeshPoint {
                x: 1.0,
                y: 0.0,
                color: "#ff0000".into(),
                opacity: 0.0,
            },
            MeshPoint {
                x: 0.0,
                y: 1.0,
                color: "#ff0000".into(),
                opacity: 0.0,
            },
            MeshPoint {
                x: 1.0,
                y: 1.0,
                color: "#ff0000".into(),
                opacity: 0.0,
            },
        ],
    };
    for settings in [Some(ColorSettings::default()), None] {
        let resized = mesh.resized(3, 3, settings).unwrap();
        let center = &resized.points[4];
        assert_eq!((center.x, center.y), (0.5, 0.5));
        assert_eq!(center.color, "color(srgb 1 0 0)");
        assert_eq!(center.opacity, 0.0);
    }
}

fn bits_point(p: Point) -> (u64, u64) {
    (p.x.to_bits(), p.y.to_bits())
}

fn reference_eval_pos(patch: &Patch, s: f64, t: f64) -> Point {
    let a = patch.p00.lerp(patch.p10, s);
    let b = patch.p01.lerp(patch.p11, s);
    a.lerp(b, t)
}

fn reference_eval_color(colors: [Pixel; 4], s: f64, t: f64) -> Pixel {
    let [c00, c10, c01, c11] = colors;
    let hs = smoothstep(s);
    let ht = smoothstep(t);
    let out = std::array::from_fn(|i| {
        let top = c00.0[i] + (c10.0[i] - c00.0[i]) * hs;
        let bot = c01.0[i] + (c11.0[i] - c01.0[i]) * hs;
        top + (bot - top) * ht
    });
    Pixel(out)
}

fn reference_invert(patch: &Patch, q: Point) -> Option<(f64, f64)> {
    const EPS: f64 = 1e-4;
    if q.x < patch.min_x - EPS
        || q.x > patch.max_x + EPS
        || q.y < patch.min_y - EPS
        || q.y > patch.max_y + EPS
    {
        return None;
    }
    let e = patch.p10 - patch.p00;
    let f = patch.p01 - patch.p00;
    let g = patch.p00 - patch.p10 + patch.p11 - patch.p01;
    let h = q - patch.p00;
    let a = -f.cross(g);
    let b = h.cross(g) - f.cross(e);
    let c = h.cross(e);
    let mut candidates = [f64::NAN; 2];
    let mut count = 0usize;
    if a.abs() < 1e-10 {
        if b.abs() > 1e-12 {
            candidates[0] = -c / b;
            count = 1;
        } else {
            let a_s = -e.cross(g);
            let b_s = h.cross(g) - e.cross(f);
            let c_s = h.cross(f);
            if a_s.abs() < 1e-10 && b_s.abs() > 1e-12 {
                let s = -c_s / b_s;
                let col = f + g * s;
                let denom = col.dot(col);
                if denom > 1e-12 {
                    let t = (q - (patch.p00 + e * s)).dot(col) / denom;
                    if (-EPS..=1.0 + EPS).contains(&s) && (-EPS..=1.0 + EPS).contains(&t) {
                        return Some((s.clamp(0.0, 1.0), t.clamp(0.0, 1.0)));
                    }
                }
            }
        }
    } else {
        let disc = b * b - 4.0 * a * c;
        if disc >= -1e-10 {
            let root = disc.max(0.0).sqrt();
            candidates[0] = (-b - root) / (2.0 * a);
            candidates[1] = (-b + root) / (2.0 * a);
            count = 2;
        }
    }
    let mut best: Option<(f64, f64, f64)> = None;
    for &t in &candidates[..count] {
        if !(-1e-3..=1.001).contains(&t) {
            continue;
        }
        let row_vec = e + g * t;
        let denom = row_vec.dot(row_vec);
        let s = if denom > 1e-12 {
            (q - (patch.p00 + f * t)).dot(row_vec) / denom
        } else {
            0.5
        };
        if !(-1e-3..=1.001).contains(&s) {
            continue;
        }
        let sc = s.clamp(0.0, 1.0);
        let tc = t.clamp(0.0, 1.0);
        let diff = patch.eval_pos(sc, tc) - q;
        let err = diff.dot(diff);
        if err <= 1e-6 && best.is_none_or(|b| err < b.2) {
            best = Some((sc, tc, err));
        }
    }
    best.map(|(s, t, _)| (s, t))
}

fn reference_project(patch: &Patch, q: Point) -> (f64, f64, f64) {
    let mut s = 0.5_f64;
    let mut t = 0.5_f64;
    for _ in 0..4 {
        let pos = patch.eval_pos(s, t);
        let r = q - pos;
        let ds = patch.p00.lerp(patch.p01, t) * -1.0 + patch.p10.lerp(patch.p11, t);
        let dt = patch.p00.lerp(patch.p10, s) * -1.0 + patch.p01.lerp(patch.p11, s);
        let det = ds.cross(dt);
        if det.abs() > 1e-10 {
            let step_s = r.cross(dt) / det;
            let step_t = ds.cross(r) / det;
            s = (s + step_s).clamp(0.0, 1.0);
            t = (t + step_t).clamp(0.0, 1.0);
        } else {
            break;
        }
    }
    let mut best_s = s;
    let mut best_t = t;
    let d0 = patch.eval_pos(s, t) - q;
    let mut best_d2 = d0.dot(d0);
    let check_seg = |a: Point,
                     b: Point,
                     map: fn(f64) -> (f64, f64),
                     best_s: &mut f64,
                     best_t: &mut f64,
                     best_d2: &mut f64| {
        let ab = b - a;
        let denom = ab.dot(ab);
        let u = if denom > 1e-12 {
            ((q - a).dot(ab) / denom).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let (cs, ct) = map(u);
        let diff = a.lerp(b, u) - q;
        let d2 = diff.dot(diff);
        if d2 < *best_d2 {
            *best_s = cs;
            *best_t = ct;
            *best_d2 = d2;
        }
    };
    check_seg(
        patch.p00,
        patch.p10,
        |u| (u, 0.0),
        &mut best_s,
        &mut best_t,
        &mut best_d2,
    );
    check_seg(
        patch.p01,
        patch.p11,
        |u| (u, 1.0),
        &mut best_s,
        &mut best_t,
        &mut best_d2,
    );
    check_seg(
        patch.p00,
        patch.p01,
        |u| (0.0, u),
        &mut best_s,
        &mut best_t,
        &mut best_d2,
    );
    check_seg(
        patch.p10,
        patch.p11,
        |u| (1.0, u),
        &mut best_s,
        &mut best_t,
        &mut best_d2,
    );
    (best_s, best_t, best_d2)
}

#[test]
fn cached_patch_geometry_matches_direct_bilinear_formulas_bit_for_bit() {
    let meshes = [
        MeshGradient {
            rows: 2,
            columns: 2,
            points: vec![
                MeshPoint {
                    x: 0.0,
                    y: 0.0,
                    color: "#ff0000".into(),
                    opacity: 1.0,
                },
                MeshPoint {
                    x: 0.8,
                    y: 0.15,
                    color: "#00ff00".into(),
                    opacity: 0.8,
                },
                MeshPoint {
                    x: 0.1,
                    y: 0.9,
                    color: "#0000ff".into(),
                    opacity: 0.5,
                },
                MeshPoint {
                    x: 1.0,
                    y: 1.0,
                    color: "#ffff00".into(),
                    opacity: 1.0,
                },
            ],
        },
        MeshGradient {
            rows: 2,
            columns: 2,
            points: vec![
                MeshPoint {
                    x: 0.1,
                    y: 0.2,
                    color: "#112233".into(),
                    opacity: 1.0,
                },
                MeshPoint {
                    x: 1.1,
                    y: 0.2,
                    color: "#445566".into(),
                    opacity: 0.7,
                },
                MeshPoint {
                    x: 0.1,
                    y: 0.2,
                    color: "#778899".into(),
                    opacity: 0.9,
                },
                MeshPoint {
                    x: 1.1,
                    y: 0.2,
                    color: "#aabbcc".into(),
                    opacity: 0.3,
                },
            ],
        },
    ];
    for mesh in &meshes {
        let colors: Vec<Pixel> = mesh
            .points
            .iter()
            .map(|pt| crate::color::pixel(None, &pt.color, pt.opacity as f32).unwrap())
            .collect();
        let patches = mesh.patches(None).unwrap();
        for patch in &patches {
            let corners = [colors[0], colors[1], colors[2], colors[3]];
            let e = patch.p10 - patch.p00;
            let f = patch.p01 - patch.p00;
            let g = patch.p00 - patch.p10 + patch.p11 - patch.p01;
            assert_eq!(bits_point(patch.e), bits_point(e));
            assert_eq!(bits_point(patch.f), bits_point(f));
            assert_eq!(bits_point(patch.df_bot), bits_point(patch.p11 - patch.p01));
            assert_eq!(bits_point(patch.g), bits_point(g));
            assert_eq!(patch.quad_a.to_bits(), (-f.cross(g)).to_bits());
            assert_eq!(patch.cross_fe.to_bits(), f.cross(e).to_bits());
            assert_eq!(patch.quad_a_s.to_bits(), (-e.cross(g)).to_bits());
            assert_eq!(patch.cross_ef.to_bits(), e.cross(f).to_bits());
            for i in 0..4 {
                assert_eq!(
                    patch.dc_top[i].to_bits(),
                    (corners[1].0[i] - corners[0].0[i]).to_bits()
                );
                assert_eq!(
                    patch.dc_bot[i].to_bits(),
                    (corners[3].0[i] - corners[2].0[i]).to_bits()
                );
            }
            for (si, s) in [-0.25, 0.0, 0.125, 0.5, 0.875, 1.0, 1.25]
                .into_iter()
                .enumerate()
            {
                for (ti, t) in [-0.25, 0.0, 0.25, 0.5, 1.0, 1.2].into_iter().enumerate() {
                    let actual = patch.eval_pos(s, t);
                    let expected = reference_eval_pos(patch, s, t);
                    assert_eq!(bits_point(actual), bits_point(expected), "{si},{ti}");
                    let actual = patch.eval_color(s, t);
                    let expected = reference_eval_color(corners, s, t);
                    assert_eq!(
                        actual.0.map(f32::to_bits),
                        expected.0.map(f32::to_bits),
                        "{si},{ti}"
                    );
                }
            }
            for yi in -2..=12 {
                for xi in -2..=12 {
                    let q = Point::new(f64::from(xi) / 10.0, f64::from(yi) / 10.0);
                    let actual = patch.invert_inside(q);
                    let expected = reference_invert(patch, q);
                    assert_eq!(
                        actual.map(|(s, t)| (s.to_bits(), t.to_bits())),
                        expected.map(|(s, t)| (s.to_bits(), t.to_bits())),
                        "{xi},{yi}"
                    );
                    let actual = patch.project_clamped(q);
                    let expected = reference_project(patch, q);
                    assert_eq!(
                        (actual.0.to_bits(), actual.1.to_bits(), actual.2.to_bits()),
                        (
                            expected.0.to_bits(),
                            expected.1.to_bits(),
                            expected.2.to_bits()
                        ),
                        "{xi},{yi}"
                    );
                }
            }
        }
    }
}

#[test]
fn mesh_validate_and_rasterize_fail_closed_on_zero_dims_wrong_kind_and_invalid_settings() {
    let valid_paint = sample_mesh_paint();
    let mesh = valid_paint.mesh.as_deref().unwrap();

    // MeshGradient::validate must validate ColorSettings.
    let bad_settings = ColorSettings {
        reference_white_nits: f64::NAN,
        ..ColorSettings::default()
    };
    assert!(mesh.validate(Some(bad_settings)).is_err());
    assert!(validate_paint_mesh(&valid_paint, Some(bad_settings)).is_err());
    assert!(mesh.validate(Some(ColorSettings::default())).is_ok());

    // rasterize_mesh_png_data_uri must reject zero width or height instead of clamping to 8x8.
    assert!(rasterize_mesh_png_data_uri(&valid_paint, None, 0, 0).is_err());
    assert!(rasterize_mesh_png_data_uri(&valid_paint, None, 0, 32).is_err());
    assert!(rasterize_mesh_png_data_uri(&valid_paint, None, 32, 0).is_err());

    // rasterize_mesh_png_data_uri must validate paint kind and reject solid paints carrying mesh.
    let mut solid_with_mesh = sample_mesh_paint();
    solid_with_mesh.kind = "solid".into();
    assert!(validate_paint_mesh(&solid_with_mesh, None).is_err());
    assert!(rasterize_mesh_png_data_uri(&solid_with_mesh, None, 32, 32).is_err());

    let mut solid_without_mesh = solid_with_mesh.clone();
    solid_without_mesh.mesh = None;
    assert!(rasterize_mesh_png_data_uri(&solid_without_mesh, None, 32, 32).is_err());

    // Negative control: valid mesh paint with positive dims succeeds.
    assert!(rasterize_mesh_png_data_uri(&valid_paint, None, 16, 16).is_ok());
}
