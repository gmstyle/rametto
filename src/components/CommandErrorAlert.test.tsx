import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { CommandErrorAlert } from './CommandErrorAlert';

describe('CommandErrorAlert', () => {
  it('prefers fatal and error lines over wrapper and progress output', () => {
    const errorFallback =
      'git command failed (exit code Some(1)): Checking out files\nerror: pathspec missing';
    const { rerender } = render(
      <CommandErrorAlert message="A Git command failed." details={errorFallback} />,
    );
    expect(screen.getByText('error: pathspec missing')).toBeInTheDocument();

    rerender(<CommandErrorAlert message="A Git command failed." details="plain single line" />);
    expect(screen.getByText('plain single line')).toBeInTheDocument();
  });

  it('shows the fatal line inline and expands full output via Details', async () => {
    const user = userEvent.setup();
    const details =
      "git command failed (exit code Some(255)): Preparing worktree (new branch 'main')\nfatal: a branch named 'main' already exists";

    render(<CommandErrorAlert message="A Git command failed." details={details} />);

    expect(screen.getByText("fatal: a branch named 'main' already exists")).toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: 'Details' });
    await user.click(toggle);
    expect(screen.getByText(/Preparing worktree/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hide details' })).toBeInTheDocument();
  });

  it('strips the wrapper on single-line errors without showing a redundant toggle', () => {
    render(
      <CommandErrorAlert
        message="A Git command failed."
        details="git command failed (exit code Some(128)): fatal: already exists"
      />,
    );

    expect(screen.getByText('fatal: already exists')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Details' })).not.toBeInTheDocument();
  });

  it('strips the invalid operation prefix on single-line and multi-line errors', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <CommandErrorAlert
        message="Could not apply the patch."
        details="invalid operation: patch file exceeds maximum supported size (20 MiB)"
      />,
    );

    expect(
      screen.getByText('patch file exceeds maximum supported size (20 MiB)'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/invalid operation:/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Details' })).not.toBeInTheDocument();

    rerender(
      <CommandErrorAlert
        message="Could not apply the patch."
        details={
          'invalid operation: error: patch failed: alpha.txt:1\nerror: alpha.txt: patch does not apply'
        }
      />,
    );

    expect(screen.getByText('error: patch failed: alpha.txt:1')).toBeInTheDocument();
    expect(screen.queryByText(/invalid operation:/i)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByText(/error: alpha.txt: patch does not apply/)).toBeInTheDocument();
  });
});
