import { NextRequest, NextResponse } from 'next/server';
import { readUpTo } from '@/app/api/account/photo/_relay';
import { authorizeCoreRequest } from '@/app/api/core/_shared';
import { proxyToBackend } from '@/core/lib/backend/proxy';

export const dynamic = 'force-dynamic';

/** 5 MiB of picture plus the multipart framing; the API checks the file itself. */
const MAX_BYTES = 5 * 1024 * 1024 + 64 * 1024;

type Ctx = { params: Promise<{ id: string }> };

/** BFF: the pictures of a product, over `/api/admin/products/{id}/media`. */
async function handle(req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const auth = await authorizeCoreRequest();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const upload: { bodyBytes?: Uint8Array; bodyContentType?: string } = {};
  if (req.method === 'POST') {
    const bytes =
      Number.parseInt(req.headers.get('content-length') ?? '', 10) > MAX_BYTES
        ? null
        : await readUpTo(req, MAX_BYTES);
    if (!bytes) return NextResponse.json({ code: 'PAYLOAD_TOO_LARGE' }, { status: 413 });
    upload.bodyBytes = bytes;
    upload.bodyContentType = req.headers.get('content-type') ?? 'multipart/form-data';
  }
  return proxyToBackend({
    source: req,
    path: `/api/admin/products/${encodeURIComponent(id)}/media`,
    method: req.method,
    cookieHeader: auth.cookieHeader,
    search: '',
    ...upload,
  });
}

export { handle as GET, handle as POST };
