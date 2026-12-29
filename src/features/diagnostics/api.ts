import { commands, type DiagnosticsSummaryDto, type UpdateStatusDto } from '@/lib/bindings';
import { BackendCommandError } from '@/lib/errors';

/** Loads the local diagnostics summary, recent log entries and crash report. */
export async function fetchDiagnosticsSummary(): Promise<DiagnosticsSummaryDto> {
  const result = await commands.diagnosticsSummary();
  if (result.status === 'error') {
    throw new BackendCommandError(result.error);
  }
  return result.data;
}

/** Exports a sanitized diagnostic report to `path`. */
export async function exportDiagnosticsReport(path: string): Promise<void> {
  const result = await commands.exportDiagnosticsReport(path);
  if (result.status === 'error') {
    throw new BackendCommandError(result.error);
  }
}

/** Clears local diagnostic logs and any captured crash report. */
export async function clearDiagnosticsLog(): Promise<void> {
  const result = await commands.clearDiagnosticsLog();
  if (result.status === 'error') {
    throw new BackendCommandError(result.error);
  }
}

/** Performs a channel-aware, opt-in update check without unsolicited network calls. */
export async function runUpdateCheck(): Promise<UpdateStatusDto> {
  const result = await commands.checkForUpdates();
  if (result.status === 'error') {
    throw new BackendCommandError(result.error);
  }
  return result.data;
}
