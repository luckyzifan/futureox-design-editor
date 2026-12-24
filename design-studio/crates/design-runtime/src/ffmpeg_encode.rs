//! Spawn a caller-supplied FFmpeg executable to mux a PNG sequence.
//!
//! This is native-only. WASM cannot start a process. The desktop host resolves
//! the bundled binary and passes that path in; this module does not search
//! `PATH` and does not accept a shell command.
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant},
};

pub const MAX_FPS: u32 = 60;
pub fn max_frames() -> u32 { super::capacity::ffmpeg_frame_limit() }
pub fn max_frame_bytes() -> u64 { super::capacity::ffmpeg_frame_bytes_limit() }
pub fn max_output_bytes() -> u64 { super::capacity::ffmpeg_output_bytes_limit() }
/// 600 s stereo 48 kHz 16-bit PCM WAV plus header slack, matching the
/// `mixMotionAudio` duration bound and `MAX_MIXED_AUDIO_BYTES` in the desktop
/// `ffmpeg-encode.mjs` host wrapper.
pub const MAX_MIXED_AUDIO_BYTES: u64 = 600 * 48_000 * 4 + 1024;
const MAX_TIMEOUT: Duration = Duration::from_secs(180);

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum VideoContainer {
    Mp4,
    Webm,
}

impl VideoContainer {
    pub fn extension(self) -> &'static str {
        match self {
            VideoContainer::Mp4 => "mp4",
            VideoContainer::Webm => "webm",
        }
    }
}

/// One encode. Paths are absolute filesystem paths chosen by the trusted host.
#[derive(Clone, Copy)]
pub struct EncodePngSequence<'a> {
    pub ffmpeg: &'a Path,
    pub frames_dir: &'a Path,
    pub output: &'a Path,
    pub container: VideoContainer,
    pub fps: u32,
    pub frame_count: u32,
    pub timeout: Duration,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EncodeReceipt {
    pub bytes: u64,
    pub container: VideoContainer,
}

#[cfg(test)]
fn encode_png_sequence(
    request: &EncodePngSequence<'_>,
    cancel: &AtomicBool,
) -> Result<EncodeReceipt, String> {
    encode_png_sequence_with_audio(request, None, cancel)
}

pub fn encode_png_sequence_with_audio(
    request: &EncodePngSequence<'_>,
    audio: Option<&Path>,
    cancel: &AtomicBool,
) -> Result<EncodeReceipt, String> {
    let plan = encode_plan_with_audio(request, audio)?;
    if cancel.load(Ordering::Acquire) {
        return Err("Video encode was cancelled".into());
    }
    let mut command = Command::new(&plan.ffmpeg);
    command
        .args(&plan.args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = command
        .spawn()
        .map_err(|error| format!("could not start ffmpeg: {error}"))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "ffmpeg stderr is unavailable".to_string())?;
    let reader = thread::spawn(move || read_stderr(stderr));
    let started = Instant::now();
    let status = loop {
        if cancel.load(Ordering::Acquire) {
            let _ = child.kill();
            let _ = child.wait();
            let _ = reader.join();
            return Err("Video encode was cancelled".into());
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() > request.timeout => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = reader.join();
                return Err("ffmpeg timed out".into());
            }
            Ok(None) => thread::sleep(Duration::from_millis(40)),
            Err(error) => {
                let _ = child.kill();
                let _ = reader.join();
                return Err(format!("ffmpeg wait failed: {error}"));
            }
        }
    };
    let stderr = reader.join().unwrap_or_default();
    if !status.success() {
        let detail = stderr_text(&stderr);
        return Err(if detail.is_empty() {
            format!("ffmpeg exited {}", status.code().unwrap_or(-1))
        } else {
            format!("ffmpeg exited {}: {detail}", status.code().unwrap_or(-1))
        });
    }
    let meta =
        fs::metadata(&plan.output).map_err(|_| "ffmpeg produced no output file".to_string())?;
    let output_limit = max_output_bytes();
    if !meta.is_file() || meta.len() == 0 || meta.len() > output_limit {
        return Err(format!("encoded video is empty or larger than {} MiB", output_limit / (1024 * 1024)));
    }
    let prefix = read_prefix(&plan.output, 64)?;
    if !output_magic_ok(request.container, &prefix) {
        return Err("ffmpeg output is not the requested container".into());
    }
    Ok(EncodeReceipt {
        bytes: meta.len(),
        container: request.container,
    })
}

/// Fixed argv after the executable (test-visible so a path stays one argument
/// and the codec flags are not a shell string).
#[cfg(test)]
fn encode_plan(request: &EncodePngSequence<'_>) -> Result<EncodePlan, String> {
    encode_plan_with_audio(request, None)
}

fn encode_plan_with_audio(
    request: &EncodePngSequence<'_>,
    audio: Option<&Path>,
) -> Result<EncodePlan, String> {
    if request.timeout < Duration::from_millis(1) || request.timeout > MAX_TIMEOUT {
        return Err("invalid encode timeout".into());
    }
    if request.fps < 1 || request.fps > MAX_FPS {
        return Err("frame rate must be from 1 to 60".into());
    }
    let frame_limit = max_frames();
    if request.frame_count < 1 || request.frame_count > frame_limit {
        return Err(format!("frame count must be from 1 to {frame_limit}"));
    }
    let extension = request.container.extension();
    let output_name = request
        .output
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| "output file name must be UTF-8".to_string())?;
    if output_name.starts_with('-') || !output_name.ends_with(&format!(".{extension}")) {
        return Err(format!("output file must end in .{extension}"));
    }
    let ffmpeg = require_absolute_file(request.ffmpeg, "ffmpeg")?;
    ensure_executable(&ffmpeg)?;
    let frames_dir = require_absolute_dir(request.frames_dir)?;
    for index in 1..=request.frame_count {
        let frame = frame_path(&frames_dir, index);
        let meta = fs::symlink_metadata(&frame).map_err(|_| format!("frame {index} is missing"))?;
        if !meta.file_type().is_file() {
            return Err(format!("frame {index} is not a regular file"));
        }
        if meta.len() < 8 || meta.len() > max_frame_bytes() {
            return Err(format!("frame {index} is outside the PNG size bound"));
        }
        let prefix = read_prefix(&frame, 8)?;
        if prefix.as_slice() != b"\x89PNG\r\n\x1a\n" {
            return Err(format!("frame {index} is not a PNG"));
        }
    }
    let output_parent = request
        .output
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .ok_or_else(|| "output directory is missing".to_string())?;
    let output_parent = require_absolute_dir(output_parent)?;
    let output = output_parent.join(output_name);
    if output.exists() {
        return Err("output already exists".into());
    }
    let pattern = sequence_pattern(&frames_dir)?;
    let output_text = path_text(&output)?;
    let audio = audio
        .map(|path| {
            let path = require_absolute_file(path, "mixed audio")?;
            if path.parent() != Some(output_parent.as_path())
                || path.file_name().and_then(|name| name.to_str()) != Some("mixed.wav")
            {
                return Err("Mixed audio must be a host-staged wave file".into());
            }
            let bytes = fs::metadata(&path)
                .map_err(|_| "Mixed audio is missing")?
                .len();
            if bytes > MAX_MIXED_AUDIO_BYTES {
                return Err("Mixed audio exceeds its byte budget".into());
            }
            let header = read_prefix(&path, 44)?;
            let samples =
                u32::try_from(bytes.saturating_sub(44)).map_err(|_| "Invalid audio length")?;
            if header.len() != 44
                || &header[0..4] != b"RIFF"
                || &header[8..16] != b"WAVEfmt "
                || header[16..36]
                    != [
                        16, 0, 0, 0, 1, 0, 2, 0, 128, 187, 0, 0, 0, 238, 2, 0, 4, 0, 16, 0,
                    ]
                || &header[36..40] != b"data"
                || header[4..8] != (samples + 36).to_le_bytes()
                || header[40..44] != samples.to_le_bytes()
                || samples == 0
                || !samples.is_multiple_of(4)
            {
                return Err("Mixed audio must be canonical stereo PCM wave data".into());
            }
            path_text(&path)
        })
        .transpose()?;
    let mut args = vec![
        "-y".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-framerate".into(),
        request.fps.to_string(),
        "-start_number".into(),
        "1".into(),
        "-i".into(),
        pattern,
    ];
    if let Some(path) = &audio {
        args.extend([
            "-f".into(),
            "wav".into(),
            "-i".into(),
            path.clone(),
            "-map".into(),
            "0:v:0".into(),
            "-map".into(),
            "1:a:0".into(),
        ]);
    }
    args.extend([
        "-frames:v".into(),
        request.frame_count.to_string(),
        "-vf".into(),
        "scale=ceil(iw/2)*2:ceil(ih/2)*2".into(),
    ]);
    match request.container {
        VideoContainer::Mp4 => args.extend([
            "-c:v".into(),
            "libx264".into(),
            "-preset".into(),
            "veryfast".into(),
            "-crf".into(),
            "23".into(),
            "-pix_fmt".into(),
            "yuv420p".into(),
            "-movflags".into(),
            "+faststart".into(),
        ]),
        VideoContainer::Webm => args.extend([
            "-c:v".into(),
            "libvpx-vp9".into(),
            "-deadline".into(),
            "realtime".into(),
            "-cpu-used".into(),
            "6".into(),
            "-b:v".into(),
            "0".into(),
            "-crf".into(),
            "34".into(),
            // WebM carries alpha; yuva420p keeps transparent motion frames.
            "-pix_fmt".into(),
            "yuva420p".into(),
        ]),
    }
    if audio.is_some() {
        args.extend([
            "-c:a".into(),
            match request.container {
                VideoContainer::Mp4 => "aac",
                VideoContainer::Webm => "libopus",
            }
            .into(),
            "-b:a".into(),
            "128k".into(),
            "-shortest".into(),
        ]);
    } else {
        args.push("-an".into());
    }
    args.push(output_text);
    Ok(EncodePlan {
        ffmpeg,
        args,
        output,
    })
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EncodePlan {
    pub ffmpeg: PathBuf,
    pub args: Vec<String>,
    pub output: PathBuf,
}

fn frame_path(dir: &Path, index: u32) -> PathBuf {
    dir.join(format!("frame_{index:06}.png"))
}

fn frame_pattern(dir: &Path) -> PathBuf {
    dir.join("frame_%06d.png")
}

fn sequence_pattern(dir: &Path) -> Result<String, String> {
    path_text(dir)?;
    frame_pattern(dir)
        .to_str()
        .map(str::to_string)
        .ok_or_else(|| "path must be UTF-8".to_string())
}

fn path_text(path: &Path) -> Result<String, String> {
    let text = path
        .to_str()
        .ok_or_else(|| "path must be UTF-8".to_string())?;
    if text.is_empty()
        || text.contains('%')
        || text.contains('\n')
        || text.contains('\r')
        || text.contains('\0')
    {
        return Err("path contains a character ffmpeg would treat specially".into());
    }
    Ok(text.to_string())
}

/// Strip Windows extended-length verbatim prefixes (`\\?\C:\...`, `\\?\UNC\...`)
/// produced by `fs::canonicalize` so FFmpeg receives standard Win32 paths when
/// joining `%06d` image sequence patterns.
pub fn strip_windows_verbatim_str(text: &str) -> String {
    if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{unc}")
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        text.to_string()
    }
}

fn normalize_ffmpeg_path(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    if let Some(text) = path.to_str() {
        return PathBuf::from(strip_windows_verbatim_str(text));
    }
    path
}

fn require_absolute_file(path: &Path, label: &str) -> Result<PathBuf, String> {
    path_text(path)?;
    if !path.is_absolute() {
        return Err(format!("{label} path must be absolute"));
    }
    let canon = normalize_ffmpeg_path(
        fs::canonicalize(path).map_err(|_| format!("{label} is unavailable"))?,
    );
    let meta = fs::symlink_metadata(&canon).map_err(|_| format!("{label} is unavailable"))?;
    if !meta.file_type().is_file() {
        return Err(format!("{label} must be a regular file"));
    }
    path_text(&canon)?;
    Ok(canon)
}

fn require_absolute_dir(path: &Path) -> Result<PathBuf, String> {
    let _ = path_text(path)?;
    if !path.is_absolute() {
        return Err("directory path must be absolute".into());
    }
    let canon = normalize_ffmpeg_path(
        fs::canonicalize(path).map_err(|_| "directory is unavailable".to_string())?,
    );
    if !canon.is_dir() {
        return Err("directory is unavailable".into());
    }
    path_text(&canon)?;
    Ok(canon)
}

fn ensure_executable(path: &Path) -> Result<(), String> {
    let meta = fs::metadata(path).map_err(|_| "ffmpeg is unavailable".to_string())?;
    executable_mode(&meta)
}

#[cfg(unix)]
fn executable_mode(meta: &fs::Metadata) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    if meta.permissions().mode() & 0o111 == 0 {
        return Err("ffmpeg is not executable".into());
    }
    Ok(())
}

#[cfg(not(unix))]
fn executable_mode(_meta: &fs::Metadata) -> Result<(), String> {
    Ok(())
}

fn read_prefix(path: &Path, len: usize) -> Result<Vec<u8>, String> {
    let mut file = fs::File::open(path).map_err(|_| "could not read file".to_string())?;
    let mut buf = vec![0u8; len];
    let n = file
        .read(&mut buf)
        .map_err(|_| "could not read file".to_string())?;
    buf.truncate(n);
    Ok(buf)
}

fn read_stderr(mut stderr: std::process::ChildStderr) -> Vec<u8> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 512];
    loop {
        match stderr.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if buf.len() > 2048 {
                    let drop_count = buf.len() - 1024;
                    buf.drain(..drop_count);
                }
            }
        }
    }
    buf
}

fn stderr_text(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    let trimmed = text.trim();
    if trimmed.chars().count() <= 400 {
        trimmed.to_string()
    } else {
        trimmed.chars().take(400).collect()
    }
}

fn output_magic_ok(container: VideoContainer, bytes: &[u8]) -> bool {
    match container {
        VideoContainer::Mp4 => bytes.windows(4).any(|window| window == b"ftyp"),
        VideoContainer::Webm => {
            bytes.len() >= 4
                && bytes[0] == 0x1a
                && bytes[1] == 0x45
                && bytes[2] == 0xdf
                && bytes[3] == 0xa3
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;

    fn scratch(label: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "fx-ffmpeg-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn write_magic_png(dir: &Path, index: u32) {
        fs::create_dir_all(dir).unwrap();
        fs::write(frame_path(dir, index), b"\x89PNG\r\n\x1a\nnot-a-full-png").unwrap();
    }

    #[cfg(unix)]
    fn write_script(path: &Path, body: &str) {
        fs::write(path, body).unwrap();
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }

    #[test]
    fn rejects_relative_paths_rates_and_extensions() {
        let cancel = AtomicBool::new(false);
        let err = encode_png_sequence(
            &EncodePngSequence {
                ffmpeg: Path::new("ffmpeg"),
                frames_dir: Path::new("/tmp"),
                output: Path::new("/tmp/out.mp4"),
                container: VideoContainer::Mp4,
                fps: 12,
                frame_count: 1,
                timeout: Duration::from_secs(1),
            },
            &cancel,
        )
        .unwrap_err();
        assert!(err.contains("absolute"), "{err}");
        let err = encode_plan(&EncodePngSequence {
            ffmpeg: Path::new("/tmp/ffmpeg"),
            frames_dir: Path::new("/tmp"),
            output: Path::new("/tmp/out.mp4"),
            container: VideoContainer::Mp4,
            fps: 0,
            frame_count: 1,
            timeout: Duration::from_secs(1),
        })
        .unwrap_err();
        assert!(err.contains("frame rate"), "{err}");
        let err = encode_plan(&EncodePngSequence {
            ffmpeg: Path::new("/tmp/ffmpeg"),
            frames_dir: Path::new("/tmp"),
            output: Path::new("/tmp/out.mp4"),
            container: VideoContainer::Webm,
            fps: 12,
            frame_count: 1,
            timeout: Duration::from_secs(1),
        })
        .unwrap_err();
        assert!(err.contains(".webm"), "{err}");
        let err = encode_plan(&EncodePngSequence {
            ffmpeg: Path::new("/tmp/ffmpeg"),
            frames_dir: Path::new("/tmp"),
            output: Path::new("/tmp/out.mp4"),
            container: VideoContainer::Mp4,
            fps: 12,
            frame_count: crate::capacity::ffmpeg_frame_limit() + 1,
            timeout: Duration::from_secs(1),
        })
        .unwrap_err();
        assert!(err.contains("frame count"), "{err}");
    }

    #[cfg(unix)]
    #[test]
    fn spawn_uses_one_argument_per_path_and_checks_the_container() {
        let root = scratch("argv");
        let frames = root.join("frames; echo injected");
        fs::create_dir_all(&frames).unwrap();
        write_magic_png(&frames, 1);
        let ffmpeg = root.join("ffmpeg");
        write_script(
            &ffmpeg,
            r#"#!/bin/sh
out=
for arg in "$@"; do
  out=$arg
done
printf '%s\n' "$@" > "$(dirname "$out")/argv.txt"
case "$out" in
  *.webm)
    printf '\032\105\337\243ok' > "$out"
    ;;
  *.mp4)
    printf '\000\000\000\030ftypisom\000\000\000\000isomavc1' > "$out"
    ;;
  *)
    echo 'unexpected output name' >&2
    exit 2
    ;;
esac
"#,
        );
        let output = root.join("motion.mp4");
        let receipt = encode_png_sequence(
            &EncodePngSequence {
                ffmpeg: &ffmpeg,
                frames_dir: &frames,
                output: &output,
                container: VideoContainer::Mp4,
                fps: 12,
                frame_count: 1,
                timeout: Duration::from_secs(5),
            },
            &AtomicBool::new(false),
        )
        .unwrap();
        assert_eq!(receipt.container, VideoContainer::Mp4);
        assert!(receipt.bytes > 0);
        let argv = fs::read_to_string(root.join("argv.txt")).unwrap();
        let lines: Vec<_> = argv.lines().collect();
        assert!(
            lines.windows(2).any(|pair| pair == ["-c:v", "libx264"]),
            "{argv}"
        );
        assert_eq!(
            lines
                .iter()
                .filter(|line| line.contains("frame_%06d.png"))
                .count(),
            1,
            "{argv}"
        );
        assert!(
            lines
                .iter()
                .any(|line| line.contains("frames; echo injected")),
            "{argv}"
        );
        assert!(
            !lines
                .iter()
                .any(|line| *line == "sh" || line.starts_with("sh ")),
            "{argv}"
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn cancel_and_timeout_stop_the_child() {
        let root = scratch("cancel");
        let frames = root.join("frames");
        write_magic_png(&frames, 1);
        let ffmpeg = root.join("ffmpeg");
        write_script(&ffmpeg, "#!/bin/sh\nexec sleep 30\n");
        let cancel = std::sync::Arc::new(AtomicBool::new(false));
        let flag = std::sync::Arc::clone(&cancel);
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(80));
            flag.store(true, Ordering::Release);
        });
        let err = encode_png_sequence(
            &EncodePngSequence {
                ffmpeg: &ffmpeg,
                frames_dir: &frames,
                output: &root.join("motion.mp4"),
                container: VideoContainer::Mp4,
                fps: 12,
                frame_count: 1,
                timeout: Duration::from_secs(30),
            },
            &cancel,
        )
        .unwrap_err();
        assert!(err.contains("cancelled"), "{err}");
        fs::remove_dir_all(&root).unwrap();

        let root = scratch("timeout");
        let frames = root.join("frames");
        write_magic_png(&frames, 1);
        let ffmpeg = root.join("ffmpeg");
        write_script(&ffmpeg, "#!/bin/sh\nexec sleep 30\n");
        let err = encode_png_sequence(
            &EncodePngSequence {
                ffmpeg: &ffmpeg,
                frames_dir: &frames,
                output: &root.join("motion.webm"),
                container: VideoContainer::Webm,
                fps: 12,
                frame_count: 1,
                timeout: Duration::from_millis(200),
            },
            &AtomicBool::new(false),
        )
        .unwrap_err();
        assert!(err.contains("timed out"), "{err}");
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
    #[test]
    fn vendored_linux_ffmpeg_encodes_mp4_and_webm() {
        let ffmpeg = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../frontend/design-desktop/vendor/ffmpeg/linux-x64/ffmpeg");
        assert!(ffmpeg.is_file(), "linux-x64 ffmpeg must be vendored");
        let root = scratch("vendor");
        let frames = root.join("frames");
        fs::create_dir_all(&frames).unwrap();
        for (index, rgb) in [(1u32, [220u8, 40, 40]), (2, [40, 40, 220])] {
            fs::write(frame_path(&frames, index), solid_png(8, 8, rgb)).unwrap();
        }
        for container in [VideoContainer::Mp4, VideoContainer::Webm] {
            let output = root.join(format!("motion.{}", container.extension()));
            let receipt = encode_png_sequence(
                &EncodePngSequence {
                    ffmpeg: &ffmpeg,
                    frames_dir: &frames,
                    output: &output,
                    container,
                    fps: 12,
                    frame_count: 2,
                    timeout: Duration::from_secs(60),
                },
                &AtomicBool::new(false),
            )
            .unwrap();
            assert_eq!(receipt.container, container);
            assert!(receipt.bytes > 32, "{container:?}");
            let prefix = fs::read(&output).unwrap();
            assert!(output_magic_ok(container, &prefix[..prefix.len().min(64)]));
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
    fn solid_png(width: u32, height: u32, rgb: [u8; 3]) -> Vec<u8> {
        let mut bytes = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut bytes, width, height);
            encoder.set_color(png::ColorType::Rgb);
            encoder.set_depth(png::BitDepth::Eight);
            let mut data = Vec::with_capacity((width * height * 3) as usize);
            for _ in 0..width * height {
                data.extend(rgb);
            }
            encoder
                .write_header()
                .unwrap()
                .write_image_data(&data)
                .unwrap();
        }
        bytes
    }

    #[test]
    fn issue_2031_strips_windows_verbatim_prefixes_before_ffmpeg() {
        assert_eq!(
            strip_windows_verbatim_str(r"\\?\C:\Users\demo\frames"),
            r"C:\Users\demo\frames"
        );
        assert_eq!(
            strip_windows_verbatim_str(r"\\?\UNC\server\share\frames"),
            r"\\server\share\frames"
        );
        assert_eq!(
            strip_windows_verbatim_str("/tmp/futureox/frames"),
            "/tmp/futureox/frames"
        );
    }

    #[cfg(unix)]
    fn write_canonical_mixed_wave(path: &Path, sample_bytes: u32) {
        use std::io::Write;
        let mut header = Vec::with_capacity(44);
        header.extend_from_slice(b"RIFF");
        header.extend_from_slice(&(sample_bytes + 36).to_le_bytes());
        header.extend_from_slice(b"WAVEfmt ");
        header.extend_from_slice(&[
            16, 0, 0, 0, 1, 0, 2, 0, 128, 187, 0, 0, 0, 238, 2, 0, 4, 0, 16, 0,
        ]);
        header.extend_from_slice(b"data");
        header.extend_from_slice(&sample_bytes.to_le_bytes());
        let mut file = fs::File::create(path).unwrap();
        file.write_all(&header).unwrap();
        file.set_len(44 + u64::from(sample_bytes)).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn sidecar_mixed_audio_budget_covers_24s_and_stays_bounded_at_600s() {
        let root = scratch("audio-budget");
        let frames = root.join("frames");
        write_magic_png(&frames, 1);
        let ffmpeg = root.join("ffmpeg");
        write_script(&ffmpeg, "#!/bin/sh\nexit 0\n");
        let output = root.join("motion.mp4");
        let audio = root.join("mixed.wav");
        let request = EncodePngSequence {
            ffmpeg: &ffmpeg,
            frames_dir: &frames,
            output: &output,
            container: VideoContainer::Mp4,
            fps: 12,
            frame_count: 1,
            timeout: Duration::from_secs(5),
        };

        // The 24 s / 12 fps sidecar case is ~4.6 MiB WAV, above the old 4 MiB cap.
        let samples_24s = 24 * 48_000 * 4;
        write_canonical_mixed_wave(&audio, samples_24s);
        assert!(44 + u64::from(samples_24s) > 4 * 1024 * 1024);
        let plan = encode_plan_with_audio(&request, Some(&audio)).unwrap();
        let expected_audio = fs::canonicalize(&audio).unwrap();
        let expected_audio = expected_audio.to_str().unwrap();
        assert!(
            plan.args
                .windows(2)
                .any(|pair| pair == ["-i", expected_audio]),
            "{:?}",
            plan.args
        );

        // The full 600 s stereo 48 kHz 16-bit PCM bound remains accepted.
        let samples_600s = 600 * 48_000 * 4;
        write_canonical_mixed_wave(&audio, samples_600s);
        assert!(encode_plan_with_audio(&request, Some(&audio)).is_ok());

        // Over the documented constant (aligned to 4-byte samples) is rejected.
        let oversized = MAX_MIXED_AUDIO_BYTES - 44 + 4;
        assert!(oversized.is_multiple_of(4) && 44 + oversized > MAX_MIXED_AUDIO_BYTES);
        write_canonical_mixed_wave(&audio, u32::try_from(oversized).unwrap());
        let error = encode_plan_with_audio(&request, Some(&audio)).unwrap_err();
        assert!(error.contains("byte budget"), "{error}");
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn issue_2636_even_dimension_filter_uses_scale_not_black_pad() {
        let root = scratch("scale-filter");
        let frames = root.join("frames");
        fs::create_dir_all(&frames).unwrap();
        write_magic_png(&frames, 1);
        let ffmpeg = root.join("ffmpeg");
        write_script(&ffmpeg, "#!/bin/sh\nexit 0\n");
        let output = root.join("out.mp4");
        let plan = encode_plan(&EncodePngSequence {
            ffmpeg: &ffmpeg,
            frames_dir: &frames,
            output: &output,
            container: VideoContainer::Mp4,
            fps: 24,
            frame_count: 1,
            timeout: Duration::from_secs(5),
        })
        .unwrap();
        assert!(
            plan.args
                .iter()
                .any(|arg| arg == "scale=ceil(iw/2)*2:ceil(ih/2)*2"),
            "expected scale filter without black padding: {:?}",
            plan.args
        );
        assert!(
            !plan.args.iter().any(|arg| arg.contains("pad=")),
            "must not use black pad filter: {:?}",
            plan.args
        );
        fs::remove_dir_all(root).unwrap();
    }
}
