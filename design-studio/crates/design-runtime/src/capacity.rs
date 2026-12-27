//! Trusted process resource admission, independent of document business size.
//!
//! The reserve is a heuristic for simultaneous JSON, model, staging and history
//! representations, NOT an RSS promise. Documents and RPC parameters cannot set
//! policy. The desktop pins the same startup budget in every child and WASM VM.
use std::sync::OnceLock;

/// Headroom for the JSON document, the parsed model, an isolated draft and
/// history. One eighth still scales with the trusted working budget. A real
/// component expansion (`gold-preview.fig`, 38,323 nodes, 102,043,920 JSON
/// bytes) fits a 1 GiB working session; the previous one-sixteenth allowance
/// of that session did not.
pub const REPRESENTATION_RESERVE: u64 = 8;
/// wasm32 linear addressability is a physical ceiling, not available RAM.
pub const WASM_ADDRESS_BYTES: u64 = 1u64 << 32;
/// Fail-safe only when the host exposes no resource information.
pub const UNKNOWN_RUNTIME_MEMORY_BYTES: u64 = 512 * 1024 * 1024;
static MEMORY_BYTES: OnceLock<u64> = OnceLock::new();
#[cfg(not(target_arch = "wasm32"))]
thread_local! { static SOURCE_STORAGE: std::cell::Cell<bool> = const { std::cell::Cell::new(false) }; }
/// Private native source-storage context, never a document property or launch
/// override. The host already owns the immutable file and the native model;
/// JS/WASM serialized-carrier heuristics do not limit that logical source.
/// Processing buffers, device limits, geometry validity and allocation failure
/// remain separate. Each request restores its predecessor even during unwind.
pub fn with_source_storage_scope<T>(enabled: bool, work: impl FnOnce() -> T) -> T {
    #[cfg(not(target_arch = "wasm32"))]
    {
        struct Restore(bool);
        impl Drop for Restore {
            fn drop(&mut self) {
                SOURCE_STORAGE.with(|scope| scope.set(self.0));
            }
        }
        let _restore = Restore(SOURCE_STORAGE.with(|scope| scope.replace(enabled)));
        work()
    }
    #[cfg(target_arch = "wasm32")]
    {
        let _ = enabled;
        work()
    }
}
fn source_storage_scope() -> bool {
    #[cfg(not(target_arch = "wasm32"))]
    {
        SOURCE_STORAGE.with(|scope| scope.get())
    }
    #[cfg(target_arch = "wasm32")]
    {
        false
    }
}

#[cfg(test)]
fn parse_macos_available_memory(info: &str) -> Option<u64> {
    let header = info.lines().next()?;
    let page_bytes = header
        .split_once("page size of ")?
        .1
        .split_once(" bytes")?
        .0
        .parse::<u64>()
        .ok()
        .filter(|size| size.is_power_of_two() && *size >= 4096 && *size <= 65536)?;
    let pages = |label: &str| {
        info.lines().find_map(|line| {
            line.strip_prefix(label)?
                .trim()
                .trim_end_matches('.')
                .parse::<u64>()
                .ok()
        })
    };
    // Count only these available/reclaimable queues, without adding speculative
    // or purgeable counters. Compressed pages are already outside both queues.
    pages("Pages free:")?
        .checked_add(pages("Pages inactive:")?)?
        .checked_mul(page_bytes)
}

#[cfg(target_os = "macos")]
fn macos_available_memory_bytes() -> Option<u64> {
    // Query Mach VM statistics in-process through the audited native-accel C
    // bridge; this crate stays `#![forbid(unsafe_code)]` and process startup
    // avoids spawning `/usr/bin/vm_stat`.
    futureox_design_native_accel::host_available_memory_bytes()
}

#[cfg(any(test, target_os = "macos", target_os = "linux", target_os = "windows"))]
fn available_memory_budget(available: u64) -> u64 {
    (available / 2).clamp(REPRESENTATION_RESERVE, WASM_ADDRESS_BYTES)
}

#[cfg(target_os = "windows")]
fn windows_available_memory_bytes() -> Option<u64> {
    // Query GlobalMemoryStatusEx through the audited native-accel C bridge;
    // this crate stays `#![forbid(unsafe_code)]` and allocates no system probe.
    futureox_design_native_accel::host_available_memory_bytes()
}

pub fn configure(memory_bytes: u64) -> Result<(), String> {
    if memory_bytes < REPRESENTATION_RESERVE || memory_bytes > WASM_ADDRESS_BYTES {
        return Err("Invalid trusted document memory budget".into());
    }
    match MEMORY_BYTES.set(memory_bytes) {
        Ok(()) => Ok(()),
        Err(_) if MEMORY_BYTES.get() == Some(&memory_bytes) => Ok(()),
        Err(_) => Err("Document capacity is already pinned for this process".into()),
    }
}

fn detected_memory_bytes() -> u64 {
    #[cfg(not(target_arch = "wasm32"))]
    {
        if let Ok(value) = std::env::var("CORE_DOCUMENT_MEMORY_BYTES") {
            // Invalid trusted launch configuration fails closed. Never silently
            // promote a misspelled override to a more permissive machine policy.
            return value
                .parse::<u64>()
                .ok()
                .filter(|v| *v >= REPRESENTATION_RESERVE && *v <= WASM_ADDRESS_BYTES)
                .unwrap_or(REPRESENTATION_RESERVE);
        }
        #[cfg(target_os = "linux")]
        if let Ok(info) = std::fs::read_to_string("/proc/meminfo") {
            if let Some(bytes) = info.lines().find_map(|line| {
                line.strip_prefix("MemAvailable:")
                    .and_then(|v| v.split_whitespace().next())
                    .and_then(|v| v.parse::<u64>().ok())
                    .and_then(|v| v.checked_mul(1024))
            }) {
                let mut available = bytes;
                // Standard cgroup v2 and v1 roots; the desktop supplies an exact
                // host reading for nested/container layouts and other platforms.
                for (limit, used) in [
                    ("/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory.current"),
                    (
                        "/sys/fs/cgroup/memory/memory.limit_in_bytes",
                        "/sys/fs/cgroup/memory/memory.usage_in_bytes",
                    ),
                ] {
                    if let (Some(limit), Some(used)) = (
                        std::fs::read_to_string(limit)
                            .ok()
                            .and_then(|v| v.trim().parse::<u64>().ok()),
                        std::fs::read_to_string(used)
                            .ok()
                            .and_then(|v| v.trim().parse::<u64>().ok()),
                    ) {
                        available = available.min(limit.saturating_sub(used));
                    }
                }
                return available_memory_budget(available);
            }
        }
        #[cfg(target_os = "macos")]
        if let Some(available) = macos_available_memory_bytes() {
            return available_memory_budget(available);
        }
        #[cfg(target_os = "windows")]
        if let Some(available) = windows_available_memory_bytes() {
            return available_memory_budget(available);
        }
        // The desktop host still samples the job-object allowance once in Node
        // and injects CORE_DOCUMENT_MEMORY_BYTES into every native child; that
        // exact reading wins over this process-wide probe. A failed probe keeps
        // the conservative fail-safe value.
    }
    UNKNOWN_RUNTIME_MEMORY_BYTES
}

pub fn memory_budget_bytes() -> u64 {
    *MEMORY_BYTES.get_or_init(detected_memory_bytes)
}
pub fn document_byte_limit() -> usize {
    if source_storage_scope() {
        usize::MAX
    } else {
        (memory_budget_bytes() / REPRESENTATION_RESERVE) as usize
    }
}
/// Expanded FD values are separately accounted before allocating references.
pub fn expanded_value_limit() -> usize {
    if source_storage_scope() {
        usize::MAX
    } else {
        (memory_budget_bytes() / 4) as usize
    }
}
/// A model node owns considerably more memory than a small JSON field. This is
/// resource admission, not a product node quota; exact serialized bytes are also checked.
pub fn node_limit() -> usize {
    if source_storage_scope() {
        usize::MAX
    } else {
        (memory_budget_bytes() / 4096) as usize
    }
}
pub fn page_limit() -> usize {
    if source_storage_scope() {
        usize::MAX
    } else {
        (memory_budget_bytes() / 1024) as usize
    }
}
pub fn scene_path_limit() -> usize {
    if source_storage_scope() {
        usize::MAX
    } else {
        2_000_000
    }
}

const MIB: u64 = 1024 * 1024;
const GIB: u64 = 1024 * MIB;
fn scaled(base: u64, divisor: u64, cap: u64) -> u64 {
    (memory_budget_bytes() / divisor).clamp(base, cap)
}
fn scaled_usize(base: u64, divisor: u64, cap: u64) -> usize {
    usize::try_from(scaled(base, divisor, cap)).unwrap_or(usize::MAX)
}
/// Product limits derive from the same pinned host memory allowance as
/// document admission. Floors match the conservative 512 MiB host policy;
/// ceilings are anti-abuse safety guards that scale only with trusted memory.
pub fn document_font_count_limit() -> usize {
    scaled_usize(32, 32 * MIB, 512)
}
pub fn document_font_bytes_limit() -> usize {
    scaled_usize(20 * MIB, 48, 256 * MIB).min(document_font_total_bytes_limit())
}
pub fn document_font_total_bytes_limit() -> usize {
    scaled_usize(24 * MIB, 32, 1024 * MIB)
}
pub fn host_font_count_limit() -> usize {
    scaled_usize(16, 64 * MIB, 256)
}
pub fn host_font_bytes_limit() -> usize {
    document_font_bytes_limit().min(host_font_total_bytes_limit())
}
pub fn host_font_total_bytes_limit() -> usize {
    scaled_usize(64 * MIB, 8, 1024 * MIB)
}
pub fn platform_font_count_limit() -> usize {
    scaled_usize(40, 32 * MIB, 512)
}
pub fn platform_family_limit() -> usize {
    scaled_usize(24, 32 * MIB, 256)
}
pub fn platform_font_payload_limit() -> usize {
    scaled_usize(92 * MIB, 16, 1024 * MIB)
}
pub fn paint_stack_limit() -> usize {
    scaled_usize(16, 32 * MIB, 512)
}
pub fn variable_mode_limit() -> usize {
    scaled_usize(32, 40 * MIB, 512)
}
pub fn gradient_stops_limit() -> usize {
    scaled_usize(64, 16 * MIB, 1024)
}
pub fn layout_grids_limit() -> usize {
    scaled_usize(16, 128 * MIB, 128)
}
pub fn shape_points_limit() -> usize {
    scaled_usize(128, 16 * MIB, 2048)
}
pub fn text_code_units_limit() -> usize {
    scaled(100_000, 4096, 2_000_000) as usize
}
pub fn smart_selection_limit() -> usize {
    scaled_usize(256, 2 * MIB, 8192)
}
pub fn live_selection_limit() -> usize {
    scaled_usize(64, 8 * MIB, 2048)
}
pub fn shape_builder_sources_limit() -> usize {
    scaled_usize(64, 8 * MIB, 2048)
}
pub fn shape_builder_segments_limit() -> usize {
    scaled_usize(16_384, 32 * 1024, 2_000_000)
}
pub fn shape_builder_regions_limit() -> usize {
    scaled_usize(512, MIB, 32_768)
}
pub fn mesh_axis_limit() -> usize {
    let value = (memory_budget_bytes() / (8 * MIB)) as f64;
    (value.sqrt() as usize).clamp(8, 32)
}
pub fn mesh_bake_dimension_limit() -> u32 {
    scaled(2048, 512 * 1024, 8192) as u32
}
pub fn mesh_data_uri_limit() -> usize {
    scaled_usize(12 * MIB, 32, 512 * MIB)
}
pub fn fig_image_data_uri_limit() -> usize {
    scaled_usize(12 * MIB, 32, 64 * MIB)
}
pub fn fig_image_dimension_limit() -> u32 {
    let scaled = (8192.0 * (memory_budget_bytes() as f64 / (512.0 * MIB as f64)).sqrt()) as u32;
    scaled.clamp(8192, 32_768)
}
pub fn fig_image_pixels_limit() -> u64 {
    scaled(16_777_216, 16, 268_435_456)
}
pub fn pdf_import_node_limit() -> u64 {
    scaled(40_000, 32 * 1024, 2_000_000)
}
pub fn pdf_import_font_limit() -> usize {
    scaled_usize(31, 64 * MIB, 512)
}
pub fn pdf_import_font_bytes_limit() -> usize {
    document_font_bytes_limit().min(pdf_import_total_font_bytes_limit())
}
pub fn pdf_import_total_font_bytes_limit() -> usize {
    scaled_usize(22 * MIB, 32, 1024 * MIB)
}
pub fn pdf_import_dct_limit() -> usize {
    scaled_usize(9 * MIB, 64, 512 * MIB)
}
pub fn export_max_side() -> u32 {
    scaled(16_384, 128 * 1024, 65_536) as u32
}
pub fn export_max_pixels() -> u64 {
    scaled(64_000_000, 16, 1_000_000_000)
}
pub fn ffmpeg_frame_limit() -> u32 {
    scaled(300, 8 * MIB, 20_000) as u32
}
pub fn ffmpeg_frame_bytes_limit() -> u64 {
    scaled(8 * MIB, 32, 512 * MIB)
}
pub fn ffmpeg_output_bytes_limit() -> u64 {
    scaled(64 * MIB, 4, 4 * GIB)
}
pub fn plugin_image_limit() -> usize {
    scaled_usize(8 * MIB, 32, 512 * MIB)
}
pub fn plugin_zip_limit() -> usize {
    scaled_usize(16 * MIB, 32, 1024 * MIB)
}
pub fn gpu_scene_nodes_limit() -> usize {
    scaled_usize(20_000, 128 * 1024, 2_000_000)
}
pub fn gpu_cache_tiles_limit() -> usize {
    scaled_usize(512, MIB, 16_384)
}
pub fn gpu_commands_limit() -> usize {
    scaled_usize(262_144, 16 * 1024, 4_000_000)
}
pub fn sketch_history_entries_limit() -> usize {
    scaled_usize(32, 64 * MIB, 512)
}
pub fn sketch_history_bytes_limit() -> usize {
    scaled_usize(64 * MIB, 8, 1024 * MIB)
}
pub fn sqlite_mmap_limit() -> u64 {
    scaled(256 * MIB, 8, 2 * GIB)
}
pub fn sqlite_cache_limit() -> u64 {
    scaled(32 * MIB, 32, 512 * MIB)
}
pub fn heads_cache_limit() -> usize {
    scaled_usize(4 * MIB, 128, 64 * MIB)
}
pub fn delta_head_cache_limit() -> usize {
    scaled_usize(128 * MIB, 8, 1024 * MIB)
}
pub fn base64_input_limit(decoded_bytes: usize) -> usize {
    decoded_bytes
        .div_ceil(3)
        .checked_mul(4)
        .unwrap_or(usize::MAX & !3)
}
pub fn native_source_storage() -> bool {
    source_storage_scope()
}
pub fn check_document_counts(nodes: usize, pages: usize) -> Result<(), String> {
    if pages == 0 || pages > page_limit() || nodes > node_limit() {
        Err(format!(
            "{}: document structure exceeds this session's allowance ({} nodes, {} pages; {}-byte working-memory budget)",
            crate::error_codes::DOCUMENT_RESOURCE_LIMIT,
            node_limit(),
            page_limit(),
            memory_budget_bytes()
        ))
    } else {
        Ok(())
    }
}
pub fn check_document_bytes(bytes: usize) -> Result<(), String> {
    let limit = document_byte_limit();
    if bytes > limit {
        Err(format!(
            "{}: {bytes} serialized bytes exceed this session's {limit}-byte document allowance ({}-byte working-memory budget; {REPRESENTATION_RESERVE}x heuristic reserve)",
            crate::error_codes::DOCUMENT_RESOURCE_LIMIT,
            memory_budget_bytes()
        ))
    } else {
        Ok(())
    }
}
/// Serialized export input already lives in the renderer and is rehydrated
/// into one model with no draft/history copy. Exports use three quarters of
/// the same trusted host memory budget instead of the editing allowance, so a
/// document admitted from a large archive (such as a 239 MB `.sketch`) can be
/// exported without a fixed 64 MiB cliff while still remaining bounded.
pub fn export_document_byte_limit() -> usize {
    let base = document_byte_limit();
    let export = (memory_budget_bytes().saturating_mul(3) / 4) as usize;
    base.max(export)
}
pub fn check_export_document_bytes(bytes: usize) -> Result<(), String> {
    let limit = export_document_byte_limit();
    if bytes > limit {
        Err(format!(
            "{}: {bytes} serialized bytes exceed this session's {limit}-byte export allowance ({}-byte working-memory budget; 3/4 heuristic reserve)",
            crate::error_codes::DOCUMENT_RESOURCE_LIMIT,
            memory_budget_bytes()
        ))
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[cfg(not(target_arch = "wasm32"))]
    fn native_source_storage_is_scoped_and_never_changes_other_threads_or_validity() {
        let ordinary = document_byte_limit();
        let nodes = node_limit();
        with_source_storage_scope(true, || {
            assert!(check_document_bytes(ordinary + 1).is_ok());
            assert!(check_document_counts(nodes + 1, 1).is_ok());
            assert!(check_document_counts(0, 0).is_err());
            with_source_storage_scope(false, || {
                assert!(check_document_bytes(ordinary + 1).is_err())
            });
            assert!(check_document_bytes(ordinary + 1).is_ok());
            std::thread::spawn(move || assert_eq!(document_byte_limit(), ordinary))
                .join()
                .unwrap();
        });
        assert_eq!(document_byte_limit(), ordinary);
        assert_eq!(node_limit(), nodes);
        let result =
            std::panic::catch_unwind(|| with_source_storage_scope(true, || panic!("scoped probe")));
        assert!(result.is_err());
        assert_eq!(document_byte_limit(), ordinary);
    }
    #[test]
    fn detected_capacity_keeps_headroom_and_address_ceiling() {
        assert_eq!(available_memory_budget(0), REPRESENTATION_RESERVE);
        assert_eq!(
            available_memory_budget(512 * 1024 * 1024),
            256 * 1024 * 1024
        );
        assert_eq!(
            available_memory_budget(4 * 1024 * 1024 * 1024),
            2 * 1024 * 1024 * 1024
        );
        assert_eq!(available_memory_budget(u64::MAX), WASM_ADDRESS_BYTES);
    }
    #[test]
    fn macos_counts_available_queues_without_subtracting_compressor_again() {
        let reading = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 100.\nPages inactive: 200.\nPages speculative: 75.\nPages occupied by compressor: 999999.\n";
        assert_eq!(parse_macos_available_memory(reading), Some(300 * 16384));
        assert_eq!(
            parse_macos_available_memory(&reading.replace("16384", "4096")),
            Some(300 * 4096)
        );
        assert_eq!(
            parse_macos_available_memory(&reading.replace("200.", "0.")),
            Some(100 * 16384)
        );
        assert_eq!(
            parse_macos_available_memory(&reading.replace("200.", "18446744073709551615.")),
            None
        );
        assert_eq!(
            parse_macos_available_memory(&reading.replace("Pages inactive:", "missing:")),
            None
        );
        assert_eq!(
            parse_macos_available_memory(&reading.replace("16384", "0")),
            None
        );
        assert_eq!(parse_macos_available_memory("unavailable"), None);
    }
    #[cfg(target_os = "macos")]
    #[test]
    fn macos_queries_actual_available_memory_without_launch_override() {
        let available = macos_available_memory_bytes().expect("Mach memory statistics");
        assert!(available > 0);
        println!(
            "macOS available={available} working={} document={}",
            available_memory_budget(available),
            available_memory_budget(available) / REPRESENTATION_RESERVE
        );
        // Run this native test in a fresh process to exercise automatic startup.
        if std::env::var_os("CORE_DOCUMENT_MEMORY_BYTES").is_none() {
            assert!((REPRESENTATION_RESERVE..=WASM_ADDRESS_BYTES).contains(&memory_budget_bytes()));
        }
    }
    #[cfg(target_os = "macos")]
    #[test]
    fn macos_native_available_memory_matches_vm_stat_accounting() {
        let native = macos_available_memory_bytes().expect("Mach memory statistics");
        assert!(native > 0);
        let output = std::process::Command::new("/usr/bin/vm_stat")
            .env("LC_ALL", "C")
            .output()
            .expect("vm_stat oracle");
        assert!(output.status.success());
        let oracle = parse_macos_available_memory(
            std::str::from_utf8(&output.stdout).expect("utf-8 vm_stat"),
        )
        .expect("vm_stat accounting");
        let difference = native.abs_diff(oracle);
        let allowance = oracle / 4 + 64 * 1024 * 1024;
        assert!(
            difference <= allowance,
            "native {native} vs vm_stat {oracle} (difference {difference})"
        );
    }
    #[test]
    fn resource_allowance_has_exact_boundary_and_explains_its_source() {
        let limit = document_byte_limit();
        assert_eq!(
            limit,
            (memory_budget_bytes() / REPRESENTATION_RESERVE) as usize
        );
        assert!(check_document_bytes(limit).is_ok());
        let error = check_document_bytes(limit + 1).unwrap_err();
        assert!(error.contains("DOCUMENT_RESOURCE_LIMIT"));
        assert!(error.contains(&limit.to_string()));
        let export = export_document_byte_limit();
        assert!(export > limit);
        assert_eq!(
            export,
            (memory_budget_bytes().saturating_mul(3) / 4) as usize
        );
        assert!(check_export_document_bytes(export).is_ok());
        assert!(check_export_document_bytes(export + 1).is_err());
        assert!(check_document_bytes(export).is_err());
    }
    /// Native Windows children use the desktop host's sampled budget. A
    /// malformed or out-of-range value must keep the fail-safe floor.
    #[cfg(windows)]
    #[test]
    fn launch_budget_env_is_pinned_verbatim_and_invalid_values_fail_closed() {
        const CHILD: &str = "CAPACITY_LAUNCH_BUDGET_CHILD";
        const TEST: &str =
            "capacity::tests::launch_budget_env_is_pinned_verbatim_and_invalid_values_fail_closed";
        if std::env::var_os(CHILD).is_none() {
            for (value, expected) in [
                ("1048576", 1048576u64),
                ("not-a-number", REPRESENTATION_RESERVE),
                ("0", REPRESENTATION_RESERVE),
                ("4294967297", REPRESENTATION_RESERVE),
            ] {
                let output = std::process::Command::new(std::env::current_exe().unwrap())
                    .args(["--exact", TEST, "--nocapture"])
                    .env(CHILD, "1")
                    .env("CORE_DOCUMENT_MEMORY_BYTES", value)
                    .env("CAPACITY_LAUNCH_BUDGET_EXPECT", expected.to_string())
                    .output()
                    .unwrap();
                assert!(
                    output.status.success(),
                    "{value}: {}",
                    String::from_utf8_lossy(&output.stderr)
                );
            }
            return;
        }
        let expected = std::env::var("CAPACITY_LAUNCH_BUDGET_EXPECT")
            .unwrap()
            .parse::<u64>()
            .unwrap();
        assert_eq!(memory_budget_bytes(), expected);
        assert_eq!(
            document_byte_limit(),
            (expected / REPRESENTATION_RESERVE) as usize
        );
    }

    #[test]
    fn fig_image_limits_follow_memory_budget() {
        let memory = memory_budget_bytes();
        let dimension = (8192.0 * (memory as f64 / (512.0 * MIB as f64)).sqrt()) as u32;
        assert_eq!(fig_image_dimension_limit(), dimension.clamp(8192, 32_768));
        assert_eq!(
            fig_image_pixels_limit(),
            (memory / 16).clamp(16_777_216, 268_435_456)
        );
        assert_eq!(
            fig_image_data_uri_limit(),
            ((memory / 32) as usize).clamp(12 * MIB as usize, 64 * MIB as usize)
        );
    }

    #[test]
    fn product_limits_scale_with_pinned_memory_in_child_processes() {
        const CHILD: &str = "CAPACITY_LIMIT_CHILD";
        const TEST: &str =
            "capacity::tests::product_limits_scale_with_pinned_memory_in_child_processes";
        if std::env::var_os(CHILD).is_none() {
            for (memory, paint, gradient, pixels, side, fonts, tiles) in [
                (
                    512u64 * 1024 * 1024,
                    16usize,
                    64usize,
                    64_000_000u64,
                    16384u64,
                    31usize,
                    512usize,
                ),
                (
                    4u64 * 1024 * 1024 * 1024,
                    128,
                    256,
                    256 * 1024 * 1024,
                    32768,
                    64,
                    4096,
                ),
            ] {
                let output = std::process::Command::new(std::env::current_exe().unwrap())
                    .args(["--exact", TEST, "--nocapture"])
                    .env(CHILD, "1")
                    .env("CORE_DOCUMENT_MEMORY_BYTES", memory.to_string())
                    .env("CAPACITY_LIMIT_PAINT", paint.to_string())
                    .env("CAPACITY_LIMIT_GRADIENT", gradient.to_string())
                    .env("CAPACITY_LIMIT_PIXELS", pixels.to_string())
                    .env("CAPACITY_LIMIT_SIDE", side.to_string())
                    .env("CAPACITY_LIMIT_FONTS", fonts.to_string())
                    .env("CAPACITY_LIMIT_TILES", tiles.to_string())
                    .output()
                    .unwrap();
                assert!(
                    output.status.success(),
                    "{}",
                    String::from_utf8_lossy(&output.stderr)
                );
            }
            return;
        }
        let read = |name: &str| std::env::var(name).unwrap().parse::<u64>().unwrap();
        assert_eq!(paint_stack_limit() as u64, read("CAPACITY_LIMIT_PAINT"));
        assert_eq!(
            gradient_stops_limit() as u64,
            read("CAPACITY_LIMIT_GRADIENT")
        );
        assert_eq!(export_max_pixels(), read("CAPACITY_LIMIT_PIXELS"));
        assert_eq!(u64::from(export_max_side()), read("CAPACITY_LIMIT_SIDE"));
        assert_eq!(pdf_import_font_limit() as u64, read("CAPACITY_LIMIT_FONTS"));
        assert_eq!(gpu_cache_tiles_limit() as u64, read("CAPACITY_LIMIT_TILES"));
        assert!(document_font_total_bytes_limit() >= 24 * 1024 * 1024);
        assert!(document_font_bytes_limit() <= document_font_total_bytes_limit());
        assert!(host_font_bytes_limit() <= host_font_total_bytes_limit());
        assert!(pdf_import_font_bytes_limit() <= pdf_import_total_font_bytes_limit());
        assert!(check_document_bytes(document_byte_limit()).is_ok());
        assert!(check_document_bytes(document_byte_limit() + 1).is_err());
    }

    #[test]
    fn single_font_limit_never_exceeds_total_font_limit_across_desktop_budgets() {
        const CHILD: &str = "CAPACITY_FONT_INVARIANTS_CHILD";
        const TEST: &str =
            "capacity::tests::single_font_limit_never_exceeds_total_font_limit_across_desktop_budgets";
        if std::env::var_os(CHILD).is_none() {
            for memory in [
                512 * MIB,
                768 * MIB,
                1024 * MIB,
                2 * GIB,
                4 * GIB,
            ] {
                let output = std::process::Command::new(std::env::current_exe().unwrap())
                    .args(["--exact", TEST, "--nocapture"])
                    .env(CHILD, "1")
                    .env("CORE_DOCUMENT_MEMORY_BYTES", memory.to_string())
                    .output()
                    .unwrap();
                assert!(
                    output.status.success(),
                    "memory={memory}: {}",
                    String::from_utf8_lossy(&output.stderr)
                );
            }
            return;
        }
        assert!(document_font_bytes_limit() <= document_font_total_bytes_limit());
        assert!(host_font_bytes_limit() <= host_font_total_bytes_limit());
        assert!(pdf_import_font_bytes_limit() <= pdf_import_total_font_bytes_limit());
    }

    #[test]
    fn expanded_value_limit_honors_source_storage_scope_and_base64_is_four_byte_aligned() {
        let ordinary_expanded = expanded_value_limit();
        #[cfg(not(target_arch = "wasm32"))]
        {
            with_source_storage_scope(true, || {
                assert_eq!(expanded_value_limit(), usize::MAX);
                with_source_storage_scope(false, || {
                    assert_eq!(expanded_value_limit(), ordinary_expanded);
                });
                assert_eq!(expanded_value_limit(), usize::MAX);
            });
            assert_eq!(expanded_value_limit(), ordinary_expanded);
        }

        for decoded in [
            0usize,
            1,
            2,
            3,
            4,
            5,
            6,
            (usize::MAX / 4) * 3,
            (usize::MAX / 4) * 3 + 1,
            usize::MAX - 1,
            usize::MAX,
        ] {
            let encoded = base64_input_limit(decoded);
            assert_eq!(encoded % 4, 0, "decoded={decoded} encoded={encoded}");
        }
        assert_eq!(base64_input_limit(usize::MAX), usize::MAX & !3);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_probe_reports_a_positive_available_allowance() {
        let available =
            windows_available_memory_bytes().expect("available physical memory is readable");
        assert!(available > 0);
        let budget = available_memory_budget(available);
        assert!((REPRESENTATION_RESERVE..=WASM_ADDRESS_BYTES).contains(&budget));
    }
}
