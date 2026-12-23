#[cfg(not(target_arch = "wasm32"))]
use super::CachedProgram;
use super::{
    Arc, CanonicalTileDemand, Document, HashMap, PoseAreaJob, ProgramCache, Rect,
    canonical_guard_key, reuse_axis_aligned_rectangle,
};

#[cfg(all(test, not(target_arch = "wasm32")))]
thread_local! {
    static TEST_TILE_POLICY: std::cell::Cell<Option<bool>> = const { std::cell::Cell::new(None) };
    static TILE_JOBS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// This switch belongs to the native preparation process. No packet field
/// can turn on parallelism or raise the worker limit.
pub(super) fn parallel_tiles() -> bool {
    #[cfg(target_arch = "wasm32")]
    {
        false
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        #[cfg(test)]
        if let Some(enabled) = TEST_TILE_POLICY.get() {
            return enabled;
        }
        static ENABLED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        *ENABLED.get_or_init(|| {
            std::env::var("FUTUREOX_PARALLEL_TILE_GEOMETRY")
                .ok()
                .as_deref()
                == Some("1")
        })
    }
}

/// The clipped-board drag spends most of one core inside `AreaProgram::compile_crop`.
/// These programs are pure functions of contours that geometry preparation already
/// owns. Build the missing ones on the otherwise idle cores, then let the
/// existing single-threaded walk install them in painter order. A miss keeps
/// the original compile; cancellation uses the same shared flag as tile batches.
/// An integer device shift reuses exact rectangles first; the remaining curves
/// still compile here, including while that shift is active.
pub(super) fn warm_pose_area_programs(
    doc: &Document,
    prepared: &HashMap<String, crate::geometry_snapshot::Prepared>,
    programs: &mut ProgramCache,
    extent: Rect,
    emission_guard: (i32, i32, u32, u32),
    samples: bool,
    keep_phase: bool,
    device_shift: Option<(i32, i32)>,
    soft_errors: bool,
    demand: Option<CanonicalTileDemand>,
) -> Result<(), String> {
    let mut jobs = Vec::new();
    // Keep the total speculative edge/scanline work bounded even when
    // many individually small paths overlap. The normal compiler remains
    // responsible for admission, packing and any analytic overflow.
    let mut remaining_edge_rows: usize = 65_536;
    for (index, (id, entry)) in prepared.iter().enumerate() {
        if demand.is_some() && index % 256 == 0 {
            crate::render_cancellation::checkpoint()?;
        }
        if entry.support_culled || entry.bounds.empty() {
            continue;
        }
        let Some(node) = doc.nodes.get(id) else {
            continue;
        };
        if !node.visible || (soft_errors && node.opacity <= 0.0) {
            continue;
        }
        let limit = entry.bounds.intersect(extent);
        // Only select work here. Compile the *original* crop, never clip
        // geometry at the demand seam or change the analytic guard.
        if limit.empty() || demand.is_some_and(|d| d.misses(limit)) {
            continue;
        }
        if demand.is_some()
            && (!node.render_children().is_empty()
                || node.mask
                || !node.effects.is_empty()
                || !node.strokes.is_empty()
                || entry.segments > 2048
                || limit.pixels() > 65536)
        {
            continue;
        }
        let guard_key = canonical_guard_key(Some(entry), emission_guard);
        let mut push = |slot: usize,
                        bounds: Rect,
                        contours: Arc<Vec<crate::path::Contour>>,
                        even_odd: bool| {
            let Ok(crop) = crate::area_program::clip_bounds(bounds, limit) else {
                return;
            };
            let shape = (
                slot, crop.x, crop.y, crop.w, crop.h, guard_key, even_odd, samples,
            );
            if programs.contains(id, &shape) {
                return;
            }
            if demand.is_none()
                && reuse_axis_aligned_rectangle(programs, doc, id, shape, &contours, device_shift)
                    .is_some()
            {
                return;
            }
            jobs.push(PoseAreaJob {
                id: id.clone(),
                shape,
                contours,
                crop,
                even_odd,
                samples,
            });
        };
        push(
            0,
            entry.fill_program_bounds,
            Arc::clone(&entry.fill),
            node.kind != "text" && node.fill_even_odd(),
        );
        for (index, stroke) in node.strokes.iter().enumerate() {
            if !crate::individual_stroke::stroke_has_ink(node, stroke) {
                continue;
            }
            let Some(bounds) = entry.stroke_program_bounds.get(index).copied() else {
                continue;
            };
            let Some(contours) = entry.strokes.get(index).cloned() else {
                continue;
            };
            push(index + 1, bounds, contours, false);
        }
        // Decline the entire speculative batch on overflow. Never
        // select a nondeterministic prefix of the prepared HashMap.
        if demand.is_some() {
            if jobs.len() > 256 {
                return Ok(());
            }
            if let Some(job) = jobs.last().filter(|job| job.id == *id) {
                let edges = job
                    .contours
                    .iter()
                    .fold(1usize, |total, c| total.saturating_add(c.points.len()));
                let Some(left) =
                    remaining_edge_rows.checked_sub(edges.saturating_mul(job.crop.h as usize))
                else {
                    return Ok(());
                };
                remaining_edge_rows = left;
            }
        }
    }
    jobs.sort_by(|a, b| a.id.cmp(&b.id).then(a.shape.0.cmp(&b.shape.0)));
    #[cfg(target_arch = "wasm32")]
    {
        let _ = (keep_phase, soft_errors);
        return Ok(());
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let pool = crate::worker_pool::global();
        if jobs.len() < 16 || pool.concurrency() < 2 {
            return Ok(());
        }
        // Speculative pre-warm yields when another foreground owner is active
        // or the shared compute budget has no helper capacity. Otherwise it
        // runs with the admitted helper count. A miss falls back to the normal
        // compiler, so output bytes are unchanged.
        if crate::compute_budget::foreground_busy() {
            return Ok(());
        }
        let admitted = crate::compute_budget::global().enter(pool.concurrency());
        if admitted.helpers() == 0 {
            return Ok(());
        }
        #[cfg(test)]
        if demand.is_some() {
            TILE_JOBS.set(jobs.len());
        }
        let total = jobs.len();
        let jobs = Arc::new(jobs);
        let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));
        // Each claimed index has a single writer. Keep compilation independent
        // and install programs in stable order only after all workers join.
        let results = Arc::new(
            (0..total)
                .map(|_| std::sync::OnceLock::new())
                .collect::<Vec<_>>(),
        );
        let jobs_ref = Arc::clone(&jobs);
        let results_ref = Arc::clone(&results);
        let workspaces = Arc::new(std::sync::Mutex::new(
            Vec::<crate::raster::RasterWorkspace>::new(),
        ));
        let workspaces_ref = Arc::clone(&workspaces);
        pool.execute_indexed_with_helpers(
            total,
            admitted.helpers(),
            Arc::clone(&cancel),
            move |index, cancel_flag| {
                let job = &jobs_ref[index];
                let mut workspace = match workspaces_ref.lock() {
                    Ok(mut pool) => pool.pop().unwrap_or_default(),
                    Err(_) => {
                        cancel_flag.store(true, std::sync::atomic::Ordering::Release);
                        let _ = results_ref[index]
                            .set(Err("Raster workspace pool lock poisoned".into()));
                        return;
                    }
                };
                let outcome = crate::area_program::AreaProgram::compile_crop_with(
                    &mut workspace,
                    &job.contours,
                    job.crop,
                    job.even_odd,
                    job.samples,
                )
                .map(|program| {
                    Arc::new(CachedProgram::new(
                        program,
                        keep_phase.then(|| Arc::clone(&job.contours)),
                    ))
                });
                if let Ok(mut pool) = workspaces_ref.lock() {
                    pool.push(workspace);
                }
                if let Err(ref error) = outcome {
                    if !soft_errors || error == crate::error_codes::PREVIEW_CANCELLED {
                        cancel_flag.store(true, std::sync::atomic::Ordering::Release);
                    }
                }
                let _ = results_ref[index].set(outcome);
            },
        )?;
        let results = results.iter().map(|slot| slot.get().cloned());
        let mut failure = None;
        for (job, outcome) in jobs.iter().zip(results) {
            match outcome {
                Some(Ok(program)) => programs.insert(&job.id, job.shape, program),
                Some(Err(error)) => {
                    if !soft_errors && failure.is_none() && error != "PREVIEW_CANCELLED" {
                        failure = Some(error);
                    }
                }
                None if cancel.load(std::sync::atomic::Ordering::Acquire) => {}
                None => return Err("Missing area compilation result".into()),
            }
        }
        if let Some(error) = failure {
            return Err(error);
        }
        if cancel.load(std::sync::atomic::Ordering::Acquire) {
            return Err(crate::error_codes::PREVIEW_CANCELLED.into());
        }
        Ok(())
    }
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::{TEST_TILE_POLICY, TILE_JOBS};
    use serde_json::json;

    static WARM_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn fixture() -> (Vec<u8>, String, String) {
        let font = std::fs::read(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../../frontend/design-client/public/fonts/NotoSansSC.ttf"),
        )
        .unwrap();
        let mut nodes = serde_json::Map::new();
        let mut roots = Vec::new();
        for i in 0..64 {
            let id = format!("circle{i}");
            roots.push(id.clone());
            nodes.insert(
                id.clone(),
                json!({"id":id,"kind":"ellipse","width":20,"height":20,
                "transform":[1,0,0,1,(i%8)*30,(i/8)*30],
                "fills":[{"kind":"solid","color":"#234567"}]}),
            );
        }
        let doc = json!({"schemaVersion":20,"id":"curves","name":"curves","nodes":nodes,
            "pages":[{"id":"p","name":"p","background":"#ffffff","children":roots}]})
        .to_string();
        let options = json!({"pageId":"p","width":256,"height":256,
            "view":{"x":0.25,"y":0.125,"zoom":1},"rasterProfile":"analytic",
            "gpuViewport":{"x":0,"y":0,"w":256,"h":256},
            "gpuCanonicalTileDemand":{"x":0,"y":0,"w":116,"h":256},
            "gpuCanonicalTileParts":[{"x":0,"y":0,"w":116,"h":84},{"x":0,"y":120,"w":116,"h":96}]})
        .to_string();
        (font, doc, options)
    }

    fn compile(font: &[u8], doc: &str, options: &str, enabled: bool) -> (Vec<u8>, usize) {
        TEST_TILE_POLICY.set(Some(enabled));
        TILE_JOBS.set(0);
        let mut native = crate::preparation::Preparation::for_packet_comparison(font).unwrap();
        native
            .request("canvas", "load_document", &[json!(doc)])
            .unwrap();
        let packet = native
            .request("canvas", "compile_gpu_packet", &[json!(options)])
            .unwrap()
            .bytes;
        TEST_TILE_POLICY.set(None);
        (packet, TILE_JOBS.get())
    }

    #[test]
    fn canonical_tile_parallel_geometry_matches_serial_packet() {
        let _lock = WARM_TEST_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let (font, doc, options) = fixture();
        let (control, serial_jobs) = compile(&font, &doc, &options, false);
        let (candidate, jobs) = compile(&font, &doc, &options, true);
        assert_eq!(serial_jobs, 0);
        if crate::worker_pool::global().concurrency() >= 2
            && crate::compute_budget::global().helper_limit() >= 2
        {
            assert_eq!(jobs, 28);
        }
        assert!(!control.is_empty());
        assert_eq!(candidate.len(), control.len());
        assert_eq!(
            candidate.iter().zip(&control).position(|(a, b)| a != b),
            None,
            "serial and parallel packets differ at this byte"
        );
    }

    #[test]
    fn speculative_warm_yields_when_budget_saturated_or_foreground_busy() {
        let _lock = WARM_TEST_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let (font, doc, options) = fixture();
        let (control, _) = compile(&font, &doc, &options, false);

        let (ready_tx, ready) = std::sync::mpsc::channel();
        let (release_tx, release) = std::sync::mpsc::channel::<()>();
        let holder = std::thread::spawn(move || {
            let _permit = crate::compute_budget::global().enter(usize::MAX);
            ready_tx.send(()).unwrap();
            let _ = release.recv();
        });
        ready.recv().unwrap();
        let (packet, jobs) = compile(&font, &doc, &options, true);
        drop(release_tx);
        holder.join().unwrap();
        assert_eq!(
            jobs, 0,
            "warm must yield when the shared budget is saturated"
        );
        assert_eq!(packet, control);

        let (ready_tx, ready) = std::sync::mpsc::channel();
        let (release_tx, release) = std::sync::mpsc::channel::<()>();
        let holder = std::thread::spawn(move || {
            let _scope = crate::compute_budget::foreground_scope();
            ready_tx.send(()).unwrap();
            let _ = release.recv();
        });
        ready.recv().unwrap();
        let (packet, jobs) = compile(&font, &doc, &options, true);
        drop(release_tx);
        holder.join().unwrap();
        assert_eq!(jobs, 0, "warm must yield while foreground work is active");
        assert_eq!(packet, control);
    }
}
