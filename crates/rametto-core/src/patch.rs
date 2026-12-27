use crate::{DiffLine, DiffLineKind, DiffSide, EngineError, FileDiff};

const PATCH_TERMINATOR: &[u8] = b"\n";

/// Builds a unified patch for the selected hunks/lines of one file diff.
///
/// The patch is oriented for application to the index: `unstaged` selections
/// are applied forward (stage) and `staged` selections are applied in reverse
/// (unstage). Line content is emitted from the already decoded diff lines;
/// callers must reject lossy/truncated/binary files before calling this.
pub fn build_patch(
    file: &FileDiff,
    hunk_id: Option<&str>,
    line_ids: &[String],
) -> Result<Vec<u8>, EngineError> {
    if file.is_binary || file.truncated || file.encoding_lossy {
        return Err(EngineError::PatchNotSupported(
            "partial patches are not available for this file".to_owned(),
        ));
    }
    if matches!(
        file.status,
        crate::FileChangeKind::Renamed
            | crate::FileChangeKind::Copied
            | crate::FileChangeKind::TypeChange
    ) || file.old_path.is_some()
    {
        return Err(EngineError::PatchNotSupported(
            "renamed, copied or type-changed files must be staged as a whole".to_owned(),
        ));
    }
    if !matches!(file.side, DiffSide::Staged | DiffSide::Unstaged) {
        return Err(EngineError::Unsupported(
            "patches can only be generated for working-tree diffs".to_owned(),
        ));
    }

    let selected_lines: Vec<&str> = line_ids.iter().map(String::as_str).collect();
    if let Some(target_hunk) = hunk_id
        && !file.hunks.iter().any(|hunk| hunk.id == target_hunk)
    {
        return Err(EngineError::InvalidOperation(format!(
            "hunk {target_hunk} is not part of the current diff"
        )));
    }
    if hunk_id.is_none() && !selected_lines.is_empty() {
        return Err(EngineError::InvalidOperation(
            "line selection requires a hunk id".to_owned(),
        ));
    }

    let mut seen_line_ids = std::collections::HashSet::new();
    for hunk in &file.hunks {
        if hunk_id == Some(hunk.id.as_str()) {
            for line in &hunk.lines {
                if selected_lines.contains(&line.id.as_str()) {
                    seen_line_ids.insert(line.id.as_str());
                }
            }
        }
    }
    if !selected_lines.is_empty() {
        for id in &selected_lines {
            if !seen_line_ids.contains(id) {
                return Err(EngineError::InvalidOperation(format!(
                    "line {id} is not part of the selected hunk"
                )));
            }
        }
    }

    let mut patch = Vec::new();
    let a_path = format_patch_path(b"a/", file.path.as_bytes());
    let b_path = format_patch_path(b"b/", file.path.as_bytes());
    patch.extend_from_slice(b"diff --git ");
    patch.extend_from_slice(&a_path);
    patch.extend_from_slice(b" ");
    patch.extend_from_slice(&b_path);
    patch.extend_from_slice(PATCH_TERMINATOR);
    patch.extend_from_slice(b"--- ");
    patch.extend_from_slice(&a_path);
    patch.extend_from_slice(PATCH_TERMINATOR);
    patch.extend_from_slice(b"+++ ");
    patch.extend_from_slice(&b_path);
    patch.extend_from_slice(PATCH_TERMINATOR);

    let reverse = file.side == DiffSide::Staged;
    let mut emitted_any = false;
    for hunk in &file.hunks {
        if hunk_id.is_some_and(|target| target != hunk.id) {
            continue;
        }
        let mut output_lines: Vec<(u8, &DiffLine)> = Vec::new();
        for line in &hunk.lines {
            let selected = hunk_id.is_none()
                || selected_lines.is_empty()
                || selected_lines.contains(&line.id.as_str());
            match (reverse, line.kind) {
                (_, DiffLineKind::Context) => output_lines.push((b' ', line)),
                (false, DiffLineKind::Addition) if selected => output_lines.push((b'+', line)),
                (false, DiffLineKind::Addition) => {}
                (false, DiffLineKind::Deletion) if selected => output_lines.push((b'-', line)),
                (false, DiffLineKind::Deletion) => output_lines.push((b' ', line)),
                (true, DiffLineKind::Addition) if selected => output_lines.push((b'-', line)),
                (true, DiffLineKind::Addition) => output_lines.push((b' ', line)),
                (true, DiffLineKind::Deletion) if selected => output_lines.push((b'+', line)),
                (true, DiffLineKind::Deletion) => {}
            }
        }
        let has_change = output_lines
            .iter()
            .any(|(prefix, _)| *prefix == b'+' || *prefix == b'-');
        if !has_change || output_lines.is_empty() {
            continue;
        }
        let old_count = output_lines
            .iter()
            .filter(|(prefix, _)| matches!(prefix, b' ' | b'-'))
            .count();
        let new_count = output_lines
            .iter()
            .filter(|(prefix, _)| matches!(prefix, b' ' | b'+'))
            .count();
        let (old_start, new_start) = if reverse {
            (
                if old_count == 0 { 0 } else { hunk.new_start },
                if new_count == 0 { 0 } else { hunk.old_start },
            )
        } else {
            (
                if old_count == 0 { 0 } else { hunk.old_start },
                if new_count == 0 { 0 } else { hunk.new_start },
            )
        };
        patch.extend_from_slice(
            format!("@@ -{old_start},{old_count} +{new_start},{new_count} @@\n").as_bytes(),
        );
        for (prefix, line) in output_lines {
            patch.push(prefix);
            patch.extend_from_slice(line.content.as_bytes());
            patch.push(b'\n');
            if line.no_newline_at_eof {
                patch.extend_from_slice(b"\\ No newline at end of file\n");
            }
        }
        emitted_any = true;
    }

    if !emitted_any {
        return Err(EngineError::InvalidOperation(
            "selection contains no changed lines".to_owned(),
        ));
    }
    Ok(patch)
}

/// Formats and quotes a prefixed repository-relative raw path for unified patch headers.
fn format_patch_path(prefix: &[u8], bytes: &[u8]) -> Vec<u8> {
    let needs_quote = bytes
        .iter()
        .any(|byte| !byte.is_ascii_graphic() || matches!(byte, b'"' | b'\\'));
    if !needs_quote {
        let mut out = Vec::with_capacity(prefix.len() + bytes.len());
        out.extend_from_slice(prefix);
        out.extend_from_slice(bytes);
        return out;
    }
    let mut quoted = Vec::with_capacity(prefix.len() + bytes.len() + 2);
    quoted.push(b'"');
    quoted.extend_from_slice(prefix);
    for byte in bytes {
        match byte {
            b'"' => quoted.extend_from_slice(b"\\\""),
            b'\\' => quoted.extend_from_slice(b"\\\\"),
            b'\t' => quoted.extend_from_slice(b"\\t"),
            b'\n' => quoted.extend_from_slice(b"\\n"),
            b'\r' => quoted.extend_from_slice(b"\\r"),
            0x20..=0x7e => quoted.push(*byte),
            other => quoted.extend_from_slice(format!("\\{other:03o}").as_bytes()),
        }
    }
    quoted.push(b'"');
    quoted
}
