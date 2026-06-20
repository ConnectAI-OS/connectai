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
  // A dependency-free progress spinner. On a TTY it animates a single line and
  // rewrites it on each update; off a TTY (CI, piped logs, tests) it degrades to
  // discrete lines so output stays deterministic and readable. SECURITY: callers
  // pass phase labels only, never secret material.
  spinner(label) {
    const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
    // Animate only on a TTY (frames degrade to plain glyphs when NO_COLOR is set,
    // which is fine); off a TTY, fall through to discrete lines via update().
    const animate = process.stdout.isTTY
    let current = label
    let frame = 0
    let timer = null
    const render = () => {
      frame = (frame + 1) % frames.length
      process.stdout.write(`\r    ${cyan(frames[frame])} ${current}   `)
    }
    if (animate) timer = setInterval(render, 80)
    const stop = () => {
      if (timer) clearInterval(timer)
      timer = null
      if (animate) process.stdout.write('\r\x1b[K')
    }
    return {
      update(text) {
        current = text
        if (!animate) console.log(`    ${cyan('…')} ${text}`)
      },
      succeed(text) {
        stop()
        console.log(`    ${green('✓')} ${text}`)
      },
      fail(text) {
        stop()
        console.error(`    ${red('✗')} ${text}`)
      },
    }
  },
  bold,
  dim,
  cyan,
  green,
  red,
}
