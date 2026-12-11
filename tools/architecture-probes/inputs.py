"""Inspect build inputs and integration test routing without changing the checkout."""
import json
from pathlib import Path
import re
import runpy
import subprocess
import tempfile
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[2]
metadata = json.loads(subprocess.check_output([
    "cargo", "metadata", "--locked", "--offline", "--no-deps", "--format-version", "1",
    "--manifest-path", "design-studio/Cargo.toml",
], cwd=ROOT))
kernel = next(p for p in metadata["packages"] if p["name"] == "futureox-design-kernel")
targets = [Path(t["src_path"]) for t in kernel["targets"] if "test" in t["kind"]]
test_dir = ROOT / "design-studio/crates/design-kernel/tests"
modules = [test_dir / name for path in targets if path.name.startswith("suite_")
           for name in re.findall(r'#\[path = "([^"]+)"\]', path.read_text(encoding="utf-8"))]
listed = targets + modules
print("members", len(metadata["workspace_members"]), "test targets", len(targets),
      "suite modules", len(modules), "duplicate routes", len(listed) - len(set(listed)),
      "unrouted top-level files", len(set(test_dir.glob("*.rs")) - set(listed)))

args = SimpleNamespace(profile="desktop-dev", simd=True, wasm_opt=False, keep_names=False)
fingerprint = runpy.run_path(str(ROOT / "design-studio/scripts/build-web.py"))["kernel_input_fingerprint"]
# The fingerprint function accepts a test root. Never modify a build input in place.
inputs = [
    "frontend/design-desktop/src/preparation-methods-v1.ts",
    "frontend/design-desktop/assets/branding/futureox-desgin-32.png",
    "design-studio/crates/design-kernel/src/lib.rs",
    "design-studio/crates/design-raster/src/raster.rs",
]
with tempfile.TemporaryDirectory(prefix="architecture-inputs-") as tmp:
    root = Path(tmp)
    for name in inputs:
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes((ROOT / name).read_bytes())
    before = fingerprint(args, root)
    for name in inputs:
        path = root / name
        data = path.read_bytes()
        path.write_bytes(data + b"\n")
        print(path.name, "fingerprint changed", before != fingerprint(args, root))
        path.write_bytes(data)
