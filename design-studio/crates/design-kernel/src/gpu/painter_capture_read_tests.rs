use super::*;

#[test]
fn real_117_logical_box_is_not_charged_as_the_complete_read_domain() {
    let logical = Rect::new(-1182, -222, 2428, 2428);
    let capture = [-1182.8828125, 964.162109375, 2429., 1242.];
    let reads = backdrop_capture_reads(logical, capture).unwrap();
    assert_eq!(reads, Rect::new(-1182, 962, 2428, 1244));
    assert_eq!(
        Rect::new(-2, 958, 68, 68).union(reads),
        Rect::new(-1182, 958, 2428, 1248)
    );
    assert!(reads.pixels() < logical.pixels());
}

#[test]
fn every_old_bilinear_load_including_zero_weight_neighbours_stays_available() {
    let logical = Rect::new(-14, -11, 45, 39);
    let demand = Rect::new(-18, 3, 60, 12);
    let old = logical.union(demand);
    for x in [-16., -13.875, -13. + 1. / 512., 0., 17.5] {
        for y in [-14., -10.75, -9. + 1. / 512., 3.5, 21.] {
            let capture = [x, y, 19., 13.];
            let tight = demand.union(backdrop_capture_reads(logical, capture).unwrap());
            for j in 0..13 {
                for i in 0..19 {
                    // Literal mode26/smp binary32 addressing at a sample
                    // centre. Integer phases still read base+1 at weight 0.
                    let px = x as f32 + (i as f32 + 0.5);
                    let py = y as f32 + (j as f32 + 0.5);
                    let bx = ((px - old.x as f32) - 0.5).floor() as i32 + old.x;
                    let by = ((py - old.y as f32) - 0.5).floor() as i32 + old.y;
                    for dy in [0, 1] {
                        for dx in [0, 1] {
                            if old.index(bx + dx, by + dy).is_some() {
                                assert!(
                                    tight.index(bx + dx, by + dy).is_some(),
                                    "capture={capture:?}, load={:?}",
                                    (bx + dx, by + dy)
                                );
                            }
                        }
                    }
                }
            }
        }
    }
}

#[test]
fn invalid_metadata_never_creates_a_read_certificate() {
    let logical = Rect::new(-16, -16, 64, 64);
    for capture in [
        [f64::NAN, 0., 4., 4.],
        [0., f64::INFINITY, 4., 4.],
        [0., 0., 0., 4.],
        [0., 0., 4.25, 4.],
        [0., 0., 8193., 4.],
        [1048575., 0., 4., 4.],
        [-1048576., 0., 4., 4.],
    ] {
        assert!(
            backdrop_capture_reads(logical, capture).is_none(),
            "{capture:?}"
        );
    }
    assert!(backdrop_capture_reads(Rect::default(), [0., 0., 4., 4.]).is_none());
    assert!(
        backdrop_capture_reads(logical, [100., 100., 4., 4.])
            .unwrap()
            .empty()
    );
}

#[test]
fn a_later_consumer_cannot_revoke_the_original_prefixs_edge_neighbours() {
    let logical = Rect::new(0, 0, 10, 8);
    let previous_post = Rect::new(-5, 0, 25, 8);
    let current_demand = Rect::new(5, 0, 1, 8);
    let capture = [-0.125, 0.125, 10., 6.];
    let previous_prefix = previous_post.union(logical);
    let reads = backdrop_capture_reads(previous_prefix, capture).unwrap();
    let next_prefix = current_demand.union(reads);
    assert!(previous_prefix.index(-1, 0).is_some());
    assert!(next_prefix.index(-1, 0).is_some());
    let incomplete = current_demand.union(backdrop_capture_reads(logical, capture).unwrap());
    assert!(
        incomplete.index(-1, 0).is_none(),
        "a BI-only proof is not a general multi-consumer domain proof"
    );
}

#[test]
fn original_two_dimensional_hull_corners_are_part_of_the_capture_source_domain() {
    let logical = Rect::new(0, 0, 10, 10);
    let previous_post = Rect::new(-5, -5, 25, 25);
    let current_demand = Rect::new(5, 5, 1, 1);
    let capture = [-0.125, 8.5, 2., 2.];
    let previous_prefix = previous_post.union(logical);
    let next_prefix =
        current_demand.union(backdrop_capture_reads(previous_prefix, capture).unwrap());
    // Domain model, not a claim that this exact rectangle plan occurs in
    // an authored leaf: the proof no longer needs that hidden premise.
    assert!(previous_prefix.index(-1, 10).is_some());
    assert!(next_prefix.index(-1, 10).is_some());
    assert!(
        current_demand
            .union(backdrop_capture_reads(logical, capture).unwrap())
            .index(-1, 10)
            .is_none()
    );
}

#[test]
fn zero_weight_neighbours_with_nonfinite_values_cannot_be_omitted() {
    let previous_prefix = Rect::new(-2, -2, 8, 8);
    let capture = [0., 0., 1., 1.];
    let reads = backdrop_capture_reads(previous_prefix, capture).unwrap();
    let mut values = vec![1_f32; previous_prefix.pixels()];
    values[previous_prefix.index(1, 0).unwrap()] = f32::INFINITY;
    assert!((values[previous_prefix.index(1, 0).unwrap()] * 0.).is_nan());
    assert!(
        reads.index(1, 0).is_some(),
        "base+1 is an actual textureLoad even at zero bilinear weight"
    );
    assert!(reads.index(1, 1).is_some());
}
