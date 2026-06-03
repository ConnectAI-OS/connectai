#!/usr/bin/env node
/**
 * Lightweight mock Stripe API server for local dev + integration tests.
 *
 * Lifted and trimmed from crew-workforce
 * (agent-configuration-service/scripts/test/stripe-mock-server.js): the per-seat
 * topup branch and the entire Stripe Connect surface (accounts / account_links /
 * login_links / mock-stripe-connect) are dropped, because ConnectAI bills ONE fixed
 * subscription on its own platform account (no Connect, no topups).
 *
 * Routes:
 *   - GET    /health                      -> { ok: true }
 *   - POST   /v1/checkout/sessions        -> returns the success_url AND, async,
 *                                            fires a signed checkout.session.completed
 *                                            webhook to STRIPE_WEBHOOK_URL (writing a
 *                                            mock subscription file first).
 *   - POST   /v1/billing_portal/sessions  -> returns the return_url.
 *   - GET    /v1/subscriptions/:id        -> reads $STRIPE_MOCK_DIR/:id.json
 *                                            (what subscription-sync retrieves).
 *   - POST   /v1/subscriptions/:id        -> applies trial_end / cancel flags.
 *   - DELETE /v1/subscriptions/:id        -> returns { status: "canceled" }.
 *
 * The checkout webhook fires with a workspaceId taken from client_reference_id
 * (ConnectAI's checkout sets client_reference_id = workspaceId). A 14-day trial
 * (subscription_data[trial_period_days] > 0) yields status "trialing".
 *
 * Force-error hooks for tests:
 *   - POST /v1/checkout/sessions     with customer=cus_force_error -> 500
 *   - POST /v1/billing_portal/sessions with customer=cus_force_error -> 500
 *   - DELETE /v1/subscriptions/sub_force_error -> 500
 *
 * Env: STRIPE_MOCK_DIR (subscription file store), STRIPE_WEBHOOK_URL,
 * STRIPE_WEBHOOK_SECRET (HMAC key for the signed webhook), STRIPE_PRICE_ID
 * (forced onto the written subscription so subscription-sync's price check
 * matches). Writes the bound port to stdout so the parent can capture it.
 */
const crypto = require("node:crypto");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const MOCK_DIR = process.env.STRIPE_MOCK_DIR || "";
const WEBHOOK_URL = process.env.STRIPE_WEBHOOK_URL || "";
const WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || "";
// Force the written subscription onto the platform's single price so
// subscription-sync's price check matches (it only warns on mismatch, but
// matching keeps the local loop honest).
const PRICE_ID = process.env.STRIPE_PRICE_ID || "";

function readRequestBody(req, onComplete) {
  let rawBody = "";
  req.on("data", (chunk) => {
    rawBody += String(chunk);
  });
  req.on("end", () => onComplete(rawBody));
}

function sendJson(res, statusCode, body) {
  res.writeHead(statusCode, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function getFormField(rawBody, key) {
  const value = new URLSearchParams(rawBody).get(key);
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

// Collect metadata[<k>] and subscription_data[metadata][<k>] (top-level wins).
function collectMetadata(rawBody) {
  const form = new URLSearchParams(rawBody);
  const metadata = {};
  const topRe = /^metadata\[(.+)\]$/;
  const subRe = /^subscription_data\[metadata\]\[(.+)\]$/;
  for (const [key, value] of form.entries()) {
    const top = key.match(topRe);
    if (top) {
      metadata[top[1]] = value;
      continue;
    }
    const sub = key.match(subRe);
    if (sub && metadata[sub[1]] === undefined) metadata[sub[1]] = value;
  }
  return metadata;
}

/**
 * Write a mock subscription file and fire a signed checkout.session.completed
 * webhook, simulating the real Stripe flow so the backend syncs the subscription.
 */
function fireCheckoutWebhook(rawBody) {
  if (!WEBHOOK_URL || !WEBHOOK_SECRET || !MOCK_DIR) return;

  const metadata = collectMetadata(rawBody);
  const clientRefId = getFormField(rawBody, "client_reference_id");
  const workspaceId = metadata.workspaceId || clientRefId || "";
  const requestedPriceId = getFormField(rawBody, "line_items[0][price]");
  const priceId = PRICE_ID || requestedPriceId;
  if (!workspaceId || !priceId) return;

  const nowSec = Math.floor(Date.now() / 1000);
  const subscriptionId = "sub_mock_" + Date.now();
  const customerId = getFormField(rawBody, "customer") || "cus_mock_" + Date.now();
  const currentPeriodEnd = nowSec + 30 * 24 * 3600;

  const trialDays = parseInt(
    getFormField(rawBody, "subscription_data[trial_period_days]") || "0",
    10,
  );
  const trialEnd = trialDays > 0 ? nowSec + trialDays * 24 * 3600 : null;
  // For a trialing subscription the (real) latest invoice period ends when the
  // trial ends, so the "Trial ends on ..." date the UI renders is accurate; an
  // active (no-trial) subscription bills on the 30-day cycle.
  const periodEnd = trialEnd ?? currentPeriodEnd;

  // Shape mirrors Stripe API 2026-03-25.dahlia: period fields live on the latest
  // (expanded) invoice, not the Subscription root (see subscription-sync.ts).
  const subscriptionData = {
    id: subscriptionId,
    object: "subscription",
    status: trialDays > 0 ? "trialing" : "active",
    customer: customerId,
    cancel_at_period_end: false,
    trial_end: trialEnd,
    metadata: { workspaceId },
    items: {
      object: "list",
      data: [
        {
          id: "si_mock_" + Date.now(),
          object: "subscription_item",
          price: { id: priceId, object: "price" },
          quantity: 1,
        },
      ],
    },
    latest_invoice: {
      id: "in_mock_" + Date.now(),
      object: "invoice",
      period_start: nowSec,
      period_end: periodEnd,
    },
  };

  try {
    fs.mkdirSync(MOCK_DIR, { recursive: true });
    fs.writeFileSync(
      path.join(MOCK_DIR, `${subscriptionId}.json`),
      JSON.stringify(subscriptionData),
    );
  } catch {
    return; // can't persist -> skip the webhook
  }

  sendWebhook({
    id: "evt_mock_" + Date.now(),
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_mock_webhook_" + Date.now(),
        object: "checkout.session",
        mode: "subscription",
        client_reference_id: workspaceId,
        customer: customerId,
        subscription: subscriptionId,
        metadata: { workspaceId },
      },
    },
  });
}

/** Sign (t=<ts>,v1=<hmac>) and POST a webhook event to STRIPE_WEBHOOK_URL. */
function sendWebhook(event) {
  const payload = JSON.stringify(event);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature =
    "t=" +
    timestamp +
    ",v1=" +
    crypto
      .createHmac("sha256", WEBHOOK_SECRET)
      .update(`${timestamp}.${payload}`)
      .digest("hex");

  const parsed = new URL(WEBHOOK_URL);
  const webhookReq = http.request(
    {
      hostname: parsed.hostname,
      port: parsed.port || (parsed.protocol === "https:" ? 443 : 80),
      path: parsed.pathname,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "stripe-signature": signature,
        "Content-Length": Buffer.byteLength(payload),
      },
    },
    (webhookRes) => {
      let body = "";
      webhookRes.on("data", (chunk) => (body += chunk));
      webhookRes.on("end", () => {
        if (webhookRes.statusCode >= 300) {
          process.stderr.write(
            `[stripe-mock] webhook POST ${WEBHOOK_URL} -> ${webhookRes.statusCode}: ${body}\n`,
          );
        }
      });
    },
  );
  webhookReq.on("error", (err) =>
    process.stderr.write(
      `[stripe-mock] webhook POST ${WEBHOOK_URL} error: ${err.message}\n`,
    ),
  );
  webhookReq.end(payload);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const pathname = url.pathname;

  if (req.method === "GET" && pathname === "/health") {
    sendJson(res, 200, { ok: true });
    return;
  }

  // POST /v1/checkout/sessions
  if (req.method === "POST" && pathname === "/v1/checkout/sessions") {
    readRequestBody(req, (rawBody) => {
      if (getFormField(rawBody, "customer") === "cus_force_error") {
        sendJson(res, 500, {
          error: { message: "Forced checkout session failure (test)." },
        });
        return;
      }
      const successUrl =
        getFormField(rawBody, "success_url") ||
        "https://checkout.stripe.test/session_local";
      // Respond first, then fire the webhook async (mirrors real Stripe: the
      // browser navigates to success_url while the webhook lands separately).
      sendJson(res, 200, {
        id: "cs_mock_" + Date.now(),
        object: "checkout.session",
        url: successUrl,
      });
      setImmediate(() => fireCheckoutWebhook(rawBody));
    });
    return;
  }

  // POST /v1/billing_portal/sessions
  if (req.method === "POST" && pathname === "/v1/billing_portal/sessions") {
    readRequestBody(req, (rawBody) => {
      if (getFormField(rawBody, "customer") === "cus_force_error") {
        sendJson(res, 500, {
          error: { message: "Forced portal session failure (test)." },
        });
        return;
      }
      const returnUrl =
        getFormField(rawBody, "return_url") ||
        "https://billing.stripe.test/portal_local";
      sendJson(res, 200, {
        id: "bps_mock_" + Date.now(),
        object: "billing_portal.session",
        url: returnUrl,
      });
    });
    return;
  }

  // POST /v1/subscriptions/:id (apply trial_end / cancel flags)
  const subUpdate = pathname.match(/^\/v1\/subscriptions\/([^/]+)$/);
  if (req.method === "POST" && subUpdate) {
    const subscriptionId = subUpdate[1];
    readRequestBody(req, (rawBody) => {
      const filePath = path.join(MOCK_DIR, `${subscriptionId}.json`);
      let current;
      try {
        current = JSON.parse(fs.readFileSync(filePath, "utf8"));
      } catch {
        sendJson(res, 404, {
          error: { message: `No mock for subscription ${subscriptionId}` },
        });
        return;
      }
      const trialEndRaw = getFormField(rawBody, "trial_end");
      if (trialEndRaw === "now") {
        current.trial_end = null;
        current.status = "active";
      } else if (trialEndRaw) {
        const v = parseInt(trialEndRaw, 10);
        if (!Number.isNaN(v)) current.trial_end = v;
      }
      const cancelAtRaw = getFormField(rawBody, "cancel_at_period_end");
      if (cancelAtRaw === "true" || cancelAtRaw === "false") {
        current.cancel_at_period_end = cancelAtRaw === "true";
      }
      try {
        fs.writeFileSync(filePath, JSON.stringify(current));
      } catch {
        // still echo the in-memory shape
      }
      sendJson(res, 200, current);
    });
    return;
  }

  // DELETE /v1/subscriptions/:id
  const subDelete = pathname.match(/^\/v1\/subscriptions\/([^/]+)$/);
  if (req.method === "DELETE" && subDelete) {
    const subscriptionId = subDelete[1];
    if (subscriptionId === "sub_force_error") {
      sendJson(res, 500, {
        error: { message: "Forced subscription cancel failure (test)." },
      });
      return;
    }
    sendJson(res, 200, {
      id: subscriptionId,
      object: "subscription",
      status: "canceled",
    });
    return;
  }

  // GET /v1/subscriptions/:id
  const subGet = pathname.match(/^\/v1\/subscriptions\/([^/]+)$/);
  if (req.method === "GET" && subGet) {
    const subscriptionId = subGet[1];
    if (MOCK_DIR) {
      try {
        const data = fs.readFileSync(
          path.join(MOCK_DIR, `${subscriptionId}.json`),
          "utf8",
        );
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(data);
        return;
      } catch {
        // fall through to 404
      }
    }
    sendJson(res, 404, {
      error: { message: `No mock for subscription ${subscriptionId}` },
    });
    return;
  }

  sendJson(res, 404, {
    error: { message: `Unmocked route: ${req.method} ${pathname}` },
  });
});

const LISTEN_PORT = process.env.STRIPE_MOCK_PORT
  ? parseInt(process.env.STRIPE_MOCK_PORT, 10)
  : 0;
server.listen(LISTEN_PORT, "127.0.0.1", () => {
  const { port } = server.address();
  process.stdout.write(`${port}\n`);
});
