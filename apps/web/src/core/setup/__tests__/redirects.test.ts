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

  it('sends the retired Arconte «Preguntas» toggle to Arconte’s first page', () => {
    expect(legacySetupRedirect('arconte', 'preguntas')).toBe('/setup/arconte/canales');
  });

  it('sends the retired permission catalogue to the permission sets list', () => {
    expect(legacySetupRedirect('administracion', 'permission-catalog')).toBe('/setup/administracion/permission-sets');
  });

  it('sends the retired VantiOS Modelos page to the Modelos section of Consumo y topes', () => {
    expect(legacySetupRedirect('administracion', 'vantios-modelos')).toBe(
      '/setup/administracion/vantios-consumo#modelos',
    );
  });

  it('leaves every live item URL alone', () => {
    expect(legacySetupRedirect('administracion', 'users')).toBeNull();
    expect(legacySetupRedirect('agentes', 'general')).toBeNull();
    expect(legacySetupRedirect('arconte', 'lectura')).toBeNull();
    // `modelos` only retired under Agentes.
    expect(legacySetupRedirect('administracion', 'modelos')).toBeNull();
  });
});
