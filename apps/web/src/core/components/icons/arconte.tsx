import type { AppIconProps } from '@/core/components/AppIcon';

export function ArconteIcon(props: AppIconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 200 200"
      role="img"
      aria-label={props['aria-label'] ?? 'Arconte'}
      width={props.size ?? 36}
      height={props.size ?? 36}
      className={props.className}
    >
      <circle cx={100} cy={100} r={82} fill="#E5752A" />
      <g stroke="#ffffff" strokeWidth={9} strokeLinecap="round">
        <line x1={92} y1={58} x2={108} y2={58} />
        <line x1={82} y1={76} x2={118} y2={76} />
        <line x1={72} y1={94} x2={128} y2={94} />
      </g>
      <g stroke="#FFD89E" strokeWidth={9} strokeLinecap="round">
        <line x1={70} y1={112} x2={130} y2={112} />
      </g>
      <g stroke="#ffffff" strokeWidth={9} strokeLinecap="round">
        <line x1={55} y1={130} x2={82} y2={130} />
        <line x1={118} y1={130} x2={145} y2={130} />
        <line x1={48} y1={148} x2={78} y2={148} />
        <line x1={122} y1={148} x2={152} y2={148} />
      </g>
    </svg>
  );
}
