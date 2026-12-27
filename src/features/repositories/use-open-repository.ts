import { useMutation, useQueryClient } from '@tanstack/react-query';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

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
  const onOpenedRef = useRef(onOpened);

  useEffect(() => {
    onOpenedRef.current = onOpened;
  }, [onOpened]);

  const mutation = useMutation({
    mutationFn: (path: RawPathDto) => openRepository(path),
    onSuccess: (repository) => {
      void queryClient.invalidateQueries({ queryKey: repositoryKeys.recent });
      onOpenedRef.current?.(repository);
    },
  });

  const { mutate, reset, isPending, isError, error } = mutation;

  const openPath = useCallback(
    (path: RawPathDto) => {
      setDialogError(false);
      mutate(path);
    },
    [mutate],
  );

  const pickAndOpen = useCallback(
    async (title: string) => {
      setDialogError(false);
      reset();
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
    },
    [openPath, reset],
  );

  const errorKey: CommandMessageKey | null = isError
    ? (commandErrorMessageKey(error) ?? 'picker.openFailed')
    : null;

  return useMemo(
    () => ({
      openPath,
      pickAndOpen,
      isPending,
      dialogError,
      errorKey,
    }),
    [openPath, pickAndOpen, isPending, dialogError, errorKey],
  );
}
