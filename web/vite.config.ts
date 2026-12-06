import fs from "node:fs";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Cloudflare Pages enforces a 25 MiB per-file limit.
// Split large .wasm binaries (e.g. duckdb-eh.wasm ~32.7 MiB, duckdb-mvp.wasm ~38 MiB)
// into <= 20 MiB .wasm chunks at build time so every output file stays under 25 MiB
// while still benefiting from automatic CDN Brotli/Gzip compression for application/wasm.
const WASM_CHUNK_QUERY = "?wasm-chunks";
const WASM_CHUNK_VIRTUAL_PREFIX = "\0wasm-chunks:";
const MAX_WASM_CHUNK_BYTES = 20 * 1024 * 1024;

function splitLargeWasmPlugin(): Plugin {
  let isBuild = false;

  return {
    name: "split-large-wasm",
    enforce: "pre",
    configResolved(config) {
      isBuild = config.command === "build";
    },
    async resolveId(source, importer) {
      if (!source.endsWith(WASM_CHUNK_QUERY)) return null;
      const bareSource = source.slice(0, -WASM_CHUNK_QUERY.length);
      const resolved = await this.resolve(bareSource, importer, { skipSelf: true });
      if (!resolved) return null;
      return `${WASM_CHUNK_VIRTUAL_PREFIX}${resolved.id}`;
    },
    load(id) {
      if (!id.startsWith(WASM_CHUNK_VIRTUAL_PREFIX)) return null;
      const filePath = id.slice(WASM_CHUNK_VIRTUAL_PREFIX.length);
      const fileName = path.basename(filePath);

      if (!isBuild) {
        const stat = fs.statSync(filePath);
        return [
          `import url from ${JSON.stringify(`${filePath}?url`)};`,
          `export default {`,
          `  name: ${JSON.stringify(fileName)},`,
          `  totalBytes: ${stat.size},`,
          `  chunks: [url],`,
          `};`,
        ].join("\n");
      }

      const buf = fs.readFileSync(filePath);
      const stem = fileName.replace(/\.wasm$/i, "");
      const refIds: string[] = [];

      if (buf.byteLength <= MAX_WASM_CHUNK_BYTES) {
        refIds.push(
          this.emitFile({
            type: "asset",
            name: fileName,
            source: buf,
          })
        );
      } else {
        for (let offset = 0, part = 0; offset < buf.byteLength; offset += MAX_WASM_CHUNK_BYTES, part++) {
          const slice = buf.subarray(offset, Math.min(offset + MAX_WASM_CHUNK_BYTES, buf.byteLength));
          refIds.push(
            this.emitFile({
              type: "asset",
              name: `${stem}.part${part}.wasm`,
              source: slice,
            })
          );
        }
      }

      return [
        `export default {`,
        `  name: ${JSON.stringify(fileName)},`,
        `  totalBytes: ${buf.byteLength},`,
        `  chunks: [`,
        ...refIds.map((ref) => `    import.meta.ROLLUP_FILE_URL_${ref},`),
        `  ],`,
        `};`,
      ].join("\n");
    },
  };
}

export default defineConfig({
  base: process.env.VITE_BASE || "/",
  plugins: [splitLargeWasmPlugin(), react(), tailwindcss()],
  optimizeDeps: {
    exclude: ["@duckdb/duckdb-wasm"],
  },
  worker: {
    format: "es",
  },
  build: {
    target: "es2022",
    sourcemap: false,
  },
  server: {
    port: 5173,
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "credentialless",
    },
  },
  preview: {
    port: 4173,
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "credentialless",
    },
  },
});
