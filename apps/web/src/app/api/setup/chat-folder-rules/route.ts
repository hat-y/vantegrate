import { NextRequest, NextResponse } from 'next/server';
import { chatClient } from '@/custom/lib/chatClient';
import { requireManageFolders } from '@/app/api/setup/_chatFoldersAuth';

export async function GET() {
  const auth = await requireManageFolders();
  if ('error' in auth) return auth.error;
  try {
    const rules = await chatClient.listFolderRules();
    return NextResponse.json(rules);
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
    const rule = await chatClient.createFolderRule(body);
    return NextResponse.json(rule, { status: 201 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const statusMatch = message.match(/chat backend devolvió (\d{3})/);
    const status = statusMatch ? Number(statusMatch[1]) : 502;
    return NextResponse.json({ error: message }, { status });
  }
}
