import { useState } from 'react';
import { useTranslation } from 'react-i18next';

interface CommandErrorAlertProps {
  /** Localized primary error message. */
  message: string;
  /** Optional diagnostic detail text toggled behind a disclosure button. */
  details?: string | null;
}

const ERROR_WRAPPER_PREFIX = /^(?:git command failed \(exit code .*?\)|invalid operation):\s*/i;

/** Extracts the most informative summary line from raw Git command error details. */
function extractErrorSummaryLine(details: string): string | null {
  const cleaned = details
    .trim()
    .split('\n')
    .map((line) => line.trim().replace(ERROR_WRAPPER_PREFIX, '').trim())
    .filter((line) => line.length > 0);
  if (cleaned.length === 0) {
    return null;
  }
  return (
    cleaned.find((line) => /^fatal:/i.test(line)) ??
    cleaned.find((line) => /^error:/i.test(line)) ??
    cleaned[0] ??
    null
  );
}

/** Compact error banner with concise inline detail and optional collapsible full output. */
export function CommandErrorAlert({ message, details = null }: CommandErrorAlertProps) {
  const { t } = useTranslation();
  const [expandedForDetails, setExpandedForDetails] = useState<string | null>(null);
  const trimmedDetails = details?.trim() ?? '';
  const nonEmptyLines = trimmedDetails
    ? trimmedDetails
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
    : [];
  const inlineSummary = details ? extractErrorSummaryLine(details) : null;
  const hasExtraDetails = nonEmptyLines.length > 1 || trimmedDetails.length > 140;
  const showDetails = hasExtraDetails && details !== null && expandedForDetails === details;

  return (
    <div
      role="alert"
      className="rounded-md border border-danger/40 bg-diff-deletion-bg px-3 py-2 text-xs text-diff-deletion-foreground"
    >
      <div className="flex items-start justify-between gap-2">
        <span className="min-w-0 break-words">{message}</span>
        {hasExtraDetails && details ? (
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
      {!showDetails && inlineSummary && inlineSummary !== message ? (
        <p className="mt-1 font-mono text-[11px] break-words opacity-90">{inlineSummary}</p>
      ) : null}
      {showDetails && details ? (
        <pre className="mt-2 max-h-24 overflow-auto font-mono text-[11px] whitespace-pre-wrap">
          {details}
        </pre>
      ) : null}
    </div>
  );
}
