/**
 * RuntimeConfigContext: reads GET /config ONCE at boot so the SPA picks its auth
 * provider (and other runtime knobs) at runtime, not build time. This is what
 * lets a single web bundle serve both the cloud (AUTH_MODE=firebase) and a
 * self-host (AUTH_MODE=local) deployment without VITE_* rebake.
 *
 * /config is authRequired:false. While it is in flight we render a neutral
 * loading shell; on failure we fall back to "firebase" so the cloud default path
 * (the overwhelming majority of deployments) is never blocked by a transient
 * /config hiccup.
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

// The cloud default. Used as the fallback if /config cannot be reached so the
// Firebase path (the production default) still boots.
const FALLBACK: RuntimeConfig = {
  authMode: "firebase",
  publicBaseUrl: "",
  inferenceMode: "hosted",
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
        // Transient /config failure: default to the cloud Firebase path so the
        // production default still boots rather than hanging on the splash.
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
