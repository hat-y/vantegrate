import type { SetupSection } from '../types';

export const AGENT_LAB_PERMISSION = 'tool.agent-lab:execute';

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
  ],
};
