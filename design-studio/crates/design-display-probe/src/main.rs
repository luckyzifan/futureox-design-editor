//! `design-display-probe` prints one bounded JSON line with the host display
//! capability the renderer preload may forward. Exit code 0 means the probe
//! completed (including "unsupported platform"); non-zero is reserved for an
//! internal serialization failure, which must never be mistaken for a result.
fn main() {
    let report = design_display_probe::probe();
    match report.to_json_line() {
        Ok(line) => println!("{line}"),
        Err(_) => {
            eprintln!("{{\"schema\":1,\"supported\":false,\"code\":\"report-serialization-failed\"}}");
            std::process::exit(1);
        }
    }
}