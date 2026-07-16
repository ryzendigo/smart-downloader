import { describe, expect, it } from 'vitest'
import { resolveDestination } from '@/lib/rules'
import { STARTER_RULES } from '@/lib/presets'
import { DEFAULT_SETTINGS, type DownloadFacts } from '@/lib/types'

const NOW = new Date('2026-03-09T14:05:00')

function facts(over: Partial<DownloadFacts>): DownloadFacts {
  return {
    filename: 'x.bin',
    extension: 'bin',
    site: 'example.com',
    url: 'https://example.com/x.bin',
    mime: '',
    fileSize: 1,
    now: NOW,
    ...over,
  }
}

const settings = { ...DEFAULT_SETTINGS, rules: STARTER_RULES }

describe('starter rules', () => {
  it('every preset has a unique id', () => {
    const ids = STARTER_RULES.map((r) => r.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('every preset regex compiles', () => {
    for (const r of STARTER_RULES) {
      for (const c of r.conditions) {
        if (c.op === 'regex') {
          expect(() => new RegExp(c.value, c.flags ?? 'i'), `rule ${r.name}`).not.toThrow()
        }
      }
    }
  })

  it.each([
    ['image', { filename: 'cat.jpg', extension: 'jpg', mime: 'image/jpeg' }, 'Images/2026-03/cat.jpg'],
    ['video', { filename: 'clip.mp4', extension: 'mp4', mime: 'video/mp4' }, 'Video/example.com/clip.mp4'],
    ['audio', { filename: 'song.mp3', extension: 'mp3', mime: 'audio/mpeg' }, 'Audio/example.com/song.mp3'],
    ['pdf', { filename: 'invoice.pdf', extension: 'pdf', mime: 'application/pdf' }, 'Documents/2026/invoice.pdf'],
    ['archive', { filename: 'pack.zip', extension: 'zip', mime: 'application/zip' }, 'Archives/pack.zip'],
    ['installer', { filename: 'app.dmg', extension: 'dmg', mime: 'application/octet-stream' }, 'Installers/app.dmg'],
  ])('files a %s correctly', (_label, f, expected) => {
    expect(resolveDestination(settings, facts(f)).path).toBe(expected)
  })

  it('leaves an unmatched file to the browser', () => {
    expect(resolveDestination(settings, facts({ filename: 'weird.xyz', extension: 'xyz' })).path).toBeNull()
  })

  it('the TV preset ships disabled so it cannot surprise anyone', () => {
    const tv = STARTER_RULES.find((r) => r.id === 'preset-tv')
    expect(tv?.enabled).toBe(false)
  })

  it('image rule beats the document rule for a mime/ext conflict', () => {
    // A .pdf served as image/jpeg is pathological but must not crash or double-file.
    const p = resolveDestination(settings, facts({ filename: 'a.pdf', extension: 'pdf', mime: 'image/jpeg' })).path
    expect(p).toBe('Images/2026-03/a.pdf')
  })
})
