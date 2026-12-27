# ADR 0003 — libgit2 linking strategy

- Status: Accepted (M0)
- Date: 2026-12-26

## Context

The app is distributed as Linux bundles (deb, rpm, AppImage) and later Windows.
Depending on a system `libgit2` would make behavior and availability vary by
distribution, complicate AppImage bundling, and risk ABI/version skew with the
`git2` crate. Features not needed in v0.1 (fetch/push over HTTPS/SSH) should not
force TLS/SSH runtime dependencies into the base bundle.

## Decision

- Use the `git2` crate with `default-features = false` and
  `features = ["vendored-libgit2"]`. libgit2 is compiled from source and
  statically linked into the Rametto binary.
- Network features (`https`, `ssh`) are intentionally not enabled in v0.1
  (remotes are out of scope). When synchronization arrives in M4, enable the
  required `git2` features and `vendored-openssl` so bundles remain
  reproducible and do not depend on system OpenSSL.
- The build requires a C toolchain and CMake; CI installs them explicitly.
- No system `libgit2` package is required at runtime. We do not use
  `pkg-config` discovery for libgit2.

## Consequences

- Longer cold builds and larger binaries, mitigated by Cargo caching and release
  profile settings; bundles are self-contained and deterministic across distros.
- Security updates to libgit2 require a Rametto release; dependency updates are
  part of normal maintenance.
- Vendored OpenSSL will increase M4 build time and binary size when enabled;
  this is accepted for reproducible Linux bundles.

## Alternatives considered

- **System libgit2**: smaller builds, but unavailable/unmatched versions across
  distros and fragile AppImage packaging.
- **Dynamic bundled libgit2**: solves distro mismatch but adds RPATH/runtime
  loading complexity without clear benefit for a single desktop app.
