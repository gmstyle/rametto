import { save } from '@tauri-apps/plugin-dialog';
import { AlertTriangle, Download, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import type { DiagnosticsSummaryDto, UpdateStatusDto } from '@/lib/bindings';

import { EngineStatus } from '@/features/engine-status/EngineStatus';
import { usePreferencesContext } from '../settings/preferences-context';
import {
  clearDiagnosticsLog,
  exportDiagnosticsReport,
  fetchDiagnosticsSummary,
  runUpdateCheck,
} from './api';

type NoticeKey =
  | 'diagnostics.exportSuccess'
  | 'diagnostics.exportError'
  | 'diagnostics.clearSuccess'
  | 'diagnostics.clearError'
  | 'updates.error';

interface DiagnosticsDialogProps {
  /** Whether the dialog is open. */
  open: boolean;
  /** Called when the dialog requests to close. */
  onOpenChange: (open: boolean) => void;
}

function levelBadgeClass(level: DiagnosticsSummaryDto['entries'][number]['level']): string {
  switch (level) {
    case 'error':
      return 'bg-diff-deletion-bg text-diff-deletion-foreground';
    case 'warn':
      return 'bg-diff-notice-bg text-diff-notice-foreground';
    case 'info':
      return 'bg-surface-muted text-muted-foreground';
  }
}

/** Local-only diagnostics, crash status, and opt-in channel-aware update dialog. */
export function DiagnosticsDialog({ open, onOpenChange }: DiagnosticsDialogProps) {
  const { t, i18n } = useTranslation();
  const preferences = usePreferencesContext();
  const [summary, setSummary] = useState<DiagnosticsSummaryDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatusDto | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; key: NoticeKey } | null>(null);
  const timeFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language, {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }),
    [i18n.language],
  );

  const loadSummary = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const data = await fetchDiagnosticsSummary();
      setSummary(data);
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) {
      return;
    }
    let active = true;
    void fetchDiagnosticsSummary()
      .then((data) => {
        if (active) {
          setSummary(data);
          setLoadError(false);
          setNotice(null);
        }
      })
      .catch(() => {
        if (active) {
          setLoadError(true);
        }
      });
    return () => {
      active = false;
    };
  }, [open]);

  const handleCheckUpdates = async () => {
    setCheckingUpdates(true);
    setNotice(null);
    try {
      const status = await runUpdateCheck();
      setUpdateStatus(status);
    } catch {
      setNotice({ kind: 'error', key: 'updates.error' });
    } finally {
      setCheckingUpdates(false);
    }
  };

  const handleExport = async () => {
    setNotice(null);
    try {
      const destination = await save({
        title: t('diagnostics.exportDialogTitle'),
        defaultPath: summary?.defaultExportPath || 'rametto-diagnostics.txt',
      });
      if (!destination) {
        return;
      }
      await exportDiagnosticsReport(destination);
      setNotice({ kind: 'ok', key: 'diagnostics.exportSuccess' });
    } catch {
      setNotice({ kind: 'error', key: 'diagnostics.exportError' });
    }
  };

  const handleClear = async () => {
    setNotice(null);
    try {
      await clearDiagnosticsLog();
      setNotice({ kind: 'ok', key: 'diagnostics.clearSuccess' });
      await loadSummary();
    } catch {
      setNotice({ kind: 'error', key: 'diagnostics.clearError' });
    }
  };

  const renderUpdateStatus = () => {
    if (!updateStatus) {
      return null;
    }
    switch (updateStatus.status) {
      case 'upToDate':
        return (
          <p className="text-xs text-success">
            {t('updates.upToDate', { version: updateStatus.currentVersion })}
          </p>
        );
      case 'available':
        return (
          <p className="text-xs font-medium text-primary">
            {t('updates.available', {
              latest: updateStatus.latestVersion ?? '',
              current: updateStatus.currentVersion,
            })}
          </p>
        );
      case 'managedByPackageManager':
        return (
          <p className="text-xs text-muted-foreground">{t('updates.managedByPackageManager')}</p>
        );
      case 'unconfigured':
        return <p className="text-xs text-muted-foreground">{t('updates.unconfigured')}</p>;
      case 'error':
        return <p className="text-xs text-danger">{t('updates.error')}</p>;
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('diagnostics.title')}
      description={t('diagnostics.description')}
      className="max-w-xl"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2.5 text-xs"
              disabled={!summary}
              onClick={() => void handleExport()}
            >
              <Download aria-hidden className="size-3.5" />
              {t('diagnostics.export')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2.5 text-xs"
              disabled={!summary}
              onClick={() => void handleClear()}
            >
              <Trash2 aria-hidden className="size-3.5" />
              {t('diagnostics.clear')}
            </Button>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 px-3 text-xs"
            onClick={() => onOpenChange(false)}
          >
            {t('dialog.close')}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3 text-xs">
        <div className="flex items-center gap-2 rounded-md border border-border bg-surface-muted px-2.5 py-2 text-foreground">
          <ShieldCheck aria-hidden className="size-4 shrink-0 text-success" />
          <span>{t('diagnostics.zeroTelemetry')}</span>
        </div>

        <div className="rounded-md border border-border bg-background p-2.5">
          <EngineStatus />
        </div>

        {loading ? (
          <p role="status" className="text-muted-foreground">
            {t('diagnostics.loading')}
          </p>
        ) : null}

        {loadError ? (
          <p role="alert" className="text-danger">
            {t('diagnostics.error')}
          </p>
        ) : null}

        {summary ? (
          <>
            <dl className="grid grid-cols-3 gap-2 rounded-md border border-border bg-background p-2.5">
              <div>
                <dt className="text-muted-foreground">{t('diagnostics.version')}</dt>
                <dd className="font-mono font-semibold">{summary.appVersion}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t('diagnostics.platform')}</dt>
                <dd className="font-mono font-medium">
                  {summary.os}/{summary.arch}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t('diagnostics.channel')}</dt>
                <dd className="font-medium">{t(`diagnostics.channels.${summary.channel}`)}</dd>
              </div>
            </dl>

            {summary.lastCrash ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-danger/30 bg-diff-deletion-bg px-2.5 py-2 text-diff-deletion-foreground"
              >
                <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
                <div className="min-w-0">
                  <p className="font-semibold">{t('diagnostics.lastCrash')}</p>
                  <p className="truncate font-mono">{summary.lastCrash.summary}</p>
                </div>
              </div>
            ) : null}

            <section
              aria-label={t('updates.title')}
              className="flex flex-col gap-2 rounded-md border border-border bg-background p-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold">{t('updates.title')}</span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 px-2.5 text-xs"
                  disabled={checkingUpdates}
                  onClick={() => void handleCheckUpdates()}
                >
                  <RefreshCw
                    aria-hidden
                    className={checkingUpdates ? 'size-3 animate-spin' : 'size-3'}
                  />
                  {checkingUpdates ? t('updates.checking') : t('updates.checkButton')}
                </Button>
              </div>
              <label className="inline-flex items-center gap-2 text-muted-foreground">
                <input
                  type="checkbox"
                  checked={Boolean(preferences.preferences.checkForUpdates)}
                  onChange={(event) => preferences.setCheckForUpdates(event.target.checked)}
                />
                <span>{t('updates.optInLabel')}</span>
              </label>
              {renderUpdateStatus()}
            </section>

            <section className="flex flex-col gap-1.5">
              <p className="font-semibold text-muted-foreground">
                {t('diagnostics.entriesTitle', { count: summary.entries.length })}
              </p>
              <div className="r-scroll max-h-44 overflow-auto rounded-md border border-border bg-surface">
                {summary.entries.length === 0 ? (
                  <p className="p-3 text-muted-foreground">{t('diagnostics.entriesEmpty')}</p>
                ) : (
                  <ul className="divide-y divide-border/60 font-mono text-[0.6875rem]">
                    {summary.entries.map((entry, index) => (
                      <li
                        key={`${String(entry.timestampUnix)}-${String(index)}`}
                        className="flex gap-2 px-2.5 py-1.5"
                      >
                        <span
                          className={`h-fit shrink-0 rounded px-1 py-0.5 text-[0.625rem] font-semibold uppercase ${levelBadgeClass(entry.level)}`}
                        >
                          {entry.level}
                        </span>
                        <span className="shrink-0 text-muted-foreground">
                          {timeFormatter.format(new Date(entry.timestampUnix * 1000))}
                        </span>
                        <span className="shrink-0 text-primary">{entry.target}</span>
                        <span className="min-w-0 break-words text-foreground">{entry.message}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
          </>
        ) : null}

        {notice ? (
          <p
            role={notice.kind === 'error' ? 'alert' : 'status'}
            className={notice.kind === 'error' ? 'text-danger' : 'text-success'}
          >
            {t(notice.key)}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
