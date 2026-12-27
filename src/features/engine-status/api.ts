import { commands, type EngineStatusDto } from '@/lib/bindings';
import { BackendCommandError } from '@/lib/errors';

/** Fetches Git engine availability and versions through the typed IPC command. */
export async function fetchEngineStatus(): Promise<EngineStatusDto> {
  const result = await commands.engineStatus();
  if (result.status === 'error') {
    throw new BackendCommandError(result.error);
  }
  return result.data;
}
