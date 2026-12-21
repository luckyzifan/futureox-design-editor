//! Shared scan conversion for CPU coverage and GPU interval programs.
//! Edge differences are cached, but the original binary64 intersection operation
//! order is retained. In particular, incremental x += slope would change pixels.
use super::*;

pub(super) const MAX_SCANLINE_EDGE_VISITS: u64 = 8_000_000;

const SAMPLE_Y_ORDER: [usize; 4] = [0, 1, 2, 3];
const _: () = {
    assert!(crate::sampling::SAMPLE_OFFSETS[0].1 == 0.125);
    assert!(crate::sampling::SAMPLE_OFFSETS[1].1 == 0.375);
    assert!(crate::sampling::SAMPLE_OFFSETS[2].1 == 0.625);
    assert!(crate::sampling::SAMPLE_OFFSETS[3].1 == 0.875);
};
const SAMPLE_BUCKET_MIN_EDGES: usize = 64;

#[derive(Clone, Copy)]
pub(super) struct Edge {
    pub ax: f64,
    pub ay: f64,
    pub by: f64,
    pub sign: i32,
    dx: f64,
    dy: f64,
}
impl Edge {
    #[inline(always)]
    fn crossing(self, y: f64) -> f64 {
        self.ax + (y - self.ay) * self.dx / self.dy
    }
}

fn edge(
    a: Point,
    b: Point,
    rect: Rect,
    samples: u32,
    visits: &mut u64,
    max: u64,
) -> Result<Option<Edge>, String> {
    if a.y == b.y || (samples == 8 && (a.y - b.y).abs() < 1e-14) {
        return Ok(None);
    }
    let low = a.y.min(b.y).max(f64::from(rect.y));
    let high = a.y.max(b.y).min(f64::from(rect.bottom()));
    if high <= low {
        return Ok(None);
    }
    let (a, b, sign) = if a.y < b.y { (a, b, 1) } else { (b, a, -1) };
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    if !dx.is_finite() || !dy.is_finite() {
        return Err("Non-finite scanline interpolation".into());
    }
    for y in [low, high] {
        let offset = y - a.y;
        let product = offset * dx;
        let quotient = product / dy;
        let crossing = a.x + quotient;
        if [offset, product, quotient, crossing]
            .iter()
            .any(|x| !x.is_finite())
        {
            return Err("Non-finite scanline interpolation".into());
        }
    }
    let rows = u64::from(rect.h) * u64::from(samples);
    let count = (((high - low) * f64::from(samples)).ceil() as u64 + 1).min(rows);
    *visits = visits.saturating_add(count);
    if *visits > max {
        return Err("Scanline work budget exceeded".into());
    }
    Ok(Some(Edge {
        ax: a.x,
        ay: a.y,
        by: b.y,
        sign,
        dx,
        dy,
    }))
}

#[derive(Clone, Copy)]
struct ActiveEdge {
    ax: f64,
    ay: f64,
    by: f64,
    dx: f64,
    dy: f64,
    x: f64,
    order: u32,
    sign: i32,
}
impl ActiveEdge {
    #[inline(always)]
    fn from_edge(edge: Edge, order: u32, y: f64) -> Self {
        Self {
            ax: edge.ax,
            ay: edge.ay,
            by: edge.by,
            dx: edge.dx,
            dy: edge.dy,
            x: edge.crossing(y),
            order,
            sign: edge.sign,
        }
    }
    #[inline(always)]
    fn crossing(&self, y: f64) -> f64 {
        self.ax + (y - self.ay) * self.dx / self.dy
    }
}
#[inline(always)]
fn active_order(a: &ActiveEdge, b: &ActiveEdge) -> std::cmp::Ordering {
    a.x.total_cmp(&b.x).then_with(|| a.order.cmp(&b.order))
}

#[inline]
fn sample_row_y(rect_y: i32, row: usize, sample: Option<usize>) -> f64 {
    match sample {
        Some(s) => f64::from(rect_y + row as i32) + crate::sampling::SAMPLE_OFFSETS[s].1,
        None => f64::from(rect_y + (row / 4) as i32) + crate::sampling::SAMPLE_OFFSETS[row & 3].1,
    }
}

#[inline]
fn first_sample_row(ay: f64, rect_y: i32, sample: Option<usize>, rows: usize) -> usize {
    if rows == 0 {
        return 0;
    }
    let raw = match sample {
        Some(s) => (ay - f64::from(rect_y) - crate::sampling::SAMPLE_OFFSETS[s].1).ceil(),
        None => ((ay - f64::from(rect_y)) * 4. - 0.5).ceil(),
    };
    let mut first = if raw <= 0. {
        0
    } else if raw >= rows as f64 {
        rows
    } else {
        raw as usize
    };
    while first > 0 && ay <= sample_row_y(rect_y, first - 1, sample) {
        first -= 1;
    }
    while first < rows && ay > sample_row_y(rect_y, first, sample) {
        first += 1;
    }
    first
}

/// Reused within one painter. No document identity or rendered coverage is cached.
#[derive(Default)]
pub struct RasterWorkspace {
    edges: Vec<Edge>,
    buckets: Vec<(usize, usize)>,
    links: Vec<usize>,
    bucket_scratch: Vec<usize>,
    active: Vec<ActiveEdge>,
    next_order: u32,
    vertical_only: bool,
}
impl RasterWorkspace {
    const THREAD_LOCAL_MAX_BYTES: usize = 2 * 1024 * 1024;

    fn approx_bytes(&self) -> usize {
        self.edges.capacity() * std::mem::size_of::<Edge>()
            + self.buckets.capacity() * std::mem::size_of::<(usize, usize)>()
            + self.links.capacity() * std::mem::size_of::<usize>()
            + self.bucket_scratch.capacity() * std::mem::size_of::<usize>()
            + self.active.capacity() * std::mem::size_of::<ActiveEdge>()
    }

    pub(crate) fn with_thread_local<R>(f: impl FnOnce(&mut Self) -> R) -> R {
        thread_local! {
            static WORKSPACE: std::cell::RefCell<RasterWorkspace> =
                std::cell::RefCell::new(RasterWorkspace::default());
        }
        WORKSPACE.with(|cell| {
            if let Ok(mut ws) = cell.try_borrow_mut() {
                let out = f(&mut ws);
                if ws.approx_bytes() > Self::THREAD_LOCAL_MAX_BYTES {
                    *ws = Self::default();
                }
                out
            } else {
                let mut ws = Self::default();
                f(&mut ws)
            }
        })
    }

    fn prepare(
        &mut self,
        cs: &[Contour],
        rect: Rect,
        samples: u32,
        max: u64,
    ) -> Result<(), String> {
        self.edges.clear();
        self.active.clear();
        self.next_order = 0;
        self.vertical_only = true;
        let mut vertical_x = None;
        let mut visits = 0;
        // Called after point/clip validation, including the rectangle fast path.
        for c in cs.iter().filter(|c| c.closed && c.points.len() >= 3) {
            checkpoint()?;
            for (i, &a) in c.points.iter().enumerate() {
                if i > 0 && (i & 255) == 0 {
                    checkpoint()?;
                }
                if let Some(e) = edge(
                    a,
                    c.points[(i + 1) % c.points.len()],
                    rect,
                    samples,
                    &mut visits,
                    max,
                )? {
                    self.vertical_only &= e.dx == 0. && vertical_x.is_none_or(|x| x == e.ax);
                    vertical_x.get_or_insert(e.ax);
                    self.edges.push(e);
                }
            }
        }
        Ok(())
    }

    #[inline]
    fn activate(&mut self, index: usize, y: f64) {
        let edge = self.edges[index];
        self.active
            .push(ActiveEdge::from_edge(edge, self.next_order, y));
        self.next_order += 1;
    }

    /// Compact surviving active edges and recompute their binary64 crossing in
    /// one sequential pass over `self.active`, avoiding indirect `edges` gathers.
    fn advance_active(&mut self, y: f64) -> Result<(), String> {
        let mut write = 0usize;
        for read in 0..self.active.len() {
            if read > 0 && (read & 255) == 0 {
                checkpoint()?;
            }
            let mut entry = self.active[read];
            if entry.by > y {
                entry.x = entry.crossing(y);
                self.active[write] = entry;
                write += 1;
            }
        }
        self.active.truncate(write);
        Ok(())
    }

    fn order_active(&mut self) -> Result<(), String> {
        // Like tiny-skia's active-edge repair, exploit order from the preceding
        // row. Crossings were recomputed with the original formula; never
        // accumulate slope. Authored activation order resolves ties exactly
        // like the old stable full sort. Bound insertion work before falling
        // back on complex paths.
        if self.active.len() <= 1 {
            return Ok(());
        }
        let limit = self.active.len().saturating_mul(4);
        let mut moves = 0usize;
        for i in 1..self.active.len() {
            if (i & 255) == 0 {
                checkpoint()?;
            }
            if !active_order(&self.active[i - 1], &self.active[i]).is_gt() {
                continue;
            }
            let value = self.active[i];
            let mut j = i;
            while j > 0 && active_order(&self.active[j - 1], &value).is_gt() {
                self.active[j] = self.active[j - 1];
                j -= 1;
                moves += 1;
                if (moves & 1023) == 0 {
                    checkpoint()?;
                }
                if moves > limit {
                    self.active[j] = value;
                    self.active.sort_unstable_by(active_order);
                    return checkpoint();
                }
            }
            self.active[j] = value;
        }
        Ok(())
    }

    fn init_buckets(&mut self, rows: usize) {
        self.buckets.clear();
        self.buckets.resize(rows, (usize::MAX, usize::MAX));
        self.links.clear();
        self.links.resize(self.edges.len(), usize::MAX);
    }

    #[inline]
    fn push_bucket(&mut self, bucket: usize, edge_index: usize) {
        let (head, tail) = &mut self.buckets[bucket];
        if *tail == usize::MAX {
            *head = edge_index;
        } else {
            self.links[*tail] = edge_index;
        }
        *tail = edge_index;
    }

    pub(super) fn sample_spans(
        &mut self,
        cs: &[Contour],
        rect: Rect,
        even_odd: bool,
        sample: Option<usize>,
        mut emit: impl FnMut(u32, f64, f64) -> Result<bool, String>,
    ) -> Result<bool, String> {
        validate_sample(sample)?;
        if u64::from(rect.h) * 4 > MAX_SCANLINE_EDGE_VISITS {
            return Err("Scanline row budget exceeded".into());
        }
        if let Some([x0, y0, x1, y1]) = crate::coverage::rectangle(cs) {
            for y in rect.y..rect.bottom() {
                checkpoint()?;
                for index in SAMPLE_Y_ORDER {
                    if sample.is_some_and(|s| s != index) {
                        continue;
                    }
                    let py = f64::from(y) + crate::sampling::SAMPLE_OFFSETS[index].1;
                    if py >= y0 && py < y1 && !emit((y - rect.y) as u32 * 4 + index as u32, x0, x1)?
                    {
                        return Ok(false);
                    }
                }
            }
            return Ok(true);
        }
        self.prepare(cs, rect, 4, MAX_SCANLINE_EDGE_VISITS)?;
        // A common vertical supporting line cannot enclose horizontal area.
        // Admission above still counts every authored edge, including retraces.
        if self.vertical_only {
            return Ok(true);
        }
        let rows = if sample.is_some() {
            rect.h as usize
        } else {
            rect.h as usize * 4
        };
        if self.edges.len() > SAMPLE_BUCKET_MIN_EDGES
            && rows > 0
            && rows <= self.edges.len().saturating_mul(8)
        {
            self.init_buckets(rows);
            for i in 0..self.edges.len() {
                if i > 0 && (i & 255) == 0 {
                    checkpoint()?;
                }
                let first = first_sample_row(self.edges[i].ay, rect.y, sample, rows);
                if first < rows {
                    self.push_bucket(first, i);
                }
            }
            for row in 0..rows {
                // Also runs on empty/retraced rows, before any output callback.
                checkpoint()?;
                let py = sample_row_y(rect.y, row, sample);
                self.advance_active(py)?;
                let head = self.buckets[row].0;
                if head != usize::MAX {
                    if self.links[head] == usize::MAX {
                        if self.edges[head].by > py {
                            self.activate(head, py);
                        }
                    } else {
                        self.bucket_scratch.clear();
                        let mut at = head;
                        let mut count = 0usize;
                        while at != usize::MAX {
                            if count > 0 && (count & 255) == 0 {
                                checkpoint()?;
                            }
                            if self.edges[at].by > py {
                                self.bucket_scratch.push(at);
                            }
                            at = self.links[at];
                            count += 1;
                        }
                        if self.bucket_scratch.len() > 1 {
                            let edges = &self.edges;
                            self.bucket_scratch.sort_unstable_by(|&a, &b| {
                                edges[a].ay.total_cmp(&edges[b].ay).then_with(|| a.cmp(&b))
                            });
                        }
                        for i in 0..self.bucket_scratch.len() {
                            let idx = self.bucket_scratch[i];
                            self.activate(idx, py);
                        }
                    }
                }
                self.order_active()?;
                let out_row = match sample {
                    Some(s) => row as u32 * 4 + s as u32,
                    None => row as u32,
                };
                if !emit_crossings(&self.active, even_odd, |l, r| emit(out_row, l, r))? {
                    return Ok(false);
                }
            }
            return Ok(true);
        }
        self.edges.sort_by(|a, b| a.ay.total_cmp(&b.ay));
        let mut next = 0usize;
        for row in 0..rows {
            // Also runs on empty/retraced rows, before any output callback.
            checkpoint()?;
            let py = sample_row_y(rect.y, row, sample);
            self.advance_active(py)?;
            let mut scanned = 0usize;
            while next < self.edges.len() && self.edges[next].ay <= py {
                if scanned > 0 && (scanned & 255) == 0 {
                    checkpoint()?;
                }
                if self.edges[next].by > py {
                    self.activate(next, py);
                }
                next += 1;
                scanned += 1;
            }
            self.order_active()?;
            let out_row = match sample {
                Some(s) => row as u32 * 4 + s as u32,
                None => row as u32,
            };
            if !emit_crossings(&self.active, even_odd, |l, r| emit(out_row, l, r))? {
                return Ok(false);
            }
        }
        Ok(true)
    }

    pub(super) fn area_spans(
        &mut self,
        cs: &[Contour],
        rect: Rect,
        even_odd: bool,
        mut emit: impl FnMut(u32, f64, f64) -> Result<bool, String>,
    ) -> Result<bool, String> {
        let rows = u64::from(rect.h) * 8;
        if rows > MAX_SCANLINE_EDGE_VISITS {
            return Err("Scanline row budget exceeded".into());
        }
        self.prepare(cs, rect, 8, MAX_SCANLINE_EDGE_VISITS)?;
        if self.vertical_only {
            return Ok(true);
        }
        let rows = rows as usize;
        self.init_buckets(rows);
        for i in 0..self.edges.len() {
            if i > 0 && (i & 255) == 0 {
                checkpoint()?;
            }
            let first = ((self.edges[i].ay - f64::from(rect.y)) * 8. - 0.5)
                .ceil()
                .max(0.) as usize;
            if first < rows {
                self.push_bucket(first, i);
            }
        }
        let left_clip = f64::from(rect.x);
        let right_clip = f64::from(rect.right());
        for row in 0..rows {
            checkpoint()?;
            let y = f64::from(rect.y) + (row as f64 + 0.5) / 8.;
            self.advance_active(y)?;
            let mut at = self.buckets[row].0;
            let mut count = 0usize;
            while at != usize::MAX {
                if count > 0 && (count & 255) == 0 {
                    checkpoint()?;
                }
                if self.edges[at].by > y {
                    self.activate(at, y);
                }
                at = self.links[at];
                count += 1;
            }
            self.order_active()?;
            if !emit_crossings(&self.active, even_odd, |l, r| {
                let left = l.max(left_clip);
                let right = r.min(right_clip);
                if right <= left {
                    Ok(true)
                } else {
                    emit(row as u32, left, right)
                }
            })? {
                return Ok(false);
            }
        }
        Ok(true)
    }
}

fn emit_crossings(
    active: &[ActiveEdge],
    even_odd: bool,
    mut emit: impl FnMut(f64, f64) -> Result<bool, String>,
) -> Result<bool, String> {
    let mut winding = 0_i64;
    let mut left = 0.;
    for (i, edge) in active.iter().enumerate() {
        if i > 0 && (i & 255) == 0 {
            checkpoint()?;
        }
        let before = if even_odd {
            winding % 2 != 0
        } else {
            winding != 0
        };
        winding += i64::from(edge.sign);
        let after = if even_odd {
            winding % 2 != 0
        } else {
            winding != 0
        };
        if !before && after {
            left = edge.x;
        } else if before && !after && !emit(left, edge.x)? {
            return Ok(false);
        }
    }
    Ok(true)
}

#[cfg(test)]
pub fn check_work(cs: &[Contour], rect: Rect, samples: u32, max: u64) -> Result<(), String> {
    RasterWorkspace::default().prepare(cs, rect, samples, max)
}
