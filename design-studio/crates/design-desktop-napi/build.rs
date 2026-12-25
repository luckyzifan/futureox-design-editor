fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-env-changed=FUTUREOX_NAPI_NODE_LIB");

    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    match target_os.as_str() {
        "macos" => {
            // Resolve Node-API (`napi_*`) symbols dynamically from the hosting
            // Node 24 or Electron 44 executable instead of linking libnode.
            println!("cargo:rustc-cdylib-link-arg=-Wl,-undefined,dynamic_lookup");
        }
        "windows" => {
            // On Windows, linking a cdylib against Node/Electron requires an
            // import library (`node.lib`) or delay-load hook provided by the
            // build host. rlib tests and checks do not invoke the cdylib linker.
            if let Ok(lib) = std::env::var("FUTUREOX_NAPI_NODE_LIB") {
                if !lib.is_empty() {
                    println!("cargo:rustc-cdylib-link-arg={lib}");
                }
            }
        }
        _ => {
            // Linux ELF shared objects allow unresolved host symbols by default
            // so `napi_*` resolves from the host Node/Electron binary at dlopen.
        }
    }
}
