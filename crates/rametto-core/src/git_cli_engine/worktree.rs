use super::*;

impl GitCliEngine {
    /// Lists the main and linked worktrees for a repository.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::NotARepository`] or a Git error on failure.
    pub fn list_worktrees(
        &self,
        repository: &Path,
    ) -> Result<Vec<crate::WorktreeInfo>, EngineError> {
        self.ensure_repository(repository)?;
        let output = self.run(repository, &["worktree", "list", "--porcelain"])?;
        if !output.success {
            return Err(command_failed(&output));
        }
        Ok(crate::parse_worktree_list_porcelain(
            &output.stdout,
            repository,
        ))
    }

    /// Creates a new linked worktree and returns its parsed metadata.
    ///
    /// # Errors
    ///
    /// Returns validation errors or a Git error when adding the worktree fails.
    pub fn add_worktree(
        &self,
        repository: &Path,
        request: &crate::AddWorktreeRequest,
    ) -> Result<crate::WorktreeInfo, EngineError> {
        self.ensure_repository(repository)?;
        let destination = crate::validate_worktree_path(&request.path)?;

        let mut args: Vec<OsString> = vec![OsString::from("worktree"), OsString::from("add")];
        match &request.mode {
            crate::WorktreeBranchMode::NewBranch {
                branch,
                start_point,
            } => {
                validate_branch_name(branch)?;
                args.push(OsString::from("-b"));
                args.push(OsString::from(branch));
                if let Some(sp) = start_point
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    validate_revision_arg(sp)?;
                    args.push(OsString::from("--"));
                    args.push(destination.clone().into_os_string());
                    args.push(OsString::from(sp));
                } else {
                    args.push(OsString::from("--"));
                    args.push(destination.clone().into_os_string());
                }
            }
            crate::WorktreeBranchMode::Existing { branch } => {
                validate_branch_name(branch)?;
                args.push(OsString::from("--"));
                args.push(destination.clone().into_os_string());
                args.push(OsString::from(branch));
            }
            crate::WorktreeBranchMode::Detached { target } => {
                args.push(OsString::from("--detach"));
                args.push(OsString::from("--"));
                args.push(destination.clone().into_os_string());
                if let Some(tgt) = target.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    validate_revision_arg(tgt)?;
                    args.push(OsString::from(tgt));
                }
            }
        }

        let output = self.run(repository, &args)?;
        if !output.success {
            return Err(command_failed(&output));
        }

        let worktrees = self.list_worktrees(repository)?;
        find_worktree_by_path(&worktrees, &destination).ok_or_else(|| {
            EngineError::InvalidOperation(
                "created worktree not found in git worktree list".to_owned(),
            )
        })
    }

    /// Removes a linked worktree. Refuses to remove the main or currently opened worktree.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidPath`], [`EngineError::InvalidOperation`], or a Git error.
    pub fn remove_worktree(
        &self,
        repository: &Path,
        request: &crate::RemoveWorktreeRequest,
    ) -> Result<(), EngineError> {
        self.ensure_repository(repository)?;
        let target = crate::validate_worktree_path(&request.path)?;
        let worktrees = self.list_worktrees(repository)?;
        let entry = find_worktree_by_path(&worktrees, &target)
            .ok_or_else(|| EngineError::InvalidPath("worktree not found".to_owned()))?;
        if entry.is_main {
            return Err(EngineError::InvalidOperation(
                "cannot remove the main worktree".to_owned(),
            ));
        }
        if entry.is_current {
            return Err(EngineError::InvalidOperation(
                "cannot remove the currently open worktree".to_owned(),
            ));
        }

        let mut args: Vec<OsString> = vec![OsString::from("worktree"), OsString::from("remove")];
        if request.force {
            args.push(OsString::from("--force"));
        }
        args.push(OsString::from("--"));
        args.push(os_string_from_bytes(entry.path.as_bytes()));

        let output = self.run(repository, &args)?;
        if !output.success {
            return Err(command_failed(&output));
        }
        Ok(())
    }

    /// Locks a linked worktree with an optional reason.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidPath`], [`EngineError::InvalidOperation`], or a Git error.
    pub fn lock_worktree(
        &self,
        repository: &Path,
        request: &crate::LockWorktreeRequest,
    ) -> Result<(), EngineError> {
        self.ensure_repository(repository)?;
        let target = crate::validate_worktree_path(&request.path)?;
        let reason = request
            .reason
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty());
        if let Some(value) = reason {
            crate::validate_lock_reason(value)?;
        }
        let worktrees = self.list_worktrees(repository)?;
        let entry = find_worktree_by_path(&worktrees, &target)
            .ok_or_else(|| EngineError::InvalidPath("worktree not found".to_owned()))?;
        if entry.is_main {
            return Err(EngineError::InvalidOperation(
                "cannot lock the main worktree".to_owned(),
            ));
        }

        let mut args: Vec<OsString> = vec![OsString::from("worktree"), OsString::from("lock")];
        if let Some(value) = reason {
            args.push(OsString::from("--reason"));
            args.push(OsString::from(value));
        }
        args.push(OsString::from("--"));
        args.push(os_string_from_bytes(entry.path.as_bytes()));

        let output = self.run(repository, &args)?;
        if !output.success {
            return Err(command_failed(&output));
        }
        Ok(())
    }

    /// Unlocks a previously locked linked worktree.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidPath`], [`EngineError::InvalidOperation`], or a Git error.
    pub fn unlock_worktree(&self, repository: &Path, path: &RawPath) -> Result<(), EngineError> {
        self.ensure_repository(repository)?;
        let target = crate::validate_worktree_path(path)?;
        let worktrees = self.list_worktrees(repository)?;
        let entry = find_worktree_by_path(&worktrees, &target)
            .ok_or_else(|| EngineError::InvalidPath("worktree not found".to_owned()))?;
        if entry.is_main {
            return Err(EngineError::InvalidOperation(
                "cannot unlock the main worktree".to_owned(),
            ));
        }

        let args = [
            OsString::from("worktree"),
            OsString::from("unlock"),
            OsString::from("--"),
            os_string_from_bytes(entry.path.as_bytes()),
        ];
        let output = self.run(repository, &args)?;
        if !output.success {
            return Err(command_failed(&output));
        }
        Ok(())
    }

    /// Prunes stale worktree administrative files (`git worktree prune`).
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::NotARepository`] or a Git error on failure.
    pub fn prune_worktrees(&self, repository: &Path) -> Result<(), EngineError> {
        self.ensure_repository(repository)?;
        let output = self.run(repository, &["worktree", "prune"])?;
        if !output.success {
            return Err(command_failed(&output));
        }
        Ok(())
    }

    /// Lists submodules declared in `.gitmodules` along with their status and dirty flag.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::NotARepository`] or a Git error on failure.
    pub fn list_submodules(
        &self,
        repository: &Path,
    ) -> Result<Vec<crate::SubmoduleInfo>, EngineError> {
        self.ensure_repository(repository)?;
        if !repository.join(".gitmodules").is_file() {
            return Ok(Vec::new());
        }
        let canonical_root =
            std::fs::canonicalize(repository).unwrap_or_else(|_| repository.to_path_buf());
        let output = self.run(repository, &["submodule", "status"])?;
        if !output.success {
            return Err(command_failed(&output));
        }
        let mut items = crate::parse_submodule_status(&output.stdout, &canonical_root);

        let initialized_paths: Vec<OsString> = items
            .iter()
            .filter(|item| item.status != crate::SubmoduleStatusKind::Uninitialized)
            .map(|item| os_string_from_bytes(item.path.as_bytes()))
            .collect();
        if !initialized_paths.is_empty() {
            let mut status_args = vec![
                OsString::from("status"),
                OsString::from("--porcelain=v1"),
                OsString::from("-z"),
                OsString::from("--ignore-submodules=none"),
                OsString::from("--"),
            ];
            status_args.extend(initialized_paths);
            if let Ok(status_out) = self.run(repository, &status_args)
                && status_out.success
            {
                let dirty_paths = crate::parse_dirty_submodule_paths(&status_out.stdout);
                for item in &mut items {
                    if dirty_paths.contains(item.path.as_bytes()) {
                        item.is_dirty = true;
                    }
                }
            }
        }
        Ok(items)
    }

    /// Initializes and/or updates submodules and returns the refreshed submodule list.
    ///
    /// # Errors
    ///
    /// Returns validation errors or a credential-redacted Git error on failure.
    pub fn update_submodules(
        &self,
        repository: &Path,
        request: &crate::UpdateSubmodulesRequest,
    ) -> Result<Vec<crate::SubmoduleInfo>, EngineError> {
        self.ensure_repository(repository)?;
        let mut validated_paths = Vec::with_capacity(request.paths.len());
        for path in &request.paths {
            let bytes = path.as_bytes();
            if bytes.is_empty() || bytes.first() == Some(&b'-') {
                return Err(EngineError::InvalidPath(
                    "invalid submodule path".to_owned(),
                ));
            }
            ensure_path_within_worktree(repository, path)?;
            validated_paths.push(os_string_from_bytes(bytes));
        }

        let mut args: Vec<OsString> = vec![OsString::from("submodule"), OsString::from("update")];
        if request.init {
            args.push(OsString::from("--init"));
        }
        if request.recursive {
            args.push(OsString::from("--recursive"));
        }
        if !validated_paths.is_empty() {
            args.push(OsString::from("--"));
            args.extend(validated_paths);
        }

        let mut command = self.command(Some(repository));
        command.args(&args).env("GIT_TERMINAL_PROMPT", "0");
        let output = command.output().map_err(map_spawn_error)?;
        if !output.status.success() {
            return Err(EngineError::CommandFailed {
                code: output.status.code(),
                stderr: redact_url_credentials(&trim_lossy(&output.stderr)),
            });
        }

        self.list_submodules(repository)
    }
}

fn find_worktree_by_path(
    worktrees: &[crate::WorktreeInfo],
    target: &Path,
) -> Option<crate::WorktreeInfo> {
    let canonical_target = std::fs::canonicalize(target).ok();
    worktrees
        .iter()
        .find(|entry| {
            let entry_path = PathBuf::from(os_string_from_bytes(entry.path.as_bytes()));
            match (&canonical_target, std::fs::canonicalize(&entry_path).ok()) {
                (Some(t), Some(e)) => t == &e,
                _ => entry_path == target,
            }
        })
        .cloned()
}
