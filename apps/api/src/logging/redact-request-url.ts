const OAUTH_CALLBACK_RE = /^\/oauth\/[^/]+\/callback$/;

export function redactRequestUrlForLogging(url: string | undefined): string | undefined {
  if (!url) return url;
  try {
    const parsed = new URL(url, "http://local.invalid");
    if (!OAUTH_CALLBACK_RE.test(parsed.pathname)) return url;
    for (const key of ["code", "state"]) {
      if (parsed.searchParams.has(key)) parsed.searchParams.set(key, "[REDACTED]");
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return url;
  }
}
