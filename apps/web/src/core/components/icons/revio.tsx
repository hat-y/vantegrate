import type { AppIconProps } from '@/core/components/AppIcon';

export function RevioIcon(props: AppIconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 200 200"
      role="img"
      aria-label={props['aria-label'] ?? 'Revio'}
      width={props.size ?? 36}
      height={props.size ?? 36}
      className={props.className}
    >
      <circle cx={100} cy={100} r={82} fill="#7C3AED" />
      <g
        fill="none"
        stroke="#ffffff"
        strokeWidth={16}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <line x1={76} y1={68} x2={76} y2={140} />
        <path d="M 76 68 L 102 68 A 18 18 0 0 1 102 104 L 76 104" />
        <line x1={100} y1={102} x2={130} y2={140} />
      </g>
      <circle cx={152} cy={54} r={6} fill="#F5A623" />
      <path
        d="M 156 41 A 14 14 0 0 1 165 50"
        fill="none"
        stroke="#F5A623"
        strokeWidth={5}
        strokeLinecap="round"
      />
      <path
        d="M 158 31 A 24 24 0 0 1 175 48"
        fill="none"
        stroke="#F5A623"
        strokeWidth={5}
        strokeLinecap="round"
      />
    </svg>
  );
}
