import { beforeEach, describe, expect, it, vi } from 'vitest'

type Listener = (item: unknown, suggest: (s?: unknown) => void) => unknown

function stubChrome(settings: unknown, delayMs: number) {
  let onDetermining: Listener = () => undefined
  const noop = { addListener: () => {} }
  const get = async () => {
    await new Promise((r) => setTimeout(r, delayMs))
    return { settings }
  }
  ;(globalThis as any).chrome = {
    storage: {
      sync: { get, set: async () => {} },
      local: { get, set: async () => {} },
      onChanged: noop,
    },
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
  return () => onDetermining
}

describe('background cold start', () => {
  beforeEach(() => vi.resetModules())

  it('files the download that wakes the worker', async () => {
    const rule = {
      id: 'r1', name: 'PDFs', enabled: true, destination: 'Docs',
      conditions: [{ field: 'extension', op: 'equals', value: 'pdf' }],
    }
    const { DEFAULT_SETTINGS } = await import('../src/lib/types')
    const getListener = stubChrome({ ...DEFAULT_SETTINGS, enabled: true, rules: [rule] }, 20)
    await import('../src/background/index')
    const suggest = vi.fn()
    const ret = getListener()({ id: 1, filename: '/tmp/a.pdf', url: 'https://x.com/a.pdf' }, suggest)
    expect(ret).toBe(true)
    await vi.waitFor(() => expect(suggest).toHaveBeenCalled())
    expect(suggest.mock.calls[0]?.[0]).toBeDefined()
  })
})
