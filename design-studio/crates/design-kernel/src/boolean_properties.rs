//! Algebraic and geometric properties for Boolean path operations.

use crate::boolean::{Operation, boolean};
use crate::math::Point;
use crate::path::{Contour, area};

fn rect(x: f64, y: f64, w: f64, h: f64) -> Vec<Contour> {
    vec![Contour {
        points: vec![
            Point::new(x, y),
            Point::new(x + w, y),
            Point::new(x + w, y + h),
            Point::new(x, y + h),
        ],
        closed: true,
    }]
}

fn circle(cx: f64, cy: f64, r: f64, n: usize) -> Vec<Contour> {
    let points = (0..n)
        .map(|i| {
            let a = i as f64 / n as f64 * std::f64::consts::TAU;
            Point::new(cx + r * a.cos(), cy + r * a.sin())
        })
        .collect();
    vec![Contour {
        points,
        closed: true,
    }]
}

/// Green's Theorem signed area of a consistently oriented contour set from `boolean()`
/// (outer boundaries have positive signed area; interior holes have negative signed area).
fn total_area(contours: &[Contour]) -> f64 {
    let signed: f64 = contours.iter().map(|c| area(&c.points)).sum();
    assert!(
        signed >= -1e-6,
        "Boolean boundary orientation violated Green's theorem: negative total signed area {signed}"
    );
    signed.max(0.0)
}

fn single_polygon_area(contours: &[Contour]) -> f64 {
    contours.iter().map(|c| area(&c.points).abs()).sum()
}

fn assert_close(a: f64, b: f64, what: &str) {
    assert!(
        (a - b).abs() < 1e-6 * b.abs().max(1.).max(a.abs().max(1.)),
        "{what}: {a} vs {b}"
    );
}

#[test]
fn union_is_idempotent() {
    let a = rect(0., 0., 100., 60.);
    let once = boolean(&[a.clone(), a.clone()], Operation::Union).unwrap();
    assert_close(total_area(&once), 100. * 60., "A∪A area equals A");
}

#[test]
fn intersect_is_idempotent() {
    let a = rect(0., 0., 100., 60.);
    let once = boolean(&[a.clone(), a.clone()], Operation::Intersect).unwrap();
    assert_close(total_area(&once), 100. * 60., "A∩A area equals A");
}

#[test]
fn subtract_self_is_empty() {
    let a = rect(0., 0., 100., 60.);
    let out = boolean(&[a.clone(), a.clone()], Operation::Subtract).unwrap();
    assert!(
        out.is_empty() || total_area(&out) < 1e-6,
        "A−A must be empty, got area {}",
        total_area(&out)
    );
}

#[test]
fn union_is_commutative_in_area() {
    let a = rect(0., 0., 100., 60.);
    let b = rect(50., 30., 100., 60.);
    let ab = boolean(&[a.clone(), b.clone()], Operation::Union).unwrap();
    let ba = boolean(&[b, a], Operation::Union).unwrap();
    assert_close(total_area(&ab), total_area(&ba), "A∪B == B∪A (area)");
}

#[test]
fn union_intersect_partition() {
    // |A∪B| + |A∩B| == |A| + |B| for any measurable sets.
    let a = rect(0., 0., 100., 60.);
    let b = rect(50., 30., 100., 60.);
    let u = boolean(&[a.clone(), b.clone()], Operation::Union).unwrap();
    let i = boolean(&[a.clone(), b.clone()], Operation::Intersect).unwrap();
    assert_close(
        total_area(&u) + total_area(&i),
        100. * 60. + 100. * 60.,
        "|A∪B| + |A∩B| == |A| + |B|",
    );
}

#[test]
fn subtract_plus_intersect_is_first_operand() {
    let a = rect(0., 0., 100., 60.);
    let b = rect(50., 30., 100., 60.);
    let s = boolean(&[a.clone(), b.clone()], Operation::Subtract).unwrap();
    let i = boolean(&[a, b], Operation::Intersect).unwrap();
    assert_close(
        total_area(&s) + total_area(&i),
        100. * 60.,
        "|A−B| + |A∩B| == |A|",
    );
}

#[test]
fn disjoint_union_and_empty_intersect() {
    let a = rect(0., 0., 40., 40.);
    let b = rect(100., 100., 40., 40.);
    let u = boolean(&[a.clone(), b.clone()], Operation::Union).unwrap();
    let i = boolean(&[a, b], Operation::Intersect).unwrap();
    assert_close(total_area(&u), 2. * 40. * 40., "disjoint union sums");
    assert!(
        i.is_empty() || total_area(&i) < 1e-6,
        "disjoint intersect empty"
    );
}

#[test]
fn contained_intersect_is_inner() {
    let outer = rect(0., 0., 100., 100.);
    let inner = rect(25., 25., 50., 50.);
    let i = boolean(&[outer, inner], Operation::Intersect).unwrap();
    assert_close(total_area(&i), 50. * 50., "outer∩inner == inner");
}

#[test]
fn curved_inputs_keep_partition_law() {
    let a = circle(0., 0., 50., 64);
    let b = circle(25., 0., 50., 64);
    let approx = |c: &Vec<Contour>| total_area(c);
    let u = boolean(&[a.clone(), b.clone()], Operation::Union).unwrap();
    let i = boolean(&[a.clone(), b.clone()], Operation::Intersect).unwrap();
    let pi = std::f64::consts::PI;
    // polygonal circles slightly underestimate π r²; compare law against
    // the polygon areas themselves, computed independently.
    let sa = single_polygon_area(&a);
    let sb = single_polygon_area(&b);
    assert_close(
        approx(&u) + approx(&i),
        sa + sb,
        "circle partition law (polygonal)",
    );
    // sanity: a 64-gon approximates π r² within 0.5%
    assert!(
        (sa - pi * 2500.).abs() / (pi * 2500.) < 5e-3,
        "circle A area {sa}"
    );
    assert!(
        (sb - pi * 2500.).abs() / (pi * 2500.) < 5e-3,
        "circle B area {sb}"
    );
}

#[test]
fn exclude_equals_union_minus_twice_intersect() {
    // |A ⊕ B| == |A∪B| − 2|A∩B|
    let a = rect(0., 0., 100., 60.);
    let b = rect(50., 30., 100., 60.);
    let x = boolean(&[a.clone(), b.clone()], Operation::Exclude).unwrap();
    let u = boolean(&[a.clone(), b.clone()], Operation::Union).unwrap();
    let i = boolean(&[a, b], Operation::Intersect).unwrap();
    assert_close(
        total_area(&x),
        total_area(&u) - total_area(&i),
        "|A⊕B| == |A∪B| − |A∩B|",
    );
    assert_close(
        total_area(&x),
        100. * 60. * 2. - 2. * total_area(&i),
        "|A⊕B| == |A| + |B| − 2|A∩B|",
    );
}

#[derive(Clone, Copy)]
struct SplitMix64(u64);

impl SplitMix64 {
    fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    fn range_i32(&mut self, lo: i32, hi: i32) -> i32 {
        let span = (hi - lo + 1) as u64;
        lo + (self.next_u64() % span) as i32
    }

    fn range_f64(&mut self, lo: f64, hi: f64) -> f64 {
        let unit = (self.next_u64() >> 11) as f64 * (1.0 / ((1u64 << 53) as f64));
        lo + unit * (hi - lo)
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct RectSpec {
    x: i32,
    y: i32,
    w: i32,
    h: i32,
}

impl RectSpec {
    fn contours(self) -> Vec<Contour> {
        rect(self.x as f64, self.y as f64, self.w as f64, self.h as f64)
    }

    fn exact_area(self) -> f64 {
        (self.w as f64) * (self.h as f64)
    }

    fn exact_intersection_area(self, other: Self) -> f64 {
        let ix0 = self.x.max(other.x);
        let iy0 = self.y.max(other.y);
        let ix1 = (self.x + self.w).min(other.x + other.w);
        let iy1 = (self.y + self.h).min(other.y + other.h);
        ((ix1 - ix0).max(0) as f64) * ((iy1 - iy0).max(0) as f64)
    }
}

fn shrink_rect_pair(
    mut a: RectSpec,
    mut b: RectSpec,
    mut fails: impl FnMut(RectSpec, RectSpec) -> bool,
) -> (RectSpec, RectSpec) {
    loop {
        let mut improved = false;
        let candidates = [
            (RectSpec { x: a.x / 2, ..a }, b),
            (RectSpec { y: a.y / 2, ..a }, b),
            (RectSpec { w: (a.w / 2).max(1), ..a }, b),
            (RectSpec { h: (a.h / 2).max(1), ..a }, b),
            (a, RectSpec { x: b.x / 2, ..b }),
            (a, RectSpec { y: b.y / 2, ..b }),
            (a, RectSpec { w: (b.w / 2).max(1), ..b }),
            (a, RectSpec { h: (b.h / 2).max(1), ..b }),
        ];
        for (ca, cb) in candidates {
            if (ca, cb) != (a, b) && fails(ca, cb) {
                a = ca;
                b = cb;
                improved = true;
                break;
            }
        }
        if !improved {
            return (a, b);
        }
    }
}

fn check_rect_boolean_algebra(a: RectSpec, b: RectSpec) -> Result<(), String> {
    let ca = a.contours();
    let cb = b.contours();
    let area_a = a.exact_area();
    let area_b = b.exact_area();
    let area_inter_exact = a.exact_intersection_area(b);
    let area_union_exact = area_a + area_b - area_inter_exact;

    let u_ab = total_area(&boolean(&[ca.clone(), cb.clone()], Operation::Union)?);
    let u_ba = total_area(&boolean(&[cb.clone(), ca.clone()], Operation::Union)?);
    let i_ab = total_area(&boolean(&[ca.clone(), cb.clone()], Operation::Intersect)?);
    let i_ba = total_area(&boolean(&[cb.clone(), ca.clone()], Operation::Intersect)?);
    let s_ab = total_area(&boolean(&[ca.clone(), cb.clone()], Operation::Subtract)?);
    let s_ba = total_area(&boolean(&[cb.clone(), ca.clone()], Operation::Subtract)?);
    let x_ab = total_area(&boolean(&[ca.clone(), cb.clone()], Operation::Exclude)?);
    let x_ba = total_area(&boolean(&[cb, ca], Operation::Exclude)?);

    let close = |lhs: f64, rhs: f64| (lhs - rhs).abs() <= 1e-4 * rhs.abs().max(lhs.abs()).max(1.0);
    if !close(i_ab, area_inter_exact) || !close(i_ba, area_inter_exact) {
        return Err(format!("intersect mismatch: {i_ab}/{i_ba} vs {area_inter_exact}"));
    }
    if !close(u_ab, area_union_exact) || !close(u_ba, area_union_exact) {
        return Err(format!("union mismatch: {u_ab}/{u_ba} vs {area_union_exact}"));
    }
    if !close(u_ab + i_ab, area_a + area_b) {
        return Err(format!("inclusion-exclusion violated: {u_ab} + {i_ab} != {area_a} + {area_b}"));
    }
    if !close(s_ab + i_ab, area_a) || !close(s_ba + i_ab, area_b) {
        return Err(format!("partition violated: s_ab={s_ab}, s_ba={s_ba}, i_ab={i_ab}"));
    }
    if !close(x_ab, x_ba) || !close(x_ab, s_ab + s_ba) || !close(x_ab, u_ab - i_ab) {
        return Err(format!("symmetric difference violated: x={x_ab}/{x_ba}, s={}", s_ab + s_ba));
    }
    Ok(())
}

#[test]
fn generative_rectangles_obey_boolean_ring_laws_with_shrinking() {
    let mut rng = SplitMix64(0x5eed_b001_ea42_2026);
    for case in 0..200 {
        let a = RectSpec {
            x: rng.range_i32(-250, 250),
            y: rng.range_i32(-250, 250),
            w: rng.range_i32(1, 300),
            h: rng.range_i32(1, 300),
        };
        let b = if case % 7 == 0 {
            a
        } else {
            RectSpec {
                x: rng.range_i32(-250, 250),
                y: rng.range_i32(-250, 250),
                w: rng.range_i32(1, 300),
                h: rng.range_i32(1, 300),
            }
        };
        if let Err(reason) = check_rect_boolean_algebra(a, b) {
            let (min_a, min_b) =
                shrink_rect_pair(a, b, |ra, rb| check_rect_boolean_algebra(ra, rb).is_err());
            panic!(
                "Boolean algebra property failed on case {case} ({reason}); shrunk counterexample: a={min_a:?}, b={min_b:?}: {:?}",
                check_rect_boolean_algebra(min_a, min_b)
            );
        }
    }
}

#[test]
fn generative_convex_polygons_obey_measure_and_isometry_invariants() {
    let mut rng = SplitMix64(0x7c1f_9912_4a10_beef);
    for case in 0..80 {
        let sides_a = rng.range_i32(5, 16) as usize;
        let sides_b = rng.range_i32(5, 16) as usize;
        let a = circle(
            rng.range_f64(-80.0, 80.0),
            rng.range_f64(-80.0, 80.0),
            rng.range_f64(12.0, 90.0),
            sides_a,
        );
        let b = circle(
            rng.range_f64(-80.0, 80.0),
            rng.range_f64(-80.0, 80.0),
            rng.range_f64(12.0, 90.0),
            sides_b,
        );
        let sa = single_polygon_area(&a);
        let sb = single_polygon_area(&b);
        let u = total_area(&boolean(&[a.clone(), b.clone()], Operation::Union).unwrap());
        let i = total_area(&boolean(&[a.clone(), b.clone()], Operation::Intersect).unwrap());
        let s_ab = total_area(&boolean(&[a.clone(), b.clone()], Operation::Subtract).unwrap());
        let s_ba = total_area(&boolean(&[b.clone(), a.clone()], Operation::Subtract).unwrap());
        let x = total_area(&boolean(&[a.clone(), b.clone()], Operation::Exclude).unwrap());

        assert!(
            (u + i - (sa + sb)).abs() <= 1e-3 * (sa + sb).max(1.0),
            "case {case}: |A∪B| + |A∩B| != |A| + |B| ({u} + {i} vs {sa} + {sb})"
        );
        assert!(
            (s_ab + i - sa).abs() <= 1e-3 * sa.max(1.0),
            "case {case}: |A−B| + |A∩B| != |A| ({s_ab} + {i} vs {sa})"
        );
        assert!(
            (x - (s_ab + s_ba)).abs() <= 1e-3 * (sa + sb).max(1.0),
            "case {case}: |A⊕B| != |A−B| + |B−A| ({x} vs {})",
            s_ab + s_ba
        );

        // Rigid isometry invariance: 90° rotation + translation preserves Boolean areas.
        let dx = rng.range_f64(-200.0, 200.0);
        let dy = rng.range_f64(-200.0, 200.0);
        let iso = |cs: &[Contour]| -> Vec<Contour> {
            cs.iter()
                .map(|c| Contour {
                    closed: c.closed,
                    points: c
                        .points
                        .iter()
                        .map(|p| Point::new(-p.y + dx, p.x + dy))
                        .collect(),
                })
                .collect()
        };
        let u_iso = total_area(&boolean(&[iso(&a), iso(&b)], Operation::Union).unwrap());
        assert!(
            (u - u_iso).abs() <= 1e-3 * u.max(1.0),
            "case {case}: rigid isometry changed union area ({u} vs {u_iso})"
        );
    }
}
