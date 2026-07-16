import { describe, expect, it } from 'vitest'
import {
  expandTemplate,
  extractExtension,
  extractSite,
  matchRule,
  parseSize,
  resolveDestination,
  sanitizePath,
  sanitizeSegment,
} from '@/lib/rules'
import { DEFAULT_SETTINGS, type DownloadFacts, type Rule, type Settings } from '@/lib/types'

const FIXED_NOW = new Date('2026-03-09T14:05:00')

function facts(over: Partial<DownloadFacts> = {}): DownloadFacts {
  return {
    filename: 'Show.S01E04.mkv',
    extension: 'mkv',
    site: 'example.com',
    url: 'https://example.com/files/Show.S01E04.mkv',
    mime: 'video/x-matroska',
    fileSize: 1024,
    now: FIXED_NOW,
    ...over,
  }
}

function rule(over: Partial<Rule> = {}): Rule {
  return {
    id: 'r1',
    name: 'TV',
    enabled: true,
    conditions: [{ field: 'extension', op: 'equals', value: 'mkv' }],
    destination: 'Media/TV',
    conflictAction: 'uniquify',
    ...over,
  }
}

function settings(rules: Rule[], over: Partial<Settings> = {}): Settings {
  return { ...DEFAULT_SETTINGS, rules, ...over }
}

/* ------------------------------------------------------------------ */

describe('extractExtension', () => {
  it('lowercases and strips the dot', () => {
    expect(extractExtension('A.MKV')).toBe('mkv')
  })
  it('handles multiple dots', () => {
    expect(extractExtension('a.b.c.tar.gz')).toBe('gz')
  })
  it('returns "" for no extension', () => {
    expect(extractExtension('README')).toBe('')
  })
  it('treats dotfiles as having no extension', () => {
    expect(extractExtension('.bashrc')).toBe('')
  })
  it('ignores directory components', () => {
    expect(extractExtension('some.dir/file')).toBe('')
  })
})

describe('extractSite', () => {
  it('strips www', () => {
    expect(extractSite('https://www.example.com/x')).toBe('example.com')
  })
  it('keeps other subdomains', () => {
    expect(extractSite('https://cdn.example.com/x')).toBe('cdn.example.com')
  })
  it('returns "" on garbage', () => {
    expect(extractSite('not a url')).toBe('')
  })
})

/* ------------------------------------------------------------------ *
 * Path safety — the security-critical surface.
 * ------------------------------------------------------------------ */

describe('sanitizeSegment', () => {
  it('neutralises traversal segments', () => {
    expect(sanitizeSegment('..')).toBe('_')
    expect(sanitizeSegment('.')).toBe('_')
  })
  it('replaces illegal characters', () => {
    expect(sanitizeSegment('a<b>c:d"e|f?g*h')).toBe('a_b_c_d_e_f_g_h')
  })
  it('strips control characters', () => {
    expect(sanitizeSegment('a\x00b\x1fc')).toBe('a_b_c')
  })
  it('prefixes Windows reserved names', () => {
    expect(sanitizeSegment('CON')).toBe('_CON')
    expect(sanitizeSegment('lpt1')).toBe('_lpt1')
  })
  it('strips trailing dots and spaces', () => {
    expect(sanitizeSegment('name.  ')).toBe('name')
  })
  it('never returns empty', () => {
    expect(sanitizeSegment('...')).toBe('_')
    expect(sanitizeSegment('   ')).toBe('_')
  })
})

describe('sanitizePath — traversal resistance', () => {
  it('strips ../ escapes', () => {
    expect(sanitizePath('../../../etc/passwd')).toBe('_/_/_/etc/passwd')
  })
  it('strips backslash traversal', () => {
    expect(sanitizePath('..\\..\\Windows\\System32')).toBe('_/_/Windows/System32')
  })
  it('makes absolute paths relative', () => {
    expect(sanitizePath('/etc/passwd')).toBe('etc/passwd')
  })
  it('collapses repeated separators', () => {
    expect(sanitizePath('a//b///c')).toBe('a/b/c')
  })
  it('handles a Windows drive root', () => {
    // "C:" is not a legal segment; the colon is scrubbed.
    expect(sanitizePath('C:\\temp\\x.txt')).toBe('C_/temp/x.txt')
  })
  it('never produces a leading slash', () => {
    expect(sanitizePath('////')).toBe('')
  })
  it('survives a UNC path', () => {
    expect(sanitizePath('\\\\server\\share\\f.txt')).toBe('server/share/f.txt')
  })
})

/* ------------------------------------------------------------------ */

describe('expandTemplate', () => {
  it('expands the documented tokens', () => {
    expect(expandTemplate('{site}/{yyyy}/{mm}/{dd}/{name}', facts())).toBe(
      'example.com/2026/03/09/Show.S01E04.mkv',
    )
  })
  it('expands basename without the extension', () => {
    expect(expandTemplate('{basename}', facts())).toBe('Show.S01E04')
  })
  it('expands {date} and {hh}', () => {
    expect(expandTemplate('{date}-{hh}', facts())).toBe('2026-03-09-14')
  })
  it('leaves unknown tokens verbatim so typos are visible', () => {
    expect(expandTemplate('{nope}/x', facts())).toBe('{nope}/x')
  })
  it('handles a filename with no extension', () => {
    expect(expandTemplate('{basename}|{ext}', facts({ filename: 'README', extension: '' })))
      .toBe('README|')
  })
})

/* ------------------------------------------------------------------ */

describe('parseSize', () => {
  it('parses bare bytes', () => expect(parseSize('1024')).toBe(1024))
  it('parses units case-insensitively', () => {
    expect(parseSize('1KB')).toBe(1024)
    expect(parseSize('1 mb')).toBe(1024 ** 2)
    expect(parseSize('1.5gb')).toBe(1.5 * 1024 ** 3)
  })
  it('returns NaN on garbage', () => expect(parseSize('big')).toBeNaN())
})

describe('matchRule', () => {
  it('matches on extension', () => {
    expect(matchRule(rule(), facts())).toBe(true)
  })
  it('tolerates a leading dot in the operand', () => {
    expect(matchRule(rule({ conditions: [{ field: 'extension', op: 'equals', value: '.mkv' }] }), facts())).toBe(true)
  })
  it('ANDs all conditions', () => {
    const r = rule({
      conditions: [
        { field: 'extension', op: 'equals', value: 'mkv' },
        { field: 'site', op: 'equals', value: 'other.com' },
      ],
    })
    expect(matchRule(r, facts())).toBe(false)
  })
  it('honours negate', () => {
    const r = rule({ conditions: [{ field: 'site', op: 'equals', value: 'other.com', negate: true }] })
    expect(matchRule(r, facts())).toBe(true)
  })
  it('never matches when disabled', () => {
    expect(matchRule(rule({ enabled: false }), facts())).toBe(false)
  })
  it('never matches with zero conditions (half-built rule)', () => {
    expect(matchRule(rule({ conditions: [] }), facts())).toBe(false)
  })
  it('does not throw on a malformed regex', () => {
    const r = rule({ conditions: [{ field: 'filename', op: 'regex', value: '([' }] })
    expect(() => matchRule(r, facts())).not.toThrow()
    expect(matchRule(r, facts())).toBe(false)
  })
  it('matches a regex with flags', () => {
    const r = rule({ conditions: [{ field: 'filename', op: 'regex', value: 's\\d+e\\d+', flags: 'i' }] })
    expect(matchRule(r, facts())).toBe(true)
  })

  describe('fileSize comparisons', () => {
    it('supports >', () => {
      const r = rule({ conditions: [{ field: 'fileSize', op: 'equals', value: '> 500' }] })
      expect(matchRule(r, facts({ fileSize: 1024 }))).toBe(true)
    })
    it('supports <= with units', () => {
      const r = rule({ conditions: [{ field: 'fileSize', op: 'equals', value: '<= 1KB' }] })
      expect(matchRule(r, facts({ fileSize: 1024 }))).toBe(true)
    })
    it('does not match when size is unknown (-1)', () => {
      const r = rule({ conditions: [{ field: 'fileSize', op: 'equals', value: '> 1' }] })
      expect(matchRule(r, facts({ fileSize: -1 }))).toBe(false)
    })
  })
})

/* ------------------------------------------------------------------ */

describe('resolveDestination', () => {
  it('appends the filename to a folder template', () => {
    expect(resolveDestination(settings([rule()]), facts()).path).toBe('Media/TV/Show.S01E04.mkv')
  })

  it('does not double-append when the template already names the file', () => {
    const r = rule({ destination: 'Media/TV/{name}' })
    expect(resolveDestination(settings([r]), facts()).path).toBe('Media/TV/Show.S01E04.mkv')
  })

  it('first matching rule wins', () => {
    const a = rule({ id: 'a', name: 'A', destination: 'First' })
    const b = rule({ id: 'b', name: 'B', destination: 'Second' })
    const res = resolveDestination(settings([a, b]), facts())
    expect(res.rule?.id).toBe('a')
    expect(res.path).toBe('First/Show.S01E04.mkv')
  })

  describe('stopOnMatch:false (pass-through / overridable default)', () => {
    it('is overridden by a later matching rule', () => {
      const a = rule({ id: 'a', destination: 'First', stopOnMatch: false })
      const b = rule({ id: 'b', destination: 'Second' })
      expect(resolveDestination(settings([a, b]), facts()).rule?.id).toBe('b')
    })

    it('still files the download when no later rule matches', () => {
      // The whole point: it is an overridable default, not a dead rule.
      const a = rule({ id: 'a', destination: 'Fallback', stopOnMatch: false })
      const b = rule({ id: 'b', destination: 'Never', conditions: [{ field: 'extension', op: 'equals', value: 'pdf' }] })
      const res = resolveDestination(settings([a, b]), facts())
      expect(res.rule?.id).toBe('a')
      expect(res.path).toBe('Fallback/Show.S01E04.mkv')
    })

    it('the last pass-through wins when several match', () => {
      const a = rule({ id: 'a', destination: 'A', stopOnMatch: false })
      const b = rule({ id: 'b', destination: 'B', stopOnMatch: false })
      expect(resolveDestination(settings([a, b]), facts()).rule?.id).toBe('b')
    })

    it('a real fallback destination does not clobber a pass-through match', () => {
      const a = rule({ id: 'a', destination: 'PassThrough', stopOnMatch: false })
      const s = settings([a], { fallbackDestination: 'Unsorted' })
      expect(resolveDestination(s, facts()).path).toBe('PassThrough/Show.S01E04.mkv')
    })
  })

  it('returns null path when nothing matches and no fallback is set', () => {
    const res = resolveDestination(settings([rule({ conditions: [{ field: 'extension', op: 'equals', value: 'pdf' }] })]), facts())
    expect(res.path).toBeNull()
    expect(res.rule).toBeNull()
  })

  it('uses the fallback destination when no rule matches', () => {
    const s = settings([], { fallbackDestination: 'Unsorted/{yyyy}' })
    const res = resolveDestination(s, facts())
    expect(res.path).toBe('Unsorted/2026/Show.S01E04.mkv')
    expect(res.rule).toBeNull()
  })

  it('is a no-op when the master switch is off', () => {
    const res = resolveDestination(settings([rule()], { enabled: false }), facts())
    expect(res.path).toBeNull()
  })

  it('propagates the rule conflictAction', () => {
    expect(resolveDestination(settings([rule({ conflictAction: 'overwrite' })]), facts()).conflictAction)
      .toBe('overwrite')
  })

  it('skips disabled rules and uses the next match', () => {
    const a = rule({ id: 'a', enabled: false, destination: 'Off' })
    const b = rule({ id: 'b', destination: 'On' })
    expect(resolveDestination(settings([a, b]), facts()).rule?.id).toBe('b')
  })

  /* ---- adversarial ---- */

  it('cannot be escaped by a traversal in the destination template', () => {
    const r = rule({ destination: '../../../../tmp/evil' })
    const path = resolveDestination(settings([r]), facts()).path
    expect(path).not.toContain('..')
    expect(path?.startsWith('/')).toBe(false)
  })

  it('cannot be escaped by a traversal injected via a filename token', () => {
    // The condition must actually match the hostile filename, otherwise this
    // test passes vacuously on a null path and proves nothing.
    const r = rule({
      destination: 'Media/{name}',
      conditions: [{ field: 'filename', op: 'contains', value: 'pwn' }],
    })
    const path = resolveDestination(settings([r]), facts({
      filename: '../../../../etc/cron.d/pwn.sh',
      extension: 'sh',
    })).path
    expect(path).not.toBeNull()
    expect(path).not.toContain('..')
    expect(path!.startsWith('/')).toBe(false)
    // The traversal must be neutralised, and the basename preserved.
    expect(path).toBe('Media/pwn.sh')
  })

  it('cannot be escaped by a traversal injected via the site token', () => {
    // A hostile page cannot really set this, but defence in depth is cheap.
    const r = rule({ destination: 'By-Site/{site}' })
    const path = resolveDestination(settings([r]), facts({ site: '../../..' })).path
    expect(path).not.toContain('..')
  })

  it('produces a usable path when the template is only tokens that expand empty', () => {
    const r = rule({ destination: '{ext}', conditions: [{ field: 'filename', op: 'contains', value: 'README' }] })
    const path = resolveDestination(settings([r]), facts({ filename: 'README', extension: '' })).path
    expect(path).toBe('README')
  })
})
