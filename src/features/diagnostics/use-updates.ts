import { useCallback, useEffect, useRef, useState } from 'react';

import { openExternalUrl } from '@/features/repositories/api';
import type { UpdateProgressDto, UpdateStatusDto } from '@/lib/bindings';
import {
  contextualCommandErrorKey,
  extractCommandErrorDetails,
  type ErrorMessageKey,
} from '@/lib/errors';

import { installAppUpdate, restartApplication, runUpdateCheck } from './api';

export interface UpdateInstallError {
  messageKey: ErrorMessageKey | 'updates.installError' | 'external.openError';
  details: string | null;
}

export interface AppUpdatesController {
  status: UpdateStatusDto | null;
  checking: boolean;
  installing: boolean;
  progress: UpdateProgressDto | null;
  installed: boolean;
  installError: UpdateInstallError | null;
  bannerDismissed: boolean;
  checkForUpdates: (options?: { silent?: boolean }) => Promise<void>;
  installUpdate: () => Promise<void>;
  openReleasePage: () => Promise<void>;
  restartToUpdate: () => Promise<void>;
  dismissBanner: () => void;
}

interface UseAppUpdatesOptions {
  autoCheckEnabled: boolean;
  preferencesLoaded: boolean;
}

/** Manages opt-in update checks, signed download/install progress, and restart. */
export function useAppUpdates({
  autoCheckEnabled,
  preferencesLoaded,
}: UseAppUpdatesOptions): AppUpdatesController {
  const [status, setStatus] = useState<UpdateStatusDto | null>(null);
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<UpdateProgressDto | null>(null);
  const [installed, setInstalled] = useState(false);
  const [installError, setInstallError] = useState<UpdateInstallError | null>(null);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const startupCheckedRef = useRef(false);

  const checkForUpdates = useCallback(async (options?: { silent?: boolean }) => {
    setChecking(true);
    setInstallError(null);
    if (!options?.silent) {
      setBannerDismissed(false);
    }
    try {
      const next = await runUpdateCheck();
      setStatus(next);
    } catch (error) {
      setStatus({
        status: 'error',
        currentVersion: '',
        latestVersion: null,
        releaseUrl: null,
        notes: extractCommandErrorDetails(error),
        checkedAt: Math.floor(Date.now() / 1000),
        channel: 'development',
        canAutoUpdate: false,
      });
    } finally {
      setChecking(false);
    }
  }, []);

  const installUpdate = useCallback(async () => {
    setInstalling(true);
    setInstallError(null);
    setProgress({ stage: 'downloading', downloadedBytes: 0, totalBytes: null });
    try {
      await installAppUpdate((nextProgress) => {
        setProgress(nextProgress);
      });
      setInstalled(true);
      setBannerDismissed(false);
    } catch (error) {
      setInstallError({
        messageKey: contextualCommandErrorKey(error, 'updates.installError'),
        details: extractCommandErrorDetails(error),
      });
    } finally {
      setInstalling(false);
    }
  }, []);

  const openReleasePage = useCallback(async () => {
    if (!status?.releaseUrl) {
      return;
    }
    try {
      await openExternalUrl(status.releaseUrl);
    } catch (error) {
      setInstallError({
        messageKey: contextualCommandErrorKey(error, 'external.openError'),
        details: extractCommandErrorDetails(error),
      });
    }
  }, [status]);

  const restartToUpdate = useCallback(async () => {
    try {
      await restartApplication();
    } catch (error) {
      setInstallError({
        messageKey: contextualCommandErrorKey(error, 'updates.installError'),
        details: extractCommandErrorDetails(error),
      });
    }
  }, []);

  const dismissBanner = useCallback(() => {
    setBannerDismissed(true);
  }, []);

  useEffect(() => {
    if (!preferencesLoaded || !autoCheckEnabled || startupCheckedRef.current) {
      return;
    }
    startupCheckedRef.current = true;
    void checkForUpdates({ silent: true });
  }, [autoCheckEnabled, checkForUpdates, preferencesLoaded]);

  return {
    status,
    checking,
    installing,
    progress,
    installed,
    installError,
    bannerDismissed,
    checkForUpdates,
    installUpdate,
    openReleasePage,
    restartToUpdate,
    dismissBanner,
  };
}
