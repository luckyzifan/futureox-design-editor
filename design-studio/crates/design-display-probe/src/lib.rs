//! Trusted host display capability probe.
//!
//! Electron only exposes `screen.getPrimaryDisplay().colorSpace/colorDepth`; the
//! Windows advanced-color state, the SDR white point, and the ICC profile in
//! use are not visible there. The kernel crates forbid unsafe code, so the Win32
//! DisplayConfig and GDI ICC calls stay isolated in this crate, the same split
//! `splash-glyph` uses to keep FreeType out of the kernel.
//!
//! The probe is read-only, fail-closed, and content-free:
//! * every failed API call becomes a bounded `stage`/`code`/`status` diagnostic,
//!   never a panic, a fallback, or fabricated numbers;
//! * monitor device paths and profile paths are never serialized; the ICC
//!   profile is reduced to its SHA-256 digest and byte length;
//! * values are bounded before they leave the crate, so a hostile or broken
//!   driver cannot widen a renderer policy.
#![deny(unsafe_op_in_unsafe_fn)]

use serde::Serialize;

/// Output schema version of the single-line JSON report.
pub const SCHEMA_VERSION: u32 = 1;
/// Bounded ICC profile read: larger profiles are reported as a diagnostic.
pub const MAX_ICC_PROFILE_BYTES: u64 = 16 * 1024 * 1024;
/// Windows reports 1..=16 bits per channel; the upper bound is the renderer's.
pub const MAX_BITS_PER_CHANNEL: u32 = 64;
/// Luminance bound for the SDR white point (SDR is 80 nits, HDR scRGB is 10000).
pub const MAX_SDR_WHITE_NITS: u32 = 100_000;

/// Structured, content-free diagnostic. `stage` and `code` are compile-time
/// identifiers; `status` is the Win32 error code when there is one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeDiagnostic {
    pub stage: &'static str,
    pub code: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<i32>,
}

impl ProbeDiagnostic {
    fn new(stage: &'static str, code: &'static str) -> Self {
        Self { stage, code, status: None }
    }

    #[cfg(any(windows, test))]
    fn with_status(stage: &'static str, code: &'static str, status: i32) -> Self {
        Self { stage, code, status: Some(status) }
    }
}

/// The probe report. Field absence means "the host did not report this", which
/// is the fail-closed default on macOS/Linux and after any Windows API failure.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeReport {
    pub schema: u32,
    pub platform: &'static str,
    /// Whether this platform has a probe at all. False is a completed probe.
    pub supported: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hdr_supported: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hdr_enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bits_per_channel: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sdr_white_nits: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icc_sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icc_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub diagnostics: Vec<ProbeDiagnostic>,
}

impl ProbeReport {
    fn new(platform: &'static str, supported: bool) -> Self {
        Self {
            schema: SCHEMA_VERSION,
            platform,
            supported,
            hdr_supported: None,
            hdr_enabled: None,
            bits_per_channel: None,
            sdr_white_nits: None,
            icc_sha256: None,
            icc_bytes: None,
            diagnostics: Vec::new(),
        }
    }

    /// Single-line JSON. Serialization cannot fail for these bounded fields, but
    /// an error is surfaced to the caller so the binary exits non-zero instead
    /// of printing a partial report.
    pub fn to_json_line(&self) -> Result<String, serde_json::Error> {
        serde_json::to_string(self)
    }
}

/// `SDRWhiteLevel` is in units of 1/1000 of the 80-nit SDR reference, so
/// `1000` is 80 nits and `2537` is about 203 nits. Returns `None` for values
/// that are zero, non-finite, or outside the 0..=100000 nit bound.
pub fn sdr_white_nits(raw: u32) -> Option<u32> {
    // MAX_SDR_WHITE_NITS nits expressed in SDRWhiteLevel units.
    const MAX_RAW: u32 = MAX_SDR_WHITE_NITS * 1000 / 80;
    if raw == 0 || raw > MAX_RAW {
        return None;
    }
    let nits = (u64::from(raw) * 80 + 500) / 1000;
    (nits > 0).then_some(nits as u32)
}

/// Bounded bits per color channel. Anything outside 1..=64 is invalid.
pub fn valid_bits_per_channel(bits: u32) -> Option<u32> {
    (1..=MAX_BITS_PER_CHANNEL).contains(&bits).then_some(bits)
}

/// SHA-256 of the profile bytes, lower-case hex. The profile path itself is
/// never part of the report.
pub fn icc_sha256(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(bytes);
    let mut hex = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(hex, "{byte:02x}");
    }
    hex
}

/// Complete the probe on the current host. On every non-Windows platform this
/// is a completed, unsupported report; the caller still exits 0.
pub fn probe() -> ProbeReport {
    #[cfg(windows)]
    {
        windows::probe()
    }
    #[cfg(not(windows))]
    {
        let mut report = ProbeReport::new(std::env::consts::OS, false);
        report
            .diagnostics
            .push(ProbeDiagnostic::new("platform", "unsupported-platform"));
        report
    }
}

#[cfg(windows)]
mod windows {
    use super::{
        MAX_ICC_PROFILE_BYTES, ProbeDiagnostic, ProbeReport, icc_sha256, sdr_white_nits,
        valid_bits_per_channel,
    };
    use std::io::Read as _;
    use std::mem::size_of;
    use std::ptr;
    use windows_sys::Win32::Devices::Display::{
        DISPLAYCONFIG_DEVICE_INFO_GET_ADVANCED_COLOR_INFO, DISPLAYCONFIG_DEVICE_INFO_GET_SDR_WHITE_LEVEL,
        DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME, DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME,
        DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO, DISPLAYCONFIG_PATH_INFO, DISPLAYCONFIG_SDR_WHITE_LEVEL,
        DISPLAYCONFIG_SOURCE_DEVICE_NAME, DISPLAYCONFIG_TARGET_DEVICE_NAME, DisplayConfigGetDeviceInfo,
        GetDisplayConfigBufferSizes, QDC_ONLY_ACTIVE_PATHS, QueryDisplayConfig,
    };
    use windows_sys::Win32::Foundation::{
        ERROR_INSUFFICIENT_BUFFER, ERROR_NOT_SUPPORTED, ERROR_SUCCESS, LUID, POINT,
    };
    use windows_sys::Win32::Graphics::Gdi::{
        CreateDCW, DeleteDC, GetMonitorInfoW, MONITOR_DEFAULTTOPRIMARY, MONITORINFOEXW, MonitorFromPoint,
    };
    use windows_sys::Win32::UI::ColorSystem::GetICMProfileW;

    /// DisplayConfig is queried at most this many times when the topology
    /// changes between the size query and the data query.
    const QUERY_ATTEMPTS: usize = 3;
    const MAX_PATH_ELEMENTS: u32 = 64;
    const MAX_MODE_ELEMENTS: u32 = 512;

    fn wide_to_string(wide: &[u16]) -> String {
        let end = wide.iter().position(|&value| value == 0).unwrap_or(wide.len());
        String::from_utf16_lossy(&wide[..end])
    }

    /// The primary monitor's GDI device name (`\\.\DISPLAY1`). It is compared
    /// against DisplayConfig source names inside this process and never printed.
    fn primary_gdi_device(diagnostics: &mut Vec<ProbeDiagnostic>) -> Option<String> {
        let monitor = unsafe { MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY) };
        if monitor.is_null() {
            diagnostics.push(ProbeDiagnostic::new("primary-monitor", "monitor-from-point-failed"));
            return None;
        }
        let mut info = MONITORINFOEXW::default();
        info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
        let ok = unsafe { GetMonitorInfoW(monitor, &mut info.monitorInfo) };
        if ok == 0 {
            diagnostics.push(ProbeDiagnostic::new("primary-monitor", "get-monitor-info-failed"));
            return None;
        }
        Some(wide_to_string(&info.szDevice))
    }

    fn active_paths(diagnostics: &mut Vec<ProbeDiagnostic>) -> Vec<DISPLAYCONFIG_PATH_INFO> {
        for _ in 0..QUERY_ATTEMPTS {
            let mut path_count = 0u32;
            let mut mode_count = 0u32;
            let status = unsafe {
                GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut path_count, &mut mode_count)
            };
            if status != ERROR_SUCCESS {
                diagnostics.push(ProbeDiagnostic::with_status(
                    "displayconfig-buffer-sizes",
                    "buffer-sizes-failed",
                    status as i32,
                ));
                return Vec::new();
            }
            if path_count == 0 || path_count > MAX_PATH_ELEMENTS || mode_count > MAX_MODE_ELEMENTS {
                diagnostics.push(ProbeDiagnostic::new("displayconfig-buffer-sizes", "array-size-unbounded"));
                return Vec::new();
            }
            let mut paths = vec![DISPLAYCONFIG_PATH_INFO::default(); path_count as usize];
            let mut modes = vec![
                windows_sys::Win32::Devices::Display::DISPLAYCONFIG_MODE_INFO::default();
                mode_count as usize
            ];
            let status = unsafe {
                QueryDisplayConfig(
                    QDC_ONLY_ACTIVE_PATHS,
                    &mut path_count,
                    paths.as_mut_ptr(),
                    &mut mode_count,
                    modes.as_mut_ptr(),
                    ptr::null_mut(),
                )
            };
            if status == ERROR_SUCCESS {
                paths.truncate(path_count as usize);
                return paths;
            }
            if status != ERROR_INSUFFICIENT_BUFFER {
                diagnostics.push(ProbeDiagnostic::with_status(
                    "displayconfig-query",
                    "query-failed",
                    status as i32,
                ));
                return Vec::new();
            }
        }
        diagnostics.push(ProbeDiagnostic::new("displayconfig-query", "topology-unstable"));
        Vec::new()
    }

    fn source_gdi_name(path: &DISPLAYCONFIG_PATH_INFO) -> Option<String> {
        let mut name = DISPLAYCONFIG_SOURCE_DEVICE_NAME::default();
        name.header.r#type = DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME;
        name.header.size = size_of::<DISPLAYCONFIG_SOURCE_DEVICE_NAME>() as u32;
        name.header.adapterId = path.sourceInfo.adapterId;
        name.header.id = path.sourceInfo.id;
        let status = unsafe { DisplayConfigGetDeviceInfo(&mut name.header) };
        (status == ERROR_SUCCESS as i32).then(|| wide_to_string(&name.viewGdiDeviceName))
    }

    /// Queries the target's friendly name only to confirm the target is
    /// reachable. The name is intentionally not serialized.
    fn target_reachable(adapter: LUID, id: u32, diagnostics: &mut Vec<ProbeDiagnostic>) -> bool {
        let mut name = DISPLAYCONFIG_TARGET_DEVICE_NAME::default();
        name.header.r#type = DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME;
        name.header.size = size_of::<DISPLAYCONFIG_TARGET_DEVICE_NAME>() as u32;
        name.header.adapterId = adapter;
        name.header.id = id;
        let status = unsafe { DisplayConfigGetDeviceInfo(&mut name.header) };
        if status == ERROR_SUCCESS as i32 {
            true
        } else {
            diagnostics.push(ProbeDiagnostic::with_status("target-name", "target-name-failed", status));
            false
        }
    }

    #[derive(Clone, Copy)]
    struct AdvancedColor {
        supported: bool,
        enabled: bool,
        bits: Option<u32>,
    }

    fn advanced_color(
        adapter: LUID,
        id: u32,
        diagnostics: &mut Vec<ProbeDiagnostic>,
    ) -> Option<AdvancedColor> {
        let mut info = DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO::default();
        info.header.r#type = DISPLAYCONFIG_DEVICE_INFO_GET_ADVANCED_COLOR_INFO;
        info.header.size = size_of::<DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO>() as u32;
        info.header.adapterId = adapter;
        info.header.id = id;
        let status = unsafe { DisplayConfigGetDeviceInfo(&mut info.header) };
        if status == ERROR_NOT_SUPPORTED as i32 {
            // Pre-Windows-10 1607 targets and some virtual displays. Reported as
            // "HDR not supported", not as a probe failure.
            diagnostics.push(ProbeDiagnostic::with_status(
                "advanced-color",
                "advanced-color-unsupported",
                status,
            ));
            return Some(AdvancedColor { supported: false, enabled: false, bits: None });
        }
        if status != ERROR_SUCCESS as i32 {
            diagnostics.push(ProbeDiagnostic::with_status(
                "advanced-color",
                "advanced-color-query-failed",
                status,
            ));
            return None;
        }
        // The union mirrors the documented bitfield: bit 0 advanced color
        // supported, bit 1 advanced color enabled, bit 2 wide color enforced.
        let flags = unsafe { info.Anonymous.value };
        let bits = valid_bits_per_channel(info.bitsPerColorChannel);
        if bits.is_none() {
            diagnostics.push(ProbeDiagnostic::new("advanced-color", "bits-per-channel-invalid"));
        }
        Some(AdvancedColor { supported: flags & 1 != 0, enabled: flags & 2 != 0, bits })
    }

    fn sdr_white(adapter: LUID, id: u32, diagnostics: &mut Vec<ProbeDiagnostic>) -> Option<u32> {
        let mut level = DISPLAYCONFIG_SDR_WHITE_LEVEL::default();
        level.header.r#type = DISPLAYCONFIG_DEVICE_INFO_GET_SDR_WHITE_LEVEL;
        level.header.size = size_of::<DISPLAYCONFIG_SDR_WHITE_LEVEL>() as u32;
        level.header.adapterId = adapter;
        level.header.id = id;
        let status = unsafe { DisplayConfigGetDeviceInfo(&mut level.header) };
        if status != ERROR_SUCCESS as i32 {
            diagnostics.push(ProbeDiagnostic::with_status(
                "sdr-white-level",
                if status == ERROR_NOT_SUPPORTED as i32 {
                    "sdr-white-level-unsupported"
                } else {
                    "sdr-white-level-failed"
                },
                status,
            ));
            return None;
        }
        let nits = sdr_white_nits(level.SDRWhiteLevel);
        if nits.is_none() {
            diagnostics.push(ProbeDiagnostic::new("sdr-white-level", "sdr-white-level-out-of-range"));
        }
        nits
    }

    /// The active ICC profile for the display, reduced to (sha256, bytes).
    /// `device_name` is `None` for the default GDI display. The profile path is
    /// used only to open the file.
    fn icc_profile(
        device_name: Option<&str>,
        diagnostics: &mut Vec<ProbeDiagnostic>,
    ) -> Option<(String, u64)> {
        let driver: Vec<u16> = "DISPLAY".encode_utf16().chain([0]).collect();
        let device: Vec<u16> = match device_name {
            Some(name) if !name.is_empty() => name.encode_utf16().chain([0]).collect(),
            _ => Vec::new(),
        };
        let device_ptr = if device.is_empty() { ptr::null() } else { device.as_ptr() };
        let dc = unsafe { CreateDCW(driver.as_ptr(), device_ptr, ptr::null(), ptr::null()) };
        if dc.is_null() {
            diagnostics.push(ProbeDiagnostic::new("icc", "display-dc-unavailable"));
            return None;
        }
        let result = unsafe { read_icc_profile(dc, diagnostics) };
        unsafe { DeleteDC(dc) };
        result
    }

    /// # Safety
    /// `dc` must be a live display device context owned by the caller.
    unsafe fn read_icc_profile(
        dc: windows_sys::Win32::Graphics::Gdi::HDC,
        diagnostics: &mut Vec<ProbeDiagnostic>,
    ) -> Option<(String, u64)> {
        let mut size = 0u32;
        // The size probe is documented to fail with the required buffer size.
        unsafe { GetICMProfileW(dc, &mut size, ptr::null_mut()) };
        if size == 0 || u64::from(size) > MAX_ICC_PROFILE_BYTES {
            diagnostics.push(ProbeDiagnostic::new("icc", "icc-path-unavailable"));
            return None;
        }
        let mut buffer = vec![0u16; size as usize];
        let ok = unsafe { GetICMProfileW(dc, &mut size, buffer.as_mut_ptr()) };
        if ok == 0 {
            diagnostics.push(ProbeDiagnostic::new("icc", "icc-profile-path-failed"));
            return None;
        }
        let path = wide_to_string(&buffer);
        if path.is_empty() {
            diagnostics.push(ProbeDiagnostic::new("icc", "icc-profile-path-empty"));
            return None;
        }
        let file = match std::fs::File::open(&path) {
            Ok(file) => file,
            Err(_) => {
                diagnostics.push(ProbeDiagnostic::new("icc", "icc-profile-unreadable"));
                return None;
            }
        };
        let mut bytes = Vec::new();
        if file.take(MAX_ICC_PROFILE_BYTES + 1).read_to_end(&mut bytes).is_err() {
            diagnostics.push(ProbeDiagnostic::new("icc", "icc-profile-read-failed"));
            return None;
        }
        if bytes.is_empty() {
            diagnostics.push(ProbeDiagnostic::new("icc", "icc-profile-empty"));
            return None;
        }
        if bytes.len() as u64 > MAX_ICC_PROFILE_BYTES {
            diagnostics.push(ProbeDiagnostic::new("icc", "icc-profile-too-large"));
            return None;
        }
        let digest = icc_sha256(&bytes);
        Some((digest, bytes.len() as u64))
    }

    pub(super) fn probe() -> ProbeReport {
        let mut report = ProbeReport::new("windows", true);
        let mut diagnostics = Vec::new();
        let primary = primary_gdi_device(&mut diagnostics);
        let paths = active_paths(&mut diagnostics);
        if paths.is_empty() {
            diagnostics.push(ProbeDiagnostic::new("displayconfig-query", "no-active-display"));
            report.diagnostics = diagnostics;
            return report;
        }
        let matched_primary = primary.as_deref().and_then(|wanted| {
            paths.iter().position(|path| {
                source_gdi_name(path).is_some_and(|name| name.eq_ignore_ascii_case(wanted))
            })
        });
        let index = matched_primary
            .or_else(|| paths.iter().position(|path| path.targetInfo.targetAvailable != 0))
            .unwrap_or(0);
        let path = paths[index];
        let chosen_source = source_gdi_name(&path);
        let adapter_id = path.targetInfo.adapterId;
        let target_id = path.targetInfo.id;
        if matched_primary.is_none() {
            diagnostics.push(ProbeDiagnostic::new("primary-monitor", "primary-source-unmatched"));
        }
        let reachable = target_reachable(adapter_id, target_id, &mut diagnostics);
        if let Some(color) = advanced_color(adapter_id, target_id, &mut diagnostics) {
            report.hdr_supported = Some(color.supported);
            report.hdr_enabled = Some(color.enabled);
            report.bits_per_channel = color.bits;
        }
        report.sdr_white_nits = sdr_white(adapter_id, target_id, &mut diagnostics);
        if reachable
            && let Some((digest, bytes)) = icc_profile(chosen_source.as_deref(), &mut diagnostics)
        {
            report.icc_sha256 = Some(digest);
            report.icc_bytes = Some(bytes);
        }
        report.diagnostics = diagnostics;
        report
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sdr_white_level_is_bounded_and_preserves_reference_points() {
        assert_eq!(sdr_white_nits(1000), Some(80));
        assert_eq!(sdr_white_nits(2537), Some(203));
        assert_eq!(sdr_white_nits(4800), Some(384));
        assert_eq!(sdr_white_nits(0), None);
        assert_eq!(sdr_white_nits(1_250_000), Some(100_000));
        assert_eq!(sdr_white_nits(1_250_001), None);
        assert_eq!(sdr_white_nits(u32::MAX), None);
    }

    #[test]
    fn bits_per_channel_is_bounded() {
        assert_eq!(valid_bits_per_channel(0), None);
        assert_eq!(valid_bits_per_channel(8), Some(8));
        assert_eq!(valid_bits_per_channel(10), Some(10));
        assert_eq!(valid_bits_per_channel(16), Some(16));
        assert_eq!(valid_bits_per_channel(64), Some(64));
        assert_eq!(valid_bits_per_channel(65), None);
    }

    #[test]
    fn icc_digest_is_lower_case_hex_sha256() {
        let digest = icc_sha256(b"");
        assert_eq!(digest.len(), 64);
        assert!(digest.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
        assert_eq!(digest, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    }

    #[test]
    fn unsupported_report_is_single_line_json_without_capability_fields() {
        let mut report = ProbeReport::new("linux", false);
        report.diagnostics.push(ProbeDiagnostic::new("platform", "unsupported-platform"));
        let line = report.to_json_line().expect("serializable");
        assert!(!line.contains('\n'));
        let value: serde_json::Value = serde_json::from_str(&line).expect("json");
        assert_eq!(value["schema"], SCHEMA_VERSION);
        assert_eq!(value["platform"], "linux");
        assert_eq!(value["supported"], false);
        for field in ["hdrSupported", "hdrEnabled", "bitsPerChannel", "sdrWhiteNits", "iccSha256", "iccBytes"] {
            assert!(value.get(field).is_none(), "{field} must stay absent");
        }
        assert_eq!(value["diagnostics"][0]["code"], "unsupported-platform");
    }

    #[test]
    fn diagnostics_are_structured_and_bounded() {
        let line = serde_json::to_string(&ProbeReport {
            schema: SCHEMA_VERSION,
            platform: "windows",
            supported: true,
            hdr_supported: Some(true),
            hdr_enabled: Some(false),
            bits_per_channel: Some(10),
            sdr_white_nits: Some(203),
            icc_sha256: Some(icc_sha256(b"profile")),
            icc_bytes: Some(7),
            diagnostics: vec![ProbeDiagnostic::with_status("advanced-color", "advanced-color-query-failed", 87)],
        })
        .expect("serializable");
        let value: serde_json::Value = serde_json::from_str(&line).expect("json");
        assert_eq!(value["hdrSupported"], true);
        assert_eq!(value["hdrEnabled"], false);
        assert_eq!(value["bitsPerChannel"], 10);
        assert_eq!(value["sdrWhiteNits"], 203);
        assert_eq!(value["iccSha256"].as_str().map(str::len), Some(64));
        assert_eq!(value["diagnostics"][0]["status"], 87);
    }

    /// Smoke test: the real DisplayConfig/GDI probe must always produce a
    /// bounded, parseable report, even on a host without HDR or an ICC profile.
    #[test]
    fn live_probe_returns_a_bounded_report() {
        let report = probe();
        assert_eq!(report.schema, SCHEMA_VERSION);
        assert_eq!(report.platform, std::env::consts::OS);
        if let Some(bits) = report.bits_per_channel {
            assert!((1..=MAX_BITS_PER_CHANNEL).contains(&bits));
        }
        if let Some(nits) = report.sdr_white_nits {
            assert!((1..=MAX_SDR_WHITE_NITS).contains(&nits));
        }
        if let Some(digest) = &report.icc_sha256 {
            assert_eq!(digest.len(), 64);
            assert!(digest.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
        }
        let line = report.to_json_line().expect("serializable");
        assert!(!line.contains('\n'));
        serde_json::from_str::<serde_json::Value>(&line).expect("json");
    }
}