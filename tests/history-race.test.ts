import { beforeEach, describe, expect, it, vi } from 'vitest'

type Listener = (item: unknown, suggest: (s?: unknown) => void) => unknown

// Storage stub with real read/write latency, so overlapping read-modify-write
// cycles interleave the way they do in a browser.
function stubChrome(settings: unknown) {
  const data: Record<string, unknown> = { settings }
  let onDetermining: Listener = () => undefined
  const noop = { addListener: () => {} }
  const tick = () => new Promise((r) => setTimeout(r, 5))
  const area = {
    get: async (k: string) => {
      const snap = { [k]: structuredClone(data[k]) }
      await tick()
      return snap
    },
    set: async (o: Record<string, unknown>) => {
      await tick()
      Object.assign(data, structuredClone(o))
    },
  }
  ;(globalThis as any).chrome = {
    storage: { sync: area, local: area, onChanged: noop },
    runtime: { onStartup: noop, onInstalled: noop, getURL: (p: string) => p, onMessage: noop },
    downloads: {
      onDeterminingFilename: { addListener: (l: Listener) => (onDetermining = l) },
      onChanged: noop,
      onErased: noop,
    },
    notifications: { create: () => {} },
    contextMenus: { onClicked: noop, create: () => {}, removeAll: (cb?: () => void) => cb?.() },
    commands: { onCommand: noop },
  }
  return { listener: () => onDetermining, data }
}

describe('history writes', () => {
  beforeEach(() => vi.resetModules())

  it('keeps every entry when downloads start at the same moment', async () => {
    const rule = {
      id: 'r1', name: 'PDFs', enabled: true, destination: 'Docs',
      conditions: [{ field: 'extension', op: 'equals', value: 'pdf' }],
    }
    const { DEFAULT_SETTINGS } = await import('../src/lib/types')
    const env = stubChrome({ ...DEFAULT_SETTINGS, enabled: true, rules: [rule], historyLimit: 50 })
    await import('../src/background/index')
    await new Promise((r) => setTimeout(r, 50)) // let settings prime
    for (let i = 1; i <= 5; i++) {
      env.listener()({ id: i, filename: `/tmp/${i}.pdf`, url: `https://x.com/${i}.pdf` }, () => {})
    }
    await new Promise((r) => setTimeout(r, 200))
    expect((env.data.history as unknown[] | undefined)?.length).toBe(5)
  })
})
