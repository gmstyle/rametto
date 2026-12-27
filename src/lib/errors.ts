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
} as const satisfies Record<CommandErrorCode, string>;

/** Localized catalog key for a known backend error code. */
export type ErrorMessageKey = (typeof errorMessageKeys)[keyof typeof errorMessageKeys];

/** Catalog key used to display a failed command, including UI fallbacks. */
export type CommandMessageKey = ErrorMessageKey | 'picker.openFailed' | 'picker.recentError';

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
