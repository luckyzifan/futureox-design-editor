"""Use Cargo's default crates.io provider in disposable hosted quality checks."""
import os
from pathlib import Path

if (os.getenv("GITHUB_ACTIONS"), os.getenv("RUNNER_ENVIRONMENT")) != (
    "true", "github-hosted"
) or os.getenv("RUNNER_OS") not in ("Linux", "Windows", "macOS"):
    raise SystemExit("Expected a GitHub-hosted Linux, Windows, or macOS runner")

config = Path(".cargo/config.toml")
if config.is_symlink() or not config.is_file():
    raise SystemExit("Expected a regular Cargo configuration")
original = config.read_bytes()
mirror = b'[source.crates-io]\nreplace-with = "rsproxy-sparse"\n\n'
# Windows checkouts can use CRLF. Leave all remaining bytes intact.
if original.startswith(mirror.replace(b"\n", b"\r\n")):
    mirror = mirror.replace(b"\n", b"\r\n")
if not original.startswith(mirror):
    raise SystemExit("Review the changed Cargo registry configuration")
# Keep linker, toolchain and target settings, named registries and checksums.
config.write_bytes(original[len(mirror):])
