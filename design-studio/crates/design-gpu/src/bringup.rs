//! Content-free progress markers for native GPU bring-up.
//!
//! Adapter enumeration, device creation and the first pipeline compilation can
//! each block inside a driver for an unbounded time. `design-render` therefore
//! runs initialisation under a deadline; these markers record which stage was
//! entered so a timeout can report an actionable cause instead of a bare
//! "timed out" line. The recorded state is a stage index and an elapsed
//! duration only: no adapter names, paths, identifiers or payloads survive
//! into the error path. Detailed tracing is opt-in for local diagnosis via
//! `FUTUREOX_GPU_TRACE=1` and writes to stderr.
use std::{
    sync::{
        OnceLock,
        atomic::{AtomicU8, AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};

/// Ordered bring-up stages. The numeric value is the marker stored in the
/// atomic, so the order here is the progress order.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stage {
    NotStarted = 0,
    Instance = 1,
    Adapter = 2,
    Device = 3,
    ShaderModules = 4,
    Pipelines = 5,
    Done = 6,
}

impl Stage {
    pub fn label(self) -> &'static str {
        match self {
            Stage::NotStarted => "not started",
            Stage::Instance => "creating the wgpu instance",
            Stage::Adapter => "requesting the GPU adapter",
            Stage::Device => "creating the GPU device",
            Stage::ShaderModules => "creating shader modules",
            Stage::Pipelines => "compiling the first render pipeline",
            Stage::Done => "completed",
        }
    }

    fn from_index(index: u8) -> Self {
        match index {
            1 => Stage::Instance,
            2 => Stage::Adapter,
            3 => Stage::Device,
            4 => Stage::ShaderModules,
            5 => Stage::Pipelines,
            6 => Stage::Done,
            _ => Stage::NotStarted,
        }
    }
}

static STAGE: AtomicU8 = AtomicU8::new(0);
static STEPS: AtomicUsize = AtomicUsize::new(0);
static START: OnceLock<Instant> = OnceLock::new();

fn start() -> Instant {
    *START.get_or_init(Instant::now)
}

fn tracing() -> bool {
    static TRACE: OnceLock<bool> = OnceLock::new();
    *TRACE.get_or_init(|| matches!(std::env::var("FUTUREOX_GPU_TRACE").as_deref(), Ok("1")))
}

/// Record that bring-up entered `stage`. Cheap enough to call per pipeline.
pub fn mark(stage: Stage) {
    STAGE.store(stage as u8, Ordering::Relaxed);
    STEPS.fetch_add(1, Ordering::Relaxed);
    if tracing() {
        eprintln!(
            "[gpu bringup {:>6}ms] {}",
            start().elapsed().as_millis(),
            stage.label()
        );
    }
}

/// Record an opt-in trace line for one named sub-step (pipeline, module).
pub fn trace_step(step: &'static str) {
    STEPS.fetch_add(1, Ordering::Relaxed);
    if tracing() {
        eprintln!(
            "[gpu bringup {:>6}ms] {}",
            start().elapsed().as_millis(),
            step
        );
    }
}

/// Record an opt-in trace line with a composed message (host configuration
/// choices such as the shader compiler). Never called on the error path.
pub fn trace_dynamic(message: &str) {
    if tracing() {
        eprintln!(
            "[gpu bringup {:>6}ms] {}",
            start().elapsed().as_millis(),
            message
        );
    }
}

/// The last stage entered, with the total elapsed bring-up time.
pub fn progress() -> (Stage, Duration) {
    (
        Stage::from_index(STAGE.load(Ordering::Relaxed)),
        START.get().map(Instant::elapsed).unwrap_or_default(),
    )
}

/// Reset the marker so a retried bring-up starts clean.
pub fn reset() {
    STAGE.store(Stage::NotStarted as u8, Ordering::Relaxed);
    STEPS.store(0, Ordering::Relaxed);
    let _ = START.set(Instant::now());
}

#[cfg(test)]
mod tests {
    use super::{Stage, mark, progress, reset};

    #[test]
    fn progress_reports_the_last_stage_and_is_resettable() {
        reset();
        assert_eq!(progress().0, Stage::NotStarted);
        mark(Stage::Adapter);
        assert_eq!(progress().0, Stage::Adapter);
        mark(Stage::Pipelines);
        assert_eq!(progress().0, Stage::Pipelines);
        reset();
        assert_eq!(progress().0, Stage::NotStarted);
    }
}