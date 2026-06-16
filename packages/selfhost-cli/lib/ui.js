// Tiny, dependency-free console UI. ANSI colors degrade to plain text when stdout
// is not a TTY or NO_COLOR is set. SECURITY: this module never prints a secret
// value; callers pass labels/lengths, never the secret material itself.
const useColor = process.stdout.isTTY && !process.env.NO_COLOR

const paint = (code, s) => (useColor ? `[${code}m${s}[0m` : s)
const bold = (s) => paint('1', s)
const dim = (s) => paint('2', s)
const green = (s) => paint('32', s)
const yellow = (s) => paint('33', s)
const red = (s) => paint('31', s)
const cyan = (s) => paint('36', s)

export const ui = {
  banner() {
    console.log(bold(cyan('\nConnectAI self-host')) + dim('  (@connectai/selfhost)'))
  },
  step(msg) {
    console.log(`\n${cyan('==>')} ${bold(msg)}`)
  },
  info(msg) {
    console.log(`    ${msg}`)
  },
  detail(msg) {
    console.log(dim(`    ${msg}`))
  },
  ok(msg) {
    console.log(`    ${green('✓')} ${msg}`)
  },
  warn(msg) {
    console.warn(`    ${yellow('warning:')} ${msg}`)
  },
  error(msg) {
    console.error(`\n${red('error:')} ${msg}`)
  },
  raw(msg) {
    console.log(msg)
  },
  bold,
  dim,
  cyan,
  green,
}
