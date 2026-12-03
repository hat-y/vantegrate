// ---------------------------------------------------------------------------
// modal-description-required.test.js — local ESLint rule tests.
// Uses the RuleTester from eslint.
// ---------------------------------------------------------------------------

import { RuleTester } from 'eslint';
import rule from '../index.js';

const ruleTester = new RuleTester({
  languageOptions: {
    ecmaVersion: 2024,
    sourceType: 'module',
    parserOptions: {
      ecmaFeatures: { jsx: true },
    },
  },
});

ruleTester.run('modal-description-required', rule.rules['modal-description-required'], {
  valid: [
    {
      code: `<Modal title="t" description="d" open onClose={() => {}}>x</Modal>;`,
    },
    {
      code: `<EntityFormModal title="t" description="d" open onClose={() => {}} mode="create" objectKey="X" slug="x" fields={[]} record={null} />;`,
    },
    {
      code: `<ConfirmDialog title="t" description="d" message="x" confirmLabel="OK" cancelLabel="No" destructive={false} onConfirm={() => {}} onCancel={() => {}} />;`,
    },
    // File-level annotation bypass.
    {
      code: `// modal-no-description: dev-only placeholder\nconst X = () => <Modal title="t" open onClose={() => {}}>x</Modal>;`,
    },
  ],
  invalid: [
    {
      code: `<Modal title="t" open onClose={() => {}}>x</Modal>;`,
      errors: [{ messageId: 'missing' }],
    },
    {
      code: `<EntityFormModal title="t" open onClose={() => {}} mode="create" objectKey="X" slug="x" fields={[]} record={null} />;`,
      errors: [{ messageId: 'missing' }],
    },
    {
      code: `<ConfirmDialog title="t" message="x" confirmLabel="OK" cancelLabel="No" destructive={false} onConfirm={() => {}} onCancel={() => {}} />;`,
      errors: [{ messageId: 'missing' }],
    },
  ],
});

// Vitest placeholder so the runner treats this as a test file even when the
// inner RuleTester suite has no matching tests at a name level.
import { describe, it, expect } from 'vitest';
describe('modal-description-required (RuleTester)', () => {
  it('exposes the rule under rules["modal-description-required"]', () => {
    expect(rule.rules['modal-description-required']).toBeTruthy();
    expect(rule.rules['modal-description-required'].meta).toBeTruthy();
  });
});