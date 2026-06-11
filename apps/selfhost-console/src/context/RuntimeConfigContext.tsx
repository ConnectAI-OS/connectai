/**
 * RuntimeConfigContext (self-host console): reads GET /config ONCE at boot so the
 * console learns how THIS instance is configured at runtime, not build time. This
 * is the same runtime-config seam the cloud SPA uses (ADR-5), so wizard config
 * changes (S7) take effect without a console rebuild.
 *
 * /config is authRequired:false. While it is in flight we render a neutral loading
 * shell. On failure we fall back to "local": unlike the cloud SPA (which defaults
 * to firebase), this console is a SELF-HOST artifact, so the right default when
 * /config hiccups is the local-auth path, never Firebase.
 *
 * No em dashes (CLAUDE.md).
 */

import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";

import { getConfig } from "@/services/generated/api-client";
import type { RuntimeConfig } from "@/services/generated/api-types";

type AuthMode = RuntimeConfig["authMode"];

const RuntimeConfigContext = createContext<RuntimeConfig | null>(null);

// The self-host default. Used as the fallback if /config cannot be reached so the
// local-auth login still renders (the console is never a cloud deployment).
const FALLBACK: RuntimeConfig = {
  authMode: "local",
  publicBaseUrl: "",
  inferenceMode: "local",
};

export function RuntimeConfigProvider({
  children,
  loading,
}: {
  children: (config: RuntimeConfig) => ReactNode;
  loading?: ReactNode;
}) {
  const [config, setConfig] = useState<RuntimeConfig | null>(null);

  useEffect(() => {
    let cancelled = false;
    getConfig()
      .then((cfg) => {
        if (!cancelled) setConfig(cfg);
      })
      .catch(() => {
        // Transient /config failure: default to the self-host local path so the
        // console still renders its login rather than hanging on the splash.
        if (!cancelled) setConfig(FALLBACK);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!config) {
    return <>{loading ?? null}</>;
  }

  return (
    <RuntimeConfigContext.Provider value={config}>
      {children(config)}
    </RuntimeConfigContext.Provider>
  );
}

/**
 * A direct-value provider (no fetch). Used by tests and any caller that already
 * has the config in hand, to publish it without hitting GET /config.
 */
export function RuntimeConfigValueProvider({
  config,
  children,
}: {
  config: RuntimeConfig;
  children: ReactNode;
}) {
  return (
    <RuntimeConfigContext.Provider value={config}>
      {children}
    </RuntimeConfigContext.Provider>
  );
}

export function useRuntimeConfig(): RuntimeConfig {
  const ctx = useContext(RuntimeConfigContext);
  if (!ctx) {
    throw new Error("useRuntimeConfig must be used within a <RuntimeConfigProvider>.");
  }
  return ctx;
}

export function useAuthMode(): AuthMode {
  return useRuntimeConfig().authMode;
}
