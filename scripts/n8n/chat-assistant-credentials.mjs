// The three credentials the flow asks for, in n8n's import format, for the local test. The model
// one is exactly what has to be typed in production: two expressions, no stored key.
import { readFileSync } from 'node:fs';

const pgHost = process.argv[2];
const body = "$('Webhook · Vantegrate').first().json.body";

process.stdout.write(JSON.stringify([
  {
    id: 'vgWebhookAuth', name: 'Vantegrate chat (webhook)', type: 'httpHeaderAuth',
    data: { name: 'Authorization', value: `Bearer ${process.env.T28_WEBHOOK_TOKEN}` },
  },
  {
    id: 'vgTurnModel', name: 'Vantegrate · modelo del turno', type: 'openAiApi',
    data: { apiKey: `={{ ${body}.turnPass }}`, url: `={{ ${body}.apiUrl }}/api/v1/agent/llm` },
  },
  {
    id: 'vgMemory', name: 'Vantegrate chat (memoria)', type: 'postgres',
    data: {
      host: pgHost, port: 5432, database: 'memory', user: 'postgres', password: 't28-postgres', ssl: 'disable',
    },
  },
]));
