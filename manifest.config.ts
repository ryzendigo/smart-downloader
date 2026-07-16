import { defineManifest } from '@crxjs/vite-plugin'
import pkg from './package.json'

export default defineManifest({
  manifest_version: 3,
  name: 'Smart Downloader',
  version: pkg.version,
  description:
    'Automatically files downloads into folders using your own rules. Queue, sniffer, and history included.',

  permissions: [
    'downloads',
    'storage',
    'scripting',
    'activeTab',
    'contextMenus',
    'notifications',
  ],

  // No blanket <all_urls>: the sniffer injects on demand via activeTab (user gesture),
  // so the extension never gets standing read access to every site you visit.
  host_permissions: [],

  background: {
    service_worker: 'src/background/index.ts',
    type: 'module',
  },

  options_ui: {
    page: 'src/options/index.html',
    open_in_tab: true,
  },

  action: {
    default_title: 'Smart Downloader',
    default_popup: 'src/popup/index.html',
  },

  icons: {
    '16': 'icons/icon16.png',
    '48': 'icons/icon48.png',
    '128': 'icons/icon128.png',
  },

  // Valid Firefox manifest key, absent from CRXJS's Chrome-shaped ManifestV3Export
  // type. Chrome ignores unknown top-level keys, so shipping it in both builds is
  // safe; the cast is purely to satisfy the type.
  ...({
    browser_specific_settings: {
      gecko: {
        id: 'smart-downloader@users.noreply.github.com',
        strict_min_version: '115.0',
      },
    },
  } as Record<string, unknown>),
})
