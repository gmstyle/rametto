import { useMutation, useQueryClient } from '@tanstack/react-query';
import { History } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { CommandErrorAlert } from '@/components/CommandErrorAlert';
import { Button } from '@/components/ui/button';
import { ActionMenu, type MenuEntry } from '@/components/ui/menu';
import { Textarea } from '@/components/ui/textarea';
import {
  BackendCommandError,
  commandErrorMessageKey,
  extractCommandErrorDetails,
  type CommandMessageKey,
} from '@/lib/errors';
import { cn } from '@/lib/utils';

import { commitChanges } from './api';
import { useCommitTemplate, useRepositoryGitConfig, useRepositoryLog } from './queries';
import { invalidateRepositoryScopesFor } from './use-repo-changed-events';

interface CommitComposerProps {
  /** Repository identifier. */
  repoId: string;
  /** Optional callback to open repository settings (identity & commit signing). */
  onOpenRepoSettings?: () => void;
}

/** Anchored commit message composer with amend, optional signing toggle, and hook output. */
export function CommitComposer({ repoId, onOpenRepoSettings }: CommitComposerProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [commitMessage, setCommitMessage] = useState<string | null>(null);
  const [amend, setAmend] = useState(false);
  const [loadRecent, setLoadRecent] = useState(false);
  const [signOverride, setSignOverride] = useState<boolean | null>(null);

  const gitConfigQuery = useRepositoryGitConfig(repoId);
  const showSigningToggle = Boolean(
    gitConfigQuery.data &&
    (gitConfigQuery.data.effectiveCommitGpgsign || gitConfigQuery.data.effectiveSigningKey),
  );
  const signingFormatLabel =
    gitConfigQuery.data?.effectiveSigningFormat === 'ssh'
      ? 'SSH'
      : gitConfigQuery.data?.effectiveSigningFormat === 'x509'
        ? 'X.509'
        : 'GPG';
  const effectiveSign = signOverride ?? gitConfigQuery.data?.effectiveCommitGpgsign ?? false;
  const commitTemplateQuery = useCommitTemplate(repoId);
  const logQuery = useRepositoryLog(repoId, amend || loadRecent, 'head');
  const cachedAllLogQuery = useRepositoryLog(repoId, false, 'all');

  const headCommit = logQuery.data?.pages[0]?.commits[0]?.commit;
  const effectiveMessage =
    commitMessage ?? (amend ? (headCommit?.message ?? '') : (commitTemplateQuery.data ?? ''));
  const subjectLine = effectiveMessage.split('\n')[0] ?? '';
  const subjectRemaining = 50 - subjectLine.length;

  const recentLogPages = logQuery.data?.pages ?? cachedAllLogQuery.data?.pages;
  const recentMessages = useMemo(() => {
    const seen = new Set<string>();
    const list: { key: string; subject: string; full: string }[] = [];
    for (const page of recentLogPages ?? []) {
      for (const row of page.commits) {
        const full = row.commit.message.trim();
        if (!full || seen.has(full)) {
          continue;
        }
        seen.add(full);
        const firstLine = full.split('\n')[0]?.trim() || row.commit.summary;
        const subject = firstLine.length > 60 ? `${firstLine.slice(0, 57)}…` : firstLine;
        list.push({ key: row.commit.oid, subject, full });
        if (list.length >= 10) {
          return list;
        }
      }
    }
    return list;
  }, [recentLogPages]);

  const recentMenuItems: MenuEntry[] =
    recentMessages.length > 0
      ? recentMessages.map((entry) => ({
          kind: 'item',
          key: entry.key,
          label: entry.subject,
          onSelect: () => setCommitMessage(entry.full),
        }))
      : [
          {
            kind: 'item',
            key: 'recent-placeholder',
            label: logQuery.isError
              ? t('commits.error')
              : logQuery.isFetching || logQuery.isPending
                ? t('commits.loading')
                : t('commits.empty'),
            disabled: true,
            onSelect: () => undefined,
          },
        ];

  const commitMutation = useMutation({
    mutationFn: (request: { message: string; amend: boolean; sign: boolean | null }) =>
      commitChanges(repoId, request),
    onSuccess: () => {
      setCommitMessage(null);
      setAmend(false);
      setSignOverride(null);
      invalidateRepositoryScopesFor(queryClient, repoId, ['head', 'refs', 'status']);
    },
  });

  const commitErrorKey = commandErrorMessageKey(commitMutation.error);
  const visibleCommitError: CommandMessageKey | null = commitMutation.isError
    ? (commitErrorKey ?? 'commit.error')
    : null;
  const hookOutput =
    commitMutation.error instanceof BackendCommandError &&
    commitMutation.error.code === 'hook_failed'
      ? (commitMutation.error.details?.output ?? null)
      : null;
  const canCommit = effectiveMessage.trim().length > 0 && !commitMutation.isPending;

  return (
    <section
      aria-label={t('commit.title')}
      className="flex shrink-0 flex-col gap-2 border-t border-border bg-background p-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold">{t('commit.title')}</h3>
        <div className="flex items-center gap-1.5">
          <ActionMenu
            onOpenChange={(open) => {
              if (open) {
                setLoadRecent(true);
              }
            }}
            trigger={
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-5 text-muted-foreground hover:text-foreground"
                aria-label={t('commit.recentMessages')}
                title={t('commit.recentMessages')}
              >
                <History aria-hidden className="size-3.5" />
              </Button>
            }
            items={recentMenuItems}
          />
          <span
            aria-label={t('workspace.subjectRemaining', { count: subjectRemaining })}
            className={cn(
              'font-mono text-xs tabular-nums',
              subjectRemaining < 0 ? 'text-danger' : 'text-muted-foreground',
            )}
          >
            {subjectRemaining}
          </span>
        </div>
      </div>
      <Textarea
        aria-label={t('commit.messageLabel')}
        placeholder={
          amend && headCommit
            ? t('commit.amendPlaceholder', { summary: headCommit.summary })
            : t('commit.messagePlaceholder')
        }
        value={effectiveMessage}
        onChange={(event) => setCommitMessage(event.target.value)}
        rows={3}
        className="resize-none text-xs"
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={amend}
              onChange={(event) => {
                setAmend(event.target.checked);
                setCommitMessage(null);
              }}
            />
            {t('commit.amend')}
          </label>
          {showSigningToggle ? (
            <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={effectiveSign}
                onChange={(event) => setSignOverride(event.target.checked)}
              />
              <span>{t('commit.sign')}</span>
              {onOpenRepoSettings ? (
                <button
                  type="button"
                  onClick={onOpenRepoSettings}
                  className="rounded border border-border bg-surface px-1 py-0.5 font-mono text-[10px] text-primary hover:bg-accent"
                >
                  {signingFormatLabel}
                </button>
              ) : (
                <span className="rounded border border-border bg-surface px-1 py-0.5 font-mono text-[10px]">
                  {signingFormatLabel}
                </span>
              )}
            </label>
          ) : null}
        </div>
        <Button
          type="button"
          size="sm"
          className="h-7 text-xs"
          disabled={!canCommit}
          onClick={() =>
            commitMutation.mutate({
              message: effectiveMessage,
              amend,
              sign: showSigningToggle ? effectiveSign : null,
            })
          }
        >
          {commitMutation.isPending
            ? t('commit.working')
            : amend
              ? t('commit.amendButton')
              : t('commit.commitButton')}
        </Button>
      </div>
      {visibleCommitError && !hookOutput ? (
        <CommandErrorAlert
          message={t(visibleCommitError)}
          details={extractCommandErrorDetails(commitMutation.error)}
        />
      ) : visibleCommitError ? (
        <p role="alert" className="text-xs text-danger">
          {t(visibleCommitError)}
        </p>
      ) : null}
      {hookOutput ? (
        <pre
          aria-label={t('commit.hookOutputLabel')}
          className="max-h-32 overflow-auto rounded-md border border-border bg-surface p-2 font-mono text-xs break-words whitespace-pre-wrap text-foreground"
        >
          {hookOutput}
        </pre>
      ) : null}
    </section>
  );
}
