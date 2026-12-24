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
    /// Contiguous CSR bucket structure (`TAOCP` Vol. 3 §5.2.5 distribution counting).
    bucket_offsets: Vec<u32>,
    bucket_cursors: Vec<u32>,
    edge_first_row: Vec<u32>,
    bucket_edges: Vec<u32>,
    bucket_scratch: Vec<usize>,
    active: Vec<ActiveEdge>,
    next_order: u32,
    vertical_only: bool,
}
impl RasterWorkspace {
    const THREAD_LOCAL_MAX_BYTES: usize = 2 * 1024 * 1024;

    fn approx_bytes(&self) -> usize {
        self.edges.capacity() * std::mem::size_of::<Edge>()
            + self.bucket_offsets.capacity() * std::mem::size_of::<u32>()
            + self.bucket_cursors.capacity() * std::mem::size_of::<u32>()
            + self.edge_first_row.capacity() * std::mem::size_of::<u32>()
            + self.bucket_edges.capacity() * std::mem::size_of::<u32>()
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

    /// Update surviving active crossings in place using the original binary64
    /// formula. On steady-state rows with no retirements only the 8-byte `x`
    /// field is written, avoiding 56-byte struct copies.
    fn advance_active(&mut self, y: f64) -> Result<(), String> {
        let mut write = 0usize;
        let len = self.active.len();
        for read in 0..len {
            if read > 0 && (read & 255) == 0 {
                checkpoint()?;
            }
            if self.active[read].by > y {
                let x = self.active[read].crossing(y);
                if write == read {
                    self.active[read].x = x;
                } else {
                    let mut entry = self.active[read];
                    entry.x = x;
                    self.active[write] = entry;
                }
                write += 1;
            }
        }
        self.active.truncate(write);
        Ok(())
    }

    fn order_active(&mut self) -> Result<(), String> {
        // Exploit coherence from the preceding row. Crossings were recomputed
        // with the exact binary64 formula; never accumulate slope. Bound
        // insertion work before falling back on complex crossings.
        let len = self.active.len();
        if len <= 1 {
            return Ok(());
        }
        let limit = len.saturating_mul(4);
        let mut moves = 0usize;
        for i in 1..len {
            if (i & 255) == 0 {
                checkpoint()?;
            }
            if active_order(&self.active[i - 1], &self.active[i]).is_le() {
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

    /// Build contiguous CSR row buckets via 2-pass distribution counting
    /// (`TAOCP` Vol. 3 §5.2.5), eliminating linked-list pointer chasing.
    fn build_csr_buckets(
        &mut self,
        rows: usize,
        mut row_of: impl FnMut(&Edge) -> usize,
    ) -> Result<(), String> {
        let edge_count = self.edges.len();
        self.bucket_offsets.clear();
        self.bucket_offsets.resize(rows + 1, 0);
        self.edge_first_row.clear();
        self.edge_first_row.reserve(edge_count);
        let mut total = 0u32;
        for i in 0..edge_count {
            if i > 0 && (i & 255) == 0 {
                checkpoint()?;
            }
            let first = row_of(&self.edges[i]);
            if first < rows {
                self.edge_first_row.push(first as u32);
                self.bucket_offsets[first + 1] += 1;
                total += 1;
            } else {
                self.edge_first_row.push(u32::MAX);
            }
        }
        for r in 1..=rows {
            self.bucket_offsets[r] += self.bucket_offsets[r - 1];
        }
        self.bucket_cursors.clear();
        self.bucket_cursors
            .extend_from_slice(&self.bucket_offsets[..rows]);
        self.bucket_edges.clear();
        self.bucket_edges.resize(total as usize, 0);
        for (i, &first) in self.edge_first_row.iter().enumerate() {
            if first != u32::MAX {
                let r = first as usize;
                let dst = self.bucket_cursors[r] as usize;
                self.bucket_cursors[r] = (dst + 1) as u32;
                self.bucket_edges[dst] = i as u32;
            }
        }
        Ok(())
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
            self.build_csr_buckets(rows, |e| first_sample_row(e.ay, rect.y, sample, rows))?;
            for row in 0..rows {
                // Also runs on empty/retraced rows, before any output callback.
                checkpoint()?;
                let py = sample_row_y(rect.y, row, sample);
                self.advance_active(py)?;
                let b_start = self.bucket_offsets[row] as usize;
                let b_end = self.bucket_offsets[row + 1] as usize;
                let b_len = b_end - b_start;
                if b_len == 1 {
                    let idx = self.bucket_edges[b_start] as usize;
                    if self.edges[idx].by > py {
                        self.activate(idx, py);
                    }
                } else if b_len > 1 {
                    self.bucket_scratch.clear();
                    for pos in b_start..b_end {
                        if pos > b_start && ((pos - b_start) & 255) == 0 {
                            checkpoint()?;
                        }
                        let idx = self.bucket_edges[pos] as usize;
                        if self.edges[idx].by > py {
                            self.bucket_scratch.push(idx);
                        }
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
        let left_clip = f64::from(rect.x);
        let right_clip = f64::from(rect.right());
        if self.edges.len() >= 16 && rows > 0 && rows <= self.edges.len().saturating_mul(16) {
            self.build_csr_buckets(rows, |e| {
                ((e.ay - f64::from(rect.y)) * 8. - 0.5).ceil().max(0.) as usize
            })?;
            for row in 0..rows {
                checkpoint()?;
                let y = f64::from(rect.y) + (row as f64 + 0.5) / 8.;
                self.advance_active(y)?;
                let b_start = self.bucket_offsets[row] as usize;
                let b_end = self.bucket_offsets[row + 1] as usize;
                for pos in b_start..b_end {
                    if pos > b_start && ((pos - b_start) & 255) == 0 {
                        checkpoint()?;
                    }
                    let idx = self.bucket_edges[pos] as usize;
                    if self.edges[idx].by > y {
                        self.activate(idx, y);
                    }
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
            return Ok(true);
        }
        self.edges.sort_by(|a, b| a.ay.total_cmp(&b.ay));
        let mut next = 0usize;
        for row in 0..rows {
            checkpoint()?;
            let y = f64::from(rect.y) + (row as f64 + 0.5) / 8.;
            self.advance_active(y)?;
            let mut scanned = 0usize;
            while next < self.edges.len() && self.edges[next].ay <= y {
                if scanned > 0 && (scanned & 255) == 0 {
                    checkpoint()?;
                }
                if self.edges[next].by > y {
                    self.activate(next, y);
                }
                next += 1;
                scanned += 1;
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
