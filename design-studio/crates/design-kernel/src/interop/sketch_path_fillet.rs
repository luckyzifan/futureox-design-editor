#[cfg(not(target_arch = "wasm32"))]
use super::{
    Error, Result, SketchImportReport, archive_limit, archive_limits, import_sketch_report,
};
// The helper path constant only exists on macOS (see DEFAULT_FIG2SKETCH); importing
// it unconditionally broke every other native build (#4759).
#[cfg(all(not(target_arch = "wasm32"), target_os = "macos"))]
use super::DEFAULT_FIG2SKETCH;
#[cfg(not(target_arch = "wasm32"))]
use std::io::Read;

#[cfg(not(target_arch = "wasm32"))]
pub(super) fn fig2sketch_path() -> Option<std::path::PathBuf> {
    if let Ok(path) = std::env::var("FIG2SKETCH_BIN") {
        return Some(std::path::PathBuf::from(path));
    }
    #[cfg(target_os = "macos")]
    {
        Some(std::path::PathBuf::from(DEFAULT_FIG2SKETCH))
    }
    #[cfg(not(target_os = "macos"))]
    {
        // Windows/Linux hosts ship the converter next to the application binary;
        // a hardcoded Sketch.app path would silently point at a directory that
        // cannot exist on these platforms.
        let name = if cfg!(windows) {
            "fig2sketch.exe"
        } else {
            "fig2sketch"
        };
        let candidate = std::env::current_exe().ok()?.parent()?.join(name);
        candidate.is_file().then_some(candidate)
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub(super) fn import_fig_via_converter(bytes: &[u8]) -> Result<SketchImportReport> {
    let helper = fig2sketch_path().ok_or_else(|| {
        Error::Fig2Sketch(
            "converter not found; set FIG2SKETCH_BIN to the fig2sketch executable".into(),
        )
    })?;
    import_fig_via_converter_at(bytes, &helper)
}

#[cfg(not(target_arch = "wasm32"))]
fn run_fig2sketch(
    helper: &std::path::Path,
    input: &std::path::Path,
    output: &std::path::Path,
) -> Result<()> {
    let mut command = std::process::Command::new(helper);
    command
        .arg(input)
        .arg(output)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = command
        .spawn()
        .map_err(|error| Error::Fig2Sketch(error.to_string()))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| Error::Fig2Sketch("converter stderr is unavailable".into()))?;
    let reader = std::thread::spawn(move || {
        let mut stderr = stderr;
        let mut bytes = Vec::new();
        let mut chunk = [0u8; 512];
        while bytes.len() < 4096 {
            match stderr.read(&mut chunk) {
                Ok(0) => break,
                Ok(count) => bytes.extend_from_slice(&chunk[..count]),
                Err(_) => break,
            }
        }
        bytes
    });
    const TIMEOUT: std::time::Duration = std::time::Duration::from_secs(300);
    let started = std::time::Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() > TIMEOUT => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = reader.join();
                return Err(Error::Fig2Sketch("converter timed out after 300 s".into()));
            }
            Ok(None) => std::thread::sleep(std::time::Duration::from_millis(40)),
            Err(error) => {
                let _ = child.kill();
                let _ = reader.join();
                return Err(Error::Fig2Sketch(format!("converter wait failed: {error}")));
            }
        }
    };
    let stderr = reader.join().unwrap_or_default();
    if !status.success() {
        return Err(Error::Fig2Sketch(format!(
            "exit {:?}: {}",
            status.code(),
            String::from_utf8_lossy(&stderr)
                .chars()
                .take(400)
                .collect::<String>()
        )));
    }
    Ok(())
}

#[cfg(not(target_arch = "wasm32"))]
pub(super) fn import_fig_via_converter_at(
    bytes: &[u8],
    helper: &std::path::Path,
) -> Result<SketchImportReport> {
    if !helper.exists() {
        return Err(Error::Fig2Sketch(format!(
            "converter not found at {} (set FIG2SKETCH_BIN)",
            helper.display()
        )));
    }
    static SEQUENCE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let sequence = SEQUENCE.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| Error::Io(e.to_string()))?
        .as_nanos();
    let dir =
        std::env::temp_dir().join(format!("fxdk-fig-{}-{now}-{sequence}", std::process::id()));
    std::fs::create_dir(&dir).map_err(|e| Error::Io(e.to_string()))?;
    struct OwnedDirectory(std::path::PathBuf);
    impl Drop for OwnedDirectory {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    let _cleanup = OwnedDirectory(dir.clone());
    let input = dir.join("input.fig");
    let output = dir.join("output.sketch");
    std::fs::write(&input, bytes).map_err(|e| Error::Io(e.to_string()))?;
    run_fig2sketch(helper, &input, &output)?;
    let size = std::fs::metadata(&output)
        .map_err(|e| Error::Fig2Sketch(format!("no output file: {e}")))?
        .len();
    if size > archive_limits().input as u64 {
        return Err(archive_limit("converted FIG input bytes"));
    }
    let sketch_bytes = std::fs::read(&output)
        .map_err(|e| Error::Fig2Sketch(format!("cannot read converter output: {e}")))?;
    import_sketch_report(&sketch_bytes)
}

/// Model per-vertex `cornerRadius` (and smooth corners) on closed Sketch
/// `shapePath` layers by filleting straight corners in node-local pixel space
/// and mapping the resulting cubic Bezier contour back to normalized coordinates
/// (#4655). Preserves curved edges verbatim on mixed paths.
pub(super) fn fillet_sketch_shape_path(
    network: &crate::scene::Network,
    corner_radii: &[f64],
    size: [f64; 2],
    smoothing: f64,
) -> Option<crate::scene::Network> {
    let n = network.vertices.len();
    if n < 3
        || corner_radii.len() != n
        || network.edges.len() != n
        || size[0] <= 1e-6
        || size[1] <= 1e-6
        || !smoothing.is_finite()
    {
        return None;
    }
    let (w, h) = (size[0], size[1]);
    let smoothing = smoothing.clamp(0., 1.);
    for i in 0..n {
        let next = (i + 1) % n;
        let edge = &network.edges[i];
        if edge.from != network.vertices[i].id || edge.to != network.vertices[next].id {
            return None;
        }
    }
    let to_px = |x: f64, y: f64| crate::math::Point::new(x * w, y * h);
    let to_norm = |p: crate::math::Point| crate::math::Point::new(p.x / w, p.y / h);

    let mut segs: Vec<(
        crate::math::Point,
        Option<crate::math::Point>,
        Option<crate::math::Point>,
    )> = Vec::with_capacity(n * 3);
    let mut filleted_any = false;
    let is_straight_edge =
        |idx: usize| network.edges[idx].c1.is_none() && network.edges[idx].c2.is_none();

    for i in 0..n {
        let prev = (i + n - 1) % n;
        let next = (i + 1) % n;
        let r = corner_radii[i];
        let at_norm = crate::math::Point::new(network.vertices[i].x, network.vertices[i].y);
        let outgoing = &network.edges[i];
        if !r.is_finite() || r <= 1e-6 || !is_straight_edge(prev) || !is_straight_edge(i) {
            segs.push((at_norm, outgoing.c1, outgoing.c2));
            continue;
        }
        let at = to_px(network.vertices[i].x, network.vertices[i].y);
        let before = to_px(network.vertices[prev].x, network.vertices[prev].y);
        let after = to_px(network.vertices[next].x, network.vertices[next].y);
        let l1 = (before.x - at.x).hypot(before.y - at.y);
        let l2 = (after.x - at.x).hypot(after.y - at.y);
        if l1 <= 1e-9 || l2 <= 1e-9 {
            segs.push((at_norm, outgoing.c1, outgoing.c2));
            continue;
        }
        let u = crate::math::Point::new((before.x - at.x) / l1, (before.y - at.y) / l1);
        let v = crate::math::Point::new((after.x - at.x) / l2, (after.y - at.y) / l2);
        let cross = u.x * v.y - u.y * v.x;
        let half = (u.x * v.x + u.y * v.y).clamp(-1., 1.).acos() / 2.;
        let bisector = (u.x + v.x).hypot(u.y + v.y);
        if !half.is_finite() || half.sin() < 1e-12 || bisector < 1e-12 || cross.abs() < 1e-12 {
            segs.push((at_norm, outgoing.c1, outgoing.c2));
            continue;
        }
        let spread = 1. + smoothing;
        let max_prev = if corner_radii[prev] > 1e-6 && is_straight_edge((prev + n - 1) % n) {
            l1 * 0.5
        } else {
            l1
        };
        let max_next = if corner_radii[next] > 1e-6 && is_straight_edge((next + 1) % n) {
            l2 * 0.5
        } else {
            l2
        };
        let distance = (r * spread / half.tan()).min(max_prev).min(max_next);
        if !distance.is_finite() || distance <= 1e-9 {
            segs.push((at_norm, outgoing.c1, outgoing.c2));
            continue;
        }
        let eff_r = distance * half.tan() / spread;
        let entry = crate::math::Point::new(at.x + u.x * distance, at.y + u.y * distance);
        let exit = crate::math::Point::new(at.x + v.x * distance, at.y + v.y * distance);
        let reach = eff_r * spread / half.sin();
        let center = crate::math::Point::new(
            at.x + (u.x + v.x) / bisector * reach,
            at.y + (u.y + v.y) / bisector * reach,
        );
        let sweep = -(std::f64::consts::PI - 2. * half).copysign(cross);
        if smoothing > 0. || sweep.abs() <= std::f64::consts::FRAC_PI_2 + 1e-6 {
            let k = (4. / 3.) * (sweep.abs() / 4.).tan() * eff_r * spread;
            let sign = sweep.signum();
            let unit_tan = |p: crate::math::Point| {
                let dx = p.x - center.x;
                let dy = p.y - center.y;
                let tx = -dy * sign;
                let ty = dx * sign;
                let len = tx.hypot(ty).max(1e-12);
                crate::math::Point::new(tx / len * k, ty / len * k)
            };
            let tin = unit_tan(entry);
            let tout = unit_tan(exit);
            let c1 = crate::math::Point::new(entry.x + tin.x, entry.y + tin.y);
            let c2 = crate::math::Point::new(exit.x - tout.x, exit.y - tout.y);
            segs.push((to_norm(entry), Some(to_norm(c1)), Some(to_norm(c2))));
            segs.push((to_norm(exit), None, None));
        } else {
            let start_ang = (entry.y - center.y).atan2(entry.x - center.x);
            let half_sweep = sweep * 0.5;
            let mid_ang = start_ang + half_sweep;
            let mid = crate::math::Point::new(
                center.x + eff_r * mid_ang.cos(),
                center.y + eff_r * mid_ang.sin(),
            );
            let k = (4. / 3.) * (half_sweep.abs() / 4.).tan() * eff_r;
            let sign = sweep.signum();
            let unit_tan = |p: crate::math::Point| {
                let dx = p.x - center.x;
                let dy = p.y - center.y;
                let tx = -dy * sign;
                let ty = dx * sign;
                let len = tx.hypot(ty).max(1e-12);
                crate::math::Point::new(tx / len * k, ty / len * k)
            };
            let t0 = unit_tan(entry);
            let tm = unit_tan(mid);
            let t1 = unit_tan(exit);
            let c1a = crate::math::Point::new(entry.x + t0.x, entry.y + t0.y);
            let c2a = crate::math::Point::new(mid.x - tm.x, mid.y - tm.y);
            let c1b = crate::math::Point::new(mid.x + tm.x, mid.y + tm.y);
            let c2b = crate::math::Point::new(exit.x - t1.x, exit.y - t1.y);
            segs.push((to_norm(entry), Some(to_norm(c1a)), Some(to_norm(c2a))));
            segs.push((to_norm(mid), Some(to_norm(c1b)), Some(to_norm(c2b))));
            segs.push((to_norm(exit), None, None));
        }
        filleted_any = true;
    }

    if !filleted_any {
        return None;
    }
    let mut cleaned: Vec<(
        crate::math::Point,
        Option<crate::math::Point>,
        Option<crate::math::Point>,
    )> = Vec::with_capacity(segs.len());
    let total = segs.len();
    for i in 0..total {
        let (p, c1, c2) = segs[i];
        let next_p = segs[(i + 1) % total].0;
        if c1.is_none() && c2.is_none() && (next_p.x - p.x).hypot(next_p.y - p.y) < 1e-9 {
            continue;
        }
        cleaned.push((p, c1, c2));
    }
    if cleaned.len() < 3 {
        return None;
    }
    let m = cleaned.len();
    let vertices = cleaned
        .iter()
        .enumerate()
        .map(|(i, (p, _, _))| crate::scene::Vertex {
            id: format!("v{i}"),
            x: p.x,
            y: p.y,
        })
        .collect();
    let edges = cleaned
        .iter()
        .enumerate()
        .map(|(i, (_, c1, c2))| crate::scene::Edge {
            id: format!("e{i}"),
            from: format!("v{i}"),
            to: format!("v{}", (i + 1) % m),
            c1: *c1,
            c2: *c2,
        })
        .collect();
    Some(crate::scene::Network {
        vertices,
        edges,
        filled_faces: None,
        curve_modes: None,
        fill_rule: network.fill_rule.clone(),
    })
}
