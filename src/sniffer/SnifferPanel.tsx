import { useCallback, useMemo, useRef, useState } from 'react'
import type { SniffedItem } from '@/lib/types'
import { sniffInPage } from '@/sniffer/content'
import './sniffer.css'

/**
 * Page media sniffer panel.
 *
 * Renders inside the popup (this file only exports the component; the popup
 * wires it in). Injects the scan into the active tab on demand via activeTab,
 * then hands the user's picks to chrome.downloads.
 */

type Kind = SniffedItem['kind']

const KIND_ORDER: readonly Kind[] = [
  'image',
  'video',
  'audio',
  'document',
  'archive',
  'other',
]

const KIND_LABEL: Record<Kind, string> = {
  image: 'Images',
  video: 'Video',
  audio: 'Audio',
  document: 'Documents',
  archive: 'Archives',
  other: 'Other',
}

/** Delay between dispatches so a 200-item grab doesn't hammer the download manager. */
const DISPATCH_DELAY_MS = 150

type Status =
  | { phase: 'idle' }
  | { phase: 'scanning' }
  | { phase: 'scanned' }
  | { phase: 'downloading'; done: number; total: number }
  | { phase: 'error'; message: string }

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

export function SnifferPanel(): React.JSX.Element {
  const [items, setItems] = useState<SniffedItem[]>([])
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [kindFilter, setKindFilter] = useState<Kind | 'all'>('all')
  const [nameFilter, setNameFilter] = useState('')
  const [status, setStatus] = useState<Status>({ phase: 'idle' })

  // Guards against a second dispatch while one is mid-flight (the button is
  // disabled, but a stale event or double-click shouldn't double-queue).
  const dispatching = useRef(false)

  /* ---------------- scan ---------------- */

  const scan = useCallback(async (): Promise<void> => {
    setStatus({ phase: 'scanning' })
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
      if (tab?.id === undefined) {
        setStatus({ phase: 'error', message: 'No active tab to scan.' })
        return
      }

      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: false },
        func: sniffInPage,
      })

      const found = results[0]?.result
      const list: SniffedItem[] = Array.isArray(found) ? found : []

      setItems(list)
      setSelected(new Set())
      setStatus({ phase: 'scanned' })
    } catch (err) {
      // Most common cause by far: a restricted URL (chrome://, the Web Store,
      // a PDF viewer) where activeTab grants nothing.
      const message = err instanceof Error ? err.message : String(err)
      setStatus({
        phase: 'error',
        message: /cannot be scripted|Cannot access/i.test(message)
          ? 'This page cannot be scanned (browser-restricted URL).'
          : message,
      })
    }
  }, [])

  /* ---------------- filtering ---------------- */

  const counts = useMemo(() => {
    const c: Record<Kind, number> = {
      image: 0, video: 0, audio: 0, document: 0, archive: 0, other: 0,
    }
    for (const it of items) c[it.kind] += 1
    return c
  }, [items])

  const visible = useMemo(() => {
    const needle = nameFilter.trim().toLowerCase()
    return items.filter((it) => {
      if (kindFilter !== 'all' && it.kind !== kindFilter) return false
      if (needle === '') return true
      return it.filename.toLowerCase().includes(needle)
    })
  }, [items, kindFilter, nameFilter])

  /** Visible items bucketed by kind, in a stable display order. */
  const groups = useMemo(() => {
    const out: { kind: Kind; items: SniffedItem[] }[] = []
    for (const kind of KIND_ORDER) {
      const group = visible.filter((it) => it.kind === kind)
      if (group.length > 0) out.push({ kind, items: group })
    }
    return out
  }, [visible])

  /* ---------------- selection ---------------- */

  const toggle = useCallback((url: string): void => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(url)) next.delete(url)
      else next.add(url)
      return next
    })
  }, [])

  const setGroup = useCallback((group: SniffedItem[], on: boolean): void => {
    setSelected((prev) => {
      const next = new Set(prev)
      for (const it of group) {
        if (on) next.add(it.url)
        else next.delete(it.url)
      }
      return next
    })
  }, [])

  /** Select-all applies to what's visible. Selecting hidden items would surprise. */
  const allVisibleSelected =
    visible.length > 0 && visible.every((it) => selected.has(it.url))

  /* ---------------- download ---------------- */

  const downloadSelected = useCallback(async (): Promise<void> => {
    if (dispatching.current) return

    const queue = items.filter((it) => selected.has(it.url))
    if (queue.length === 0) return

    dispatching.current = true
    setStatus({ phase: 'downloading', done: 0, total: queue.length })

    let done = 0
    for (const it of queue) {
      try {
        // No `filename` here, deliberately. The background worker's
        // onDeterminingFilename applies the user's rules. Passing a name would
        // take precedence and silently bypass the rules engine.
        await chrome.downloads.download({ url: it.url })
      } catch {
        // One bad URL (expired signed link, 403) must not abort the batch.
      }
      done += 1
      setStatus({ phase: 'downloading', done, total: queue.length })
      if (done < queue.length) await sleep(DISPATCH_DELAY_MS)
    }

    dispatching.current = false
    setStatus({ phase: 'scanned' })
  }, [items, selected])

  /* ---------------- render ---------------- */

  const selectedCount = selected.size
  const busy = status.phase === 'scanning' || status.phase === 'downloading'

  return (
    <div className="sniffer">
      <div className="sniffer__bar">
        <button
          type="button"
          className="sniffer__btn sniffer__btn--primary"
          onClick={() => void scan()}
          disabled={busy}
        >
          {status.phase === 'scanning' ? 'Scanning…' : 'Scan page'}
        </button>

        <button
          type="button"
          className="sniffer__btn"
          onClick={() => void downloadSelected()}
          disabled={busy || selectedCount === 0}
        >
          Download selected{selectedCount > 0 ? ` (${selectedCount})` : ''}
        </button>
      </div>

      {status.phase === 'downloading' && (
        <p className="sniffer__progress" role="status">
          {status.done}/{status.total} queued
        </p>
      )}

      {status.phase === 'error' && (
        <p className="sniffer__error" role="alert">{status.message}</p>
      )}

      {items.length > 0 && (
        <>
          <div className="sniffer__chips">
            <button
              type="button"
              className={`sniffer__chip${kindFilter === 'all' ? ' is-active' : ''}`}
              onClick={() => setKindFilter('all')}
            >
              All <span className="sniffer__chipCount">{items.length}</span>
            </button>
            {KIND_ORDER.filter((k) => counts[k] > 0).map((k) => (
              <button
                key={k}
                type="button"
                className={`sniffer__chip${kindFilter === k ? ' is-active' : ''}`}
                onClick={() => setKindFilter(k)}
              >
                {KIND_LABEL[k]} <span className="sniffer__chipCount">{counts[k]}</span>
              </button>
            ))}
          </div>

          <div className="sniffer__tools">
            <input
              type="search"
              className="sniffer__search"
              placeholder="Filter by filename…"
              value={nameFilter}
              onChange={(e) => setNameFilter(e.target.value)}
            />
            <button
              type="button"
              className="sniffer__link"
              onClick={() => setGroup(visible, !allVisibleSelected)}
              disabled={visible.length === 0}
            >
              {allVisibleSelected ? 'Select none' : 'Select all'}
            </button>
          </div>
        </>
      )}

      {status.phase === 'scanned' && items.length === 0 && (
        <p className="sniffer__empty">No downloadable media found on this page.</p>
      )}

      {items.length > 0 && visible.length === 0 && (
        <p className="sniffer__empty">No items match this filter.</p>
      )}

      <div className="sniffer__list">
        {groups.map(({ kind, items: group }) => {
          const groupAll = group.every((it) => selected.has(it.url))
          return (
            <section key={kind} className="sniffer__group">
              <header className="sniffer__groupHead">
                <h3 className="sniffer__groupTitle">
                  {KIND_LABEL[kind]} <span className="sniffer__chipCount">{group.length}</span>
                </h3>
                <button
                  type="button"
                  className="sniffer__link"
                  onClick={() => setGroup(group, !groupAll)}
                >
                  {groupAll ? 'none' : 'all'}
                </button>
              </header>

              <ul className="sniffer__items">
                {group.map((it) => (
                  <li key={it.url} className="sniffer__item">
                    <label className="sniffer__row">
                      <input
                        type="checkbox"
                        className="sniffer__check"
                        checked={selected.has(it.url)}
                        onChange={() => toggle(it.url)}
                      />
                      <span className="sniffer__meta">
                        <span className="sniffer__name" title={it.filename}>
                          {it.filename}
                        </span>
                        <span className="sniffer__sub" title={it.url}>
                          <span className="sniffer__origin">{it.origin}</span>
                          {it.bytes >= 0 && <span>{formatBytes(it.bytes)}</span>}
                          <span className="sniffer__url">{it.url}</span>
                        </span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </section>
          )
        })}
      </div>
    </div>
  )
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let n = bytes / 1024
  let i = 0
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024
    i += 1
  }
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${units[i] ?? 'KB'}`
}

export default SnifferPanel
