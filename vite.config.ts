import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(({ mode }) => {
  const isProd = mode === 'production';

  return {
    plugins: [
      react(),
      // PWA app-shell caching + Web Push service worker (TimeTrack parity).
      // The SSE stream (/api/events) is EXCLUDED from runtime caching —
      // service-worker buffering would break realtime updates.
      VitePWA({
        registerType: 'autoUpdate',
        injectRegister: 'auto',
        manifest: {
          name: 'BookIt!',
          short_name: 'BookIt!',
          description:
            'Book doctors, salons, mechanics and more across South Africa — pick a service, choose your professional and reserve a time slot in seconds.',
          theme_color: '#EE361C',
          background_color: '#FFF9F7',
          display: 'standalone',
          start_url: '/',
          icons: [
            { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
            { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
        },
        workbox: {
          // Web Push: push + notificationclick handlers.
          importScripts: ['/push-sw.js'],
          globPatterns: ['**/*.{js,css,html,png,svg,woff2}'],
          navigateFallbackDenylist: [/^\/api\//],
          runtimeCaching: [
            {
              urlPattern: ({ url, sameOrigin }) =>
                sameOrigin && url.pathname.startsWith('/api/') && url.pathname !== '/api/events',
              handler: 'NetworkFirst',
              options: {
                cacheName: 'api-cache',
                networkTimeoutSeconds: 5,
                expiration: { maxEntries: 100, maxAgeSeconds: 24 * 60 * 60 },
                cacheableResponse: { statuses: [0, 200] },
              },
            },
            {
              urlPattern: ({ request }) =>
                request.destination === 'image' || request.destination === 'font',
              handler: 'StaleWhileRevalidate',
              options: {
                cacheName: 'static-cache',
                expiration: { maxEntries: 60, maxAgeSeconds: 7 * 24 * 60 * 60 },
              },
            },
          ],
        },
      }),
    ],
    server: {
      port: 5175,
      proxy: {
        '/api': {
          target: 'http://localhost:4005',
          changeOrigin: true,
        },
        '/health': {
          target: 'http://localhost:4005',
          changeOrigin: true,
        },
      },
    },
    build: {
      target: 'es2022',
      sourcemap: !isProd,
      chunkSizeWarningLimit: 1200,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes('node_modules')) return undefined;
            if (id.includes('react-router')) return 'router';
            if (id.includes('framer-motion')) return 'motion';
            if (id.includes('lucide')) return 'lucide';
            if (id.includes('recharts') || id.includes('d3-') || id.includes('victory')) return 'charts';
            if (id.includes('react-dom') || id.includes('scheduler') || /node_modules[\\/]react[\\/]/.test(id)) {
              return 'vendor';
            }
            return 'vendor';
          },
        },
      },
    },
  };
});
