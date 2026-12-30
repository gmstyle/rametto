use super::*;

impl GitCliEngine {
    /// Reads and verifies the cryptographic signature (if any) of a single commit.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidObjectId`] or a Git error on failure.
    pub fn commit_signature(
        &self,
        repository: &Path,
        oid: &str,
    ) -> Result<crate::CommitSignature, EngineError> {
        self.ensure_repository(repository)?;
        validate_oid(oid)?;

        let cat_out = self.run(repository, &["cat-file", "commit", oid])?;
        if !cat_out.success {
            return Err(command_failed(&cat_out));
        }
        let Some(format) = crate::detect_signing_format(&cat_out.stdout) else {
            return Ok(crate::CommitSignature::unsigned());
        };

        let log_out = self.run(
            repository,
            &[
                "log",
                "-1",
                "--format=%G?%x1f%GS%x1f%GK%x1f%GF%x1f%GT%x1f%GG",
                oid,
            ],
        )?;
        if !log_out.success {
            return Err(command_failed(&log_out));
        }
        let mut signature = crate::parse_commit_signature(&log_out.stdout, &cat_out.stdout);
        signature.format = Some(format);
        // Git emits `%G? = N` for SSH-signed commits when `allowedSignersFile` is unset.
        if signature.status == crate::SignatureStatus::Unsigned {
            signature.status = crate::SignatureStatus::CannotVerify;
            let stderr = trim_lossy(&log_out.stderr);
            if signature.raw_output.is_none() && !stderr.is_empty() {
                signature.raw_output = Some(stderr);
            }
        }
        Ok(signature)
    }

    /// Reads local and effective Git identity and signing configuration for a repository,
    /// plus a best-effort list of locally available GPG/SSH signing keys.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::NotARepository`] or a Git error when repository access fails.
    pub fn repository_git_config(
        &self,
        repository: &Path,
    ) -> Result<crate::RepositoryGitConfig, EngineError> {
        self.ensure_repository(repository)?;

        let local_user_name = self.config_get(repository, Some("--local"), "user.name");
        let local_user_email = self.config_get(repository, Some("--local"), "user.email");
        let effective_user_name = self.config_get(repository, None, "user.name");
        let effective_user_email = self.config_get(repository, None, "user.email");

        let local_signing_format = self
            .config_get(repository, Some("--local"), "gpg.format")
            .and_then(|value| crate::SigningFormat::parse(&value));
        let effective_signing_format = self
            .config_get(repository, None, "gpg.format")
            .and_then(|value| crate::SigningFormat::parse(&value))
            .unwrap_or(crate::SigningFormat::OpenPgp);

        let local_signing_key = self.config_get(repository, Some("--local"), "user.signingkey");
        let effective_signing_key = self.config_get(repository, None, "user.signingkey");

        let local_commit_gpgsign = self
            .config_get(repository, Some("--local"), "commit.gpgsign")
            .and_then(|value| parse_git_bool(&value));
        let effective_commit_gpgsign = self
            .config_get(repository, None, "commit.gpgsign")
            .and_then(|value| parse_git_bool(&value))
            .unwrap_or(false);

        let local_tag_gpgsign = self
            .config_get(repository, Some("--local"), "tag.gpgSign")
            .and_then(|value| parse_git_bool(&value));
        let effective_tag_gpgsign = self
            .config_get(repository, None, "tag.gpgSign")
            .and_then(|value| parse_git_bool(&value))
            .unwrap_or(false);

        let local_ssh_allowed_signers =
            self.config_get(repository, Some("--local"), "gpg.ssh.allowedSignersFile");
        let effective_ssh_allowed_signers =
            self.config_get(repository, None, "gpg.ssh.allowedSignersFile");

        let discovered_keys = discover_local_signing_keys();

        Ok(crate::RepositoryGitConfig {
            local_user_name,
            local_user_email,
            effective_user_name,
            effective_user_email,
            local_signing_format,
            effective_signing_format,
            local_signing_key,
            effective_signing_key,
            local_commit_gpgsign,
            effective_commit_gpgsign,
            local_tag_gpgsign,
            effective_tag_gpgsign,
            local_ssh_allowed_signers,
            effective_ssh_allowed_signers,
            discovered_keys,
        })
    }

    /// Updates Git identity and signing configuration in local or global scope
    /// and returns the refreshed snapshot.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidOperation`] when a value contains invalid characters,
    /// or a Git error when writing configuration fails.
    pub fn update_repository_git_config(
        &self,
        repository: &Path,
        request: &crate::UpdateRepositoryGitConfigRequest,
    ) -> Result<crate::RepositoryGitConfig, EngineError> {
        self.ensure_repository(repository)?;
        let scope_flag = match request.scope {
            crate::ConfigScope::Local => "--local",
            crate::ConfigScope::Global => "--global",
        };

        self.config_set_or_unset(
            repository,
            scope_flag,
            "user.name",
            request.user_name.as_deref(),
        )?;
        self.config_set_or_unset(
            repository,
            scope_flag,
            "user.email",
            request.user_email.as_deref(),
        )?;
        self.config_set_or_unset(
            repository,
            scope_flag,
            "gpg.format",
            request
                .signing_format
                .map(crate::SigningFormat::as_git_value),
        )?;
        self.config_set_or_unset(
            repository,
            scope_flag,
            "user.signingkey",
            request.signing_key.as_deref(),
        )?;
        self.config_set_or_unset(
            repository,
            scope_flag,
            "commit.gpgsign",
            request
                .commit_gpgsign
                .map(|flag| if flag { "true" } else { "false" }),
        )?;
        self.config_set_or_unset(
            repository,
            scope_flag,
            "tag.gpgSign",
            request
                .tag_gpgsign
                .map(|flag| if flag { "true" } else { "false" }),
        )?;
        self.config_set_or_unset(
            repository,
            scope_flag,
            "gpg.ssh.allowedSignersFile",
            request.ssh_allowed_signers.as_deref(),
        )?;

        self.repository_git_config(repository)
    }

    fn config_get(&self, repository: &Path, scope: Option<&str>, key: &str) -> Option<String> {
        let mut args = vec!["config"];
        if let Some(flag) = scope {
            args.push(flag);
        }
        args.push("--get");
        args.push(key);
        let output = self.run(repository, &args).ok()?;
        if !output.success {
            return None;
        }
        let value = trim_lossy(&output.stdout);
        (!value.is_empty()).then_some(value)
    }

    fn config_set_or_unset(
        &self,
        repository: &Path,
        scope_flag: &str,
        key: &str,
        value: Option<&str>,
    ) -> Result<(), EngineError> {
        let cleaned = value.map(str::trim).filter(|entry| !entry.is_empty());
        if let Some(val) = cleaned {
            crate::validate_git_config_value(val)?;
            let output = self.run(repository, &["config", scope_flag, key, val])?;
            if !output.success {
                return Err(command_failed(&output));
            }
        } else {
            let output = self.run(repository, &["config", scope_flag, "--unset-all", key])?;
            // Exit code 5 means the key does not exist in this scope.
            if !output.success && output.code != Some(5) {
                return Err(command_failed(&output));
            }
        }
        Ok(())
    }
}

fn parse_git_bool(value: &str) -> Option<bool> {
    match value.trim().to_ascii_lowercase().as_str() {
        "true" | "yes" | "on" | "1" => Some(true),
        "false" | "no" | "off" | "0" => Some(false),
        _ => None,
    }
}

fn discover_local_signing_keys() -> Vec<crate::LocalSigningKey> {
    let mut keys = Vec::new();
    discover_ssh_public_keys(&mut keys);
    discover_gpg_secret_keys(&mut keys);
    keys
}

fn discover_ssh_public_keys(keys: &mut Vec<crate::LocalSigningKey>) {
    let Some(home) = std::env::var_os("HOME") else {
        return;
    };
    let ssh_dir = PathBuf::from(home).join(".ssh");
    let Ok(entries) = std::fs::read_dir(ssh_dir) else {
        return;
    };
    let mut paths: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| {
            path.is_file() && path.extension().and_then(|ext| ext.to_str()) == Some("pub")
        })
        .collect();
    paths.sort();
    for path in paths.into_iter().take(crate::MAX_DISCOVERED_SSH_KEYS) {
        let file_name = path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("key.pub");
        let content = std::fs::read_to_string(&path).unwrap_or_default();
        let label = crate::parse_ssh_public_key_label(file_name, &content);
        keys.push(crate::LocalSigningKey {
            format: crate::SigningFormat::Ssh,
            value: path.to_string_lossy().into_owned(),
            label,
        });
    }
}

fn discover_gpg_secret_keys(keys: &mut Vec<crate::LocalSigningKey>) {
    let mut cmd = Command::new("gpg");
    crate::sanitize_appimage_env(&mut cmd);
    cmd.args([
        "--batch",
        "--list-secret-keys",
        "--keyid-format=long",
        "--with-colons",
    ])
    .env("LC_ALL", "C")
    .stdin(Stdio::null());
    if let Ok(output) = cmd.output()
        && output.status.success()
    {
        let stdout = String::from_utf8_lossy(&output.stdout);
        keys.extend(crate::parse_gpg_secret_keys(&stdout));
    }
}
