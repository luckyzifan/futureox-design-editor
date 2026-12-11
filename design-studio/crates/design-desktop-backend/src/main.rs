//! Desktop-backend executable shell: allocator + multi-call dispatch.
//!
//! This is the full multi-call binary: it links the backend, prepare (kernel),
//! and render (design-gpu) roles, so one physical executable can replace the
//! three separate children and share its OS code pages across them. Role
//! selection: explicit `--role=<backend|prepare|render>` first argument, then
//! the invoked file name (`design-render` / `design-prepare`), then `backend`.
#![forbid(unsafe_code)]

// mimalloc: cross-platform allocator tuned for the many small, short-lived
// scene/JSON/SQLite allocations this backend makes. Allocation only — no change
// to document semantics or rendering math.
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

use futureox_design_foundation::multi_call::{self, Role};

fn main() {
    let dispatch = match multi_call::resolve(std::env::args_os(), Role::Backend) {
        Ok(dispatch) => dispatch,
        Err(error) => {
            eprintln!("Desktop backend: {error}");
            std::process::exit(2);
        }
    };
    let result = match dispatch.role {
        Role::Backend => futureox_design_desktop_backend::bin_entry::main_with_args(
            dispatch.rest.into_iter(),
        ),
        Role::Prepare => {
            let args = match multi_call::string_args(dispatch.rest) {
                Ok(args) => args,
                Err(error) => {
                    eprintln!("Desktop backend: {error}");
                    std::process::exit(2);
                }
            };
            futureox_design_kernel::prepare_bin::main_with_args(args.into_iter())
        }
        Role::Render => {
            let args = match multi_call::string_args(dispatch.rest) {
                Ok(args) => args,
                Err(error) => {
                    eprintln!("Desktop backend: {error}");
                    std::process::exit(2);
                }
            };
            futureox_design_gpu::bin_entry::main_with_args(args.into_iter())
                .map_err(|error| -> Box<dyn std::error::Error> { error.into() })
        }
    };
    if let Err(error) = result {
        eprintln!("Desktop backend: {error}");
        std::process::exit(1);
    }
}
