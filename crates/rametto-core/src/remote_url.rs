//! Pure parser for Git remote URLs and hosting provider detection.
//!
//! Supports GitHub (including GitHub Enterprise), GitLab (including nested
//! subgroups and self-managed instances), Bitbucket, and Gitea/Forgejo/Codeberg.
//! Zero-auth web link construction lives in `src/features/repositories/web-links.ts`.

/// Supported Git hosting provider families for zero-auth web links.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ForgeProvider {
    /// GitHub and GitHub Enterprise hosts.
    GitHub,
    /// GitLab.com and self-managed GitLab hosts (supports nested subgroups).
    GitLab,
    /// Bitbucket Cloud hosts.
    Bitbucket,
    /// Gitea, Forgejo, and Codeberg hosts.
    GiteaForgejo,
}

/// Normalized metadata extracted from a supported Git remote URL.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedRemoteUrl {
    /// Detected hosting provider family.
    pub provider: ForgeProvider,
    /// Lowercase hostname without credentials or port.
    pub host: String,
    /// Normalized repository path (e.g. `owner/repo` or `group/subgroup/repo`).
    pub repo_path: String,
    /// Canonical `https://` repository base URL with no trailing slash.
    pub web_base_url: String,
}

impl ParsedRemoteUrl {
    /// Returns a human-readable display label for the detected provider.
    #[must_use]
    pub fn provider_label(&self) -> &'static str {
        match self.provider {
            ForgeProvider::GitHub => "GitHub",
            ForgeProvider::GitLab => "GitLab",
            ForgeProvider::Bitbucket => "Bitbucket",
            ForgeProvider::GiteaForgejo => {
                if self.host == "codeberg.org" {
                    "Codeberg"
                } else if self.host.contains("forgejo") {
                    "Forgejo"
                } else {
                    "Gitea"
                }
            }
        }
    }
}

/// Parses a Git remote URL into normalized hosting provider metadata.
///
/// Returns `None` for local paths, unsupported schemes (such as `file://`),
/// malformed inputs, or unrecognized hosts.
#[must_use]
pub fn parse_remote_url(raw: &str) -> Option<ParsedRemoteUrl> {
    if raw.chars().any(char::is_control) {
        return None;
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_whitespace) {
        return None;
    }

    let (authority_raw, path_raw, is_https) = parse_scheme_or_scp(trimmed)?;
    let (host, port) = parse_authority(authority_raw)?;
    let provider = detect_provider(&host)?;

    let cleaned_path = strip_query_and_fragment(path_raw).trim_matches('/');
    let without_git = cleaned_path.strip_suffix(".git").unwrap_or(cleaned_path);
    let segments: Vec<&str> = without_git.split('/').collect();
    if segments
        .iter()
        .any(|seg| seg.is_empty() || *seg == "." || *seg == "..")
    {
        return None;
    }
    let valid_len = match provider {
        ForgeProvider::GitLab => segments.len() >= 2,
        ForgeProvider::GitHub | ForgeProvider::Bitbucket | ForgeProvider::GiteaForgejo => {
            segments.len() == 2
        }
    };
    if !valid_len {
        return None;
    }

    let repo_path = segments.join("/");
    let encoded_path = segments
        .iter()
        .map(|seg| encode_query_component(seg))
        .collect::<Vec<_>>()
        .join("/");

    let web_authority = match (is_https, port) {
        (true, Some(p)) if p != 443 => format!("{host}:{p}"),
        _ => host.clone(),
    };
    let web_base_url = format!("https://{web_authority}/{encoded_path}");

    Some(ParsedRemoteUrl {
        provider,
        host,
        repo_path,
        web_base_url,
    })
}

fn parse_scheme_or_scp(input: &str) -> Option<(&str, &str, bool)> {
    if let Some((scheme, rest)) = input.split_once("://") {
        let lower_scheme = scheme.to_ascii_lowercase();
        let is_https = match lower_scheme.as_str() {
            "https" => true,
            "http" | "ssh" | "git" => false,
            _ => return None,
        };
        let (authority, path) = rest.split_once('/')?;
        return Some((authority, path, is_https));
    }

    // Reject obvious local filesystem paths and Windows drive paths.
    if input.starts_with('/')
        || input.starts_with("./")
        || input.starts_with("../")
        || input.starts_with('~')
        || (input.len() >= 2
            && input.as_bytes()[0].is_ascii_alphabetic()
            && input.as_bytes()[1] == b':')
    {
        return None;
    }

    // SCP-like SSH syntax: `[user@]host:path`
    let (authority, path) = input.split_once(':')?;
    if authority.is_empty() || path.is_empty() || authority.contains('/') {
        return None;
    }
    Some((authority, path, false))
}

fn parse_authority(raw: &str) -> Option<(String, Option<u16>)> {
    let host_port = raw.rsplit_once('@').map_or(raw, |(_, after)| after);
    if host_port.is_empty() || host_port.starts_with('[') {
        return None;
    }
    let (host_raw, port) = match host_port.split_once(':') {
        Some((h, p)) => {
            if p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            let parsed_port = p.parse::<u16>().ok()?;
            (h, Some(parsed_port))
        }
        None => (host_port, None),
    };
    let host = host_raw.to_ascii_lowercase();
    if !is_valid_host(&host) {
        return None;
    }
    Some((host, port))
}

fn is_valid_host(host: &str) -> bool {
    if host.is_empty()
        || !host.contains('.')
        || host.starts_with('.')
        || host.ends_with('.')
        || host.contains("..")
    {
        return false;
    }
    host.bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
}

fn detect_provider(host: &str) -> Option<ForgeProvider> {
    if host == "github.com"
        || host.ends_with(".github.com")
        || host.starts_with("github.")
        || host.contains(".github.")
        || host.ends_with(".ghe.com")
        || host.contains(".ghe.")
    {
        return Some(ForgeProvider::GitHub);
    }
    if host == "gitlab.com"
        || host.ends_with(".gitlab.com")
        || host.starts_with("gitlab.")
        || host.contains(".gitlab.")
    {
        return Some(ForgeProvider::GitLab);
    }
    if host == "bitbucket.org" || host.ends_with(".bitbucket.org") {
        return Some(ForgeProvider::Bitbucket);
    }
    if host == "codeberg.org"
        || host == "gitea.com"
        || host.starts_with("gitea.")
        || host.contains(".gitea.")
        || host.starts_with("forgejo.")
        || host.contains(".forgejo.")
    {
        return Some(ForgeProvider::GiteaForgejo);
    }
    None
}

fn strip_query_and_fragment(path: &str) -> &str {
    let before_query = path.split_once('?').map_or(path, |(head, _)| head);
    before_query
        .split_once('#')
        .map_or(before_query, |(head, _)| head)
}

fn encode_query_component(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            encoded.push(char::from(byte));
        } else {
            use std::fmt::Write as _;
            let _ = write!(encoded, "%{byte:02X}");
        }
    }
    encoded
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn parses_github_variants_and_strips_credentials() {
        for url in [
            "git@github.com:gmstyle/rametto.git",
            "git@github.com:gmstyle/rametto",
            "ssh://git@github.com:22/gmstyle/rametto.git",
            "https://github.com/gmstyle/rametto.git",
            "https://user:secret_token@github.com/gmstyle/rametto/",
            "http://github.com/gmstyle/rametto.git",
            "git://github.com/gmstyle/rametto.git",
        ] {
            let parsed = parse_remote_url(url).expect(url);
            assert_eq!(parsed.provider, ForgeProvider::GitHub);
            assert_eq!(parsed.host, "github.com");
            assert_eq!(parsed.repo_path, "gmstyle/rametto");
            assert_eq!(parsed.web_base_url, "https://github.com/gmstyle/rametto");
            assert_eq!(parsed.provider_label(), "GitHub");
        }

        let ghe_port =
            parse_remote_url("https://github.company.internal:8443/team/service.git").unwrap();
        assert_eq!(ghe_port.provider, ForgeProvider::GitHub);
        assert_eq!(ghe_port.host, "github.company.internal");
        assert_eq!(
            ghe_port.web_base_url,
            "https://github.company.internal:8443/team/service"
        );

        let ghe_443 = parse_remote_url("https://acme.ghe.com:443/core/app.git").unwrap();
        assert_eq!(ghe_443.web_base_url, "https://acme.ghe.com/core/app");
    }

    #[test]
    fn parses_gitlab_subgroups_bitbucket_and_gitea_family() {
        let gl = parse_remote_url("git@gitlab.example.org:org/sub-group/deep/repo.git").unwrap();
        assert_eq!(gl.provider, ForgeProvider::GitLab);
        assert_eq!(gl.provider_label(), "GitLab");
        assert_eq!(gl.repo_path, "org/sub-group/deep/repo");
        assert_eq!(
            gl.web_base_url,
            "https://gitlab.example.org/org/sub-group/deep/repo"
        );

        let bb = parse_remote_url("https://alice@bitbucket.org/workspace/project.git").unwrap();
        assert_eq!(bb.provider, ForgeProvider::Bitbucket);
        assert_eq!(bb.provider_label(), "Bitbucket");
        assert_eq!(bb.web_base_url, "https://bitbucket.org/workspace/project");

        let cb = parse_remote_url("git@codeberg.org:owner/repo.git").unwrap();
        assert_eq!(cb.provider, ForgeProvider::GiteaForgejo);
        assert_eq!(cb.provider_label(), "Codeberg");
        assert_eq!(cb.web_base_url, "https://codeberg.org/owner/repo");

        let fj = parse_remote_url("ssh://git@forgejo.example.net:2222/dev/app.git").unwrap();
        assert_eq!(fj.provider, ForgeProvider::GiteaForgejo);
        assert_eq!(fj.provider_label(), "Forgejo");
        assert_eq!(fj.web_base_url, "https://forgejo.example.net/dev/app");

        let gt = parse_remote_url("https://git.gitea.local/alice/demo.git").unwrap();
        assert_eq!(gt.provider, ForgeProvider::GiteaForgejo);
        assert_eq!(gt.provider_label(), "Gitea");
    }

    #[test]
    fn rejects_local_paths_unknown_hosts_and_invalid_segments() {
        for bad in [
            "",
            "   ",
            "/tmp/local/repo.git",
            "./relative/repo",
            "../parent/repo",
            "~/code/repo",
            "file:///tmp/repo.git",
            "https://example.com/owner/repo.git",
            "git@unknown.internal:owner/repo.git",
            "git@github.com:only-one-segment.git",
            "git@github.com:a/b/c.git",
            "https://github.com/owner/../other.git",
            "https://github.com/owner/repo.git\n",
            "https://github.com/owner/repo with space",
            "ftp://github.com/owner/repo.git",
            "C:\\Users\\alice\\repo",
            "git@github.com:owner/repo.git?x=1",
        ] {
            if bad == "git@github.com:owner/repo.git?x=1" {
                assert!(parse_remote_url(bad).is_some());
            } else {
                assert!(parse_remote_url(bad).is_none(), "expected None for {bad:?}");
            }
        }
    }
}
