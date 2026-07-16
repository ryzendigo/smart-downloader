# Smart Downloader

A browser extension that files downloads into folders automatically, based on
rules you write. Set it up once and stop using the save dialog.

Chrome, Edge, Brave, Firefox. Manifest V3.

## Why

Chrono Download Manager did this well and has been unmaintained for years. It was
also built on Manifest V2, which Chrome has now retired. This covers the same
ground on MV3, minus download acceleration (see the bottom of this file for why).

## Features

* Rules matching on file extension, source site, filename regex, MIME type, or
  file size. First match wins. Reorder with the arrow buttons to set priority.
* Path templates like `Media/TV/{site}/{yyyy}/{name}`.
* A live preview that runs the actual rules engine against a sample download and
  shows which rule wins and where the file lands, before you save anything.
* A page scanner that finds images, video, audio, documents and archives on the
  current page, with filtering and bulk select.
* Queue with pause, resume, cancel and retry.
* History of what was filed, by which rule, and where.
* Right-click any link or image to download it through your rules.

## Install

```bash
npm install
npm run build
```

Chrome, Edge, Brave:

1. Open `chrome://extensions`
2. Turn on Developer mode
3. Load unpacked, and pick the `dist/` folder

Firefox:

1. Open `about:debugging#/runtime/this-firefox`
2. Load Temporary Add-on, and pick `dist/manifest.json`

`npm run zip` packages `dist/` for store submission.

## Downloads folder limitation

Extensions cannot write outside the browser's download directory. This is a
browser security boundary. The `chrome.downloads` API only takes paths relative
to that directory, and rejects absolute paths, `../` escapes and network paths.

So rules can file into `Downloads/Media/TV/`, but cannot target `/mnt/tiger` or
`\\server\share` directly.

Two ways around it:

**Point the browser's download directory at the network share.** Every folder
the rules create then lands there. Map the share to a drive letter on Windows and
set the download location to `Z:\Downloads`, or mount it on Linux/macOS and point
at the mountpoint. The catch is that partial `.crdownload` files stream over the
network as they download, so a slow or flaky link makes this worse than
downloading locally.

**File locally and sync afterwards.** Rules sort into local folders, and a watch
job moves things onward. Downloads stay fast and survive the network being down.

## Template tokens

| Token | Expands to | Example |
|---|---|---|
| `{name}` | full filename | `Show.S01E04.mkv` |
| `{basename}` | filename without extension | `Show.S01E04` |
| `{ext}` | extension, no dot, lowercase | `mkv` |
| `{site}` / `{host}` | source host, `www.` stripped | `example.com` |
| `{yyyy}` `{mm}` `{dd}` `{hh}` | date parts | `2026` `07` `16` `18` |
| `{date}` | ISO date | `2026-07-16` |

A template without `{name}` or `{basename}` is treated as a folder, and the
filename gets appended. Unknown tokens are left as-is, so typos show up in the
preview instead of silently expanding to nothing.

## How rules work

Rules run top to bottom and the first match wins. Conditions inside a rule are
ANDed together, so use separate rules for OR.

A few behaviours worth knowing:

* A rule with no conditions never matches. It is assumed to be half-written.
* "Stop on match" is on by default. Turning it off makes the rule an overridable
  default: it still files the download, but a later matching rule beats it.
* A broken regex matches nothing rather than throwing away the download.
* Size conditions take `> 500MB`, `<= 1.5gb`, `= 1024`. File size is often
  unknown when the filename is decided, and unknown sizes never match.

## Layout

```
src/
  lib/
    types.ts      shared types, everything builds against this
    rules.ts      matching, templating, path sanitising
    presets.ts    starter rules, seeded on first install
    storage.ts    chrome.storage wrapper, sync with local fallback
  background/
    index.ts      service worker: filename hook, history, context menu
  options/        rule editor and live preview
  popup/          queue, history, page scanner tab
  sniffer/        page scanner
tests/            67 tests over the engine and presets
```

### If you are changing this

**The filename hook is synchronous.** `chrome.downloads.onDeterminingFilename`
gives you one shot at calling `suggest()`. MV3 kills the service worker after
about 30 seconds idle, so settings live in a module-scope cache refreshed from
`chrome.storage.onChanged`. Make that path await on storage and downloads will
intermittently file to the browser default, which looks like random breakage.

**Path sanitising is security critical.** `sanitizePath` strips `..` segments and
absolute roots, scrubs illegal characters, and handles Windows reserved names.
Templates expand before sanitising, so a filename like `../../../../etc/cron.d/x`
coming through `{name}` still cannot escape the download directory. The tests
cover this. Keep them.

**Permissions are minimal on purpose.** No `host_permissions`. The page scanner
injects on demand through `activeTab`, so the extension never holds standing read
access to every site you visit.

## Development

```bash
npm run dev        # Vite with HMR, load dist/ unpacked
npm test           # 67 tests
npm run typecheck  # tsc --noEmit
npm run build      # typecheck then production build
```

TypeScript strict, React 19, Vite 8, CRXJS 2, Vitest.

## No download acceleration

Chrono did segmented multi-threaded downloads by handling the transfer itself.
MV3 extensions cannot write arbitrary bytes to disk, so the browser owns the
transfer and there is no way to split it. Doing it properly needs a native
messaging host, which means shipping a local binary and a much worse install
story. Everything else is here.

## License

MIT
