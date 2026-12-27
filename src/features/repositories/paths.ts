import type { RawPathDto } from '@/lib/bindings';

/** Encodes a host path string as the raw UTF-8 path DTO accepted by commands. */
export function rawPathFromString(path: string): RawPathDto {
  const bytes = new TextEncoder().encode(path);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return {
    display: path,
    bytesBase64: btoa(binary),
  };
}
