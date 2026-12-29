import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/**
 * The server checks its input with the zod schemas in packages/shared; the browser uses none of them. The bundler
 * cannot tell that building a schema has no side effects, so it would keep them all, and zod with them. This marks each
 * one as safe to leave out. A schema that the app does use still stays in.
 */
function dropUnusedSchemas(): Plugin {
  return {
    name: "drop-unused-schemas", apply: "build", enforce: "post",
    transform(code, id) {
      if (!/packages[\\/]shared[\\/]src[\\/]/.test(id) || !/from "zod"/.test(code)) return null;
      const out: string[] = [];
      let at = 0;
      for (const node of this.parse(code).body) {
        const decl = node.type === "ExportNamedDeclaration" ? node.declaration : node;
        if (decl?.type !== "VariableDeclaration") continue;
        for (const { init } of decl.declarations as { init?: { type: string; start: number; end: number } | null }[]) {
          if (init?.type !== "CallExpression") continue;
          const text = code.slice(init.start, init.end);
          if (!/\bz\.|Schema\b/.test(text)) continue;
          out.push(code.slice(at, init.start), `/* @__PURE__ */ (() => ${text})()`);
          at = init.end;
        }
      }
      return { code: out.join("") + code.slice(at), map: null };
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), dropUnusedSchemas()],
  // Small font files would be inlined as data: URLs, which the site's Content-Security-Policy blocks. Keep them as files.
  build: {
    assetsInlineLimit: (file) => (/\.woff2?$/.test(file) ? false : undefined),
    rollupOptions: {
      output: {
        // The framework changes far less often than the app, so it is its own file: browsers keep it across updates.
        manualChunks: (id) => (/node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom|@tanstack)[\\/]/.test(id) ? "framework" : undefined),
      },
    },
  },
  server: {
    port: 5173,
    // In dev, forward API calls to the local Worker (npm run dev:api).
    proxy: { "/api": "http://localhost:8787" },
  },
});
