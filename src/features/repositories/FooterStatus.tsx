import { Check } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { RepositoryDto } from '@/lib/bindings';

interface FooterStatusProps {
  /** Active repository displayed in the minimal footer. */
  repository: RepositoryDto;
}

/** Minimal footer display showing the active repository path (click to copy). */
export function FooterStatus({ repository }: FooterStatusProps) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(repository.root.display);
    setCopied(true);
  };

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2 text-[0.6875rem] text-muted-foreground">
      <button
        type="button"
        onClick={handleCopy}
        title={t('external.copyRepoPath')}
        className="inline-flex min-w-0 items-center gap-1.5 truncate rounded px-1 py-0.5 font-mono transition-colors hover:bg-surface-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:outline-none"
      >
        <span className="truncate">{repository.root.display}</span>
        {copied ? (
          <span className="inline-flex shrink-0 items-center gap-1 font-sans text-success">
            <Check aria-hidden className="size-3" />
            {t('changes.pathCopied')}
          </span>
        ) : null}
      </button>
    </div>
  );
}
