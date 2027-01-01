import type { CommandError, CommandErrorCode } from '@/lib/bindings';

const errorMessageKeys = {
  internal: 'errors.internal',
  not_a_repository: 'errors.notARepository',
  bare_repository: 'errors.bareRepository',
  invalid_path: 'errors.invalidPath',
  unknown_repository: 'errors.unknownRepository',
  invalid_object_id: 'errors.invalidObjectId',
  object_not_found: 'errors.objectNotFound',
  invalid_cursor: 'errors.invalidCursor',
  git_cli_unavailable: 'errors.gitCliUnavailable',
  git_command_failed: 'errors.gitCommandFailed',
  git_error: 'errors.gitError',
  io_error: 'errors.ioError',
  unsupported_operation: 'errors.unsupportedOperation',
  stale_diff: 'errors.staleDiff',
  patch_not_supported: 'errors.patchNotSupported',
  invalid_operation: 'errors.invalidOperation',
  nothing_to_commit: 'errors.nothingToCommit',
  identity_missing: 'errors.identityMissing',
  hook_failed: 'errors.hookFailed',
  invalid_reference_name: 'errors.invalidReferenceName',
  reference_not_found: 'errors.referenceNotFound',
  reference_exists: 'errors.referenceExists',
  checkout_conflict: 'errors.checkoutConflict',
  stash_empty: 'errors.stashEmpty',
  authentication_failed: 'errors.authenticationFailed',
  network_error: 'errors.networkError',
  non_fast_forward: 'errors.nonFastForward',
  remote_not_found: 'errors.remoteNotFound',
  remote_exists: 'errors.remoteExists',
  invalid_remote_name: 'errors.invalidRemoteName',
  invalid_remote_url: 'errors.invalidRemoteUrl',
  no_upstream: 'errors.noUpstream',
  cancelled: 'errors.cancelled',
  dirty_working_tree: 'errors.dirtyWorkingTree',
  operation_in_progress: 'errors.operationInProgress',
  unresolved_conflicts: 'errors.unresolvedConflicts',
  no_operation_in_progress: 'errors.noOperationInProgress',
  conflict_not_found: 'errors.conflictNotFound',
} as const satisfies Record<CommandErrorCode, string>;

/** Localized catalog key for a known backend error code. */
export type ErrorMessageKey = (typeof errorMessageKeys)[keyof typeof errorMessageKeys];

/** Catalog key used to display a failed command, including UI fallbacks. */
export type CommandMessageKey =
  | ErrorMessageKey
  | 'picker.openFailed'
  | 'picker.recentError'
  | 'staging.error'
  | 'commit.error'
  | 'refs.actionError'
  | 'stashes.error'
  | 'remotes.error'
  | 'sync.error'
  | 'history.error'
  | 'conflicts.error'
  | 'reflog.error';

/** Error thrown by frontend adapters when a Tauri command returns a typed error. */
export class BackendCommandError extends Error {
  readonly code: CommandErrorCode;
  readonly details: Record<string, string> | null;

  constructor(error: CommandError) {
    super(error.message);
    this.name = 'BackendCommandError';
    this.code = error.code;
    this.details = error.details ?? null;
  }
}

/** Maps a backend error to its localized catalog key when the code is known. */
export function commandErrorMessageKey(error: unknown): ErrorMessageKey | null {
  if (error instanceof BackendCommandError) {
    return errorMessageKeys[error.code];
  }
  return null;
}

/**
 * Resolves a localized message key, preferring the operation-specific `fallback`
 * when the backend reports a generic `invalid_operation` error.
 */
export function contextualCommandErrorKey<K extends string>(
  error: unknown,
  fallback: K,
): ErrorMessageKey | K {
  if (error instanceof BackendCommandError && error.code === 'invalid_operation') {
    return fallback;
  }
  return commandErrorMessageKey(error) ?? fallback;
}

/** Extracts human-readable diagnostic details from a backend command error. */
export function extractCommandErrorDetails(error: unknown): string | null {
  if (!(error instanceof BackendCommandError)) {
    return null;
  }
  if (error.details) {
    const values = Object.values(error.details).filter((value) => value.length > 0);
    if (values.length > 0) {
      return values.join('\n');
    }
  }
  return error.message || null;
}
