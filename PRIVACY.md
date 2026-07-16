# Privacy Policy

**Smart Downloader**
Last updated: 16 July 2026

## Short version

Smart Downloader collects nothing, sends nothing, and talks to no servers. There
is no analytics, no telemetry, no tracking, and no account.

## What is stored

Everything the extension stores stays in your own browser, through the standard
`chrome.storage` API:

* **Your rules** (conditions and destination templates). Stored in
  `chrome.storage.sync`, so they follow your browser profile across your own
  signed-in browsers. If your rule set is too large for the sync quota, it falls
  back to `chrome.storage.local` and stays on that machine only.
* **Download history** (filename, destination, source host, which rule matched,
  size, timestamp). Stored in `chrome.storage.local`. It never leaves the device.
  It is capped, oldest entries are dropped, and you can clear it at any time from
  the options page.
* **Settings** (master switch, fallback folder, history limit, notification
  preference).

## What is not collected

* No personally identifiable information
* No authentication details, passwords, or cookies
* No browsing or web history
* No page content
* No location
* No usage or activity analytics

## Network activity

None. The extension makes no network requests of its own. It has no server, no
backend, and no third-party services. Downloads themselves are performed by your
browser, directly to whatever site you chose to download from, exactly as they
would be without the extension installed.

## Permissions and why they exist

* **downloads** – the core function: rewriting the save path of a download
  according to your rules.
* **storage** – saving your rules, settings and history, as described above.
* **scripting** – injecting the page scanner into the current tab, only when you
  click "Find on page".
* **activeTab** – temporary access to the tab you are looking at when you invoke
  the extension. This is used deliberately *instead of* host permissions, so the
  extension has no standing access to the sites you visit.
* **contextMenus** – the right-click "Download with Smart Downloader" item.
* **notifications** – optional and off by default. When enabled, shows a local
  notification naming the rule that filed a download.

## Data sharing

There is nothing to share. No data is transmitted, sold, or disclosed to anyone,
because no data is collected.

## Removing your data

Uninstalling the extension removes everything it stored. History can also be
cleared from the options page at any time without uninstalling.

## Source

The full source is public at
<https://github.com/ryzendigo/smart-downloader> and every claim above can be
verified by reading it.

## Contact

Open an issue at <https://github.com/ryzendigo/smart-downloader/issues>.
