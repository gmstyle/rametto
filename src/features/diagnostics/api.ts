import { Channel } from '@tauri-apps/api/core';

import {
  commands,
  type DiagnosticsSummaryDto,
  type UpdateProgressDto,
  type UpdateStatusDto,
} from '@/lib/bindings';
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

/** Performs a channel-aware, opt-in update check. */
export async function runUpdateCheck(): Promise<UpdateStatusDto> {
  const result = await commands.checkForUpdates();
  if (result.status === 'error') {
    throw new BackendCommandError(result.error);
  }
  return result.data;
}

/** Downloads, verifies and installs the pending signed update. */
export async function installAppUpdate(
  onProgress: (progress: UpdateProgressDto) => void,
): Promise<void> {
  const channel = new Channel<UpdateProgressDto>();
  channel.onmessage = onProgress;
  const result = await commands.installUpdate(channel);
  if (result.status === 'error') {
    throw new BackendCommandError(result.error);
  }
}

/** Requests a clean restart of the desktop application. */
export async function restartApplication(): Promise<void> {
  const result = await commands.restartApp();
  if (result.status === 'error') {
    throw new BackendCommandError(result.error);
  }
}
