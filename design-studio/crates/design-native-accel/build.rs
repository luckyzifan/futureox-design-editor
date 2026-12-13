use std::env;

fn main() {
    println!("cargo::rerun-if-changed=csrc/simd_scan.c");
    println!("cargo::rerun-if-changed=csrc/coretext_outline.c");
    println!("cargo::rerun-if-changed=csrc/dwrite_outline.cpp");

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
        // libcompression supplies the raw LZ4 block encoder used by the
        // prepare role's pose transport (macos_lz4raw_compress).
        println!("cargo::rustc-link-lib=dylib=compression");
    }

    build.compile("futureox_native_accel");

    if target_os == "windows" {
        let target_env = env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();
        let mut cpp_build = cc::Build::new();
        cpp_build
            .cpp(true)
            .file("csrc/dwrite_outline.cpp")
            .opt_level(3);
        if target_env == "msvc" {
            cpp_build.flag("/std:c++17");
        } else {
            cpp_build.flag("-std=c++17");
        }
        cpp_build.compile("futureox_native_accel_dwrite");
        println!("cargo::rustc-link-lib=dylib=dwrite");
    }
}
