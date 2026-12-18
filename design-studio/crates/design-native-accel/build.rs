use std::env;

fn main() {
    // Keep an explicit trigger even on wasm32, where no native file is read.
    println!("cargo::rerun-if-changed=build.rs");
    let target_arch = env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_default();
    if target_arch == "wasm32" {
        return;
    }

    let target_os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let target_env = env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();

    // Mirror the files actually selected for the target below, including
    // every checked-in header referenced by the active translation units.
    for file in [
        "csrc/simd_scan.c",
        "csrc/sha256_hw.h",
        "csrc/sha256_hw.c",
        "csrc/platform_shm.h",
        "csrc/platform_shm.c",
        "csrc/android_font_ndk.h",
        "csrc/android_font_ndk.c",
        "csrc/pixel_simd.hpp",
        "csrc/pixel_simd.cpp",
        "csrc/gpu_buffer_simd.hpp",
        "csrc/gpu_buffer_simd.cpp",
        "csrc/spatial_simd.hpp",
        "csrc/spatial_simd.cpp",
    ] {
        println!("cargo::rerun-if-changed={file}");
    }
    if target_os == "macos" || target_os == "ios" {
        for file in [
            "csrc/coretext_outline.c",
            "csrc/apple_iosurface.h",
            "csrc/apple_iosurface.c",
        ] {
            println!("cargo::rerun-if-changed={file}");
        }
    }
    if target_os == "linux" || target_os == "android" {
        for file in ["csrc/linux_dmabuf.h", "csrc/linux_dmabuf.c"] {
            println!("cargo::rerun-if-changed={file}");
        }
    }
    if target_os == "windows" {
        for file in [
            "csrc/dwrite_outline.cpp",
            "csrc/win_dxgi_shared.hpp",
            "csrc/win_dxgi_shared.cpp",
        ] {
            println!("cargo::rerun-if-changed={file}");
        }
    }

    // Follow the Cargo profile's optimization level instead of forcing -O3 in
    // debug/test/desktop-dev builds. Release remains -O3; lower-optimization
    // development profiles avoid spending compile CPU on full optimization
    // while exact IEEE flags below (-ffp-contract=off / /fp:precise) keep the
    // SIMD kernels bit-identical.
    let opt_level = match env::var("OPT_LEVEL").as_deref() {
        Ok("0" | "1") => 2,
        Ok("2") => 2,
        Ok("3") => 3,
        _ => 3,
    };
    let mut c_build = cc::Build::new();
    c_build
        .include("csrc")
        .file("csrc/simd_scan.c")
        .file("csrc/sha256_hw.c")
        .file("csrc/platform_shm.c")
        .file("csrc/android_font_ndk.c")
        .opt_level(opt_level);
    if target_env != "msvc" {
        c_build.flag("-std=c11");
    }

    if target_os == "macos" || target_os == "ios" {
        c_build.file("csrc/coretext_outline.c");
        c_build.file("csrc/apple_iosurface.c");
        println!("cargo::rustc-link-lib=framework=CoreText");
        println!("cargo::rustc-link-lib=framework=CoreGraphics");
        println!("cargo::rustc-link-lib=framework=CoreFoundation");
        println!("cargo::rustc-link-lib=framework=IOSurface");
        // libcompression supplies the raw LZ4 block encoder used by the
        // prepare role's pose transport (macos_lz4raw_compress) on macOS & iOS.
        println!("cargo::rustc-link-lib=dylib=compression");
    }
    if target_os == "linux" || target_os == "android" {
        c_build.file("csrc/linux_dmabuf.c");
    }

    c_build.compile("futureox_native_accel");

    let mut cpp_build = cc::Build::new();
    cpp_build
        .cpp(true)
        .cpp_link_stdlib(None)
        .include("csrc")
        .file("csrc/pixel_simd.cpp")
        .file("csrc/gpu_buffer_simd.cpp")
        .file("csrc/spatial_simd.cpp")
        .opt_level(opt_level);
    if target_os == "windows" {
        cpp_build.file("csrc/dwrite_outline.cpp");
        cpp_build.file("csrc/win_dxgi_shared.cpp");
        println!("cargo::rustc-link-lib=dylib=dwrite");
    }
    if target_env == "msvc" {
        cpp_build
            .flag("/std:c++17")
            .flag("/fp:precise")
            .flag("/GR-")
            .flag("/EHs-c-");
    } else {
        cpp_build
            .flag("-std=c++17")
            .flag("-fno-exceptions")
            .flag("-fno-rtti")
            .flag("-ffp-contract=off");
    }
    cpp_build.compile("futureox_native_accel_cpp");
}
