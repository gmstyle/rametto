use std::path::{Path, PathBuf};

use crate::EngineError;

/// Resolves the common Git directory for a repository or linked worktree.
///
/// When `git_dir/commondir` exists, its path is resolved relative to `git_dir`
/// if it is not absolute. Otherwise `git_dir` itself is returned.
#[must_use]
pub fn resolve_common_git_dir(git_dir: &Path) -> PathBuf {
    let commondir_file = git_dir.join("commondir");
    let Ok(raw) = std::fs::read_to_string(commondir_file) else {
        return git_dir.to_path_buf();
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return git_dir.to_path_buf();
    }
    let path = Path::new(trimmed);
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        git_dir.join(path)
    }
}

/// Validates a full commit object id string (SHA-1 or SHA-256 hex).
pub(crate) fn validate_oid(oid: &str) -> Result<(), EngineError> {
    let valid_length = matches!(oid.len(), 40 | 64);
    let valid_chars = oid.bytes().all(|byte| byte.is_ascii_hexdigit());
    if valid_length && valid_chars {
        Ok(())
    } else {
        Err(EngineError::InvalidObjectId(oid.to_owned()))
    }
}

/// Returns the first seven characters of an object id.
pub(crate) fn short_oid(oid: &str) -> String {
    oid.chars().take(7).collect()
}

/// Computes a stable per-file worktree state token from the parsed diff content.
///
/// Both engines produce identical hunks for the same change, so hashing the
/// hunk lines gives the frontend a token that changes when the diff changes.
pub(crate) fn worktree_state_token(
    base: &str,
    side: crate::DiffSide,
    status: crate::FileChangeKind,
    hunks: &[crate::DiffHunk],
) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let mut feed = |bytes: &[u8]| {
        for byte in bytes {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
    };
    feed(side.as_str().as_bytes());
    feed(status.as_str().as_bytes());
    for hunk in hunks {
        feed(hunk.header.as_bytes());
        for line in &hunk.lines {
            feed(line.kind.as_str().as_bytes());
            feed(&line.old_line.unwrap_or_default().to_le_bytes());
            feed(&line.new_line.unwrap_or_default().to_le_bytes());
            feed(line.content.as_bytes());
            feed(&[u8::from(line.no_newline_at_eof)]);
        }
    }
    format!("{base}:{hash:016x}")
}

/// Removes AppImage-internal paths from a colon-separated path list.
///
/// Returns `None` when no host entries remain.
#[must_use]
pub fn strip_appimage_paths(path_list: &str, appdir: Option<&str>) -> Option<String> {
    let appdir_trimmed = appdir
        .map(|value| value.trim_end_matches('/'))
        .filter(|value| !value.is_empty());
    let kept: Vec<&str> = path_list
        .split(':')
        .filter(|entry| !entry.is_empty())
        .filter(|entry| {
            if let Some(dir) = appdir_trimmed
                && (*entry == dir
                    || entry
                        .strip_prefix(dir)
                        .is_some_and(|rest| rest.starts_with('/')))
            {
                return false;
            }
            !entry.contains("/.mount_") && !entry.contains("/appimage_extracted_")
        })
        .collect();
    if kept.is_empty() {
        None
    } else {
        Some(kept.join(":"))
    }
}

/// Sanitizes AppImage-injected loader and GTK environment variables before
/// spawning host executables such as `git`, terminals, editors, or `xdg-open`.
///
/// This is a no-op outside an AppImage runtime (`APPIMAGE` / `APPDIR` unset).
pub fn sanitize_appimage_env(command: &mut std::process::Command) {
    let appimage_set = std::env::var_os("APPIMAGE").is_some();
    let appdir = std::env::var("APPDIR").ok().filter(|v| !v.is_empty());
    if !appimage_set && appdir.is_none() {
        return;
    }

    let orig_ld = std::env::var("APPIMAGE_ORIG_LD_LIBRARY_PATH")
        .ok()
        .or_else(|| std::env::var("ORIG_LD_LIBRARY_PATH").ok());
    if let Some(orig) = orig_ld {
        if orig.is_empty() {
            command.env_remove("LD_LIBRARY_PATH");
        } else {
            command.env("LD_LIBRARY_PATH", orig);
        }
    } else if let Ok(current_ld) = std::env::var("LD_LIBRARY_PATH") {
        match strip_appimage_paths(&current_ld, appdir.as_deref()) {
            Some(cleaned) => {
                command.env("LD_LIBRARY_PATH", cleaned);
            }
            None => {
                command.env_remove("LD_LIBRARY_PATH");
            }
        }
    }

    if let Some(dir) = appdir.as_deref() {
        let dir_trimmed = dir.trim_end_matches('/');
        for var in [
            "LD_PRELOAD",
            "GTK_EXE_PREFIX",
            "GTK_PATH",
            "GTK_DATA_PREFIX",
            "GSETTINGS_SCHEMA_DIR",
            "GIO_MODULE_DIR",
            "GDK_PIXBUF_MODULE_FILE",
            "GDK_PIXBUF_MODULEDIR",
        ] {
            if let Ok(value) = std::env::var(var)
                && value.contains(dir_trimmed)
            {
                command.env_remove(var);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::strip_appimage_paths;

    #[test]
    fn strip_appimage_paths_removes_appdir_and_mount_entries() {
        let input = "/tmp/.mount_RamettAbC/usr/lib:/tmp/appimage_extracted_xyz/usr/lib:/usr/lib/x86_64-linux-gnu:/opt/custom/lib:/opt/appdir:/opt/appdir/usr/lib";
        assert_eq!(
            strip_appimage_paths(input, Some("/opt/appdir")),
            Some("/usr/lib/x86_64-linux-gnu:/opt/custom/lib".to_owned())
        );
    }

    #[test]
    fn strip_appimage_paths_returns_none_when_empty_after_filter() {
        let input = "/tmp/.mount_Ramett/usr/lib:/tmp/appimage_extracted_1/usr/lib";
        assert_eq!(strip_appimage_paths(input, None), None);
        assert_eq!(strip_appimage_paths("", None), None);
    }
}
