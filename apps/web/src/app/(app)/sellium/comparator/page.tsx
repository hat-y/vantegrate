import { redirect } from 'next/navigation';

/** Legacy workspace URL → Setup → Agentes → A/B Benchmark. */
export default function LegacySelliumComparatorRedirect() {
  redirect('/setup/agentes/comparator');
}
