import { useTranslation } from 'react-i18next';

import { Dialog } from '@/components/ui/dialog';

interface ShortcutsDialogProps {
  /** Whether the dialog is open. */
  open: boolean;
  /** Called when the dialog requests to open or close. */
  onOpenChange: (open: boolean) => void;
}

/** Modal listing global and workspace keyboard shortcuts. */
export function ShortcutsDialog({ open, onOpenChange }: ShortcutsDialogProps) {
  const { t } = useTranslation();

  const entries: readonly (readonly [string, string])[] = [
    ['Ctrl/Cmd+K', t('shortcuts.commandPalette')],
    ['Space', t('workspace.diffPeek')],
    ['Ctrl/Cmd+O', t('shortcuts.openRepository')],
    ['Ctrl/Cmd+W', t('shortcuts.closeTab')],
    ['Ctrl/Cmd+,', t('shortcuts.settings')],
    ['Ctrl/Cmd+Q', t('shortcuts.quit')],
    ['?', t('shortcuts.help')],
    ['Esc', t('shortcuts.closeDialog')],
  ];

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('shortcuts.title')}
      description={t('shortcuts.description')}
    >
      <ul className="flex flex-col gap-2 text-sm">
        {entries.map(([keys, label]) => (
          <li key={keys} className="flex items-center justify-between gap-4">
            <span>{label}</span>
            <kbd className="rounded-md border border-border bg-surface-muted px-2 py-0.5 font-mono text-xs">
              {keys}
            </kbd>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
