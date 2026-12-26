import type { SetupSection } from '../types';

export const AGENT_LAB_PERMISSION = 'tool.agent-lab:execute';

export const AGENTS_HREF = '/setup/laboratorio/agentes';
export const SETTINGS_HREF = '/setup/laboratorio/ajustes';
/** The agent that has a page to be tried (`LabTryArcontePage`). */
export const TRY_ARCONTE = 'arconte-reading';
export const tryHref = (agent: string) => `${AGENTS_HREF}?agente=${agent}`;

/** Setup → Laboratorio: where Vantegrate's own people try the agents of a company. */
export const LABORATORY_SETUP_SECTION: SetupSection = {
  ID: 'laboratorio',
  LABEL: 'Laboratorio',
  items: [
    {
      ID: 'agentes',
      LABEL: 'Agentes',
      DESCRIPTION: 'Los agentes de esta empresa y el modelo que usa cada uno.',
      KEYWORDS: 'laboratorio agente ia modelo probar prueba vantios arconte sellium',
      REQUIRES_PERMISSION: AGENT_LAB_PERMISSION,
    },
    {
      ID: 'ajustes',
      LABEL: 'Ajustes',
      DESCRIPTION: 'Cuánto se puede gastar en pruebas y con qué clave se pagan.',
      KEYWORDS: 'laboratorio ajuste tope gasto prueba clave openrouter credencial aviso',
      REQUIRES_PERMISSION: AGENT_LAB_PERMISSION,
    },
  ],
};
