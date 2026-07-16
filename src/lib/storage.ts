import type { HistoryEntry, Settings } from '@/lib/types'
import { DEFAULT_SETTINGS } from '@/lib/types'

/**
 * Typed storage wrapper shared by the service worker, popup, and options page.
 *
 * Two hard rules hold everywhere in this file:
 *  1. Never throw. Storage can be corrupt, quota-full, or unavailable mid-teardown
 *     of a service worker. A read that fails returns defaults. A write that fails
 *     degrades rather than taking the caller down with it.
 *  2. Promise-based chrome.storage only (MV3). Callbacks would strand the worker.
 */

const SETTINGS_KEY = 'settings'
const HISTORY_KEY = 'history'

/**
 * Read one key from an area, swallowing failures. Returns undefined both when
 * the key is absent and when the area errored. Callers treat the two the same.
 */
async function readKey(
  area: chrome.storage.StorageArea,
  key: string,
): Promise<unknown> {
  try {
    const bag = await area.get(key)
    return bag[key]
  } catch {
    return undefined
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * Merge stored settings over the defaults, field by field, discarding anything
 * of the wrong type.
 *
 * This is what lets a new field ship without breaking old installs: a missing
 * (or garbage) key falls back to its default instead of landing `undefined` in
 * a non-optional slot and blowing up the rules engine downstream.
 */
function coerceSettings(raw: unknown): Settings {
  if (!isRecord(raw)) return { ...DEFAULT_SETTINGS }

  // Rules are trusted structurally but not deeply: the options UI owns their
  // shape, and a bad rule fails closed in matchRule() rather than here.
  const rules = Array.isArray(raw['rules'])
    ? (raw['rules'] as Settings['rules'])
    : DEFAULT_SETTINGS.rules

  const enabled = typeof raw['enabled'] === 'boolean'
    ? raw['enabled']
    : DEFAULT_SETTINGS.enabled

  const fallbackDestination = typeof raw['fallbackDestination'] === 'string'
    ? raw['fallbackDestination']
    : DEFAULT_SETTINGS.fallbackDestination

  // A non-positive limit would truncate history to nothing on the next write.
  const rawLimit = raw['historyLimit']
  const historyLimit =
    typeof rawLimit === 'number' && Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.floor(rawLimit)
      : DEFAULT_SETTINGS.historyLimit

  const notifyOnFile = typeof raw['notifyOnFile'] === 'boolean'
    ? raw['notifyOnFile']
    : DEFAULT_SETTINGS.notifyOnFile

  return { rules, enabled, fallbackDestination, historyLimit, notifyOnFile }
}

/**
 * Current settings, defaults merged in. Prefers `sync` so rules follow the user
 * between machines, falling back to `local` for installs that overflowed the
 * sync quota (see saveSettings).
 */
export async function getSettings(): Promise<Settings> {
  const synced = await readKey(chrome.storage.sync, SETTINGS_KEY)
  if (synced !== undefined) return coerceSettings(synced)

  const local = await readKey(chrome.storage.local, SETTINGS_KEY)
  return coerceSettings(local)
}

/**
 * Persist settings to `sync`, falling back to `local` on quota errors.
 *
 * chrome.storage.sync caps at ~8KB per item, which a large rule set can exceed.
 * Rather than lose the write, we spill to local, then clear the now-stale sync
 * copy so getSettings() doesn't keep reading the older, smaller version.
 */
export async function saveSettings(s: Settings): Promise<void> {
  try {
    await chrome.storage.sync.set({ [SETTINGS_KEY]: s })
  } catch {
    try {
      await chrome.storage.local.set({ [SETTINGS_KEY]: s })
      await chrome.storage.sync.remove(SETTINGS_KEY)
    } catch {
      // Both areas gone: nothing useful left to do. Callers keep their in-memory
      // copy, and the next save may well succeed.
    }
  }
}

/** Structural check. Enough to keep the history list from rendering garbage. */
function isHistoryEntry(v: unknown): v is HistoryEntry {
  if (!isRecord(v)) return false
  return typeof v['id'] === 'string' &&
    typeof v['filename'] === 'string' &&
    typeof v['url'] === 'string' &&
    typeof v['at'] === 'number'
}

/**
 * History, newest first. Always an array: a corrupt value yields [], and
 * individual bad entries are dropped rather than poisoning the whole list.
 */
export async function getHistory(): Promise<HistoryEntry[]> {
  const raw = await readKey(chrome.storage.local, HISTORY_KEY)
  if (!Array.isArray(raw)) return []
  return raw.filter(isHistoryEntry)
}

/** Prepend an entry and truncate to `limit`. */
export async function addHistory(e: HistoryEntry, limit: number): Promise<void> {
  const cap = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0
  if (cap === 0) return

  const history = await getHistory()
  const next = [e, ...history].slice(0, cap)

  try {
    await chrome.storage.local.set({ [HISTORY_KEY]: next })
  } catch {
    // History is a convenience log. Never fail a download over it.
  }
}

/**
 * Patch one entry in place. No-op when the id is unknown, which is the common
 * case for downloads that started before this extension was installed.
 */
export async function updateHistory(
  id: string,
  patch: Partial<HistoryEntry>,
): Promise<void> {
  const history = await getHistory()
  const idx = history.findIndex((h) => h.id === id)
  if (idx === -1) return

  const current = history[idx]
  if (current === undefined) return

  const next = [...history]
  next[idx] = { ...current, ...patch }

  try {
    await chrome.storage.local.set({ [HISTORY_KEY]: next })
  } catch {
    // See addHistory.
  }
}

export async function clearHistory(): Promise<void> {
  try {
    await chrome.storage.local.remove(HISTORY_KEY)
  } catch {
    // Nothing to do; the list stays as it was.
  }
}

/**
 * Fire `cb` whenever settings change in either area, so an options-page edit
 * live-updates an open popup.
 *
 * Re-reads through getSettings() rather than trusting change.newValue: the
 * value in the event is raw, unmerged, and may come from whichever area
 * getSettings() would *not* have chosen.
 *
 * @returns an unsubscribe function; call it on unmount.
 */
export function onSettingsChanged(cb: (s: Settings) => void): () => void {
  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ): void => {
    if (area !== 'sync' && area !== 'local') return
    if (!(SETTINGS_KEY in changes)) return
    void getSettings().then(cb).catch(() => {
      // A failed read just means no update this tick.
    })
  }

  chrome.storage.onChanged.addListener(listener)
  return () => {
    chrome.storage.onChanged.removeListener(listener)
  }
}
