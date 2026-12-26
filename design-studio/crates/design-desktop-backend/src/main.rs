//! Desktop-backend executable shell: allocator + multi-call dispatch.
//!
//! The optional multi-call feature also links the prepare and render roles.
#![forbid(unsafe_code)]

// mimalloc: cross-platform allocator tuned for the many small, short-lived
// scene/JSON/SQLite allocations this backend makes. Allocation only — no change
// to document semantics or rendering math.
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

use futureox_design_foundation::multi_call::{self, Role};

fn report_failure(role: &str, code: &str) {
    // Diagnostics stay opt-in and content-free; never echo OS error text.
    if matches!(
        std::env::var("CORE_DESKTOP_DIAGNOSTICS").as_deref(),
        Ok("1")
    ) {
        eprintln!("Desktop backend: {role} {code}");
    }
}

fn main() {
    futureox_design_foundation::panic_hook::install("desktop-backend");
    let dispatch = match multi_call::resolve(std::env::args_os(), Role::Backend) {
        Ok(dispatch) => dispatch,
        Err(_) => {
            report_failure("dispatch", "invalid-launch");
            std::process::exit(2);
        }
    };
    futureox_design_foundation::panic_hook::install(dispatch.role.as_str());
    let result = match dispatch.role {
        Role::Backend => {
            futureox_design_desktop_backend::bin_entry::main_with_args(dispatch.rest.into_iter())
        }
        #[cfg(feature = "multi-call")]
        Role::Prepare => {
            let args = match multi_call::string_args(dispatch.rest) {
                Ok(args) => args,
                Err(_) => {
                    report_failure("prepare", "invalid-launch");
                    std::process::exit(2);
                }
            };
            futureox_design_kernel::prepare_bin::main_with_args(args.into_iter())
        }
        #[cfg(feature = "multi-call")]
        Role::Render => {
            let args = match multi_call::string_args(dispatch.rest) {
                Ok(args) => args,
                Err(_) => {
                    report_failure("render", "invalid-launch");
                    std::process::exit(2);
                }
            };
            use futureox_design_gpu::bin_entry::{self as render, LaunchError};
            render::launch(args.into_iter()).map_err(|error| -> Box<dyn std::error::Error> {
                match error {
                    LaunchError::Usage(message) => {
                        futureox_design_desktop_backend::bin_entry::LaunchError::Usage(message)
                            .into()
                    }
                    LaunchError::Failed(error) => error.into(),
                }
            })
        }
        #[cfg(not(feature = "multi-call"))]
        role => {
            report_failure(role.as_str(), "role-unavailable");
            std::process::exit(2);
        }
    };
    if let Err(error) = result {
        match error.downcast_ref::<futureox_design_desktop_backend::bin_entry::LaunchError>() {
            Some(futureox_design_desktop_backend::bin_entry::LaunchError::Usage(message)) => {
                // Static CLI usage guidance is content-free and must stay
                // visible when startup arguments are invalid.
                eprintln!("{message}");
                report_failure("backend", "invalid-launch");
            }
            _ => report_failure("backend", "failed"),
        }
        std::process::exit(1);
    }
}
