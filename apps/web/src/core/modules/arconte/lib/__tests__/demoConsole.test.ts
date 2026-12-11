import { describe, expect, it } from 'vitest';
import { NO_FILTERS } from '../console';
import { demoConsoleCounts, demoConsolePage, demoDocuments, demoMessages } from '../demoConsole';
import { SUPPLIERS } from '../purchasePrices';

describe('demo console', () => {
  it('shows people who sent an invoice on WhatsApp, email and the web', () => {
    const page = demoConsolePage('all', NO_FILTERS);
    const channels = page.conversations.map((row) => row.channel);
    expect(channels).toContain('Whatsapp');
    expect(channels).toContain('Email');
    expect(channels).toContain('Web');
    expect(page.conversations.map((row) => row.displayName)).toContain('Mariana López');
    expect(page.conversations.map((row) => row.displayName)).toContain('Ricardo Paz');
    expect(demoConsoleCounts().all).toBe(page.conversations.length);
    expect(demoConsoleCounts().review).toBe(3);
  });

  it('narrows by channel and keeps the invoice on the message that carried it', () => {
    const mail = demoConsolePage('all', { ...NO_FILTERS, canal: 'Email' });
    expect(mail.conversations.map((row) => row.displayName)).toEqual(['Ricardo Paz']);
    expect(mail.conversations[0].latestDocument?.supplierName).toBe(SUPPLIERS.pampeanas.name);

    const id = mail.conversations[0].id;
    const messages = demoMessages(id);
    const documents = demoDocuments(id);
    expect(messages?.messages.some((message) => message.text.includes('factura'))).toBe(true);
    expect(documents?.documents[0].sourceReference).toBe(`${id}:${id}-in`);
    expect(demoConsolePage('approved', NO_FILTERS).conversations.map((row) => row.displayName)).toEqual([
      'Lucía Ferreyra',
    ]);
  });
});
