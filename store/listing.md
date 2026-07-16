# Chrome Web Store listing

Paste-ready copy for the developer dashboard.

## Name (45 max)
Smart Downloader

## Summary (132 max)
Files your downloads into folders automatically, using rules you write. No more save dialog.

## Category
Workflow & Planning

## Language
English

## Detailed description
Set up rules once and every download lands in the right folder.

Match on file extension, source site, filename pattern, MIME type or file size,
then send the file wherever you want with a path template like:

    Media/TV/{site}/{yyyy}/{name}

WHAT IT DOES

- Rules run top to bottom, first match wins. Reorder them to set priority.
- A live preview runs the real rules engine against a sample download and shows
  which rule wins and the exact path, before you save.
- Find files on a page: images, video, audio, documents and archives, with
  filtering and bulk select.
- Queue with pause, resume, cancel and retry.
- History of what was filed, by which rule, and where it went.
- Right-click any link or image to download it through your rules.

TEMPLATE TOKENS

{name} {basename} {ext} {site} {host} {yyyy} {mm} {dd} {hh} {date}

PRIVACY

No analytics. No tracking. No accounts. Nothing leaves your browser.
The extension requests no host permissions, so it has no standing access to the
sites you visit. Page scanning runs only when you click the button, on the tab
you are looking at.

NOTE ON FOLDERS

Browsers do not let extensions write outside your Downloads folder. This is a
browser security rule, not a limitation of this extension. Rules can file into
any subfolder of Downloads. To save onto a NAS or network share, point your
browser's download location at it and the folders will follow.

Open source: https://github.com/ryzendigo/smart-downloader

## Permission justifications
(The dashboard asks for one per permission. These must be specific or review
bounces them.)

downloads
  Core function. The extension listens for a download starting and rewrites the
  target path according to the user's rules. Without it the extension cannot do
  anything at all.

storage
  Stores the user's rules and download history locally, and syncs rules across
  the user's own browsers via chrome.storage.sync.

scripting
  Injects the page scanner into the current tab when the user clicks "Find on
  page". Injection is on demand only, never automatic.

activeTab
  Grants temporary access to the tab the user is looking at when they click the
  extension, so the scanner can list downloadable files. Used instead of host
  permissions specifically to avoid standing access to every site.

contextMenus
  Adds the "Download with Smart Downloader" item to the right-click menu for
  links, images, video and audio.

notifications
  Optional, off by default. Shows a notification naming the rule that filed a
  download, when the user turns it on in options.

## Single purpose statement
Smart Downloader files browser downloads into folders automatically according to
rules configured by the user. Every feature (rules, preview, page scanner, queue,
history, context menu) exists to route downloads to the correct destination.

## Data usage disclosures
- Does NOT collect personally identifiable information
- Does NOT collect health information
- Does NOT collect financial information
- Does NOT collect authentication information
- Does NOT collect personal communications
- Does NOT collect location
- Does NOT collect web history
- Does NOT collect user activity
- Does NOT collect website content
- Code is NOT sold to third parties
- Code is NOT used for purposes unrelated to the single purpose
- Code is NOT used to determine creditworthiness

## Assets still needed
- [ ] At least 1 screenshot, 1280x800 or 640x400 PNG/JPEG. Up to 5.
      Suggested: options page with a rule matching in the preview; the popup
      queue; the page scanner with results.
- [ ] Small promo tile 440x280 PNG (optional but recommended)
- [ ] Privacy policy URL (required because the extension has a privacy practices
      section). A section in the GitHub README is acceptable.
