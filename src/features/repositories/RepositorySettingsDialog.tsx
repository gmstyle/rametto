import { useMutation, useQueryClient } from '@tanstack/react-query';
import { open as openFileDialog } from '@tauri-apps/plugin-dialog';
import { FolderOpen, ShieldCheck } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { CommandErrorAlert } from '@/components/CommandErrorAlert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import type {
  ConfigScopeDto,
  RepositoryGitConfigDto_Serialize,
  SigningFormatDto,
} from '@/lib/bindings';
import { commandErrorMessageKey, extractCommandErrorDetails } from '@/lib/errors';

import { updateRepositoryGitConfig } from './api';
import { repositoryKeys, useRepositoryGitConfig } from './queries';

interface RepositorySettingsDialogProps {
  /** Repository identifier. */
  repoId: string;
  /** Repository display name. */
  repoName: string;
  /** Repository root path display text. */
  repoPath: string;
  /** Whether the dialog is open. */
  open: boolean;
  /** Opens or closes the dialog. */
  onOpenChange: (open: boolean) => void;
}

/** Modal for configuring repository-local or global Git identity and commit/tag signing. */
export function RepositorySettingsDialog({
  repoId,
  repoName,
  repoPath,
  open,
  onOpenChange,
}: RepositorySettingsDialogProps) {
  const { t } = useTranslation();
  const configQuery = useRepositoryGitConfig(repoId, open);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('repoSettings.title', { name: repoName })}
      description={repoPath}
      className="max-h-[min(46rem,calc(100vh-2rem))] w-[min(36rem,calc(100vw-2rem))]"
      bodyClassName={configQuery.data ? 'mx-0 flex flex-col overflow-hidden px-0 py-0' : undefined}
    >
      {configQuery.isPending ? (
        <p role="status" className="p-2 text-sm text-muted-foreground">
          {t('repoSettings.loading')}
        </p>
      ) : configQuery.isError ? (
        <CommandErrorAlert
          message={t(commandErrorMessageKey(configQuery.error) ?? 'repoSettings.loadError')}
          details={extractCommandErrorDetails(configQuery.error)}
        />
      ) : configQuery.data ? (
        <RepositorySettingsForm
          key={`${repoId}:${configQuery.dataUpdatedAt}`}
          repoId={repoId}
          config={configQuery.data}
          onClose={() => onOpenChange(false)}
        />
      ) : null}
    </Dialog>
  );
}

interface RepositorySettingsFormProps {
  repoId: string;
  config: RepositoryGitConfigDto_Serialize;
  onClose: () => void;
}

function RepositorySettingsForm({ repoId, config, onClose }: RepositorySettingsFormProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [scope, setScope] = useState<ConfigScopeDto>('local');
  const [userName, setUserName] = useState(config.localUserName ?? '');
  const [userEmail, setUserEmail] = useState(config.localUserEmail ?? '');
  const [signingFormat, setSigningFormat] = useState<SigningFormatDto>(
    config.localSigningFormat ?? config.effectiveSigningFormat,
  );
  const [signingKey, setSigningKey] = useState(config.localSigningKey ?? '');
  const [commitGpgsign, setCommitGpgsign] = useState<boolean>(
    config.localCommitGpgsign ?? config.effectiveCommitGpgsign,
  );
  const [tagGpgsign, setTagGpgsign] = useState<boolean>(
    config.localTagGpgsign ?? config.effectiveTagGpgsign,
  );
  const [sshAllowedSigners, setSshAllowedSigners] = useState(config.localSshAllowedSigners ?? '');

  const keysForFormat = useMemo(
    () => config.discoveredKeys.filter((key) => key.format === signingFormat),
    [config.discoveredKeys, signingFormat],
  );

  const saveMutation = useMutation({
    mutationFn: (targetScope: ConfigScopeDto) => {
      const hasSigningKey = signingKey.trim().length > 0;
      const shouldStoreFormat = hasSigningKey || commitGpgsign || tagGpgsign;
      return updateRepositoryGitConfig(repoId, {
        scope: targetScope,
        userName: userName.trim() || null,
        userEmail: userEmail.trim() || null,
        signingFormat: shouldStoreFormat ? signingFormat : null,
        signingKey: signingKey.trim() || null,
        commitGpgsign: hasSigningKey || commitGpgsign ? commitGpgsign : null,
        tagGpgsign: hasSigningKey || tagGpgsign ? tagGpgsign : null,
        sshAllowedSigners: signingFormat === 'ssh' ? sshAllowedSigners.trim() || null : null,
      });
    },
    onSuccess: (updated, targetScope) => {
      queryClient.setQueryData(repositoryKeys.gitConfig(repoId), updated);
      void queryClient.invalidateQueries({ queryKey: repositoryKeys.state(repoId) });
      void queryClient.invalidateQueries({ queryKey: repositoryKeys.signature(repoId) });
      if (targetScope === 'global') {
        void queryClient.invalidateQueries({
          predicate: (query) =>
            query.queryKey[0] === 'repository' &&
            query.queryKey[1] !== repoId &&
            (query.queryKey[2] === 'signature' || query.queryKey[2] === 'git-config'),
        });
      }
      onClose();
    },
  });

  const handleScopeChange = (nextScope: ConfigScopeDto) => {
    setScope(nextScope);
    if (nextScope === 'local') {
      setUserName(config.localUserName ?? '');
      setUserEmail(config.localUserEmail ?? '');
      setSigningFormat(config.localSigningFormat ?? config.effectiveSigningFormat);
      setSigningKey(config.localSigningKey ?? '');
      setCommitGpgsign(config.localCommitGpgsign ?? config.effectiveCommitGpgsign);
      setTagGpgsign(config.localTagGpgsign ?? config.effectiveTagGpgsign);
      setSshAllowedSigners(config.localSshAllowedSigners ?? '');
    } else {
      setUserName(config.effectiveUserName ?? '');
      setUserEmail(config.effectiveUserEmail ?? '');
      setSigningFormat(config.effectiveSigningFormat);
      setSigningKey(config.effectiveSigningKey ?? '');
      setCommitGpgsign(config.effectiveCommitGpgsign);
      setTagGpgsign(config.effectiveTagGpgsign);
      setSshAllowedSigners(config.effectiveSshAllowedSigners ?? '');
    }
  };

  const browseFile = async (onPicked: (path: string) => void) => {
    const picked = await openFileDialog({ multiple: false, directory: false });
    if (typeof picked === 'string' && picked.length > 0) {
      onPicked(picked);
    }
  };

  return (
    <form
      className="flex min-h-0 flex-1 flex-col text-xs"
      onSubmit={(event) => {
        event.preventDefault();
        saveMutation.mutate(scope);
      }}
    >
      <div className="r-scroll -mx-1 flex min-h-0 flex-1 flex-col gap-3 overflow-auto px-1 py-0.5">
        <label className="flex flex-col gap-1">
          <span className="font-medium text-muted-foreground">{t('repoSettings.scopeLabel')}</span>
          <Select
            aria-label={t('repoSettings.scopeLabel')}
            value={scope}
            onChange={(event) => handleScopeChange(event.target.value as ConfigScopeDto)}
          >
            <option value="local">{t('repoSettings.scopeLocal')}</option>
            <option value="global">{t('repoSettings.scopeGlobal')}</option>
          </Select>
        </label>

        <section className="flex flex-col gap-2.5 rounded-md border border-border bg-surface-muted/30 p-3">
          <h3 className="text-xs font-semibold text-foreground">
            {t('repoSettings.identityTitle')}
          </h3>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <label className="flex flex-col gap-1">
              <span className="text-muted-foreground">{t('repoSettings.nameLabel')}</span>
              <Input
                aria-label={t('repoSettings.nameLabel')}
                value={userName}
                placeholder={
                  scope === 'local' && config.effectiveUserName
                    ? t('repoSettings.inherited', { value: config.effectiveUserName })
                    : t('repoSettings.namePlaceholder')
                }
                onChange={(event) => setUserName(event.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-muted-foreground">{t('repoSettings.emailLabel')}</span>
              <Input
                aria-label={t('repoSettings.emailLabel')}
                value={userEmail}
                placeholder={
                  scope === 'local' && config.effectiveUserEmail
                    ? t('repoSettings.inherited', { value: config.effectiveUserEmail })
                    : t('repoSettings.emailPlaceholder')
                }
                onChange={(event) => setUserEmail(event.target.value)}
              />
            </label>
          </div>
        </section>

        <section className="flex flex-col gap-2.5 rounded-md border border-border bg-surface-muted/30 p-3">
          <div className="flex items-center gap-1.5">
            <ShieldCheck aria-hidden className="size-3.5 text-primary" />
            <h3 className="text-xs font-semibold text-foreground">
              {t('repoSettings.signingTitle')}
            </h3>
          </div>

          <label className="flex flex-col gap-1">
            <span className="text-muted-foreground">{t('repoSettings.signingFormatLabel')}</span>
            <Select
              aria-label={t('repoSettings.signingFormatLabel')}
              value={signingFormat}
              onChange={(event) => setSigningFormat(event.target.value as SigningFormatDto)}
            >
              <option value="openPgp">{t('repoSettings.formatOpenPgp')}</option>
              <option value="ssh">{t('repoSettings.formatSsh')}</option>
              <option value="x509">{t('repoSettings.formatX509')}</option>
            </Select>
          </label>

          {keysForFormat.length > 0 ? (
            <label className="flex flex-col gap-1">
              <span className="text-muted-foreground">{t('repoSettings.detectedKeysLabel')}</span>
              <Select
                aria-label={t('repoSettings.detectedKeysLabel')}
                value=""
                onChange={(event) => {
                  if (event.target.value) {
                    setSigningKey(event.target.value);
                  }
                }}
              >
                <option value="">{t('repoSettings.selectDetectedKey')}</option>
                {keysForFormat.map((key) => (
                  <option key={`${key.format}:${key.value}`} value={key.value}>
                    {key.label}
                  </option>
                ))}
              </Select>
            </label>
          ) : null}

          <label className="flex flex-col gap-1">
            <span className="text-muted-foreground">{t('repoSettings.signingKeyLabel')}</span>
            <div className="flex items-center gap-1.5">
              <Input
                aria-label={t('repoSettings.signingKeyLabel')}
                className="font-mono text-xs"
                value={signingKey}
                placeholder={
                  scope === 'local' && config.effectiveSigningKey
                    ? t('repoSettings.inherited', { value: config.effectiveSigningKey })
                    : signingFormat === 'ssh'
                      ? '~/.ssh/id_ed25519.pub'
                      : t('repoSettings.signingKeyPlaceholder')
                }
                onChange={(event) => setSigningKey(event.target.value)}
              />
              {signingFormat === 'ssh' ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="shrink-0"
                  onClick={() => void browseFile(setSigningKey)}
                >
                  <FolderOpen aria-hidden className="size-3.5" />
                  {t('repoSettings.browse')}
                </Button>
              ) : null}
            </div>
          </label>

          {signingFormat === 'ssh' ? (
            <label className="flex flex-col gap-1">
              <span className="text-muted-foreground">{t('repoSettings.allowedSignersLabel')}</span>
              <div className="flex items-center gap-1.5">
                <Input
                  aria-label={t('repoSettings.allowedSignersLabel')}
                  className="font-mono text-xs"
                  value={sshAllowedSigners}
                  placeholder={
                    scope === 'local' && config.effectiveSshAllowedSigners
                      ? t('repoSettings.inherited', { value: config.effectiveSshAllowedSigners })
                      : '~/.config/git/allowed_signers'
                  }
                  onChange={(event) => setSshAllowedSigners(event.target.value)}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="shrink-0"
                  onClick={() => void browseFile(setSshAllowedSigners)}
                >
                  <FolderOpen aria-hidden className="size-3.5" />
                  {t('repoSettings.browse')}
                </Button>
              </div>
              <span className="text-[11px] text-muted-foreground">
                {t('repoSettings.allowedSignersHint')}
              </span>
            </label>
          ) : null}

          <div className="flex flex-col gap-1.5 pt-1">
            <label className="inline-flex items-center gap-2 text-foreground">
              <input
                type="checkbox"
                checked={commitGpgsign}
                onChange={(event) => setCommitGpgsign(event.target.checked)}
              />
              {t('repoSettings.signCommitsAuto')}
            </label>
            <label className="inline-flex items-center gap-2 text-foreground">
              <input
                type="checkbox"
                checked={tagGpgsign}
                onChange={(event) => setTagGpgsign(event.target.checked)}
              />
              {t('repoSettings.signTagsAuto')}
            </label>
          </div>
        </section>

        {saveMutation.isError ? (
          <CommandErrorAlert
            message={t(commandErrorMessageKey(saveMutation.error) ?? 'repoSettings.saveError')}
            details={extractCommandErrorDetails(saveMutation.error)}
          />
        ) : null}
      </div>

      <div className="mt-4 flex shrink-0 justify-end gap-2 border-t border-border pt-3">
        <Button type="button" variant="outline" disabled={saveMutation.isPending} onClick={onClose}>
          {t('dialog.cancel')}
        </Button>
        <Button type="submit" disabled={saveMutation.isPending}>
          {saveMutation.isPending ? t('dialog.working') : t('repoSettings.save')}
        </Button>
      </div>
    </form>
  );
}
