use std::ffi::OsString;
use std::path::Path;

/// A repository-relative path stored as raw bytes.
///
/// Unix paths are arbitrary byte sequences, so the core keeps the raw bytes and
/// only computes a lossy UTF-8 representation for presentation.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct RawPath(Vec<u8>);

impl RawPath {
    /// Creates a raw path from its byte representation.
    #[must_use]
    pub fn from_bytes(bytes: impl Into<Vec<u8>>) -> Self {
        Self(bytes.into())
    }

    /// Returns the raw path bytes.
    #[must_use]
    pub fn as_bytes(&self) -> &[u8] {
        &self.0
    }

    /// Returns a lossy UTF-8 display string suitable only for presentation.
    #[must_use]
    pub fn display_lossy(&self) -> String {
        String::from_utf8_lossy(&self.0).into_owned()
    }

    /// Converts an operating-system path into raw bytes.
    #[must_use]
    pub fn from_os_path(path: &Path) -> Self {
        Self(path_bytes(path))
    }

    /// Converts the raw bytes into an operating-system string for process arguments.
    #[must_use]
    pub fn to_os_string(&self) -> OsString {
        os_string_from_bytes(&self.0)
    }
}

/// Converts a filesystem path to raw bytes.
#[must_use]
pub fn path_bytes(path: &Path) -> Vec<u8> {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        path.as_os_str().as_bytes().to_vec()
    }
    #[cfg(not(unix))]
    {
        path.to_string_lossy().into_owned().into_bytes()
    }
}

/// Converts raw bytes to an operating-system string.
#[must_use]
pub fn os_string_from_bytes(bytes: &[u8]) -> OsString {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStringExt;
        OsString::from_vec(bytes.to_vec())
    }
    #[cfg(not(unix))]
    {
        OsString::from(String::from_utf8_lossy(bytes).into_owned())
    }
}
