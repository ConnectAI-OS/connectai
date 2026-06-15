#!/usr/bin/env node
// Entry shim for the `connectai` / `npx @connectai/selfhost` command. Keeps the
// bin tiny and delegates all logic to lib/cli.js so the surface that npm exposes
// is a one-liner. Exit code is propagated from main().
import { main } from '../lib/cli.js'

main(process.argv.slice(2)).then(
  (code) => process.exit(code ?? 0),
  (err) => {
    // Never leak a stack trace as the primary UX; lib/ui.js already printed an
    // actionable message before throwing. Print the message as a backstop.
    console.error(err && err.message ? `\nerror: ${err.message}` : err)
    process.exit(1)
  },
)
