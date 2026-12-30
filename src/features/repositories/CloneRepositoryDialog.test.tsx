import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { RepositoryDto, SyncProgressDto_Serialize } from '@/lib/bindings';

import { CloneRepositoryDialog } from './CloneRepositoryDialog';

const apiMocks = vi.hoisted(() => ({
  cloneRepository: vi.fn(),
  cancelJob: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn().mockResolvedValue(null),
}));

vi.mock('./api', () => ({
  cloneRepository: apiMocks.cloneRepository,
  cancelJob: apiMocks.cancelJob,
}));

describe('CloneRepositoryDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.cancelJob.mockResolvedValue(true);
  });

  it('cancels an in-flight clone when closed with Escape and ignores late completion', async () => {
    const user = userEvent.setup();
    let resolveClone!: (value: RepositoryDto) => void;
    let onProgressCallback: ((progress: SyncProgressDto_Serialize) => void) | undefined;

    apiMocks.cloneRepository.mockImplementation(
      (_request: unknown, onProgress?: (progress: SyncProgressDto_Serialize) => void) => {
        onProgressCallback = onProgress;
        return new Promise<RepositoryDto>((resolve) => {
          resolveClone = resolve;
        });
      },
    );

    const onOpenChange = vi.fn();
    const onCloned = vi.fn();
    const { rerender } = render(
      <CloneRepositoryDialog open onOpenChange={onOpenChange} onCloned={onCloned} />,
    );

    await user.type(
      screen.getByLabelText('Repository URL'),
      'https://github.com/gmstyle/rametto.git',
    );
    await user.type(screen.getByLabelText('Parent folder'), '/tmp');
    await user.click(screen.getByRole('button', { name: 'Clone' }));

    await waitFor(() => expect(apiMocks.cloneRepository).toHaveBeenCalledTimes(1));
    act(() => {
      onProgressCallback?.({
        jobId: 'job-clone-42',
        phase: 'receiving',
        message: 'Receiving objects',
        current: 1,
        total: 2,
        percent: 50,
      });
    });

    await user.keyboard('{Escape}');
    expect(onOpenChange).toHaveBeenCalledWith(false);

    rerender(
      <CloneRepositoryDialog open={false} onOpenChange={onOpenChange} onCloned={onCloned} />,
    );

    await waitFor(() => expect(apiMocks.cancelJob).toHaveBeenCalledWith('job-clone-42'));

    act(() => {
      resolveClone({
        repoId: 'repo-99',
        name: 'rametto',
        root: { display: '/tmp/rametto', bytesBase64: 'L3RtcC9yYW1ldHRv' },
      });
    });
    await Promise.resolve();
    expect(onCloned).not.toHaveBeenCalled();
  });
});
