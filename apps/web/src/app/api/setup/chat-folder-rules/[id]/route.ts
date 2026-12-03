import { NextRequest, NextResponse } from 'next/server';
import { chatClient } from '@/custom/lib/chatClient';
import { requireManageFolders } from '@/app/api/setup/_chatFoldersAuth';

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireManageFolders();
  if ('error' in auth) return auth.error;
  try {
    const { id } = await params;
    const body = await req.json();
    const rule = await chatClient.updateFolderRule(id, body);
    return NextResponse.json(rule);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const statusMatch = message.match(/chat backend devolvió (\d{3})/);
    const status = statusMatch ? Number(statusMatch[1]) : 502;
    return NextResponse.json({ error: message }, { status });
  }
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireManageFolders();
  if ('error' in auth) return auth.error;
  try {
    const { id } = await params;
    await chatClient.deleteFolderRule(id);
    return new NextResponse(null, { status: 204 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const statusMatch = message.match(/chat backend devolvió (\d{3})/);
    const status = statusMatch ? Number(statusMatch[1]) : 502;
    return NextResponse.json({ error: message }, { status });
  }
}
