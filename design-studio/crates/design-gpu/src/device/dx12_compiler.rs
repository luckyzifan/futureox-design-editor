/// Select the DX12 shader compiler from a host-supplied
/// `FUTUREOX_DX12_COMPILER` value. Kept pure and cross-platform so every host
/// policy branch is unit-testable without Windows or GPU hardware.
///
/// Selection is case-insensitive after trimming the outer value. A `dxc:<path>`
/// value keeps the path verbatim (apart from the outer trim); an empty path
/// cannot load and falls back to the deterministic FXC default, as do unknown
/// values. `static`/`static-dxc` select linked DXC only when the crate was
/// built with the `static-dxc` feature on a target where wgpu-hal links it.
fn select_dx12_compiler(raw: &str, static_dxc: bool) -> (wgpu::Dx12Compiler, &'static str) {
    let value = raw.trim();
    let lower = value.to_ascii_lowercase();
    match lower.as_str() {
        "auto" => (wgpu::Dx12Compiler::Auto, "auto"),
        "static" | "static-dxc" => {
            if static_dxc {
                (wgpu::Dx12Compiler::StaticDxc, "static-dxc")
            } else {
                // wgpu panics if StaticDxc is selected without the feature.
                (wgpu::Dx12Compiler::Fxc, "fxc")
            }
        }
        "dxc" => (
            wgpu::Dx12Compiler::DynamicDxc {
                dxc_path: "dxcompiler.dll".into(),
            },
            "dynamic-dxc",
        ),
        "fxc" => (wgpu::Dx12Compiler::Fxc, "fxc"),
        other if other.starts_with("dxc:") => {
            let dxc_path = &value["dxc:".len()..];
            if dxc_path.is_empty() {
                (wgpu::Dx12Compiler::Fxc, "fxc")
            } else {
                (
                    wgpu::Dx12Compiler::DynamicDxc {
                        dxc_path: dxc_path.to_owned(),
                    },
                    "dynamic-dxc",
                )
            }
        }
        // The all-mode program is pathological for DXC as well. FXC is the
        // deterministic Windows default; hosts opt into DXC explicitly.
        _ => (wgpu::Dx12Compiler::Fxc, "fxc"),
    }
}

#[cfg(any(windows, test))]
fn static_dxc_available_for(feature: bool, windows: bool, msvc: bool, aarch64: bool) -> bool {
    feature && windows && msvc && !aarch64
}

#[cfg(windows)]
pub(super) fn compiler_from_env() -> (wgpu::Dx12Compiler, &'static str) {
    let raw = std::env::var("FUTUREOX_DX12_COMPILER").unwrap_or_default();
    let static_dxc = static_dxc_available_for(
        cfg!(feature = "static-dxc"),
        cfg!(target_os = "windows"),
        cfg!(target_env = "msvc"),
        cfg!(target_arch = "aarch64"),
    );
    select_dx12_compiler(&raw, static_dxc)
}

#[cfg(test)]
mod tests {
    use super::{select_dx12_compiler, static_dxc_available_for};
    fn assert_dx12_compiler_matches(actual: &wgpu::Dx12Compiler, expected: &wgpu::Dx12Compiler) {
        match (actual, expected) {
            (wgpu::Dx12Compiler::Fxc, wgpu::Dx12Compiler::Fxc)
            | (wgpu::Dx12Compiler::Auto, wgpu::Dx12Compiler::Auto)
            | (wgpu::Dx12Compiler::StaticDxc, wgpu::Dx12Compiler::StaticDxc) => {}
            (
                wgpu::Dx12Compiler::DynamicDxc { dxc_path: actual },
                wgpu::Dx12Compiler::DynamicDxc { dxc_path: expected },
            ) => assert_eq!(actual, expected),
            (actual, expected) => {
                panic!("DX12 compiler mismatch: {actual:?} != {expected:?}")
            }
        }
    }

    #[test]
    fn static_dxc_matches_wgpu_hal_target_support() {
        assert!(static_dxc_available_for(true, true, true, false));
        assert!(!static_dxc_available_for(false, true, true, false));
        assert!(!static_dxc_available_for(true, false, true, false));
        assert!(!static_dxc_available_for(true, true, false, false));
        assert!(!static_dxc_available_for(true, true, true, true));
    }

    #[test]
    fn select_dx12_compiler_covers_host_policy_variants() {
        let cases: &[(&str, bool, wgpu::Dx12Compiler, &str)] = &[
            ("", false, wgpu::Dx12Compiler::Fxc, "fxc"),
            ("   ", false, wgpu::Dx12Compiler::Fxc, "fxc"),
            ("fxc", false, wgpu::Dx12Compiler::Fxc, "fxc"),
            (" FXC ", false, wgpu::Dx12Compiler::Fxc, "fxc"),
            ("auto", false, wgpu::Dx12Compiler::Auto, "auto"),
            (" AUTO ", false, wgpu::Dx12Compiler::Auto, "auto"),
            (
                "dxc",
                false,
                wgpu::Dx12Compiler::DynamicDxc {
                    dxc_path: "dxcompiler.dll".into(),
                },
                "dynamic-dxc",
            ),
            (
                "DXC",
                false,
                wgpu::Dx12Compiler::DynamicDxc {
                    dxc_path: "dxcompiler.dll".into(),
                },
                "dynamic-dxc",
            ),
            (
                "dxc:C:\\Tools\\DXC\\dxcompiler.dll",
                false,
                wgpu::Dx12Compiler::DynamicDxc {
                    dxc_path: "C:\\Tools\\DXC\\dxcompiler.dll".into(),
                },
                "dynamic-dxc",
            ),
            (
                "  DXC:/opt/DXC/dxcompiler.dll  ",
                false,
                wgpu::Dx12Compiler::DynamicDxc {
                    dxc_path: "/opt/DXC/dxcompiler.dll".into(),
                },
                "dynamic-dxc",
            ),
            (
                "dxc:relative/dxcompiler.dll",
                false,
                wgpu::Dx12Compiler::DynamicDxc {
                    dxc_path: "relative/dxcompiler.dll".into(),
                },
                "dynamic-dxc",
            ),
            ("dxc:", false, wgpu::Dx12Compiler::Fxc, "fxc"),
            ("dxc:   ", false, wgpu::Dx12Compiler::Fxc, "fxc"),
            ("static", true, wgpu::Dx12Compiler::StaticDxc, "static-dxc"),
            (
                "STATIC-DXC",
                true,
                wgpu::Dx12Compiler::StaticDxc,
                "static-dxc",
            ),
            ("static", false, wgpu::Dx12Compiler::Fxc, "fxc"),
            ("static-dxc", false, wgpu::Dx12Compiler::Fxc, "fxc"),
            ("unknown", false, wgpu::Dx12Compiler::Fxc, "fxc"),
            ("dxc2", false, wgpu::Dx12Compiler::Fxc, "fxc"),
            ("dxc-extra", false, wgpu::Dx12Compiler::Fxc, "fxc"),
        ];
        for (raw, static_dxc, expected, expected_label) in cases {
            let (compiler, label) = select_dx12_compiler(raw, *static_dxc);
            assert_dx12_compiler_matches(&compiler, expected);
            assert_eq!(
                label, *expected_label,
                "label for {raw:?} with static_dxc={static_dxc}"
            );
        }
    }
}
