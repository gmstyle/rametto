import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { commands } from '@/lib/bindings';
import { renderWithQueryClient } from '@/test/utils';

import { DiagnosticsDialog } from './DiagnosticsDialog';

const dialogMocks = vi.hoisted(() => ({
  save: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  save: dialogMocks.save,
}));

vi.mock('@/lib/bindings', () => ({
  commands: {
    diagnosticsSummary: vi.fn(),
    exportDiagnosticsReport: vi.fn(),
    clearDiagnosticsLog: vi.fn(),
    checkForUpdates: vi.fn(),
  },
}));

const diagnosticsSummary = vi.mocked(commands.diagnosticsSummary);
const exportDiagnosticsReport = vi.mocked(commands.exportDiagnosticsReport);
const clearDiagnosticsLog = vi.mocked(commands.clearDiagnosticsLog);
const checkForUpdates = vi.mocked(commands.checkForUpdates);

describe('DiagnosticsDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dialogMocks.save.mockResolvedValue('/tmp/rametto-diagnostics.txt');
    diagnosticsSummary.mockResolvedValue({
      status: 'ok',
      data: {
        appVersion: '0.1.0',
        os: 'linux',
        arch: 'x86_64',
        channel: 'development',
        logDir: '/tmp/rametto/logs',
        defaultExportPath: '/home/tester/Documents/rametto-diagnostics.txt',
        telemetryEnabled: false,
        entries: [
          {
            timestampUnix: 1700000000,
            level: 'info',
            target: 'startup',
            message: 'Rametto 0.1.0 started',
          },
        ],
        lastCrash: {
          timestampUnix: 1700000001,
          summary: 'previous panic summary',
          path: '/tmp/rametto/logs/last-crash.log',
        },
      },
    });
    exportDiagnosticsReport.mockResolvedValue({ status: 'ok', data: null });
    clearDiagnosticsLog.mockResolvedValue({ status: 'ok', data: null });
    checkForUpdates.mockResolvedValue({
      status: 'ok',
      data: {
        status: 'available',
        currentVersion: '0.1.0',
        latestVersion: '0.2.0',
        releaseUrl: 'https://example.test/0.2.0',
        notes: 'Notes',
        checkedAt: 1700000002,
        channel: 'appImage',
        canAutoUpdate: true,
      },
    });
  });

  it('shows local diagnostics, crash notice, checks updates, exports and clears logs', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<DiagnosticsDialog open onOpenChange={vi.fn()} />);

    expect(
      await screen.findByText('Zero telemetry — all diagnostics stay on this device.'),
    ).toBeInTheDocument();
    expect(screen.getByText('0.1.0')).toBeInTheDocument();
    expect(screen.getByText('linux/x86_64')).toBeInTheDocument();
    expect(screen.getByText('previous panic summary')).toBeInTheDocument();
    expect(screen.getByText('Rametto 0.1.0 started')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Check for updates' }));
    expect(
      await screen.findByText('Version 0.2.0 is available (current: 0.1.0).'),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Export report…' }));
    expect(dialogMocks.save).toHaveBeenCalledWith({
      title: 'Export diagnostic report',
      defaultPath: '/home/tester/Documents/rametto-diagnostics.txt',
    });
    await waitFor(() =>
      expect(exportDiagnosticsReport).toHaveBeenCalledWith('/tmp/rametto-diagnostics.txt'),
    );
    expect(await screen.findByText('Diagnostic report exported.')).toBeInTheDocument();

    diagnosticsSummary.mockResolvedValueOnce({
      status: 'ok',
      data: {
        appVersion: '0.1.0',
        os: 'linux',
        arch: 'x86_64',
        channel: 'development',
        logDir: '/tmp/rametto/logs',
        defaultExportPath: '/home/tester/Documents/rametto-diagnostics.txt',
        telemetryEnabled: false,
        entries: [],
        lastCrash: null,
      },
    });
    await user.click(screen.getByRole('button', { name: 'Clear logs' }));
    await waitFor(() => expect(clearDiagnosticsLog).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('No diagnostic entries recorded yet.')).toBeInTheDocument();
  });
});
