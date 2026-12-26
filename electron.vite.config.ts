import { resolve } from 'path';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/** 生产构建注入到 out/renderer/index.html 的 CSP Meta（file:// 场景下生效；不含 Meta 忽略的 frame-ancestors）。 */
export const PROD_META_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' https: http://127.0.0.1:* data: blob:",
  'media-src http://127.0.0.1:*',
  "connect-src 'self' https:",
  "object-src 'none'",
  "base-uri 'none'"
].join('; ');

export function createProdCspPlugin() {
  return {
    name: 'qianli-inject-prod-csp',
    apply: 'build' as const,
    transformIndexHtml() {
      return [
        {
          tag: 'meta',
          attrs: {
            'http-equiv': 'Content-Security-Policy',
            content: PROD_META_CSP
          },
          injectTo: 'head-prepend' as const
        }
      ];
    }
  };
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': resolve('src/shared'),
        '@main': resolve('src/main')
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': resolve('src/shared')
      }
    }
  },
  renderer: {
    resolve: {
      alias: {
        '@shared': resolve('src/shared'),
        '@renderer': resolve('src/renderer')
      }
    },
    build: {
      cssCodeSplit: true,
      target: 'esnext',
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules/react') || id.includes('node_modules/zustand')) {
              return 'react-vendor';
            }
            if (id.includes('node_modules/lucide-react')) {
              return 'icons';
            }
            return undefined;
          }
        }
      }
    },
    plugins: [react(), tailwindcss(), createProdCspPlugin()]
  }
});
