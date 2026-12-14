// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { PasswordStrengthMeter } from '../PasswordStrengthMeter';
import { estimatePasswordStrength } from '../../passwordStrength';

afterEach(cleanup);

function meterFor(password: string, ctx = {}, client?: string) {
  render(
    <PasswordStrengthMeter
      strength={estimatePasswordStrength(password, ctx)}
      clientName={client}
      hintId="hint"
    />,
  );
  return screen.getByRole('meter');
}

describe('PasswordStrengthMeter', () => {
  it.each([
    ['', 0, 'Sin contraseña'],
    ['12345678', 0, 'Muy débil'],
    ['Zq7!mK2p', 2, 'Media'],
    ['Zq7!mK2p-Rv9', 3, 'Fuerte'],
    ['Casa verde luna azul', 4, 'Muy fuerte'],
  ])('%j is level %i «%s»', (password, level, name) => {
    const meter = meterFor(password);
    expect(meter.getAttribute('aria-valuemin')).toBe('0');
    expect(meter.getAttribute('aria-valuemax')).toBe('4');
    expect(meter.getAttribute('aria-valuenow')).toBe(String(level));
    expect(meter.getAttribute('aria-valuetext')).toBe(name);
  });

  it('announces its hint politely and names the minimum', () => {
    meterFor('abc');
    const hint = document.getElementById('hint')!;
    expect(hint.getAttribute('aria-live')).toBe('polite');
    expect(hint.textContent).toBe('Faltan 5 caracteres para llegar al mínimo de 8.');
    expect(screen.getByText('Mínimo para guardar: Media')).toBeTruthy();
  });

  it('names the client when its name is in the password', () => {
    meterFor('bravik-xx', { tenant: 'bravik' }, 'Bravik');
    expect(document.getElementById('hint')!.textContent).toContain('usa el nombre de Bravik o tu correo');
  });
});
