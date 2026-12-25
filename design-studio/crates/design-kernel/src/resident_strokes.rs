//! Bounded local-space stroke geometry. Camera translation never enters this
//! key. Scale-sensitive tessellation tolerances remain bit-exact; the caller
//! applies the original binary64 device transform in its original order.
use crate::{
    math::Transform,
    path::{Command, Contour, SharedPaths},
    scene::Stroke,
};
use foldhash::quality::RandomState as FoldRandomState;
use hashbrown::{Equivalent, HashMap};
use std::{
    collections::VecDeque,
    hash::{Hash, Hasher},
    sync::Arc,
};

#[derive(Clone, Hash, PartialEq, Eq)]
enum Geometry {
    Owned(usize),
    Rectangle { width: u64, height: u64 },
}

impl Geometry {
    fn of(paths: &SharedPaths, zero_seam: bool) -> Self {
        if !zero_seam
            && let [
                Command::Move(a),
                Command::Line(b),
                Command::Line(c),
                Command::Line(d),
                Command::Close,
            ] = paths.pair().1.commands.as_slice()
            && [a.x, a.y, b.y, d.x]
                .into_iter()
                .all(|value| value.to_bits() == 0)
            && b.x.to_bits() == c.x.to_bits()
            && d.y.to_bits() == c.y.to_bits()
        {
            // These coordinates and this winding fully determine the local
            // stroke flatten. Compare the bit patterns, including signed zero.
            return Self::Rectangle {
                width: c.x.to_bits(),
                height: c.y.to_bits(),
            };
        }
        Self::Owned(Arc::as_ptr(paths) as usize)
    }
}

#[derive(Clone, PartialEq, Eq)]
struct StrokeStyle {
    zero_seam: bool,
    center_dashes: bool,
    width: u64,
    miter_limit: u64,
    dash_offset: u64,
    align: Box<str>,
    cap: Box<str>,
    start_cap: Box<str>,
    end_cap: Box<str>,
    join: Box<str>,
    dash: Box<str>,
    start_marker: crate::stroke::Marker,
    end_marker: crate::stroke::Marker,
    width_profile: Box<[[u64; 3]]>,
}

impl StrokeStyle {
    fn approx_bytes(&self) -> usize {
        std::mem::size_of::<Self>()
            + self.align.len()
            + self.cap.len()
            + self.start_cap.len()
            + self.end_cap.len()
            + self.join.len()
            + self.dash.len()
            + self.width_profile.len() * std::mem::size_of::<[u64; 3]>()
    }
}

struct StrokeHashFields<'a> {
    geometry: &'a Geometry,
    flat: u64,
    expansion: u64,
    zero_seam: bool,
    center_dashes: bool,
    width: u64,
    miter_limit: u64,
    dash_offset: u64,
    align: &'a str,
    cap: &'a str,
    start_cap: &'a str,
    end_cap: &'a str,
    join: &'a str,
    dash: &'a str,
    start_marker: crate::stroke::Marker,
    end_marker: crate::stroke::Marker,
}
#[inline]
fn hash_stroke_key<H: Hasher>(
    state: &mut H,
    fields: StrokeHashFields<'_>,
    profile_len: usize,
    profile_iter: impl Iterator<Item = [u64; 3]>,
) {
    let StrokeHashFields {
        geometry,
        flat,
        expansion,
        zero_seam,
        center_dashes,
        width,
        miter_limit,
        dash_offset,
        align,
        cap,
        start_cap,
        end_cap,
        join,
        dash,
        start_marker,
        end_marker,
    } = fields;
    geometry.hash(state);
    flat.hash(state);
    expansion.hash(state);
    zero_seam.hash(state);
    center_dashes.hash(state);
    width.hash(state);
    miter_limit.hash(state);
    dash_offset.hash(state);
    align.hash(state);
    cap.hash(state);
    start_cap.hash(state);
    end_cap.hash(state);
    join.hash(state);
    dash.hash(state);
    start_marker.hash(state);
    end_marker.hash(state);
    profile_len.hash(state);
    for point in profile_iter {
        point.hash(state);
    }
}

#[derive(Clone, PartialEq, Eq)]
struct Key {
    geometry: Geometry,
    flat: u64,
    expansion: u64,
    style: Arc<StrokeStyle>,
}

impl Hash for Key {
    fn hash<H: Hasher>(&self, state: &mut H) {
        let s = &self.style;
        hash_stroke_key(
            state,
            StrokeHashFields {
                geometry: &self.geometry,
                flat: self.flat,
                expansion: self.expansion,
                zero_seam: s.zero_seam,
                center_dashes: s.center_dashes,
                width: s.width,
                miter_limit: s.miter_limit,
                dash_offset: s.dash_offset,
                align: &s.align,
                cap: &s.cap,
                start_cap: &s.start_cap,
                end_cap: &s.end_cap,
                join: &s.join,
                dash: &s.dash,
                start_marker: s.start_marker,
                end_marker: s.end_marker,
            },
            s.width_profile.len(),
            s.width_profile.iter().copied(),
        );
    }
}

struct LookupKey<'a> {
    geometry: Geometry,
    flat: u64,
    expansion: u64,
    zero_seam: bool,
    center_dashes: bool,
    width: u64,
    miter_limit: u64,
    dash_offset: u64,
    align: &'a str,
    cap: &'a str,
    start_cap: &'a str,
    end_cap: &'a str,
    join: &'a str,
    dash: &'a str,
    start_marker: crate::stroke::Marker,
    end_marker: crate::stroke::Marker,
    width_profile: &'a [crate::stroke::WidthPoint],
}

impl LookupKey<'_> {
    fn to_owned_key(&self) -> Key {
        Key {
            geometry: self.geometry.clone(),
            flat: self.flat,
            expansion: self.expansion,
            style: Arc::new(StrokeStyle {
                zero_seam: self.zero_seam,
                center_dashes: self.center_dashes,
                width: self.width,
                miter_limit: self.miter_limit,
                dash_offset: self.dash_offset,
                align: self.align.into(),
                cap: self.cap.into(),
                start_cap: self.start_cap.into(),
                end_cap: self.end_cap.into(),
                join: self.join.into(),
                dash: self.dash.into(),
                start_marker: self.start_marker,
                end_marker: self.end_marker,
                width_profile: self
                    .width_profile
                    .iter()
                    .map(|p| [p.position.to_bits(), p.left.to_bits(), p.right.to_bits()])
                    .collect(),
            }),
        }
    }
}

impl Hash for LookupKey<'_> {
    fn hash<H: Hasher>(&self, state: &mut H) {
        hash_stroke_key(
            state,
            StrokeHashFields {
                geometry: &self.geometry,
                flat: self.flat,
                expansion: self.expansion,
                zero_seam: self.zero_seam,
                center_dashes: self.center_dashes,
                width: self.width,
                miter_limit: self.miter_limit,
                dash_offset: self.dash_offset,
                align: self.align,
                cap: self.cap,
                start_cap: self.start_cap,
                end_cap: self.end_cap,
                join: self.join,
                dash: self.dash,
                start_marker: self.start_marker,
                end_marker: self.end_marker,
            },
            self.width_profile.len(),
            self.width_profile
                .iter()
                .map(|p| [p.position.to_bits(), p.left.to_bits(), p.right.to_bits()]),
        );
    }
}

impl Equivalent<Key> for LookupKey<'_> {
    fn equivalent(&self, other: &Key) -> bool {
        let s = &other.style;
        self.geometry == other.geometry
            && self.flat == other.flat
            && self.expansion == other.expansion
            && self.zero_seam == s.zero_seam
            && self.center_dashes == s.center_dashes
            && self.width == s.width
            && self.miter_limit == s.miter_limit
            && self.dash_offset == s.dash_offset
            && self.align == s.align.as_ref()
            && self.cap == s.cap.as_ref()
            && self.start_cap == s.start_cap.as_ref()
            && self.end_cap == s.end_cap.as_ref()
            && self.join == s.join.as_ref()
            && self.dash == s.dash.as_ref()
            && self.start_marker == s.start_marker
            && self.end_marker == s.end_marker
            && self.width_profile.len() == s.width_profile.len()
            && self
                .width_profile
                .iter()
                .zip(s.width_profile.iter())
                .all(|(p, bits)| {
                    [p.position.to_bits(), p.left.to_bits(), p.right.to_bits()] == *bits
                })
    }
}

#[derive(Clone)]
struct Entry {
    _owner: Option<SharedPaths>,
    key: Key,
    contours: Arc<Vec<Contour>>,
    bytes: usize,
    stamp: u64,
}
#[derive(Clone, Default)]
pub(crate) struct ResidentStrokes {
    entries: HashMap<Key, Entry, FoldRandomState>,
    order: VecDeque<(Key, u64)>,
    stamp: u64,
    bytes: usize,
    hits: u64,
    builds: u64,
}
impl ResidentStrokes {
    const LIMIT: usize = 16 * 1024 * 1024;
    pub(crate) fn stats(&self) -> serde_json::Value {
        serde_json::json!({"bytes":self.bytes,"entries":self.entries.len(),"hits":self.hits,"builds":self.builds})
    }
    pub(crate) fn clear(&mut self) {
        self.entries.clear();
        self.order.clear();
        self.bytes = 0;
    }
    #[cfg(test)]
    pub(crate) fn get(
        &mut self,
        paths: &crate::path::SharedPaths,
        stroke: &Stroke,
        flat: f64,
        expansion: f64,
    ) -> Result<Arc<Vec<Contour>>, String> {
        self.get_with_network(paths, None, stroke, flat, expansion)
    }
    pub(crate) fn get_with_network(
        &mut self,
        paths: &crate::path::SharedPaths,
        network: Option<&crate::scene::Network>,
        stroke: &Stroke,
        flat: f64,
        expansion: f64,
    ) -> Result<Arc<Vec<Contour>>, String> {
        let zero_seam = network.is_some_and(crate::stroke::has_zero_seam_edge);
        // Exhaustive destructuring requires revisiting this proof when Stroke
        // gains a field. Material/id/visibility do not enter stroke::expand.
        // Per-side borders bypass this uniform expansion cache.
        let Stroke {
            side_weights: _,
            stroke_side: _,
            paint: _,
            id: _,
            visible: _,
            width,
            align,
            cap,
            join,
            miter_limit,
            dash,
            dash_offset,
            center_dashes,
            width_profile,
            start_marker,
            end_marker,
            start_cap: _,
            end_cap: _,
        } = stroke;
        let lookup = {
            let _span = crate::drag_profile::Span::stroke_style_key();
            LookupKey {
                geometry: Geometry::of(paths, zero_seam),
                flat: flat.to_bits(),
                expansion: expansion.to_bits(),
                zero_seam,
                center_dashes: *center_dashes,
                width: width.to_bits(),
                miter_limit: miter_limit.to_bits(),
                dash_offset: dash_offset.to_bits(),
                align: align.as_str(),
                cap: cap.as_str(),
                start_cap: crate::stroke::resolved_start_cap(stroke),
                end_cap: crate::stroke::resolved_end_cap(stroke),
                join: join.as_str(),
                dash: dash.as_str(),
                start_marker: *start_marker,
                end_marker: *end_marker,
                width_profile: width_profile.as_slice(),
            }
        };
        if self.stamp == u64::MAX {
            self.clear();
            self.stamp = 0;
        }
        self.stamp += 1;
        if let Some(entry) = self.entries.get_mut(&lookup) {
            self.hits += 1;
            entry.stamp = self.stamp;
            let value = entry.contours.clone();
            // Touches share the admitted style allocation; a long dash array
            // must not be cloned into every lazy LRU record.
            self.order.push_back((entry.key.clone(), self.stamp));
            self.compact_order();
            return Ok(value);
        }
        let key = lookup.to_owned_key();
        self.builds += 1;
        let contours = {
            let _span = crate::drag_profile::Span::stroke_expand();
            if let Some(net) = network.filter(|_| zero_seam)
                && let Some(expanded) =
                    crate::stroke::expand_network_with_zero_seams(net, stroke, flat, expansion, 0.)?
            {
                Arc::new(expanded)
            } else {
                Arc::new(crate::stroke::expand_path(
                    paths.pair().1,
                    stroke,
                    flat,
                    expansion,
                    0.,
                )?)
            }
        };
        let owner = matches!(key.geometry, Geometry::Owned(_)).then(|| paths.clone());
        let path_bytes = owner.as_ref().map_or(0, |paths| {
            (paths.pair().0.commands.capacity() + paths.pair().1.commands.capacity())
                * std::mem::size_of::<Command>()
        });
        let bytes = contours.capacity() * std::mem::size_of::<Contour>()
            + contours
                .iter()
                .map(|c| c.points.capacity() * std::mem::size_of::<crate::math::Point>())
                .sum::<usize>()
            + path_bytes
            + key.style.approx_bytes()
            + 512;
        if bytes > Self::LIMIT {
            return Ok(contours);
        }
        while self.bytes + bytes > Self::LIMIT || self.entries.len() >= 4096 {
            let Some((old, stamp)) = self.order.pop_front() else {
                break;
            };
            if self.entries.get(&old).is_some_and(|e| e.stamp == stamp) {
                self.bytes -= self.entries.remove(&old).unwrap().bytes;
            }
        }
        self.bytes += bytes;
        self.order.push_back((key.clone(), self.stamp));
        self.entries.insert(
            key.clone(),
            Entry {
                _owner: owner,
                key,
                contours: contours.clone(),
                bytes,
                stamp: self.stamp,
            },
        );
        self.compact_order();
        Ok(contours)
    }
    fn compact_order(&mut self) {
        // Lazy LRU touches are bounded. Compaction is amortized O(1) per hit,
        // rather than a full-cache victim scan on every allocation.
        if self.order.len() > self.entries.len() * 2 + 256 {
            self.order
                .retain(|(key, stamp)| self.entries.get(key).is_some_and(|e| e.stamp == *stamp));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::path::Path;
    fn words(cs: &[Contour]) -> Vec<u64> {
        cs.iter()
            .flat_map(|c| {
                std::iter::once(u64::from(c.closed))
                    .chain(c.points.iter().flat_map(|p| [p.x.to_bits(), p.y.to_bits()]))
            })
            .collect()
    }
    #[test]
    fn residency_preserves_exact_geometry_and_all_geometry_dependencies() {
        let p = Path::ellipse(80., 48.);
        let owner = Arc::new(crate::path::LocalPaths::Owned(Box::new((p.clone(), p))));
        let mut s:Stroke=serde_json::from_value(serde_json::json!({"paint":{"kind":"solid","color":"#113355"},"width":3.,"cap":"round","join":"round","dash":"4 2"})).unwrap();
        let mut cache = ResidentStrokes::default();
        for step in 0..8 {
            if step == 2 {
                s.paint.color = "#ff0000".into();
            }
            if step == 3 {
                s.width = 4.;
            }
            if step == 4 {
                s.dash_offset = 0.375;
            }
            if step == 5 {
                s.width_profile = vec![
                    crate::stroke::WidthPoint {
                        position: 0.,
                        left: 0.5,
                        right: 1.,
                    },
                    crate::stroke::WidthPoint {
                        position: 1.,
                        left: 0.5,
                        right: 1.,
                    },
                ];
            }
            let tolerance = if step == 7 { 0.0625 } else { 0.125 };
            let actual = cache.get(&owner, &s, tolerance, tolerance).unwrap();
            let original = crate::stroke::expand(
                &owner
                    .pair()
                    .1
                    .flatten(Transform::default(), tolerance)
                    .unwrap(),
                &s,
                tolerance,
                0.,
            )
            .unwrap();
            assert_eq!(words(&actual), words(&original));
        }
        assert_eq!(cache.hits, 3);
        assert_eq!(cache.builds, 5);
        for _ in 0..1000 {
            cache.get(&owner, &s, 0.0625, 0.0625).unwrap();
        }
        assert!(cache.order.len() <= cache.entries.len() * 2 + 256);
        assert!(cache.bytes <= ResidentStrokes::LIMIT);
        for (key, _) in &cache.order {
            if let Some(entry) = cache.entries.get(key) {
                assert!(Arc::ptr_eq(&key.style, &entry.key.style));
            }
        }
        let other = Arc::new(crate::path::LocalPaths::Owned(Box::new((
            owner.pair().0.clone(),
            owner.pair().1.clone(),
        ))));
        cache.get(&other, &s, 0.0625, 0.0625).unwrap();
        assert_eq!(cache.builds, 6);
    }

    #[test]
    fn exact_rectangles_share_outlines_across_owners() {
        let rectangle = |w, h| {
            let path = Path::rectangle(w, h, [0.; 4], 0.);
            Arc::new(crate::path::LocalPaths::Owned(Box::new((
                path.clone(),
                path,
            ))))
        };
        let stroke: Stroke = serde_json::from_value(serde_json::json!({
            "paint": {"kind":"solid","color":"#113355"}, "width": 3., "dash": "4 2"
        }))
        .unwrap();
        let mut cache = ResidentStrokes::default();
        let first = rectangle(80., 48.);
        let reference = crate::stroke::expand(
            &first.pair().1.flatten(Transform::default(), 0.125).unwrap(),
            &stroke,
            0.125,
            0.,
        )
        .unwrap();
        let contour = cache.get(&first, &stroke, 0.125, 0.125).unwrap();
        assert_eq!(words(&contour), words(&reference));

        for _ in 0..5_000 {
            let owner = rectangle(80., 48.);
            assert!(Arc::ptr_eq(
                &contour,
                &cache.get(&owner, &stroke, 0.125, 0.125).unwrap()
            ));
        }
        assert_eq!(
            (cache.entries.len(), cache.builds, cache.hits),
            (1, 1, 5_000)
        );
        assert!(cache.entries.values().all(|entry| entry._owner.is_none()));
        let different = rectangle(80., f64::from_bits(48f64.to_bits() + 1));
        assert!(!Arc::ptr_eq(
            &contour,
            &cache.get(&different, &stroke, 0.125, 0.125).unwrap()
        ));
        assert!(!Arc::ptr_eq(
            &contour,
            &cache.get(&first, &stroke, 0.25, 0.25).unwrap()
        ));
    }
}
