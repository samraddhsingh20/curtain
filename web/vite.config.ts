import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  plugins: [react()],
  worker: { format: "es" },
  // The Zama SDK finds its WebAssembly and worker files relative to its own modules.
  optimizeDeps: { exclude: ["@zama-fhe/sdk", "@fhevm/sdk"] },
  build: { target: "es2022", chunkSizeWarningLimit: 4000 },
});
