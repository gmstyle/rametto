import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { ErrorBoundary } from './ErrorBoundary';

function Broken({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) {
    throw new Error('panel failed');
  }
  return <p>Panel content</p>;
}

function Harness({ shouldThrow }: { shouldThrow: boolean }) {
  return (
    <ErrorBoundary>
      <Broken shouldThrow={shouldThrow} />
    </ErrorBoundary>
  );
}

describe('ErrorBoundary', () => {
  it('catches render failures, shows a localized fallback and retries', async () => {
    const user = userEvent.setup();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { rerender } = render(<Harness shouldThrow />);

    expect(screen.getByRole('alert')).toHaveTextContent('This panel failed to render.');

    rerender(<Harness shouldThrow={false} />);
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(screen.getByText('Panel content')).toBeInTheDocument();
    consoleError.mockRestore();
  });
});
