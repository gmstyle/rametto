# ADR 0011 — Linux packaging and early smoke tests

- Status: Accepted (M0)
- Date: 2026-12-26

## Context

v0.1 ships deb, rpm and AppImage packages with identifier
`com.gmstyle.rametto`. Packaging problems (vendored libgit2, WebKitGTK runtime
dependencies, icons, AppImage tooling) are cheaper to detect in M0/M1 than at
release time in M3. The app uses native window decorations on Linux/Wayland.

## Decision

- Tauri bundle targets are configured for Linux `deb`, `rpm` and `appimage`;
  product name `Rametto`, identifier `com.gmstyle.rametto`, GPL-3.0-or-later.
- CI gets a Linux bundle smoke job from M0:
  1. install Tauri Linux prerequisites (webkit2gtk-4.1, GTK, librsvg, OpenSSL
     headers, xdo, rpm build tools, dpkg tools, patchelf, Xvfb, D-Bus);
  2. build bundles with `pnpm tauri build` (configured targets);
  3. verify expected artifacts exist;
  4. launch the built binary headlessly under `xvfb-run`/D-Bus for a short
     window and assert it stays alive, catching missing shared libraries or
     immediate WebKitGTK startup crashes.
- Local machines lacking bundle tools may still run all code checks; the
  unavailable local smoke step is reported explicitly. `tauri-driver` /
  WebKitWebDriver end-to-end tests are added once the UI is stable.

## Consequences

- CI runtime increases on the bundle job; it runs in parallel with code checks.
- Linux prerequisites are documented in README.
- Full app interaction is not asserted in M0; the smoke test only validates
  packaging and startup. Functional UI tests begin with M1/M2.

## Alternatives considered

- **Defer packaging to M3**: cheaper early CI, but risks discovering linking or
  bundle dependency issues late; rejected per plan review.
