import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { commands } from '@/lib/bindings';
import { renderWithQueryClient } from '@/test/utils';

import { DiagnosticsDialog } from './DiagnosticsDialog';

const dialogMocks = vi.hoisted(() => ({
  save: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  Channel: class {
    onmessage: ((message: unknown) => void) | null = null;
  },
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  save: dialogMocks.save,
}));

vi.mock('@/lib/bindings', () => ({
  commands: {
    engineStatus: vi.fn(),
    diagnosticsSummary: vi.fn(),
    exportDiagnosticsReport: vi.fn(),
    clearDiagnosticsLog: vi.fn(),
    checkForUpdates: vi.fn(),
    installUpdate: vi.fn(),
    restartApp: vi.fn(),
    openExternalUrl: vi.fn(),
  },
}));

const engineStatus = vi.mocked(commands.engineStatus);
const diagnosticsSummary = vi.mocked(commands.diagnosticsSummary);
const exportDiagnosticsReport = vi.mocked(commands.exportDiagnosticsReport);
const clearDiagnosticsLog = vi.mocked(commands.clearDiagnosticsLog);
const checkForUpdates = vi.mocked(commands.checkForUpdates);
const installUpdate = vi.mocked(commands.installUpdate);
const restartApp = vi.mocked(commands.restartApp);
const openExternalUrl = vi.mocked(commands.openExternalUrl);

describe('DiagnosticsDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dialogMocks.save.mockResolvedValue('/tmp/rametto-diagnostics.txt');
    engineStatus.mockResolvedValue({
      status: 'ok',
      data: {
        engines: [
          { backend: 'git2', available: true, version: '1.9.2' },
          { backend: 'gitCli', available: true, version: '2.98.0' },
        ],
      },
    });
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
        releaseUrl: 'https://github.com/gmstyle/rametto/releases/tag/v0.2.0',
        notes: 'Notes',
        checkedAt: 1700000002,
        channel: 'appImage',
        canAutoUpdate: true,
      },
    });
    installUpdate.mockImplementation((channel) => {
      channel.onmessage?.({
        stage: 'downloading',
        downloadedBytes: 500,
        totalBytes: 1000,
      });
      channel.onmessage?.({
        stage: 'installed',
        downloadedBytes: 1000,
        totalBytes: null,
      });
      return Promise.resolve({ status: 'ok', data: null });
    });
    restartApp.mockResolvedValue({ status: 'ok', data: null });
    openExternalUrl.mockResolvedValue({ status: 'ok', data: null });
  });

  it('shows local diagnostics, crash notice, checks updates, installs, exports and clears logs', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<DiagnosticsDialog open onOpenChange={vi.fn()} />);

    expect(
      await screen.findByText('Zero telemetry — all diagnostics stay on this device.'),
    ).toBeInTheDocument();
    expect(screen.getByText('0.1.0')).toBeInTheDocument();
    expect(screen.getByText('linux/x86_64')).toBeInTheDocument();
    expect(screen.getByText('previous panic summary')).toBeInTheDocument();
    expect(screen.getByText('Rametto 0.1.0 started')).toBeInTheDocument();
    expect(await screen.findByText('libgit2')).toBeInTheDocument();
    expect(screen.getByText('1.9.2')).toBeInTheDocument();
    expect(screen.getByText('Git CLI')).toBeInTheDocument();
    expect(screen.getByText('2.98.0')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Check for updates' }));
    expect(
      await screen.findByText('Version 0.2.0 is available (current: 0.1.0).'),
    ).toBeInTheDocument();
    expect(screen.getByText('Notes')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Download & install' }));
    expect(
      await screen.findByText('Update installed. Restart Rametto to apply it.'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Restart to update' }));
    expect(restartApp).toHaveBeenCalledTimes(1);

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

  it('opens GitHub Release on system package channels without auto-update', async () => {
    const user = userEvent.setup();
    checkForUpdates.mockResolvedValueOnce({
      status: 'ok',
      data: {
        status: 'available',
        currentVersion: '0.2.0',
        latestVersion: '0.2.1',
        releaseUrl: 'https://github.com/gmstyle/rametto/releases/tag/v0.2.1',
        notes: null,
        checkedAt: 1700000002,
        channel: 'systemPackage',
        canAutoUpdate: false,
      },
    });

    renderWithQueryClient(<DiagnosticsDialog open onOpenChange={vi.fn()} />);
    await user.click(await screen.findByRole('button', { name: 'Check for updates' }));

    expect(
      await screen.findByText('Updates are managed by your system package manager.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Download & install' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Open GitHub release' }));
    expect(openExternalUrl).toHaveBeenCalledWith(
      'https://github.com/gmstyle/rametto/releases/tag/v0.2.1',
    );
  });

  it('surfaces contextual error alert when update installation fails', async () => {
    const user = userEvent.setup();
    installUpdate.mockResolvedValueOnce({
      status: 'error',
      error: {
        code: 'invalid_operation',
        message: 'signature verification failed',
        details: null,
      },
    });

    renderWithQueryClient(<DiagnosticsDialog open onOpenChange={vi.fn()} />);
    await user.click(await screen.findByRole('button', { name: 'Check for updates' }));
    await user.click(await screen.findByRole('button', { name: 'Download & install' }));

    expect(await screen.findByText('Unable to install update.')).toBeInTheDocument();
  });
});
