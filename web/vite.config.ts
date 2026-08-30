import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    {
      name: 'html-transform',
      transformIndexHtml(html) {
        return html.replace(
          '__VITE_WS_URL__',
          process.env.VITE_WS_URL || 'ws://localhost:8080/ws'
        );
      },
    },
  ],
  server: {
    port: 5173,
    host: true,
  },
  define: {
    'global': 'globalThis',
  },
  optimizeDeps: {
    include: ['react-plotly.js', 'plotly.js'], // Pre-bundle to handle CommonJS/ESM conversion
    esbuildOptions: {
      // Handle CommonJS modules properly
      mainFields: ['module', 'main'],
    },
  },
  build: {
    commonjsOptions: {
      include: [/react-plotly\.js/, /node_modules/],
      transformMixedEsModules: true,
    },
    // Optimize chunk splitting for faster initial load
    rollupOptions: {
      output: {
        manualChunks(id) {
          // Core React libraries
          if (id.includes('node_modules/react') ||
            id.includes('node_modules/react-dom') ||
            id.includes('node_modules/react-router-dom')) {
            return 'react-vendor';
          }

          // Recharts for 2D charts (used on homepage)
          if (id.includes('node_modules/recharts')) {
            return 'recharts-vendor';
          }

          // Buffer polyfill
          if (id.includes('node_modules/buffer')) {
            return 'buffer-vendor';
          }

          // CRITICAL: Plotly must be separate and NEVER load on homepage
          // Only loads when user navigates to /iv-surface
          if (id.includes('node_modules/plotly.js') ||
            id.includes('node_modules/react-plotly.js')) {
            return 'plotly-vendor';
          }

          // IVSurface3D component (includes plotly)
          if (id.includes('src/components/IVSurface3D')) {
            return 'iv-surface-component';
          }
        },
      },
    },
    // Target: initial bundle < 150KB (gzipped)
    chunkSizeWarningLimit: 500,
    // Enable minification
    minify: 'esbuild',
  },
})
