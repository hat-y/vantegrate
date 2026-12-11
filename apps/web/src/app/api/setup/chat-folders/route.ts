import { NextRequest, NextResponse } from 'next/server';
import { proxyToBack } from '@/app/api/setup/_shared';
import { requireManageFolders } from '@/app/api/setup/_chatFoldersAuth';

/**
 * BFF: /api/setup/chat-folders -> Rust GET/POST /api/chat/folders/admin
 * (licence sellium-chat or arconte, then setup:manage). Bodies untouched (typeshare
 * ChatFoldersAdminDto / ChatFolderAdminDto).
 */
export async function GET(): Promise<NextResponse> {
  const auth = await requireManageFolders();
  if (!auth.ok) return auth.response;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: '/api/chat/folders/admin',
    method: 'GET',
  });
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const auth = await requireManageFolders();
  if (!auth.ok) return auth.response;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: '/api/chat/folders/admin',
    method: 'POST',
    bodyText: await req.text(),
  });
}
