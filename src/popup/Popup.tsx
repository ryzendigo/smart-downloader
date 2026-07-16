import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DEFAULT_SETTINGS, type HistoryEntry } from '@/lib/types'
import { SnifferPanel } from '@/sniffer/SnifferPanel'

/** How many history rows the popup shows before deferring to the options page. */
const HISTORY_VISIBLE = 20

/** Progress/speed repaint cadence. Correctness comes from events; this is cosmetic. */
const TICK_MS = 1000

/** Speed is averaged over this window so it does not jitter every tick. */
const SPEED_WINDOW_MS = 5000

/** Basename of a download path. Chrome hands back OS-native separators. */
function basename(path: string): string {
  const parts = path.split(/[\\/]/)
  // A trailing separator would yield "". Walk back to the last real segment.
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i]
    if (part !== undefined && part !== '') return part
  }
  return path
}

/** Directory a download was filed into, relative-ish and forward-slashed. */
function folderOf(path: string): string {
  const parts = path.split(/[\\/]/).filter((p) => p !== '')
  parts.pop() // drop the filename
  if (parts.length === 0) return 'Downloads'
  // Chrome returns an absolute path. The tail is what the user cares about, and
  // the full path overflows a 400px popup.
  return parts.slice(-2).join('/')
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`
}

function formatSpeed(bytesPerSecond: number | null): string {
  if (bytesPerSecond === null || bytesPerSecond <= 0) return ''
  return `${formatBytes(bytesPerSecond)}/s`
}

/** Compact relative time for the history list, e.g. "2m ago". */
function relativeTime(at: number, now: number): string {
  const seconds = Math.round((now - at) / 1000)
  if (seconds < 5) return 'just now'
  if (seconds < 60) return `${seconds}s ago`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d ago`
  const weeks = Math.floor(days / 7)
  if (weeks < 5) return `${weeks}w ago`
  const months = Math.floor(days / 30)
  if (months < 12) return `${months}mo ago`
  return `${Math.floor(days / 365)}y ago`
}

/** Percent complete, or null when the server never sent a length. */
function percentOf(item: chrome.downloads.DownloadItem): number | null {
  if (item.totalBytes <= 0) return null
  return Math.min(100, (item.bytesReceived / item.totalBytes) * 100)
}

interface Sample {
  at: number
  bytes: number
}

/**
 * Chrome exposes no download speed, and bytesReceived/elapsed is a session
 * average that stays wrong for ages after a stall. Sample the byte counter
 * instead and report the slope over a short trailing window.
 */
function useSpeeds(
  items: chrome.downloads.DownloadItem[],
  tick: number,
): Map<number, number | null> {
  const samples = useRef(new Map<number, Sample[]>())

  return useMemo(() => {
    const now = Date.now()
    const speeds = new Map<number, number | null>()
    const live = new Set<number>()

    for (const item of items) {
      live.add(item.id)
      const history = samples.current.get(item.id) ?? []

      // A paused download's counter is frozen. Recording samples would decay
      // the average to zero and then report "0 B/s" on resume for a while.
      if (item.paused || item.state !== 'in_progress') {
        samples.current.set(item.id, [])
        speeds.set(item.id, null)
        continue
      }

      history.push({ at: now, bytes: item.bytesReceived })
      const cutoff = now - SPEED_WINDOW_MS
      const windowed = history.filter((s) => s.at >= cutoff)
      samples.current.set(item.id, windowed)

      const first = windowed[0]
      const last = windowed[windowed.length - 1]
      if (first === undefined || last === undefined || first === last) {
        speeds.set(item.id, null)
        continue
      }
      const elapsed = (last.at - first.at) / 1000
      const delta = last.bytes - first.bytes
      speeds.set(item.id, elapsed > 0 && delta >= 0 ? delta / elapsed : null)
    }

    for (const id of samples.current.keys()) {
      if (!live.has(id)) samples.current.delete(id)
    }

    return speeds
    // `tick` drives resampling; `items` changes on every event.
  }, [items, tick])
}

/** Active = in_progress (incl. paused) or interrupted-but-resumable. */
function isActive(item: chrome.downloads.DownloadItem): boolean {
  if (item.state === 'in_progress') return true
  return item.state === 'interrupted' && item.canResume
}

/**
 * The active queue, kept correct by downloads events and only repainted on a
 * timer. onChanged carries deltas, so merge rather than refetch per event.
 */
function useDownloads(): {
  items: chrome.downloads.DownloadItem[]
  recent: chrome.downloads.DownloadItem[]
  refresh: () => void
} {
  const [items, setItems] = useState<chrome.downloads.DownloadItem[]>([])
  const [recent, setRecent] = useState<chrome.downloads.DownloadItem[]>([])

  const refresh = useCallback(() => {
    // in_progress covers paused items too. `paused` is a flag on the item, not
    // a state, so a state:'paused' query would return nothing.
    void chrome.downloads
      .search({ state: 'in_progress', orderBy: ['-startTime'] })
      .then((inProgress) =>
        chrome.downloads
          .search({ state: 'interrupted', orderBy: ['-startTime'], limit: 25 })
          .then((interrupted) => {
            setItems([...inProgress, ...interrupted.filter((i) => i.canResume)])
          }),
      )
      .catch(() => {
        /* popup closed mid-flight */
      })

    void chrome.downloads
      .search({ state: 'complete', orderBy: ['-startTime'], limit: 10 })
      .then(setRecent)
      .catch(() => {})
  }, [])

  useEffect(() => {
    refresh()

    const onCreated = (item: chrome.downloads.DownloadItem): void => {
      if (!isActive(item)) return
      setItems((prev) =>
        prev.some((i) => i.id === item.id) ? prev : [item, ...prev],
      )
    }

    const onChanged = (delta: chrome.downloads.DownloadDelta): void => {
      // A finished download leaves the queue and may join recent history.
      const nextState = delta.state?.current
      if (nextState === 'complete') {
        setItems((prev) => prev.filter((i) => i.id !== delta.id))
        refresh()
        return
      }

      setItems((prev) => {
        const index = prev.findIndex((i) => i.id === delta.id)
        if (index === -1) {
          // An item we do not know about became relevant (e.g. resumed).
          if (nextState !== undefined) refresh()
          return prev
        }
        const current = prev[index]
        if (current === undefined) return prev

        const merged: chrome.downloads.DownloadItem = { ...current }
        if (delta.filename?.current !== undefined) merged.filename = delta.filename.current
        if (delta.paused?.current !== undefined) merged.paused = delta.paused.current
        if (delta.canResume?.current !== undefined) merged.canResume = delta.canResume.current
        if (delta.totalBytes?.current !== undefined) merged.totalBytes = delta.totalBytes.current
        if (delta.fileSize?.current !== undefined) merged.fileSize = delta.fileSize.current
        if (delta.url?.current !== undefined) merged.url = delta.url.current
        if (delta.exists?.current !== undefined) merged.exists = delta.exists.current
        if (nextState !== undefined) {
          merged.state = nextState as chrome.downloads.DownloadItem['state']
        }
        // `error` is optional and exactOptionalPropertyTypes forbids assigning
        // undefined, so clear it by deleting rather than writing undefined.
        const nextError = delta.error?.current
        if (nextError !== undefined) {
          merged.error = nextError as NonNullable<chrome.downloads.DownloadItem['error']>
        } else if (delta.error !== undefined) {
          delete merged.error
        }

        // An interrupted, non-resumable download drops out of the queue.
        if (merged.state === 'interrupted' && !merged.canResume) {
          return prev.filter((i) => i.id !== delta.id)
        }

        const next = [...prev]
        next[index] = merged
        return next
      })
    }

    chrome.downloads.onCreated.addListener(onCreated)
    chrome.downloads.onChanged.addListener(onChanged)
    return () => {
      chrome.downloads.onCreated.removeListener(onCreated)
      chrome.downloads.onChanged.removeListener(onChanged)
    }
  }, [refresh])

  // bytesReceived does not fire onChanged per chunk, so progress needs a tick.
  const [, setTick] = useState(0)
  useEffect(() => {
    if (items.length === 0) return
    const id = setInterval(() => {
      void chrome.downloads
        .search({ state: 'in_progress', orderBy: ['-startTime'] })
        .then((fresh) => {
          setItems((prev) => {
            const byId = new Map(fresh.map((f) => [f.id, f]))
            return prev.map((i) => byId.get(i.id) ?? i)
          })
          setTick((t) => t + 1)
        })
        .catch(() => {})
    }, TICK_MS)
    return () => clearInterval(id)
  }, [items.length])

  return { items, recent, refresh }
}

/** Settings live in sync storage; mirror the options page's read. */
function useEnabled(): [boolean, (value: boolean) => void] {
  const [enabled, setEnabled] = useState(DEFAULT_SETTINGS.enabled)

  useEffect(() => {
    void chrome.storage.sync
      .get({ enabled: DEFAULT_SETTINGS.enabled })
      .then((stored) => {
        // Storage is untyped at the boundary; only trust an actual boolean.
        const value: unknown = stored['enabled']
        setEnabled(typeof value === 'boolean' ? value : DEFAULT_SETTINGS.enabled)
      })
      .catch(() => {})

    const onChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string,
    ): void => {
      if (area !== 'sync') return
      const change = changes['enabled']
      if (change && typeof change.newValue === 'boolean') {
        setEnabled(change.newValue)
      }
    }
    chrome.storage.onChanged.addListener(onChanged)
    return () => chrome.storage.onChanged.removeListener(onChanged)
  }, [])

  const update = useCallback((value: boolean) => {
    setEnabled(value) // optimistic; the write is a round trip
    void chrome.storage.sync.set({ enabled: value }).catch(() => {})
  }, [])

  return [enabled, update]
}

/** History is written by the background worker into local storage. */
function useHistory(): HistoryEntry[] {
  const [history, setHistory] = useState<HistoryEntry[]>([])

  useEffect(() => {
    void chrome.storage.local
      .get({ history: [] })
      .then((stored) => {
        const entries: unknown = stored['history']
        if (Array.isArray(entries)) setHistory(entries as HistoryEntry[])
      })
      .catch(() => {})

    const onChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string,
    ): void => {
      if (area !== 'local') return
      const change = changes['history']
      if (change && Array.isArray(change.newValue)) {
        setHistory(change.newValue as HistoryEntry[])
      }
    }
    chrome.storage.onChanged.addListener(onChanged)
    return () => chrome.storage.onChanged.removeListener(onChanged)
  }, [])

  return history
}

function EmptyState({ icon, text }: { icon: string; text: string }): React.JSX.Element {
  return (
    <div className="empty">
      <span className="empty-icon" aria-hidden="true">
        {icon}
      </span>
      <span>{text}</span>
    </div>
  )
}

interface DownloadRowProps {
  item: chrome.downloads.DownloadItem
  speed: number | null
  onAction: () => void
}

function DownloadRow({ item, speed, onAction }: DownloadRowProps): React.JSX.Element {
  const percent = percentOf(item)
  const interrupted = item.state === 'interrupted'
  const name = basename(item.filename) || basename(item.url) || 'Unnamed download'

  const act = (fn: () => Promise<unknown> | void): void => {
    try {
      const result = fn()
      if (result instanceof Promise) result.catch(() => {}).finally(onAction)
      else onAction()
    } catch {
      onAction()
    }
  }

  const status = interrupted
    ? (item.error ?? 'Interrupted')
    : item.paused
      ? 'Paused'
      : percent === null
        ? `${formatBytes(item.bytesReceived)} of unknown size`
        : `${formatBytes(item.bytesReceived)} of ${formatBytes(item.totalBytes)}`

  return (
    <li className="row">
      <div className="row-head">
        <span className="row-name" title={name}>
          {name}
        </span>
        <span className="row-actions">
          {item.state === 'in_progress' && !item.paused && (
            <button
              type="button"
              className="icon-btn"
              title="Pause"
              aria-label={`Pause ${name}`}
              onClick={() => act(() => chrome.downloads.pause(item.id))}
            >
              ❚❚
            </button>
          )}
          {item.state === 'in_progress' && item.paused && (
            <button
              type="button"
              className="icon-btn"
              title="Resume"
              aria-label={`Resume ${name}`}
              onClick={() => act(() => chrome.downloads.resume(item.id))}
            >
              ▶
            </button>
          )}
          {interrupted && (
            <button
              type="button"
              className="icon-btn"
              title="Retry"
              aria-label={`Retry ${name}`}
              onClick={() =>
                act(async () => {
                  // canResume means the partial file is still usable; a fresh
                  // download would restart from zero and orphan the partial.
                  if (item.canResume) {
                    await chrome.downloads.resume(item.id)
                  } else {
                    await chrome.downloads.download({ url: item.url })
                  }
                })
              }
            >
              ↻
            </button>
          )}
          <button
            type="button"
            className="icon-btn danger"
            title={interrupted ? 'Dismiss' : 'Cancel'}
            aria-label={`${interrupted ? 'Dismiss' : 'Cancel'} ${name}`}
            onClick={() =>
              act(async () => {
                if (!interrupted) await chrome.downloads.cancel(item.id)
                await chrome.downloads.erase({ id: item.id })
              })
            }
          >
            ✕
          </button>
        </span>
      </div>

      <div
        className={`bar${item.paused ? ' paused' : ''}${interrupted ? ' failed' : ''}${
          percent === null && !interrupted ? ' indeterminate' : ''
        }`}
        role="progressbar"
        aria-label={`${name} progress`}
        {...(percent === null
          ? {}
          : {
              'aria-valuenow': Math.round(percent),
              'aria-valuemin': 0,
              'aria-valuemax': 100,
            })}
      >
        <div className="bar-fill" style={{ width: `${percent ?? 100}%` }} />
      </div>

      <div className="row-meta">
        <span className="row-status">{status}</span>
        {!interrupted && !item.paused && speed !== null && (
          <span className="row-speed">{formatSpeed(speed)}</span>
        )}
      </div>
      <div className="row-dest" title={item.filename}>
        {folderOf(item.filename)}
      </div>
    </li>
  )
}

function HistoryRow({
  entry,
  now,
}: {
  entry: HistoryEntry
  now: number
}): React.JSX.Element {
  // ruleId null means no rule matched, so the fallback/browser default applied.
  const rule = entry.ruleId === null ? 'default' : (entry.ruleName ?? 'default')

  return (
    <li className="hrow">
      <div className="hrow-head">
        <span className="hrow-name" title={entry.filename}>
          {basename(entry.filename)}
        </span>
        <span className="hrow-time">{relativeTime(entry.at, now)}</span>
      </div>
      <div className="hrow-meta">
        <span
          className={`tag${entry.ruleId === null ? ' tag-default' : ''}`}
          title={entry.ruleId === null ? 'No rule matched' : `Rule: ${rule}`}
        >
          {rule}
        </span>
        <span className="hrow-dest" title={entry.destination}>
          {entry.destination || 'Downloads'}
        </span>
      </div>
      {entry.downloadId !== undefined && entry.state === 'complete' && (
        <div className="hrow-actions">
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              const id = entry.downloadId
              if (id === undefined) return
              void chrome.downloads.open(id)
            }}
          >
            Open
          </button>
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              const id = entry.downloadId
              if (id === undefined) return
              chrome.downloads.show(id)
            }}
          >
            Show in folder
          </button>
        </div>
      )}
      {entry.state === 'interrupted' && (
        <div className="hrow-actions">
          <span className="hrow-error">{entry.error ?? 'Failed'}</span>
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              void chrome.downloads.download({ url: entry.url }).catch(() => {})
            }}
          >
            Retry
          </button>
        </div>
      )}
    </li>
  )
}

export default function Popup(): React.JSX.Element {
  const { items, recent, refresh } = useDownloads()
  const [enabled, setEnabled] = useEnabled()
  const history = useHistory()
  const [tab, setTab] = useState<'downloads' | 'sniffer'>('downloads')

  // One clock for every relative timestamp, ticked with the progress bars.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), TICK_MS)
    return () => clearInterval(id)
  }, [])

  const speeds = useSpeeds(items, now)

  const visibleHistory = useMemo(
    () => [...history].sort((a, b) => b.at - a.at).slice(0, HISTORY_VISIBLE),
    [history],
  )

  const openOptions = (): void => {
    chrome.runtime.openOptionsPage()
    // Close explicitly so the popup does not linger in front of the tab it
    // just opened.
    window.close()
  }

  return (
    <div className="popup">
      <header className="header">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            ⤓
          </span>
          <span className="brand-name">Smart Downloader</span>
        </div>
        <div className="header-actions">
          <label className="switch" title={enabled ? 'Filing enabled' : 'Filing disabled'}>
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
            />
            <span className="switch-track" aria-hidden="true">
              <span className="switch-thumb" />
            </span>
            <span className="sr-only">Enable automatic filing</span>
          </label>
          <button
            type="button"
            className="icon-btn"
            title="Options"
            aria-label="Open options"
            onClick={openOptions}
          >
            ⚙
          </button>
        </div>
      </header>

      {!enabled && (
        <div className="banner">Filing is off. Downloads use the browser default.</div>
      )}

      <nav className="tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'downloads'}
          className={`tab ${tab === 'downloads' ? 'tab-active' : ''}`}
          onClick={() => setTab('downloads')}
        >
          Downloads
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'sniffer'}
          className={`tab ${tab === 'sniffer' ? 'tab-active' : ''}`}
          onClick={() => setTab('sniffer')}
        >
          Find on page
        </button>
      </nav>

      {tab === 'sniffer' && <SnifferPanel />}

      <div className="body" hidden={tab !== 'downloads'}>
        <section className="section">
          <h2 className="section-title">
            Active
            {items.length > 0 && <span className="count">{items.length}</span>}
          </h2>
          {items.length === 0 ? (
            <EmptyState icon="✓" text="No active downloads." />
          ) : (
            <ul className="list">
              {items.map((item) => (
                <DownloadRow
                  key={item.id}
                  item={item}
                  speed={speeds.get(item.id) ?? null}
                  onAction={refresh}
                />
              ))}
            </ul>
          )}
        </section>

        <section className="section">
          <h2 className="section-title">
            Recent
            {history.length > HISTORY_VISIBLE && (
              <button type="button" className="link-btn view-all" onClick={openOptions}>
                View all ({history.length})
              </button>
            )}
          </h2>
          {visibleHistory.length === 0 ? (
            <EmptyState
              icon="◷"
              text={
                recent.length > 0
                  ? 'Nothing filed yet. Add a rule to start sorting downloads.'
                  : 'Filed downloads will show up here.'
              }
            />
          ) : (
            <ul className="list">
              {visibleHistory.map((entry) => (
                <HistoryRow key={entry.id} entry={entry} now={now} />
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  )
}
