// The per-workspace connection registry from pivot section 2.4. A real runtime registry of LIVE
// Connector instances keyed by connector-id, NOT a static capability map (predecessor's
// COMMUNICATION_PROVIDER_CAPABILITIES is the anti-pattern this deliberately replaces).
//
// The loop calls read/act against this registry. Adding a tool is a registry entry plus a one-time
// login, not a code change in the loop: register(id, connector) once, then get(id) to resolve.

import type { Connector } from "./types.js";

export class ConnectorRegistry {
  private readonly connectors = new Map<string, Connector>();

  // Bind a connector instance to its id. Re-registering an id replaces the prior instance (the
  // live-factory re-wires a fresh connector per token refresh).
  register(id: string, connector: Connector): void {
    this.connectors.set(id, connector);
  }

  get(id: string): Connector | undefined {
    return this.connectors.get(id);
  }

  list(): Array<{ id: string; connector: Connector }> {
    return Array.from(this.connectors.entries()).map(([id, connector]) => ({
      id,
      connector,
    }));
  }

  has(id: string): boolean {
    return this.connectors.has(id);
  }
}

// Convenience factory. Callers that want isolation (a per-workspace registry) construct their own;
// a process-wide default is intentionally NOT a singleton export so multi-workspace contexts do not
// share one map by accident.
export function createConnectorRegistry(): ConnectorRegistry {
  return new ConnectorRegistry();
}
