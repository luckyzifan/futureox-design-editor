// mimalloc: cross-platform allocator matching the other native binaries.
// Allocation only — agent planning/serving semantics are unchanged. The
// target gate keeps any future wasm32 reuse of the agent core from linking it.
#[cfg(not(target_arch = "wasm32"))]
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

use std::io::{self, Read};

fn fail(message: impl std::fmt::Display, code: i32) -> ! {
    eprintln!("{message}");
    std::process::exit(code);
}

fn install_panic_hook() {
    std::panic::set_hook(Box::new(|info| {
        let category = info
            .payload()
            .downcast_ref::<&str>()
            .copied()
            .or_else(|| info.payload().downcast_ref::<String>().map(String::as_str))
            .map(|text| {
                let lower = text.to_ascii_lowercase();
                if lower.contains("out of bounds") || lower.contains("slice index") {
                    "bounds"
                } else if lower.contains("capacity overflow") || lower.contains("out of memory") {
                    "oom"
                } else if lower.contains("overflow") || lower.contains("divide by zero") {
                    "arithmetic"
                } else if lower.contains("poison") {
                    "lock_poison"
                } else if lower.contains("already borrowed") {
                    "borrow"
                } else if lower.contains("stack") || lower.contains("recursion") {
                    "stack"
                } else if lower.contains("unreachable") {
                    "unreachable"
                } else if lower.contains("unwrap") || lower.contains("expect") {
                    "unwrap"
                } else {
                    "panic"
                }
            })
            .unwrap_or("panic");
        eprintln!("FUTUREOX_NATIVE_PANIC role=design-agent code={category}");
    }));
}

fn main() {
    install_panic_hook();
    let mut command = "serve".to_string();
    let mut bind = std::env::var("DESIGN_AGENT_BIND").unwrap_or_else(|_| "127.0.0.1:3927".into());
    let mut watch_stdin = matches!(
        std::env::var("DESIGN_AGENT_WATCH_STDIN").as_deref(),
        Ok("1" | "true")
    );
    let auth_stdin = matches!(
        std::env::var("DESIGN_AGENT_AUTH_STDIN").as_deref(),
        Ok("1" | "true")
    );
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "serve" | "plan" => command = arg,
            "--bind" => {
                let Some(value) = args.next().filter(|v| !v.is_empty()) else {
                    fail("--bind requires a host:port value", 2);
                };
                bind = value;
            }
            "--watch-stdin" => watch_stdin = true,
            other => fail(format!("unknown argument {other}"), 2),
        }
    }
    let runtime = match tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
    {
        Ok(rt) => rt,
        Err(error) => fail(format!("failed to initialize tokio runtime: {error}"), 1),
    };
    if command == "plan" {
        let mut raw = String::new();
        if let Err(error) = io::stdin().read_to_string(&mut raw) {
            fail(format!("failed to read plan request from stdin: {error}"), 1);
        }
        let request: futureox_design_agent::TurnRequest = match serde_json::from_str(&raw) {
            Ok(req) => req,
            Err(error) => fail(format!("invalid turn request json: {error}"), 1),
        };
        let core = futureox_design_agent::AgentCore::from_env();
        let response = runtime.block_on(core.turn(request)).unwrap_or_else(|error| fail(error, 1));
        match serde_json::to_string(&response) {
            Ok(encoded) => println!("{encoded}"),
            Err(error) => fail(format!("failed to serialize turn response: {error}"), 1),
        }
        return;
    }
    if let Err(error) = runtime.block_on(futureox_design_agent::serve_with_options(&bind, watch_stdin, auth_stdin)) {
        fail(error, 1);
    }
}
