import { useMutation, useQueryClient } from '@tanstack/react-query';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { useState } from 'react';

import type { RawPathDto, RepositoryDto } from '@/lib/bindings';
import { commandErrorMessageKey, type CommandMessageKey } from '@/lib/errors';

import { openRepository } from './api';
import { rawPathFromString } from './paths';
import { repositoryKeys } from './queries';

interface UseOpenRepositoryOptions {
  /** Called after a repository opens successfully. */
  onOpened?: (repository: RepositoryDto) => void;
}

/** Shared folder picker and open mutation for the header and empty state. */
export function useOpenRepository({ onOpened }: UseOpenRepositoryOptions = {}) {
  const queryClient = useQueryClient();
  const [dialogError, setDialogError] = useState(false);
  const mutation = useMutation({
    mutationFn: (path: RawPathDto) => openRepository(path),
    onSuccess: (repository) => {
      void queryClient.invalidateQueries({ queryKey: repositoryKeys.recent });
      onOpened?.(repository);
    },
  });

  const openPath = (path: RawPathDto) => {
    setDialogError(false);
    mutation.mutate(path);
  };

  const pickAndOpen = async (title: string) => {
    setDialogError(false);
    mutation.reset();
    try {
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title,
      });
      if (typeof selected === 'string') {
        openPath(rawPathFromString(selected));
      }
    } catch {
      setDialogError(true);
    }
  };

  const errorKey: CommandMessageKey | null = mutation.isError
    ? (commandErrorMessageKey(mutation.error) ?? 'picker.openFailed')
    : null;

  return {
    openPath,
    pickAndOpen,
    isPending: mutation.isPending,
    dialogError,
    errorKey,
  };
}
