import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { USERS, apiCall, loginAs, tenantUrl, unique } from './support';

interface WebMessages {
  messages: Array<{ author: string; direction: string; content: string; sessionId: string }>;
  latestCursor: string | null;
}

/**
 * Chat console (module sellium-chat, licensed in bravik-tool). The visitor side is the public web
 * chat of the hub (`POST /api/chat/send`, `GET /api/chat/messages`, no login, tenant from Host);
 * the person side is the operator in the compact console. The bot never runs in this suite (the
 * runner points it at a dead address with a long batch window), so the thread stays quiet until
 * the operator takes control.
 */
test.describe('chat console: web chat -> operator -> web chat', () => {
  test('a visitor message shows in the console, the operator takes control and the reply reaches the visitor', async ({
    browser,
  }) => {
    const sessionId = randomUUID();
    const tag = unique('e2e');
    const visitorText = `Hola desde la web ${tag}`;
    const replyText = `Respuesta del operador ${tag}`;

    // 1. The visitor sends from the public widget route: 202 at once, queued.
    const sent = await apiCall('bravik-tool', 'POST', '/api/chat/send', {
      headers: { 'Idempotency-Key': `e2e-${sessionId}` },
      body: { sessionId, channel: 'Web', chatInput: visitorText, displayName: `Visitante ${tag}` },
    });
    expect(sent.status, JSON.stringify(sent.body)).toBe(202);
    expect(sent.body.status).toBe('queued');
    expect(sent.body.humanInTheLoop).toBe(false);
    const conversationId = sent.body.conversationId as string;

    // The widget reads its own history: the visitor message, nothing else yet.
    const before = await apiCall('bravik-tool', 'GET', `/api/chat/messages?sessionId=${sessionId}`);
    expect(before.status).toBe(200);
    expect((before.body as WebMessages).messages.map((m) => [m.author, m.content])).toEqual([
      ['client', visitorText],
    ]);

    // 2. The operator opens the conversation: the visitor message is in the thread.
    const { context, page } = await loginAs(browser, USERS.bravikOperator);
    try {
      await page.goto(tenantUrl('bravik-tool', `/sellium/chat-console/${conversationId}`));
      await expect(page.locator('[data-message-role="client"]', { hasText: visitorText })).toBeVisible();

      // 3. Without control the composer is locked; take it, then reply.
      const composer = page.getByLabel('Mensaje', { exact: true });
      await expect(composer).toBeDisabled();
      await page.getByRole('button', { name: 'Tomar', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Devolver', exact: true })).toBeVisible();
      await expect(composer).toBeEnabled();
      await composer.fill(replyText);
      await page.getByRole('button', { name: 'Enviar mensaje' }).click();
      await expect(page.locator('[data-message-role="human"]', { hasText: replyText })).toBeVisible();
    } finally {
      await context.close();
    }

    // 4. The reply is visible to the visitor through the public route, after the visitor message.
    await expect
      .poll(async () => {
        const res = await apiCall('bravik-tool', 'GET', `/api/chat/messages?sessionId=${sessionId}`);
        return (res.body as WebMessages).messages.map((m) => [m.author, m.direction, m.content]);
      })
      .toEqual([
        ['client', 'inbound', visitorText],
        ['human', 'outbound', replyText],
      ]);

    // The conversation is now in human hands: a new visitor message does not queue a bot call.
    const again = await apiCall('bravik-tool', 'POST', '/api/chat/send', {
      body: { sessionId, channel: 'Web', chatInput: `Otra consulta ${tag}` },
    });
    expect(again.status).toBe(202);
    expect(again.body.humanInTheLoop).toBe(true);
    expect(again.body.conversationId).toBe(conversationId);
  });
  // The licence refusal of the public web chat is pinned by chat_web_rust (send licence test):
  // every e2e tenant is licensed for sellium-chat or every module.
});
