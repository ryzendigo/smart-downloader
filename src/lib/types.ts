/**
 * Shared type contract for Smart Downloader.
 * Background worker, options UI, popup, and sniffer all build against this file.
 */

/** How a condition compares its operand. */
export type MatchOp =
  | 'equals'
  | 'contains'
  | 'startsWith'
  | 'endsWith'
  | 'regex'

/** What part of the download a condition looks at. */
export type MatchField =
  | 'extension' // "mkv", normalised lowercase, no leading dot
  | 'filename' // "Show.S01E04.mkv", basename as proposed by the browser
  | 'site' // "example.com", host of the referrer or source
  | 'url' // full source URL
  | 'mime' // "video/x-matroska"
  | 'fileSize' // numeric; operand parsed as bytes

export interface Condition {
  field: MatchField
  op: MatchOp
  /** Compared case-insensitively for every field except `regex`, which honours `flags`. */
  value: string
  /** Regex flags, only meaningful when op === 'regex'. Defaults to 'i'. */
  flags?: string
  /** Invert this single condition. */
  negate?: boolean
}

export interface Rule {
  id: string
  name: string
  enabled: boolean
  /** All conditions must match (AND). OR is expressed with separate rules. */
  conditions: Condition[]
  /**
   * Destination path template, relative to the browser's download directory.
   * Supports tokens: {ext} {name} {basename} {site} {host} {yyyy} {mm} {dd} {hh} {date}
   * Example: "Media/TV/{site}/{yyyy}/{name}"
   */
  destination: string
  /** What to do when the target file already exists. */
  conflictAction: ConflictAction
  /** Stop evaluating further rules once this one matches. Default true. */
  stopOnMatch?: boolean
}

export type ConflictAction = 'uniquify' | 'overwrite' | 'prompt'

export interface Settings {
  rules: Rule[]
  /** Master switch. When false the extension files nothing and defers to the browser. */
  enabled: boolean
  /** Destination used when no rule matches. Empty string = leave browser default. */
  fallbackDestination: string
  /** Keep at most this many history entries. */
  historyLimit: number
  /** Show a notification each time a rule files something. */
  notifyOnFile: boolean
}

/** One filed download, for the history view. */
export interface HistoryEntry {
  id: string
  /** chrome.downloads item id, when known. */
  downloadId?: number
  filename: string
  destination: string
  url: string
  site: string
  /** Which rule matched, or null when the fallback/browser default applied. */
  ruleId: string | null
  ruleName: string | null
  bytes: number
  /** Epoch ms. */
  at: number
  state: DownloadState
  error?: string
}

export type DownloadState =
  | 'in_progress'
  | 'complete'
  | 'interrupted'
  | 'paused'

/** A candidate surfaced by the page sniffer. */
export interface SniffedItem {
  url: string
  filename: string
  kind: 'image' | 'video' | 'audio' | 'document' | 'archive' | 'other'
  /** Bytes, when the page exposed it; -1 when unknown. */
  bytes: number
  /** Where on the page it came from, for display. */
  origin: string
}

/** Result of running the rules engine against a download. */
export interface MatchResult {
  rule: Rule | null
  /** Final relative path, or null to leave the browser's suggestion alone. */
  path: string | null
  conflictAction: ConflictAction
}

/** The normalised facts a download presents to the rules engine. */
export interface DownloadFacts {
  filename: string
  extension: string
  site: string
  url: string
  mime: string
  fileSize: number
  /** Injected for deterministic date tokens/testing. */
  now: Date
}

export const DEFAULT_SETTINGS: Settings = {
  rules: [],
  enabled: true,
  fallbackDestination: '',
  historyLimit: 500,
  notifyOnFile: false,
}
