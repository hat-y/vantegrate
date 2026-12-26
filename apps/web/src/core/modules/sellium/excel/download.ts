/**
 * A download is a complete file or an error (sellium-excel S4): the whole answer is read before
 * anything is saved, so a connection cut in the middle leaves no half file behind.
 */

import { parseProblem, SafeError, userMessage } from '@/core/lib/errors/userError';

const LOST = 'La conexión se cortó antes de terminar. No se descargó ningún archivo.';

function fileName(disposition: string): string | null {
  return /filename="([^"]+)"/.exec(disposition)?.[1] ?? null;
}

export async function downloadFile(url: string): Promise<void> {
  let response: Response;
  try {
    response = await fetch(url, { cache: 'no-store' });
  } catch {
    throw new SafeError(LOST);
  }
  if (!response.ok) {
    // A refusal says why; a server or gateway failure reads as the cut it looks like.
    const problem = parseProblem(await response.text().catch(() => ''));
    const code = typeof problem?.code === 'string' ? problem.code : undefined;
    // A busy company is a refusal with its own sentence, not a cut connection.
    const said = response.status < 500 || code === 'BUSY' ? problem : null;
    throw Object.assign(new SafeError(userMessage(said, LOST)), { code });
  }
  const name = fileName(response.headers.get('content-disposition') ?? '');
  if (!name) throw new SafeError(LOST);
  const file = await response.blob().catch(() => {
    throw new SafeError(LOST);
  });
  const href = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = href;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Some browsers read the address after the click returns.
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}
