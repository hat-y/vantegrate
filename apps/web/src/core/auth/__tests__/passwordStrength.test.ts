import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  estimatePasswordStrength,
  isPasswordAcceptable,
  strengthAdvice,
  weaknessFromErrors,
} from '../passwordStrength';
import { COMMON_PASSWORDS } from '../commonPasswords';

const BACKEND = join(__dirname, '../../../../../../backend');

interface Vector {
  password: string;
  email: string;
  tenant: string;
  level: number;
  hints: string[];
}
const vectors = JSON.parse(
  readFileSync(join(BACKEND, 'tests/fixtures/password_strength_vectors.json'), 'utf-8'),
) as Vector[];

describe('password strength parity with the backend', () => {
  it('returns the level and the hint codes of every shared vector', () => {
    expect(vectors.length).toBeGreaterThanOrEqual(20);
    for (const v of vectors) {
      const got = estimatePasswordStrength(v.password, { email: v.email, tenant: v.tenant });
      expect({ password: v.password, level: got.level, hints: got.hints }).toEqual({
        password: v.password,
        level: v.level,
        hints: v.hints,
      });
    }
  });

  it('embeds the same common-password list as the backend source file', () => {
    const rust = readFileSync(
      join(BACKEND, 'crates/vantegrate-core-auth/src/common_passwords.txt'),
      'utf-8',
    )
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    expect([...COMMON_PASSWORDS]).toEqual(rust);
  });
});

describe('password strength rule', () => {
  const level = (p: string, ctx = {}) => estimatePasswordStrength(p, ctx).level;

  it('names the artboard examples', () => {
    expect(level('12345678')).toBe(0);
    expect(level('abcdefgh')).toBe(0);
    expect(level('Bravik2024!', { tenant: 'bravik', email: 'laura.benitez@bravik.com' })).toBe(0);
    expect(level('Casa verde luna azul')).toBe(4);
    expect(level('ñandú árbol 😀 secreto')).toBe(4);
  });

  it('rises with length, class mix and words, and accepts any character', () => {
    expect(level('Zq7!mK2p')).toBe(2);
    expect(level('Zq7!mK2')).toBe(0);
    expect(level('Zq7!mK2p-Rv9')).toBeGreaterThan(level('Zq7!mK2p'));
    expect(isPasswordAcceptable(estimatePasswordStrength('  espacios  vale  '))).toBe(true);
  });

  it('drops with the email name and the client', () => {
    const pw = 'benitezXk9!Qz';
    const plain = level(pw);
    const mine = estimatePasswordStrength(pw, { email: 'laura.benitez@x.test', tenant: 'bravik' });
    expect(mine.level).toBeLessThan(plain);
    expect(mine.hints).toContain('avoid_personal');
  });

  it('is acceptable only from 8 characters and level Media', () => {
    expect(isPasswordAcceptable(estimatePasswordStrength('Zq7!mK2p'))).toBe(true);
    expect(isPasswordAcceptable(estimatePasswordStrength('password1'))).toBe(false);
    expect(isPasswordAcceptable(estimatePasswordStrength(''))).toBe(false);
  });

  it('explains what to do in Spanish', () => {
    expect(strengthAdvice(estimatePasswordStrength('abc'))).toBe(
      'Faltan 5 caracteres para llegar al mínimo de 8.',
    );
    expect(strengthAdvice(estimatePasswordStrength('12345678'))).toMatch(/^Para guardar necesitás nivel Media\. Ahora es muy común/);
    expect(strengthAdvice(estimatePasswordStrength('Zq7!mK2p'))).toMatch(/^Alcanza para guardar/);
  });

  it('reads level and hints from a PASSWORD_TOO_WEAK problem', () => {
    expect(
      weaknessFromErrors([{ detail: 'level:1' }, { detail: 'hint:add_length' }, { detail: 'hint:add_symbol' }]),
    ).toEqual({ level: 1, hints: ['add_length', 'add_symbol'] });
    expect(weaknessFromErrors([{ detail: 'x' }])).toBeNull();
  });
});
