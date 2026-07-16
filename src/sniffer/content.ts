import type { SniffedItem } from '@/lib/types'

/**
 * On-demand page sniffer.
 *
 * Injected by SnifferPanel via chrome.scripting.executeScript under activeTab.
 * NOT listed in the manifest, so the extension holds no standing read access to
 * any site.
 *
 * CRITICAL CONSTRAINT: `sniffInPage` is passed to executeScript as `func`, which
 * serialises it to a string and re-parses it inside the page. It therefore may
 * not reference *anything* from module scope: no imports, no top-level consts,
 * no helpers defined outside its own body. Everything it needs is declared
 * inside it, which is why this one function is long rather than decomposed.
 * (`import type` above is erased at compile time, so it costs nothing at runtime.)
 *
 * The trailing call at the bottom of the file supports the `files:` injection
 * form as well, where the last expression becomes `InjectionResult.result`.
 */
export const sniffInPage = (): SniffedItem[] => {
  const MAX_ITEMS = 500

  const KIND_BY_EXT: Record<string, SniffedItem['kind']> = {
    // images
    jpg: 'image', jpeg: 'image', png: 'image', gif: 'image', webp: 'image',
    svg: 'image', bmp: 'image', ico: 'image', avif: 'image', tiff: 'image',
    tif: 'image', heic: 'image', jfif: 'image',
    // video
    mp4: 'video', mkv: 'video', webm: 'video', mov: 'video', avi: 'video',
    wmv: 'video', flv: 'video', m4v: 'video', mpg: 'video', mpeg: 'video',
    ts: 'video', m2ts: 'video', ogv: 'video',
    // audio
    mp3: 'audio', flac: 'audio', wav: 'audio', ogg: 'audio', oga: 'audio',
    m4a: 'audio', aac: 'audio', opus: 'audio', wma: 'audio', aiff: 'audio',
    // documents
    pdf: 'document', epub: 'document', mobi: 'document', azw3: 'document',
    doc: 'document', docx: 'document', xls: 'document', xlsx: 'document',
    ppt: 'document', pptx: 'document', odt: 'document', ods: 'document',
    odp: 'document', rtf: 'document', txt: 'document', csv: 'document',
    tsv: 'document', json: 'document', xml: 'document', md: 'document',
    // archives & disk images
    zip: 'archive', rar: 'archive', '7z': 'archive', tar: 'archive',
    gz: 'archive', tgz: 'archive', bz2: 'archive', xz: 'archive',
    zst: 'archive', iso: 'archive', dmg: 'archive', exe: 'archive',
    msi: 'archive', deb: 'archive', rpm: 'archive', apk: 'archive',
    appimage: 'archive', pkg: 'archive', cab: 'archive',
  }

  /** Extensions worth surfacing from a bare <a href>. */
  const LINK_EXTS = new Set(Object.keys(KIND_BY_EXT))

  /**
   * Absolutise against the page URL. Returns null for anything the background
   * cannot re-fetch: data:/blob: URLs are tied to this document's lifetime and
   * would 404 (or worse, silently fail) once handed to chrome.downloads.
   */
  const absolutise = (raw: string | null | undefined): string | null => {
    if (raw === null || raw === undefined) return null
    const trimmed = raw.trim()
    if (trimmed === '') return null

    try {
      const u = new URL(trimmed, location.href)
      if (u.protocol === 'data:' || u.protocol === 'blob:') return null
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
      return u.href
    } catch {
      return null
    }
  }

  /** Lowercase extension from a URL's path, query and fragment already gone. */
  const extOf = (url: string): string => {
    try {
      const path = new URL(url).pathname
      const base = path.split('/').pop() ?? ''
      const dot = base.lastIndexOf('.')
      if (dot <= 0) return ''
      return base.slice(dot + 1).toLowerCase()
    } catch {
      return ''
    }
  }

  let generated = 0

  /**
   * A human-sensible filename from the URL path. Query strings are stripped:
   * they are cache-busters far more often than they are names. Pages that route
   * downloads through a query param (?file=x.zip) still get a usable fallback,
   * and the background's rules engine re-derives the real name from the response
   * headers at determine-filename time anyway.
   */
  const filenameOf = (url: string, kind: SniffedItem['kind']): string => {
    try {
      const path = new URL(url).pathname
      const last = path.split('/').filter((s) => s !== '').pop() ?? ''
      if (last !== '') {
        // Percent-escapes are common in CDN paths; show the readable form.
        try {
          const decoded = decodeURIComponent(last)
          if (decoded.trim() !== '') return decoded
        } catch {
          // Malformed escape sequence. The raw segment beats nothing.
          return last
        }
      }
    } catch {
      // fall through
    }
    generated += 1
    return `${kind}-${String(generated).padStart(3, '0')}`
  }

  const items: SniffedItem[] = []
  const seen = new Set<string>()

  /** Dedupes by URL and enforces the cap. Returns false once full. */
  const push = (
    url: string | null,
    kind: SniffedItem['kind'],
    origin: string,
    bytes = -1,
  ): boolean => {
    if (items.length >= MAX_ITEMS) return false
    if (url === null) return true
    if (seen.has(url)) return true
    seen.add(url)
    items.push({ url, filename: filenameOf(url, kind), kind, bytes, origin })
    return true
  }

  /**
   * Pull every candidate URL out of a srcset. Take all of them rather than
   * guessing the "best" one: the user picks in the panel, and a 2x variant is
   * often exactly what they came for.
   */
  const srcsetUrls = (srcset: string): string[] =>
    srcset
      .split(',')
      .map((part) => part.trim().split(/\s+/)[0] ?? '')
      .filter((u) => u !== '')

  // --- <img> -------------------------------------------------------
  for (const img of Array.from(document.querySelectorAll('img'))) {
    // currentSrc reflects what the browser picked for this viewport, and
    // getAttribute('src') is what the author wrote. Both are worth having.
    if (!push(absolutise(img.currentSrc || img.getAttribute('src')), 'image', 'img')) break

    const srcset = img.getAttribute('srcset')
    if (srcset !== null) {
      for (const u of srcsetUrls(srcset)) {
        if (!push(absolutise(u), 'image', 'img')) break
      }
    }
  }

  // --- <picture><source> -------------------------------------------
  for (const source of Array.from(document.querySelectorAll('picture source'))) {
    const srcset = source.getAttribute('srcset')
    if (srcset === null) continue
    for (const u of srcsetUrls(srcset)) {
      if (!push(absolutise(u), 'image', 'img')) break
    }
  }

  // --- <video> / <audio> -------------------------------------------
  const mediaKind = (el: Element): SniffedItem['kind'] =>
    el.tagName.toLowerCase() === 'audio' ? 'audio' : 'video'

  for (const media of Array.from(document.querySelectorAll('video, audio'))) {
    const kind = mediaKind(media)
    const origin = kind === 'audio' ? 'audio' : 'video'

    // A blob: src means MSE streaming, so absolutise() drops it. Correctly so:
    // the real segments are never exposed as a single fetchable URL.
    push(absolutise(media.getAttribute('src')), kind, origin)

    // <source> children are the fallback chain. The type attr does not always
    // agree with the extension, so classify by extension and fall back to the tag.
    for (const source of Array.from(media.querySelectorAll('source'))) {
      const url = absolutise(source.getAttribute('src'))
      if (url === null) continue
      const byExt = KIND_BY_EXT[extOf(url)]
      push(url, byExt ?? kind, origin)
    }

    // Poster images are usually the only clean still of the video.
    if (media instanceof HTMLVideoElement) {
      push(absolutise(media.getAttribute('poster')), 'image', 'video')
    }
  }

  // --- <a href> ----------------------------------------------------
  for (const a of Array.from(document.querySelectorAll('a[href]'))) {
    const url = absolutise(a.getAttribute('href'))
    if (url === null) continue

    const ext = extOf(url)

    // The download attribute is an explicit authorial signal. Honour it even
    // when the extension is unknown or absent (generated/streamed files).
    const hasDownloadAttr = a.hasAttribute('download')
    if (!hasDownloadAttr && !LINK_EXTS.has(ext)) continue

    push(url, KIND_BY_EXT[ext] ?? 'other', 'link')
  }

  // --- CSS background-image ----------------------------------------
  // Computed style is the only way to catch these, and it forces layout, so cap
  // the element count: on a 10k-node page this would otherwise stall the tab.
  const CSS_SCAN_LIMIT = 2000
  const candidates = Array.from(document.querySelectorAll('*')).slice(0, CSS_SCAN_LIMIT)

  for (const el of candidates) {
    if (items.length >= MAX_ITEMS) break

    const bg = getComputedStyle(el).backgroundImage
    if (bg === '' || bg === 'none') continue

    // url("...") | url('...') | url(...), possibly several in one value.
    const matches = bg.matchAll(/url\((['"]?)(.*?)\1\)/g)
    for (const m of matches) {
      const raw = m[2]
      if (raw === undefined) continue
      if (!push(absolutise(raw), 'image', 'css')) break
    }
  }

  return items
}

// Last expression: carries the array back as InjectionResult.result when this
// file is injected via `files:`. Harmless when only `sniffInPage` is imported.
sniffInPage()
