import { describe, expect, it } from 'vitest';
import type { VantiosActionDto } from '@vantegrate/api-types';
import { withActionGrants } from '../VantiosActionGrantsPane';

const action = (grantKey: string) => ({ grantKey }) as unknown as VantiosActionDto;

describe('withActionGrants', () => {
  const grants = [
    'tool.vantios:execute',
    'tool.vantios-arconte-approve:execute',
    'tool.vantios-orders-confirm:execute',
    'arconte_documents:read',
  ];

  it('never removes a grant when the action catalogue is not loaded', () => {
    expect(withActionGrants(grants, [], new Set())).toEqual([...grants].sort());
  });

  it('rewrites only the catalogue actions and keeps every other grant', () => {
    const catalogue = [
      action('tool.vantios-arconte-approve:execute'),
      action('tool.vantios-orders-confirm:execute'),
    ];
    expect(
      withActionGrants(grants, catalogue, new Set(['tool.vantios-orders-confirm:execute'])),
    ).toEqual(['arconte_documents:read', 'tool.vantios-orders-confirm:execute', 'tool.vantios:execute']);
  });
});
