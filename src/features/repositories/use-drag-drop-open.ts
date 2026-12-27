import { getCurrentWebview } from '@tauri-apps/api/webview';
import { useEffect, useRef, useState } from 'react';

/** Listens for OS drag-and-drop folder events on the Tauri webview. */
export function useDragDropOpen(onDropPath: (path: string) => void): boolean {
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const onDropRef = useRef(onDropPath);

  useEffect(() => {
    onDropRef.current = onDropPath;
  }, [onDropPath]);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;

    try {
      const webview = getCurrentWebview();
      void webview
        .onDragDropEvent((event) => {
          if (!active) {
            return;
          }
          if (event.payload.type === 'enter') {
            setIsDraggingOver(true);
          } else if (event.payload.type === 'leave') {
            setIsDraggingOver(false);
          } else if (event.payload.type === 'drop') {
            setIsDraggingOver(false);
            const dropped = event.payload.paths[0];
            if (typeof dropped === 'string' && dropped.length > 0) {
              onDropRef.current(dropped);
            }
          }
        })
        .then((dispose) => {
          if (active) {
            unlisten = dispose;
          } else {
            dispose();
          }
        })
        .catch(() => undefined);
    } catch {
      // Non-Tauri environments (e.g. unit tests without internals) skip drag-drop wiring.
    }

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  return isDraggingOver;
}
