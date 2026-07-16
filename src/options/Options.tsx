import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  DEFAULT_SETTINGS,
  type Condition,
  type ConflictAction,
  type DownloadFacts,
  type MatchField,
  type MatchOp,
  type Rule,
  type Settings,
} from '@/lib/types'
import { extractExtension, extractSite, resolveDestination } from '@/lib/rules'

const STORAGE_KEY = 'settings'

const FIELDS: readonly MatchField[] = [
  'extension',
  'filename',
  'site',
  'url',
  'mime',
  'fileSize',
]

const OPS: readonly MatchOp[] = [
  'equals',
  'contains',
  'startsWith',
  'endsWith',
  'regex',
]

const CONFLICT_ACTIONS: readonly ConflictAction[] = [
  'uniquify',
  'overwrite',
  'prompt',
]

const TOKENS: ReadonlyArray<readonly [string, string]> = [
  ['{ext}', 'mkv, extension without the dot'],
  ['{name}', 'Show.S01E04.mkv, full filename'],
  ['{basename}', 'Show.S01E04, filename without extension'],
  ['{site}', 'example.com, host without www.'],
  ['{host}', 'alias of {site}'],
  ['{yyyy}', '2026'],
  ['{mm}', '07'],
  ['{dd}', '16'],
  ['{hh}', '18'],
  ['{date}', '2026-07-16'],
]

/** Placeholder text per field. fileSize accepts comparison prefixes. */
const VALUE_PLACEHOLDER: Record<MatchField, string> = {
  extension: 'mkv',
  filename: 'S01E',
  site: 'example.com',
  url: '/downloads/',
  mime: 'video/',
  fileSize: '>500MB',
}

/* ------------------------------------------------------------------ *
 * Storage: sync, with a local fallback when the item busts sync quota
 * ------------------------------------------------------------------ */

type StorageArea = 'sync' | 'local'

/**
 * chrome.storage.sync caps a single item at ~8KB. A big rule set blows past
 * that, so we degrade to local rather than lose the user's work.
 */
async function saveSettings(settings: Settings): Promise<StorageArea> {
  try {
    await chrome.storage.sync.set({ [STORAGE_KEY]: settings })
    // Once it fits in sync again, drop the stale local copy so the two areas
    // cannot disagree on next load.
    try {
      await chrome.storage.local.remove(STORAGE_KEY)
    } catch {
      /* best-effort cleanup */
    }
    return 'sync'
  } catch {
    // QUOTA_BYTES_PER_ITEM, or sync disabled entirely. Fall back to local.
    await chrome.storage.local.set({ [STORAGE_KEY]: settings })
    return 'local'
  }
}

/** Local wins when present. It only exists because sync rejected the item. */
async function loadSettings(): Promise<{ settings: Settings; area: StorageArea }> {
  try {
    const local = await chrome.storage.local.get(STORAGE_KEY)
    const fromLocal = coerceSettings(local[STORAGE_KEY])
    if (fromLocal) return { settings: fromLocal, area: 'local' }
  } catch {
    /* fall through to sync */
  }

  try {
    const sync = await chrome.storage.sync.get(STORAGE_KEY)
    const fromSync = coerceSettings(sync[STORAGE_KEY])
    if (fromSync) return { settings: fromSync, area: 'sync' }
  } catch {
    /* fall through to defaults */
  }

  return { settings: structuredClone(DEFAULT_SETTINGS), area: 'sync' }
}

/* ------------------------------------------------------------------ *
 * Validation: used by both storage load and JSON import
 * ------------------------------------------------------------------ */

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function coerceCondition(v: unknown): Condition | null {
  if (!isRecord(v)) return null

  const field = v['field']
  const op = v['op']
  const value = v['value']
  if (typeof field !== 'string' || !FIELDS.includes(field as MatchField)) return null
  if (typeof op !== 'string' || !OPS.includes(op as MatchOp)) return null
  if (typeof value !== 'string') return null

  // exactOptionalPropertyTypes: only attach optionals when actually present.
  const cond: Condition = { field: field as MatchField, op: op as MatchOp, value }
  const flags = v['flags']
  if (typeof flags === 'string') cond.flags = flags
  const negate = v['negate']
  if (typeof negate === 'boolean') cond.negate = negate
  return cond
}

function coerceRule(v: unknown): Rule | null {
  if (!isRecord(v)) return null

  const name = v['name']
  const destination = v['destination']
  if (typeof name !== 'string') return null
  if (typeof destination !== 'string') return null

  const rawConditions = v['conditions']
  if (!Array.isArray(rawConditions)) return null
  const conditions: Condition[] = []
  for (const rc of rawConditions) {
    const c = coerceCondition(rc)
    if (!c) return null
    conditions.push(c)
  }

  const conflictAction = v['conflictAction']
  const id = v['id']
  const enabled = v['enabled']

  const rule: Rule = {
    id: typeof id === 'string' && id !== '' ? id : newId(),
    name,
    enabled: typeof enabled === 'boolean' ? enabled : true,
    conditions,
    destination,
    conflictAction:
      typeof conflictAction === 'string' &&
      CONFLICT_ACTIONS.includes(conflictAction as ConflictAction)
        ? (conflictAction as ConflictAction)
        : 'uniquify',
  }

  const stopOnMatch = v['stopOnMatch']
  if (typeof stopOnMatch === 'boolean') rule.stopOnMatch = stopOnMatch

  return rule
}

/** Null when the blob is not a usable Settings object. Never throws. */
function coerceSettings(v: unknown): Settings | null {
  if (!isRecord(v)) return null

  const rawRules = v['rules']
  if (!Array.isArray(rawRules)) return null
  const rules: Rule[] = []
  for (const rr of rawRules) {
    const r = coerceRule(rr)
    if (!r) return null
    rules.push(r)
  }

  const enabled = v['enabled']
  const fallbackDestination = v['fallbackDestination']
  const historyLimit = v['historyLimit']
  const notifyOnFile = v['notifyOnFile']

  return {
    rules,
    enabled: typeof enabled === 'boolean' ? enabled : DEFAULT_SETTINGS.enabled,
    fallbackDestination:
      typeof fallbackDestination === 'string'
        ? fallbackDestination
        : DEFAULT_SETTINGS.fallbackDestination,
    historyLimit:
      typeof historyLimit === 'number' && Number.isFinite(historyLimit)
        ? historyLimit
        : DEFAULT_SETTINGS.historyLimit,
    notifyOnFile:
      typeof notifyOnFile === 'boolean' ? notifyOnFile : DEFAULT_SETTINGS.notifyOnFile,
  }
}

/**
 * Import accepts either a full Settings export or a bare Rule[]. Round-tripping
 * our own export file is the common case, pasting a rules array is the other.
 */
function parseImport(text: string): { rules: Rule[] } | { error: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (e) {
    return { error: `Not valid JSON: ${e instanceof Error ? e.message : String(e)}` }
  }

  const candidate: unknown = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed)
      ? parsed['rules']
      : undefined

  if (!Array.isArray(candidate)) {
    return { error: 'Expected a JSON array of rules, or an object with a "rules" array.' }
  }

  const rules: Rule[] = []
  for (const [i, raw] of candidate.entries()) {
    const rule = coerceRule(raw)
    if (!rule) {
      return {
        error: `Rule #${i + 1} is malformed. It needs a name, a destination, and a valid conditions array.`,
      }
    }
    rules.push(rule)
  }

  return { rules }
}

function newId(): string {
  return crypto.randomUUID()
}

function emptyRule(): Rule {
  return {
    id: newId(),
    name: 'New rule',
    enabled: true,
    conditions: [{ field: 'extension', op: 'equals', value: '' }],
    destination: '',
    conflictAction: 'uniquify',
  }
}

/** Immutable move. Returns a copy when the move is a no-op. */
function moveItem<T>(arr: readonly T[], from: number, to: number): T[] {
  if (to < 0 || to >= arr.length || from === to) return arr.slice()
  const next = arr.slice()
  const [item] = next.splice(from, 1)
  if (item === undefined) return arr.slice()
  next.splice(to, 0, item)
  return next
}

/* ------------------------------------------------------------------ *
 * Sample download (preview input)
 * ------------------------------------------------------------------ */

interface Sample {
  filename: string
  url: string
  mime: string
  size: string
}

const DEFAULT_SAMPLE: Sample = {
  filename: 'Show.S01E04.1080p.mkv',
  url: 'https://www.example.com/files/Show.S01E04.1080p.mkv',
  mime: 'video/x-matroska',
  size: '1.4GB',
}

/** Bytes from a human string. -1 signals "unknown" to the engine. */
function sampleBytes(size: string): number {
  const trimmed = size.trim()
  if (trimmed === '') return -1
  const m = /^\s*([\d.]+)\s*(b|kb|mb|gb|tb)?\s*$/i.exec(trimmed)
  if (!m) return -1
  const n = Number.parseFloat(m[1]!)
  if (Number.isNaN(n)) return -1
  const mult: Record<string, number> = {
    b: 1,
    kb: 1024,
    mb: 1024 ** 2,
    gb: 1024 ** 3,
    tb: 1024 ** 4,
  }
  return Math.round(n * (mult[(m[2] ?? 'b').toLowerCase()] ?? 1))
}

export default function Options(): React.JSX.Element {
  const [settings, setSettings] = useState<Settings>(() =>
    structuredClone(DEFAULT_SETTINGS),
  )
  const [loaded, setLoaded] = useState(false)
  const [area, setArea] = useState<StorageArea>('sync')
  const [status, setStatus] = useState<string>('')
  const [importError, setImportError] = useState<string>('')
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [sample, setSample] = useState<Sample>(DEFAULT_SAMPLE)

  const fileInputRef = useRef<HTMLInputElement>(null)
  // Skip the save effect on the very first render after load.
  const dirtyRef = useRef(false)

  /* ---- load ---- */
  useEffect(() => {
    let cancelled = false
    void loadSettings().then(({ settings: s, area: a }) => {
      if (cancelled) return
      setSettings(s)
      setArea(a)
      setLoaded(true)
    })
    return () => {
      cancelled = true
    }
  }, [])

  /* ---- debounced autosave ---- */
  useEffect(() => {
    if (!loaded) return
    if (!dirtyRef.current) return

    const t = setTimeout(() => {
      void saveSettings(settings).then((a) => {
        setArea(a)
        setStatus(
          a === 'local'
            ? 'Saved to local storage (too large for sync)'
            : 'Saved',
        )
      })
    }, 350)

    return () => {
      clearTimeout(t)
    }
  }, [settings, loaded])

  /* ---- clear the status pill after a beat ---- */
  useEffect(() => {
    if (status === '') return
    const t = setTimeout(() => {
      setStatus('')
    }, 2000)
    return () => {
      clearTimeout(t)
    }
  }, [status])

  /** Every mutation funnels through here so autosave stays honest. */
  const update = useCallback((fn: (prev: Settings) => Settings): void => {
    dirtyRef.current = true
    setSettings(fn)
  }, [])

  const patchRule = useCallback(
    (id: string, patch: Partial<Rule>): void => {
      update((prev) => ({
        ...prev,
        rules: prev.rules.map((r) => (r.id === id ? { ...r, ...patch } : r)),
      }))
    },
    [update],
  )

  /* ---- live preview ---- */
  const facts: DownloadFacts = useMemo(
    () => ({
      filename: sample.filename,
      extension: extractExtension(sample.filename),
      site: extractSite(sample.url),
      url: sample.url,
      mime: sample.mime,
      fileSize: sampleBytes(sample.size),
      now: new Date(),
    }),
    [sample],
  )

  const result = useMemo(
    () => resolveDestination(settings, facts),
    [settings, facts],
  )

  /* ---- per-rule match indicator, evaluated in isolation ---- */
  const matchedRuleId = result.rule?.id ?? null

  /* ---- rule ops ---- */
  const addRule = (): void => {
    const rule = emptyRule()
    update((prev) => ({ ...prev, rules: [...prev.rules, rule] }))
    setExpanded((prev) => new Set(prev).add(rule.id))
  }

  const duplicateRule = (id: string): void => {
    update((prev) => {
      const i = prev.rules.findIndex((r) => r.id === id)
      const src = prev.rules[i]
      if (i < 0 || !src) return prev
      const copy: Rule = {
        ...src,
        id: newId(),
        name: `${src.name} (copy)`,
        conditions: src.conditions.map((c) => ({ ...c })),
      }
      const rules = prev.rules.slice()
      rules.splice(i + 1, 0, copy)
      return { ...prev, rules }
    })
  }

  const deleteRule = (rule: Rule): void => {
    if (!confirm(`Delete rule "${rule.name}"? This cannot be undone.`)) return
    update((prev) => ({ ...prev, rules: prev.rules.filter((r) => r.id !== rule.id) }))
  }

  const moveRule = (index: number, delta: number): void => {
    update((prev) => ({ ...prev, rules: moveItem(prev.rules, index, index + delta) }))
  }

  const toggleExpanded = (id: string): void => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  /* ---- condition ops ---- */
  const addCondition = (rule: Rule): void => {
    patchRule(rule.id, {
      conditions: [...rule.conditions, { field: 'filename', op: 'contains', value: '' }],
    })
  }

  const patchCondition = (rule: Rule, index: number, patch: Partial<Condition>): void => {
    patchRule(rule.id, {
      conditions: rule.conditions.map((c, i) => (i === index ? { ...c, ...patch } : c)),
    })
  }

  const removeCondition = (rule: Rule, index: number): void => {
    patchRule(rule.id, {
      conditions: rule.conditions.filter((_, i) => i !== index),
    })
  }

  /* ---- import / export ---- */
  const exportRules = (): void => {
    const blob = new Blob([JSON.stringify({ rules: settings.rules }, null, 2)], {
      type: 'application/json',
    })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `smart-downloader-rules-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const importRules = async (file: File): Promise<void> => {
    setImportError('')
    let text: string
    try {
      text = await file.text()
    } catch {
      setImportError('Could not read that file.')
      return
    }

    const parsed = parseImport(text)
    if ('error' in parsed) {
      setImportError(parsed.error)
      return
    }

    const count = parsed.rules.length
    if (!confirm(`Replace all ${settings.rules.length} rule(s) with ${count} imported rule(s)?`)) {
      return
    }
    update((prev) => ({ ...prev, rules: parsed.rules }))
    setStatus(`Imported ${count} rule(s)`)
  }

  if (!loaded) {
    return <div className="loading">Loading…</div>
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <h1>Smart Downloader</h1>
          <span className="muted">
            {settings.rules.length} rule{settings.rules.length === 1 ? '' : 's'} ·{' '}
            {area === 'local' ? 'local storage' : 'synced'}
          </span>
        </div>
        <div className="topbar-actions">
          {status !== '' && <span className="pill pill-ok">{status}</span>}
          <label className="switch">
            <input
              type="checkbox"
              checked={settings.enabled}
              onChange={(e) => {
                update((p) => ({ ...p, enabled: e.target.checked }))
              }}
            />
            <span>Extension enabled</span>
          </label>
        </div>
      </header>

      {!settings.enabled && (
        <div className="banner">
          Master switch is off. Every download is left to the browser, and the preview
          below reflects this.
        </div>
      )}

      <main className="layout">
        {/* ---------------- rules ---------------- */}
        <section className="panel">
          <div className="panel-head">
            <h2>Rules</h2>
            <div className="row-gap">
              <button type="button" onClick={addRule}>
                + Add rule
              </button>
              <button type="button" className="ghost" onClick={exportRules}>
                Export
              </button>
              <button
                type="button"
                className="ghost"
                onClick={() => fileInputRef.current?.click()}
              >
                Import
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) void importRules(file)
                  e.target.value = ''
                }}
              />
            </div>
          </div>

          <p className="hint">
            Evaluated top to bottom, <strong>first match wins</strong>. Use ▲▼ to set
            priority.
          </p>

          {importError !== '' && (
            <div className="error" role="alert">
              <strong>Import failed.</strong> {importError}
              <button
                type="button"
                className="ghost tiny"
                onClick={() => {
                  setImportError('')
                }}
              >
                Dismiss
              </button>
            </div>
          )}

          {settings.rules.length === 0 && (
            <div className="empty">
              No rules yet. Downloads fall through to the fallback destination.
            </div>
          )}

          <ol className="rules">
            {settings.rules.map((rule, i) => {
              const isOpen = expanded.has(rule.id)
              const isWinner = rule.id === matchedRuleId
              return (
                <li
                  key={rule.id}
                  className={[
                    'rule',
                    rule.enabled ? '' : 'rule-off',
                    isWinner ? 'rule-win' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                >
                  <div className="rule-head">
                    <span className="prio" title={`Priority ${i + 1}`}>
                      {i + 1}
                    </span>

                    <div className="prio-buttons">
                      <button
                        type="button"
                        className="tiny"
                        disabled={i === 0}
                        title="Move up"
                        onClick={() => {
                          moveRule(i, -1)
                        }}
                      >
                        ▲
                      </button>
                      <button
                        type="button"
                        className="tiny"
                        disabled={i === settings.rules.length - 1}
                        title="Move down"
                        onClick={() => {
                          moveRule(i, 1)
                        }}
                      >
                        ▼
                      </button>
                    </div>

                    <label className="switch compact" title="Enabled">
                      <input
                        type="checkbox"
                        checked={rule.enabled}
                        onChange={(e) => {
                          patchRule(rule.id, { enabled: e.target.checked })
                        }}
                      />
                    </label>

                    <button
                      type="button"
                      className="rule-title"
                      onClick={() => {
                        toggleExpanded(rule.id)
                      }}
                      aria-expanded={isOpen}
                    >
                      <span className="caret">{isOpen ? '▾' : '▸'}</span>
                      <span className="rule-name">{rule.name || '(untitled)'}</span>
                      <code className="rule-dest">{rule.destination || '—'}</code>
                    </button>

                    {isWinner && <span className="pill pill-win">match</span>}
                    {rule.stopOnMatch === false && (
                      <span
                        className="pill pill-info"
                        title="Pass-through: this rule files the download, but any later matching rule overrides it. Use it as a default that more specific rules can refine."
                      >
                        pass-through
                      </span>
                    )}

                    <div className="row-gap">
                      <button
                        type="button"
                        className="ghost tiny"
                        onClick={() => {
                          duplicateRule(rule.id)
                        }}
                      >
                        Duplicate
                      </button>
                      <button
                        type="button"
                        className="ghost tiny danger"
                        onClick={() => {
                          deleteRule(rule)
                        }}
                      >
                        Delete
                      </button>
                    </div>
                  </div>

                  {isOpen && (
                    <div className="rule-body">
                      <div className="field">
                        <label htmlFor={`name-${rule.id}`}>Name</label>
                        <input
                          id={`name-${rule.id}`}
                          type="text"
                          value={rule.name}
                          onChange={(e) => {
                            patchRule(rule.id, { name: e.target.value })
                          }}
                        />
                      </div>

                      <div className="field">
                        <div className="label-row">
                          <label>Conditions</label>
                          <span className="muted tiny-text">
                            all must match (AND). A rule with none matches nothing
                          </span>
                        </div>

                        <div className="conds">
                          {rule.conditions.map((cond, ci) => (
                            <div className="cond" key={ci}>
                              <select
                                value={cond.field}
                                aria-label="Field"
                                onChange={(e) => {
                                  patchCondition(rule, ci, {
                                    field: e.target.value as MatchField,
                                  })
                                }}
                              >
                                {FIELDS.map((f) => (
                                  <option key={f} value={f}>
                                    {f}
                                  </option>
                                ))}
                              </select>

                              <select
                                value={cond.op}
                                aria-label="Operator"
                                disabled={cond.field === 'fileSize'}
                                title={
                                  cond.field === 'fileSize'
                                    ? 'fileSize compares numerically. Use >, <, >=, <= in the value'
                                    : undefined
                                }
                                onChange={(e) => {
                                  patchCondition(rule, ci, { op: e.target.value as MatchOp })
                                }}
                              >
                                {OPS.map((o) => (
                                  <option key={o} value={o}>
                                    {o}
                                  </option>
                                ))}
                              </select>

                              <input
                                type="text"
                                aria-label="Value"
                                placeholder={VALUE_PLACEHOLDER[cond.field]}
                                value={cond.value}
                                onChange={(e) => {
                                  patchCondition(rule, ci, { value: e.target.value })
                                }}
                              />

                              {cond.op === 'regex' && cond.field !== 'fileSize' && (
                                <input
                                  type="text"
                                  className="flags"
                                  aria-label="Regex flags"
                                  placeholder="i"
                                  value={cond.flags ?? ''}
                                  onChange={(e) => {
                                    patchCondition(rule, ci, { flags: e.target.value })
                                  }}
                                />
                              )}

                              <label className="switch compact" title="Negate (NOT)">
                                <input
                                  type="checkbox"
                                  checked={cond.negate ?? false}
                                  onChange={(e) => {
                                    patchCondition(rule, ci, { negate: e.target.checked })
                                  }}
                                />
                                <span className="tiny-text">not</span>
                              </label>

                              <button
                                type="button"
                                className="ghost tiny danger"
                                title="Remove condition"
                                onClick={() => {
                                  removeCondition(rule, ci)
                                }}
                              >
                                ✕
                              </button>
                            </div>
                          ))}
                        </div>

                        <button
                          type="button"
                          className="ghost tiny"
                          onClick={() => {
                            addCondition(rule)
                          }}
                        >
                          + Add condition
                        </button>
                      </div>

                      <div className="field">
                        <label htmlFor={`dest-${rule.id}`}>Destination template</label>
                        <input
                          id={`dest-${rule.id}`}
                          type="text"
                          className="mono"
                          placeholder="Media/TV/{site}/{yyyy}/{name}"
                          value={rule.destination}
                          onChange={(e) => {
                            patchRule(rule.id, { destination: e.target.value })
                          }}
                        />
                        <TokenHelp />
                      </div>

                      <div className="field-row">
                        <div className="field">
                          <label htmlFor={`conflict-${rule.id}`}>On conflict</label>
                          <select
                            id={`conflict-${rule.id}`}
                            value={rule.conflictAction}
                            onChange={(e) => {
                              patchRule(rule.id, {
                                conflictAction: e.target.value as ConflictAction,
                              })
                            }}
                          >
                            {CONFLICT_ACTIONS.map((c) => (
                              <option key={c} value={c}>
                                {c}
                              </option>
                            ))}
                          </select>
                        </div>

                        <label className="switch">
                          <input
                            type="checkbox"
                            checked={rule.stopOnMatch !== false}
                            onChange={(e) => {
                              patchRule(rule.id, { stopOnMatch: e.target.checked })
                            }}
                          />
                          <span>
                            Stop on match
                            <span className="muted tiny-text">
                              {' '}
                              When off, a later matching rule can override this one.
                            </span>
                          </span>
                        </label>
                      </div>
                    </div>
                  )}
                </li>
              )
            })}
          </ol>
        </section>

        {/* ---------------- sidebar ---------------- */}
        <aside className="side">
          <section className="panel">
            <div className="panel-head">
              <h2>Live preview</h2>
              <button
                type="button"
                className="ghost tiny"
                onClick={() => {
                  setSample(DEFAULT_SAMPLE)
                }}
              >
                Reset
              </button>
            </div>
            <p className="hint">
              Runs the real rules engine against your unsaved edits.
            </p>

            <div className="field">
              <label htmlFor="s-filename">Filename</label>
              <input
                id="s-filename"
                type="text"
                className="mono"
                value={sample.filename}
                onChange={(e) => {
                  setSample((s) => ({ ...s, filename: e.target.value }))
                }}
              />
            </div>
            <div className="field">
              <label htmlFor="s-url">Source URL</label>
              <input
                id="s-url"
                type="text"
                className="mono"
                value={sample.url}
                onChange={(e) => {
                  setSample((s) => ({ ...s, url: e.target.value }))
                }}
              />
            </div>
            <div className="field-row">
              <div className="field">
                <label htmlFor="s-mime">MIME</label>
                <input
                  id="s-mime"
                  type="text"
                  className="mono"
                  value={sample.mime}
                  onChange={(e) => {
                    setSample((s) => ({ ...s, mime: e.target.value }))
                  }}
                />
              </div>
              <div className="field">
                <label htmlFor="s-size">Size</label>
                <input
                  id="s-size"
                  type="text"
                  className="mono"
                  placeholder="1.4GB (blank = unknown)"
                  value={sample.size}
                  onChange={(e) => {
                    setSample((s) => ({ ...s, size: e.target.value }))
                  }}
                />
              </div>
            </div>

            <dl className="facts">
              <dt>extension</dt>
              <dd className="mono">{facts.extension || '—'}</dd>
              <dt>site</dt>
              <dd className="mono">{facts.site || '—'}</dd>
              <dt>fileSize</dt>
              <dd className="mono">
                {facts.fileSize < 0 ? 'unknown (-1)' : `${facts.fileSize.toLocaleString()} B`}
              </dd>
            </dl>

            <div className="result">
              <div className="result-row">
                <span className="muted">Winner</span>
                {result.rule ? (
                  <span className="pill pill-win">{result.rule.name || '(untitled)'}</span>
                ) : result.path ? (
                  <span className="pill">fallback destination</span>
                ) : (
                  <span className="pill pill-muted">no match, browser default</span>
                )}
              </div>
              <div className="result-row">
                <span className="muted">Path</span>
                <code className="path">{result.path ?? '(browser decides)'}</code>
              </div>
              <div className="result-row">
                <span className="muted">On conflict</span>
                <code>{result.conflictAction}</code>
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2>Global</h2>
            </div>

            <div className="field">
              <label htmlFor="fallback">Fallback destination</label>
              <input
                id="fallback"
                type="text"
                className="mono"
                placeholder="(empty = leave browser default)"
                value={settings.fallbackDestination}
                onChange={(e) => {
                  update((p) => ({ ...p, fallbackDestination: e.target.value }))
                }}
              />
              <span className="muted tiny-text">
                Used when no rule matches. Tokens work here too.
              </span>
            </div>

            <div className="field">
              <label htmlFor="historyLimit">History limit</label>
              <input
                id="historyLimit"
                type="number"
                min={0}
                step={10}
                value={settings.historyLimit}
                onChange={(e) => {
                  const n = Number.parseInt(e.target.value, 10)
                  update((p) => ({
                    ...p,
                    historyLimit: Number.isNaN(n) || n < 0 ? 0 : n,
                  }))
                }}
              />
              <span className="muted tiny-text">Entries kept in the history view.</span>
            </div>

            <label className="switch">
              <input
                type="checkbox"
                checked={settings.notifyOnFile}
                onChange={(e) => {
                  update((p) => ({ ...p, notifyOnFile: e.target.checked }))
                }}
              />
              <span>Notify each time a rule files something</span>
            </label>
          </section>
        </aside>
      </main>
    </div>
  )
}

function TokenHelp(): React.JSX.Element {
  return (
    <details className="tokens">
      <summary>Template tokens</summary>
      <dl>
        {TOKENS.map(([token, desc]) => (
          <div className="token" key={token}>
            <dt>
              <code>{token}</code>
            </dt>
            <dd className="muted">{desc}</dd>
          </div>
        ))}
      </dl>
      <p className="muted tiny-text">
        A template ending in a folder gets the filename appended automatically. Unknown
        tokens are left as-is so typos stay visible.
      </p>
    </details>
  )
}
