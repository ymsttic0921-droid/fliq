import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";

export default defineConfig({
  plugins: [
    react(),
    // Workers AI has no local emulator: set CF_REMOTE=1 (after `wrangler login`)
    // to use the real AI binding while developing.
    cloudflare({ remoteBindings: process.env.CF_REMOTE === "1" }),
  ],
});
