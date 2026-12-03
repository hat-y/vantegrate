import type { AppIconProps } from '@/core/components/AppIcon';

export function SelliumIcon(props: AppIconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 200 200"
      role="img"
      aria-label={props['aria-label'] ?? 'Sellium'}
      width={props.size ?? 36}
      height={props.size ?? 36}
      className={props.className}
    >
      <path
        d="M 100 18 a 82 82 0 1 1 -53.5 144.2 L 28 178 a 4 4 0 0 1 -5.2 -5.2 L 38 156 A 82 82 0 0 1 100 18 Z"
        fill="#16C47F"
      />
      <path
        d="M 128 72 A 20 20 0 1 0 96 92 L 108 100 A 20 20 0 1 1 74 124"
        fill="none"
        stroke="#ffffff"
        strokeWidth={16}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx={163} cy={44} r={13} fill="#F5A623" />
      <circle
        cx={163}
        cy={44}
        r={13}
        fill="none"
        stroke="#ffffff"
        strokeWidth={4}
      />
    </svg>
  );
}
