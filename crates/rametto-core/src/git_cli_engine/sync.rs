use super::*;

impl GitCliEngine {
    pub(super) fn remotes_impl(&self, repository: &Path) -> Result<Vec<RemoteInfo>, EngineError> {
        self.ensure_repository(repository)?;
        let output = self.run(repository, &["remote"])?;
        if !output.success {
            return Err(command_failed(&output));
        }
        let mut names: Vec<String> = String::from_utf8_lossy(&output.stdout)
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .map(str::to_owned)
            .collect();
        names.sort();
        let mut remotes = Vec::with_capacity(names.len());
        for name in names {
            let fetch_out = self.run(repository, &["remote", "get-url", "--", &name])?;
            let fetch_url = if fetch_out.success {
                trim_lossy(&fetch_out.stdout)
            } else {
                String::new()
            };
            let push_out = self.run(repository, &["remote", "get-url", "--push", "--", &name])?;
            let push_url = if push_out.success {
                let candidate = trim_lossy(&push_out.stdout);
                (!candidate.is_empty() && candidate != fetch_url).then_some(candidate)
            } else {
                None
            };
            remotes.push(RemoteInfo {
                name,
                fetch_url,
                push_url,
            });
        }
        Ok(remotes)
    }

    pub(super) fn add_remote_impl(
        &self,
        repository: &Path,
        name: &str,
        url: &str,
    ) -> Result<(), EngineError> {
        validate_remote_name(name)?;
        validate_remote_url(url)?;
        self.ensure_repository(repository)?;
        if self.remote_exists(repository, name)? {
            return Err(EngineError::RemoteExists(name.to_owned()));
        }
        let output = self.run(repository, &["remote", "add", "--", name, url])?;
        if output.success {
            Ok(())
        } else {
            Err(command_failed(&output))
        }
    }

    pub(super) fn rename_remote_impl(
        &self,
        repository: &Path,
        old_name: &str,
        new_name: &str,
    ) -> Result<(), EngineError> {
        validate_remote_name(old_name)?;
        validate_remote_name(new_name)?;
        self.ensure_repository(repository)?;
        if !self.remote_exists(repository, old_name)? {
            return Err(EngineError::RemoteNotFound(old_name.to_owned()));
        }
        if old_name == new_name {
            return Ok(());
        }
        if self.remote_exists(repository, new_name)? {
            return Err(EngineError::RemoteExists(new_name.to_owned()));
        }
        let output = self.run(repository, &["remote", "rename", "--", old_name, new_name])?;
        if output.success {
            Ok(())
        } else {
            Err(command_failed(&output))
        }
    }

    pub(super) fn remove_remote_impl(
        &self,
        repository: &Path,
        name: &str,
    ) -> Result<(), EngineError> {
        validate_remote_name(name)?;
        self.ensure_repository(repository)?;
        if !self.remote_exists(repository, name)? {
            return Err(EngineError::RemoteNotFound(name.to_owned()));
        }
        let output = self.run(repository, &["remote", "remove", "--", name])?;
        if output.success {
            Ok(())
        } else {
            Err(command_failed(&output))
        }
    }

    pub(super) fn set_remote_url_impl(
        &self,
        repository: &Path,
        name: &str,
        url: &str,
        push: bool,
    ) -> Result<(), EngineError> {
        validate_remote_name(name)?;
        validate_remote_url(url)?;
        self.ensure_repository(repository)?;
        if !self.remote_exists(repository, name)? {
            return Err(EngineError::RemoteNotFound(name.to_owned()));
        }
        let output = if push {
            self.run(
                repository,
                &["remote", "set-url", "--push", "--", name, url],
            )?
        } else {
            self.run(repository, &["remote", "set-url", "--", name, url])?
        };
        if output.success {
            Ok(())
        } else {
            Err(command_failed(&output))
        }
    }

    pub(super) fn set_upstream_impl(
        &self,
        repository: &Path,
        branch: &str,
        upstream: Option<&str>,
    ) -> Result<(), EngineError> {
        validate_branch_name(branch)?;
        self.ensure_repository(repository)?;
        let local_ref = format!("refs/heads/{branch}");
        let local_exists =
            self.run(repository, &["show-ref", "--verify", "--quiet", &local_ref])?;
        if !local_exists.success {
            return Err(EngineError::ReferenceNotFound(branch.to_owned()));
        }
        if let Some(target) = upstream {
            let trimmed = target.trim();
            if trimmed.is_empty() {
                return Err(EngineError::InvalidReferenceName(target.to_owned()));
            }
            let remote_check = self.run(
                repository,
                &[
                    "show-ref",
                    "--verify",
                    "--quiet",
                    &format!("refs/remotes/{trimmed}"),
                ],
            )?;
            let local_check = self.run(
                repository,
                &[
                    "show-ref",
                    "--verify",
                    "--quiet",
                    &format!("refs/heads/{trimmed}"),
                ],
            )?;
            if !remote_check.success && !local_check.success {
                return Err(EngineError::ReferenceNotFound(trimmed.to_owned()));
            }
            let output = self.run(
                repository,
                &[
                    "branch",
                    &format!("--set-upstream-to={trimmed}"),
                    "--",
                    branch,
                ],
            )?;
            if output.success {
                Ok(())
            } else {
                Err(map_reference_command_failure(&output, trimmed, false))
            }
        } else {
            let output = self.run(repository, &["branch", "--unset-upstream", "--", branch])?;
            if output.success {
                Ok(())
            } else {
                // Unsetting when no upstream is configured is a safe no-op.
                let stderr = trim_lossy(&output.stderr).to_lowercase();
                if stderr.contains("has no upstream information")
                    || stderr.contains("has no upstream branch")
                {
                    Ok(())
                } else {
                    Err(map_reference_command_failure(&output, branch, false))
                }
            }
        }
    }

    pub(super) fn fetch_impl(
        &self,
        repository: &Path,
        request: &FetchRequest,
        cancel: &AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<SyncSummary, EngineError> {
        self.ensure_repository(repository)?;
        if let Some(remote) = request.remote.as_deref() {
            validate_remote_name(remote)?;
            if !self.remote_exists(repository, remote)? {
                return Err(EngineError::RemoteNotFound(remote.to_owned()));
            }
        }
        let mut args: Vec<OsString> = vec!["fetch".into(), "--progress".into()];
        if request.prune {
            args.push("--prune".into());
        }
        if request.tags {
            args.push("--tags".into());
        }
        if let Some(remote) = request.remote.as_deref() {
            args.push(remote.into());
        } else {
            args.push("--all".into());
        }
        let (stdout, stderr) =
            self.run_sync_command(Some(repository), &args, cancel, on_progress)?;
        let updated_refs = count_ref_updates(&stderr);
        let message = redact_url_credentials(if stderr.trim().is_empty() {
            stdout.trim()
        } else {
            stderr.trim()
        });
        Ok(SyncSummary {
            remote: request.remote.clone(),
            updated_refs,
            message,
        })
    }

    pub(super) fn pull_impl(
        &self,
        repository: &Path,
        request: &PullRequest,
        cancel: &AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<SyncSummary, EngineError> {
        self.ensure_repository(repository)?;
        let state = self.repository_state(repository)?;
        if matches!(state.head.target, HeadTarget::Detached) && request.branch.is_none() {
            return Err(EngineError::InvalidOperation(
                "cannot pull while HEAD is detached without an explicit branch".to_owned(),
            ));
        }
        if state.head.is_unborn() && request.branch.is_none() {
            return Err(EngineError::InvalidOperation(
                "cannot pull onto an unborn branch without an explicit branch".to_owned(),
            ));
        }
        if let Some(remote) = request.remote.as_deref() {
            validate_remote_name(remote)?;
            if !self.remote_exists(repository, remote)? {
                return Err(EngineError::RemoteNotFound(remote.to_owned()));
            }
        } else if state.tracking.is_none() {
            return Err(EngineError::NoUpstream(match state.head.target {
                HeadTarget::Branch { name } => name,
                HeadTarget::Detached => "HEAD".to_owned(),
            }));
        }
        let mut args: Vec<OsString> = vec!["pull".into(), "--progress".into()];
        match request.strategy {
            PullStrategy::FastForwardOnly => args.push("--ff-only".into()),
            PullStrategy::Merge => args.push("--no-rebase".into()),
            PullStrategy::Rebase => args.push("--rebase".into()),
        }
        if let Some(remote) = request.remote.as_deref() {
            args.push(remote.into());
        }
        if let Some(branch) = request.branch.as_deref() {
            validate_branch_name(branch)?;
            args.push(branch.into());
        }
        let (stdout, stderr) =
            self.run_sync_command(Some(repository), &args, cancel, on_progress)?;
        let updated_refs = count_ref_updates(&stderr).max(u32::from(
            !stdout.to_lowercase().contains("already up to date"),
        ));
        let remote = request
            .remote
            .clone()
            .or_else(|| state.tracking.map(|tracking| tracking.remote));
        let message = redact_url_credentials(stdout.trim());
        Ok(SyncSummary {
            remote,
            updated_refs,
            message,
        })
    }

    pub(super) fn push_impl(
        &self,
        repository: &Path,
        request: &PushRequest,
        cancel: &AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<SyncSummary, EngineError> {
        self.ensure_repository(repository)?;
        let state = self.repository_state(repository)?;
        let branch_name = match request.branch.as_deref() {
            Some(branch) => {
                validate_branch_name(branch)?;
                branch.to_owned()
            }
            None => match &state.head.target {
                HeadTarget::Branch { name } if !state.head.is_unborn() => name.clone(),
                HeadTarget::Branch { .. } => {
                    return Err(EngineError::InvalidOperation(
                        "cannot push an unborn branch".to_owned(),
                    ));
                }
                HeadTarget::Detached => {
                    return Err(EngineError::InvalidOperation(
                        "cannot push while HEAD is detached without an explicit branch".to_owned(),
                    ));
                }
            },
        };
        let target_remote = if let Some(remote) = request.remote.as_deref() {
            validate_remote_name(remote)?;
            if !self.remote_exists(repository, remote)? {
                return Err(EngineError::RemoteNotFound(remote.to_owned()));
            }
            Some(remote.to_owned())
        } else if state.tracking.is_some() && !request.set_upstream {
            None
        } else if request.set_upstream {
            let remotes = self.remotes(repository)?;
            if remotes.len() == 1 {
                Some(remotes[0].name.clone())
            } else if remotes.iter().any(|remote| remote.name == "origin") {
                Some("origin".to_owned())
            } else {
                return Err(EngineError::NoUpstream(branch_name));
            }
        } else {
            return Err(EngineError::NoUpstream(branch_name));
        };

        let mut args: Vec<OsString> =
            vec!["push".into(), "--progress".into(), "--porcelain".into()];
        if request.set_upstream {
            args.push("--set-upstream".into());
        }
        if request.force_with_lease {
            args.push("--force-with-lease".into());
        }
        if request.tags {
            args.push("--tags".into());
        }
        if let Some(remote) = target_remote.as_deref() {
            args.push(remote.into());
            args.push(branch_name.into());
        }
        let (stdout, stderr) =
            self.run_sync_command(Some(repository), &args, cancel, on_progress)?;
        let updated_refs = count_push_porcelain_updates(&stdout);
        let remote = target_remote.or_else(|| state.tracking.map(|tracking| tracking.remote));
        let message = redact_url_credentials(if stdout.trim().is_empty() {
            stderr.trim()
        } else {
            stdout.trim()
        });
        Ok(SyncSummary {
            remote,
            updated_refs,
            message,
        })
    }

    /// Pushes a single tag or all local tags to one remote or all configured remotes.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidReferenceName`], [`EngineError::ReferenceNotFound`],
    /// [`EngineError::InvalidRemoteName`], [`EngineError::RemoteNotFound`],
    /// [`EngineError::Cancelled`] or a classified sync error.
    pub fn push_tags(
        &self,
        repository: &Path,
        request: &crate::PushTagsRequest,
        cancel: &AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<SyncSummary, EngineError> {
        self.ensure_repository(repository)?;
        if let Some(tag) = request.tag_name.as_deref() {
            validate_tag_name(tag)?;
            let tag_ref = format!("refs/tags/{tag}");
            let exists = self.run(repository, &["show-ref", "--verify", "--quiet", &tag_ref])?;
            if !exists.success {
                return Err(EngineError::ReferenceNotFound(tag.to_owned()));
            }
        }
        let target_remotes = if let Some(remote) = request.remote.as_deref() {
            validate_remote_name(remote)?;
            if !self.remote_exists(repository, remote)? {
                return Err(EngineError::RemoteNotFound(remote.to_owned()));
            }
            vec![remote.to_owned()]
        } else {
            let remotes = self.remotes(repository)?;
            if remotes.is_empty() {
                return Err(EngineError::RemoteNotFound(
                    "no remotes configured".to_owned(),
                ));
            }
            remotes.into_iter().map(|entry| entry.name).collect()
        };

        let mut total_updates = 0u32;
        let mut messages = Vec::with_capacity(target_remotes.len());
        for remote in &target_remotes {
            if cancel.load(Ordering::Relaxed) {
                return Err(EngineError::Cancelled);
            }
            let mut args: Vec<OsString> =
                vec!["push".into(), "--progress".into(), "--porcelain".into()];
            if let Some(tag) = request.tag_name.as_deref() {
                args.push(remote.into());
                args.push(format!("refs/tags/{tag}").into());
            } else {
                args.push("--tags".into());
                args.push(remote.into());
            }
            let (stdout, stderr) =
                self.run_sync_command(Some(repository), &args, cancel, on_progress)?;
            total_updates = total_updates.saturating_add(count_push_porcelain_updates(&stdout));
            let text = redact_url_credentials(if stdout.trim().is_empty() {
                stderr.trim()
            } else {
                stdout.trim()
            });
            if !text.is_empty() {
                messages.push(text);
            }
        }

        Ok(SyncSummary {
            remote: (target_remotes.len() == 1).then(|| target_remotes[0].clone()),
            updated_refs: total_updates,
            message: messages.join("\n"),
        })
    }

    /// Deletes a branch or tag on the specified remote via `git push <remote> :<ref>`.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidRemoteName`], [`EngineError::RemoteNotFound`],
    /// [`EngineError::InvalidReferenceName`], [`EngineError::Cancelled`] or a
    /// classified sync error.
    pub fn delete_remote_ref(
        &self,
        repository: &Path,
        request: &crate::DeleteRemoteRefRequest,
        cancel: &AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<SyncSummary, EngineError> {
        self.ensure_repository(repository)?;
        validate_remote_name(&request.remote)?;
        if !self.remote_exists(repository, &request.remote)? {
            return Err(EngineError::RemoteNotFound(request.remote.clone()));
        }
        let refspec = match request.kind {
            crate::RemoteRefKind::Branch => {
                validate_branch_name(&request.name)?;
                format!(":refs/heads/{}", request.name)
            }
            crate::RemoteRefKind::Tag => {
                validate_tag_name(&request.name)?;
                format!(":refs/tags/{}", request.name)
            }
        };
        let args: Vec<OsString> = vec![
            "push".into(),
            "--progress".into(),
            "--porcelain".into(),
            request.remote.clone().into(),
            refspec.into(),
        ];
        let (stdout, stderr) =
            self.run_sync_command(Some(repository), &args, cancel, on_progress)?;
        let updated_refs = count_push_porcelain_updates(&stdout);
        let message = redact_url_credentials(if stdout.trim().is_empty() {
            stderr.trim()
        } else {
            stdout.trim()
        });
        Ok(SyncSummary {
            remote: Some(request.remote.clone()),
            updated_refs,
            message,
        })
    }

    pub(super) fn compute_branch_tracking(
        &self,
        repository: &Path,
        head: &HeadInfo,
    ) -> Option<BranchTracking> {
        let HeadTarget::Branch { name } = &head.target else {
            return None;
        };
        if head.is_unborn() {
            return None;
        }
        let upstream_out = self
            .run(
                repository,
                &[
                    "rev-parse",
                    "--abbrev-ref",
                    "--symbolic-full-name",
                    "@{upstream}",
                ],
            )
            .ok()?;
        if !upstream_out.success {
            return None;
        }
        let upstream = trim_lossy(&upstream_out.stdout);
        if upstream.is_empty() {
            return None;
        }
        let counts_out = self
            .run(
                repository,
                &["rev-list", "--left-right", "--count", "HEAD...@{upstream}"],
            )
            .ok()?;
        if !counts_out.success {
            return None;
        }
        let counts = trim_lossy(&counts_out.stdout);
        let mut parts = counts.split_whitespace();
        let ahead = parts.next()?.parse::<u32>().ok()?;
        let behind = parts.next()?.parse::<u32>().ok()?;
        let remote = self
            .run(
                repository,
                &["config", "--get", &format!("branch.{name}.remote")],
            )
            .ok()
            .filter(|output| output.success)
            .map(|output| trim_lossy(&output.stdout))
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| upstream.split('/').next().unwrap_or_default().to_owned());
        Some(BranchTracking {
            upstream,
            remote,
            ahead,
            behind,
        })
    }

    fn remote_exists(&self, repository: &Path, name: &str) -> Result<bool, EngineError> {
        let output = self.run(repository, &["remote"])?;
        if !output.success {
            return Err(command_failed(&output));
        }
        Ok(String::from_utf8_lossy(&output.stdout)
            .lines()
            .any(|line| line.trim() == name))
    }

    /// Initializes a new Git repository at `path`.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidPath`] if `path` is empty,
    /// [`EngineError::InvalidOperation`] if `path` already contains `.git`,
    /// or a command/I/O error if `git init` fails.
    pub fn init_repository(
        &self,
        path: &Path,
        initial_branch: Option<&str>,
    ) -> Result<(), EngineError> {
        if path.as_os_str().is_empty() {
            return Err(EngineError::InvalidPath("path cannot be empty".to_owned()));
        }
        if path.join(".git").exists() {
            return Err(EngineError::InvalidOperation(
                "directory is already a git repository".to_owned(),
            ));
        }
        if let Some(branch) = initial_branch.filter(|value| !value.trim().is_empty()) {
            validate_branch_name(branch)?;
        }
        if !path.exists() {
            std::fs::create_dir_all(path)?;
        } else if !path.is_dir() {
            return Err(EngineError::InvalidPath(format!(
                "{} is not a directory",
                path.display()
            )));
        }

        let mut args: Vec<OsString> = vec!["init".into()];
        if let Some(branch) = initial_branch.filter(|value| !value.trim().is_empty()) {
            args.push("--initial-branch".into());
            args.push(branch.into());
        }
        let output = self
            .command(Some(path))
            .args(&args)
            .output()
            .map_err(map_spawn_error)?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
            return Err(EngineError::CommandFailed {
                code: output.status.code(),
                stderr,
            });
        }
        Ok(())
    }

    /// Clones a Git repository with live progress and cooperative cancellation.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidRemoteUrl`] for invalid URLs,
    /// [`EngineError::InvalidPath`] when the destination is empty or non-empty,
    /// [`EngineError::Cancelled`] when cancelled, or a classified sync error.
    pub fn clone_repository(
        &self,
        request: &CloneRequest,
        cancel: &AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<(), EngineError> {
        validate_remote_url(&request.url)?;
        if request.destination.as_os_str().is_empty() {
            return Err(EngineError::InvalidPath(
                "destination cannot be empty".to_owned(),
            ));
        }
        let destination_existed = request.destination.exists();
        if destination_existed {
            let is_non_empty = std::fs::read_dir(&request.destination)
                .map_err(EngineError::Io)?
                .next()
                .is_some();
            if is_non_empty {
                return Err(EngineError::InvalidPath(format!(
                    "{} is not empty",
                    request.destination.display()
                )));
            }
        }
        if let Some(branch) = request.branch.as_deref().filter(|b| !b.trim().is_empty()) {
            validate_revision_arg(branch)?;
        }

        let mut args: Vec<OsString> = vec!["clone".into(), "--progress".into()];
        if let Some(branch) = request.branch.as_deref().filter(|b| !b.trim().is_empty()) {
            args.push("--branch".into());
            args.push(branch.into());
        }
        if let Some(depth) = request.depth.filter(|value| *value > 0) {
            args.push("--depth".into());
            args.push(depth.to_string().into());
        }
        args.push("--".into());
        args.push(request.url.as_str().into());
        args.push(request.destination.as_os_str().to_os_string());

        let result = self.run_sync_command(None, &args, cancel, on_progress);
        if matches!(result, Err(EngineError::Cancelled)) {
            if !destination_existed {
                let _ = std::fs::remove_dir_all(&request.destination);
            } else if let Ok(entries) = std::fs::read_dir(&request.destination) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if path.is_dir() {
                        let _ = std::fs::remove_dir_all(&path);
                    } else {
                        let _ = std::fs::remove_file(&path);
                    }
                }
            }
        }
        result?;
        on_progress(SyncProgress {
            phase: crate::SyncPhase::Done,
            percent: Some(100),
            current: None,
            total: None,
            message: String::new(),
        });
        Ok(())
    }

    fn run_sync_command(
        &self,
        repository: Option<&Path>,
        args: &[OsString],
        cancel: &AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<(String, String), EngineError> {
        if cancel.load(Ordering::Relaxed) {
            return Err(EngineError::Cancelled);
        }
        let mut cmd = self.command(repository);
        cmd.args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt as _;
            cmd.process_group(0);
        }
        let mut child = cmd.spawn().map_err(map_spawn_error)?;

        let stdout_handle = child.stdout.take().map(|mut stdout| {
            thread::spawn(move || {
                let mut buf = Vec::new();
                let _ = stdout.read_to_end(&mut buf);
                String::from_utf8_lossy(&buf).into_owned()
            })
        });

        let (tx, rx) = mpsc::channel::<String>();
        let stderr_handle = child.stderr.take().map(|mut stderr| {
            thread::spawn(move || {
                let mut buf = [0u8; 4096];
                let mut pending = Vec::new();
                loop {
                    let read = match stderr.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => n,
                    };
                    for &byte in &buf[..read] {
                        if byte == b'\r' || byte == b'\n' {
                            if !pending.is_empty() {
                                let line = String::from_utf8_lossy(&pending).into_owned();
                                pending.clear();
                                let _ = tx.send(line);
                            }
                        } else {
                            pending.push(byte);
                        }
                    }
                }
                if !pending.is_empty() {
                    let line = String::from_utf8_lossy(&pending).into_owned();
                    let _ = tx.send(line);
                }
            })
        });

        const MAX_STDERR_BYTES: usize = 16 * 1024;
        let mut stderr_collected = String::new();
        let mut channel_closed = false;
        let status = loop {
            if cancel.load(Ordering::Relaxed) {
                kill_child_process_group(&mut child);
                if let Some(handle) = stderr_handle {
                    let _ = handle.join();
                }
                if let Some(handle) = stdout_handle {
                    let _ = handle.join();
                }
                return Err(EngineError::Cancelled);
            }
            if !channel_closed {
                match rx.recv_timeout(Duration::from_millis(50)) {
                    Ok(line) => {
                        if let Some(progress) = parse_git_progress_line(&line) {
                            on_progress(progress);
                        }
                        if stderr_collected.len() < MAX_STDERR_BYTES {
                            if !stderr_collected.is_empty() {
                                stderr_collected.push('\n');
                            }
                            stderr_collected.push_str(&line);
                        }
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                    Err(mpsc::RecvTimeoutError::Disconnected) => {
                        channel_closed = true;
                    }
                }
            }
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) => {
                    if channel_closed {
                        thread::sleep(Duration::from_millis(25));
                    }
                }
                Err(error) => {
                    if let Some(handle) = stderr_handle {
                        let _ = handle.join();
                    }
                    if let Some(handle) = stdout_handle {
                        let _ = handle.join();
                    }
                    return Err(EngineError::Io(error));
                }
            }
        };

        while let Ok(line) = rx.try_recv() {
            if let Some(progress) = parse_git_progress_line(&line) {
                on_progress(progress);
            }
            if stderr_collected.len() < MAX_STDERR_BYTES {
                if !stderr_collected.is_empty() {
                    stderr_collected.push('\n');
                }
                stderr_collected.push_str(&line);
            }
        }
        if let Some(handle) = stderr_handle {
            let _ = handle.join();
        }
        let stdout_collected = stdout_handle
            .and_then(|handle| handle.join().ok())
            .unwrap_or_default();

        if status.success() {
            Ok((stdout_collected, stderr_collected))
        } else {
            Err(classify_sync_error(
                &stderr_collected,
                &stdout_collected,
                status.code(),
            ))
        }
    }
}

/// Terminates a spawned Git child and any helper subprocesses (e.g. `git-remote-http`).
fn kill_child_process_group(child: &mut std::process::Child) {
    #[cfg(unix)]
    {
        let pgid = format!("-{}", child.id());
        let _ = Command::new("kill")
            .args(["-KILL", "--", &pgid])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn count_ref_updates(stderr: &str) -> u32 {
    stderr
        .lines()
        .filter(|line| {
            let trimmed = line.trim();
            trimmed.contains(" -> ")
                && (trimmed.starts_with('*')
                    || trimmed.starts_with('+')
                    || trimmed.starts_with('-')
                    || trimmed
                        .chars()
                        .next()
                        .is_some_and(|ch| ch.is_ascii_hexdigit()))
        })
        .count() as u32
}

fn count_push_porcelain_updates(stdout: &str) -> u32 {
    stdout
        .lines()
        .filter(|line| {
            let first = line.as_bytes().first().copied();
            matches!(first, Some(b' ' | b'+' | b'-' | b'*' | b't')) && line.contains('\t')
        })
        .count() as u32
}

pub(super) fn classify_sync_error(stderr: &str, stdout: &str, code: Option<i32>) -> EngineError {
    let combined = format!("{}\n{}", stderr.trim(), stdout.trim());
    let redacted = redact_url_credentials(combined.trim());
    let lower = redacted.to_lowercase();

    if lower.contains("authentication failed")
        || lower.contains("permission denied (publickey")
        || lower.contains("could not read username")
        || lower.contains("could not read password")
        || lower.contains("terminal prompts disabled")
        || lower.contains("host key verification failed")
        || lower.contains("returned error: 401")
        || lower.contains("returned error: 403")
        || lower.contains("access denied")
    {
        return EngineError::AuthenticationFailed(redacted);
    }
    if lower.contains("pre-receive hook declined")
        || lower.contains("update hook declined")
        || lower.contains("hook declined")
        || lower.contains("pre-push hook")
    {
        return EngineError::HookFailed(redacted);
    }
    if lower.contains("non-fast-forward")
        || lower.contains("[rejected]")
        || lower.contains("fetch first")
        || lower.contains("stale info")
        || lower.contains("not possible to fast-forward")
        || lower.contains("cannot fast-forward")
        || lower.contains("updates were rejected")
        || lower.contains("tip of your current branch is behind")
    {
        return EngineError::NonFastForward(redacted);
    }
    if lower.contains("has no upstream branch")
        || lower.contains("no tracking information for the current branch")
        || lower.contains("there is no tracking information")
    {
        return EngineError::NoUpstream(redacted);
    }
    if lower.contains("would be overwritten by merge")
        || lower.contains("local changes to the following files would be overwritten")
        || lower.contains("automatic merge failed")
        || lower.contains("conflict (")
        || lower.contains("could not apply")
    {
        return EngineError::CheckoutConflict(redacted);
    }
    if lower.contains("could not resolve host")
        || lower.contains("failed to connect")
        || lower.contains("connection refused")
        || lower.contains("connection timed out")
        || lower.contains("operation timed out")
        || lower.contains("network is unreachable")
        || lower.contains("ssl certificate problem")
        || lower.contains("unable to access")
        || lower.contains("the remote end hung up unexpectedly")
        || lower.contains("early eof")
        || lower.contains("name or service not known")
        || lower.contains("temporary failure in name resolution")
        || lower.contains("could not read from remote repository")
    {
        return EngineError::NetworkError(redacted);
    }
    EngineError::CommandFailed {
        code,
        stderr: redacted,
    }
}
