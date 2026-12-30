import { useState } from 'react';
import { useTranslation } from 'react-i18next';

interface CommandErrorAlertProps {
  /** Localized primary error message. */
  message: string;
  /** Optional diagnostic detail text toggled behind a disclosure button. */
  details?: string | null;
}

/** Compact error banner with optional collapsible diagnostic details. */
export function CommandErrorAlert({ message, details = null }: CommandErrorAlertProps) {
  const { t } = useTranslation();
  const [expandedForDetails, setExpandedForDetails] = useState<string | null>(null);
  const showDetails = details !== null && expandedForDetails === details;

  return (
    <div
      role="alert"
      className="rounded-md border border-danger/40 bg-diff-deletion-bg px-3 py-2 text-xs text-diff-deletion-foreground"
    >
      <div className="flex items-center justify-between gap-2">
        <span>{message}</span>
        {details ? (
          <button
            type="button"
            className="shrink-0 underline underline-offset-2"
            onClick={() =>
              setExpandedForDetails((current) => (current === details ? null : details))
            }
          >
            {showDetails ? t('sync.hideDetails') : t('sync.showDetails')}
          </button>
        ) : null}
      </div>
      {showDetails && details ? (
        <pre className="mt-2 max-h-24 overflow-auto font-mono text-[11px] whitespace-pre-wrap">
          {details}
        </pre>
      ) : null}
    </div>
  );
}
