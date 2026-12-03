import { NextRequest, NextResponse } from 'next/server';
import {
  authorizePermissionsRequest,
  resolvePermissionsFromUpstream,
} from '../_shared';

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ profile: string }> },
): Promise<NextResponse> {
  const auth = await authorizePermissionsRequest();
  if (!auth.ok) return auth.response;

  const { profile } = await context.params;

  try {
    const capabilities = await resolvePermissionsFromUpstream(profile);
    return NextResponse.json(
      { profile, capabilities },
      { headers: { 'Cache-Control': 'private, max-age=30' } },
    );
  } catch (err) {
    const status = (err && typeof err === 'object' && 'status' in err)
      ? Number((err as { status?: unknown }).status) || 500
      : 500;
    if (status === 404) {
      return NextResponse.json({ error: 'Profile not found' }, { status: 404 });
    }
    return NextResponse.json({ error: 'Upstream error' }, { status: 502 });
  }
}

// GET-only endpoint. Other methods return 405.
export async function POST(): Promise<NextResponse> {
  return NextResponse.json({ error: 'Method Not Allowed' }, { status: 405 });
}
export async function PATCH(): Promise<NextResponse> {
  return NextResponse.json({ error: 'Method Not Allowed' }, { status: 405 });
}
export async function PUT(): Promise<NextResponse> {
  return NextResponse.json({ error: 'Method Not Allowed' }, { status: 405 });
}
export async function DELETE(): Promise<NextResponse> {
  return NextResponse.json({ error: 'Method Not Allowed' }, { status: 405 });
}
