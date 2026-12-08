import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'path'
import { fileURLToPath } from 'url'
import { createRequire } from 'module';

const require = createRequire(import.meta.url);

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const foodSrc = path.resolve(__dirname, './src/modules/Food')
const servicesApi = path.resolve(__dirname, './src/services/api')
const sharedSrc = path.resolve(__dirname, './src/shared')
const coreSrc = path.resolve(__dirname, './src/core')


export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    // Triggering dev server refresh to clear module cache
    alias: {
      // More specific first so @food/api/* resolves to services (no backend)
      '@food/api/axios': path.resolve(servicesApi, 'axios.js'),
      '@food/api/config': path.resolve(servicesApi, 'config.js'),
      '@food/api': servicesApi,
      '@food': foodSrc,
      '@shared': sharedSrc,
      '@core': coreSrc,
      '@quickCommerce': path.resolve(__dirname, './src/modules/quickCommerce'),
      '@porter': path.resolve(__dirname, './src/modules/porter'),
      '@delivery': path.resolve(__dirname, './src/modules/DeliveryV2'),

      '@common': path.resolve(__dirname, './src/modules/common'),
      '@': path.resolve(__dirname, './src'),
    },
    dedupe: ['react', 'react-dom', 'react-router-dom'],
  },
  optimizeDeps: {
    include: [
      '@emotion/react',
      '@emotion/styled',
      '@mui/material',
      '@mui/x-date-pickers',
    ],
  },
  build: {
    // Warn threshold raised slightly -- we're splitting manually below
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        manualChunks(id) {
          // -- Babel runtime helpers / tiny shared polyfills --
          // Must be matched before the library groups below: otherwise Rollup folds
          // these helpers into whichever vendor chunk imports them first (jspdf), and
          // the app entry then has to download the whole 400 kB PDF chunk on first load
          // just to get one helper.
          if (id.includes('vite/preload-helper') ||
            id.includes('commonjsHelpers') ||
            id.includes('node_modules/@babel/runtime/') ||
            id.includes('node_modules/regenerator-runtime/')) {
            return 'vendor-runtime'
          }

          // -- React core --
          if (id.includes('node_modules/react/') ||
            id.includes('node_modules/react-dom/') ||
            id.includes('node_modules/react-router-dom/') ||
            id.includes('node_modules/react-router/') ||
            id.includes('node_modules/scheduler/')) {
            return 'vendor-react'
          }

          // -- Framer Motion (animation) --
          if (id.includes('node_modules/framer-motion/')) {
            return 'vendor-motion'
          }

          // -- GSAP + Lottie (animation) --
          if (id.includes('node_modules/gsap/') ||
            id.includes('node_modules/lottie-react/') ||
            id.includes('node_modules/lenis/')) {
            return 'vendor-animation'
          }

          // -- Lucide icons --
          if (id.includes('node_modules/lucide-react/') ||
            id.includes('node_modules/react-icons/')) {
            return 'vendor-icons'
          }

          // -- Radix UI primitives --
          if (id.includes('node_modules/@radix-ui/')) {
            return 'vendor-radix'
          }

          // -- Misc UI utilities --
          if (id.includes('node_modules/class-variance-authority/') ||
            id.includes('node_modules/clsx/') ||
            id.includes('node_modules/tailwind-merge/') ||
            id.includes('node_modules/canvas-confetti/')) {
            return 'vendor-ui-utils'
          }

          // -- MUI Core + Emotion + Date Pickers (must be one chunk -- circular deps) --
          if (id.includes('node_modules/@mui/') ||
            id.includes('node_modules/@emotion/')) {
            return 'vendor-mui'
          }

          // -- Firebase --
          if (id.includes('node_modules/firebase/') ||
            id.includes('node_modules/@firebase/')) {
            return 'vendor-firebase'
          }

          // -- Charts (Recharts + D3) --
          if (id.includes('node_modules/recharts/') ||
            id.includes('node_modules/d3') ||
            id.includes('node_modules/victory-')) {
            return 'vendor-charts'
          }

          // -- PDF generation --
          if (id.includes('node_modules/jspdf/') ||
            id.includes('node_modules/jspdf-autotable/') ||
            id.includes('node_modules/pdfkit/')) {
            return 'vendor-pdf'
          }

          // -- HTML to canvas (used by PDF + screenshot) --
          if (id.includes('node_modules/html2canvas/')) {
            return 'vendor-html2canvas'
          }

          // -- Maps --
          if (id.includes('node_modules/leaflet/') ||
            id.includes('node_modules/react-leaflet/') ||
            id.includes('node_modules/@googlemaps/') ||
            id.includes('node_modules/@react-google-maps/')) {
            return 'vendor-maps'
          }

          // -- Date / calendar --
          if (id.includes('node_modules/date-fns/') ||
            id.includes('node_modules/dayjs/') ||
            id.includes('node_modules/react-day-picker/')) {
            return 'vendor-dates'
          }

          // -- Utilities / networking --
          if (id.includes('node_modules/axios/') ||
            id.includes('node_modules/socket.io-client/') ||
            id.includes('node_modules/@reduxjs/') ||
            id.includes('node_modules/react-redux/') ||
            id.includes('node_modules/zustand/') ||
            id.includes('node_modules/redux/') ||
            id.includes('node_modules/zod/') ||
            id.includes('node_modules/joi/')) {
            return 'vendor-utils'
          }

          // -- Excel / data export --
          if (id.includes('node_modules/xlsx/') ||
            id.includes('node_modules/exceljs/')) {
            return 'vendor-excel'
          }
        },
      },
    },
  },
  server: {
    host: '0.0.0.0',
    port: Number(process.env.PORT) || 5173,
    // Allow any host (Render, Vercel, Netlify, custom domains, etc.)
    allowedHosts: true,
    proxy: {
      // Backend API (default 5000)
      '/api/v1': {
        target: process.env.VITE_BACKEND_PROXY_TARGET || 'http://localhost:5000',
        changeOrigin: true,
      },
      // Uploaded files are stored with relative /uploads/... URLs, so in dev they
      // must reach the backend instead of the Vite dev server.
      '/uploads': {
        target: process.env.VITE_BACKEND_PROXY_TARGET || 'http://localhost:5000',
        changeOrigin: true,
      },
    },
  },
  preview: {
    host: '0.0.0.0',
    port: Number(process.env.PORT) || 4173,
    allowedHosts: true,
  },
});
//  comment