import { NextRequest, NextResponse } from 'next/server';
import { chatClient } from '@/custom/lib/chatClient';
import { requireManageFolders } from '@/app/api/setup/_chatFoldersAuth';

export async function GET() {
  const auth = await requireManageFolders();
  if ('error' in auth) return auth.error;
  try {
    const result = await chatClient.listFoldersAdmin();
    return NextResponse.json(result);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireManageFolders();
  if ('error' in auth) return auth.error;
  try {
    const body = await req.json();
    const folder = await chatClient.createFolder(body);
    return NextResponse.json(folder, { status: 201 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const statusMatch = message.match(/chat backend devolvió (\d{3})/);
    const status = statusMatch ? Number(statusMatch[1]) : 502;
    return NextResponse.json({ error: message }, { status });
  }
}
