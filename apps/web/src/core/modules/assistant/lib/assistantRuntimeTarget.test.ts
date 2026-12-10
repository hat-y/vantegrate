// @vitest-environment node
//
// Tests for `assistantRuntimeTarget.ts` — the server-only resolver that turns
// process.env into the (tenantId, botId) pair the assistant-runtime module
// operates on.
//
// Contract (per the user decision in the orchestrator brief):
//   1. The resolver NEVER accepts tenantId / botId from any other source
//      (browser, URL, action arguments, request body). Only env vars.
//   2. Required env vars: ASSISTANT_RUNTIME_TENANT_ID, ASSISTANT_RUNTIME_BOT_ID.
//   3. When either env var is missing or empty, the resolver throws a typed
//      AssistantRuntimeConfigError with a clear, recoverable message — the
//      caller renders a configuration error instead of crashing.
//   4. The resolved pair is exposed as a frozen, readonly tuple so accidental
//      mutation in the server tree can't leak to other calls.
//   5. resolveAssistantRuntimeTarget() is the production entry point;
//      resolveAssistantRuntimeTargetFromEnv is the test seam for explicit env.

import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import {
  AssistantRuntimeConfigError,
  resolveAssistantRuntimeTarget,
  resolveAssistantRuntimeTargetFromEnv,
} from './assistantRuntimeTarget';

const ENV_KEYS = ['ASSISTANT_RUNTIME_TENANT_ID', 'ASSISTANT_RUNTIME_BOT_ID'] as const;

describe('assistantRuntimeTarget', () => {
  const snapshot: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      snapshot[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      const original = snapshot[key];
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    }
  });

  describe('resolveAssistantRuntimeTargetFromEnv', () => {
    it('returns the configured tenant and bot when both env vars are set', () => {
      const target = resolveAssistantRuntimeTargetFromEnv({
        ASSISTANT_RUNTIME_TENANT_ID: 'bravik',
        ASSISTANT_RUNTIME_BOT_ID: 'bravik-web',
      });
      expect(target.tenantId).toBe('bravik');
      expect(target.botId).toBe('bravik-web');
    });

    it('trims surrounding whitespace from each env value', () => {
      const target = resolveAssistantRuntimeTargetFromEnv({
        ASSISTANT_RUNTIME_TENANT_ID: '  bravik  ',
        ASSISTANT_RUNTIME_BOT_ID: '\tbravik-web\n',
      });
      expect(target.tenantId).toBe('bravik');
      expect(target.botId).toBe('bravik-web');
    });

    it('throws AssistantRuntimeConfigError when ASSISTANT_RUNTIME_TENANT_ID is missing', () => {
      expect(() =>
        resolveAssistantRuntimeTargetFromEnv({
          ASSISTANT_RUNTIME_TENANT_ID: undefined,
          ASSISTANT_RUNTIME_BOT_ID: 'bravik-web',
        }),
      ).toThrow(AssistantRuntimeConfigError);
    });

    it('throws AssistantRuntimeConfigError when ASSISTANT_RUNTIME_TENANT_ID is empty', () => {
      expect(() =>
        resolveAssistantRuntimeTargetFromEnv({
          ASSISTANT_RUNTIME_TENANT_ID: '',
          ASSISTANT_RUNTIME_BOT_ID: 'bravik-web',
        }),
      ).toThrow(AssistantRuntimeConfigError);
    });

    it('throws AssistantRuntimeConfigError when ASSISTANT_RUNTIME_TENANT_ID is whitespace only', () => {
      expect(() =>
        resolveAssistantRuntimeTargetFromEnv({
          ASSISTANT_RUNTIME_TENANT_ID: '   ',
          ASSISTANT_RUNTIME_BOT_ID: 'bravik-web',
        }),
      ).toThrow(AssistantRuntimeConfigError);
    });

    it('throws AssistantRuntimeConfigError when ASSISTANT_RUNTIME_BOT_ID is missing', () => {
      expect(() =>
        resolveAssistantRuntimeTargetFromEnv({
          ASSISTANT_RUNTIME_TENANT_ID: 'bravik',
          ASSISTANT_RUNTIME_BOT_ID: undefined,
        }),
      ).toThrow(AssistantRuntimeConfigError);
    });

    it('throws AssistantRuntimeConfigError when ASSISTANT_RUNTIME_BOT_ID is empty', () => {
      expect(() =>
        resolveAssistantRuntimeTargetFromEnv({
          ASSISTANT_RUNTIME_TENANT_ID: 'bravik',
          ASSISTANT_RUNTIME_BOT_ID: '',
        }),
      ).toThrow(AssistantRuntimeConfigError);
    });

    it('mentions both env vars in the error message when both are missing', () => {
      try {
        resolveAssistantRuntimeTargetFromEnv({});
        throw new Error('expected throw');
      } catch (err) {
        expect(err).toBeInstanceOf(AssistantRuntimeConfigError);
        const message = (err as Error).message;
        expect(message).toContain('ASSISTANT_RUNTIME_TENANT_ID');
        expect(message).toContain('ASSISTANT_RUNTIME_BOT_ID');
      }
    });

    it('tags the error with code CONFIGURATION_ERROR', () => {
      try {
        resolveAssistantRuntimeTargetFromEnv({});
      } catch (err) {
        expect(err).toBeInstanceOf(AssistantRuntimeConfigError);
        expect((err as AssistantRuntimeConfigError).code).toBe('CONFIGURATION_ERROR');
      }
    });
  });

  describe('resolveAssistantRuntimeTarget (production entry point)', () => {
    it('reads both vars from process.env when set', () => {
      process.env.ASSISTANT_RUNTIME_TENANT_ID = 'bravik';
      process.env.ASSISTANT_RUNTIME_BOT_ID = 'bravik-web';
      const target = resolveAssistantRuntimeTarget();
      expect(target.tenantId).toBe('bravik');
      expect(target.botId).toBe('bravik-web');
    });

    it('throws AssistantRuntimeConfigError when neither env var is set', () => {
      expect(() => resolveAssistantRuntimeTarget()).toThrow(AssistantRuntimeConfigError);
    });

    it('throws AssistantRuntimeConfigError when only ASSISTANT_RUNTIME_TENANT_ID is set', () => {
      process.env.ASSISTANT_RUNTIME_TENANT_ID = 'bravik';
      expect(() => resolveAssistantRuntimeTarget()).toThrow(AssistantRuntimeConfigError);
    });

    it('throws AssistantRuntimeConfigError when only ASSISTANT_RUNTIME_BOT_ID is set', () => {
      process.env.ASSISTANT_RUNTIME_BOT_ID = 'bravik-web';
      expect(() => resolveAssistantRuntimeTarget()).toThrow(AssistantRuntimeConfigError);
    });
  });

  describe('AssistantRuntimeConfigError', () => {
    it('is an Error subclass with code and statusCode 500', () => {
      const err = new AssistantRuntimeConfigError('boom');
      expect(err).toBeInstanceOf(Error);
      expect(err.code).toBe('CONFIGURATION_ERROR');
      expect(err.statusCode).toBe(500);
      expect(err.message).toBe('boom');
    });
  });
});
