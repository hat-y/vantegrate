'use client';

import { useEffect } from 'react';

// Replaces the root layout, so it cannot count on the app's CSS, tokens or providers: it carries its
// own rules, painted with the browser's system colors.
const STYLES = `
body { margin: 0; min-height: 100dvh; display: flex; align-items: center; justify-content: center;
  padding: 16px; box-sizing: border-box; font-family: system-ui, sans-serif; text-align: center;
  background: Canvas; color: CanvasText; }
h1 { font-size: 20px; margin: 0 0 8px; }
p { font-size: 15px; line-height: 1.5; margin: 0 0 24px; }
div { display: flex; flex-wrap: wrap; gap: 12px; justify-content: center; }
button, a { display: inline-flex; align-items: center; justify-content: center; min-height: 44px;
  padding: 0 20px; border: 1px solid; border-radius: 8px; font: 600 14px system-ui, sans-serif;
  text-decoration: none; cursor: pointer; }
button { background: CanvasText; color: Canvas; border-color: CanvasText; }
a { color: CanvasText; }
`;

export default function GlobalError({
  error,
  unstable_retry,
}: {
  error: Error & { digest?: string };
  unstable_retry: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <html lang="es">
      <body>
        <title>Algo salió mal</title>
        <style>{STYLES}</style>
        <main role="alert">
          <h1>Algo salió mal</h1>
          <p>No pudimos mostrar esta pantalla. Probá de nuevo en unos minutos.</p>
          <div>
            <button type="button" onClick={() => unstable_retry()}>
              Reintentar
            </button>
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a href="/inicio">Ir al inicio</a>
          </div>
        </main>
      </body>
    </html>
  );
}
