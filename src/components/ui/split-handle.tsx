import { useRef, useState, type PointerEvent } from 'react';

import { cn } from '@/lib/utils';

interface SplitHandleProps {
  /** Direction of the divider: `vertical` resizes width, `horizontal` resizes height. */
  orientation: 'vertical' | 'horizontal';
  /** Accessible label describing the divider. */
  label: string;
  /** Called with the pointer delta in pixels while dragging. */
  onDelta: (deltaPx: number) => void;
  /** Optional callback fired once when an active drag ends. */
  onDragEnd?: () => void;
}

/** Subtle pointer-draggable divider for resizable desktop split panes. */
export function SplitHandle({ orientation, label, onDelta, onDragEnd }: SplitHandleProps) {
  const [dragging, setDragging] = useState(false);
  const lastPosRef = useRef<number | null>(null);
  const isVertical = orientation === 'vertical';

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    lastPosRef.current = isVertical ? event.clientX : event.clientY;
    setDragging(true);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (lastPosRef.current === null) {
      return;
    }
    const current = isVertical ? event.clientX : event.clientY;
    const delta = current - lastPosRef.current;
    if (delta !== 0) {
      lastPosRef.current = current;
      onDelta(delta);
    }
  };

  const handlePointerUp = () => {
    const wasDragging = lastPosRef.current !== null;
    lastPosRef.current = null;
    setDragging(false);
    if (wasDragging) {
      onDragEnd?.();
    }
  };

  return (
    <div
      role="separator"
      aria-orientation={orientation}
      aria-label={label}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      className={cn(
        'group relative z-20 shrink-0 touch-none select-none',
        isVertical ? '-mx-[2px] w-[5px] cursor-col-resize' : '-my-[2px] h-[5px] cursor-row-resize',
      )}
    >
      <div
        className={cn(
          'absolute transition-colors',
          isVertical ? 'inset-y-0 left-[2px] w-px' : 'inset-x-0 top-[2px] h-px',
          dragging ? 'bg-primary' : 'bg-border group-hover:bg-primary',
        )}
      />
    </div>
  );
}
