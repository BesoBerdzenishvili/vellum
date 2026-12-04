import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// Tauri expects a fixed dev port and must not have its screen cleared.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
  build: { target: "es2022", sourcemap: false },
  test: {
    // pdf.js's Node build runs its worker in this process. Closing a document that is waiting on bytes that could not be
    // read (the "open fails with a range error" tests) makes that worker reject its own pending request with this exact
    // message. In the app the worker is a separate thread and this never reaches the page. Nothing else is filtered.
    onUnhandledError: (error) => (/^Worker was terminated$/.test(String((error as Error)?.message)) ? false : undefined),
  },
});
