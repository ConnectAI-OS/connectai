// Runtime console config seam (CON-130 §5). EMPTY by default: in dev and in a
// build-from-source deploy the console falls back to the baked VITE_API_BASE_URL.
//
// A PREBUILT console image rewrites this file at container start (its entrypoint
// substitutes CONSOLE_API_BASE_URL) so one published image can target a remote API
// origin with no rebuild, e.g.:
//   window.__CONNECTAI_CONFIG__ = { apiBaseUrl: "https://brain.example.com" };
//
// Leaving it empty (or unset) is the v1 localhost-eval default.
window.__CONNECTAI_CONFIG__ = window.__CONNECTAI_CONFIG__ || {};
