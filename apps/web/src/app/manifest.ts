import type { MetadataRoute } from 'next';

/** PWA manifest. Icons come from the VantegrateOS navy icon pack. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Vantegrate OS',
    short_name: 'Vantegrate',
    description: 'Consola de administración multitenant Vantegrate OS',
    start_url: '/',
    display: 'standalone',
    background_color: '#F7F5F1',
    theme_color: '#0B105D',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
