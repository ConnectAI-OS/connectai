// CON-128 R3 spike: loopback terminator (networking option 3c).
//
// byo.ts allows plaintext http ONLY for a loopback host (127.0.0.1/localhost).
// On a Docker-Desktop host, a container's `network_mode: host` joins the
// Docker VM namespace, NOT the real host, so the host-loopback LiteLLM proxy is
// NOT reachable at 127.0.0.1 from the container; only `host.docker.internal`
// reaches the real host, and that name is non-loopback (byo.ts would force
// https on it). The terminator resolves the contradiction: it runs in the API
// container's OWN network namespace, BINDS 127.0.0.1:<LOCAL_PORT> (so the API
// sees a genuine loopback http endpoint, byo.ts is satisfied), and forwards
// every connection to UPSTREAM_HOST:UPSTREAM_PORT (the host proxy via
// host.docker.internal). Plaintext never leaves the box: 127.0.0.1 -> the
// Docker Desktop host-gateway bridge -> the host's loopback proxy.
//
// Stdlib `net` only, so it runs on the connectai-api image (has node) with no
// install. Throwaway-grade; Child B folds this into the durable compose as a
// tiny sidecar (or uses network_mode:host on a NATIVE-docker host, where it is
// unnecessary).

const net = require("node:net");

const LOCAL_PORT = parseInt(process.env.LOCAL_PORT || "8787", 10);
const UPSTREAM_HOST = process.env.UPSTREAM_HOST || "host.docker.internal";
const UPSTREAM_PORT = parseInt(process.env.UPSTREAM_PORT || "8787", 10);

const server = net.createServer((client) => {
  const upstream = net.connect(UPSTREAM_PORT, UPSTREAM_HOST);
  client.on("error", () => upstream.destroy());
  upstream.on("error", () => client.destroy());
  client.pipe(upstream);
  upstream.pipe(client);
});

server.listen(LOCAL_PORT, "127.0.0.1", () => {
  console.log(
    `[loopback-terminator] 127.0.0.1:${LOCAL_PORT} -> ${UPSTREAM_HOST}:${UPSTREAM_PORT}`
  );
});
