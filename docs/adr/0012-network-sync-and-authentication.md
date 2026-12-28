# ADR 0012 — Network synchronization and authentication

- Status: Accepted (M4)
- Date: 2026-12-28

## Context

Rametto M4 adds remotes management, upstream tracking, ahead/behind counts,
`fetch`, `pull`, `push` (including `--set-upstream` and `--force-with-lease`),
live progress reporting, cancellation and classified sync errors.

Vendored `libgit2` in Rametto is intentionally built without OpenSSL/libssh2
network transports (ADR 0003). Reimplementing SSH configuration (`~/.ssh/config`,
`ProxyJump`), OS credential helpers, `insteadOf` URL rewrites and askpass
integration inside `libgit2` would bloat the bundle and diverge from the user's
system Git behavior.

## Decision

- **Network transport**: `fetch`, `pull` and `push` run exclusively through
  `GitCliEngine`. `Git2Engine` continues to declare `supports_network: false`
  and returns `EngineError::Unsupported` for network sync operations.
- **Local sync metadata**: remotes CRUD (`remotes`, `add_remote`,
  `rename_remote`, `remove_remote`, `set_remote_url`), `set_upstream` and
  `repository_state().tracking` (upstream, remote, ahead/behind) are implemented
  in both `Git2Engine` and `GitCliEngine` and verified by contract tests for
  equivalent behavior.
- **Authentication & security**:
  - No passwords, tokens or SSH passphrases are stored in `settings.json` or
    `session.json`.
  - Git CLI is spawned with `stdin(Stdio::null())`, `LC_ALL=C`,
    `GIT_TERMINAL_PROMPT=0` and `GIT_PAGER=cat` so commands never hang waiting
    for terminal input, while inheriting `SSH_AUTH_SOCK`, `GIT_ASKPASS`,
    `SSH_ASKPASS`, `DISPLAY`, `WAYLAND_DISPLAY` and `HOME` so SSH agent,
    credential helpers and askpass GUIs work natively.
  - Credentials embedded in remote URLs (`scheme://user:pass@host`) are redacted
    to `scheme://***@host` before crossing IPC or appearing in diagnostics.
- **Progress and cancellation**:
  - Long-running sync commands (`fetch_remote`, `pull_branch`, `push_branch`)
    stream typed `SyncProgressDto` events over a top-level
    `tauri::ipc::Channel<SyncProgressDto>` parameter.
  - Each active sync operation is registered in the Tauri shell job registry
    under an opaque `jobId` (sent in the initial `Starting` progress event) and
    can be stopped cooperatively via `cancel_job(job_id)`.
  - Active jobs for a repository are cancelled automatically when the
    repository is closed.

## Consequences

- Network sync matches the user's system Git config, SSH agent and credential
  helpers with zero extra C TLS/SSH dependencies in the Linux bundles.
- When Git CLI is unavailable or below the minimum version (2.23.0), local
  browsing, local writes and remotes metadata management continue to work via
  `git2`, while network sync reports `unsupported_operation` /
  `git_cli_unavailable`.
- Sync errors are classified into stable codes (`authentication_failed`,
  `network_error`, `non_fast_forward`, `no_upstream`, `checkout_conflict`,
  `cancelled`) and localized in the frontend.

## Alternatives considered

- **Enable libgit2 HTTPS/SSH transports**: increases native build complexity,
  bundle size and diverges from `~/.ssh/config` and `credential.helper`.
- **Store credentials in Rametto settings**: rejected for security reasons.
