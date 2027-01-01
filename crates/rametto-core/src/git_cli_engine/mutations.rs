use super::*;

impl GitCliEngine {
    pub(super) fn stage_path_impl(
        &self,
        repository: &Path,
        path: &RawPath,
        old_path: Option<&RawPath>,
    ) -> Result<(), EngineError> {
        let mut args: Vec<OsString> = vec!["add".into(), "-A".into(), "--".into()];
        args.push(path.to_os_string());
        if let Some(old) = old_path {
            args.push(old.to_os_string());
        }
        let output = self.run(repository, &args)?;
        if output.success {
            Ok(())
        } else {
            Err(command_failed(&output))
        }
    }

    pub(super) fn unstage_path_impl(
        &self,
        repository: &Path,
        path: &RawPath,
        old_path: Option<&RawPath>,
    ) -> Result<(), EngineError> {
        let has_head = self.head_commit_oid(repository)?.is_some();
        let mut args: Vec<OsString> = if has_head {
            vec!["reset".into(), "-q".into(), "HEAD".into(), "--".into()]
        } else {
            vec![
                "rm".into(),
                "-q".into(),
                "--cached".into(),
                "--ignore-unmatch".into(),
                "--".into(),
            ]
        };
        args.push(path.to_os_string());
        if let Some(old) = old_path {
            args.push(old.to_os_string());
        }
        let output = self.run(repository, &args)?;
        if output.success {
            Ok(())
        } else {
            Err(command_failed(&output))
        }
    }

    pub(super) fn stage_all_impl(&self, repository: &Path) -> Result<(), EngineError> {
        let status = self.status(repository)?;
        let mut paths: Vec<OsString> = Vec::new();
        for entry in status.entries {
            if entry.conflicted || (entry.unstaged.is_none() && !entry.untracked) {
                continue;
            }
            paths.push(entry.path.to_os_string());
            if let Some(old) = entry.original_path {
                paths.push(old.to_os_string());
            }
        }
        if paths.is_empty() {
            return Ok(());
        }
        let mut args: Vec<OsString> = vec!["add".into(), "--all".into(), "--".into()];
        args.extend(paths);
        let output = self.run(repository, &args)?;
        if output.success {
            Ok(())
        } else {
            Err(command_failed(&output))
        }
    }

    pub(super) fn unstage_all_impl(&self, repository: &Path) -> Result<(), EngineError> {
        let status = self.status(repository)?;
        let mut paths: Vec<OsString> = Vec::new();
        for entry in status.entries {
            if entry.conflicted || entry.staged.is_none() {
                continue;
            }
            paths.push(entry.path.to_os_string());
            if let Some(old) = entry.original_path {
                paths.push(old.to_os_string());
            }
        }
        if paths.is_empty() {
            return Ok(());
        }
        let has_head = self.head_commit_oid(repository)?.is_some();
        let mut args: Vec<OsString> = if has_head {
            vec!["reset".into(), "-q".into(), "HEAD".into(), "--".into()]
        } else {
            vec![
                "rm".into(),
                "-q".into(),
                "--cached".into(),
                "--ignore-unmatch".into(),
                "--".into(),
            ]
        };
        args.extend(paths);
        let output = self.run(repository, &args)?;
        if output.success {
            Ok(())
        } else {
            Err(command_failed(&output))
        }
    }

    pub(super) fn stage_paths_impl(
        &self,
        repository: &Path,
        paths: &[RawPath],
    ) -> Result<(), EngineError> {
        if paths.is_empty() {
            return Ok(());
        }
        let status = self.status(repository)?;
        let mut args: Vec<OsString> = vec!["add".into(), "--all".into(), "--".into()];
        let before = args.len();
        for entry in status.entries {
            if entry.conflicted
                || (entry.unstaged.is_none() && !entry.untracked)
                || !paths.contains(&entry.path)
            {
                continue;
            }
            args.push(entry.path.to_os_string());
            if let Some(old) = entry.original_path {
                args.push(old.to_os_string());
            }
        }
        if args.len() == before {
            return Ok(());
        }
        let output = self.run(repository, &args)?;
        if output.success {
            Ok(())
        } else {
            Err(command_failed(&output))
        }
    }

    pub(super) fn unstage_paths_impl(
        &self,
        repository: &Path,
        paths: &[RawPath],
    ) -> Result<(), EngineError> {
        if paths.is_empty() {
            return Ok(());
        }
        let status = self.status(repository)?;
        let mut target_paths: Vec<OsString> = Vec::new();
        for entry in status.entries {
            if entry.conflicted || entry.staged.is_none() || !paths.contains(&entry.path) {
                continue;
            }
            target_paths.push(entry.path.to_os_string());
            if let Some(old) = entry.original_path {
                target_paths.push(old.to_os_string());
            }
        }
        if target_paths.is_empty() {
            return Ok(());
        }
        let has_head = self.head_commit_oid(repository)?.is_some();
        let mut args: Vec<OsString> = if has_head {
            vec!["reset".into(), "-q".into(), "HEAD".into(), "--".into()]
        } else {
            vec![
                "rm".into(),
                "-q".into(),
                "--cached".into(),
                "--ignore-unmatch".into(),
                "--".into(),
            ]
        };
        args.extend(target_paths);
        let output = self.run(repository, &args)?;
        if output.success {
            Ok(())
        } else {
            Err(command_failed(&output))
        }
    }

    pub(super) fn discard_paths_impl(
        &self,
        repository: &Path,
        paths: &[RawPath],
    ) -> Result<(), EngineError> {
        if paths.is_empty() {
            return Ok(());
        }
        let status = self.status(repository)?;
        let mut untracked = Vec::new();
        let mut tracked = Vec::new();
        for path in paths {
            let Some(entry) = status.entries.iter().find(|entry| entry.path == *path) else {
                return Err(EngineError::InvalidOperation(format!(
                    "{} has no working-tree changes",
                    path.display_lossy()
                )));
            };
            if entry.conflicted || (!entry.untracked && entry.unstaged.is_none()) {
                return Err(EngineError::InvalidOperation(format!(
                    "{} has no unstaged changes to discard",
                    path.display_lossy()
                )));
            }
            if entry.untracked {
                untracked.push(path);
            } else {
                tracked.push(path);
            }
        }
        for path in untracked {
            let full = repository.join(path.to_os_string());
            match std::fs::remove_file(&full) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(EngineError::Io(error)),
            }
        }
        if !tracked.is_empty() {
            let mut args: Vec<OsString> = vec!["checkout".into(), "--".into()];
            for path in tracked {
                args.push(path.to_os_string());
            }
            let output = self.run(repository, &args)?;
            if !output.success {
                return Err(command_failed(&output));
            }
        }
        Ok(())
    }

    pub(super) fn discard_path_impl(
        &self,
        repository: &Path,
        path: &RawPath,
        untracked: bool,
    ) -> Result<(), EngineError> {
        if untracked {
            let full = repository.join(path.to_os_string());
            match std::fs::remove_file(&full) {
                Ok(()) => return Ok(()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
                Err(error) => return Err(EngineError::Io(error)),
            }
        }
        let mut args: Vec<OsString> = vec!["checkout".into(), "--".into()];
        args.push(path.to_os_string());
        let output = self.run(repository, &args)?;
        if output.success {
            Ok(())
        } else {
            Err(command_failed(&output))
        }
    }

    pub(super) fn apply_index_patch_impl(
        &self,
        repository: &Path,
        patch: &[u8],
        path: &RawPath,
        untracked: bool,
    ) -> Result<(), EngineError> {
        if untracked {
            let args: Vec<OsString> = vec![
                "add".into(),
                "--intent-to-add".into(),
                "--".into(),
                path.to_os_string(),
            ];
            let output = self.run(repository, &args)?;
            if !output.success {
                return Err(command_failed(&output));
            }
        }
        let args = ["apply", "--cached", "--recount", "--whitespace=nowarn", "-"];
        let output = self.run_with_input(repository, &args, patch)?;
        if output.success {
            return Ok(());
        }
        let stderr = trim_lossy(&output.stderr);
        let lower = stderr.to_lowercase();
        if lower.contains("does not apply")
            || lower.contains("patch failed")
            || lower.contains("does not match index")
            || lower.contains("already exists")
            || lower.contains("no such file")
        {
            Err(EngineError::StaleDiff(stderr))
        } else {
            Err(command_failed(&output))
        }
    }

    pub(super) fn commit_impl(
        &self,
        repository: &Path,
        request: &CommitRequest,
    ) -> Result<CommitSummary, EngineError> {
        if request.message.trim().is_empty() {
            return Err(EngineError::InvalidOperation(
                "commit message must not be empty".to_owned(),
            ));
        }
        if request.amend && self.head_commit_oid(repository)?.is_none() {
            return Err(EngineError::InvalidOperation(
                "cannot amend an unborn branch".to_owned(),
            ));
        }
        let mut args: Vec<&str> = vec!["commit", "--file", "-"];
        if request.amend {
            args.push("--amend");
        }
        match request.sign {
            Some(true) => args.push("-S"),
            Some(false) => args.push("--no-gpg-sign"),
            None => {}
        }
        let input = if request.message.ends_with('\n') {
            request.message.clone()
        } else {
            format!("{}\n", request.message)
        };
        let output = self.run_with_input(repository, &args, input.as_bytes())?;
        if !output.success {
            let stdout = trim_lossy(&output.stdout);
            let stderr = trim_lossy(&output.stderr);
            let combined = format!("{stderr}\n{stdout}");
            let lower = combined.to_lowercase();
            if lower.contains("nothing to commit")
                || lower.contains("no changes added to commit")
                || lower.contains("nothing added to commit")
            {
                return Err(EngineError::NothingToCommit);
            }
            if lower.contains("please tell me who you are")
                || lower.contains("unable to auto-detect email address")
                || lower.contains("author identity unknown")
                || lower.contains("empty ident name")
            {
                return Err(EngineError::IdentityMissing);
            }
            if lower.contains("gpg failed to sign")
                || lower.contains("failed to sign the data")
                || lower.contains("signing failed")
                || lower.contains("ssh-keygen")
            {
                return Err(EngineError::CommandFailed {
                    code: output.code,
                    stderr: combined.trim().to_owned(),
                });
            }
            if lower.contains("index.lock")
                || lower.contains("could not open")
                || lower.contains("bad revision")
                || lower.contains("cannot amend")
            {
                return Err(EngineError::CommandFailed {
                    code: output.code,
                    stderr: combined.trim().to_owned(),
                });
            }
            if self.has_commit_hooks(repository)? || lower.contains("hook") {
                return Err(EngineError::HookFailed(combined.trim().to_owned()));
            }
            return Err(EngineError::CommandFailed {
                code: output.code,
                stderr: combined.trim().to_owned(),
            });
        }
        let head = self.run(repository, &["rev-parse", "HEAD"])?;
        if !head.success {
            return Err(command_failed(&head));
        }
        let oid = trim_lossy(&head.stdout);
        self.commit_summary(repository, &oid)
    }

    pub(super) fn create_branch_impl(
        &self,
        repository: &Path,
        name: &str,
        target_oid: Option<&str>,
    ) -> Result<(), EngineError> {
        validate_branch_name(name)?;
        if let Some(oid) = target_oid {
            validate_oid(oid)?;
        }
        let mut args: Vec<OsString> = vec!["branch".into(), "--".into(), name.into()];
        if let Some(oid) = target_oid {
            args.push(oid.into());
        }
        let output = self.run(repository, &args)?;
        if output.success {
            Ok(())
        } else {
            Err(map_reference_command_failure(&output, name, false))
        }
    }

    pub(super) fn rename_branch_impl(
        &self,
        repository: &Path,
        old_name: &str,
        new_name: &str,
    ) -> Result<(), EngineError> {
        validate_branch_name(old_name)?;
        validate_branch_name(new_name)?;
        if old_name == new_name {
            return Ok(());
        }
        let args: Vec<OsString> = vec![
            "branch".into(),
            "-m".into(),
            old_name.into(),
            new_name.into(),
        ];
        let output = self.run(repository, &args)?;
        if output.success {
            Ok(())
        } else {
            Err(map_reference_command_failure(&output, new_name, false))
        }
    }

    pub(super) fn delete_branch_impl(
        &self,
        repository: &Path,
        name: &str,
    ) -> Result<(), EngineError> {
        validate_branch_name(name)?;
        let args: Vec<OsString> = vec!["branch".into(), "-D".into(), "--".into(), name.into()];
        let output = self.run(repository, &args)?;
        if output.success {
            Ok(())
        } else {
            Err(map_reference_command_failure(&output, name, false))
        }
    }

    pub(super) fn checkout_branch_impl(
        &self,
        repository: &Path,
        name: &str,
    ) -> Result<(), EngineError> {
        validate_branch_name(name)?;
        let output = self.run(repository, &["switch", "--no-guess", name])?;
        if output.success {
            Ok(())
        } else {
            Err(map_reference_command_failure(&output, name, true))
        }
    }

    pub(super) fn create_tag_impl(
        &self,
        repository: &Path,
        name: &str,
        target_oid: Option<&str>,
        message: Option<&str>,
    ) -> Result<(), EngineError> {
        validate_tag_name(name)?;
        if let Some(oid) = target_oid {
            validate_oid(oid)?;
        }
        let annotated = message.map(str::trim).filter(|value| !value.is_empty());
        let mut args: Vec<OsString> = vec!["tag".into()];
        if let Some(message) = annotated {
            args.push("-a".into());
            args.push(name.into());
            args.push("-m".into());
            args.push(message.into());
        } else {
            args.push(name.into());
        }
        if let Some(oid) = target_oid {
            args.push(oid.into());
        }
        let output = self.run(repository, &args)?;
        if output.success {
            Ok(())
        } else {
            let stderr = trim_lossy(&output.stderr);
            let lower = stderr.to_lowercase();
            if lower.contains("please tell me who you are")
                || lower.contains("unable to auto-detect email address")
                || lower.contains("author identity unknown")
                || lower.contains("empty ident name")
            {
                Err(EngineError::IdentityMissing)
            } else {
                Err(map_reference_command_failure(&output, name, false))
            }
        }
    }

    pub(super) fn delete_tag_impl(&self, repository: &Path, name: &str) -> Result<(), EngineError> {
        validate_tag_name(name)?;
        let args: Vec<OsString> = vec!["tag".into(), "-d".into(), "--".into(), name.into()];
        let output = self.run(repository, &args)?;
        if output.success {
            Ok(())
        } else {
            Err(map_reference_command_failure(&output, name, false))
        }
    }

    pub(super) fn stash_list_impl(
        &self,
        repository: &Path,
    ) -> Result<Vec<StashEntry>, EngineError> {
        let output = self.run(repository, &["stash", "list", "--format=%gd%x1f%H%x1f%gs"])?;
        if !output.success {
            return Err(command_failed(&output));
        }
        let mut entries = Vec::new();
        for line in output.stdout.split(|byte| *byte == b'\n') {
            if line.is_empty() {
                continue;
            }
            let text = String::from_utf8_lossy(line);
            let mut parts = text.splitn(3, '\x1f');
            let selector = parts.next().unwrap_or_default();
            let oid = parts.next().unwrap_or_default().to_owned();
            let message = parts.next().unwrap_or_default().to_owned();
            let index = selector
                .strip_prefix("stash@{")
                .and_then(|value| value.strip_suffix('}'))
                .and_then(|value| value.parse::<u32>().ok());
            if let Some(index) = index {
                entries.push(StashEntry {
                    index,
                    oid,
                    message,
                });
            }
        }
        Ok(entries)
    }

    pub(super) fn stash_push_impl(
        &self,
        repository: &Path,
        request: &StashPushRequest,
    ) -> Result<(), EngineError> {
        let status = self.status(repository)?;
        let has_changes = status.entries.iter().any(|entry| {
            let matches_path = request.paths.is_empty() || request.paths.contains(&entry.path);
            matches_path
                && (entry.staged.is_some()
                    || entry.unstaged.is_some()
                    || entry.conflicted
                    || (request.include_untracked && entry.untracked))
        });
        if !has_changes {
            return Err(EngineError::StashEmpty);
        }
        let mut args: Vec<OsString> = vec!["stash".into(), "push".into()];
        if request.include_untracked {
            args.push("--include-untracked".into());
        }
        if let Some(message) = request
            .message
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            args.push("-m".into());
            args.push(message.into());
        }
        if !request.paths.is_empty() {
            args.push("--".into());
            for path in &request.paths {
                args.push(path.to_os_string());
            }
        }
        let output = self.run(repository, &args)?;
        if output.success {
            Ok(())
        } else {
            let combined = format!(
                "{}\n{}",
                trim_lossy(&output.stderr),
                trim_lossy(&output.stdout)
            );
            if combined.to_lowercase().contains("no local changes") {
                Err(EngineError::StashEmpty)
            } else {
                Err(EngineError::CommandFailed {
                    code: output.code,
                    stderr: combined.trim().to_owned(),
                })
            }
        }
    }

    pub(super) fn stash_apply_impl(
        &self,
        repository: &Path,
        index: u32,
    ) -> Result<(), EngineError> {
        self.run_stash_action(repository, index, "apply")
    }

    pub(super) fn stash_pop_impl(&self, repository: &Path, index: u32) -> Result<(), EngineError> {
        self.run_stash_action(repository, index, "pop")
    }

    pub(super) fn stash_drop_impl(&self, repository: &Path, index: u32) -> Result<(), EngineError> {
        self.run_stash_action(repository, index, "drop")
    }

    pub(super) fn stash_diff_impl(
        &self,
        repository: &Path,
        index: u32,
        limits: &DiffLimits,
    ) -> Result<CommitDiff, EngineError> {
        let entry = self
            .stash_list(repository)?
            .into_iter()
            .find(|item| item.index == index)
            .ok_or_else(|| EngineError::ReferenceNotFound(format!("stash@{{{index}}}")))?;
        let mut result = self.commit_diff(repository, &entry.oid, limits)?;
        let third_parent_spec = format!("{}^3", entry.oid);
        let check = self.run(
            repository,
            &["rev-parse", "--verify", "--quiet", &third_parent_spec],
        )?;
        if check.success {
            let untracked_oid = trim_lossy(&check.stdout);
            if !untracked_oid.is_empty() && validate_oid(&untracked_oid).is_ok() {
                let untracked_diff = self.commit_diff(repository, &untracked_oid, limits)?;
                for file in untracked_diff.files {
                    if !result
                        .files
                        .iter()
                        .any(|existing| existing.path == file.path)
                    {
                        result.files.push(file);
                    }
                }
            }
        }
        Ok(result)
    }

    fn run_stash_action(
        &self,
        repository: &Path,
        index: u32,
        action: &str,
    ) -> Result<(), EngineError> {
        let entries = self.stash_list(repository)?;
        if !entries.iter().any(|entry| entry.index == index) {
            return Err(EngineError::ReferenceNotFound(format!("stash@{{{index}}}")));
        }
        let selector = format!("stash@{{{index}}}");
        let args: Vec<OsString> = vec!["stash".into(), action.into(), selector.into()];
        let output = self.run(repository, &args)?;
        if output.success {
            Ok(())
        } else {
            let stdout = trim_lossy(&output.stdout);
            let stderr = trim_lossy(&output.stderr);
            let combined = match (stdout.is_empty(), stderr.is_empty()) {
                (true, true) => String::new(),
                (false, true) => stdout,
                (true, false) => stderr,
                (false, false) => format!("{stdout}\n{stderr}"),
            };
            let lower = combined.to_lowercase();
            if lower.contains("would be overwritten")
                || lower.contains("please commit your changes or stash them")
            {
                Err(EngineError::CheckoutConflict(combined))
            } else if lower.contains("conflict")
                || lower.contains("could not restore untracked files")
                || self.has_unmerged_files(repository)
            {
                Err(EngineError::UnresolvedConflicts(combined))
            } else if lower.contains("not a valid reference") || lower.contains("no stash entries")
            {
                Err(EngineError::ReferenceNotFound(format!("stash@{{{index}}}")))
            } else {
                Err(EngineError::CommandFailed {
                    code: output.code,
                    stderr: combined,
                })
            }
        }
    }

    pub(super) fn has_unmerged_files(&self, repository: &Path) -> bool {
        self.run(repository, &["ls-files", "-u"])
            .is_ok_and(|output| output.success && !output.stdout.trim_ascii().is_empty())
    }

    pub(super) fn has_commit_hooks(&self, repository: &Path) -> Result<bool, EngineError> {
        let output = self.run(repository, &["rev-parse", "--git-path", "hooks"])?;
        let hooks_dir = if output.success {
            let path = PathBuf::from(os_string_from_bytes(trim_trailing_newline(&output.stdout)));
            if path.is_absolute() {
                path
            } else {
                repository.join(path)
            }
        } else {
            self.git_dir(repository)?.join("hooks")
        };
        for name in [
            "pre-commit",
            "prepare-commit-msg",
            "commit-msg",
            "post-commit",
        ] {
            let path = hooks_dir.join(name);
            let Ok(metadata) = std::fs::metadata(path) else {
                continue;
            };
            if !metadata.is_file() {
                continue;
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt as _;
                if metadata.permissions().mode() & 0o111 != 0 {
                    return Ok(true);
                }
            }
            #[cfg(not(unix))]
            {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Appends a validated, deduplicated ignore pattern to `.gitignore` or
    /// `.git/info/exclude`. Returns `Ok(true)` when a new rule was written and
    /// `Ok(false)` when the pattern was already present.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidOperation`] for invalid patterns,
    /// [`EngineError::NotARepository`], [`EngineError::Io`], or a Git error.
    pub fn append_gitignore_rule(
        &self,
        repository: &Path,
        request: &crate::AppendIgnoreRuleRequest,
    ) -> Result<bool, EngineError> {
        self.ensure_repository(repository)?;
        let pattern = request.pattern.trim();
        if pattern.is_empty()
            || pattern.len() > 1024
            || pattern.starts_with('#')
            || pattern.chars().any(char::is_control)
        {
            return Err(EngineError::InvalidOperation(
                "ignore pattern must be a non-empty single line without control characters or leading '#'"
                    .to_owned(),
            ));
        }

        let target_path = match request.target {
            crate::IgnoreTarget::Gitignore => repository.join(".gitignore"),
            crate::IgnoreTarget::InfoExclude => {
                let output = self.run(repository, &["rev-parse", "--git-dir"])?;
                if !output.success {
                    return Err(command_failed(&output));
                }
                let raw_git_dir = trim_lossy(&output.stdout);
                let git_dir_path = Path::new(&raw_git_dir);
                let abs_git_dir = if git_dir_path.is_absolute() {
                    git_dir_path.to_path_buf()
                } else {
                    repository.join(git_dir_path)
                };
                let common_dir = crate::resolve_common_git_dir(&abs_git_dir);
                let info_dir = common_dir.join("info");
                std::fs::create_dir_all(&info_dir)?;
                info_dir.join("exclude")
            }
        };

        let existing = match std::fs::read_to_string(&target_path) {
            Ok(content) => content,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => String::new(),
            Err(err) => return Err(EngineError::Io(err)),
        };

        if existing
            .lines()
            .any(|line| line.trim_end_matches('\r') == pattern)
        {
            return Ok(false);
        }

        let mut updated = existing;
        if !updated.is_empty() && !updated.ends_with('\n') {
            updated.push('\n');
        }
        updated.push_str(pattern);
        updated.push('\n');
        std::fs::write(&target_path, updated)?;
        Ok(true)
    }

    /// Restores a single file in the working tree (and index) from the given revision.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidReferenceName`], [`EngineError::ReferenceNotFound`],
    /// [`EngineError::InvalidPath`], [`EngineError::ObjectNotFound`], or a Git error.
    pub fn restore_file_from_revision(
        &self,
        repository: &Path,
        revision: &str,
        path: &RawPath,
    ) -> Result<(), EngineError> {
        self.ensure_repository(repository)?;
        validate_revision_arg(revision)?;
        let raw_bytes = path.as_bytes();
        if raw_bytes.is_empty() || raw_bytes.starts_with(b"/") || raw_bytes.starts_with(b"\\") {
            return Err(EngineError::InvalidPath(
                "file path must be a non-empty repository-relative path".to_owned(),
            ));
        }
        let path_buf = PathBuf::from(path.to_os_string());
        if path_buf.is_absolute()
            || path_buf
                .components()
                .any(|component| matches!(component, std::path::Component::ParentDir))
        {
            return Err(EngineError::InvalidPath(
                "file path must stay within the repository worktree".to_owned(),
            ));
        }

        let oid = self.resolve_revision_oid(repository, revision)?;
        let args: Vec<OsString> = vec![
            "checkout".into(),
            oid.into(),
            "--".into(),
            path.to_os_string(),
        ];
        let output = self.run(repository, &args)?;
        if output.success {
            return Ok(());
        }
        let stderr = trim_lossy(&output.stderr);
        let lower = stderr.to_lowercase();
        if lower.contains("did not match any file") || lower.contains("pathspec") {
            Err(EngineError::ObjectNotFound(path.display_lossy()))
        } else {
            Err(command_failed(&output))
        }
    }

    /// Exports a commit (`git format-patch`) or working-tree diff (`git diff`) to a `.patch` file.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidObjectId`], [`EngineError::InvalidPath`],
    /// [`EngineError::InvalidOperation`] when there is nothing to export,
    /// [`EngineError::Io`], or a Git error.
    pub fn export_patch(
        &self,
        repository: &Path,
        request: &crate::ExportPatchRequest,
    ) -> Result<(), EngineError> {
        self.ensure_repository(repository)?;
        if request.destination.as_bytes().is_empty() {
            return Err(EngineError::InvalidPath(
                "destination patch path cannot be empty".to_owned(),
            ));
        }
        let destination = PathBuf::from(request.destination.to_os_string());

        let output = match &request.source {
            crate::PatchExportSource::Commit { oid } => {
                validate_oid(oid)?;
                self.run(repository, &["format-patch", "-1", "--stdout", oid])?
            }
            crate::PatchExportSource::Unstaged => {
                self.run(repository, &["diff", "--binary", "--no-ext-diff", "--"])?
            }
            crate::PatchExportSource::Staged => self.run(
                repository,
                &["diff", "--cached", "--binary", "--no-ext-diff", "--"],
            )?,
        };
        if !output.success {
            return Err(command_failed(&output));
        }
        if output.stdout.is_empty() {
            return Err(EngineError::InvalidOperation(
                "nothing to export into patch".to_owned(),
            ));
        }
        std::fs::write(&destination, &output.stdout)?;
        Ok(())
    }

    /// Validates (via `git apply --check`) and optionally applies a `.patch` file.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidPath`] when the patch file does not exist or is
    /// not a regular file, [`EngineError::InvalidOperation`] when the patch is too
    /// large or fails to apply cleanly, or a Git error.
    pub fn apply_patch(
        &self,
        repository: &Path,
        request: &crate::ApplyPatchRequest,
    ) -> Result<(), EngineError> {
        self.ensure_repository(repository)?;
        if request.patch_path.as_bytes().is_empty() {
            return Err(EngineError::InvalidPath(
                "patch file path cannot be empty".to_owned(),
            ));
        }
        let patch_path = PathBuf::from(request.patch_path.to_os_string());
        let metadata = std::fs::metadata(&patch_path)
            .map_err(|err| EngineError::InvalidPath(err.to_string()))?;
        if !metadata.is_file() {
            return Err(EngineError::InvalidPath(
                "patch path must point to a regular file".to_owned(),
            ));
        }
        if metadata.len() > crate::MAX_APPLY_PATCH_BYTES {
            return Err(EngineError::InvalidOperation(
                "patch file exceeds maximum supported size (20 MiB)".to_owned(),
            ));
        }

        let check_args: Vec<OsString> = vec![
            "apply".into(),
            "--check".into(),
            "--".into(),
            patch_path.as_os_str().to_os_string(),
        ];
        let check = self.run(repository, &check_args)?;
        if !check.success {
            let stderr = trim_lossy(&check.stderr);
            return Err(EngineError::InvalidOperation(if stderr.is_empty() {
                "patch does not apply cleanly".to_owned()
            } else {
                stderr
            }));
        }
        if request.check_only {
            return Ok(());
        }

        let apply_args: Vec<OsString> = vec![
            "apply".into(),
            "--".into(),
            patch_path.as_os_str().to_os_string(),
        ];
        let applied = self.run(repository, &apply_args)?;
        if !applied.success {
            let stderr = trim_lossy(&applied.stderr);
            return Err(EngineError::InvalidOperation(if stderr.is_empty() {
                "patch could not be applied".to_owned()
            } else {
                stderr
            }));
        }
        Ok(())
    }

    /// Reads the configured `commit.template` file (bounded to 64 KiB), or returns
    /// `Ok(None)` when unset or unreadable.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::NotARepository`] or a Git error when repository access fails.
    pub fn commit_template(&self, repository: &Path) -> Result<Option<String>, EngineError> {
        use std::io::Read as _;

        self.ensure_repository(repository)?;
        let output = self.run(
            repository,
            &["config", "--path", "--get", "commit.template"],
        )?;
        if !output.success {
            return Ok(None);
        }
        let raw_path = trim_lossy(&output.stdout);
        if raw_path.is_empty() {
            return Ok(None);
        }
        let candidate = Path::new(&raw_path);
        let resolved = if candidate.is_absolute() {
            candidate.to_path_buf()
        } else {
            repository.join(candidate)
        };
        let Ok(file) = std::fs::File::open(&resolved) else {
            return Ok(None);
        };
        let Ok(metadata) = file.metadata() else {
            return Ok(None);
        };
        if !metadata.is_file() {
            return Ok(None);
        }
        let mut buffer = Vec::new();
        let Ok(_) = file
            .take(crate::MAX_COMMIT_TEMPLATE_BYTES as u64)
            .read_to_end(&mut buffer)
        else {
            return Ok(None);
        };
        if buffer.is_empty() {
            return Ok(None);
        }
        let text = String::from_utf8_lossy(&buffer).into_owned();
        if text.trim().is_empty() {
            return Ok(None);
        }
        Ok(Some(text))
    }
}

pub(super) fn map_reference_command_failure(
    output: &RawOutput,
    name: &str,
    checkout: bool,
) -> EngineError {
    let stderr = trim_lossy(&output.stderr);
    let lower = stderr.to_lowercase();
    if lower.contains("already exists") {
        return EngineError::ReferenceExists(name.to_owned());
    }
    if lower.contains("not a valid branch name")
        || lower.contains("not a valid tag name")
        || lower.contains("is not a valid")
        || lower.contains("check-ref-format")
    {
        return EngineError::InvalidReferenceName(name.to_owned());
    }
    if lower.contains("currently checked out") || lower.contains("cannot delete branch") {
        return EngineError::InvalidOperation(stderr);
    }
    if lower.contains("would be overwritten")
        || lower.contains("local changes")
        || lower.contains("conflict")
        || (checkout && lower.contains("overwritten by checkout"))
    {
        return EngineError::CheckoutConflict(stderr);
    }
    if lower.contains("not found")
        || lower.contains("does not exist")
        || lower.contains("not a valid object name")
        || lower.contains("invalid reference")
        || lower.contains("unknown revision")
    {
        return EngineError::ReferenceNotFound(name.to_owned());
    }
    EngineError::CommandFailed {
        code: output.code,
        stderr,
    }
}
