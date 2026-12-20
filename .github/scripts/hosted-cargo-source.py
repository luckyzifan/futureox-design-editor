"""Use Cargo's default crates.io provider in the hosted Linux checkout."""
import os
from pathlib import Path

if (os.getenv("GITHUB_ACTIONS"), os.getenv("RUNNER_ENVIRONMENT"), os.getenv("RUNNER_OS")) != (
    "true", "github-hosted", "Linux"
):
    raise SystemExit("This script is for GitHub-hosted Linux runners only")

config = Path(".cargo/config.toml")
if config.is_symlink():
    raise SystemExit("Expected a regular Cargo configuration")
original = config.read_bytes()
mirror = b'[source.crates-io]\nreplace-with = "rsproxy-sparse"\n\n'
if not original.startswith(mirror):
    raise SystemExit("Review the changed Cargo registry configuration")
# Only the disposable checkout changes. Keep linker, toolchain and target
# settings, other named registries and all package checksums intact.
config.write_bytes(original[len(mirror):])
