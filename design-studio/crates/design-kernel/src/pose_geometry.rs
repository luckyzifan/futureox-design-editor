//! Incremental device geometry for a live pose.
//!
//! A pure translation or a resolved patch removes only the moved subtree and
//! its ancestors from the retained prepare map. Unmoved siblings stay, so the
//! next flatten walk returns them before any curve work. Straight polylines
//! in the moved subtree keep a translation-free basis: adding the new device
//! translation matches `flatten_for_fill` bit for bit, because line vertices
//! do not consult the guard and do not subdivide.

use crate::{
    math::{Point, Transform},
    path::{Command, Contour, Path, SharedPaths},
    render_index::ParentLookup,
    scene::Document,
};
use std::{
    cell::Cell,
    collections::{HashMap, HashSet},
    sync::{Arc, OnceLock},
};

// Default-on Rust kernel flags (negative-control kill switch `=0`), mirrored in
// `frontend/design-client/src/kernel/render-flag-policy.ts`. Read once per
// process via `OnceLock` so hot-path geometry calls avoid repeated syscalls.
static POSE_GEOMETRY_ENV: OnceLock<bool> = OnceLock::new();
static LINE_BASIS_ENV: OnceLock<bool> = OnceLock::new();
static LINE_BASIS_STRICT_ENV: OnceLock<bool> = OnceLock::new();

thread_local! {
    static REUSE_OVERRIDE: Cell<Option<bool>> = const { Cell::new(None) };
    static LINE_OVERRIDE: Cell<Option<bool>> = const { Cell::new(None) };
}

fn cached_default_on_env(name: &str, cell: &OnceLock<bool>) -> bool {
    *cell.get_or_init(|| std::env::var(name).ok().as_deref() != Some("0"))
}

fn flag(name: &str, cell: &OnceLock<bool>, slot: &Cell<Option<bool>>) -> bool {
    if let Some(value) = slot.get() {
        return value;
    }
    cached_default_on_env(name, cell)
}

pub(crate) fn reuse_enabled() -> bool {
    REUSE_OVERRIDE.with(|slot| flag("FUTUREOX_POSE_GEOMETRY", &POSE_GEOMETRY_ENV, slot))
}

pub(crate) fn line_basis_enabled() -> bool {
    LINE_OVERRIDE.with(|slot| flag("FUTUREOX_LINE_BASIS", &LINE_BASIS_ENV, slot))
}

fn line_basis_strict_enabled() -> bool {
    *LINE_BASIS_STRICT_ENV
        .get_or_init(|| std::env::var("FUTUREOX_LINE_BASIS_STRICT").ok().as_deref() == Some("1"))
}

#[cfg(test)]
pub(crate) fn set_reuse_enabled(value: Option<bool>) {
    REUSE_OVERRIDE.with(|slot| slot.set(value));
}

#[cfg(test)]
pub(crate) fn set_line_basis_enabled(value: Option<bool>) {
    LINE_OVERRIDE.with(|slot| slot.set(value));
}

const SLOT_LIMIT: usize = 6;
const BASIS_POINT_LIMIT: usize = 200_000;

#[derive(Clone)]
struct LineContour {
    closed: bool,
    points: Vec<Point>,
}

#[derive(Clone)]
enum Kind {
    Lines { linear: [u64; 4], contours: Vec<LineContour> },
    NotLines,
}

struct BasisEntry {
    paths: SharedPaths,
    kind: Kind,
}

#[derive(Default)]
pub(crate) struct LineBasisCache {
    entries: HashMap<String, BasisEntry>,
    points: usize,
}

impl LineBasisCache {
    pub(crate) fn clear(&mut self) {
        self.entries.clear();
        self.points = 0;
    }

    pub(crate) fn sweep(&mut self, paths: &HashMap<String, SharedPaths>) {
        let before = self.entries.len();
        self.entries.retain(|id, entry| {
            paths.get(id).is_some_and(|paths| Arc::ptr_eq(paths, &entry.paths))
        });
        if self.entries.len() != before {
            self.points = self.entries.values().map(BasisEntry::points).sum();
        }
    }

    pub(crate) fn project(&mut self, id: &str, paths: &SharedPaths, matrix: Transform) -> Option<Vec<Contour>> {
        if !line_basis_enabled() {
            return None;
        }
        let entry = self.entries.get(id)?;
        if !Arc::ptr_eq(&entry.paths, paths) {
            return None;
        }
        let Kind::Lines { linear, contours } = &entry.kind else {
            return None;
        };
        if *linear != linear_bits(matrix) {
            return None;
        }
        Some(realize(contours, matrix.0[4], matrix.0[5]))
    }

    pub(crate) fn observe(&mut self, id: &str, paths: &SharedPaths, matrix: Transform, fill: &[Contour]) {
        if !line_basis_enabled() {
            return;
        }
        if let Some(entry) = self.entries.get(id) {
            if Arc::ptr_eq(&entry.paths, paths) {
                match &entry.kind {
                    Kind::NotLines => return,
                    Kind::Lines { linear, .. } if *linear == linear_bits(matrix) => return,
                    Kind::Lines { .. } => {}
                }
            }
        }
        let path = paths.pair().0;
        let Some(contours) = line_contours(path, matrix) else {
            self.insert(id, paths.clone(), Kind::NotLines);
            return;
        };
        let realized = realize(&contours, matrix.0[4], matrix.0[5]);
        if contours_bits_eq(&realized, fill) {
            self.insert(id, paths.clone(), Kind::Lines { linear: linear_bits(matrix), contours });
        } else {
            if line_basis_strict_enabled() {
                panic!("straight fill basis diverged from flatten_for_fill");
            }
            self.insert(id, paths.clone(), Kind::NotLines);
        }
    }

    fn insert(&mut self, id: &str, paths: SharedPaths, kind: Kind) {
        if let Some(previous) = self.entries.remove(id) {
            self.points = self.points.saturating_sub(previous.points());
        }
        let added = match &kind {
            Kind::Lines { contours, .. } => contours.iter().map(|c| c.points.len()).sum(),
            Kind::NotLines => 0,
        };
        if self.points.saturating_add(added) > BASIS_POINT_LIMIT {
            return;
        }
        self.points += added;
        self.entries.insert(id.to_owned(), BasisEntry { paths, kind });
    }
}

impl BasisEntry {
    fn points(&self) -> usize {
        match &self.kind {
            Kind::Lines { contours, .. } => contours.iter().map(|c| c.points.len()).sum(),
            Kind::NotLines => 0,
        }
    }
}

fn linear_bits(matrix: Transform) -> [u64; 4] {
    [matrix.0[0].to_bits(), matrix.0[1].to_bits(), matrix.0[2].to_bits(), matrix.0[3].to_bits()]
}

fn linear_point(matrix: Transform, point: Point) -> Point {
    Point::new(
        matrix.0[0] * point.x + matrix.0[2] * point.y,
        matrix.0[1] * point.x + matrix.0[3] * point.y,
    )
}

/// Move/line/close contours only. `None` means the path can subdivide or the
/// close command is not at the end of its contour, so the ordinary flattener
/// stays authoritative.
fn line_contours(path: &Path, matrix: Transform) -> Option<Vec<LineContour>> {
    if !path.coverage_bias.is_empty() || path.commands.is_empty() {
        return None;
    }
    let mut contours = Vec::new();
    let mut current = Vec::new();
    let mut closed = false;
    let mut started = false;
    for command in &path.commands {
        match *command {
            Command::Move(point) => {
                if started {
                    if current.is_empty() {
                        return None;
                    }
                    contours.push(LineContour { closed, points: current });
                    current = Vec::new();
                    closed = false;
                }
                started = true;
                current.push(linear_point(matrix, point));
            }
            Command::Line(point) => {
                if !started || closed {
                    return None;
                }
                current.push(linear_point(matrix, point));
            }
            Command::Close => {
                if !started || closed || current.is_empty() {
                    return None;
                }
                closed = true;
            }
            _ => return None,
        }
    }
    if !current.is_empty() {
        contours.push(LineContour { closed, points: current });
    }
    (!contours.is_empty()).then_some(contours)
}

fn realize(contours: &[LineContour], tx: f64, ty: f64) -> Vec<Contour> {
    let mut out = Vec::with_capacity(contours.len());
    for contour in contours {
        let mut points: Vec<Point> = contour.points.iter().map(|point| Point::new(point.x + tx, point.y + ty)).collect();
        if contour.closed {
            if let (Some(first), Some(last)) = (points.first().copied(), points.last().copied()) {
                if (last - first).length() < 1e-12 {
                    points.pop();
                }
            }
        }
        if !points.is_empty() {
            out.push(Contour { points, closed: contour.closed });
        }
    }
    out
}

pub(crate) fn contours_bits_eq(left: &[Contour], right: &[Contour]) -> bool {
    left.len() == right.len()
        && left.iter().zip(right).all(|(left, right)| {
            left.closed == right.closed
                && left.points.len() == right.points.len()
                && left.points.iter().zip(&right.points).all(|(left, right)| {
                    left.x.to_bits() == right.x.to_bits() && left.y.to_bits() == right.y.to_bits()
                })
        })
}

struct Slot {
    page: String,
    view: (u64, u64, u64),
    guard: (i32, i32, u32, u32),
    compatible: bool,
    prepared: HashMap<String, crate::geometry_snapshot::Prepared>,
}

impl Slot {
    fn matches(&self, page: &str, view: (u64, u64, u64), guard: (i32, i32, u32, u32), compatible: bool) -> bool {
        self.page == page && self.view == view && self.guard == guard && self.compatible == compatible
    }
}

#[derive(Default)]
pub(crate) struct PoseGeometryCache {
    revision: u64,
    slots: Vec<Slot>,
}

impl PoseGeometryCache {
    pub(crate) fn clear(&mut self) {
        self.revision = 0;
        self.slots.clear();
    }

    pub(crate) fn has_entries(&self) -> bool {
        self.revision != 0 && !self.slots.is_empty()
    }

    pub(crate) fn retag(&mut self, next: u64) {
        if self.revision == 0 || next != self.revision + 1 {
            self.clear();
            return;
        }
        self.revision = next;
    }

    pub(crate) fn apply_removal(&mut self, dirty: HashSet<String>, next: u64) {
        if self.revision == 0 || next != self.revision + 1 {
            self.clear();
            return;
        }
        for slot in &mut self.slots {
            for id in &dirty {
                slot.prepared.remove(id);
            }
        }
        self.revision = next;
    }

    pub(crate) fn take_prepared(
        &mut self,
        revision: u64,
        page: &str,
        view: (u64, u64, u64),
        guard: (i32, i32, u32, u32),
        compatible: bool,
    ) -> HashMap<String, crate::geometry_snapshot::Prepared> {
        if !reuse_enabled() || self.revision != revision {
            if self.revision != revision {
                self.clear();
            }
            return HashMap::new();
        }
        self.slots.iter().position(|slot| slot.matches(page, view, guard, compatible))
            .map(|index| self.slots.remove(index).prepared)
            .unwrap_or_default()
    }

    pub(crate) fn store(
        &mut self,
        revision: u64,
        page: &str,
        view: (u64, u64, u64),
        guard: (i32, i32, u32, u32),
        compatible: bool,
        prepared: HashMap<String, crate::geometry_snapshot::Prepared>,
    ) {
        if !reuse_enabled() || revision == 0 {
            return;
        }
        if self.revision != 0 && self.revision != revision {
            self.clear();
        }
        self.revision = revision;
        self.slots.retain(|slot| !slot.matches(page, view, guard, compatible));
        self.slots.push(Slot { page: page.to_owned(), view, guard, compatible, prepared });
        while self.slots.len() > SLOT_LIMIT {
            self.slots.remove(0);
        }
    }
}

pub(crate) fn dirty_pose(doc: &Document, ids: &[String], parents: &impl ParentLookup) -> HashSet<String> {
    dirty_patch(doc, &[], ids, parents)
}

pub(crate) fn dirty_patch(doc: &Document, own_only: &[String], subtree: &[String], parents: &impl ParentLookup) -> HashSet<String> {
    let mut dirty = HashSet::new();
    for id in own_only {
        parents.for_each_ancestor(id, |ancestor| {
            dirty.insert(ancestor.to_owned());
        });
        dirty.insert(id.clone());
    }
    for id in subtree {
        parents.for_each_ancestor(id, |ancestor| {
            dirty.insert(ancestor.to_owned());
        });
        let mut stack = vec![id.clone()];
        while let Some(current) = stack.pop() {
            if let Some(node) = doc.nodes.get(&current) {
                stack.extend(node.render_children().iter().cloned());
            }
            dirty.insert(current);
        }
    }
    dirty
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::math::Rect;
    use crate::path::Path;

    fn polygon(points: &[[f64; 2]], closed: bool) -> Path {
        let mut path = Path::default();
        path.commands.push(Command::Move(Point::new(points[0][0], points[0][1])));
        for point in &points[1..] {
            path.commands.push(Command::Line(Point::new(point[0], point[1])));
        }
        if closed {
            path.commands.push(Command::Close);
        }
        path
    }

    fn assert_matches(path: &Path, matrix: Transform) {
        let contours = line_contours(path, matrix).expect("line path");
        let realized = realize(&contours, matrix.0[4], matrix.0[5]);
        let flattened = path.flatten_for_fill(matrix, 0.015625, Rect::new(-20, -30, 400, 300), false).unwrap();
        assert!(contours_bits_eq(&realized, &flattened), "matrix={:?}", matrix.0);
        let biased = path.flatten_for_fill(matrix, 0.0001220703125, Rect::new(0, 0, 64, 64), true).unwrap();
        assert!(contours_bits_eq(&realized, &biased));
    }

    #[test]
    fn straight_contours_match_fill_flatten_at_every_translation() {
        let path = polygon(&[[0., 0.], [40., 0.], [40., 18.], [12.5, 30.], [0., 18.]], true);
        let open = polygon(&[[2., 3.], [9., -4.], [14., 8.]], false);
        let mut two = polygon(&[[0., 0.], [8., 0.], [8., 8.]], true);
        two.commands.push(Command::Move(Point::new(20., 4.)));
        two.commands.push(Command::Line(Point::new(28., 4.)));
        two.commands.push(Command::Line(Point::new(24., 12.)));
        two.commands.push(Command::Close);
        for path in [&path, &open, &two] {
            for (tx, ty) in [(0., 0.), (0.5, -0.25), (12.375, 4.125), (-410., 358.), (1000.5, -20.)] {
                for (a, d) in [(1., 1.), (1.25, 1.25), (2., 0.5)] {
                    assert_matches(path, Transform([a, 0., 0., d, tx, ty]));
                }
                assert_matches(path, Transform([0.8, -0.2, 0.15, 1.1, tx, ty]));
            }
        }
        let mut cubic = path.clone();
        cubic.commands.insert(2, Command::Cubic(Point::new(1., 2.), Point::new(3., 4.), Point::new(5., 6.)));
        assert!(line_contours(&cubic, Transform::default()).is_none());
    }

    #[test]
    fn env_flags_use_once_lock_and_honor_thread_local_overrides() {
        let cell = OnceLock::new();
        assert!(cached_default_on_env("FUTUREOX_NONEXISTENT_TEST_FLAG_2170", &cell));
        assert_eq!(cell.get(), Some(&true));

        set_reuse_enabled(Some(false));
        assert!(!reuse_enabled());
        set_reuse_enabled(Some(true));
        assert!(reuse_enabled());
        set_reuse_enabled(None);

        set_line_basis_enabled(Some(false));
        assert!(!line_basis_enabled());
        set_line_basis_enabled(Some(true));
        assert!(line_basis_enabled());
        set_line_basis_enabled(None);
    }
}
