use super::*;

impl GitCliEngine {
    pub(super) fn head_info_impl(&self, repository: &Path) -> Result<HeadInfo, EngineError> {
        self.ensure_repository(repository)?;

        let symbolic = self.run(repository, &["symbolic-ref", "--quiet", "HEAD"])?;
        let target = if symbolic.success {
            let full_name = String::from_utf8_lossy(&symbolic.stdout).trim().to_owned();
            let name = full_name
                .strip_prefix("refs/heads/")
                .unwrap_or(&full_name)
                .to_owned();
            HeadTarget::Branch { name }
        } else if symbolic.code == Some(1) {
            HeadTarget::Detached
        } else {
            return Err(EngineError::CommandFailed {
                code: symbolic.code,
                stderr: trim_lossy(&symbolic.stderr),
            });
        };

        let commit = self.run(
            repository,
            &["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
        )?;
        let oid = if commit.success {
            let value = trim_lossy(&commit.stdout);
            if value.is_empty() { None } else { Some(value) }
        } else if matches!(target, HeadTarget::Branch { .. }) {
            None
        } else {
            return Err(EngineError::CommandFailed {
                code: commit.code,
                stderr: trim_lossy(&commit.stderr),
            });
        };

        Ok(HeadInfo { oid, target })
    }

    pub(super) fn repository_info_impl(
        &self,
        repository: &Path,
    ) -> Result<RepositoryInfo, EngineError> {
        self.ensure_repository(repository)?;
        let bare = self.run(repository, &["rev-parse", "--is-bare-repository"])?;
        if bare.success && trim_lossy(&bare.stdout) == "true" {
            return Err(EngineError::BareRepository);
        }
        let toplevel = self.run(repository, &["rev-parse", "--show-toplevel"])?;
        if !toplevel.success {
            let stderr = trim_lossy(&toplevel.stderr);
            if stderr.contains("this operation must be run in a work tree") {
                return Err(EngineError::BareRepository);
            }
            return Err(EngineError::CommandFailed {
                code: toplevel.code,
                stderr,
            });
        }
        let root_bytes = trim_trailing_newline(&toplevel.stdout);
        let root_path = PathBuf::from(os_string_from_bytes(root_bytes));
        let root = std::fs::canonicalize(&root_path)?;
        let git_dir = self.git_dir(repository)?;
        let name = root
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| root.display().to_string());
        Ok(RepositoryInfo {
            root,
            git_dir,
            name,
        })
    }

    pub(super) fn repository_state_impl(
        &self,
        repository: &Path,
    ) -> Result<RepositoryState, EngineError> {
        let head = self.head_info(repository)?;
        let git_dir = self.git_dir(repository)?;
        let tracking = self.compute_branch_tracking(repository, &head);
        Ok(RepositoryState {
            head,
            operation: detect_operation(&git_dir),
            tracking,
        })
    }

    pub(super) fn refs_impl(&self, repository: &Path) -> Result<Vec<RefInfo>, EngineError> {
        self.ensure_repository(repository)?;
        let head_branch = match self.head_info(repository)?.target {
            HeadTarget::Branch { name } => Some(format!("refs/heads/{name}")),
            HeadTarget::Detached => None,
        };
        let output = self.run(
            repository,
            &[
                "for-each-ref",
                "--format=%(refname)%00%(objectname)%00%(objecttype)%00%(*objectname)%00%(creatordate:unix)%00%(contents:subject)",
                "refs/",
            ],
        )?;
        if !output.success {
            return Err(EngineError::CommandFailed {
                code: output.code,
                stderr: trim_lossy(&output.stderr),
            });
        }
        let mut refs = Vec::new();
        for line in output.stdout.split(|byte| *byte == b'\n') {
            if line.is_empty() {
                continue;
            }
            let fields: Vec<&[u8]> = line.split(|byte| *byte == 0).collect();
            if fields.len() < 4 {
                continue;
            }
            let full_name = String::from_utf8_lossy(fields[0]).into_owned();
            if !full_name.starts_with("refs/") {
                continue;
            }
            let kind = classify_ref(&full_name);
            let name = short_ref_name(&full_name, kind);
            let object_oid = String::from_utf8_lossy(fields[1]).into_owned();
            let object_type = String::from_utf8_lossy(fields[2]).into_owned();
            let peeled_oid = String::from_utf8_lossy(fields[3]).into_owned();
            let target_oid = (!object_oid.is_empty()).then_some(object_oid.clone());
            let commit_oid = if object_type == "commit" {
                Some(object_oid)
            } else if !peeled_oid.is_empty() {
                Some(peeled_oid)
            } else {
                None
            };
            let (is_annotated, tag_message, tagger_date) = if kind == RefKind::Tag {
                let annotated = object_type == "tag";
                let message = if annotated {
                    fields
                        .get(5)
                        .map(|raw| String::from_utf8_lossy(raw))
                        .and_then(|text| crate::refs::extract_tag_subject(&text))
                } else {
                    None
                };
                let date = fields
                    .get(4)
                    .and_then(|raw| String::from_utf8_lossy(raw).trim().parse::<i64>().ok());
                (annotated, message, date)
            } else {
                (false, None, None)
            };
            let is_head = head_branch.as_deref() == Some(full_name.as_str());
            refs.push(RefInfo {
                name,
                full_name,
                kind,
                target_oid,
                commit_oid,
                is_head,
                is_annotated,
                tag_message,
                tagger_date,
            });
        }
        RefInfo::sort(&mut refs);
        Ok(refs)
    }

    pub(super) fn status_impl(&self, repository: &Path) -> Result<StatusReport, EngineError> {
        self.ensure_repository(repository)?;
        let output = self.run(
            repository,
            &[
                "status",
                "--porcelain=v2",
                "-z",
                "--untracked-files=all",
                "--renames",
                "--no-ignored",
            ],
        )?;
        if !output.success {
            return Err(EngineError::CommandFailed {
                code: output.code,
                stderr: trim_lossy(&output.stderr),
            });
        }
        let entries = parse_porcelain_status(&output.stdout)?;
        Ok(StatusReport::from_entries(entries))
    }

    pub(super) fn log_impl(
        &self,
        repository: &Path,
        query: &LogQuery,
    ) -> Result<LogPage, EngineError> {
        self.ensure_repository(repository)?;
        let head = self.run(
            repository,
            &["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
        )?;
        let limit = query.effective_limit() as usize;
        let offset = query.cursor.offset as usize;
        let skip_arg = format!("--skip={offset}");
        let max_count_arg = format!("--max-count={}", limit.saturating_add(1));
        let mut args: Vec<&str> = vec![
            "log",
            "-z",
            "--date-order",
            &skip_arg,
            &max_count_arg,
            LOG_FORMAT,
        ];
        if query.scope == crate::LogScope::All {
            let refs = self.run(
                repository,
                &[
                    "for-each-ref",
                    "--count=1",
                    "refs/heads",
                    "refs/remotes",
                    "refs/tags",
                ],
            )?;
            let has_refs = refs.success && !refs.stdout.trim_ascii().is_empty();
            if !head.success && !has_refs {
                return Ok(LogPage {
                    commits: Vec::new(),
                    next_cursor: None,
                });
            }
            args.push("--branches");
            args.push("--remotes");
            args.push("--tags");
            if head.success {
                args.push("HEAD");
            }
        } else {
            if !head.success {
                return Ok(LogPage {
                    commits: Vec::new(),
                    next_cursor: None,
                });
            }
            args.push("HEAD");
        }
        let output = self.run(repository, &args)?;
        if !output.success {
            return Err(EngineError::CommandFailed {
                code: output.code,
                stderr: trim_lossy(&output.stderr),
            });
        }

        let mut records = Vec::new();
        for record in output.stdout.split(|byte| *byte == 0) {
            if record.is_empty() {
                continue;
            }
            records.push(parse_log_record(record)?);
        }
        let has_more = records.len() > limit;
        let mut lanes = query.cursor.lanes.clone();
        let mut rows = Vec::new();
        for summary in records.into_iter().take(limit) {
            let assignment = assign_lane(&mut lanes, &summary.oid, &summary.parent_oids);
            rows.push(LogRow {
                commit: summary,
                lane: assignment.lane,
                graph: assignment.graph,
            });
        }
        let next_cursor = if has_more {
            Some(crate::LogCursor {
                version: crate::LOG_CURSOR_VERSION,
                offset: offset.saturating_add(rows.len()).min(u32::MAX as usize) as u32,
                lanes,
            })
        } else {
            None
        };
        Ok(LogPage {
            commits: rows,
            next_cursor,
        })
    }

    pub(super) fn search_commits_impl(
        &self,
        repository: &Path,
        needle_lower: &str,
        offset: usize,
        limit: usize,
        cancel: &AtomicBool,
    ) -> Result<(Vec<CommitSummary>, bool), EngineError> {
        self.ensure_repository(repository)?;
        if cancel.load(Ordering::Relaxed) {
            return Ok((Vec::new(), false));
        }
        let head = self.head_commit_oid(repository)?;
        let refs = self.run(
            repository,
            &[
                "for-each-ref",
                "--count=1",
                "refs/heads",
                "refs/remotes",
                "refs/tags",
            ],
        )?;
        let has_refs = refs.success && !refs.stdout.trim_ascii().is_empty();
        if head.is_none() && !has_refs {
            return Ok((Vec::new(), false));
        }
        let mut args: Vec<&str> = vec![
            "log",
            "-z",
            "--date-order",
            LOG_FORMAT,
            "--branches",
            "--remotes",
            "--tags",
        ];
        if head.is_some() {
            args.push("HEAD");
        }
        let mut child = self
            .command(Some(repository))
            .args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(map_spawn_error)?;

        let mut matched = 0usize;
        let mut results = Vec::with_capacity(limit);
        let mut has_more = false;
        let mut cancelled = false;
        let mut record = Vec::new();
        let mut parse_error: Option<EngineError> = None;

        if let Some(stdout) = child.stdout.take() {
            let mut reader = BufReader::new(stdout);
            loop {
                if cancel.load(Ordering::Relaxed) {
                    cancelled = true;
                    break;
                }
                record.clear();
                let read = match reader.read_until(0, &mut record) {
                    Ok(read) => read,
                    Err(error) => {
                        parse_error = Some(EngineError::Io(error));
                        break;
                    }
                };
                if read == 0 {
                    break;
                }
                let raw = trim_trailing_nul(&record);
                if raw.is_empty() {
                    continue;
                }
                let summary = match parse_log_record(raw) {
                    Ok(summary) => summary,
                    Err(error) => {
                        parse_error = Some(error);
                        break;
                    }
                };
                let is_match = summary.oid.to_lowercase().starts_with(needle_lower)
                    || summary.summary.to_lowercase().contains(needle_lower)
                    || summary.message.to_lowercase().contains(needle_lower)
                    || summary.author_name.to_lowercase().contains(needle_lower)
                    || summary.author_email.to_lowercase().contains(needle_lower);
                if !is_match {
                    continue;
                }
                if matched < offset {
                    matched += 1;
                    continue;
                }
                if results.len() == limit {
                    has_more = true;
                    break;
                }
                results.push(summary);
                matched += 1;
            }
        }

        if cancelled || has_more || parse_error.is_some() {
            let _ = child.kill();
            let _ = child.wait();
            if let Some(error) = parse_error {
                return Err(error);
            }
            if cancelled {
                return Ok((Vec::new(), false));
            }
            return Ok((results, has_more));
        }

        let output = child.wait_with_output().map_err(EngineError::Io)?;
        if !output.status.success() {
            return Err(EngineError::CommandFailed {
                code: output.status.code(),
                stderr: trim_lossy(&output.stderr),
            });
        }
        Ok((results, has_more))
    }

    /// Filters commit history using literal case-insensitive author, pickaxe (`-S`),
    /// pathspec, and text matching with cooperative cancellation and process-group kill.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::Cancelled`] when cancelled, [`EngineError::InvalidOperation`]
    /// for oversized or control-character filters, [`EngineError::InvalidPath`] for unsafe
    /// pathspecs, or a Git error.
    pub fn filter_commits(
        &self,
        repository: &Path,
        query: &crate::CommitFilterQuery,
        cancel: &AtomicBool,
    ) -> Result<crate::FilteredCommitsPage, EngineError> {
        self.ensure_repository(repository)?;
        if cancel.load(Ordering::Relaxed) {
            return Err(EngineError::Cancelled);
        }

        let validate_field =
            |value: &Option<String>, label: &str| -> Result<Option<String>, EngineError> {
                let Some(raw) = value.as_deref() else {
                    return Ok(None);
                };
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    return Ok(None);
                }
                if trimmed.len() > 1024 || trimmed.chars().any(char::is_control) {
                    return Err(EngineError::InvalidOperation(format!(
                        "{label} filter must be at most 1024 bytes without control characters"
                    )));
                }
                Ok(Some(trimmed.to_owned()))
            };

        let text = validate_field(&query.text, "text")?;
        let author = validate_field(&query.author, "author")?;
        let path = validate_field(&query.path, "path")?;
        let pickaxe = validate_field(&query.pickaxe, "pickaxe")?;

        if let Some(raw_path) = path.as_deref() {
            if raw_path.starts_with('/') || raw_path.starts_with('\\') {
                return Err(EngineError::InvalidPath(
                    "filter path must be repository-relative".to_owned(),
                ));
            }
            let path_buf = Path::new(raw_path);
            if path_buf.is_absolute()
                || path_buf
                    .components()
                    .any(|component| matches!(component, std::path::Component::ParentDir))
            {
                return Err(EngineError::InvalidPath(
                    "filter path must stay within the repository worktree".to_owned(),
                ));
            }
        }

        if text.is_none() && author.is_none() && path.is_none() && pickaxe.is_none() {
            return Ok(crate::FilteredCommitsPage {
                commits: Vec::new(),
                next_offset: None,
            });
        }

        let head = self.head_commit_oid(repository)?;
        if query.scope == crate::LogScope::All {
            let refs = self.run(
                repository,
                &[
                    "for-each-ref",
                    "--count=1",
                    "refs/heads",
                    "refs/remotes",
                    "refs/tags",
                ],
            )?;
            let has_refs = refs.success && !refs.stdout.trim_ascii().is_empty();
            if head.is_none() && !has_refs {
                return Ok(crate::FilteredCommitsPage {
                    commits: Vec::new(),
                    next_offset: None,
                });
            }
        } else if head.is_none() {
            return Ok(crate::FilteredCommitsPage {
                commits: Vec::new(),
                next_offset: None,
            });
        }

        let mut args: Vec<OsString> = vec![
            "log".into(),
            "-z".into(),
            "--date-order".into(),
            LOG_FORMAT.into(),
            "--fixed-strings".into(),
            "--regexp-ignore-case".into(),
        ];
        if let Some(author_filter) = author.as_deref() {
            args.push(format!("--author={author_filter}").into());
        }
        if let Some(pickaxe_filter) = pickaxe.as_deref() {
            args.push(format!("-S{pickaxe_filter}").into());
        }
        if query.scope == crate::LogScope::All {
            args.push("--branches".into());
            args.push("--remotes".into());
            args.push("--tags".into());
            if head.is_some() {
                args.push("HEAD".into());
            }
        } else {
            args.push("HEAD".into());
        }
        if let Some(path_filter) = path.as_deref() {
            args.push("--".into());
            args.push(path_filter.into());
        }

        let mut cmd = self.command(Some(repository));
        cmd.args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt as _;
            cmd.process_group(0);
        }
        let mut child = cmd.spawn().map_err(map_spawn_error)?;

        let (tx, rx) = mpsc::sync_channel::<Result<Vec<u8>, std::io::Error>>(64);
        let stdout_handle = child.stdout.take().map(|stdout| {
            thread::spawn(move || {
                let mut reader = BufReader::new(stdout);
                let mut buf = Vec::new();
                loop {
                    buf.clear();
                    match reader.read_until(0, &mut buf) {
                        Ok(0) => break,
                        Ok(_) => {
                            let len = trim_trailing_nul(&buf).len();
                            if len == 0 {
                                continue;
                            }
                            let record = buf[..len].to_vec();
                            if tx.send(Ok(record)).is_err() {
                                break;
                            }
                        }
                        Err(err) => {
                            let _ = tx.send(Err(err));
                            break;
                        }
                    }
                }
            })
        });

        const MAX_STDERR_BYTES: usize = 16 * 1024;
        let stderr_handle = child.stderr.take().map(|mut stderr| {
            thread::spawn(move || {
                let mut buf = Vec::new();
                let mut chunk = [0u8; 4096];
                loop {
                    match stderr.read(&mut chunk) {
                        Ok(0) | Err(_) => break,
                        Ok(read) => {
                            if buf.len() < MAX_STDERR_BYTES {
                                let remaining = MAX_STDERR_BYTES.saturating_sub(buf.len());
                                buf.extend_from_slice(&chunk[..read.min(remaining)]);
                            }
                        }
                    }
                }
                buf
            })
        });

        let limit = query.effective_limit() as usize;
        let offset = query.offset as usize;
        let needle_lower = text.map(|value| value.to_lowercase());
        let mut matched = 0usize;
        let mut commits = Vec::with_capacity(limit);
        let mut has_more = false;
        let mut cancelled = false;
        let mut parse_error: Option<EngineError> = None;

        loop {
            if cancel.load(Ordering::Relaxed) {
                cancelled = true;
                break;
            }
            match rx.recv_timeout(Duration::from_millis(50)) {
                Ok(Ok(raw)) => {
                    let summary = match parse_log_record(&raw) {
                        Ok(summary) => summary,
                        Err(error) => {
                            parse_error = Some(error);
                            break;
                        }
                    };
                    if let Some(needle) = needle_lower.as_deref() {
                        let is_match = summary.oid.to_lowercase().starts_with(needle)
                            || summary.summary.to_lowercase().contains(needle)
                            || summary.message.to_lowercase().contains(needle)
                            || summary.author_name.to_lowercase().contains(needle)
                            || summary.author_email.to_lowercase().contains(needle);
                        if !is_match {
                            continue;
                        }
                    }
                    if matched < offset {
                        matched += 1;
                        continue;
                    }
                    if commits.len() == limit {
                        has_more = true;
                        break;
                    }
                    commits.push(summary);
                    matched += 1;
                }
                Ok(Err(err)) => {
                    parse_error = Some(EngineError::Io(err));
                    break;
                }
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }

        drop(rx);

        if cancelled || has_more || parse_error.is_some() {
            kill_child_process_group(&mut child);
            if let Some(handle) = stdout_handle {
                let _ = handle.join();
            }
            if let Some(handle) = stderr_handle {
                let _ = handle.join();
            }
            if cancelled {
                return Err(EngineError::Cancelled);
            }
            if let Some(error) = parse_error {
                return Err(error);
            }
            let next_offset = offset.saturating_add(commits.len()).min(u32::MAX as usize) as u32;
            return Ok(crate::FilteredCommitsPage {
                commits,
                next_offset: Some(next_offset),
            });
        }

        if let Some(handle) = stdout_handle {
            let _ = handle.join();
        }
        let stderr_bytes = stderr_handle
            .and_then(|handle| handle.join().ok())
            .unwrap_or_default();
        let status = child.wait().map_err(EngineError::Io)?;
        if !status.success() {
            return Err(EngineError::CommandFailed {
                code: status.code(),
                stderr: trim_lossy(&stderr_bytes),
            });
        }
        Ok(crate::FilteredCommitsPage {
            commits,
            next_offset: None,
        })
    }

    pub(super) fn commit_diff_impl(
        &self,
        repository: &Path,
        oid: &str,
        limits: &DiffLimits,
    ) -> Result<CommitDiff, EngineError> {
        validate_oid(oid)?;
        self.ensure_repository(repository)?;
        let summary = self.commit_summary(repository, oid)?;
        let base_oid = summary.parent_oids.first().cloned();
        let metas = self.diff_metadata(repository, oid, base_oid.as_deref())?;
        let mut files = Vec::with_capacity(metas.len());
        for meta in metas {
            files.push(self.build_commit_file_diff(
                repository,
                oid,
                base_oid.as_deref(),
                &meta,
                limits,
            )?);
        }
        Ok(CommitDiff {
            commit: summary,
            base_oid,
            files,
        })
    }

    pub(super) fn compare_revisions_impl(
        &self,
        repository: &Path,
        base_ref: &str,
        head_ref: &str,
        limits: &DiffLimits,
    ) -> Result<crate::RangeDiff, EngineError> {
        validate_revision_arg(base_ref)?;
        validate_revision_arg(head_ref)?;
        self.ensure_repository(repository)?;
        let base_oid = self.resolve_revision_oid(repository, base_ref)?;
        let head_oid = self.resolve_revision_oid(repository, head_ref)?;
        let base = self.commit_summary(repository, &base_oid)?;
        let head = self.commit_summary(repository, &head_oid)?;
        let metas = self.diff_metadata(repository, &head.oid, Some(&base.oid))?;
        let state_token = format!("{}..{}", base.oid, head.oid);
        let mut files = Vec::with_capacity(metas.len());
        for meta in metas {
            files.push(self.build_tree_file_diff(
                repository,
                &head.oid,
                Some(&base.oid),
                &state_token,
                &meta,
                limits,
            )?);
        }
        Ok(crate::RangeDiff { base, head, files })
    }

    pub(super) fn resolve_revision_oid(
        &self,
        repository: &Path,
        revision: &str,
    ) -> Result<String, EngineError> {
        validate_revision_arg(revision)?;
        let spec = format!("{revision}^{{commit}}");
        let output = self.run(repository, &["rev-parse", "--verify", &spec])?;
        if !output.success {
            return Err(EngineError::ReferenceNotFound(revision.to_owned()));
        }
        Ok(trim_lossy(&output.stdout))
    }

    fn build_commit_file_diff(
        &self,
        repository: &Path,
        oid: &str,
        base_oid: Option<&str>,
        meta: &FileMeta,
        limits: &DiffLimits,
    ) -> Result<FileDiff, EngineError> {
        self.build_tree_file_diff(repository, oid, base_oid, oid, meta, limits)
    }

    fn build_tree_file_diff(
        &self,
        repository: &Path,
        oid: &str,
        base_oid: Option<&str>,
        state_token: &str,
        meta: &FileMeta,
        limits: &DiffLimits,
    ) -> Result<FileDiff, EngineError> {
        let path = if meta.status == FileChangeKind::Deleted {
            meta.old_path.clone().or_else(|| meta.new_path.clone())
        } else {
            meta.new_path.clone().or_else(|| meta.old_path.clone())
        }
        .unwrap_or_else(|| RawPath::from_bytes(Vec::new()));
        let old_path = if matches!(
            meta.status,
            FileChangeKind::Renamed | FileChangeKind::Copied
        ) {
            meta.old_path
                .clone()
                .filter(|old| old.as_bytes() != path.as_bytes())
        } else {
            None
        };
        let patch_args = self.patch_args(oid, base_oid, meta);
        let patch_output = self.run(repository, &patch_args)?;
        if !patch_output.success {
            return Err(EngineError::CommandFailed {
                code: patch_output.code,
                stderr: trim_lossy(&patch_output.stderr),
            });
        }
        let is_binary = contains_binary_marker(&patch_output.stdout);
        if is_binary {
            return Ok(FileDiff {
                path,
                old_path,
                status: meta.status,
                side: DiffSide::Commit,
                base_oid: base_oid.map(ToOwned::to_owned),
                state_token: state_token.to_owned(),
                is_binary: true,
                encoding_lossy: false,
                truncated: false,
                total_lines: None,
                hunks: Vec::new(),
            });
        }
        let parsed = parse_unified_patch(&patch_output.stdout, DiffSide::Commit, limits);
        Ok(FileDiff {
            path,
            old_path,
            status: meta.status,
            side: DiffSide::Commit,
            base_oid: base_oid.map(ToOwned::to_owned),
            state_token: state_token.to_owned(),
            is_binary: false,
            encoding_lossy: parsed.encoding_lossy,
            truncated: parsed.truncated,
            total_lines: Some(parsed.total_lines),
            hunks: parsed.hunks,
        })
    }

    /// Reads paginated history for a single file, following renames.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidPath`] for empty paths,
    /// [`EngineError::InvalidOperation`] for invalid revisions, or a Git error.
    pub fn file_history(
        &self,
        repository: &Path,
        path: &RawPath,
        revision: Option<&str>,
        limit: u32,
        offset: u32,
    ) -> Result<crate::FileHistoryPage, EngineError> {
        self.ensure_repository(repository)?;
        if path.as_bytes().is_empty() {
            return Err(EngineError::InvalidPath("path cannot be empty".to_owned()));
        }
        if let Some(rev) = revision.filter(|value| !value.trim().is_empty()) {
            validate_revision_arg(rev)?;
        }
        let effective_limit = limit.clamp(1, crate::MAX_FILE_HISTORY_LIMIT);
        let fetch_limit = offset.saturating_add(effective_limit).saturating_add(1);
        let mut args: Vec<OsString> = vec![
            "log".into(),
            "--follow".into(),
            "--name-status".into(),
            "-z".into(),
            crate::FILE_HISTORY_FORMAT.into(),
            "-n".into(),
            fetch_limit.to_string().into(),
        ];
        if let Some(rev) = revision.filter(|value| !value.trim().is_empty()) {
            args.push(rev.into());
        }
        args.push("--".into());
        args.push(os_string_from_bytes(path.as_bytes()));

        let output = self.run(repository, &args)?;
        if !output.success {
            let stderr = trim_lossy(&output.stderr);
            let lower = stderr.to_ascii_lowercase();
            if lower.contains("does not have any commits yet")
                || lower.contains("bad default revision")
            {
                return Ok(crate::FileHistoryPage {
                    entries: Vec::new(),
                    next_offset: None,
                });
            }
            return Err(EngineError::CommandFailed {
                code: output.code,
                stderr,
            });
        }
        let all_entries = crate::parse_file_history_log(&output.stdout, path);
        let skip = (offset as usize).min(all_entries.len());
        let mut entries: Vec<_> = all_entries.into_iter().skip(skip).collect();
        let next_offset = if entries.len() > effective_limit as usize {
            entries.truncate(effective_limit as usize);
            Some(offset.saturating_add(effective_limit))
        } else {
            None
        };
        Ok(crate::FileHistoryPage {
            entries,
            next_offset,
        })
    }

    /// Reads the diff of a single file within a commit against its first parent.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidObjectId`], [`EngineError::ObjectNotFound`]
    /// or a Git error when the file diff cannot be produced.
    pub fn file_commit_diff(
        &self,
        repository: &Path,
        oid: &str,
        path: &RawPath,
        limits: &DiffLimits,
    ) -> Result<FileDiff, EngineError> {
        validate_oid(oid)?;
        self.ensure_repository(repository)?;
        let summary = self.commit_summary(repository, oid)?;
        let base_oid = summary.parent_oids.first().cloned();
        let metas = self.diff_metadata(repository, oid, base_oid.as_deref())?;
        let meta = metas
            .into_iter()
            .find(|item| {
                item.new_path.as_ref().map(RawPath::as_bytes) == Some(path.as_bytes())
                    || item.old_path.as_ref().map(RawPath::as_bytes) == Some(path.as_bytes())
            })
            .ok_or_else(|| EngineError::ObjectNotFound(path.display_lossy()))?;
        self.build_commit_file_diff(repository, oid, base_oid.as_deref(), &meta, limits)
    }

    /// Computes line-level blame annotations for a tracked file.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidPath`], [`EngineError::ObjectNotFound`],
    /// [`EngineError::InvalidOperation`] or a Git error on failure.
    pub fn file_blame(
        &self,
        repository: &Path,
        path: &RawPath,
        revision: Option<&str>,
    ) -> Result<crate::FileBlame, EngineError> {
        self.ensure_repository(repository)?;
        if path.as_bytes().is_empty() {
            return Err(EngineError::InvalidPath("path cannot be empty".to_owned()));
        }
        let workdir = self.repository_workdir(repository)?;
        ensure_path_within_worktree(&workdir, path)?;
        let clean_rev = revision.filter(|value| !value.trim().is_empty());
        if let Some(rev) = clean_rev {
            validate_revision_arg(rev)?;
        }
        let worktree_available = if clean_rev.is_some() {
            let full_path = workdir.join(os_string_from_bytes(path.as_bytes()));
            if full_path.is_file() {
                let ls_args: Vec<OsString> = vec![
                    "ls-files".into(),
                    "--".into(),
                    os_string_from_bytes(path.as_bytes()),
                ];
                self.run(repository, &ls_args)
                    .map(|output| output.success && !output.stdout.is_empty())
                    .unwrap_or(false)
            } else {
                false
            }
        } else {
            true
        };

        const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
        let is_binary = if let Some(rev) = clean_rev {
            let numstat_args: Vec<OsString> = vec![
                "diff".into(),
                "--numstat".into(),
                EMPTY_TREE.into(),
                rev.into(),
                "--".into(),
                os_string_from_bytes(path.as_bytes()),
            ];
            let numstat = self.run(repository, &numstat_args)?;
            numstat.success && String::from_utf8_lossy(&numstat.stdout).starts_with("-\t-\t")
        } else {
            let full_path = workdir.join(os_string_from_bytes(path.as_bytes()));
            if let Ok(mut file) = std::fs::File::open(&full_path) {
                let mut probe = [0u8; 8192];
                let read = file.read(&mut probe).unwrap_or(0);
                probe[..read].contains(&0)
            } else {
                false
            }
        };
        if is_binary {
            return Ok(crate::FileBlame {
                path: path.clone(),
                revision: clean_rev.map(ToOwned::to_owned),
                lines: Vec::new(),
                is_binary: true,
                truncated: false,
                encoding_lossy: false,
                worktree_available,
            });
        }

        let mut args: Vec<OsString> = vec!["blame".into(), "--porcelain".into()];
        if let Some(rev) = clean_rev {
            args.push(rev.into());
        }
        args.push("--".into());
        args.push(os_string_from_bytes(path.as_bytes()));

        let output = self.run(repository, &args)?;
        if !output.success {
            let stderr = trim_lossy(&output.stderr);
            let lower = stderr.to_ascii_lowercase();
            if lower.contains("no such path")
                || lower.contains("cannot stat path")
                || lower.contains("does not exist")
            {
                return Err(EngineError::ObjectNotFound(path.display_lossy()));
            }
            return Err(EngineError::CommandFailed {
                code: output.code,
                stderr,
            });
        }
        let (lines, truncated, encoding_lossy) = crate::parse_blame_porcelain(
            &output.stdout,
            crate::DEFAULT_MAX_BLAME_LINES,
            crate::DEFAULT_MAX_BLAME_BYTES,
        );
        Ok(crate::FileBlame {
            path: path.clone(),
            revision: clean_rev.map(ToOwned::to_owned),
            lines,
            is_binary: false,
            truncated,
            encoding_lossy,
            worktree_available,
        })
    }

    pub(super) fn worktree_diff_impl(
        &self,
        repository: &Path,
        side: DiffSide,
        limits: &DiffLimits,
    ) -> Result<WorktreeDiff, EngineError> {
        if side == DiffSide::Commit {
            return Err(EngineError::Unsupported(
                "worktree diff does not support the commit side".to_owned(),
            ));
        }
        self.ensure_repository(repository)?;
        let (mut metas, base_oid, state_token) = match side {
            DiffSide::Staged => {
                let base = self.head_commit_oid(repository)?;
                let output = self.run(
                    repository,
                    &[
                        "diff",
                        "--cached",
                        "--raw",
                        "-z",
                        "--no-abbrev",
                        "--find-renames",
                        "-M",
                    ],
                )?;
                if !output.success {
                    return Err(EngineError::CommandFailed {
                        code: output.code,
                        stderr: trim_lossy(&output.stderr),
                    });
                }
                let state_token = base
                    .as_ref()
                    .map_or_else(|| "staged:unborn".to_owned(), |oid| format!("staged:{oid}"));
                (parse_raw_diff(&output.stdout)?, base, state_token)
            }
            DiffSide::Unstaged => {
                let output = self.run(
                    repository,
                    &["diff", "--raw", "-z", "--no-abbrev", "--find-renames", "-M"],
                )?;
                if !output.success {
                    return Err(EngineError::CommandFailed {
                        code: output.code,
                        stderr: trim_lossy(&output.stderr),
                    });
                }
                let mut metas = parse_raw_diff(&output.stdout)?;
                let untracked = self.run(
                    repository,
                    &["ls-files", "--others", "--exclude-standard", "-z"],
                )?;
                if !untracked.success {
                    return Err(EngineError::CommandFailed {
                        code: untracked.code,
                        stderr: trim_lossy(&untracked.stderr),
                    });
                }
                for chunk in untracked.stdout.split(|byte| *byte == 0) {
                    if chunk.is_empty() {
                        continue;
                    }
                    metas.push(FileMeta {
                        old_path: None,
                        new_path: Some(RawPath::from_bytes(chunk.to_vec())),
                        status: FileChangeKind::Added,
                        untracked: true,
                    });
                }
                metas.sort_by(|left, right| meta_sort_key(left).cmp(meta_sort_key(right)));
                (metas, None, "unstaged:worktree".to_owned())
            }
            DiffSide::Commit => unreachable!("commit side rejected above"),
        };

        let mut files = Vec::with_capacity(metas.len());
        for meta in metas.drain(..) {
            let path = if meta.status == FileChangeKind::Deleted {
                meta.old_path.clone().or_else(|| meta.new_path.clone())
            } else {
                meta.new_path.clone().or_else(|| meta.old_path.clone())
            }
            .unwrap_or_else(|| RawPath::from_bytes(Vec::new()));
            let old_path = if matches!(
                meta.status,
                FileChangeKind::Renamed | FileChangeKind::Copied
            ) {
                meta.old_path
                    .clone()
                    .filter(|old| old.as_bytes() != path.as_bytes())
            } else {
                None
            };
            let patch_args = self.worktree_patch_args(side, &meta);
            let patch_output = self.run(repository, &patch_args)?;
            let accepted = patch_output.success || (meta.untracked && patch_output.code == Some(1));
            if !accepted {
                return Err(EngineError::CommandFailed {
                    code: patch_output.code,
                    stderr: trim_lossy(&patch_output.stderr),
                });
            }
            let is_binary = contains_binary_marker(&patch_output.stdout);
            if is_binary {
                files.push(FileDiff {
                    path,
                    old_path,
                    status: meta.status,
                    side,
                    base_oid: base_oid.clone(),
                    state_token: state_token.clone(),
                    is_binary: true,
                    encoding_lossy: false,
                    truncated: false,
                    total_lines: None,
                    hunks: Vec::new(),
                });
                continue;
            }
            let parsed = parse_unified_patch(&patch_output.stdout, side, limits);
            let file_token = if side == DiffSide::Commit {
                state_token.clone()
            } else {
                worktree_state_token(&state_token, side, meta.status, &parsed.hunks)
            };
            files.push(FileDiff {
                path,
                old_path,
                status: meta.status,
                side,
                base_oid: base_oid.clone(),
                state_token: file_token,
                is_binary: false,
                encoding_lossy: parsed.encoding_lossy,
                truncated: parsed.truncated,
                total_lines: Some(parsed.total_lines),
                hunks: parsed.hunks,
            });
        }
        Ok(WorktreeDiff {
            side,
            base_oid,
            files,
        })
    }

    pub(super) fn head_commit_oid(&self, repository: &Path) -> Result<Option<String>, EngineError> {
        let output = self.run(
            repository,
            &["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
        )?;
        if output.success {
            let value = trim_lossy(&output.stdout);
            Ok((!value.is_empty()).then_some(value))
        } else {
            Ok(None)
        }
    }

    pub(super) fn worktree_patch_args(&self, side: DiffSide, meta: &FileMeta) -> Vec<OsString> {
        if meta.untracked {
            let mut args: Vec<OsString> = vec![
                "diff".into(),
                "--no-index".into(),
                "--no-color".into(),
                "--no-ext-diff".into(),
                "-U3".into(),
                "--".into(),
                "/dev/null".into(),
            ];
            if let Some(new) = &meta.new_path {
                args.push(new.to_os_string());
            }
            return args;
        }
        let mut args: Vec<OsString> = vec!["diff".into()];
        if side == DiffSide::Staged {
            args.push("--cached".into());
        }
        for flag in [
            "-p",
            "-U3",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--full-index",
            "--find-renames",
            "-M",
            "--",
        ] {
            args.push(flag.into());
        }
        push_patch_paths(&mut args, meta);
        args
    }
}

pub(super) fn meta_sort_key(meta: &FileMeta) -> &[u8] {
    if meta.status == FileChangeKind::Deleted {
        meta.old_path
            .as_ref()
            .or(meta.new_path.as_ref())
            .map_or(&[][..], RawPath::as_bytes)
    } else {
        meta.new_path
            .as_ref()
            .or(meta.old_path.as_ref())
            .map_or(&[][..], RawPath::as_bytes)
    }
}

pub(super) fn push_patch_paths(args: &mut Vec<OsString>, meta: &FileMeta) {
    if let Some(old) = &meta.old_path {
        args.push(old.to_os_string());
    }
    if let Some(new) = &meta.new_path
        && meta.old_path.as_ref().map(RawPath::as_bytes) != Some(new.as_bytes())
    {
        args.push(new.to_os_string());
    }
}

impl GitCliEngine {
    pub(super) fn diff_metadata(
        &self,
        repository: &Path,
        oid: &str,
        base_oid: Option<&str>,
    ) -> Result<Vec<FileMeta>, EngineError> {
        let mut args: Vec<OsString> = vec![
            "diff-tree".into(),
            "-r".into(),
            "--raw".into(),
            "-z".into(),
            "--no-commit-id".into(),
            "--no-abbrev".into(),
            "--find-renames".into(),
            "-M".into(),
        ];
        if base_oid.is_some() {
            if let Some(base) = base_oid {
                args.push(base.into());
            }
        } else {
            args.push("--root".into());
        }
        args.push(oid.into());
        let output = self.run(repository, &args)?;
        if !output.success {
            return Err(EngineError::CommandFailed {
                code: output.code,
                stderr: trim_lossy(&output.stderr),
            });
        }
        parse_raw_diff(&output.stdout)
    }

    pub(super) fn patch_args(
        &self,
        oid: &str,
        base_oid: Option<&str>,
        meta: &FileMeta,
    ) -> Vec<OsString> {
        let mut args: Vec<OsString> = vec![
            "diff-tree".into(),
            "-r".into(),
            "-p".into(),
            "-U3".into(),
            "--no-color".into(),
            "--no-ext-diff".into(),
            "--no-textconv".into(),
            "--full-index".into(),
            "--find-renames".into(),
            "-M".into(),
        ];
        if let Some(base) = base_oid {
            args.push(base.into());
        } else {
            args.push("--root".into());
        }
        args.push(oid.into());
        args.push("--".into());
        if let Some(old) = &meta.old_path {
            args.push(old.to_os_string());
        }
        if let Some(new) = &meta.new_path
            && meta.old_path.as_ref().map(RawPath::as_bytes) != Some(new.as_bytes())
        {
            args.push(new.to_os_string());
        }
        args
    }
}

pub(super) struct FileMeta {
    old_path: Option<RawPath>,
    new_path: Option<RawPath>,
    status: FileChangeKind,
    untracked: bool,
}

pub(super) fn parse_log_record(record: &[u8]) -> Result<CommitSummary, EngineError> {
    let mut fields: Vec<&[u8]> = Vec::with_capacity(8);
    let mut rest = record;
    while fields.len() < 7 {
        let Some(position) = rest.iter().position(|byte| *byte == 0x1f) else {
            return Err(invalid_log_output());
        };
        fields.push(&rest[..position]);
        rest = &rest[position + 1..];
    }
    fields.push(rest);
    let oid = String::from_utf8_lossy(fields[0]).into_owned();
    let parents_raw = String::from_utf8_lossy(fields[1]);
    let parent_oids = parents_raw.split_whitespace().map(str::to_owned).collect();
    let authored_at = std::str::from_utf8(fields[4])
        .ok()
        .and_then(|value| value.trim().parse::<i64>().ok())
        .ok_or_else(invalid_log_output)?;
    let committed_at = std::str::from_utf8(fields[5])
        .ok()
        .and_then(|value| value.trim().parse::<i64>().ok())
        .ok_or_else(invalid_log_output)?;
    Ok(CommitSummary {
        short_oid: short_oid(&oid),
        oid,
        parent_oids,
        summary: String::from_utf8_lossy(fields[6]).into_owned(),
        message: String::from_utf8_lossy(fields[7]).into_owned(),
        author_name: String::from_utf8_lossy(fields[2]).into_owned(),
        author_email: String::from_utf8_lossy(fields[3]).into_owned(),
        authored_at,
        committed_at,
    })
}

fn invalid_log_output() -> EngineError {
    EngineError::CommandFailed {
        code: None,
        stderr: "unexpected git log output".to_owned(),
    }
}

pub(super) fn parse_raw_diff(bytes: &[u8]) -> Result<Vec<FileMeta>, EngineError> {
    let chunks: Vec<&[u8]> = bytes.split(|byte| *byte == 0).collect();
    let mut metas = Vec::new();
    let mut index = 0;
    while index < chunks.len() {
        let chunk = chunks[index];
        if chunk.is_empty() {
            index += 1;
            continue;
        }
        if !chunk.starts_with(b":") {
            index += 1;
            continue;
        }
        let header = String::from_utf8_lossy(chunk);
        let status_token = header.split_whitespace().last().unwrap_or("");
        let status = parse_status_token(status_token);
        index += 1;
        if index >= chunks.len() {
            break;
        }
        let first_path = RawPath::from_bytes(chunks[index].to_vec());
        index += 1;
        let (old_path, new_path) =
            if matches!(status, FileChangeKind::Renamed | FileChangeKind::Copied) {
                if index >= chunks.len() {
                    break;
                }
                let second_path = RawPath::from_bytes(chunks[index].to_vec());
                index += 1;
                (Some(first_path), Some(second_path))
            } else {
                match status {
                    FileChangeKind::Added => (None, Some(first_path)),
                    FileChangeKind::Deleted => (Some(first_path), None),
                    _ => (Some(first_path.clone()), Some(first_path)),
                }
            };
        metas.push(FileMeta {
            old_path,
            new_path,
            status,
            untracked: false,
        });
    }
    Ok(metas)
}

fn parse_status_token(token: &str) -> FileChangeKind {
    match token.as_bytes().first().copied() {
        Some(b'A') => FileChangeKind::Added,
        Some(b'D') => FileChangeKind::Deleted,
        Some(b'M') => FileChangeKind::Modified,
        Some(b'R') => FileChangeKind::Renamed,
        Some(b'C') => FileChangeKind::Copied,
        Some(b'T') => FileChangeKind::TypeChange,
        _ => FileChangeKind::Other,
    }
}

fn parse_porcelain_status(bytes: &[u8]) -> Result<Vec<StatusEntry>, EngineError> {
    let records: Vec<&[u8]> = bytes.split(|byte| *byte == 0).collect();
    let mut entries = Vec::new();
    let mut index = 0;
    while index < records.len() {
        let record = records[index];
        if record.is_empty() {
            index += 1;
            continue;
        }
        match record[0] {
            b'1' => {
                if let Some((header, path)) = split_after_spaces(record, 8) {
                    let xy = xy_from_header(header)?;
                    let staged = char_change_kind(xy.0);
                    let unstaged = char_change_kind(xy.1);
                    entries.push(StatusEntry {
                        path: RawPath::from_bytes(path.to_vec()),
                        original_path: None,
                        staged,
                        unstaged,
                        untracked: false,
                        conflicted: false,
                    });
                }
                index += 1;
            }
            b'2' => {
                if let Some((header, path)) = split_after_spaces(record, 9) {
                    let xy = xy_from_header(header)?;
                    let staged = char_change_kind(xy.0);
                    let unstaged = char_change_kind(xy.1);
                    let original = records
                        .get(index + 1)
                        .map(|chunk| RawPath::from_bytes(chunk.to_vec()));
                    entries.push(StatusEntry {
                        path: RawPath::from_bytes(path.to_vec()),
                        original_path: original,
                        staged,
                        unstaged,
                        untracked: false,
                        conflicted: false,
                    });
                    index += 2;
                } else {
                    index += 1;
                }
            }
            b'u' => {
                if let Some((_, path)) = split_after_spaces(record, 10) {
                    entries.push(StatusEntry {
                        path: RawPath::from_bytes(path.to_vec()),
                        original_path: None,
                        staged: None,
                        unstaged: None,
                        untracked: false,
                        conflicted: true,
                    });
                }
                index += 1;
            }
            b'?' => {
                let path = if record.len() > 2 {
                    &record[2..]
                } else {
                    &record[1..]
                };
                entries.push(StatusEntry {
                    path: RawPath::from_bytes(path.to_vec()),
                    original_path: None,
                    staged: None,
                    unstaged: None,
                    untracked: true,
                    conflicted: false,
                });
                index += 1;
            }
            _ => {
                index += 1;
            }
        }
    }
    Ok(entries)
}

fn split_after_spaces(record: &[u8], spaces: usize) -> Option<(&[u8], &[u8])> {
    let mut seen = 0;
    for (position, byte) in record.iter().enumerate() {
        if *byte == b' ' {
            seen += 1;
            if seen == spaces {
                return Some((&record[..position], &record[position + 1..]));
            }
        }
    }
    None
}

fn xy_from_header(header: &[u8]) -> Result<(char, char), EngineError> {
    let token = header
        .split(|byte| *byte == b' ')
        .nth(1)
        .ok_or_else(invalid_status_output)?;
    if token.len() < 2 {
        return Err(invalid_status_output());
    }
    Ok((token[0] as char, token[1] as char))
}

fn invalid_status_output() -> EngineError {
    EngineError::CommandFailed {
        code: None,
        stderr: "unexpected git status output".to_owned(),
    }
}

fn char_change_kind(character: char) -> Option<ChangeKind> {
    match character {
        'A' => Some(ChangeKind::Added),
        'M' => Some(ChangeKind::Modified),
        'D' => Some(ChangeKind::Deleted),
        'R' => Some(ChangeKind::Renamed),
        'C' => Some(ChangeKind::Copied),
        'T' => Some(ChangeKind::TypeChange),
        '.' => None,
        _ => None,
    }
}

pub(super) fn classify_ref(full_name: &str) -> RefKind {
    if full_name.starts_with("refs/heads/") {
        RefKind::LocalBranch
    } else if full_name.starts_with("refs/remotes/") {
        RefKind::RemoteBranch
    } else if full_name.starts_with("refs/tags/") {
        RefKind::Tag
    } else {
        RefKind::Other
    }
}

pub(super) fn short_ref_name(full_name: &str, kind: RefKind) -> String {
    match kind {
        RefKind::LocalBranch => full_name
            .strip_prefix("refs/heads/")
            .unwrap_or(full_name)
            .to_owned(),
        RefKind::RemoteBranch => full_name
            .strip_prefix("refs/remotes/")
            .unwrap_or(full_name)
            .to_owned(),
        RefKind::Tag => full_name
            .strip_prefix("refs/tags/")
            .unwrap_or(full_name)
            .to_owned(),
        RefKind::Other => full_name.to_owned(),
    }
}
