// S32: the company's mark on its chat is its own logo or none.
import { describe, expect, it, vi } from 'vitest';
import ChatWebPage from '@/app/chat-web/[key]/page';

const brand = { name: 'Acme', slug: 'acme', hasLogo: false, logoVersion: null as string | null };
const api = vi.hoisted(() => vi.fn());
let request = new Headers();
vi.mock('next/headers', () => ({ headers: async () => request }));
vi.mock('@/core/lib/backend/backendFetch', () => ({ backendFetch: api }));
const hand = () => {
  const channel = { brand, sites: ['tienda.com'], open: true, accentColor: null };
  request = new Headers({ 'x-vantegrate-chat-channel': encodeURIComponent(JSON.stringify(channel)) });
};

const logo = async () => {
  hand();
  const page = await ChatWebPage({ params: Promise.resolve({ key: 'web_a' }) });
  return (page as { props: { logoUrl: string | null; company: string } }).props;
};

describe('chat page', () => {
  it('shows only the name of a company without a logo, and its own logo otherwise', async () => {
    expect(await logo()).toMatchObject({ company: 'Acme', logoUrl: null });
    Object.assign(brand, { hasLogo: true, logoVersion: 'v1' });
    expect((await logo()).logoUrl).toBe('/api/auth/brand/logo?v=v1');
  });

  it('uses what the middleware read and never asks the API itself', async () => {
    Object.assign(brand, { name: 'Ñandú & Cía' });
    expect((await logo()).company).toBe('Ñandú & Cía');
    request = new Headers();
    expect(await ChatWebPage({ params: Promise.resolve({ key: 'web_a' }) })).toBeNull();
    expect(api).not.toHaveBeenCalled();
  });
});
