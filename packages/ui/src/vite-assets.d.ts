// Ambient types for Vite asset-URL imports used inside @connectai/ui (consumed as source by
// both apps, so this package's own typecheck must know `*.svg?url` resolves to a URL string).
// No em dashes (CLAUDE.md).
declare module "*.svg?url" {
  const src: string;
  export default src;
}
