import { describe, expect, it } from 'vitest';
import { legacySetupRedirect } from '../redirects';

describe('legacySetupRedirect', () => {
  it('sends the old section landings to the Setup home', () => {
    expect(legacySetupRedirect('administracion')).toBe('/setup');
    expect(legacySetupRedirect('agentes')).toBe('/setup');
    expect(legacySetupRedirect('arconte')).toBe('/setup');
  });

  it('sends the retired Agentes stubs to the Setup home', () => {
    for (const item of ['modelos', 'plantillas', 'herramientas']) {
      expect(legacySetupRedirect('agentes', item)).toBe('/setup');
    }
  });

  it('leaves every live item URL alone', () => {
    expect(legacySetupRedirect('administracion', 'users')).toBeNull();
    expect(legacySetupRedirect('agentes', 'general')).toBeNull();
    expect(legacySetupRedirect('arconte', 'lectura')).toBeNull();
    // `modelos` only retired under Agentes.
    expect(legacySetupRedirect('administracion', 'modelos')).toBeNull();
  });
});
