import type { Rule } from './types'

/**
 * Shipped on first run so a new install does something useful immediately and
 * demonstrates the template syntax. All disabled=false but deliberately
 * conservative: they only sort into subfolders of the download directory.
 */
export const STARTER_RULES: Rule[] = [
  {
    id: 'preset-images',
    name: 'Images',
    enabled: true,
    conditions: [{ field: 'mime', op: 'startsWith', value: 'image/' }],
    destination: 'Images/{yyyy}-{mm}',
    conflictAction: 'uniquify',
  },
  {
    id: 'preset-video',
    name: 'Video',
    enabled: true,
    conditions: [{ field: 'mime', op: 'startsWith', value: 'video/' }],
    destination: 'Video/{site}',
    conflictAction: 'uniquify',
  },
  {
    id: 'preset-audio',
    name: 'Audio',
    enabled: true,
    conditions: [{ field: 'mime', op: 'startsWith', value: 'audio/' }],
    destination: 'Audio/{site}',
    conflictAction: 'uniquify',
  },
  {
    id: 'preset-docs',
    name: 'Documents',
    enabled: true,
    conditions: [
      { field: 'extension', op: 'regex', value: '^(pdf|docx?|xlsx?|pptx?|odt|epub|mobi|txt|csv)$' },
    ],
    destination: 'Documents/{yyyy}',
    conflictAction: 'uniquify',
  },
  {
    id: 'preset-archives',
    name: 'Archives',
    enabled: true,
    conditions: [
      { field: 'extension', op: 'regex', value: '^(zip|rar|7z|tar|gz|bz2|xz|iso)$' },
    ],
    destination: 'Archives',
    conflictAction: 'uniquify',
  },
  {
    id: 'preset-installers',
    name: 'Installers',
    enabled: true,
    conditions: [
      { field: 'extension', op: 'regex', value: '^(exe|msi|dmg|pkg|deb|rpm|appimage)$' },
    ],
    destination: 'Installers',
    conflictAction: 'uniquify',
  },
  {
    id: 'preset-tv',
    name: 'TV episodes (example)',
    // Off by default. It demos filename matching, and is not something that
    // should silently start moving media the moment you install.
    enabled: false,
    conditions: [{ field: 'filename', op: 'regex', value: 's\\d{1,2}e\\d{1,2}', flags: 'i' }],
    destination: 'Media/TV/{basename}',
    conflictAction: 'uniquify',
  },
]
