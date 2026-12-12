use std::env;

fn main() {
    println!("cargo::rerun-if-changed=csrc/simd_scan.c");
    println!("cargo::rerun-if-changed=csrc/coretext_outline.c");

    let target_arch = env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_default();
    if target_arch == "wasm32" {
        return;
    }

    let target_os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let mut build = cc::Build::new();
    build.file("csrc/simd_scan.c").opt_level(3);

    if target_os == "macos" {
        build.file("csrc/coretext_outline.c");
        println!("cargo::rustc-link-lib=framework=CoreText");
        println!("cargo::rustc-link-lib=framework=CoreGraphics");
        println!("cargo::rustc-link-lib=framework=CoreFoundation");
    }

    build.compile("futureox_native_accel");
}
