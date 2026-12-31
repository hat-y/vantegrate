import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import { AGENT_LAB_PERMISSION } from './section';

/** What the person may do besides entering; nothing while it loads or when it cannot be read. */
export function useLabGrants() {
  const { permissions, loading, error } = useEffectivePermissions();
  const has = (grant: string) => permissions.has(AGENT_LAB_PERMISSION) && permissions.has(grant);
  return {
    loading,
    error,
    /** Everything that calls a model. */
    run: has('tool.agent-lab-run:execute'),
    settings: has('tool.agent-lab-settings:execute'),
    /** Publishing to Arconte and going back. */
    publish: has('tool.agent-lab-publish:execute'),
  };
}
