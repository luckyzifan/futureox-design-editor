# License coverage

## Current project license

Futureox Design is distributed under the [GNU Affero General Public License,
version 3 only](../LICENSE) (`AGPL-3.0-only`). The [project notice](../NOTICE)
specifies the version. The sample notice at the end of the FSF license
illustrates how to apply the license and does not select later versions for
this project.

The combined project includes code previously distributed under MIT.
Keep [LICENSES/MIT.txt](../LICENSES/MIT.txt) with those portions, including
the original copyright notice for Cookieboty and contributors. The transition
does not change earlier grants, transfer copyright or offer the current
combined work under MIT.

## Distribution

- Keep the license, project notice, applicable attribution and warranty
  notices with each distribution. Mark changes and their dates.
- When distributing binaries, provide the matching Corresponding Source
  under section 6, including the necessary build and installation scripts.
  A link to a moving branch alone cannot identify the shipped revision.
- Under section 13, if you modify the program and the modified version
  supports remote interaction over a network, prominently offer those users
  free access to the Corresponding Source of that version over the network.
- Charging for copies or support is allowed. Recipients retain the rights
  granted by the license. No proprietary linking exception is granted here.

## Project metadata

The Rust workspace declares `AGPL-3.0-only`. Its 20 crates inherit that
license. The desktop, client and MCP package manifests use the same SPDX
identifier. This covers the project's own implementation and documentation
except where a separate notice applies.

- `crates/design-foundation`
- `crates/design-native-accel`
- `crates/design-noise`
- `crates/design-geometry`
- `crates/design-color`
- `crates/design-raster`
- `crates/design-runtime`
- `crates/design-formats`
- `crates/design-gpu-packet`
- `crates/design-text`
- `crates/design-model`
- `crates/design-kernel`
- `crates/design-gpu`
- `crates/design-desktop-backend`
- `crates/design-desktop-napi`
- `crates/design-agent`
- `crates/design-mobile-ffi`
- `crates/design-native-napi`
- `crates/splash-glyph`
- `crates/design-display-probe`

## Separate terms

The following crates retain their upstream licenses.

| Path | License field in that file |
| --- | --- |
| `vendor/moxcms/Cargo.toml` | `BSD-3-Clause OR Apache-2.0` |
| `vendor/flo_curves/Cargo.toml` | `Apache-2.0` |
| `vendor/ttf-parser/Cargo.toml` | `MIT OR Apache-2.0` |

Fonts, the Linux FFmpeg executable, fidelity references, and fixture images are
outside the project license. Their notices stay in
[THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) and
[PUBLICATION_ASSET_INVENTORY.md](PUBLICATION_ASSET_INVENTORY.md). This checklist
does not apply the project license to them. The three synthetic I/O images
named by [explicit-grants.json](publication/explicit-grants.json) are a
separate publication record. This coverage script does not scan those images.

The [synthetic color fixtures](../frontend/design-client/public/color-fixtures/PROVENANCE.json)
also retain their recorded MIT and ICC profile terms. These records do not
grant permission to redistribute unrelated assets. See [third-party notices](../THIRD_PARTY_NOTICES.md).

## Verification

```sh
node scripts/check-license-coverage.mjs
node --test scripts/opensource-prep.test.mjs scripts/generate-release-notice-manifest.test.mjs
```

These checks cover metadata and notices. They do not certify copyright
ownership or the completeness of a release's Corresponding Source.
