import { useId } from 'react';

interface LogoProps {
  size?: number;
  showWordmark?: boolean;
  className?: string;
}

export function LogoMark({ size = 32 }: { size?: number }) {
  const gradId = useId();
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#6366F1" />
          <stop offset="100%" stopColor="#22D3EE" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="16" fill="#0E1528" stroke="rgba(165,180,252,0.2)" strokeWidth="1.5" />
      <path
        d="M24 19L11 32L24 45"
        stroke={`url(#${gradId})`}
        strokeWidth="4.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M40 19L53 32L40 45"
        stroke={`url(#${gradId})`}
        strokeWidth="4.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M35.5 14L26 33H33.5L28.5 50L39.5 29H32L35.5 14Z" fill="#22D3EE" />
    </svg>
  );
}

export function Logo({ size = 32, showWordmark = true, className = '' }: LogoProps) {
  return (
    <span className={`inline-flex items-center gap-2.5 select-none ${className}`}>
      <LogoMark size={size} />
      {showWordmark && (
        <span className="font-display font-bold tracking-tight text-text leading-none" style={{ fontSize: Math.round(size * 0.62) }}>
          Code <span className="text-live">Battle</span>
        </span>
      )}
    </span>
  );
}
