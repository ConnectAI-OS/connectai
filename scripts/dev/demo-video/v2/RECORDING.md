# CON-89 V2 self-host demo — recording harness (genuine OS-level capture)

Status 2026-06-13 (DXEngineer): pipeline + all surfaces PROVEN with real footage. Sample clips in
`out/`. Remaining = the full choreographed 5-beat shoot + edit (see "Remaining" at bottom).

## Why this is a genuine recording (not a v1-style reconstruction)
Real apps on a real X server captured at the OS level by ffmpeg `x11grab` (the static binary at
`node_modules/ffmpeg-static/ffmpeg`). No HTML player, no replay. The browser shows the real
self-host console UI hitting the real API; the terminal runs real commands.

## Proven capabilities (this session)
- **Capture**: `ffmpeg -f x11grab -framerate 30 -video_size 1920x1080 -i <DISPLAY>+<x>,<y> -t N
  -pix_fmt yuv420p -movflags +faststart out.mp4`. Verified -> valid h264 1080p mp4.
- **Browser surface**: `google-chrome --start-fullscreen --window-size=1920,1080 <url>` renders
  cleanly on a nested `Xephyr :2 -screen 1920x1080` (clean canvas, no desktop clutter).
- **Terminal surface**: gnome-terminal does NOT render on the nested `:2` (no session portal/bus),
  and there is no other terminal emulator + no passwordless sudo to install one. SOLUTION: run the
  terminal beats on the REAL display `:1` (gnome-terminal works there) and x11grab a fixed
  1920x1080 region at `+0,0` (the maximized terminal covers that region). Verified -> real footage
  of `git log` (#296 merge) + live `docker compose ps` (all services healthy). See
  `out/beat-terminal-real-display1.mp4`.

## Recording plan (5 beats, silent, ~1920x1080, board adds VO later)
Pre: stand up a FRESH self-host stack in demo mode, seeded with connectors DISCONNECTED.
  - Rebuild api image off `main` (has #296 demo-connect): `bash scripts/selfhost/build-images.sh`
    (or `docker compose -f docker-compose.selfhost.yml build api`).
  - Env for the stack: `COBRAIN_DEMO_CONNECT_MOCK=1` (mock connect, all 10 connectors flip green via
    the real UI without real creds) + raw egress ENABLED (so Claude Code's Sonnet composes from
    passages in the finale) + Ollama present for embeddings (mxbai 1024-dim).
  - Seed: `COBRAIN_DEMO_CONNECT_MOCK=1 COBRAIN_INFERENCE_PROVIDER=ollama npm run demo:seed`
    (loads corpus + brain Connections; leaves ProviderConnections absent -> connectors disconnected).
  - DO NOT clobber the blessed gateway DB; use the standard selfhost DB volume for the demo stack
    (bring the blessed stack down for the shoot, restore after).

1. **Compose up** (terminal, :1): real `docker compose -f docker-compose.selfhost.yml up -d` ->
   services healthy + `demo:check`.
2. **Launch UI** (browser, :2): open the self-host console (`http://localhost:5273`).
3. **Connect each connector** (browser, :2): walk the real Connections UI; connect all 10 (demo-connect
   mock makes each flip READY/green). NEVER show the `COBRAIN_DEMO_CONNECT_MOCK` flag on camera.
   Drive via Playwright on `DISPLAY=:2` with deliberate pacing (slowMo) for marketing feel.
4. **Brain is live** (browser, :2): show retrieval/answers over the connected sources.
5. **Finale = Claude Code** (terminal, :1): `claude -p --model sonnet --mcp-config <.mcp.json: http
   connectai /mcp + Bearer ${CONNECTAI_PAT}>` asks corpus questions; Sonnet returns grounded + cited
   answers on screen. (PROVEN in de-risk: Claude Code calls the MCP tools and pulls the real corpus.)

Edit: concat the beat mp4s (ffmpeg concat demuxer), normalize to 1920x1080@30, faststart. Upload mp4
(+ source beats) to CON-89, post a shotlist comment, loop in DocsEngineer for quickstart copy.

## Remaining (the actual shoot)
The above is proven at the component level. The full run = build+up the demo stack, seed disconnected,
choreograph + capture the 5 beats (beat 3 needs the Playwright connect choreography for 10 connectors),
edit, upload. Tracked on CON-89 (DXEngineer).
