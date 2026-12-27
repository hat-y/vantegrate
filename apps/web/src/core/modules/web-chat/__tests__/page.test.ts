// S32: the company's mark on its chat is its own logo or none.
import { describe, expect, it, vi } from 'vitest';
import ChatWebPage from '@/app/chat-web/[key]/page';

const brand = { name: 'Acme', slug: 'acme', hasLogo: false, logoVersion: null as string | null };
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('@/core/modules/web-chat/loadChannel', () => ({
  loadChatChannel: async () => ({ brand, sites: ['tienda.com'], open: true, accentColor: null }),
}));

const logo = async () => {
  const page = await ChatWebPage({ params: Promise.resolve({ key: 'web_a' }) });
  return (page as { props: { logoUrl: string | null; company: string } }).props;
};

describe('chat page', () => {
  it('shows only the name of a company without a logo, and its own logo otherwise', async () => {
    expect(await logo()).toMatchObject({ company: 'Acme', logoUrl: null });
    Object.assign(brand, { hasLogo: true, logoVersion: 'v1' });
    expect((await logo()).logoUrl).toBe('/api/auth/brand/logo?v=v1');
  });
});
