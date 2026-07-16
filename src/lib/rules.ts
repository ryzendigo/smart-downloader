import type {
  Condition,
  ConflictAction,
  DownloadFacts,
  MatchResult,
  Rule,
  Settings,
} from './types'

/* ------------------------------------------------------------------ *
 * Fact extraction
 * ------------------------------------------------------------------ */

/** Extension without the dot, lowercased. "" when the name has none. */
export function extractExtension(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? ''
  const dot = base.lastIndexOf('.')
  // A leading dot means a dotfile (".bashrc"), not an extension.
  if (dot <= 0) return ''
  return base.slice(dot + 1).toLowerCase()
}

/** Host of a URL, stripped of a leading "www.". "" when unparseable. */
export function extractSite(url: string): string {
  try {
    const host = new URL(url).hostname.toLowerCase()
    return host.startsWith('www.') ? host.slice(4) : host
  } catch {
    return ''
  }
}

/* ------------------------------------------------------------------ *
 * Path safety
 * ------------------------------------------------------------------ */

/**
 * Characters Windows forbids in a path segment, plus control chars.
 * chrome.downloads rejects the whole download on an invalid path, so be strict
 * here rather than let the browser drop it on the floor silently.
 */
const ILLEGAL_CHARS = /[<>:"|?*\x00-\x1f]/g

/** Names Windows reserves regardless of extension. */
const RESERVED = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
])

/**
 * Sanitise a single path segment. Never returns a traversal or an empty string.
 */
export function sanitizeSegment(segment: string): string {
  let s = segment.replace(ILLEGAL_CHARS, '_')

  // "." and ".." must never survive as segments. That is the traversal escape.
  if (s === '.' || s === '..') return '_'

  // Windows strips trailing dots/spaces; do it ourselves so the path we predict
  // in the preview matches what actually lands on disk.
  s = s.replace(/[. ]+$/, '')

  if (RESERVED.has(s.toLowerCase())) s = `_${s}`

  return s.length > 0 ? s : '_'
}

/**
 * Turn an arbitrary template result into a path that is safe to hand to
 * chrome.downloads: relative, forward-slashed, no traversal, no absolute root.
 */
export function sanitizePath(path: string): string {
  const segments = path
    .split(/[\\/]+/)
    .filter((s) => s.length > 0)
    .map(sanitizeSegment)
    // Drop segments that sanitised down to nothing meaningful.
    .filter((s) => s !== '')

  return segments.join('/')
}

/* ------------------------------------------------------------------ *
 * Template expansion
 * ------------------------------------------------------------------ */

const pad = (n: number): string => String(n).padStart(2, '0')

/**
 * Expand {tokens} in a destination template.
 * Unknown tokens are left verbatim so a typo is visible rather than silently empty.
 */
export function expandTemplate(template: string, facts: DownloadFacts): string {
  const base = facts.filename.split(/[\\/]/).pop() ?? facts.filename
  const ext = facts.extension
  const basename = ext && base.toLowerCase().endsWith(`.${ext}`)
    ? base.slice(0, -(ext.length + 1))
    : base

  const d = facts.now
  const tokens: Record<string, string> = {
    ext,
    name: base,
    basename,
    site: facts.site,
    host: facts.site,
    yyyy: String(d.getFullYear()),
    mm: pad(d.getMonth() + 1),
    dd: pad(d.getDate()),
    hh: pad(d.getHours()),
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
  }

  return template.replace(/\{(\w+)\}/g, (whole, key: string) => {
    const v = tokens[key]
    return v === undefined ? whole : v
  })
}

/* ------------------------------------------------------------------ *
 * Condition matching
 * ------------------------------------------------------------------ */

function factValue(field: Condition['field'], facts: DownloadFacts): string {
  switch (field) {
    case 'extension': return facts.extension
    case 'filename': return facts.filename
    case 'site': return facts.site
    case 'url': return facts.url
    case 'mime': return facts.mime
    case 'fileSize': return String(facts.fileSize)
  }
}

/** Parse "500MB" / "1.5 gb" / "1024" into bytes. NaN when unparseable. */
export function parseSize(input: string): number {
  const m = /^\s*([\d.]+)\s*(b|kb|mb|gb|tb)?\s*$/i.exec(input)
  if (!m) return NaN
  const n = Number.parseFloat(m[1]!)
  if (Number.isNaN(n)) return NaN
  const unit = (m[2] ?? 'b').toLowerCase()
  const mult: Record<string, number> = {
    b: 1,
    kb: 1024,
    mb: 1024 ** 2,
    gb: 1024 ** 3,
    tb: 1024 ** 4,
  }
  return n * (mult[unit] ?? 1)
}

function compare(cond: Condition, actual: string): boolean {
  // fileSize is numeric: support >, <, >=, <= prefixes on the operand.
  if (cond.field === 'fileSize') {
    const m = /^\s*(>=|<=|>|<|=)?\s*(.+)$/.exec(cond.value)
    if (!m) return false
    const bytes = parseSize(m[2]!)
    if (Number.isNaN(bytes)) return false
    const size = Number(actual)
    // Size is unknown at filename-determination time for many downloads.
    if (size < 0 || Number.isNaN(size)) return false
    switch (m[1]) {
      case '>': return size > bytes
      case '<': return size < bytes
      case '>=': return size >= bytes
      case '<=': return size <= bytes
      default: return size === bytes
    }
  }

  if (cond.op === 'regex') {
    try {
      return new RegExp(cond.value, cond.flags ?? 'i').test(actual)
    } catch {
      // A malformed regex must not throw the whole download away.
      return false
    }
  }

  const a = actual.toLowerCase()
  const b = cond.value.toLowerCase().replace(/^\./, '') // tolerate ".mkv"

  switch (cond.op) {
    case 'equals': return a === b
    case 'contains': return a.includes(b)
    case 'startsWith': return a.startsWith(b)
    case 'endsWith': return a.endsWith(b)
  }
}

export function matchCondition(cond: Condition, facts: DownloadFacts): boolean {
  const result = compare(cond, factValue(cond.field, facts))
  return cond.negate ? !result : result
}

/** A rule with no conditions matches nothing. It is almost certainly half-built. */
export function matchRule(rule: Rule, facts: DownloadFacts): boolean {
  if (!rule.enabled) return false
  if (rule.conditions.length === 0) return false
  return rule.conditions.every((c) => matchCondition(c, facts))
}

/* ------------------------------------------------------------------ *
 * Engine entry point
 * ------------------------------------------------------------------ */

const DEFAULT_CONFLICT: ConflictAction = 'uniquify'

/**
 * Tokens that emit a filename. If a template contains one of these, the author
 * has named the file explicitly and we must NOT append the filename again.
 *
 * This is deliberately driven off the *template*, not the expanded string.
 * An earlier version sniffed the expanded path for a trailing ".ext". That
 * broke "Audio/{site}" for every dotted host: "Audio/example.com" looks
 * exactly like a file with a ".com" extension, so the real filename was dropped
 * and the download was saved AS "example.com". The template always knows.
 */
const NAMING_TOKENS = /\{(name|basename)\}/i

/** Expand + sanitise a destination template, appending the filename if needed. */
function buildPath(template: string, facts: DownloadFacts): string {
  const dir = sanitizePath(expandTemplate(template, facts))
  if (NAMING_TOKENS.test(template)) {
    // "Media/TV/{basename}" names the file but loses the extension, so restore it.
    if (/\{basename\}/i.test(template) && facts.extension) {
      return `${dir}.${facts.extension}`
    }
    return dir
  }
  const file = sanitizeSegment(facts.filename.split(/[\\/]/).pop() ?? facts.filename)
  return dir ? `${dir}/${file}` : file
}

/**
 * Resolve the destination for a download. Rules are evaluated in array order;
 * first match wins unless stopOnMatch is explicitly false.
 */
export function resolveDestination(
  settings: Settings,
  facts: DownloadFacts,
): MatchResult {
  if (!settings.enabled) {
    return { rule: null, path: null, conflictAction: DEFAULT_CONFLICT }
  }

  // A pass-through match (stopOnMatch:false) is remembered but does not end the
  // scan: it acts as a default that a later, more specific rule may override.
  let passThrough: MatchResult | null = null

  for (const rule of settings.rules) {
    if (!matchRule(rule, facts)) continue

    const path = buildPath(rule.destination, facts)
    if (path === '') continue // degenerate template, fall through to next rule

    const hit: MatchResult = {
      rule,
      path,
      conflictAction: rule.conflictAction ?? DEFAULT_CONFLICT,
    }

    if (rule.stopOnMatch === false) {
      passThrough = hit
      continue
    }
    return hit
  }

  // No rule claimed the download outright, so honour the last pass-through match.
  if (passThrough) return passThrough

  if (settings.fallbackDestination.trim() !== '') {
    const expanded = expandTemplate(settings.fallbackDestination, facts)
    const dir = sanitizePath(expanded)
    const path = dir
      ? `${dir}/${sanitizeSegment(facts.filename)}`
      : sanitizeSegment(facts.filename)
    return { rule: null, path, conflictAction: DEFAULT_CONFLICT }
  }

  return { rule: null, path: null, conflictAction: DEFAULT_CONFLICT }
}
