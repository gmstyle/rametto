import { commands } from './bindings';
import { BackendCommandError } from './errors';

/** Opens an external `https://` URL in the system default browser. */
export async function openExternalUrl(url: string): Promise<void> {
  const result = await commands.openExternalUrl(url);
  if (result.status === 'error') {
    throw new BackendCommandError(result.error);
  }
}
