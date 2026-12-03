import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { resolve } from "node:path";

const API = process.env.VOLTTWIN_API ?? "http://127.0.0.1:8765";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@presets": resolve(__dirname, "../../data/presets"), "@": resolve(__dirname, "src") } },
  server: { port: 5173, allowedHosts: [".trycloudflare.com"], proxy: { "/api": API }, fs: { allow: [resolve(__dirname, "../..")] } },
  preview: { port: 4173, allowedHosts: [".trycloudflare.com"], proxy: { "/api": API } },
  build: { chunkSizeWarningLimit: 2500 },
  test: { environment: "jsdom", include: ["src/**/*.test.ts", "src/**/*.test.tsx"] },
} as any);
