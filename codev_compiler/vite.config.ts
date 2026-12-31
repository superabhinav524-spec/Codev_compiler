import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  base: '/',
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          monaco: ['monaco-editor'],
          react: ['react', 'react-dom'],
        },
      },
    },
  },
  server: {
    // Fallback proxy in case Wandbox blocks browser CORS — see src/lib/wandbox.ts
    proxy: {
      '/wandbox-api': {
        target: 'https://wandbox.org',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/wandbox-api/, '/api'),
      },
    },
  },
})
