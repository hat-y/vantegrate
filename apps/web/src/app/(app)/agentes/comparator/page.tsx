import { redirect } from 'next/navigation';

/** Short-lived NavApp URL → Setup → Agentes → A/B Benchmark. */
export default function LegacyAgentesComparatorRedirect() {
  redirect('/setup/agentes/comparator');
}
