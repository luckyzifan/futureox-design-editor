//! Local native renderer executable shell: allocator + multi-call dispatch.
//! The render role itself lives in `futureox_design_gpu::bin_entry` so the
//! desktop-backend multi-call binary can host it in-process.
#![forbid(unsafe_code)]

// mimalloc: cross-platform allocator for the high-churn tile/packet/geometry
// allocations in the render loop. Allocation only — pixels stay byte-identical.
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

use futureox_design_foundation::multi_call::{self, Role};

fn main() {
    futureox_design_foundation::panic_hook::install("design-render");
    let dispatch = match multi_call::resolve(std::env::args_os(), Role::Render) {
        Ok(dispatch) => dispatch,
        Err(error) => {
            eprintln!("design-render: {error}");
            std::process::exit(2);
        }
    };
    let rest = match multi_call::string_args(dispatch.rest) {
        Ok(rest) => rest,
        Err(error) => {
            eprintln!("design-render: {error}");
            std::process::exit(2);
        }
    };
    let result = match dispatch.role {
        Role::Render => futureox_design_gpu::bin_entry::main_with_args(rest.into_iter()),
        // The renderer links the kernel, so it can also host the prepare role.
        Role::Prepare => futureox_design_kernel::prepare_bin::main_with_args(rest.into_iter())
            .map_err(|error| error.to_string()),
        // The backend role (SQLite stores, plugin storage) is not linked here;
        // fail closed instead of silently substituting another role.
        Role::Backend => {
            eprintln!(
                "design-render: role 'backend' is not linked into this binary; use the desktop-backend multi-call executable"
            );
            std::process::exit(2);
        }
    };
    if let Err(error) = result {
        eprintln!("{error}");
        std::process::exit(1);
    }
}
