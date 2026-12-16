import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { rKernelPlugin } from './server/rKernelHost.ts'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), rKernelPlugin()],
  server: {
    // Loopback only — shared kernel host must not be reachable on the LAN.
    host: '127.0.0.1',
    // Kernel middleware is registered by rKernelPlugin via configureServer.
  },
})
