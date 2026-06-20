/**
 * Build-time static prerendering (SSG) of the PUBLIC routes.
 *
 * Runs AFTER `vite build` (the client bundle in dist/). It:
 *   1. Builds an SSR bundle of src/ssg/entry-server.tsx with Vite (so the `@`
 *      alias, the `?raw` markdown imports, and CSS side-effect imports all
 *      resolve the same way they do for the client). CSS is not emitted for SSR;
 *      the client bundle already ships the stylesheet.
 *   2. Imports that bundle's `render(path)` + `listPrerenderPaths()`.
 *   3. Uses dist/index.html as the HTML template, and for each public path
 *      injects the server-rendered markup into <div id="root"> and stamps the
 *      root with data-ssg="true" (main.tsx reads that flag to hydrate instead of
 *      mounting fresh). The result is written to dist/<route>/index.html so a
 *      static file server returns real, content-bearing HTML for each route.
 *
 * The authed app is untouched: only the public routes are prerendered, the SSR
 * pass renders them with a default RuntimeConfig and NO auth provider, and the
 * client hydrates the SAME tree. Unknown routes still fall back to the SPA (the
 * `serve -s` rewrite to index.html, plus the router's `*` redirect to "/").
 *
 * Wired into `npm run build` so the existing Dockerfile.web / CI build picks up
 * SSG with no deploy change.
 *
 * No em dashes (CLAUDE.md).
 */

import { fileURLToPath } from "node:url";
import { dirname, resolve, join } from "node:path";
import { mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { build } from "vite";

const __dirname = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(__dirname, "..");
const distDir = join(webRoot, "dist");
const ssrOutDir = join(webRoot, "dist-ssr");

const ROOT_OPEN_RE = /<div id="root">\s*<\/div>/;

/** Build the SSR bundle for the prerender entry. */
async function buildSsrBundle() {
  await build({
    root: webRoot,
    // Inherit the project's plugins/alias from vite.config.ts; just override the
    // build target to an SSR bundle of the prerender entry.
    logLevel: "warn",
    build: {
      ssr: resolve(webRoot, "src/ssg/entry-server.tsx"),
      outDir: ssrOutDir,
      emptyOutDir: true,
      // CSS side-effect imports are irrelevant for the HTML string we produce;
      // the client bundle already emitted the stylesheet into dist/.
      cssCodeSplit: false,
      rollupOptions: {
        output: { entryFileNames: "entry-server.mjs" },
      },
    },
  });
}

/** Map a route path to its dist output file (mirrors a static host's layout). */
function outputFileForPath(path) {
  if (path === "/") return join(distDir, "index.html");
  // "/blog" -> dist/blog/index.html ; "/blog/x" -> dist/blog/x/index.html
  const clean = path.replace(/^\/+|\/+$/g, "");
  return join(distDir, clean, "index.html");
}

async function main() {
  await buildSsrBundle();

  const { render, listPrerenderPaths } = await import(
    join(ssrOutDir, "entry-server.mjs")
  );

  const template = await readFile(join(distDir, "index.html"), "utf8");
  if (!ROOT_OPEN_RE.test(template)) {
    throw new Error(
      'prerender: could not find `<div id="root"></div>` in dist/index.html; ' +
        "the inject anchor changed, aborting so we do not silently ship the splash.",
    );
  }

  // The SPA fallback for the CLIENT-ONLY routes (/login, /brain, ...). It is the
  // UNMODIFIED template: an empty `<div id="root"></div>` with NO data-ssg flag, so
  // main.tsx mounts fresh (createRoot) instead of trying to hydrate prerendered
  // marketing markup against a different (e.g. login) route. serve.json rewrites
  // those routes to /app.html. (Serving the prerendered dist/index.html for
  // /login would hydrate the marketing DOM under the login route: React error
  // #418.)
  await writeFile(join(distDir, "app.html"), template, "utf8");

  const paths = listPrerenderPaths();
  const results = [];

  for (const path of paths) {
    const appHtml = render(path);
    const html = template.replace(
      ROOT_OPEN_RE,
      `<div id="root" data-ssg="true">${appHtml}</div>`,
    );

    const outFile = outputFileForPath(path);
    await mkdir(dirname(outFile), { recursive: true });
    await writeFile(outFile, html, "utf8");
    results.push({ path, outFile, bytes: html.length });
  }

  // The SSR bundle is a build artifact, not part of the served site.
  await rm(ssrOutDir, { recursive: true, force: true });

  const rel = (p) => p.replace(`${webRoot}/`, "");
  console.log(`\nprerendered ${results.length} public route(s):`);
  for (const r of results) {
    console.log(`  ${r.path.padEnd(40)} -> ${rel(r.outFile)} (${r.bytes} bytes)`);
  }
}

main().catch((err) => {
  console.error("prerender failed:", err);
  process.exitCode = 1;
});
