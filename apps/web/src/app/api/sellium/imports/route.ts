import { NextRequest } from 'next/server';
import { proxyImports } from './_proxy';

export async function POST(req: NextRequest) {
  return proxyImports(req, []);
}
