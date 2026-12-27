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
    if env::var_os("CARGO_FEATURE_CUDA_PREVIEW").is_some()
        && target_arch == "x86_64"
        && matches!(target_os.as_str(), "linux" | "windows")
    {
        println!("cargo::rerun-if-changed=csrc/preview_q12.cu");
        cc::Build::new()
            .cuda(true)
            .cudart("static")
            .file("csrc/preview_q12.cu")
            .compile("futureox_cuda_preview");
    }
    let aarch64_asm = target_arch == "aarch64"
        && target_env != "msvc"
        && matches!(target_os.as_str(), "macos" | "ios" | "linux" | "android");

    // Mirror the files actually selected for the target below, including
    // every checked-in header referenced by the active translation units.
    for file in [
        "csrc/cpu_features.h",
        "csrc/cpu_features.c",
        "csrc/simd_scan.c",
        "csrc/png_filter_simd.h",
        "csrc/png_filter_simd.c",
        "csrc/sha1_hw.h",
        "csrc/sha1_hw.c",
        "csrc/sha256_hw.h",
        "csrc/sha256_hw.c",
        "csrc/platform_shm.h",
        "csrc/platform_shm.c",
        "csrc/android_font_ndk.h",
        "csrc/android_font_ndk.c",
        "csrc/pixel_simd.hpp",
        "csrc/pixel_simd.cpp",
        "csrc/image_row_simd.hpp",
        "csrc/image_row_simd.cpp",
        "csrc/figma_gradient_simd.hpp",
        "csrc/figma_gradient_simd.cpp",
        "csrc/unorm255_simd.hpp",
        "csrc/gpu_buffer_simd.hpp",
        "csrc/gpu_buffer_simd.cpp",
        "csrc/spatial_simd.hpp",
        "csrc/spatial_simd.cpp",
        "csrc/image_mipmap_simd.hpp",
        "csrc/image_mipmap_simd.cpp",
        "csrc/scanline_simd.hpp",
        "csrc/scanline_simd.cpp",
        "csrc/box_blur_simd.hpp",
        "csrc/box_blur_simd.cpp",
        "csrc/vector_color_simd.hpp",
        "csrc/vector_color_simd.cpp",
        "csrc/blur_transpose_simd.cpp",
        "csrc/surface_ops_simd.h",
        "csrc/surface_ops_simd.c",
        "csrc/bilinear_tint_simd.hpp",
        "csrc/bilinear_tint_simd.cpp",
    ] {
        println!("cargo::rerun-if-changed={file}");
    }
    if target_os == "macos" || target_os == "ios" {
        for file in [
            "csrc/abi_layout.h",
            "csrc/coretext_outline.c",
            "csrc/apple_iosurface.h",
            "csrc/apple_iosurface.c",
            "csrc/apple_metal_surface.h",
            "csrc/apple_metal_surface.m",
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
            "csrc/abi_layout.h",
            "csrc/dwrite_outline.cpp",
            "csrc/win_dxgi_shared.hpp",
            "csrc/win_dxgi_shared.cpp",
        ] {
            println!("cargo::rerun-if-changed={file}");
        }
    }

    let mut c_build = cc::Build::new();
    c_build
        .include("csrc")
        .file("csrc/cpu_features.c")
        .file("csrc/simd_scan.c")
        .file("csrc/png_filter_simd.c")
        .file("csrc/sha1_hw.c")
        .file("csrc/sha256_hw.c")
        .file("csrc/platform_shm.c")
        .file("csrc/android_font_ndk.c")
        .file("csrc/surface_ops_simd.c")
        // simd_scan.c requires _Static_assert and _Alignas on MSVC too.
        .std("c11")
        .opt_level(3);
    if target_env == "msvc" {
        c_build.flag("/fp:precise");
    } else {
        c_build.flag("-ffp-contract=off");
    }
    if aarch64_asm {
        c_build.define("FUTUREOX_HAVE_AARCH64_ASM", None);
    }

    if target_os == "macos" || target_os == "ios" {
        c_build.file("csrc/coretext_outline.c");
        c_build.file("csrc/apple_iosurface.c");
        println!("cargo::rustc-link-lib=framework=CoreText");
        println!("cargo::rustc-link-lib=framework=CoreGraphics");
        println!("cargo::rustc-link-lib=framework=CoreFoundation");
        println!("cargo::rustc-link-lib=framework=Foundation");
        println!("cargo::rustc-link-lib=framework=IOSurface");
        println!("cargo::rustc-link-lib=framework=Metal");
        // libcompression supplies the raw LZ4 block encoder used by the
        // prepare role's pose transport (macos_lz4raw_compress) on macOS & iOS.
        println!("cargo::rustc-link-lib=dylib=compression");
    }
    if target_os == "linux" || target_os == "android" {
        c_build.file("csrc/linux_dmabuf.c");
        println!("cargo::rustc-link-lib=dylib=dl");
    }

    c_build.compile("futureox_native_accel");

    if target_os == "macos" || target_os == "ios" {
        let mut objc_build = cc::Build::new();
        objc_build
            .include("csrc")
            .file("csrc/apple_metal_surface.m")
            .opt_level(3)
            .flag("-ffp-contract=off");
        objc_build.compile("futureox_native_metal_surface");
    }

    let mut cpp_build = cc::Build::new();
    cpp_build
        .cpp(true)
        .cpp_link_stdlib(None)
        .include("csrc")
        .file("csrc/pixel_simd.cpp")
        .file("csrc/gpu_buffer_simd.cpp")
        .file("csrc/spatial_simd.cpp")
        .file("csrc/image_mipmap_simd.cpp")
        .file("csrc/scanline_simd.cpp")
        .file("csrc/box_blur_simd.cpp")
        .file("csrc/vector_color_simd.cpp")
        .file("csrc/blur_transpose_simd.cpp")
        .file("csrc/bilinear_tint_simd.cpp")
        .file("csrc/image_row_simd.cpp")
        .file("csrc/figma_gradient_simd.cpp")
        .opt_level(3);
    if aarch64_asm {
        cpp_build.define("FUTUREOX_HAVE_AARCH64_ASM", None);
    }
    if target_os == "windows" {
        cpp_build.file("csrc/dwrite_outline.cpp");
        cpp_build.file("csrc/win_dxgi_shared.cpp");
        println!("cargo::rustc-link-lib=dylib=dwrite");
        if target_arch == "x86_64" && target_env == "msvc" {
            println!("cargo::rerun-if-changed=csrc/win64_image_row.asm");
            // Keep the baseline C++ objects free of a global /arch:AVX2.
            // Minimal toolchains without ml64 still have the SSSE3 path.
            let mut asm = cc::Build::new();
            asm.file("csrc/win64_image_row.asm");
            if asm.try_compile("futureox_win64_image_row").is_ok() {
                cpp_build.define("FUTUREOX_HAVE_WIN64_ASM", None);
            } else {
                println!("cargo::warning=Win64 image assembly unavailable, using C++ dispatch");
            }
        }
    }
    if target_env == "msvc" {
        if target_os == "windows" && target_arch == "x86_64" {
            // Skip unused inline COMDATs in optimized translation units.
            // Leave the ISA baseline and FP model unchanged.
            cpp_build.flag("/Zc:inline");
        }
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

    if aarch64_asm {
        // Static archives are resolved left-to-right by GNU ld, so the
        // assembly library must follow every C/C++ archive that references
        // its exported kernels.
        let mut asm_build = cc::Build::new();
        asm_build
            .include("csrc")
            .file("csrc/aarch64_kernels.S")
            .file("csrc/aarch64_diff_kernels.S")
            .file("csrc/aarch64_scanline_kernels.S")
            .file("csrc/aarch64_blur_pixel_kernels.S")
            .file("csrc/aarch64_vector_color_kernels.S")
            .file("csrc/aarch64_resample_tint_kernels.S")
            .file("csrc/aarch64_dct_kernels.S")
            .file("csrc/aarch64_image_row_kernels.S")
            .opt_level(3);
        for file in asm_build.get_files() {
            println!("cargo::rerun-if-changed={}", file.display());
        }
        asm_build.compile("futureox_native_accel_asm");
    }
}
