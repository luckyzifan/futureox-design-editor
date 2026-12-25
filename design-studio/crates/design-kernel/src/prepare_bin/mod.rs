//! Bounded NDJSON requests and binary framed preparation replies.

use crate::preparation::Preparation;
use futureox_design_runtime::document_transport as transport;
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::{self, BufRead, Write};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
    mpsc,
};
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    id: u32,
    lane: String,
    method: String,
    args: Vec<Value>,
    #[serde(rename = "sourceBitmaps", default)]
    source_bitmaps: Option<crate::source_bitmap_pixels::Directory>,
}
struct PackedPose {
    bytes: Vec<u8>,
    // Compressed boundary. Each block expands to its half of the original packet.
    split: Option<usize>,
}

#[cfg(target_os = "macos")]
fn compress_pose_block(bytes: &[u8], destination: &mut [u8]) -> Option<usize> {
    futureox_design_native_accel::macos_lz4raw_compress(bytes, destination)
}

#[cfg(not(target_os = "macos"))]
fn compress_pose_block(bytes: &[u8], destination: &mut [u8]) -> Option<usize> {
    // `compress_into` refuses the write unless the destination can hold the
    // worst case, about 110% of the input. The pose scratch is only 75%, so
    // that call never stored a compressible packet and the raw multi-megabyte
    // body crossed the host. Compress into the library's own buffer, then
    // keep the block only when it fits the existing 75% gate.
    let compressed = lz4_flex::block::compress(bytes);
    if compressed.is_empty() || compressed.len() >= destination.len() {
        return None;
    }
    destination[..compressed.len()].copy_from_slice(&compressed);
    Some(compressed.len())
}

fn pack_two_pose_blocks(
    bytes: &[u8],
    destination: &mut [u8],
    parallel: bool,
) -> Option<(usize, usize)> {
    let (first, second) = bytes.split_at(bytes.len() / 2);
    let boundary = first.len() * 3 / 4;
    let (left, right) = destination.split_at_mut(boundary);
    let mut first_out = None;
    let mut second_out = None;
    let jobs: Vec<(&[u8], &mut [u8], &mut Option<usize>)> = vec![
        (first, left, &mut first_out),
        (second, right, &mut second_out),
    ];
    crate::scanline_parallel::run_bands(jobs, parallel, |_, (src, dst, out), _| {
        *out = compress_pose_block(src, dst);
        Ok::<(), ()>(())
    })
    .ok()?;
    let (first_len, second_len) = (first_out?, second_out?);
    destination.copy_within(boundary..boundary + second_len, first_len);
    Some((first_len, first_len + second_len))
}

fn pack_pose_packet(bytes: &[u8], two_blocks: bool, scratch: &mut Vec<u8>) -> Option<PackedPose> {
    let cap = bytes.len() * 3 / 4;
    if cap == 0 {
        return None;
    }
    scratch.resize(cap, 0);
    // Measured two-block crossover: one block wins below ~512 KiB, while
    // two blocks win 1.2-1.9x from 512 KiB through 32 MiB on >=4-core hosts.
    if two_blocks
        && bytes.len() >= 512 * 1024
        && std::thread::available_parallelism().is_ok_and(|cores| cores.get() >= 4)
    {
        let packed = {
            // Both blocks still pack when the host budget is unavailable; the
            // work just stays on this thread and produces identical bytes.
            let budget = crate::compute_budget::global().enter(2);
            pack_two_pose_blocks(bytes, scratch, budget.workers() > 1)
        };
        if let Some((split, size)) = packed {
            return Some(PackedPose {
                bytes: scratch[..size].to_vec(),
                split: Some(split),
            });
        }
    }
    let size = compress_pose_block(bytes, scratch)?;
    Some(PackedPose {
        bytes: scratch[..size].to_vec(),
        split: None,
    })
}

#[cfg(test)]
mod pose_block_tests {
    #[test]
    fn two_block_pose_packet_round_trips_and_keeps_valid_split() {
        let bytes: Vec<u8> = (0..2 * 1024 * 1024).map(|i| ((i * 31 + 7) % 251) as u8).collect();
        let mut scratch = Vec::new();
        let packed = super::pack_pose_packet(&bytes, true, &mut scratch).expect("packed pose");
        let split = packed.split.expect("two blocks requested above 512 KiB");
        assert!(split > 0 && split < packed.bytes.len() && packed.bytes.len() < bytes.len());
        let half = bytes.len() / 2;
        let mut left = vec![0u8; half];
        let mut right = vec![0u8; bytes.len() - half];
        assert_eq!(lz4_flex::block::decompress_into(&packed.bytes[..split], &mut left).unwrap(), half);
        assert_eq!(lz4_flex::block::decompress_into(&packed.bytes[split..], &mut right).unwrap(), right.len());
        assert_eq!(left, bytes[..half]);
        assert_eq!(right, bytes[half..]);
    }

    #[test]
    fn linux_pose_block_round_trips_a_repetitive_block_under_the_size_gate() {
        let bytes = vec![7u8; 2 * 1024 * 1024];
        let mut destination = vec![0u8; bytes.len() * 3 / 4];
        let size =
            super::compress_pose_block(&bytes, &mut destination).expect("compressible pose block");
        assert!(size * 4 < bytes.len(), "wire {size}");
        let mut restored = vec![0u8; bytes.len()];
        let written =
            lz4_flex::block::decompress_into(&destination[..size], &mut restored).expect("lz4");
        assert_eq!(written, bytes.len());
        assert_eq!(restored, bytes);
    }

    #[test]
    fn two_block_pose_packing_matches_inline_bytes_and_round_trips() {
        let mut bytes = vec![0u8; 8 * 1024 * 1024];
        for (index, byte) in bytes.iter_mut().enumerate() {
            *byte = ((index / 4096) % 17) as u8;
        }
        let mut parallel_destination = vec![0u8; bytes.len() * 3 / 4];
        let mut inline_destination = vec![0u8; bytes.len() * 3 / 4];
        let parallel = super::pack_two_pose_blocks(&bytes, &mut parallel_destination, true)
            .expect("parallel two-block pack");
        let inline = super::pack_two_pose_blocks(&bytes, &mut inline_destination, false)
            .expect("inline two-block pack");
        assert_eq!(parallel, inline);
        assert_eq!(
            parallel_destination[..parallel.1],
            inline_destination[..inline.1]
        );

        let (first, second) = bytes.split_at(bytes.len() / 2);
        let mut restored = vec![0u8; first.len()];
        assert_eq!(
            lz4_flex::block::decompress_into(&parallel_destination[..parallel.0], &mut restored)
                .unwrap(),
            first.len()
        );
        assert_eq!(restored, first);
        assert_eq!(
            lz4_flex::block::decompress_into(
                &parallel_destination[parallel.0..parallel.1],
                &mut restored
            )
            .unwrap(),
            second.len()
        );
        assert_eq!(restored, second);

        let mut scratch = Vec::new();
        let packet = super::pack_pose_packet(&bytes, true, &mut scratch).expect("pose packet");
        if std::thread::available_parallelism().is_ok_and(|cores| cores.get() >= 4) {
            assert_eq!(packet.split, Some(parallel.0));
            assert_eq!(packet.bytes, parallel_destination[..parallel.1]);
        } else {
            assert_eq!(packet.split, None);
            let mut whole = vec![0u8; bytes.len()];
            assert_eq!(
                lz4_flex::block::decompress_into(&packet.bytes, &mut whole).unwrap(),
                bytes.len()
            );
            assert_eq!(whole, bytes);
        }
    }
}

pub fn main_with_args(
    mut args: impl Iterator<Item = String>,
) -> Result<(), Box<dyn std::error::Error>> {
    if args.next().as_deref() != Some("--font") {
        return Err("--font required".into());
    }
    let font = std::fs::read(args.next().ok_or("font path required")?)?;
    if args.next().is_some() {
        return Err("Unexpected argument".into());
    }
    let detailed_diagnostics = std::env::var("CORE_RENDER_DIAGNOSTICS").as_deref() == Ok("detail");
    let mut session = Preparation::new(&font)?;
    session.enable_local_sketch_ui();
    session.enable_local_source_fonts();
    if let Ok(spec) = std::env::var("FUTUREOX_FONT_FALLBACKS") {
        session.install_platform_fallbacks_json(&spec);
    }
    // The bounded reader remains available while Rust computes. A stateless
    // packet and an in-flight CPU frame can be cancelled; ordered edits and
    // exact exports cannot. A cancelled frame keeps tiles it already committed.
    let in_flight: Arc<std::sync::Mutex<std::collections::HashMap<u32, Arc<AtomicBool>>>> =
        Arc::new(std::sync::Mutex::new(std::collections::HashMap::new()));
    let reader_in_flight = Arc::clone(&in_flight);
    // The host sends one active request at a time. Keep native lookahead bounded
    // to one decoded payload; the registry also covers the active request.
    let (sender, receiver) = mpsc::sync_channel::<Result<(Request, Arc<AtomicBool>), String>>(1);
    std::thread::spawn(move || {
        let run = || -> Result<(), String> {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Cancel {
                cancel: u32,
            }
            let stdin = io::stdin();
            let mut input = stdin.lock();
            let mut assembler = transport::Assembler::default();
            loop {
                let mut frame = Vec::new();
                let n = std::io::Read::take(&mut input, 68 * 1024 * 1024 + 1)
                    .read_until(b'\n', &mut frame)
                    .map_err(|e| e.to_string())?;
                if n == 0 {
                    return if assembler.incomplete() {
                        Err("Incomplete preparation transfer".into())
                    } else {
                        Ok(())
                    };
                }
                if n > 68 * 1024 * 1024 || frame.last() != Some(&b'\n') {
                    return Err("Invalid preparation frame size".into());
                }
                if frame.len() <= 64 {
                    if let Ok(cancel) = serde_json::from_slice::<Cancel>(&frame) {
                        if let Some(flag) = reader_in_flight
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .get(&cancel.cancel)
                        {
                            flag.store(true, Ordering::Release);
                        }
                        continue;
                    }
                }
                let Some(frame) = assembler
                    .accept(frame, transport::transfer_byte_limit())
                    .map_err(|e| e.to_string())?
                else {
                    continue;
                };
                let request: Request =
                    crate::scene_store::parse_json_slice(&frame).map_err(|e| e.to_string())?;
                if request.id == 0 || request.args.len() > 3 {
                    return Err("Invalid preparation request".into());
                }
                let flag = Arc::new(AtomicBool::new(false));
                if matches!(
                    request.method.as_str(),
                    "compile_gpu_packet" | "render_cpu_frame"
                ) {
                    reader_in_flight
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .insert(request.id, flag.clone());
                }
                if sender.send(Ok((request, flag))).is_err() {
                    return Ok(());
                }
            }
        };
        if let Err(error) = run() {
            let _ = sender.send(Err(error));
        }
    });
    let stdout = io::stdout();
    let mut output = stdout.lock();
    let mut pose_scratch = Vec::new();
    for incoming in receiver {
        let (request, cancelled) = incoming?;
        // Native preparation requests are host foreground work; speculative
        // background fan-out yields while one is in flight.
        let _foreground = crate::compute_budget::foreground_scope();
        let probe = Arc::clone(&cancelled);
        let (mut metadata, mut bytes) = match crate::render_cancellation::with_probe(
            move || probe.load(Ordering::Acquire),
            || match request.source_bitmaps {
                Some(grant) => session.render_with_bitmaps(
                    &request.lane,
                    &request.method,
                    &request.args,
                    grant,
                ),
                None => session.request(&request.lane, &request.method, &request.args),
            },
        ) {
            Ok(reply) => (reply.metadata, reply.bytes),
            Err(error) => (json!({"error":error}), Vec::new()),
        };
        in_flight
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&request.id);
        let pack = metadata
            .as_object_mut()
            .and_then(|fields| fields.remove("packPose"))
            .and_then(|value| value.as_bool())
            == Some(true);
        let mut native_packed = false;
        if pack
            && !cancelled.load(Ordering::Acquire)
            && (262_144..=33_554_432).contains(&bytes.len())
        {
            let encoding = metadata["compileStats"]["nativeEncodeMs"].as_f64();
            let start = encoding.map(|_| std::time::Instant::now());
            // Older consumers omit this argument and keep one raw block.
            let two_blocks = request.args.get(1).and_then(Value::as_u64) == Some(2);
            if let Some(packed) = pack_pose_packet(&bytes, two_blocks, &mut pose_scratch) {
                metadata["unpackedPoseBytes"] = json!(bytes.len());
                if let Some(split) = packed.split {
                    metadata["packedPoseSplit"] = json!(split);
                }
                bytes = packed.bytes;
                native_packed = true;
            }
            if pose_scratch.capacity() > 8 * 1024 * 1024 {
                pose_scratch.shrink_to(8 * 1024 * 1024);
            }
            if let (Some(encoding), Some(start)) = (encoding, start) {
                metadata["compileStats"]["nativeEncodeMs"] =
                    json!(encoding + start.elapsed().as_secs_f64() * 1000.0);
            }
        }
        // Canvas pan and any other compile that did not take the native pose
        // envelope still ships a raw FGSC. Keep an FGSZ envelope when that
        // shrinks a multi-megabyte body. Inflation restores those bytes.
        if !native_packed
            && request.method == "compile_gpu_packet"
            && !cancelled.load(Ordering::Acquire)
            && bytes.starts_with(b"FGSC")
            && bytes.len() >= 1024 * 1024
        {
            let encoding = metadata["compileStats"]["nativeEncodeMs"].as_f64();
            let start = encoding.map(|_| std::time::Instant::now());
            match crate::gpu::compact_large_scene_packet(std::mem::take(&mut bytes)) {
                Ok(next) => bytes = next,
                Err(error) => {
                    metadata = json!({"error": error});
                    bytes.clear();
                }
            }
            if let (Some(encoding), Some(start)) = (encoding, start) {
                if metadata.get("error").is_none() {
                    metadata["compileStats"]["nativeEncodeMs"] =
                        json!(encoding + start.elapsed().as_secs_f64() * 1000.0);
                }
            }
        }
        if request.method == "compile_gpu_packet" && cancelled.load(Ordering::Acquire) {
            // The canceled consumer never acknowledges this reply. Complete
            // the physical job without sending the abandoned geometry body.
            metadata = json!({"error":crate::error_codes::PREVIEW_CANCELLED});
            bytes.clear();
        }
        if detailed_diagnostics
            && request.lane == "interaction"
            && request.method == "compile_gpu_packet"
            && let Some(stats) = metadata
                .get_mut("compileStats")
                .and_then(Value::as_object_mut)
        {
            // Count the FPR1 payload after any native transport packing.
            stats.insert("nativeWireBytes".into(), json!(bytes.len()));
        }
        metadata["id"] = json!(request.id);
        let metadata = serde_json::to_vec(&metadata)?;
        output.write_all(b"FPR1")?;
        output.write_all(&u32::try_from(metadata.len())?.to_le_bytes())?;
        output.write_all(&u32::try_from(bytes.len())?.to_le_bytes())?;
        output.write_all(&metadata)?;
        output.write_all(&bytes)?;
        output.flush()?;
    }
    Ok(())
}
