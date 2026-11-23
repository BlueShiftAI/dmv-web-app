import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Internal staff/admin portal — served on port 5174
// Proxies all /api/* requests to the same FastAPI backend as the customer portal.
// This app is NEVER served to customers. Backend authorization (require_staff,
// require_admin) remains the security boundary for all protected endpoints.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5174,
    proxy: {
      "/api": {
        target: "http://localhost:8000",
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: "dist",
  },
});
