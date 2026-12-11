"""Compare only the existing Base64 length validators. No product code is patched."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
BASE = "306aebb022c0cd77d67704c163cef5ceb2fc6c18"


def validator(path):
    text = subprocess.check_output(["git", "show", f"{BASE}:design-studio/crates/{path}"],
                                   cwd=ROOT, text=True)
    start = text.index("const fn base64_sextet(")
    end = text.index("\n}", text.index("pub(crate) fn canonical_base64_decoded_len(", start))
    return text[start:end + 2]


# Use both original validators at the reviewed revision as a stable control.
baseline = validator("design-desktop-backend/src/document_transport.rs")
if baseline != validator("design-kernel/src/bin/transport/mod.rs"):
    raise RuntimeError("Validators differ. Check both implementations before comparing.")

build = subprocess.check_output([
    "cargo", "build", "--locked", "--offline", "--release", "--message-format=json",
    "--manifest-path", "design-studio/Cargo.toml", "-p", "futureox-design-native-accel", "--lib",
], cwd=ROOT, env={**os.environ, "CARGO_BUILD_JOBS": "2"}, text=True)
[rlib] = [file for line in build.splitlines() for msg in [json.loads(line)]
          if msg.get("target", {}).get("name") == "futureox_design_native_accel"
          for file in msg.get("filenames", ()) if file.endswith(".rlib")]

bench = r"""
use std::{hint::black_box, time::Instant};
use accel::canonical_base64_decoded_len as simd;

fn main() {
    let table = canonical_base64_decoded_len;
    let mut checks = 0;
    let mut check = |input: &[u8]| {
        assert_eq!(table(input), simd(input));
        checks += 1;
    };
    for offset in 0..16 {
        let mut data = [b'A'; 96];
        for pos in [0, 1, 15, 16, 31, 32, 47, 61, 62, 63] {
            for byte in 0..=255 {
                data[offset + pos] = byte;
                check(&data[offset..offset+64]);
            }
            data[offset + pos] = b'A';
        }
    }
    for byte in 0..=255 {
        let mut data = [b'A'; 64];
        data[62] = byte;
        data[63] = b'=';
        check(&data);
        data[61] = byte;
        data[62] = b'=';
        check(&data);
    }
    println!("differential cases: {checks}");
    for raw in [48usize, 1 << 20] {
        let alphabet = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut data: Vec<_> = alphabet.iter().copied().cycle().take(raw.div_ceil(3)*4).collect();
        let len = data.len();
        if raw % 3 == 1 { data[len-4..].copy_from_slice(b"AA=="); }
        assert_eq!(table(&data), Some(raw));
        assert_eq!(simd(&data), Some(raw));
        let reps = if raw == 48 { 100_000 } else { 32 };
        let functions: [fn(&[u8]) -> Option<usize>; 2] = [table, simd];
        let mut results = [vec![], vec![]];
        for round in 0..7 {
            for index in [0, 1, 1, 0] {
                let f = functions[index];
                let start = Instant::now();
                for _ in 0..reps { black_box(f(black_box(&data))); }
                let ns = start.elapsed().as_secs_f64() * 1e9 / reps as f64;
                if round > 0 { results[index].push(ns); }
            }
        }
        for (label, mut times) in ["table", "native-accel"].into_iter().zip(results) {
            times.sort_by(f64::total_cmp);
            println!("encoded_bytes={len} {label} median_ns={:.2}", (times[5]+times[6])/2.0);
        }
    }
}
"""
with tempfile.TemporaryDirectory(prefix="architecture-probes-") as tmp:
    source = Path(tmp) / "main.rs"
    source.write_text(baseline + "\n" + bench, encoding="utf-8")
    output = Path(tmp) / ("probe.exe" if os.name == "nt" else "probe")
    subprocess.run(["rustc", "--edition=2024", "-O", "-C", "lto=thin", "-C", "codegen-units=1",
                    "--extern", f"accel={rlib}",
                    str(source), "-o", str(output)], cwd=ROOT, check=True)
    subprocess.run([str(output)], cwd=ROOT, check=True)
