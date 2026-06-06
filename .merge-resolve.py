#!/usr/bin/env python3
"""Union-resolve additive connector merge conflicts.

Per conflict we pick ONE of three resolutions:

  1. INLINE TOKEN UNION. ours and theirs have the same number of lines and each
     corresponding line is identical except for embedded provider tokens
     (ALL-CAPS identifiers, optionally quoted, like CALENDLY / "LINEAR" /
     ZOOM_USER). We rebuild each line from ours, inserting theirs' unique
     tokens right after the last common token. Handles the inline-enum-string
     case (`"A" | "B" | "CALENDLY"` vs `... | "LINEAR"`) and avoids emitting
     two copies of an otherwise-identical declaration line.

  2. LIST ELEMENT UNION. ours and theirs share a common run of leading lines
     and differ only by trailing/extra element lines (the multi-line enum /
     JSON-array case). We keep all ours lines, fix the trailing comma on the
     last shared element if needed, then append theirs' unique element lines.

  3. BLOCK ADDITIVE (default). Keep BOTH sides verbatim (imports, switch
     cases, type aliases, upsert blocks, whole test blocks).

After resolution there must be no conflict markers. Generated artifacts
(openapi.json, web api-client/api-types) are regenerated from source after all
merges, so even a slightly ugly-but-valid resolution there is fine; the
inline-union path keeps them valid anyway.
"""
import sys, re

TOKEN_RE = re.compile(r'"?[A-Z][A-Z0-9_]+"?')

def split_conflicts(text):
    lines = text.split('\n')
    segs, buf, i = [], [], 0
    while i < len(lines):
        line = lines[i]
        if line.startswith('<<<<<<<'):
            if buf: segs.append(('text', buf)); buf = []
            ours, i = [], i + 1
            while i < len(lines) and not lines[i].startswith('======='):
                ours.append(lines[i]); i += 1
            i += 1
            theirs = []
            while i < len(lines) and not lines[i].startswith('>>>>>>>'):
                theirs.append(lines[i]); i += 1
            i += 1
            segs.append(('conflict', ours, theirs))
        else:
            buf.append(line); i += 1
    if buf: segs.append(('text', buf))
    return segs

def line_skeleton(line):
    """Replace provider tokens with a placeholder to test structural equality."""
    return TOKEN_RE.sub('\0', line)

def inline_union_line(our_line, their_line):
    """Both lines are structurally identical modulo provider tokens. Merge the
    two token sequences via LCS so each of theirs' unique tokens is inserted at
    the correct position (next to its surrounding common tokens), not blindly
    at the end. This handles lines with MULTIPLE distinct enum groups.

    Returns our_line unchanged if there is nothing new. Returns None when this
    is NOT a genuine inline-union (e.g. a bare single-token line like a Prisma
    enum value `CALENDLY`, which must be unioned as separate LINES, not joined
    on one line with an invented separator)."""
    our_m = list(TOKEN_RE.finditer(our_line))
    their_m = list(TOKEN_RE.finditer(their_line))
    # An inline union requires at least one side to contain 2+ tokens on the
    # line so we can read the real in-line separator. If BOTH sides have a
    # single token, this is a per-line list element, not an inline union.
    if len(our_m) <= 1 and len(their_m) <= 1:
        return None
    our_tokens = [m.group(0) for m in our_m]
    their_tokens = [m.group(0) for m in their_m]
    our_keys = [t.strip('"') for t in our_tokens]
    their_keys = [t.strip('"') for t in their_tokens]
    # LCS over token keys
    n, mm = len(our_keys), len(their_keys)
    dp = [[0]*(mm+1) for _ in range(n+1)]
    for a in range(n-1, -1, -1):
        for b in range(mm-1, -1, -1):
            if our_keys[a] == their_keys[b]:
                dp[a][b] = dp[a+1][b+1] + 1
            else:
                dp[a][b] = max(dp[a+1][b], dp[a][b+1])
    # Build merged token sequence; record which entries are "new from theirs"
    merged = []  # list of (key, source) source in {'common','theirs'}
    a = b = 0
    while a < n and b < mm:
        if our_keys[a] == their_keys[b]:
            merged.append((a, 'our')); a += 1; b += 1
        elif dp[a+1][b] >= dp[a][b+1]:
            merged.append((a, 'our')); a += 1   # token only in ours -> keep
        else:
            merged.append((b, 'their')); b += 1  # token only in theirs -> insert
    while a < n:
        merged.append((a, 'our')); a += 1
    while b < mm:
        merged.append((b, 'their')); b += 1
    # If nothing new from theirs, return ours unchanged.
    if not any(src == 'their' for _, src in merged):
        return our_line
    # Reconstruct line: walk our_line, emitting our tokens in place; when a
    # 'their' token must appear, insert it right before the next 'our' token
    # (or at the end) using the separator that precedes that next our token.
    # Simpler robust approach: rebuild the whole token region. We assume the
    # text before the first token (prefix), between consecutive OUR tokens
    # (separators), and after the last OUR token (suffix) are stable.
    prefix = our_line[:our_m[0].start()] if our_m else our_line
    suffix = our_line[our_m[-1].end():] if our_m else ''
    # default separator: the one most common between our tokens, else from theirs
    seps = [our_line[our_m[i].end():our_m[i+1].start()] for i in range(len(our_m)-1)]
    if not seps:
        seps = [their_line[their_m[i].end():their_m[i+1].start()] for i in range(len(their_m)-1)]
    default_sep = seps[0] if seps else ' | '
    # Emit
    out_tokens = []
    for idx, src in merged:
        out_tokens.append(our_tokens[idx] if src == 'our' else their_tokens[idx])
    # Rebuild using our original separators where positions align with our
    # tokens; for inserted theirs tokens use default_sep.
    result = prefix + out_tokens[0]
    # Track our-token sep index
    our_emitted = 1 if merged[0][1] == 'our' else 0
    for k in range(1, len(out_tokens)):
        src = merged[k][1]
        if src == 'our' and our_emitted - 1 < len(seps) and our_emitted >= 1:
            sep = seps[our_emitted - 1] if our_emitted - 1 < len(seps) else default_sep
            our_emitted += 1
        else:
            sep = default_sep
            if src == 'our':
                our_emitted += 1
        result += sep + out_tokens[k]
    result += suffix
    return result

def is_comment(line):
    s = line.strip()
    return s.startswith('//') or s.startswith('#') or s.startswith('*')

def try_inline_union(ours, theirs):
    if len(ours) != len(theirs):
        return None
    out = []
    any_diff = False
    for o, t in zip(ours, theirs):
        if o == t:
            out.append(o); continue
        if line_skeleton(o) == line_skeleton(t):
            merged = inline_union_line(o, t)
            if merged is None:
                # Bare single-token line (e.g. Prisma enum value). Not an
                # inline union; defer to list-union / block strategies.
                return None
            if merged == o:
                # Same skeleton but no new tokens => the real difference is in
                # non-token text (e.g. `calendly.key` vs `linear.key`). This is
                # not an inline-token union; defer to another strategy.
                return None
            out.append(merged); any_diff = True; continue
        # Differing skeleton: only tolerated when BOTH are comments (keep ours'
        # comment). Anything else means this is not a clean inline-union.
        if is_comment(o) and is_comment(t):
            out.append(o); any_diff = True; continue
        return None
    return out if any_diff else list(ours)

def strip_tc(s):
    return s.rstrip().rstrip(',').strip()

def try_list_union(ours, theirs):
    ours_keys = [strip_tc(l) for l in ours]
    theirs_keys = [strip_tc(l) for l in theirs]
    ours_set = set(k for k in ours_keys if k)
    extra = [l for l, k in zip(theirs, theirs_keys) if k and k not in ours_set]
    if not extra:
        return None
    # theirs minus extra (by key) must equal ours' keys (same shared run)
    theirs_shared = [k for k in theirs_keys if k and k in ours_set]
    ours_keys_nonempty = [k for k in ours_keys if k]
    if theirs_shared != ours_keys_nonempty:
        return None
    # require the extra lines look like list elements (quoted token or bare cap
    # token, optionally comma) so we don't misfire on code blocks.
    elem_re = re.compile(r'^\s*("?[A-Z][A-Z0-9_]+"?)\s*,?\s*$')
    if not all(elem_re.match(l) for l in extra):
        return None
    result = list(ours)
    # find last non-empty line, ensure trailing comma before appending elems
    last_idx = max(i for i, l in enumerate(result) if l.strip())
    if not result[last_idx].rstrip().endswith(','):
        s = result[last_idx].strip()
        if not s.endswith(('{', '[', '(')):
            result[last_idx] = result[last_idx].rstrip() + ','
    result.extend(extra)
    return result

ARR_RE = re.compile(r'^(?P<pre>.*?\[)(?P<body>[^\[\]]*)(?P<post>\].*)$')

def try_array_literal_union(ours, theirs):
    """Single-line `<pre>[a, b, c]<post>` on both sides with identical pre/post;
    union the comma-separated elements preserving order (ours then theirs'
    new ones). Handles e.g. `connectorTypes: [..., calendly.key]` vs
    `[..., linear.key]`."""
    if len(ours) != 1 or len(theirs) != 1:
        return None
    mo, mt = ARR_RE.match(ours[0]), ARR_RE.match(theirs[0])
    if not mo or not mt:
        return None
    if mo.group('pre') != mt.group('pre') or mo.group('post') != mt.group('post'):
        return None
    o_elems = [e.strip() for e in mo.group('body').split(',') if e.strip()]
    t_elems = [e.strip() for e in mt.group('body').split(',') if e.strip()]
    seen = set(o_elems)
    merged = o_elems + [e for e in t_elems if e not in seen]
    return [mo.group('pre') + ', '.join(merged) + mo.group('post')]

def is_pure_addition(ours, theirs):
    """True when ours and theirs share NO overlapping declaration lines, i.e.
    each side is an independent additive block (imports, switch cases, type
    aliases, whole upsert/test blocks). We approximate: the set of non-blank,
    non-comment lines on each side is disjoint, OR one side's non-blank lines
    are a strict superset built only by appending. We keep this conservative:
    require that no non-blank/non-comment line appears (by stripped content) on
    BOTH sides (which would signal a line that needs token-union, not dup)."""
    def keylines(xs):
        return [l.strip() for l in xs if l.strip() and not is_comment(l)]
    ok = set(keylines(ours)); tk = set(keylines(theirs))
    if not ok or not tk:
        return True  # one side empty -> safe to keep both
    return ok.isdisjoint(tk)

def resolve_conflict(ours, theirs):
    r = try_inline_union(ours, theirs)
    if r is not None:
        return r
    r = try_array_literal_union(ours, theirs)
    if r is not None:
        return r
    r = try_list_union(ours, theirs)
    if r is not None:
        return r
    if is_pure_addition(ours, theirs):
        return list(ours) + list(theirs)  # block-additive: safe keep-both
    # Mixed / uncertain: leave the conflict markers so a human resolves it.
    return ['<<<<<<< HEAD'] + list(ours) + ['======='] + list(theirs) + ['>>>>>>> THEIRS']

def main():
    path = sys.argv[1]
    with open(path) as f:
        text = f.read()
    if '<<<<<<<' not in text:
        return
    out = []
    for seg in split_conflicts(text):
        if seg[0] == 'text':
            out.extend(seg[1])
        else:
            out.extend(resolve_conflict(seg[1], seg[2]))
    with open(path, 'w') as f:
        f.write('\n'.join(out))

if __name__ == '__main__':
    main()
