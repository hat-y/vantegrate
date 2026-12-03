import { SETUP_REGISTRY } from '@/core/setup/registry';
import { SetupShell } from '@/core/setup/components/SetupShell';

/**
 * Shared Setup chrome for every /setup route — including item detail —
 * so Administración → User stays on screen while editing Permission Sets.
 */
export default function SetupLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <SetupShell sections={SETUP_REGISTRY}>{children}</SetupShell>;
}
