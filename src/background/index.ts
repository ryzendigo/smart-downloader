import { DEFAULT_SETTINGS, type HistoryEntry, type Settings } from '@/lib/types'
import { extractExtension, extractSite, resolveDestination } from '@/lib/rules'
import { STARTER_RULES } from '@/lib/presets'

/* ------------------------------------------------------------------ *
 * Settings cache
 *
 * onDeterminingFilename gives us exactly ONE synchronous opportunity to call
 * suggest(). Chrome does support async suggest (return true, call later), but
 * it is fragile: if the worker is torn down mid-await, the download silently
 * files to the browser default and the user's rules appear to "randomly" not
 * work. So we keep settings warm in module scope and refresh on change. On a
 * cold worker start we fall back to a synchronous best-effort (no rules), which
 * is the same behaviour as having no extension installed: safe, not wrong.
 * ------------------------------------------------------------------ */

let cache: Settings = DEFAULT_SETTINGS
let primed = false

async function loadSettings(): Promise<Settings> {
  try {
    const sync = await chrome.storage.sync.get('settings')
    if (sync['settings']) return { ...DEFAULT_SETTINGS, ...sync['settings'] }
  } catch {
    /* sync unavailable (quota/disabled), try local */
  }
  try {
    const local = await chrome.storage.local.get('settings')
    if (local['settings']) return { ...DEFAULT_SETTINGS, ...local['settings'] }
  } catch {
    /* fall through */
  }
  return DEFAULT_SETTINGS
}

let priming: Promise<void> | null = null

function prime(): Promise<void> {
  priming = (async () => {
    cache = await loadSettings()
    primed = true
  })()
  return priming
}

// Prime on every worker wake-up, not just install: MV3 tears the worker down
// after ~30s idle and module scope dies with it.
void prime()

chrome.runtime.onStartup.addListener(() => void prime())

chrome.runtime.onInstalled.addListener((details) => {
  void (async () => {
    // Seed starter rules on a genuine first install only, never on update,
    // which would resurrect rules the user deliberately deleted.
    if (details.reason === 'install') {
      const existing = await loadSettings()
      if (existing.rules.length === 0) {
        const seeded: Settings = { ...existing, rules: STARTER_RULES }
        try {
          await chrome.storage.sync.set({ settings: seeded })
        } catch {
          await chrome.storage.local.set({ settings: seeded })
        }
      }
    }
    await prime()
  })()
})

chrome.storage.onChanged.addListener((changes, area) => {
  if ((area === 'sync' || area === 'local') && changes['settings']) {
    const next = changes['settings'].newValue as Settings | undefined
    if (next) cache = { ...DEFAULT_SETTINGS, ...next }
  }
})

/* ------------------------------------------------------------------ *
 * History
 * ------------------------------------------------------------------ */

// History is one array under one key, so every update is read-modify-write.
// Run them one at a time or concurrent downloads overwrite each other.
let historyQueue: Promise<void> = Promise.resolve()
function serialized(job: () => Promise<void>): Promise<void> {
  historyQueue = historyQueue.then(job, job)
  return historyQueue
}

function pushHistory(entry: HistoryEntry, limit: number): Promise<void> {
  return serialized(() => pushHistoryNow(entry, limit))
}

function patchHistory(
  downloadId: number,
  patch: Partial<HistoryEntry>,
): Promise<void> {
  return serialized(() => patchHistoryNow(downloadId, patch))
}

async function pushHistoryNow(entry: HistoryEntry, limit: number): Promise<void> {
  try {
    const { history } = await chrome.storage.local.get('history')
    const list: HistoryEntry[] = Array.isArray(history) ? history : []
    list.unshift(entry)
    await chrome.storage.local.set({ history: list.slice(0, Math.max(1, limit)) })
  } catch {
    /* history is best-effort; never break a download over it */
  }
}

async function patchHistoryNow(
  downloadId: number,
  patch: Partial<HistoryEntry>,
): Promise<void> {
  try {
    const { history } = await chrome.storage.local.get('history')
    const list: HistoryEntry[] = Array.isArray(history) ? history : []
    const idx = list.findIndex((h) => h.downloadId === downloadId)
    if (idx === -1) return
    list[idx] = { ...list[idx]!, ...patch }
    await chrome.storage.local.set({ history: list })
  } catch {
    /* best-effort */
  }
}

/* ------------------------------------------------------------------ *
 * The filing hook
 * ------------------------------------------------------------------ */

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  // Cold start: the worker was woken by this very download, so settings are not
  // loaded yet. Filing it with no rules would silently skip the first download
  // after every idle period. Wait for the (fast) storage read and suggest
  // asynchronously; returning true keeps the suggest callback alive.
  if (!primed) {
    void (priming ?? prime()).finally(() => handleDownload(item, suggest))
    return true
  }
  handleDownload(item, suggest)
  return undefined
})

function handleDownload(
  item: chrome.downloads.DownloadItem,
  suggest: (suggestion?: chrome.downloads.FilenameSuggestion) => void,
): void {
  if (!cache.enabled) {
    suggest()
    return
  }

  const filename = item.filename || 'download'
  // finalUrl reflects redirects and is what the user actually fetched from;
  // referrer is the page they were on. Prefer referrer for `site` because rules
  // like "everything from example.com" mean the page, not the CDN it redirects to.
  const sourceUrl = item.finalUrl || item.url
  const site = extractSite(item.referrer || '') || extractSite(sourceUrl)

  const result = resolveDestination(cache, {
    filename,
    extension: extractExtension(filename),
    site,
    url: sourceUrl,
    mime: item.mime ?? '',
    fileSize: item.fileSize ?? -1,
    now: new Date(),
  })

  if (result.path === null) {
    suggest()
    return
  }

  suggest({
    filename: result.path,
    conflictAction: result.conflictAction,
  })

  void pushHistory(
    {
      id: crypto.randomUUID(),
      downloadId: item.id,
      filename: filename.split(/[\\/]/).pop() ?? filename,
      destination: result.path,
      url: sourceUrl,
      site,
      ruleId: result.rule?.id ?? null,
      ruleName: result.rule?.name ?? null,
      bytes: item.fileSize ?? -1,
      at: Date.now(),
      state: 'in_progress',
    },
    cache.historyLimit,
  )

  if (cache.notifyOnFile && result.rule) {
    chrome.notifications?.create({
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon48.png'),
      title: `Filed: ${result.rule.name}`,
      message: result.path,
    })
  }
}

/* ------------------------------------------------------------------ *
 * Keep history state in sync with reality
 * ------------------------------------------------------------------ */

chrome.downloads.onChanged.addListener((delta) => {
  const patch: Partial<HistoryEntry> = {}

  if (delta.state?.current) {
    const s = delta.state.current
    patch.state =
      s === 'complete' ? 'complete' : s === 'interrupted' ? 'interrupted' : 'in_progress'
  }
  if (delta.paused?.current === true) patch.state = 'paused'
  if (delta.paused?.current === false) patch.state = 'in_progress'
  if (delta.error?.current) patch.error = delta.error.current

  if (Object.keys(patch).length > 0) {
    void patchHistory(delta.id, patch)
  }

  // Backfill the real byte count once the download finishes.
  if (delta.state?.current === 'complete') {
    chrome.downloads.search({ id: delta.id }, (items) => {
      const found = items[0]
      if (found) void patchHistory(delta.id, { bytes: found.fileSize })
    })
  }
})

/* ------------------------------------------------------------------ *
 * Context menu: "Download with Smart Downloader"
 * ------------------------------------------------------------------ */

const MENU_ID = 'smart-download-link'

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: 'Download with Smart Downloader',
      contexts: ['link', 'image', 'video', 'audio'],
    })
  })
})

chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId !== MENU_ID) return
  const url = info.linkUrl || info.srcUrl
  if (!url) return
  // No filename passed on purpose. onDeterminingFilename applies the rules.
  chrome.downloads.download({ url })
})
