import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      strategies: 'injectManifest', srcDir: 'src', filename: 'sw.ts',
      registerType: 'prompt', injectRegister: false,
      devOptions: { enabled: true, type: 'module', navigateFallback: '/index.html' },
      manifest: {
        name: 'TSUQueue',
        short_name: 'TSUQueue',
        description: 'Очереди на коллоквиумы',
        display: 'standalone',
        background_color: '#F8F9FC',
        theme_color: '#006497',
        lang: 'ru',
        id: '/', start_url: '/', scope: '/',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
        ],
      },
    }),
  ],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:3000',
      '/socket.io': { target: 'http://localhost:3000', ws: true },
    },
  },
});
