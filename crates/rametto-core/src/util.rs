use crate::EngineError;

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
