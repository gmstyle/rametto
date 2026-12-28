import { cn } from '@/lib/utils';

interface RamettoLogoProps {
  /** Additional class names for sizing. */
  className?: string;
}

/** Exact Rametto brand mark SVG. */
export function RamettoLogo({ className }: RamettoLogoProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 1024 1024"
      aria-hidden="true"
      className={cn('size-6 shrink-0', className)}
    >
      <rect x="64" y="64" width="896" height="896" rx="224" fill="#1d3b31" />
      <path d="M360 700V328" fill="none" stroke="#e8f5ee" strokeWidth="72" strokeLinecap="round" />
      <path
        d="M360 520c132 0 196-76 272-148"
        fill="none"
        stroke="#9fe0bd"
        strokeWidth="72"
        strokeLinecap="round"
      />
      <circle cx="360" cy="292" r="62" fill="#e8f5ee" />
      <circle cx="666" cy="340" r="62" fill="#9fe0bd" />
      <circle cx="360" cy="716" r="62" fill="#e8f5ee" />
    </svg>
  );
}
