//! Safe, shell-free launchers for opening repositories and files in external
//! desktop applications.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use rametto_core::{EngineError, RawPath, os_string_from_bytes};

const LINUX_TERMINALS: &[&str] = &[
    "x-terminal-emulator",
    "ghostty",
    "kitty",
    "alacritty",
    "wezterm",
    "foot",
    "konsole",
    "gnome-terminal",
    "xfce4-terminal",
    "tilix",
    "ptyxis",
    "kgx",
    "xterm",
];

const LINUX_EDITORS: &[&str] = &[
    "code",
    "codium",
    "cursor",
    "zed",
    "subl",
    "kate",
    "gnome-text-editor",
    "gedit",
];

/// Resolves an optional repository-relative path and guarantees it stays inside
/// the canonical repository root.
///
/// # Errors
///
/// Returns [`EngineError::InvalidPath`] when the repository root or target does
/// not exist or escapes the repository boundary.
pub fn resolve_repo_target(
    repo_root: &Path,
    relative: Option<&RawPath>,
) -> Result<PathBuf, EngineError> {
    let canonical_root = std::fs::canonicalize(repo_root).map_err(|error| {
        EngineError::InvalidPath(format!("repository root unavailable: {error}"))
    })?;
    let Some(relative) = relative else {
        return Ok(canonical_root);
    };
    let joined = canonical_root.join(os_string_from_bytes(relative.as_bytes()));
    let canonical_target = std::fs::canonicalize(&joined)
        .map_err(|error| EngineError::InvalidPath(format!("target path unavailable: {error}")))?;
    if !canonical_target.starts_with(&canonical_root) {
        return Err(EngineError::InvalidPath(
            "target path escapes the repository root".to_owned(),
        ));
    }
    Ok(canonical_target)
}

/// Opens the repository root in the first available terminal emulator.
///
/// # Errors
///
/// Returns [`EngineError::InvalidPath`] if the root is missing or
/// [`EngineError::InvalidOperation`] if no supported terminal can be launched.
pub fn open_in_terminal(repo_root: &Path) -> Result<(), EngineError> {
    let canonical_root = resolve_repo_target(repo_root, None)?;
    if !canonical_root.is_dir() {
        return Err(EngineError::InvalidPath(
            "repository root is not a directory".to_owned(),
        ));
    }
    let env_terminal = std::env::var("TERMINAL")
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    let mut candidates: Vec<&str> = Vec::with_capacity(LINUX_TERMINALS.len() + 1);
    if let Some(ref terminal) = env_terminal {
        candidates.push(terminal.as_str());
    }
    candidates.extend_from_slice(LINUX_TERMINALS);

    for program in candidates {
        match spawn_detached(program, &[], Some(&canonical_root)) {
            Ok(()) => return Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => continue,
        }
    }
    Err(EngineError::InvalidOperation(
        "no supported terminal emulator found".to_owned(),
    ))
}

/// Opens the repository root or a single file inside it in an external editor.
///
/// # Errors
///
/// Returns [`EngineError::InvalidPath`] when the target escapes or does not
/// exist, or [`EngineError::InvalidOperation`] if no editor can be launched.
pub fn open_in_editor(repo_root: &Path, relative: Option<&RawPath>) -> Result<(), EngineError> {
    let target = resolve_repo_target(repo_root, relative)?;
    let env_editor = std::env::var("RAMETTO_EDITOR")
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    let mut candidates: Vec<&str> = Vec::with_capacity(LINUX_EDITORS.len() + 2);
    if let Some(ref editor) = env_editor {
        candidates.push(editor.as_str());
    }
    candidates.extend_from_slice(LINUX_EDITORS);
    candidates.push("xdg-open");

    for program in candidates {
        match spawn_detached(program, &[target.as_os_str()], None) {
            Ok(()) => return Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => continue,
        }
    }
    Err(EngineError::InvalidOperation(
        "no supported editor found".to_owned(),
    ))
}

/// Reveals the repository root or a file's parent directory in the system file
/// manager via `xdg-open`.
///
/// # Errors
///
/// Returns [`EngineError::InvalidPath`] when the target escapes or does not
/// exist, or [`EngineError::InvalidOperation`] if the file manager cannot start.
pub fn reveal_in_file_manager(
    repo_root: &Path,
    relative: Option<&RawPath>,
) -> Result<(), EngineError> {
    let canonical_root = resolve_repo_target(repo_root, None)?;
    let target = resolve_repo_target(repo_root, relative)?;
    let dir = if target.is_dir() {
        target
    } else {
        target
            .parent()
            .map_or(canonical_root, std::path::Path::to_path_buf)
    };
    spawn_detached("xdg-open", &[dir.as_os_str()], None).map_err(|error| {
        EngineError::InvalidOperation(format!("unable to open file manager: {error}"))
    })
}

/// Opens an external `https://` URL in the system default browser via `xdg-open`.
///
/// # Errors
///
/// Returns [`EngineError::InvalidRemoteUrl`] when the URL is not a valid
/// `https://` URL or contains whitespace/control characters, or
/// [`EngineError::InvalidOperation`] if the browser launcher cannot start.
pub fn open_external_url(url: &str) -> Result<(), EngineError> {
    let valid_host = url
        .strip_prefix("https://")
        .is_some_and(|rest| !rest.is_empty() && !rest.starts_with('/'));
    if !valid_host || url.chars().any(|ch| ch.is_whitespace() || ch.is_control()) {
        return Err(EngineError::InvalidRemoteUrl(url.to_owned()));
    }
    spawn_detached("xdg-open", &[std::ffi::OsStr::new(url)], None)
        .map_err(|error| EngineError::InvalidOperation(format!("unable to open URL: {error}")))
}

fn spawn_detached(
    program: &str,
    args: &[&std::ffi::OsStr],
    cwd: Option<&Path>,
) -> std::io::Result<()> {
    let mut command = Command::new(program);
    rametto_core::sanitize_appimage_env(&mut command);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some(dir) = cwd {
        command.current_dir(dir);
    }
    command.spawn().map(|_| ())
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn resolve_repo_target_accepts_inside_and_rejects_traversal() {
        let dir = tempfile::tempdir().unwrap();
        let outside_dir = tempfile::tempdir().unwrap();
        let repo = dir.path();
        let nested = repo.join("src");
        std::fs::create_dir_all(&nested).unwrap();
        let file = nested.join("main.rs");
        std::fs::write(&file, "fn main() {}\n").unwrap();

        let outside_file = outside_dir.path().join("secret.txt");
        std::fs::write(&outside_file, "secret").unwrap();

        let resolved_root = resolve_repo_target(repo, None).expect("repo root");
        assert_eq!(resolved_root, std::fs::canonicalize(repo).unwrap());

        let ok_file = resolve_repo_target(repo, Some(&RawPath::from_bytes(b"src/main.rs")))
            .expect("inside file");
        assert_eq!(ok_file, std::fs::canonicalize(&file).unwrap());

        let traversal = format!(
            "../{}/secret.txt",
            outside_dir.path().file_name().unwrap().to_string_lossy()
        );
        let err = resolve_repo_target(repo, Some(&RawPath::from_bytes(traversal.as_bytes())))
            .expect_err("must reject traversal");
        assert!(matches!(err, EngineError::InvalidPath(_)));
    }

    #[test]
    fn open_external_url_rejects_invalid_schemes_and_whitespace() {
        for bad in [
            "",
            "http://example.com",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "https://",
            "https:///path",
            "https://example.com/a b",
            "https://example.com\n",
        ] {
            let err = open_external_url(bad).expect_err("must reject invalid URL");
            assert!(
                matches!(err, EngineError::InvalidRemoteUrl(_)),
                "expected InvalidRemoteUrl for {bad:?}, got {err:?}"
            );
        }
    }
}
