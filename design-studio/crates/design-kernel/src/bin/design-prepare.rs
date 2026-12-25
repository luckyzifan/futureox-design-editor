//! Owned desktop child: bounded NDJSON requests, binary framed replies.
//!
//! Thin multi-call shell: the prepare role lives in the kernel library
//! (`prepare_bin`) so the desktop-backend multi-call binary can host it too.
//! This executable links only the kernel, so `--role=render` / `--role=backend`
//! fail closed here instead of silently substituting another role.
#[cfg(not(target_arch = "wasm32"))]
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

fn main() {
    futureox_design_foundation::panic_hook::install("design-prepare");
    let dispatch = match futureox_design_foundation::multi_call::resolve(
        std::env::args_os(),
        futureox_design_foundation::multi_call::Role::Prepare,
    ) {
        Ok(dispatch) => dispatch,
        Err(error) => {
            eprintln!("design-prepare: {error}");
            std::process::exit(2);
        }
    };
    use futureox_design_foundation::multi_call::Role;
    match dispatch.role {
        Role::Prepare => {
            let args = match futureox_design_foundation::multi_call::string_args(dispatch.rest) {
                Ok(args) => args,
                Err(error) => {
                    eprintln!("design-prepare: {error}");
                    std::process::exit(2);
                }
            };
            if let Err(error) =
                futureox_design_kernel::prepare_bin::main_with_args(args.into_iter())
            {
                eprintln!("{error}");
                std::process::exit(1);
            }
        }
        role => {
            eprintln!(
                "design-prepare: role '{}' is not linked into this binary; use the desktop-backend multi-call executable",
                role.as_str()
            );
            std::process::exit(2);
        }
    }
}
