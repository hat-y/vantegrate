import { NextRequest, NextResponse } from 'next/server';
import { proxyToBack } from '@/app/api/setup/_shared';
import { requireManageFolders } from '@/app/api/setup/_chatFoldersAuth';

/** BFF: PATCH/DELETE /api/setup/chat-folder-rules/{id} -> Rust /api/chat/folder-rules/{id}. */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const auth = await requireManageFolders();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/chat/folder-rules/${encodeURIComponent(id)}`,
    method: 'PATCH',
    bodyText: await req.text(),
  });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const auth = await requireManageFolders();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/chat/folder-rules/${encodeURIComponent(id)}`,
    method: 'DELETE',
  });
}
