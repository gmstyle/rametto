use super::*;

const INTERACTIVE_SEQUENCE_EDITOR: &str = "sh -c 'cp -- \"$RAMETTO_REBASE_DIR/todo\" \"$1\"' _";
const INTERACTIVE_COMMIT_EDITOR: &str = "sh -c 'oid=$(awk \"NF>=2{o=\\$2} END{print o}\" \"$RAMETTO_GIT_DIR/rebase-merge/done\" 2>/dev/null); if [ -n \"$oid\" ] && [ -f \"$RAMETTO_REBASE_DIR/msg-$oid.txt\" ]; then cp -- \"$RAMETTO_REBASE_DIR/msg-$oid.txt\" \"$1\"; fi' _";

fn rebase_state_dir(git_dir: &Path) -> PathBuf {
    git_dir.join("rametto-rebase")
}

fn cleanup_rebase_state(git_dir: &Path) {
    let _ = std::fs::remove_dir_all(rebase_state_dir(git_dir));
}

impl GitCliEngine {
    /// Loads the read-only snapshot needed to populate the interactive rebase UI.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidObjectId`], [`EngineError::ReferenceNotFound`],
    /// [`EngineError::InvalidOperation`] when `base_oid` is not an ancestor of `HEAD`
    /// or exceeds [`crate::MAX_INTERACTIVE_REBASE_COMMITS`], or a Git error.
    pub fn interactive_rebase_plan(
        &self,
        repository: &Path,
        base_oid: &str,
    ) -> Result<crate::InteractiveRebasePlan, EngineError> {
        self.ensure_repository(repository)?;
        validate_oid(base_oid)?;
        self.ensure_commit_exists(repository, base_oid)?;

        let head_oid = self.head_info(repository)?.oid.ok_or_else(|| {
            EngineError::InvalidOperation("repository has no commits yet".to_owned())
        })?;
        let ancestor = self.run(
            repository,
            &["merge-base", "--is-ancestor", base_oid, "HEAD"],
        )?;
        if !ancestor.success {
            return Err(EngineError::InvalidOperation(
                "selected commit is not an ancestor of HEAD".to_owned(),
            ));
        }

        let base_commit = self.commit_summary(repository, base_oid)?;
        let range = format!("{base_oid}..HEAD");
        let log_out = self.run(
            repository,
            &[
                "log",
                "--reverse",
                "--no-merges",
                "--topo-order",
                "-z",
                LOG_FORMAT,
                &range,
            ],
        )?;
        if !log_out.success {
            return Err(command_failed(&log_out));
        }
        let mut commits = Vec::new();
        for record in log_out.stdout.split(|byte| *byte == 0) {
            if record.is_empty() {
                continue;
            }
            commits.push(parse_log_record(record)?);
        }
        if commits.len() > crate::MAX_INTERACTIVE_REBASE_COMMITS {
            return Err(EngineError::InvalidOperation(format!(
                "interactive rebase plan exceeds {} commits",
                crate::MAX_INTERACTIVE_REBASE_COMMITS
            )));
        }

        let merge_count_out = self.run(repository, &["rev-list", "--merges", "--count", &range])?;
        let has_merge_commits = merge_count_out.success
            && trim_lossy(&merge_count_out.stdout)
                .parse::<u64>()
                .unwrap_or(0)
                > 0;

        let status = self.status(repository)?;
        let dirty_working_tree = status.summary.staged > 0
            || status.summary.unstaged > 0
            || status.summary.conflicted > 0;

        Ok(crate::InteractiveRebasePlan {
            base_commit,
            head_oid,
            commits,
            dirty_working_tree,
            has_merge_commits,
        })
    }

    /// Executes a visual interactive rebase on top of `request.base_oid`
    /// without shell interpolation of user messages.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidObjectId`], [`EngineError::OperationInProgress`],
    /// [`EngineError::ReferenceNotFound`], [`EngineError::InvalidOperation`] or a
    /// Git error when the rebase cannot start or fails without conflicts.
    pub fn interactive_rebase(
        &self,
        repository: &Path,
        request: &crate::InteractiveRebaseRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.ensure_repository(repository)?;
        validate_oid(&request.base_oid)?;
        self.ensure_no_operation_in_progress(repository)?;
        self.ensure_commit_exists(repository, &request.base_oid)?;

        let ancestor = self.run(
            repository,
            &["merge-base", "--is-ancestor", &request.base_oid, "HEAD"],
        )?;
        if !ancestor.success {
            return Err(EngineError::InvalidOperation(
                "selected commit is not an ancestor of HEAD".to_owned(),
            ));
        }

        let compiled = crate::compile_interactive_rebase(&request.items)?;
        let previous_head_oid = self.head_info(repository)?.oid;
        let git_dir = self.git_dir(repository)?;
        let state_dir = rebase_state_dir(&git_dir);
        let _ = std::fs::remove_dir_all(&state_dir);
        std::fs::create_dir_all(&state_dir)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            std::fs::set_permissions(&state_dir, std::fs::Permissions::from_mode(0o700))?;
        }

        std::fs::write(state_dir.join("todo"), compiled.todo.as_bytes())?;
        for (oid, message) in &compiled.messages {
            std::fs::write(state_dir.join(format!("msg-{oid}.txt")), message.as_bytes())?;
        }

        let args: Vec<OsString> = vec![
            "-c".into(),
            "rebase.autoSquash=false".into(),
            "-c".into(),
            "rebase.autoStash=false".into(),
            "-c".into(),
            "commit.cleanup=strip".into(),
            "rebase".into(),
            "-i".into(),
            request.base_oid.clone().into(),
        ];
        let output = self
            .command(Some(repository))
            .args(&args)
            .env("RAMETTO_REBASE_DIR", &state_dir)
            .env("RAMETTO_GIT_DIR", &git_dir)
            .env("GIT_SEQUENCE_EDITOR", INTERACTIVE_SEQUENCE_EDITOR)
            .env("GIT_EDITOR", INTERACTIVE_COMMIT_EDITOR)
            .env("EDITOR", "true")
            .stdin(Stdio::null())
            .output()
            .map_err(map_spawn_error)?;
        let raw = RawOutput {
            success: output.status.success(),
            code: output.status.code(),
            stdout: output.stdout,
            stderr: output.stderr,
        };
        self.finalize_history_output(repository, previous_head_oid, &raw, "rebase")
    }

    pub(super) fn merge_impl(
        &self,
        repository: &Path,
        request: &MergeRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.ensure_repository(repository)?;
        let target = validate_revision_arg(&request.target)?;
        self.ensure_no_operation_in_progress(repository)?;
        self.ensure_commit_exists(repository, target)?;
        let previous_head_oid = self.head_info(repository)?.oid;

        let mut args: Vec<OsString> = vec!["merge".into()];
        match request.strategy {
            MergeStrategy::Default => {}
            MergeStrategy::NoFastForward => args.push("--no-ff".into()),
            MergeStrategy::FastForwardOnly => args.push("--ff-only".into()),
            MergeStrategy::Squash => args.push("--squash".into()),
        }
        if let Some(message) = request.message.as_deref()
            && !message.trim().is_empty()
            && request.strategy != MergeStrategy::Squash
        {
            args.push("-m".into());
            args.push(message.into());
        }
        args.push(target.into());

        let output = self.run_history_command(repository, &args)?;
        self.finalize_history_output(repository, previous_head_oid, &output, "merge")
    }

    pub(super) fn rebase_impl(
        &self,
        repository: &Path,
        request: &RebaseRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.ensure_repository(repository)?;
        let onto = validate_revision_arg(&request.onto)?;
        self.ensure_no_operation_in_progress(repository)?;
        self.ensure_commit_exists(repository, onto)?;
        let previous_head_oid = self.head_info(repository)?.oid;

        let args: Vec<OsString> = vec!["rebase".into(), onto.into()];
        let output = self.run_history_command(repository, &args)?;
        self.finalize_history_output(repository, previous_head_oid, &output, "rebase")
    }

    pub(super) fn cherry_pick_impl(
        &self,
        repository: &Path,
        request: &CherryPickRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.ensure_repository(repository)?;
        let target = validate_revision_arg(&request.commit_oid)?;
        self.ensure_no_operation_in_progress(repository)?;
        self.ensure_commit_exists(repository, target)?;
        if let Some(mainline) = request.mainline
            && mainline == 0
        {
            return Err(EngineError::InvalidOperation(
                "mainline parent index must be >= 1".to_owned(),
            ));
        }
        let previous_head_oid = self.head_info(repository)?.oid;

        let mut args: Vec<OsString> = vec!["cherry-pick".into()];
        if request.no_commit {
            args.push("--no-commit".into());
        }
        if let Some(mainline) = request.mainline {
            args.push("-m".into());
            args.push(mainline.to_string().into());
        }
        args.push(target.into());

        let output = self.run_history_command(repository, &args)?;
        self.finalize_history_output(repository, previous_head_oid, &output, "cherry-pick")
    }

    pub(super) fn revert_impl(
        &self,
        repository: &Path,
        request: &RevertRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.ensure_repository(repository)?;
        let target = validate_revision_arg(&request.commit_oid)?;
        self.ensure_no_operation_in_progress(repository)?;
        self.ensure_commit_exists(repository, target)?;
        if let Some(mainline) = request.mainline
            && mainline == 0
        {
            return Err(EngineError::InvalidOperation(
                "mainline parent index must be >= 1".to_owned(),
            ));
        }
        let previous_head_oid = self.head_info(repository)?.oid;

        let mut args: Vec<OsString> = vec!["revert".into()];
        if request.no_commit {
            args.push("--no-commit".into());
        }
        if let Some(mainline) = request.mainline {
            args.push("-m".into());
            args.push(mainline.to_string().into());
        }
        args.push(target.into());

        let output = self.run_history_command(repository, &args)?;
        self.finalize_history_output(repository, previous_head_oid, &output, "revert")
    }

    pub(super) fn continue_operation_impl(
        &self,
        repository: &Path,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.ensure_repository(repository)?;
        let operation = self
            .current_operation(repository)?
            .ok_or(EngineError::NoOperationInProgress)?;
        let subcommand = match operation {
            RepositoryOperation::Merge => "merge",
            RepositoryOperation::Rebase => "rebase",
            RepositoryOperation::CherryPick => "cherry-pick",
            RepositoryOperation::Revert => "revert",
            RepositoryOperation::Bisect => {
                return Err(EngineError::Unsupported(
                    "bisect continue is not supported".to_owned(),
                ));
            }
        };
        let status = self.status(repository)?;
        if status.summary.conflicted > 0 {
            let paths = status
                .entries
                .into_iter()
                .filter(|entry| entry.conflicted)
                .map(|entry| entry.path.display_lossy())
                .collect::<Vec<_>>()
                .join(", ");
            return Err(EngineError::UnresolvedConflicts(paths));
        }
        let previous_head_oid = self.head_info(repository)?.oid;
        let args: Vec<OsString> = vec![subcommand.into(), "--continue".into()];
        let output = if operation == RepositoryOperation::Rebase {
            let git_dir = self.git_dir(repository)?;
            let state_dir = rebase_state_dir(&git_dir);
            if state_dir.is_dir() {
                let raw = self
                    .command(Some(repository))
                    .args(&args)
                    .env("RAMETTO_REBASE_DIR", &state_dir)
                    .env("RAMETTO_GIT_DIR", &git_dir)
                    .env("GIT_EDITOR", INTERACTIVE_COMMIT_EDITOR)
                    .env("EDITOR", "true")
                    .stdin(Stdio::null())
                    .output()
                    .map_err(map_spawn_error)?;
                RawOutput {
                    success: raw.status.success(),
                    code: raw.status.code(),
                    stdout: raw.stdout,
                    stderr: raw.stderr,
                }
            } else {
                self.run_history_command(repository, &args)?
            }
        } else {
            self.run_history_command(repository, &args)?
        };
        self.finalize_history_output(repository, previous_head_oid, &output, subcommand)
    }

    pub(super) fn abort_operation_impl(
        &self,
        repository: &Path,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.ensure_repository(repository)?;
        let operation = self
            .current_operation(repository)?
            .ok_or(EngineError::NoOperationInProgress)?;
        let subcommand = match operation {
            RepositoryOperation::Merge => "merge",
            RepositoryOperation::Rebase => "rebase",
            RepositoryOperation::CherryPick => "cherry-pick",
            RepositoryOperation::Revert => "revert",
            RepositoryOperation::Bisect => {
                return Err(EngineError::Unsupported(
                    "bisect abort is not supported".to_owned(),
                ));
            }
        };
        let previous_head_oid = self.head_info(repository)?.oid;
        let args: Vec<OsString> = vec![subcommand.into(), "--abort".into()];
        let output = self.run_history_command(repository, &args)?;
        if !output.success {
            return Err(classify_history_error(&output));
        }
        if operation == RepositoryOperation::Rebase
            && let Ok(git_dir) = self.git_dir(repository)
        {
            cleanup_rebase_state(&git_dir);
        }
        let head_oid = self.head_info(repository)?.oid;
        let remaining = self.current_operation(repository)?;
        Ok(HistoryOperationResult {
            outcome: HistoryOutcome::Completed,
            previous_head_oid,
            head_oid,
            operation: remaining,
            conflicted_paths: Vec::new(),
            message: format!("{subcommand} aborted"),
        })
    }

    pub(super) fn skip_operation_impl(
        &self,
        repository: &Path,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.ensure_repository(repository)?;
        let operation = self
            .current_operation(repository)?
            .ok_or(EngineError::NoOperationInProgress)?;
        let subcommand = match operation {
            RepositoryOperation::Rebase => "rebase",
            RepositoryOperation::CherryPick => "cherry-pick",
            RepositoryOperation::Revert => "revert",
            RepositoryOperation::Merge => {
                return Err(EngineError::InvalidOperation(
                    "cannot skip during a merge".to_owned(),
                ));
            }
            RepositoryOperation::Bisect => {
                return Err(EngineError::Unsupported(
                    "bisect skip is not supported".to_owned(),
                ));
            }
        };
        let previous_head_oid = self.head_info(repository)?.oid;
        let args: Vec<OsString> = vec![subcommand.into(), "--skip".into()];
        let output = if operation == RepositoryOperation::Rebase {
            let git_dir = self.git_dir(repository)?;
            let state_dir = rebase_state_dir(&git_dir);
            if state_dir.is_dir() {
                let raw = self
                    .command(Some(repository))
                    .args(&args)
                    .env("RAMETTO_REBASE_DIR", &state_dir)
                    .env("RAMETTO_GIT_DIR", &git_dir)
                    .env("GIT_EDITOR", INTERACTIVE_COMMIT_EDITOR)
                    .env("EDITOR", "true")
                    .stdin(Stdio::null())
                    .output()
                    .map_err(map_spawn_error)?;
                RawOutput {
                    success: raw.status.success(),
                    code: raw.status.code(),
                    stdout: raw.stdout,
                    stderr: raw.stderr,
                }
            } else {
                self.run_history_command(repository, &args)?
            }
        } else {
            self.run_history_command(repository, &args)?
        };
        self.finalize_history_output(repository, previous_head_oid, &output, subcommand)
    }

    pub(super) fn reset_impl(
        &self,
        repository: &Path,
        request: &ResetRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.ensure_repository(repository)?;
        let target = validate_revision_arg(&request.target)?;
        self.ensure_commit_exists(repository, target)?;
        let previous_head_oid = self.head_info(repository)?.oid;
        let args: Vec<OsString> =
            vec!["reset".into(), request.mode.as_flag().into(), target.into()];
        let output = self.run_history_command(repository, &args)?;
        if !output.success {
            return Err(classify_history_error(&output));
        }
        let head_oid = self.head_info(repository)?.oid;
        let operation = self.current_operation(repository)?;
        Ok(HistoryOperationResult {
            outcome: HistoryOutcome::Completed,
            previous_head_oid,
            head_oid,
            operation,
            conflicted_paths: Vec::new(),
            message: format!("reset {} to {}", request.mode.as_flag(), target),
        })
    }

    pub(super) fn reflog_impl(
        &self,
        repository: &Path,
        limit: u32,
    ) -> Result<Vec<ReflogEntry>, EngineError> {
        self.ensure_repository(repository)?;
        let output = self.run(repository, &["rev-parse", "--git-path", "logs/HEAD"])?;
        if !output.success {
            return Err(command_failed(&output));
        }
        let raw_path = trim_lossy(&output.stdout);
        let path = if Path::new(&raw_path).is_absolute() {
            PathBuf::from(raw_path)
        } else {
            repository.join(raw_path)
        };
        if !path.is_file() {
            return Ok(Vec::new());
        }
        let bytes = std::fs::read(path)?;
        Ok(parse_reflog_contents(&bytes, limit))
    }

    pub(super) fn conflict_file_impl(
        &self,
        repository: &Path,
        path: &RawPath,
    ) -> Result<ConflictFile, EngineError> {
        self.ensure_repository(repository)?;
        let workdir = self.repository_workdir(repository)?;
        let file_path = ensure_path_within_worktree(&workdir, path)?;
        let stages = self.list_conflict_stages(repository, path)?;
        if stages.base.is_none() && stages.ours.is_none() && stages.theirs.is_none() {
            return Err(EngineError::ConflictNotFound(path.display_lossy()));
        }
        let base = self.read_conflict_stage(repository, stages.base.as_ref())?;
        let ours = self.read_conflict_stage(repository, stages.ours.as_ref())?;
        let theirs = self.read_conflict_stage(repository, stages.theirs.as_ref())?;
        let kind = classify_conflict_kind(base.is_some(), ours.is_some(), theirs.is_some());

        let (
            working_tree,
            working_tree_exists,
            working_tree_is_binary,
            working_tree_encoding_lossy,
            working_tree_truncated,
            working_tree_byte_len,
        ) = read_worktree_conflict_file(&file_path)?;

        let hunks = working_tree
            .as_deref()
            .map(parse_conflict_hunks)
            .unwrap_or_default();
        let has_conflict_markers = !hunks.is_empty();

        Ok(ConflictFile {
            path: path.clone(),
            kind,
            base,
            ours,
            theirs,
            working_tree,
            working_tree_exists,
            working_tree_is_binary,
            working_tree_encoding_lossy,
            working_tree_truncated,
            working_tree_byte_len,
            has_conflict_markers,
            hunks,
        })
    }

    pub(super) fn resolve_conflict_impl(
        &self,
        repository: &Path,
        request: &ResolveConflictRequest,
    ) -> Result<(), EngineError> {
        self.ensure_repository(repository)?;
        let workdir = self.repository_workdir(repository)?;
        let file_path = ensure_path_within_worktree(&workdir, &request.path)?;
        let stages = self.list_conflict_stages(repository, &request.path)?;
        if stages.base.is_none() && stages.ours.is_none() && stages.theirs.is_none() {
            return Err(EngineError::ConflictNotFound(request.path.display_lossy()));
        }
        let rel_os = os_string_from_bytes(request.path.as_bytes());

        match &request.resolution {
            ConflictResolution::Ours | ConflictResolution::Theirs => {
                let stage = if matches!(request.resolution, ConflictResolution::Ours) {
                    stages.ours.as_ref()
                } else {
                    stages.theirs.as_ref()
                };
                if let Some((mode, oid)) = stage {
                    let output = self.run(repository, &["cat-file", "blob", oid])?;
                    if !output.success {
                        return Err(command_failed(&output));
                    }
                    write_conflict_file(&file_path, &output.stdout, *mode)?;
                    let args: Vec<OsString> = vec!["add".into(), "--".into(), rel_os];
                    let add_out = self.run(repository, &args)?;
                    if !add_out.success {
                        return Err(command_failed(&add_out));
                    }
                } else {
                    let rm_args: Vec<OsString> = vec![
                        "rm".into(),
                        "-f".into(),
                        "--ignore-unmatch".into(),
                        "--".into(),
                        rel_os.clone(),
                    ];
                    let _ = self.run(repository, &rm_args)?;
                    let idx_args: Vec<OsString> = vec![
                        "update-index".into(),
                        "--force-remove".into(),
                        "--".into(),
                        rel_os,
                    ];
                    let idx_out = self.run(repository, &idx_args)?;
                    if !idx_out.success {
                        return Err(command_failed(&idx_out));
                    }
                }
            }
            ConflictResolution::CustomContent { content } => {
                write_conflict_file(&file_path, content.as_bytes(), 0o100_644)?;
                let args: Vec<OsString> = vec!["add".into(), "--".into(), rel_os];
                let add_out = self.run(repository, &args)?;
                if !add_out.success {
                    return Err(command_failed(&add_out));
                }
            }
            ConflictResolution::MarkResolved => {
                if file_path.exists() || file_path.symlink_metadata().is_ok() {
                    let args: Vec<OsString> = vec!["add".into(), "--".into(), rel_os];
                    let add_out = self.run(repository, &args)?;
                    if !add_out.success {
                        return Err(command_failed(&add_out));
                    }
                } else {
                    let rm_args: Vec<OsString> = vec![
                        "rm".into(),
                        "-f".into(),
                        "--ignore-unmatch".into(),
                        "--".into(),
                        rel_os.clone(),
                    ];
                    let _ = self.run(repository, &rm_args)?;
                    let idx_args: Vec<OsString> = vec![
                        "update-index".into(),
                        "--force-remove".into(),
                        "--".into(),
                        rel_os,
                    ];
                    let idx_out = self.run(repository, &idx_args)?;
                    if !idx_out.success {
                        return Err(command_failed(&idx_out));
                    }
                }
            }
        }
        Ok(())
    }
}

struct CliConflictStages {
    base: Option<(u32, String)>,
    ours: Option<(u32, String)>,
    theirs: Option<(u32, String)>,
}

impl GitCliEngine {
    fn current_operation(
        &self,
        repository: &Path,
    ) -> Result<Option<RepositoryOperation>, EngineError> {
        let output = self.run(repository, &["rev-parse", "--git-dir"])?;
        if !output.success {
            return Err(EngineError::NotARepository);
        }
        let raw = trim_lossy(&output.stdout);
        let git_dir = if Path::new(&raw).is_absolute() {
            PathBuf::from(raw)
        } else {
            repository.join(raw)
        };
        Ok(detect_operation(&git_dir))
    }

    fn ensure_no_operation_in_progress(&self, repository: &Path) -> Result<(), EngineError> {
        if let Some(op) = self.current_operation(repository)? {
            return Err(EngineError::OperationInProgress(op.as_str().to_owned()));
        }
        Ok(())
    }

    fn ensure_commit_exists(&self, repository: &Path, target: &str) -> Result<(), EngineError> {
        let rev = format!("{target}^{{commit}}");
        let output = self.run(repository, &["rev-parse", "--verify", "--quiet", &rev])?;
        if !output.success {
            return Err(EngineError::ReferenceNotFound(target.to_owned()));
        }
        Ok(())
    }

    pub(super) fn repository_workdir(&self, repository: &Path) -> Result<PathBuf, EngineError> {
        let output = self.run(repository, &["rev-parse", "--show-toplevel"])?;
        if !output.success {
            return Err(EngineError::BareRepository);
        }
        Ok(PathBuf::from(trim_lossy(&output.stdout)))
    }

    fn finalize_history_output(
        &self,
        repository: &Path,
        previous_head_oid: Option<String>,
        output: &RawOutput,
        subcommand: &str,
    ) -> Result<HistoryOperationResult, EngineError> {
        let combined = format!(
            "{}\n{}",
            trim_lossy(&output.stdout),
            trim_lossy(&output.stderr)
        );
        let trimmed = combined.trim();
        let lower = trimmed.to_lowercase();
        if !output.success {
            let status = self.status(repository)?;
            let conflicted_paths: Vec<RawPath> = status
                .entries
                .into_iter()
                .filter(|entry| entry.conflicted)
                .map(|entry| entry.path)
                .collect();
            let operation = self.current_operation(repository)?;
            if !conflicted_paths.is_empty()
                || (operation.is_some()
                    && (lower.contains("conflict") || lower.contains("could not apply")))
            {
                return Ok(HistoryOperationResult {
                    outcome: HistoryOutcome::Conflicted,
                    previous_head_oid,
                    head_oid: self.head_info(repository)?.oid,
                    operation,
                    conflicted_paths,
                    message: trimmed.to_owned(),
                });
            }
            if operation.is_none()
                && subcommand == "rebase"
                && let Ok(git_dir) = self.git_dir(repository)
            {
                cleanup_rebase_state(&git_dir);
            }
            return Err(classify_history_error(output));
        }

        let head_oid = self.head_info(repository)?.oid;
        let operation = self.current_operation(repository)?;
        let outcome = if operation.is_some() {
            HistoryOutcome::Paused
        } else {
            if subcommand == "rebase"
                && let Ok(git_dir) = self.git_dir(repository)
            {
                cleanup_rebase_state(&git_dir);
            }
            if lower.contains("already up to date") || lower.contains("already up-to-date") {
                HistoryOutcome::AlreadyUpToDate
            } else if lower.contains("fast-forward") && !lower.contains("squash commit") {
                HistoryOutcome::FastForward
            } else {
                HistoryOutcome::Completed
            }
        };
        Ok(HistoryOperationResult {
            outcome,
            previous_head_oid,
            head_oid,
            operation,
            conflicted_paths: Vec::new(),
            message: if trimmed.is_empty() {
                format!("{subcommand} completed")
            } else {
                trimmed.to_owned()
            },
        })
    }

    fn list_conflict_stages(
        &self,
        repository: &Path,
        path: &RawPath,
    ) -> Result<CliConflictStages, EngineError> {
        let args: Vec<OsString> = vec![
            "ls-files".into(),
            "-u".into(),
            "-z".into(),
            "--".into(),
            os_string_from_bytes(path.as_bytes()),
        ];
        let output = self.run(repository, &args)?;
        if !output.success {
            return Err(command_failed(&output));
        }
        let mut stages = CliConflictStages {
            base: None,
            ours: None,
            theirs: None,
        };
        for record in output.stdout.split(|byte| *byte == 0) {
            if record.is_empty() {
                continue;
            }
            let Some(tab_pos) = record.iter().position(|byte| *byte == b'\t') else {
                continue;
            };
            let entry_path = &record[tab_pos + 1..];
            if entry_path != path.as_bytes() {
                continue;
            }
            let header = String::from_utf8_lossy(&record[..tab_pos]);
            let mut parts = header.split_whitespace();
            let Some(mode_str) = parts.next() else {
                continue;
            };
            let Some(oid) = parts.next() else {
                continue;
            };
            let Some(stage_str) = parts.next() else {
                continue;
            };
            let mode = u32::from_str_radix(mode_str, 8).unwrap_or(0o100_644);
            match stage_str {
                "1" => stages.base = Some((mode, oid.to_owned())),
                "2" => stages.ours = Some((mode, oid.to_owned())),
                "3" => stages.theirs = Some((mode, oid.to_owned())),
                _ => {}
            }
        }
        Ok(stages)
    }

    fn read_conflict_stage(
        &self,
        repository: &Path,
        stage: Option<&(u32, String)>,
    ) -> Result<Option<ConflictStageContent>, EngineError> {
        let Some((mode, oid)) = stage else {
            return Ok(None);
        };
        let output = self.run(repository, &["cat-file", "blob", oid])?;
        if !output.success {
            return Err(command_failed(&output));
        }
        let (content, is_binary, encoding_lossy, truncated, byte_len) =
            decode_bounded_stage_bytes(&output.stdout, DEFAULT_MAX_CONFLICT_BYTES);
        Ok(Some(ConflictStageContent {
            oid: oid.clone(),
            mode: *mode,
            content,
            is_binary,
            encoding_lossy,
            truncated,
            byte_len,
        }))
    }
}

type WorktreeConflictSnapshot = (Option<String>, bool, bool, bool, bool, u64);

fn read_worktree_conflict_file(file_path: &Path) -> Result<WorktreeConflictSnapshot, EngineError> {
    let Ok(metadata) = std::fs::symlink_metadata(file_path) else {
        return Ok((None, false, false, false, false, 0));
    };
    if !metadata.is_file() {
        return Ok((None, true, true, false, false, metadata.len()));
    }
    let byte_len = metadata.len();
    let mut file = std::fs::File::open(file_path)?;
    let mut buffer = Vec::new();
    let limit = u64::try_from(DEFAULT_MAX_CONFLICT_BYTES.saturating_add(1)).unwrap_or(u64::MAX);
    let _ = std::io::Read::by_ref(&mut file)
        .take(limit)
        .read_to_end(&mut buffer)?;
    let (content, is_binary, encoding_lossy, truncated, _) =
        decode_bounded_stage_bytes(&buffer, DEFAULT_MAX_CONFLICT_BYTES);
    Ok((
        content,
        true,
        is_binary,
        encoding_lossy,
        truncated || byte_len > DEFAULT_MAX_CONFLICT_BYTES as u64,
        byte_len,
    ))
}

fn write_conflict_file(file_path: &Path, bytes: &[u8], mode: u32) -> Result<(), EngineError> {
    if let Some(parent) = file_path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(file_path, bytes)?;
    #[cfg(unix)]
    if mode & 0o111 != 0 {
        use std::os::unix::fs::PermissionsExt as _;
        let perms = std::fs::Permissions::from_mode(0o755);
        std::fs::set_permissions(file_path, perms)?;
    }
    #[cfg(not(unix))]
    let _ = mode;
    Ok(())
}

fn classify_history_error(output: &RawOutput) -> EngineError {
    let stderr = trim_lossy(&output.stderr);
    let stdout = trim_lossy(&output.stdout);
    let combined = format!("{stderr}\n{stdout}");
    let trimmed = combined.trim().to_owned();
    let lower = trimmed.to_lowercase();

    if lower.contains("would be overwritten")
        || lower.contains("uncommitted changes")
        || lower.contains("unstaged changes")
        || lower.contains("please commit or stash")
        || lower.contains("local changes")
        || lower.contains("index contains uncommitted")
        || lower.contains("not uptodate")
    {
        return EngineError::DirtyWorkingTree(trimmed);
    }
    if lower.contains("not possible to fast-forward") || lower.contains("cannot fast-forward") {
        return EngineError::NonFastForward(trimmed);
    }
    if lower.contains("hook") && lower.contains("fail") {
        return EngineError::HookFailed(trimmed);
    }
    if lower.contains("please tell me who you are")
        || lower.contains("author identity unknown")
        || lower.contains("committer identity unknown")
    {
        return EngineError::IdentityMissing;
    }
    if lower.contains("nothing to commit") || lower.contains("previous cherry-pick is now empty") {
        return EngineError::NothingToCommit;
    }
    if lower.contains("not something we can merge")
        || lower.contains("unknown revision")
        || lower.contains("invalid object name")
        || lower.contains("does not exist")
    {
        return EngineError::ReferenceNotFound(trimmed);
    }
    if lower.contains("no merge in progress")
        || lower.contains("no rebase in progress")
        || lower.contains("no cherry-pick in progress")
        || lower.contains("no revert in progress")
    {
        return EngineError::NoOperationInProgress;
    }
    if lower.contains("already in progress") {
        return EngineError::OperationInProgress(trimmed);
    }
    if lower.contains("is a merge but no -m option")
        || lower.contains("cannot skip")
        || lower.contains("cannot cherry-pick")
        || lower.contains("cannot revert")
    {
        return EngineError::InvalidOperation(trimmed);
    }
    EngineError::CommandFailed {
        code: output.code,
        stderr: trimmed,
    }
}

pub(super) fn command_failed(output: &RawOutput) -> EngineError {
    EngineError::CommandFailed {
        code: output.code,
        stderr: trim_lossy(&output.stderr),
    }
}
