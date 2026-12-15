import { describe, expect, it } from 'vitest';
import type { VantiosActionDto } from '@vantegrate/api-types';
import { VANTIOS_SETTING_GRANTS, withActionGrants } from '../VantiosActionGrantsPane';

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

describe('withActionGrants and the models grant (S26)', () => {
  const MODELS = 'tool.vantios-models:execute';

  it('adds and removes the models grant like an action, keeping the rest', () => {
    const base = ['orders:edit', 'tool.vantios:execute'];
    expect(withActionGrants(base, [], new Set([MODELS]))).toEqual(['orders:edit', MODELS, 'tool.vantios:execute']);
    expect(withActionGrants([...base, MODELS], [], new Set())).toEqual(['orders:edit', 'tool.vantios:execute']);
    expect(withActionGrants([...base, MODELS], [], new Set([MODELS]))).toEqual([
      'orders:edit',
      MODELS,
      'tool.vantios:execute',
    ]);
  });
});

describe('withActionGrants and the conversations grant (S27)', () => {
  const CONVERSATIONS = 'tool.vantios-conversations:execute';

  it('adds and removes the conversations grant like any other, never touching the models one', () => {
    const base = ['orders:edit', 'tool.vantios-models:execute', 'tool.vantios:execute'];
    expect(withActionGrants(base, [], new Set([CONVERSATIONS, 'tool.vantios-models:execute']))).toEqual([
      'orders:edit',
      CONVERSATIONS,
      'tool.vantios-models:execute',
      'tool.vantios:execute',
    ]);
    // Switching it off removes only it.
    expect(withActionGrants([...base, CONVERSATIONS], [], new Set(['tool.vantios-models:execute']))).toEqual([
      'orders:edit',
      'tool.vantios-models:execute',
      'tool.vantios:execute',
    ]);
  });
});

describe('withActionGrants and the knowledge grant', () => {
  const KNOWLEDGE = 'tool.vantios-knowledge:execute';

  it('is listed with a Spanish label and toggles like any other, keeping the rest', () => {
    const listed = VANTIOS_SETTING_GRANTS.find((g) => g.grantKey === KNOWLEDGE);
    expect(listed?.description).toContain('base de conocimiento');
    const base = ['orders:edit', 'tool.vantios-models:execute', 'tool.vantios:execute'];
    expect(withActionGrants(base, [], new Set([KNOWLEDGE]))).toEqual(['orders:edit', KNOWLEDGE, 'tool.vantios:execute']);
    expect(withActionGrants([...base, KNOWLEDGE], [], new Set(['tool.vantios-models:execute']))).toEqual([
      'orders:edit',
      'tool.vantios-models:execute',
      'tool.vantios:execute',
    ]);
  });
});
