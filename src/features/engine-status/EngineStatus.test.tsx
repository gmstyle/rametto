import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EngineStatus } from '@/features/engine-status/EngineStatus';
import { commands } from '@/lib/bindings';
import { renderWithQueryClient } from '@/test/utils';

vi.mock('@/lib/bindings', () => ({
  commands: {
    engineStatus: vi.fn(),
  },
}));

const engineStatus = vi.mocked(commands.engineStatus);

describe('EngineStatus', () => {
  beforeEach(() => {
    engineStatus.mockResolvedValue({
      status: 'ok',
      data: {
        engines: [{ backend: 'git2', available: true, version: '1.9.2' }],
      },
    });
  });

  it('lists each backend with its availability and version', async () => {
    renderWithQueryClient(<EngineStatus />);

    expect(await screen.findByText('libgit2')).toBeInTheDocument();
    expect(screen.getByText('1.9.2')).toBeInTheDocument();
    expect(screen.getByText('Available')).toBeInTheDocument();
  });

  it('falls back to the generic error message for unknown errors', async () => {
    engineStatus.mockRejectedValue(new Error('ipc unavailable'));

    renderWithQueryClient(<EngineStatus />);

    expect(await screen.findByText('Unable to read engine status.')).toBeInTheDocument();
  });
});
