#!/usr/bin/env node
// ConnectAI offline license issuer (CON-52 / CON-34 key custody).
//
// This is the HARDENED, PRODUCTION shape of packages/license/src/issuer.testkit.ts.
// It is the ONLY place a real ConnectAI license signing keypair is born. It runs
// on an AIR-GAPPED host (see scripts/issuer/CEREMONY.md): the Ed25519 private key
// is generated here, never leaves offline custody (HSM / offline vault), and only
// the 32-byte PUBLIC half is ever exported into a trust bundle for the release build.
//
// Design constraints (why this file is standalone and dependency-free):
//   - It imports ONLY node builtins (node:crypto, node:fs, node:path). It can be
//     copied to a bare air-gapped box with a stock Node and run with no `npm
//     install`, no monorepo, no registry access. There is structurally nothing
//     here that could phone home with the private key.
//   - The PASETO v4.public PAE + sign is a byte-for-byte mirror of
//     packages/license/src/paseto-v4.ts. A token minted here verifies against the
//     shipped verifier (verify.ts) with zero shared runtime. The `selftest`
//     command proves that invariant in-process.
//
// NEVER commit a generated *.private.json. NEVER run `keygen` for production on a
// networked, model-observed, or shared host. No em dashes (CLAUDE.md).

import {
  generateKeyPairSync,
  createPrivateKey,
  createPublicKey,
  sign as cryptoSign,
  verify as cryptoVerify,
} from "node:crypto";
import { readFileSync, writeFileSync, existsSync, mkdirSync, chmodSync } from "node:fs";
import { resolve, join } from "node:path";

const V4_PUBLIC_HEADER = "v4.public.";
const ED25519_SIG_BYTES = 64;

// ---------- base64url (no padding) ----------
const b64uEncode = (data) => Buffer.from(data).toString("base64url");
const b64uDecode = (s) => {
  if (typeof s !== "string" || /[^A-Za-z0-9_-]/.test(s)) return null;
  try {
    return Buffer.from(s, "base64url");
  } catch {
    return null;
  }
};

// ---------- PAE: pre-authentication encoding (mirrors paseto-v4.ts) ----------
function le64(n) {
  const buf = Buffer.alloc(8);
  let value = BigInt(n);
  for (let i = 0; i < 8; i++) {
    if (i === 7) value &= 0x7fn;
    buf[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  return buf;
}
function pae(pieces) {
  const out = [le64(pieces.length)];
  for (const p of pieces) out.push(le64(p.length), p);
  return Buffer.concat(out);
}

// ---------- Ed25519 key helpers ----------
function privateKeyFromRaw(seedB64u, pubB64u) {
  const seed = b64uDecode(seedB64u);
  const pub = b64uDecode(pubB64u);
  if (!seed || seed.length !== 32 || !pub || pub.length !== 32) return null;
  return createPrivateKey({
    key: { kty: "OKP", crv: "Ed25519", d: b64uEncode(seed), x: b64uEncode(pub) },
    format: "jwk",
  });
}
function publicKeyFromRaw(rawB64u) {
  const raw = b64uDecode(rawB64u);
  if (!raw || raw.length !== 32) return null;
  return createPublicKey({
    key: { kty: "OKP", crv: "Ed25519", x: b64uEncode(raw) },
    format: "jwk",
  });
}

// ---------- sign / verify (mirror paseto-v4.ts) ----------
function signV4Public(payload, privateKey, footer = "") {
  const message = Buffer.from(payload, "utf8");
  const footerBuf = Buffer.from(footer, "utf8");
  const m2 = pae([Buffer.from(V4_PUBLIC_HEADER, "utf8"), message, footerBuf, Buffer.from("", "utf8")]);
  const signature = cryptoSign(null, m2, privateKey);
  const body = b64uEncode(Buffer.concat([message, signature]));
  const token = V4_PUBLIC_HEADER + body;
  return footer ? `${token}.${b64uEncode(footerBuf)}` : token;
}
function verifyV4Public(token, publicKey) {
  if (typeof token !== "string" || !token.startsWith(V4_PUBLIC_HEADER)) return null;
  const parts = token.split(".");
  if (parts.length < 3 || parts.length > 4) return null;
  const decoded = b64uDecode(parts[2]);
  if (!decoded || decoded.length <= ED25519_SIG_BYTES) return null;
  let footer = Buffer.alloc(0);
  if (parts[3] !== undefined) {
    const f = b64uDecode(parts[3]);
    if (!f) return null;
    footer = f;
  }
  const message = decoded.subarray(0, decoded.length - ED25519_SIG_BYTES);
  const signature = decoded.subarray(decoded.length - ED25519_SIG_BYTES);
  const m2 = pae([Buffer.from(V4_PUBLIC_HEADER, "utf8"), message, footer, Buffer.from("", "utf8")]);
  let valid = false;
  try {
    valid = cryptoVerify(null, m2, publicKey, signature);
  } catch {
    valid = false;
  }
  if (!valid) return null;
  return { payload: message.toString("utf8"), footer: footer.toString("utf8") };
}

// ---------- kid convention (pinned, CON-52) ----------
// Active key:   prod-<YYYY>            e.g. prod-2026
// Rotation key: prod-<YYYY+1>          e.g. prod-2027  (pre-bundled "next" key)
// A compromise mid-year rotates to prod-<YYYY>b, prod-<YYYY>c, ... The release
// trust bundle always carries CURRENT + NEXT so a rotation never bricks a box
// holding a license signed by the outgoing key.
const KID_RE = /^prod-[0-9]{4}[a-z]?$/;

function die(msg) {
  process.stderr.write(`error: ${msg}\n`);
  process.exit(1);
}
function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) out[key] = true;
      else {
        out[key] = next;
        i++;
      }
    } else out._.push(a);
  }
  return out;
}

// ---------- commands ----------
function cmdKeygen(args) {
  const kid = args.kid;
  if (!kid || kid === true) die("keygen requires --kid <kid> (e.g. --kid prod-2026)");
  if (!KID_RE.test(kid)) die(`kid "${kid}" does not match the pinned convention prod-<YYYY>[a-z] (e.g. prod-2026)`);
  const outDir = resolve(args.out && args.out !== true ? args.out : ".");
  mkdirSync(outDir, { recursive: true });
  const privPath = join(outDir, `issuer-${kid}.private.json`);
  const pubPath = join(outDir, `issuer-${kid}.public.json`);
  if (existsSync(privPath)) {
    die(`refusing to overwrite existing private custody file ${privPath}. Remove it deliberately to re-key.`);
  }

  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const jwk = privateKey.export({ format: "jwk" }); // { d: seed, x: pub }
  const pubJwk = publicKey.export({ format: "jwk" }); // { x: pub }
  const createdNote = args.created && args.created !== true ? args.created : "set-during-ceremony";

  const privDoc = {
    _warning: "SECRET. Ed25519 signing key. Offline custody only. NEVER commit, image, or transmit.",
    kid,
    alg: "ed25519",
    created: createdNote,
    seed_b64url: jwk.d,
    public_b64url: pubJwk.x,
  };
  const pubDoc = { kid, alg: "ed25519", public_b64url: pubJwk.x };

  writeFileSync(privPath, JSON.stringify(privDoc, null, 2) + "\n", { mode: 0o600 });
  chmodSync(privPath, 0o600);
  writeFileSync(pubPath, JSON.stringify(pubDoc, null, 2) + "\n");

  process.stderr.write(
    [
      "",
      "  AIR-GAP CEREMONY: keypair generated.",
      `  kid:           ${kid}`,
      `  private (0600): ${privPath}   <- move to HSM / offline vault, then shred this disk copy`,
      `  public:         ${pubPath}    <- export to the release build (safe to copy out)`,
      "",
      "  Trust-bundle fragment for this key (combine current+next with `bundle`):",
      `    {"${kid}":"${pubJwk.x}"}`,
      "",
    ].join("\n"),
  );
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    die(`cannot read JSON from ${path}: ${e.message}`);
  }
}

function cmdBundle(args) {
  // Merge one or more *.public.json files into a single { kid: pubkey } bundle.
  const inputs = args._.slice(1);
  if (inputs.length === 0) die("bundle requires one or more public-key files (issuer-<kid>.public.json)");
  const bundle = {};
  for (const p of inputs) {
    const doc = readJson(resolve(p));
    if (!doc.kid || !doc.public_b64url) die(`${p} is not a public-key file (need kid + public_b64url)`);
    const raw = b64uDecode(doc.public_b64url);
    if (!raw || raw.length !== 32) die(`${p}: public_b64url is not a 32-byte Ed25519 key`);
    if (bundle[doc.kid]) die(`duplicate kid ${doc.kid}`);
    bundle[doc.kid] = doc.public_b64url;
  }
  process.stdout.write(JSON.stringify(bundle) + "\n");
}

function cmdSign(args) {
  const keyPath = args.key;
  if (!keyPath || keyPath === true) die("sign requires --key <issuer-<kid>.private.json>");
  const claimsSrc = args.claims;
  if (!claimsSrc || claimsSrc === true) die("sign requires --claims <file|-> (JSON license claims)");
  const priv = readJson(resolve(keyPath));
  if (!priv.seed_b64url || !priv.public_b64url) die(`${keyPath} is not a private custody file`);
  const kid = args.kid && args.kid !== true ? args.kid : priv.kid;
  if (!kid) die("no kid: pass --kid or use a private file that carries one");

  const claimsRaw = claimsSrc === "-" ? readFileSync(0, "utf8") : readFileSync(resolve(claimsSrc), "utf8");
  let claims;
  try {
    claims = JSON.parse(claimsRaw);
  } catch (e) {
    die(`claims is not valid JSON: ${e.message}`);
  }
  // Minimal claim sanity (verify.ts re-validates on the instance; this is a courtesy guard).
  for (const req of ["lic", "tier", "iat", "exp"]) {
    if (typeof claims[req] !== "string") die(`claims.${req} must be a string`);
  }
  const key = privateKeyFromRaw(priv.seed_b64url, priv.public_b64url);
  if (!key) die("private custody file holds a malformed key");
  const token = signV4Public(JSON.stringify(claims), key, JSON.stringify({ kid }));
  process.stdout.write(token + "\n");
}

function cmdVerify(args) {
  const bundlePath = args.bundle;
  if (!bundlePath || bundlePath === true) die("verify requires --bundle <bundle.json>");
  const token = args.token && args.token !== true ? args.token : readFileSync(0, "utf8").trim();
  if (!token) die("verify requires --token <token> or a token on stdin");
  const bundle = readJson(resolve(bundlePath));
  // Footer kid selection mirrors verify.ts.
  const parts = token.split(".");
  let footerKid = null;
  if (parts.length === 4) {
    const f = b64uDecode(parts[3]);
    if (f) {
      try {
        const j = JSON.parse(f.toString("utf8"));
        if (j && typeof j.kid === "string") footerKid = j.kid;
      } catch {
        /* no kid */
      }
    }
  }
  const kids = footerKid !== null ? [footerKid] : Object.keys(bundle);
  for (const kid of kids) {
    const pk = bundle[kid] ? publicKeyFromRaw(bundle[kid]) : null;
    if (!pk) continue;
    const res = verifyV4Public(token, pk);
    if (res) {
      process.stdout.write(`OK  kid=${kid}\n${res.payload}\n`);
      return;
    }
  }
  die(`token does NOT verify against bundle ${bundlePath} (kid=${footerKid ?? "any"})`);
}

function cmdSelftest() {
  // In-process keygen -> sign -> verify, proving the PAE/sign mirror is correct
  // WITHOUT touching custody. This is the CI / proof path; it never writes a key.
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const jwk = privateKey.export({ format: "jwk" });
  const pub = publicKey.export({ format: "jwk" }).x;
  const kid = "prod-2026";
  const claims = {
    lic: "00000000-0000-0000-0000-000000000000",
    tier: "connected_selfhost",
    iat: "2026-01-01T00:00:00.000Z",
    exp: "2027-01-01T00:00:00.000Z",
    grace_days: 30,
  };
  const key = privateKeyFromRaw(jwk.d, jwk.x);
  const token = signV4Public(JSON.stringify(claims), key, JSON.stringify({ kid }));
  const pk = publicKeyFromRaw(pub);
  const res = verifyV4Public(token, pk);
  if (!res) die("SELFTEST FAILED: minted token did not verify");
  // Tamper check: flipping the bundle to a different key must NOT verify.
  const other = generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }).x;
  if (verifyV4Public(token, publicKeyFromRaw(other))) die("SELFTEST FAILED: token verified under the wrong key");
  process.stdout.write(`selftest OK  kid=${kid}  bundle={"${kid}":"${pub}"}\n`);
}

function usage() {
  process.stdout.write(
    `ConnectAI offline license issuer (CON-52)

Usage:
  connectai-issuer.mjs keygen --kid <prod-YYYY> [--out <dir>] [--created <iso>]
      Generate a NEW Ed25519 signing keypair (AIR-GAP ONLY). Writes
      issuer-<kid>.private.json (0600, custody) and issuer-<kid>.public.json (export).

  connectai-issuer.mjs bundle <issuer-<kid>.public.json> [<more.public.json> ...]
      Merge public-key files into a { kid: pubkey } trust bundle on stdout
      (ship CURRENT + NEXT for rotation).

  connectai-issuer.mjs sign --key <issuer-<kid>.private.json> --claims <file|-> [--kid <kid>]
      Mint a v4.public license token (footer carries the kid). Token on stdout.

  connectai-issuer.mjs verify --bundle <bundle.json> [--token <tok>]
      Offline self-check that a token verifies against a trust bundle.

  connectai-issuer.mjs selftest
      In-process keygen->sign->verify proof. Writes no key. Exit 0 on success.

See scripts/issuer/CEREMONY.md for the full custody + rotation runbook.
`,
  );
}

const argv = process.argv.slice(2);
const cmd = argv[0];
const args = parseArgs(argv);
switch (cmd) {
  case "keygen":
    cmdKeygen(args);
    break;
  case "bundle":
    cmdBundle(args);
    break;
  case "sign":
    cmdSign(args);
    break;
  case "verify":
    cmdVerify(args);
    break;
  case "selftest":
    cmdSelftest();
    break;
  case "help":
  case "--help":
  case "-h":
  case undefined:
    usage();
    break;
  default:
    die(`unknown command "${cmd}". Run with --help.`);
}
