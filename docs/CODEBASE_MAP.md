# Codebase Map

## Overview

Markdown Preview GH restyles VS Code's built-in Markdown preview to match
GitHub's rendering: GitHub's own CSS for typography, spacing, tables, and
code blocks, plus GitHub-Flavored Markdown behaviors (alerts, task lists,
emoji shortcodes) and RTL support. It also adds per-file layout preferences,
export/print commands (baking Mermaid diagrams into the exported page as
static SVG), keeps Mermaid diagrams in sync with the preview theme, and
renders them with the same themes the mermaid.js.org website uses.

The extension hooks into the built-in preview through three contribution
points in `package.json`:

- `markdown.previewStyles` - stylesheets VS Code injects into every preview
  (`overrides.css`, `preview-base.css`, the theme files, the syntax
  highlighting theme, `image-viewer.css`, and `block-image.css`).
- `markdown.previewScripts` - `dist/mermaid-preview.js`, a small classic
  script that runs inside the preview webview and loads the Mermaid
  library lazily from `dist/mermaid/` (see the preview script section),
  `dist/image-viewer.js`, the zoomable viewer of images and diagrams, and
  `dist/block-image.js`, which copies a clicked block as a PNG image.
- `markdown.markdownItPlugins` - lets `activate` return an
  `extendMarkdownIt(markdownIt)` function that receives the preview's Markdown-it
  instance.

## Theme model

The preview supports exactly two GitHub themes (`light`, `dark`) and one
setting, `markdown-preview-gh.colorTheme`, with the modes `auto` (match the
editor's light/dark color theme), `dark`, and `light`. The active theme is
implied by the mode, so the render wrapper carries a single
`data-theme-mode` attribute. A per-file override (`Auto` / `Dark` / `Light`)
stored in the workspace state takes priority over the global mode; a per-file
`Auto` follows the editor's theme even when the global mode is pinned.

## Directory layout

- `src/` - TypeScript sources (`*.mts`) of the extension, the preview script
  (`src/preview/`), and the hand-written stylesheets (`src/styles/`).
- `dist/` - generated, gitignored runtime files: the esbuild bundles, the
  copied stylesheets, and the generated theme stylesheets. `main` in
  `package.json` points at `dist/extension.js` and `browser` at
  `dist/extension-web.js`; `extensionKind` is `["workspace"]`, so in a remote
  window the extension runs on the remote machine, where the workspace files
  and the headless browser coexist.
- `build/` - TypeScript build scripts (`*.mts`): the theme pipeline, the
  bundler script, and the committed snapshot (`palettes/*.json`,
  `base-styles.css`).
- `test/` - unit tests (`*.test.mts`) for every runtime module, pipeline
  module, and the bundle output, run by the built-in `node:test` runner
  directly on the TypeScript sources. `desktop-harness.mts`, `disk-uri.mts`,
  and `isolated-temp.mts` are test support, not tests.
- `e2e/` - UI tests (`*.spec.ts`, `helpers.mts`, `fixtures/`) driven by
  Playwright's Electron launcher against a real VS Code window
  (`npm run test:e2e`); `playwright.config.ts` configures them.
- `tsconfig.json` - type checking only (`noEmit`).
- `docs/` - `CODEBASE_MAP.md` and `guide/`, the user guides that the README
  links to (preferences, copy as an image, the image viewer, export and
  print, export without the save dialog, and troubleshooting). None of it is
  packed into the extension (`.vscodeignore` excludes `docs/`).
- `CONTRIBUTING.md` - how to set up, build, test, and commit; it points here
  for the code structure.
- `images/` - marketplace and README assets.
- `.husky/` - git hooks: `pre-commit` (lint-staged, typecheck, tests) and
  `commit-msg` (commitlint). Installed by the `prepare` script.
- `commitlint.config.js` - conventional-commit rules: required scope, fixed
  type list, and scope definitions as [name, description, files] triples
  that a commit-message generator uses to map changed files to scopes.
- `cliff.toml` - git-cliff configuration that generates `CHANGELOG.md`.
- `.prettierrc` / `.prettierignore` - formatter configuration; the snapshot
  files fetched from GitHub are excluded from formatting.

## Preview architecture

### Render wrapper

The plugin in `src/markdown-plugin.mts` overrides `markdownIt.renderer.render` and
wraps the rendered HTML:

```html
<div class="mpgh-body" dir="ltr|rtl|auto" data-vscode-context='{"resource":"<uri>","mpghWidth":"...","mpghDirection":"...","mpghTheme":"..."}' data-theme-mode="auto|dark|light">
    <div class="mpgh-content" data-content-width="narrow|normal|wide|full">...rendered Markdown...</div>
</div>
```

- `.mpgh-body` is the root container the generated stylesheets scope
  themselves to.
- `data-theme-mode` selects the active theme; `.mpgh-content` and
  `data-content-width` drive the layout overrides in `overrides.css`.
- `data-vscode-context` carries the document URI for the webview scripts and
  the effective width, direction, and theme of the document (`mpghWidth`,
  `mpghDirection`, `mpghTheme`), which the `when` clauses of the `Preferences`
  submenu read to show the check mark of the option in effect.

### Theme activation selectors

Each generated theme file activates its variables under two selectors: the
fixed-mode selector and the editor-following selector, e.g. for `light`:

```css
[data-theme-mode=light],
.vscode-body.vscode-light [data-theme-mode=auto] { ... }
```

The base element rules in `preview-base.css` are scoped to `.mpgh-body` and
consume those variables through `var(--...)`.

### Data flow

Settings and per-file preferences are read in the extension host (by
`preview-settings.mts` and the preference helpers in `extension.mts`),
passed to the plugin through `getRenderOptions`, and materialized as
attributes on the wrapper; the injected CSS and the preview script then read
those attributes. The exported/printed page uses the same markup, so the
same stylesheets style it unchanged.

## src/ modules

### extension.mts

The shared extension code. It is the only module with logic that imports
`vscode`, and it is reached through two thin entry files that export
`activate`:

- `extension-desktop.mts` - bundled for Node into `dist/extension.js`
  (`main` in `package.json`). It wraps `activate` and injects the Node-only
  `DesktopServices` (`servePage`, backed by `page-server.mts`).
  `activate(context, services?)` keeps them in `desktopServices`, which is
  `undefined` in the web bundle.
- `extension-web.mts` - bundled for the browser into `dist/extension-web.js`
  (`browser` in `package.json`). It never imports a Node built-in.

- `activate` registers the commands (one pair per option of the `Preferences`
  submenu from `preferences-menu.mts`, sharing `setPreferenceCommand`; the
  four block-image commands through `registerBlockImageCommands`), subscribes
  a configuration listener
  that refreshes the preview when one of the watched setting keys
  (`colorTheme`, `contentDirection`, `contentWidth`) changes, and returns
  `{ extendMarkdownIt }`, which installs the plugin from
  `markdown-plugin.mts`.
- `getRenderOptions(resource)` combines the global settings with the
  document's per-file overrides (stored in `workspaceState`) into the
  wrapper attributes, and is injected into the plugin.
- The export commands render the document with `markdown.api.render`, read
  every contributed stylesheet listed in the installed `package.json`
  (`readPreviewStyles`), build a standalone HTML page, store it under the
  extension's global storage, and open it in the default browser
  (`Open in Browser`) or with the print dialog (`Print...`). Documents
  containing Mermaid placeholders get the inline export bundle
  (`dist/mermaid-export.js`, read by `readMermaidExportBundle`) baked
  into the page, so the browser renders the diagrams itself and no
  temporary webview is ever opened. Dark pages also carry a light copy
  of every diagram and a print stylesheet that repaints the page with
  the light theme, so printing always produces light output while the
  visible page never changes. The page carries no `<base>` element: the
  rendered body goes through `resolveDocumentUrls` first, with the
  document's folder as the base (only for `file` documents).
- The `Export As...` submenu of the preview context menu
  (`markdown-preview-gh.exportAs`) lists `HTML Light Theme`, `HTML Dark
Theme`, and `PDF`; `PDF` is shown on desktop (`when: !isWeb`).
  `exportHtmlCommand` writes a self-contained HTML file
  pinned to the chosen theme through `vscode.workspace.fs`, so it also runs
  on VS Code for the Web. An argument `{ resource, target }` skips the
  save dialog (`resolveExportTarget`); without `target`, `showSaveDialog`
  suggests `<stem>.html` next to the Markdown file. The body goes through
  `prepareExportBody`, which only embeds local images (read through the
  injected `workspaceImageSource`); links and every other reference stay
  exactly as written. Images that stay links are not reported. After the
  file is written an information message names its location; in a local
  window it carries an `Open File` button that opens the file in the default
  browser (`announceExportedFile`), in a remote window it has no button
  because the file sits on the remote disk. Only a failed export is reported
  as an error.
- `registerBlockImageCommands(context)` registers `Copy This Table As PNG`,
  `Copy This Code Block As PNG`, `Copy This Diagram As PNG`, and `Copy This
Section As PNG` over `createBlockImageController` (see
  `block-image-command.mts`), and keeps the context key
  `markdownPreviewGh.canCopyBlockImage` in step with the preview command
  they depend on: it is recomputed at activation, again after 250, 1000,
  3000, and 8000 ms (the built-in Markdown extension may finish activating
  later), whenever `vscode.extensions.onDidChange` fires, and before every
  copy.

### workspace-trust.mts

The pure trust gate for the commands that build a standalone page. The
exported page has no content security policy and markdown-it runs with
`html: true`, so raw HTML such as `<script>` from the document would run in
the browser or the headless PDF renderer. `evaluateTrustGate(isTrusted)`
returns whether a gated command may run and the message shown when it may
not; `extension.mts` wraps `exportHtmlLight`, `exportHtmlDark`, `exportPdf`,
`openInBrowser`, and `print` with it, and the menus hide those commands with
the built-in `isWorkspaceTrusted` context key.

### block-image-protocol.mts

Pure, shared by the extension and the preview script (no `vscode` import).
It is the contract of the block-to-image copy: `blockKinds` (`table`,
`code`, `diagram`, `section`), the context values the page writes
(`mpghBlock`, `mpghIndex`), the availability key, the preview's internal
command id (`_markdown.copyImage`), the command id and the label of each
kind, the image scales (`blockImageScales` = 1, 1.5, 2, 2.5, 3,
`defaultBlockImageScale` = 1, `isBlockImageScale`), the corner radius
(`defaultBlockImageRadius` = 10, `blockImageRadiusMax` = 16 (the padding),
`isBlockImageRadius`: a whole number from 0 to the padding), `encodeCaptureId` /
`decodeCaptureId` (the `mpgh-capture:<kind>:<index>:<scale>:<radius>` id that
travels in the preview's `copyImage` message; any other id, the built-in
`image-N` ones and an id with a scale or radius outside the allowed list
included, decodes to `null`), `readBlockRequest`
(validates the argument VS Code passes to a block command: the resource, the
expected kind, and a non-negative integer index), and `isCopyImageAvailable`
(looks for the preview command in the list from `getCommands(false)`).

### block-image-command.mts

Pure, with the editor injected (`BlockImageHost`: `listCommands`,
`executeCommand`, `setAvailable`, `showError`, `readScale`, `readRadius`, and
the notice hooks `isScaleExplicit`, `scaleNoticeShown`,
`markScaleNoticeShown`, `showScaleNotice`, `openScaleSettings`).
`createBlockImageController` returns `refresh()` (recomputes availability and
writes the context key only when it changed) and `copy(kind, args)`. A copy
rejects a context that does not name its own kind, re-checks availability
first and tells the user when the preview command is gone, runs
`_markdown.copyImage` with
`{ id: mpgh-capture:<kind>:<index>:<scale>:<radius>, resource }` (the scale and
radius are read from the settings at every copy), and reports a failing
command with its message after re-checking availability.

After a copy that worked at the default scale (1), the controller shows a
one-time information notice ("Block images are copied at their actual size
(scale 1). VS Code zoom and your display scaling do not change it, so the
image can look smaller than the preview on your screen. To make it larger,
change \"Block Image Scale\" in the settings.", with an `Open Settings` action
that opens the setting). The notice is only for a
user who never wrote the setting (`isSettingExplicit`: user, workspace, or
folder value, even one equal to the default, counts as written), it is
remembered in `globalState` (`markdown-preview-gh.blockImageScaleNoticeShown`)
before it is shown, and a notice that cannot be remembered is not shown. The
reply of the user is not waited for.

The preview command is internal to VS Code's Markdown extension: it posts a
`copyImage` message to the preview page and the page's own handler ignores an
id that is not an image element, so the id carries the request to
`preview/block-image.mts` without rebuilding the page. When the command does
not exist the context key is `false`, every block entry disappears from the
context menu, and a command that still runs (a stale keybinding) shows
`Copying as an image is not available in this version of VS Code.`

### markdown-plugin.mts

The Markdown-it plugin, pure and unit-tested against a real Markdown-it
instance. `createGfmPlugin(getRenderOptions)` returns the plugin; the
injected provider returns `{ direction, width, themeMode }` for a document
URI. It installs:

- a core rule for GitHub-style alerts (`[!NOTE]` ... `[!CAUTION]`
  blockquotes render as colored callout boxes with icons; titles are
  localized to Arabic when the document direction is RTL),
- a core rule that turns `- [ ]` / `- [x]` items into disabled checkbox
  inputs,
- an inline rule that expands GitHub emoji shortcodes using
  `emoji-map.mts`,
- an inline rule, `github-dollar-brace`, registered before `text`, that keeps
  a `$` directly followed by `{` as plain text unless a `}$` closes it (a
  `$` that is escaped or doubled is left alone). It matches GitHub, where
  `add ${name} and ${time}` is text and `${x}$` is a formula, and it leaves
  every other `$` to VS Code's built-in math rule, which checks the character
  after a closing `$` but not the one before it,
- a `renderAttrs` override that drops block-level `dir` attributes, and
  `fence`/`code_block` renderer rules that force code blocks to LTR,
- the render override that adds the `mpgh-body` wrapper described above and
  tracks the current document's direction for the alert renderer. The
  wrapper's `data-vscode-context` also carries `mpghWidth`, `mpghDirection`,
  and `mpghTheme` (the effective values), which the `Preferences` submenu
  reads to mark the option in effect.

### preview-settings.mts

Pure configuration reader, unit-tested without a `vscode` mock. It exports
`CONFIG_SECTION`, the valid value lists (`THEME_MODES`,
`CONTENT_DIRECTIONS`, `CONTENT_WIDTHS`), the validation helper `pick`, and
the readers `readThemeSettings(configuration)` (returns `{ mode }`) and
`readLayoutSettings(configuration)` (returns `{ direction, width }`), and
`readImageSettings(configuration)` (returns `{ scale, radius }`: one of the
allowed block image scales, the actual size 1 for anything else, a number
written as text included, and the corner radius, a whole number from 0 to the
padding, the default 10 for anything else). `isSettingExplicit(configuration,
key)` tells whether the user
wrote a value at any level (it needs `inspect`, `InspectableConfiguration`). The
configuration object is injected through its `get(key)` method
(`ConfigurationReader`).

### color-mode.mts

Pure mode resolution for the wrapper attribute: `resolveColorMode(
globalMode, fileMode)` returns a valid per-file mode (`auto`/`light`/`dark`)
when present, otherwise the global mode unchanged; a per-file `auto` follows
the editor's theme whatever the global mode is. Exports `validColorModes`.

### preferences-menu.mts

The pure model of the `Preferences` submenu of the preview context menu: one
table of ten options in three groups (`Width`, `Direction`, `Theme`) with the
preference each stores, its labels, its two command ids, its `when` clauses,
and its menu group. Exports `preferenceOptions`, `preferencesSubmenuId`,
`preferencesSubmenuLabel`, `checkMark`, and `buildPreferenceContext`, which
turns the effective options of a document into the context values
`mpghWidth`, `mpghDirection`, and `mpghTheme`. Every option has a plain
command and a checked command (title ending with the check mark) that run the
same handler: a menu entry cannot show a check mark itself, so exactly one of
the two is visible, chosen by the context value of the preview page. It also
exports `githubFileContextKey` (`mpghGitHubFile`), the context value that shows
`Open File on GitHub`; unlike the preference values it is written only when it
is true (see `github-verdicts.mts`).

### preference-shortcuts.mts

Pure. `stepWidth(current, direction)` moves one preset along the widths
without wrapping; `resolvePreviewResource(tab, rendered)` and
`rememberRendered` find the document of the focused preview (the optional
`nameOf` argument of `resolvePreviewResource` reads the file name of a
document; the default cuts the URI text after the last `/`); `createNoticeStore`
holds the one-shot toast message a render picks up (expires after 5 s).

### github-verdicts.mts

Pure (no import): the store of the `Open File on GitHub` verdicts, one per
previewed document, with the check, the rebuild, and the log injected as a
`VerdictHost`. `createVerdictStore(host)` returns `verdictFor(resource)` (the
verdict a render should carry: `true`, `false`, or `undefined` while the first
check runs; the first call starts the check), `recheckAll(reason)`, and
`recheck(resource, reason)`. A rebuild is requested only when an answer differs
from what the last render of that document carried, one pause of
`rebuildDelayMs` (250 ms) after the first such change, shared by all of them.
A failed check keeps nothing and the next render asks again; requests for a
document whose check is running cost one more check. Documents that were never
rendered are never checked. The behavior around it is described with the
context menu entries below.

### emoji-map.mts

A static table (`emojiMap`) mapping every GitHub emoji shortcode to its
emoji character, consumed by the inline rule in `markdown-plugin.mts`.

### export-html.mts

Pure helpers for the standalone export page:

- `forceTheme(bodyHtml, mode)` - rewrites the root wrapper's
  `data-theme-mode` to the given `ThemeMode` (`light`/`dark`) and leaves the
  rest of the document (user content) untouched. Exports are pinned to
  `light` today; the pipeline already accepts both modes.
- `buildStandaloneHtml(options)` - assembles the complete page: escaped
  title, the inline stylesheet (sanitized against
  closing the `<style>` element), the theme-pinned `markdown-body` wrapper,
  the matching `color-scheme` meta and body class, an optional auto-print
  script, and an always-baked `@media print` rule forcing
  `print-color-adjust: exact` (with the `-webkit-` fallback) on
  `.mpgh-body pre` so the code-block background survives printing.
- `hasMathHtml(bodyHtml)` - reports whether the rendered body holds a
  formula (an element whose class list contains `katex` as a whole name).
  `buildStandaloneHtml` takes the optional `katexCss` and bakes it in only
  when this is true, so a page without formulas stays unchanged. Without that
  stylesheet the hidden accessibility copy of every formula (`.katex-mathml`)
  shows as plain text next to the drawing: the preview gets the rule from
  VS Code's own math extension, which a standalone page cannot reach.
  `readKatexCss` in `extension.mts` reads `dist/katex-export.css` for the
  three page builders (Open in Browser, the served page, and the embedded
  page of PDF and HTML export).
- `prepareMermaidHtml(bodyHtml)` - normalizes the Mermaid placeholders
  (`pre.mermaid` / `div.mermaid`, including the reclassified
  `mpgh-mermaid` class) of a rendered document: strips the
  `style="all: unset;"` fences carry (so an unrendered fence falls back to a
  normal code block) and reports whether the document contains any diagrams.
- `buildPrintLightThemeCss(css)` - copies every CSS block whose selector
  carries a light marker (`data-theme-mode=light`, `vscode-light`,
  `prefers-color-scheme: light`) into a `@media print` block with `light`
  flipped to `dark` in the selector, so printing a dark page produces
  light output. A light-styled block without such a marker is skipped and
  keeps its colors on paper.
- `exportFileName(sourceKey, displayName)` - stable, safe file name per
  source document (FNV-1a hash suffix), so repeated exports overwrite each
  other.
- `toLocalFileUri(uri)` - maps `vscode-userdata` URIs to `file` URIs for
  opening in external applications.

### url-resolution.mts

Pure link resolution for the exported page (no `vscode` import).
`resolveDocumentUrls(html, { documentDirUrl, workspaceFolderUrl })` rewrites
the URL attributes of `img[src|srcset]`, `source[src|srcset]`, `a[href]`,
`video[src|poster]`, and `audio[src]` with `new URL(ref, base)`, so the
page works without a `<base>` element (which would also break every
`#anchor`). A reference starting with `/` is a workspace-root path and
resolves against `workspaceFolderUrl` (it stays as is when the document has
no workspace folder); every other relative reference resolves against
`documentDirUrl`. The engine's output for a workspace path on Windows
(`/d:/ws/x.png`) becomes `file:///d:/ws/x.png`. An `<img>` that carries
`data-src` is resolved from that original path and its current `src` is
discarded, because the engine caches its tokens per document and writes
`src` once, so `src` can already hold a preview-only
`vscode-resource.vscode-cdn.net` URL. A tag-level
scanner handles double-quoted, single-quoted, and unquoted values, decodes
HTML entities before resolving and re-encodes after, and skips the content
of `pre`, `code`, `script`, `style`, and comments. In-page anchors
and references with a scheme stay untouched; a protocol-relative reference
(`//host/path`) gets the `https:` protocol (`completeProtocolRelative`),
because a page opened from disk would read it as `file://host/path`; a
single-letter scheme is a Windows drive (`D:/ws/x.png` becomes
`file:///D:/ws/x.png`). With an `undefined` base (untitled or virtual
documents) no path is resolved, but protocol-relative references are still
completed. `url()` inside inline `style` attributes is not rewritten.

`rewriteDocumentReferences(html, rewrite)` is the scanner behind it: it calls
`rewrite(reference, { tag, attribute })` for every URL-carrying attribute
(one call per `srcset` candidate) and `resolveDocumentReference(reference,
bases)` resolves a single reference. `resolveDocumentUrls` is the two
combined.

### page-server-routes.mts

Pure (no `vscode`, no Node import). The logic behind `Open in Browser` and
`Print...` in remote windows: `createPageToken(randomBytes)` builds a 128-bit
hex token from an injected random source, `pagePath` is the only served path
(`/<token>/index.html`), `matchPageRoute` accepts exactly that path (a query
string is ignored), and `chooseOpenMode(remoteName, canServe)` returns `file`
in a local window, `served` in a remote window with the server injected, and
`unsupported` otherwise. It also declares `ServedPage` and `DesktopServices`.

### page-server.mts

Desktop bundle only (imports `node:http` and `node:crypto`).
`startPageServer({ html })` listens on `127.0.0.1` on a random port and serves
the one page: `GET` and `HEAD` for the token path answer `200` with
`no-store` and `nosniff`, every other path answers `404`, other methods
`405`. It stops itself 60 seconds after it starts when nobody fetched the
page, 30 seconds after the last fetch, and on `dispose`. `closed` settles
when it has stopped.

In a remote window `exportDocumentCommand` renders the page like the local
path, but prepares the body with `prepareExportBody` (images embedded, links
as written, `//host` completed; a `file:///` link would name the wrong
machine), serves it, maps the address with `vscode.env.asExternalUri` (which
forwards the port), opens it with `openExternal`, and registers `dispose` in
`context.subscriptions`. A failed mapping or open disposes the server and
shows an error. Nothing is written to the remote disk. Images that stay links
are not reported for this temporary page.

`Open in Browser` and `Print...` share one flow in both window kinds:
`exportDocumentCommand` ignores a repeated click for the same document while
one export runs (`busy-guard.mts`), shows a progress notification during
`prepareAndOpenPage`, and then shows nothing more: the progress bar
disappears as soon as the browser was opened.

### headless/ (browser engine for PDF)

Drives an installed Chromium-based browser over the Chrome DevTools Protocol
on `--remote-debugging-pipe` (file descriptors 3 and 4): no WebSocket and no
npm dependency. `DesktopServices` carries `detectBrowser` and
`openHeadlessPage` next to `servePage`; `src/extension-desktop.mts` injects
them, so the web bundle never contains this code.

- `cdp-pipe.mts` - pure. `encodeMessage` and `createFrameDecoder` implement
  the NUL-delimited JSON framing (a message split across chunks, including
  inside a multi-byte character, is returned once complete).
  `createCdpClient(write)` correlates each `send(method, params, sessionId)`
  with its response by `id`, rejects on a protocol error, ignores events, and
  `close(reason)` rejects everything pending. `onEvent(listener)` delivers
  every protocol event (`method`, `params`, optional `sessionId`) and returns
  the function that unsubscribes.
- `load-tracker.mts` - pure. `createLoadTracker(sessionId)` consumes the
  events and `whenLoaded(loaderId)` resolves once the `Page.lifecycleEvent`
  named `load` of that navigation has arrived (even if it came first).
  `Page.navigate` answers when the document is committed, not loaded, so the
  engine waits for this event before it evaluates anything.
- `browser-locator.mts` - pure, with the file system, platform, environment,
  and `PATH` lookup injected. `locateBrowser(configuredPath, env)` returns
  `found` (`setting` or `detected`), `settingMissing` (a filled setting is
  never silently replaced), or `notFound`. Windows tries Edge, then Chrome,
  then Chromium; macOS tries the `/Applications` bundles; Linux walks
  `google-chrome`, `chromium`, `microsoft-edge` (and their variants) on
  `PATH`.
- `ready-marker.mts` - pure. `readyMarkerAttribute` (`data-mpgh-ready`) is
  the attribute an exported page sets on `<html>` when its diagrams are
  drawn; `buildReadyExpression(waitForMarker)` is the expression the engine
  evaluates (it waits for `load` and, for diagram pages, for the marker). The
  `MutationObserver` is created before the first check and the `load` event
  re-runs the same check, so a marker set at any moment is seen.
  `assertReady(reply)` rejects a `Runtime.evaluate` reply that carries
  `exceptionDetails` or whose value is not `true` (the protocol reports a
  script error as a normal reply).
- `headless-types.mts` - the `HeadlessPageOptions` and `HeadlessPage`
  declarations shared with the injected interface.
- `browser-process.mts` - desktop bundle only (`node:child_process`, `node:fs`,
  `node:os`, `node:path`). `detectBrowser`, `buildBrowserArguments`
  (`--headless=new --remote-debugging-pipe --edge-skip-compat-layer-relaunch
--password-store=basic --no-first-run --disable-extensions --disable-gpu
--user-data-dir=<temp>`; `--password-store=basic` stops Chrome on Linux from
  creating a desktop keyring, whose password dialog would block the export),
  and `startBrowserProcess`, which wires the pipes to a protocol client, keeps
  the tail of the browser's standard error, ignores pipe errors (a dying
  browser resets its pipes), and on an early exit closes the client with
  `describeBrowserExit` after the standard error has closed (at most 500 ms).
  Its `dispose` kills the process (forced after 2 seconds) and deletes the
  temporary profile. `--no-sandbox` is never passed.
- `browser-exit.mts` - pure. `createOutputTail(limit)` keeps the last 8192
  characters of a stream (UTF-8 split across chunks is decoded once complete);
  `isSandboxFailure(output)` recognizes `No usable sandbox` and
  `Failed to move to new namespace`; `describeBrowserExit(code, signal,
output)` names the exit code or the signal, then either explains a blocked
  Linux sandbox or quotes the last three output lines (at most 500
  characters). `createBrowserExitError` wraps that message in a
  `BrowserExitError` whose `sandboxBlocked` flag survives the client's
  rejection. `describePdfFailure(error)` builds the `Failed to export Markdown
as PDF: ...` notification and, for a blocked sandbox only, the single button
  `openGuideLabel` (`Open Troubleshooting Guide`); `guideUrlFor(label)` maps
  that button to `sandboxGuideUrl`, the absolute address of the Troubleshooting
  guide section, which `extension.mts` opens with `vscode.env.openExternal`.
  The address is never part of the message text.
- `headless-export.mts` - desktop bundle only. `openHeadlessPage({
executablePath, url, waitForMarker, timeoutMs, signal })` creates and
  attaches a target (flattened session), enables lifecycle events, navigates,
  waits for the `load` event of that navigation, then evaluates the readiness
  expression and checks its reply with `assertReady`, and returns a
  `HeadlessPage` whose `send` talks to that page. A timeout
  (default two minutes), an aborted signal, an early browser exit, or a
  failed navigation rejects and disposes the browser.

- `pdf-export.mts` - pure. `buildPdfParams()` (`printBackground`,
  `preferCSSPageSize`, no header or footer) and `printPageToPdf(page)`, which
  sends `Page.printToPDF`, decodes the payload, and rejects an empty reply or
  data that does not start with `%PDF-`.
- `machine-label.mts` - pure. `describeMachine(remoteName, host)` names the
  machine the extension runs on (`this computer`, `WSL: <distribution>`, the
  SSH host, container, Codespace, or tunnel machine, by host name) and says
  whether it is remote. `ssh-host.mts` (desktop bundle only, in `src/`, not
  in this folder) is the SSH alias resolver of Open File on GitHub, described
  with that feature. `host-info.mts` (desktop bundle only) reads the host
  name and `WSL_DISTRO_NAME`; it is injected as `readHostInfo`.
- `missing-browser.mts` - pure. `describeMissingBrowser(lookup, format,
machine)` builds the error text: it says where the search ran, and for a
  remote machine adds `(not on your local computer)` and `Install one there`,
  so it is not mistaken for the user's own computer (a wrong `browserPath` is
  named with its path too). Its buttons: `Open Settings`, `Export as HTML instead`, and, for PDF only,
  `Open in Browser (then Save as PDF)`. `followUpCommand(label, resource)`
  maps a button to the command it runs for the same document.

`markdown-preview-gh.export.browserPath` overrides the browser search.

`exportPdfCommand` (desktop only, registered for every window; the web bundle
reports that the command is unavailable) looks the browser up first; a
missing one shows the notification above and nothing else. Otherwise it asks
for the target (`resolveExportTarget` with a `PDF` filter, or the `target`
argument), shows a cancellable progress notification, and `renderPdfFile`
builds the page with `buildEmbeddedPage` (the same body as the HTML export,
always pinned to the light theme, local images embedded, links as written),
writes it to `globalStorage` as a temporary file, opens it with
`openHeadlessPage` (waiting for the ready marker only when the page carries
diagrams), prints it, and writes the PDF. The temporary page is always
deleted; a cancellation aborts the browser, writes nothing, and reports
nothing; a success announces the location like the HTML export; a repeated
click on the same document is ignored (`pdfGuard`).

The export page (`preview/mermaid-export.mts`) sets `data-mpgh-ready` on
`<html>` when its diagrams are drawn or have fallen back to code blocks.

### busy-guard.mts

Pure (no `vscode` import). `createBusyGuard().tryEnter(key)` returns a release
function, or `undefined` while the key is busy. A stale release never frees a
key that was entered again.

### image-embedding.mts

Pure (no `vscode` import, no `Buffer`). `loadImages(urls, source, maxBytes)`
reads each distinct URL once through the injected `ImageSource` (`size`,
`read`) and returns the data URIs plus the failures (unknown extension, over
the 20 MB cap, unreadable). `imageMimeType` maps png, jpg, jpeg, gif, webp,
svg, avif, bmp, and ico by extension; `isEmbeddableUrl` rejects `http`,
`https`, `data`, and other non-file schemes; `toBase64` encodes with `btoa`
in chunks.

### export-body.mts

Pure (no `vscode` import). `prepareExportBody(html, { bases, source })`
resolves each image reference only to find the file, and embeds the local
image sources (`img[src|srcset]`, `source[srcset]`) as data URIs. Every
other reference is returned exactly as written: links (`<a href>`, even to an
image file), internet and `data:` images, and images that could not be
embedded. An image that cannot be embedded gets its original path back
(`data-src` wins over a preview-only `src`). The final place of the file is
unknown, so no link is resolved for it; the one exception is a
protocol-relative reference (`//host/path`), which gets the `https:` protocol. `isUriString` tells a URI argument
from a file system path.

### preview/mermaid-preview.mts

The preview script, bundled by the build into a small classic script
(IIFE) `dist/mermaid-preview.js` (`markdown.previewScripts`). The built-in
diagram renderer never sees the diagrams: the Markdown-it plugin renames
their class to `mpgh-mermaid`, so this script owns the rendering
completely. It renders every diagram with the website theme for its type
and the preview brightness, and caches the finished SVG per brightness and
source: a render cycle only redraws diagrams whose source changed, and
cached diagrams are restored without parsing, so content updates never
flicker unchanged diagrams. It:

- loads the Mermaid library lazily with
  `import(new URL('mermaid/mermaid.esm.mjs', scriptSrc))` - the official
  ESM distribution `build/bundle.mts` copies into `dist/mermaid/`, loaded
  as on-demand chunks exactly like the built-in renderer. Bundling the
  whole library into one script crashes the webview with a V8
  out-of-memory (see PROJECT_NOTES),
- renders without a container argument (`mermaid.render(id, source)`):
  passing the block itself as the container makes the flowchart renderer
  read the source from the container's textContent and fail,
- reads each diagram source from `data-mpgh-mermaid-source` (stored by the
  Markdown-it plugin), because a rendered block contains SVG markup and
  the source is gone from the DOM,
- compares `data-mpgh-cache` keys (brightness + source) instead of markup
  when restoring cached SVGs: the browser normalizes innerHTML on read,
  so a markup comparison would rewrite and destroy every cached SVG on
  every update,
- re-runs on the `vscode.markdown.updateContent` event and on DOM
  mutations, coalescing bursts through a scheduled single run,
- persists finished SVGs to localStorage (capped by the pure
  `selectLargestCacheEntries` selector) and restores them instantly when
  VS Code rebuilds the webview after the preview tab was hidden,
- honours an explicit `markdown.mermaid.*` theme choice (anything but
  `vscode`), which replaces the per-diagram injection entirely.

### preview/image-viewer.mts

The zoomable viewer, bundled into the classic script (IIFE)
`dist/image-viewer.js` (`markdown.previewScripts`). One viewer serves both
content types: a click on an image (`.mpgh-content img`) or on the drawing
of a rendered diagram (`.mpgh-mermaid[data-mpgh-rendered="1"]`) opens it.
Nothing is added to the document content; the layer is created on click,
appended to `document.body` (outside the `.markdown-body` the preview
replaces on every update), and removed on close. It:

- opens with a click, except for images inside links, icon-sized content,
  and clicks with a modifier key (an existing text selection does not block
  it: a drag that selects text ends on a common ancestor, never on the
  image, so such a click resolves to no subject),
- shows a copy of the content at its natural size and positions it with a
  single `translate() scale()` transform: an `<img>` with the same source
  for images, a clone of the SVG for diagrams (the ids of the clone get a
  suffix so its markers never resolve through the hidden original),
- animates the open and close between the clicked element and the fitted
  view (a content-fit transform of the element's rectangle); content whose
  source is off screen fades, and `prefers-reduced-motion` disables every
  transition,
- fits raster images without enlarging them past their pixels and lets
  vector content (diagrams, SVG files) enlarge up to 4x while fitting;
  the zoom range is the fit up to 800%,
- zooms with the wheel and the trackpad pinch (a `ctrl` wheel) around the
  pointer, with a two-finger pinch that also pans, with the toolbar buttons,
  and with `+` / `-` / `0` / `1`; pans by dragging and with the arrow keys;
  toggles between the fit and the actual size on a double click (the
  event does not propagate, because the preview's own double click handler
  would otherwise jump to the editor),
- closes with `Esc`, the close button, or a click on the backdrop that is
  not the end of a drag,
- carries `data-theme-mode` of the preview wrapper, so the theme variables
  color the layer, and keeps its keyboard focus on the toolbar buttons
  (dialog semantics, focus restored on close),
- marks the layer with `data-vscode-context='{"mpghViewer":true}'`, which
  hides the extension's entries from the preview's context menu,
- writes the zoom label to a `data-label` attribute instead of text, so
  its updates never wake the Mermaid script's DOM observer.

The decisions live in two pure modules: `preview/viewer-eligibility.mts`
(`canOpenViewer`, `isZoomableSubject`, `isVectorImageSource`) and
`preview/viewer-geometry.mts` (fit, zoom around a point, pan limits, wheel
and pinch math, the double-click target, and the rectangle transforms of
the open and close animations).

### preview/block-image.mts

The block-to-image script, bundled into the classic script (IIFE)
`dist/block-image.js` (`markdown.previewScripts`). It does two jobs:

- **Tags the blocks.** Every table, code block (`pre` that is not a diagram),
  diagram placeholder (`.mpgh-mermaid`), and heading inside `.mpgh-content`
  gets `data-vscode-context='{"mpghBlock":"<kind>","mpghIndex":<n>}'`, where
  `n` is the position among elements of that kind. The values merge with those
  of the wrapper along the DOM path, so the menu entries test `mpghBlock` and
  the command argument carries `resource`, `mpghBlock`, and `mpghIndex`. The
  tagging runs on `vscode.markdown.updateContent` and on DOM mutations,
  throttled to one animation frame, and writes an attribute only when its
  value changed.
- **Answers the preview's `copyImage` message.** It reads the id
  (`decodeCaptureId`, which carries the scale and corner radius of the
  settings), resolves the block, draws it at that scale with those rounded
  corners, waits for the focus the
  clipboard needs (up to `focusWaitMs` = 15 s; the menu hands it back after it
  closes, and a user who left the preview must come back), writes
  the PNG with `navigator.clipboard.write`, and shows a short toast
  (`.mpgh-block-toast`, `role="status"`, or `role="alert"` for a failure).
  Only one copy runs at a time. Every copy shows a working message with an
  endless bar (`.mpgh-block-busy`, `role="status"`, `describeBusy`) as soon as
  it starts, and waits for the next paint before drawing: the drawing holds the
  page's only thread, so a delayed timer or an unpainted message would only
  appear once the drawing is over. When the image is ready but the preview has
  no focus, the same message becomes `describeFocusWait` ("Click the preview to
  finish copying"). The fetch progress bar of remote pictures replaces it, and
  the copy removes it, after at least `progressMinMs`, before the toast. The
  bar keeps moving while the drawing runs: it animates only `transform`, which
  the browser runs off the page's thread.

Drawing: the subject (the block, or for a section the heading and every
following sibling up to the next heading of the same or a higher rank) is
cloned with its computed styles inlined, placed on the background color found
by walking up from the block, wrapped in an SVG `foreignObject` of the exact
size plus a 16 px padding whose corners are rounded by the `blockImageRadius`
setting (a whole number from 0 to 16, default 10; the wrapper's
`overflow: hidden` turns the rounded corners transparent), loaded as an image,
and drawn on a canvas at the scale of the `blockImageScale` setting (1 = the
actual size of the block, the default; 1.5, 2, 2.5, or 3 multiply it). The
scale multiplies css pixels, so it
does not follow VS Code zoom or the display scale: the image keeps the same
size while the block grows or shrinks on the screen. A block too large for the chosen scale
is drawn at the next smaller scale that fits the canvas limits, and one that
does not fit at 1 is refused. The canvas is turned into
the clipboard blob through `toDataURL` and `pngBlobFromDataUrl`, never through
`toBlob`, which waits for an idle moment of the page and took one to seven
seconds for any block. The image shows what the
preview shows: every clone is sized as a border box (the measured rectangle is
the border box, so a `content-box` element such as a code block or a list would
otherwise add its padding outside the image), and a box that scrolls on the
page (`overflow: auto` or `scroll`, as a wide table or code block does) is cut
at its edge and never draws a scrollbar.

The SVG document is laid out at the page's device pixel ratio (`zoom` on the
wrapper, the SVG sized `zoom` times larger) and drawn back on the canvas at the
block's css size. At a fractional ratio (a Windows display scale of 125%, or a
VS Code zoom level) the page snaps every thin border to one device pixel, so a
`1px` border is computed as `0.8px` at 125%. An image document has a ratio of 1
and would draw that border a whole pixel wide again; every cell, whose size is
copied from the page, would lose the difference to its border, break its text
onto a second line, and push the bottom of the table out of the image. At the
page's ratio the document snaps and measures exactly as the page did.

Pictures are replaced by data URIs first. A loaded picture is redrawn on a
canvas; when the canvas is locked (a picture from another origin) the picture is
requested once more as an image with `crossOrigin = 'anonymous'`, which only a
server that allows it answers. While those remote requests run, a progress bar
(`role="progressbar"`, "Fetching remote pictures: N of M") shows at the bottom
of the preview; pictures the page can already read never show it. The bar stays
until the message (success or error) is shown and is removed in the same step,
so the user never sees the bar vanish and a gap before the message. A script never fetches a picture: the preview's security policy
forbids it, and every fetch makes the preview show "Some content has been
disabled in this document". A picture that never loaded is not requested again.
The copy is complete or it fails: one picture that cannot be read (a remote host
that sends no `Access-Control-Allow-Origin`, or a redirect whose target does not)
fails the whole copy with a message that counts the pictures and names their
hosts, and nothing reaches the clipboard. A diagram that is still being drawn is
refused ("still being drawn"), as is a block above the canvas limits (16384 px a
side, 100 million pixels) or 1500 elements.

The decisions live in the pure `preview/block-image-logic.mts`:
`blockSelectors`, `headingLevel`, `sectionLength`, `layoutZoom` (the zoom of the
image document, 1 for an unusable ratio), `planCapture` (the requested scale
or the next smaller one that fits, and the canvas size; `empty` or `tooLarge`), `clipsOverflow`, `canRetryWithCors`,
`isTransparentColor`, `pngBlobFromDataUrl`, `pictureHost`, `describeProgress`,
`progressPercent`, `progressMinMs` and `remainingProgressMs` (the progress bar
stays visible for at least 500 ms, so a fast fetch does not flash it), and the
success and failure messages (the `picture` failure lists the hosts of the
pictures that could not be fetched).

### preview/mermaid-theme-logic.mts

The pure decision logic of the preview script, with no DOM access: the host
theme `palettes` (CSS variable values for light/dark, presented while the
renderer reads the host theme), `siteThemes` (the website's fallback theme
name per brightness: `default` / `dark`), `resolvePreviewBrightness({ mode,
hostIsDark })` (the brightness the preview displays with), and
`resolveTargetBrightness({ mode, hostIsDark })` / `readThemeState(dataset,
environment)` which drive the host-theme override.

### preview/mermaid-diagram-theme.mts

The pure per-diagram theme logic shared by the live preview and the export
renderer, with no DOM access: `detectDiagramType(source)` (the first
keyword after an optional frontmatter block and leading directives),
`selectDiagramTheme(diagramType, brightness)` (the classic `default` theme
in light mode; `redux-dark-color` for the node-based types — flowchart,
swimlane, class, er, requirement, sequence, state — and the classic `dark`
theme for everything else in dark mode), `sourceDefinesTheme(source)`
(whether a leading frontmatter config or directive already carries a
theme), `buildThemeDirective(diagramType, brightness)` (the `%%{init}%%`
directive carrying the theme name plus the pure theme variables of
`mermaid-theme-palettes.mts`), and `injectThemeDirective(source,
brightness)` which prepends the directive unless the source defines a theme
of its own.

### preview/mermaid-theme-palettes.mts

Frozen snapshots of the pure `getThemeVariables({})` values of the three
themes the diagrams use (`default`, `dark`, `redux-dark-color`), computed
from the pinned mermaid version for exactly the keys the built-in renderer
recolors with gray editor variables. Injecting them alongside the theme
name neutralizes the gray variables, so the pure website theme reaches the
diagram. Locked by `test/mermaid-theme-palettes.test.mts`; regenerated
manually with a Node one-liner against the pinned mermaid package when the
dependency is upgraded.

### preview/mermaid-export.mts

The export bootstrap, a small classic script (IIFE)
`dist/mermaid-export.js` (~10 KB). The export command bakes it inline
into the exported page together with the official minified UMD builds
(`dist/mermaid.min.js`, and `dist/zenuml.min.js` only for zenuml
documents), which expose themselves on the
`window.__esbuild_esm_mermaid_nm` namespace (`{ default: api }` slots
the bootstrap unwraps). It runs inside the browser the page was opened
in - no temporary webview exists anymore. It matches both `mermaid`
and the reclassified `mpgh-mermaid` placeholders, reads each source
from `data-mpgh-mermaid-source`, registers the zenuml plugin on
Mermaid so zenuml renders through the same API as every other diagram
type, reads the pinned `data-theme-mode` from the `.mpgh-body`
wrapper, initializes Mermaid with the fallback website theme for that
brightness, injects the per-diagram theme directive into every
non-zenuml placeholder exactly like the live preview does, and
replaces each placeholder with its rendered SVG (leaving failed
diagrams as code blocks). Dark pages render each diagram twice: a
dark copy shown on screen and a light copy
(`.mpgh-export-diagram-print`) revealed only by the print stylesheet.
The page shows a themed waiting overlay (spinner + Please Wait) until
rendering finishes; when the command was `Print...` the bundle calls
`window.print()` once the diagrams are rendered.

### preview/mermaid-render-logic.mts

The pure decision logic of the export renderer, with no DOM access:
`rendererMessageType` (the `postMessage` protocol constant),
`resolveExportBrightness(mode, prefersDark)` (pinned modes win, anything
else follows the color scheme), and `buildMermaidConfig(brightness)` (the
fallback configuration for sources the per-diagram injection leaves alone:
`startOnLoad: false`, `theme: 'default'` in light mode / `'dark'` in dark
mode, `securityLevel: 'strict'`).

## CSS layer

The hand-written stylesheets live in `src/styles/` and are copied into
`dist/` by the bundler; the generated ones are written into `dist/` by the
theme build.

### overrides.css

The hand-written override layer. It normalizes padding/width, styles links,
blockquotes, code blocks and the copy button, applies the content width
presets driven by `data-content-width`, mirrors border rules for RTL
documents, and removes preview-only chrome for printing.

### preview-base.css (generated)

The Markdown element rules extracted from GitHub's stylesheets, scoped to
`.mpgh-body`. Generated by the build from `build/base-styles.css`.

### theme-light.css / theme-dark.css (generated)

The color palettes per theme (shared block plus theme variables), activated
by the selectors described above. Generated by the build from
`build/palettes/*.json`.

### syntax-highlighting.css

A vendored highlight.js GitHub theme; its selectors target `.mpgh-body` and
its dark-mode sections follow `data-theme-mode`. The light `--syntax-*`
palette block carries the light activation selectors alongside the bare
`.mpgh-body` default, so the export print filter can flip the palette onto
the dark selectors at print time.

### image-viewer.css

The stylesheet of the viewer layer: the backdrop, the stage, the content,
the toolbar, and the open/close transitions. The layer is colored with the
same theme variables as the preview. The script marks the layer with
`data-kind="diagram"` or `data-kind="image"`, and the two kinds are dressed
differently: a diagram sits on a themed card (a background plus a
`box-shadow`), while an image has no card (its transparent pixels show the
backdrop) and gets a `drop-shadow` filter that follows its painted pixels.
The card of a diagram and the shadow of an image belong to the open state
(`.is-open`) and transition, so they fade in while the content flies out and
fade out while it flies back. The zoom cursor on images and
diagrams appears only after the viewer script ran, and the layer is hidden
when printing. The export page never loads it.

### block-image.css

The stylesheet of the toast and the progress bar the block-to-image script
shows: a fixed, centered message at the bottom of the preview after a copy, and
a bar with a label while remote pictures are fetched. Every message carries the
`data-theme-mode` of the preview wrapper, so it is colored by the preview's
theme variables (`--bgColor-default`, `--fgColor-default`,
`--borderColor-default`, `--fgColor-accent` for the bar, `--fgColor-danger` and
`--borderColor-danger-emphasis` for the error variant `.is-error`), which
follow the preview's own light or dark setting and not the theme of the VS Code
window. A success message ends with a green check mark (an SVG, `aria-hidden`,
stroked with `--fgColor-success`). Both ignore pointer events. The export page
never loads it.

### Naming scheme

The extension's own DOM hooks use the `mpgh` prefix (classes
`.mpgh-body`, `.mpgh-content`) and the `data-theme-mode` /
`data-content-width` attributes. VS Code's own classes (`.markdown-body`,
`.vscode-body`, `.vscode-light`, `.vscode-dark`, `data-vscode-context`) and
GitHub's Markdown HTML attributes (`data-footnote-ref`, `data-tab-size`,
`data-line-number`) are consumed but never renamed.

## Theme pipeline (build/)

The styles are never edited by hand; they are fetched from GitHub and
processed in two strictly separated phases.

### Snapshot (committed source of truth)

- `build/palettes/shared.json` - theme-independent variables (sizes, fonts,
  weights) as an ordered name/value map plus `source`/`fetchedAt` metadata.
- `build/palettes/light.json` / `dark.json` - the per-theme color variables
  (`--fgColor-*`, `--bgColor-*`, `--borderColor-*`, syntax colors) with the
  same metadata and a `colorScheme` field.
- `build/base-styles.css` - the Markdown-scoped element rules, kept with the
  raw `.markdown-body` root selector.

### sync-themes.mts (online, manual)

The only network-touching script (`npm run sync:themes`). It fetches a public
GitHub page, discovers the stylesheet URLs, classifies them by file name
(`light*`/`dark*` carry theme variables, `primer*` carries shared variables
and Markdown rules), extracts with the pure helpers below, filters
variables to those the extracted styles reference, validates the result, and
rewrites the snapshot. It supports `--page` and `--out` arguments.

### theme-extract.mts (pure)

Extraction and validation helpers, unit-tested with fixtures:

- `classifyCssUrl(url)` - identifies theme/primer/other stylesheet URLs by
  their cache-busted file names.
- `extractVariables(cssText)` - collects custom property declarations into
  an ordered map (first occurrence fixes position, last fixes value).
- `findVarReferences(cssText)` / `collectUsedVariables(cssText)` - locate
  `var(--x)` references and mark fallback-bearing ones.
- `extractMarkdownRules(cssTexts)` - keeps only rules that can take effect
  in rendered Markdown (`.markdown-body`-scoped selectors kept unconditionally, bare selectors allow-listed),
  drops rules under non-`@layer` at-rules, merges duplicates last-wins,
  re-scopes selectors, and serializes the result with the anchor-link
  styles.
- `validatePalettes(shared, palettes, baseStylesCss)` - asserts identical
  key sets across themes and that every unresolvable `var(--x)` reference
  carries a fallback.
- `THEME_NAMES` - the two supported themes.

### theme-compose.mts (pure)

Deterministic composition from the snapshot:

- `composeThemeStylesheet({ themeName, colorScheme, sharedPairs,
themePairs })` - emits one theme file: the hoisted shared block followed
  by the theme block under the activation selectors.
- `composeBaseStylesheet(baseStylesCss)` - scopes the base rules to
  `.mpgh-body` (`PREVIEW_BODY_CLASS`).

### generate-theme-css.mts (offline, deterministic)

Reads only the committed snapshot and writes `dist/theme-light.css`,
`dist/theme-dark.css`, and `dist/preview-base.css`. The same snapshot always
produces byte-identical output; `vscode:prepublish` runs it automatically.
The generated files are gitignored and rebuildable at any time.

### theme-audit/ (dev tool, offline)

`build/theme-audit/audit.mts` reviews a pending theme sync . Pure, unit-tested helpers:

- `parseCssDeclarations(css)` / `diffStyles(old, new)` - per-selector
  declaration maps; reports added/removed/modified rules and properties,
  ignoring reordering.
- `diffVariables(old, new, file)` - palette variable changes.
- `tokenizeSelector(selector)` / `stripBodyScope(selector)` /
  `selectorAffects(selector, surface)` - whether a selector can match the
  resolved HTML surface.
- `variableAffects(name, baseCss, srcContents)` - whether a variable is
  referenced by the base stylesheet or the extension source.
- `computeThemeHashes(...)` - recomputes the hash-lock values.

`build/theme-audit/markdown-surface.mts` resolves the HTML surface (the
`manual-surface.html` override or the `surface.md` fallback rendered through
markdown-it) via `extractHtmlSurface`, `parseManualSurface`, `isStale`, and
`writeManualSurfaceDate`. `surface.md` is a broad corpus of GFM and raw-HTML
constructs (definition lists, figures, `g-emoji`, image-alignment spans, CSV
tables, form controls, explicit `ol[type=...]`, etc.); the VS Code-only
additions (heading anchors, footnotes, highlight.js) are kept separately in
the augmentation lists here rather than in `surface.md`.

### bundle.mts (bundling)

Bundles `src/` with esbuild and copies `src/styles/*.css` into `dist/`:

- `dist/extension.js` - the desktop entry (`src/extension-desktop.mts`): a
  single CommonJS file built for Node with `vscode` external.
- `dist/extension-web.js` - the web entry (`src/extension-web.mts`): a
  single CommonJS file built for the browser with `vscode` external.
- `dist/mermaid-preview.js` - the preview script as a small IIFE classic
  script.
- `dist/image-viewer.js` - the zoomable viewer script as a small IIFE
  classic script.
- `dist/block-image.js` - the block-to-image script as a small IIFE classic
  script.
- `dist/mermaid-export.js` - the small export bootstrap (IIFE classic
  script) baked inline into exported pages that contain diagrams.
- `dist/mermaid.min.js` - the official minified UMD build of the whole
  Mermaid library, baked inline into exported pages that contain
  diagrams.
- `dist/zenuml.min.js` - the official minified UMD build of the zenuml
  plugin, baked inline only into exported pages that contain zenuml.
- `dist/katex-export.css` - the official KaTeX stylesheet with each of its
  20 fonts replaced by a `data:font/woff2` address (the woff and ttf
  fallbacks are dropped), written by `copyKatexExportCss(outDir)` from
  `buildKatexExportCss()`. Baked inline only into exported pages that contain
  formulas; about 360 KB, so a page without formulas never carries it. It
  comes from the `katex` package that `mermaid` already depends on.
- `dist/zenuml.js` - a standalone ES module carrying Mermaid plus the
  zenuml diagram definition, loaded lazily by the preview only when a
  zenuml block exists.
- `dist/mermaid/` - the official Mermaid ESM distribution
  (`mermaid.esm.mjs` plus its `chunks/mermaid.esm/` set), copied verbatim by
  `copyMermaidLibrary(outDir)`. The other chunk sets of the distribution
  (`mermaid.core`, `mermaid.esm.min`) are never loaded and are not copied.
  Both webview scripts import it lazily;
  bundling the whole library into one script instead crashes the webview
  with a V8 out-of-memory.

`createBuildOptions({ production, outDir })` returns the esbuild
configurations, `copyStaticStylesheets(outDir)` copies the stylesheets and
`copyMermaidLibrary(outDir)` copies the Mermaid distribution; all three
are exported for the bundle test. `--production` minifies and omits
source maps; `--watch` rebuilds on change.

## Settings

Declared in `package.json` under `configuration`:

- `markdown-preview-gh.colorTheme` - `auto` | `dark` | `light` (default
  `auto`): which GitHub theme the preview displays.
- `markdown-preview-gh.contentDirection` - `ltr` | `rtl` | `auto` (default
  `ltr`).
- `markdown-preview-gh.contentWidth` - `narrow` | `normal` | `wide` |
  `full` (default `normal`).
- `markdown-preview-gh.diagnosticLogging` - boolean (default `false`):
  enables the `Markdown Preview GH` output channel for troubleshooting.
- `markdown-preview-gh.blockImageScale` - number, `1` | `1.5` | `2` | `2.5` |
  `3` (default `1`, global): the scale of the PNG made by the `Copy This ... As
PNG` commands, read at every copy. Not watched for a preview refresh: it only
  matters when a copy runs.
- `markdown-preview-gh.export.browserPath` - string (default empty, machine
  scope): the Chromium-based browser used by the PDF export. Empty
  means automatic detection; in a remote window the path is on the remote
  machine.

Per-file overrides (`contentDirection`, `contentWidth`, `colorMode`) live in
`ctx.workspaceState` under the `filePreferences` key, keyed by document URI,
and are written by the `Preferences` submenu commands and cleared by
`resetPreferences`.

## Commands and menus

The commands (`commands` and `webview/context` in `package.json`):

- The `Preferences` submenu of the preview context menu holds one command per
  option (`markdown-preview-gh.preferences.<group>.<value>`, plus a
  `.checked` twin shown while the option is in effect), grouped as width,
  direction, and theme; each stores a per-file override and refreshes the
  preview. `resetPreferences` clears the overrides of the file. The option
  commands are hidden from the Command Palette. Two more entries,
  `preferences.width.increase` and `preferences.width.decrease`, step the
  width one preset (`stepWidth` in `preference-shortcuts.mts`, no wrap).
- Keyboard shortcuts (`contributes.keybindings`), active only while a Markdown
  preview has the focus (`activeWebviewPanelId == 'markdown.preview' ||
activeCustomEditorId == 'vscode.markdown.preview.editor'`):
  `Ctrl+Shift+Left`/`Right` (direction LTR/RTL), `Up`/`Down` (width),
  `L`/`D` (theme light/dark), `Delete` (reset). Each option key is bound to
  both its plain and `.checked` command so the menu shows it either way.
  Without a menu argument the commands find the document from the active tab
  (`resolvePreviewTarget`: the custom editor names its URI; a side preview is
  matched by the file name at the end of its title against the documents
  rendered so far; the name of a document is read from its parsed URI path
  (`previewFileName`), as the preview builds its title, so an unsaved document
  such as `untitled:Untitled-1` matches too). After a change the host stores a one-shot notice
  (`createNoticeStore`); the next render writes it as `data-mpgh-notice` on
  `.mpgh-body` and `preview/block-image.mts` shows it with `showToast`.
- `reloadPreview` - titled `Reload Preview`, the first entry of the preview
  context menu (group `z_gmp0Reload@1`, after the built-in cut/copy/paste group
  `5_cutcopypaste` and before every group of the extension). It runs
  `markdown.preview.refresh`, so the preview is rendered again from the open
  document. It has no keyboard shortcut and is hidden from the Command Palette.
- `openInBrowser`, `print` - standalone export to the browser. Together with
  `exportHtmlLight`, `exportHtmlDark`, and `exportPdf` they are hidden in
  untrusted workspaces (`isWorkspaceTrusted`) and blocked at runtime by
  `src/workspace-trust.mts`, because the standalone page has no content
  security policy.
- `openFileOnGitHub` - opens the current file on github.com.
- `copyTableAsPng`, `copyCodeBlockAsPng`, `copyDiagramAsPng`,
  `copySectionAsPng` - titled `Copy This Table As PNG`, `Copy This Code Block
As PNG`, `Copy This Diagram As PNG`, and `Copy This Section As PNG`. Each
  entry appears only over its own kind (`mpghBlock == '<kind>'`; a section is
  offered over its heading) while `markdownPreviewGh.canCopyBlockImage` is
  true, and the Command Palette never lists them (`when: false`): they need a
  clicked block. They work in every window kind because the copy happens in
  the preview page.

The context menu entries appear in both previews: the side preview and the
`Open as Preview` custom editor (`(webviewId == 'markdown.preview' ||
webviewId == 'vscode.markdown.preview.editor') && !mpghViewer`); the export
commands also appear in the
Command Palette for Markdown files (desktop only). The `mpghViewer` context
key comes from the image viewer layer (`data-vscode-context`), so none of
these entries is offered while the pointer is over a zoomed image or diagram:
the commands act on a document and receive no document URI from the layer.
The built-in cut, copy, and paste entries stay. Every `webview/context`
entry must carry `!mpghViewer`; `test/webview-context-menu.test.mts` locks it.

`openFileOnGitHub` is shown only over a preview whose page carries the
context value `mpghGitHubFile` (`githubFileContextKey` in
`preferences-menu.mts`). The value is a fact about the file the preview shows,
not a window-wide key, so two previews open together each carry the answer for
their own file (a committed file and an untracked one in the same window).

The answer comes from the built-in git extension API (`vscode.git`) and takes
longer than a render may wait, so the page is drawn first and corrected after.
`src/github-verdicts.mts` is the pure store of the verdicts (the check, the
rebuild, and the log are injected):

- The plugin's render provider (in `activate`) asks `verdictFor(resource)`.
  The first call for a document starts its check and answers `undefined`; the
  page then carries no value and the entry stays hidden. Later renders answer
  from the store. `RenderOptions.githubFile` carries the verdict to
  `markdown-plugin.mts`, which writes `mpghGitHubFile: true` into the wrapper's
  `data-vscode-context` only for a true verdict (false and unknown write
  nothing, so a page without the value and a page with a false verdict show the
  same menu). The export paths read `getRenderOptions` directly and never start
  a check.
- The store remembers what the last render of each document carried. When a
  check ends with a different answer it asks for a rebuild: one
  `markdown.preview.refresh` after a 250 ms pause (`rebuildDelayMs`), shared by
  every document that changed meanwhile. A confirmation that matches what the
  page shows rebuilds nothing, and a document that is not on GitHub never
  rebuilds (its first page without the value is already right). The rebuild
  replaces the preview's frame: measured on VS Code 1.141.2, about 15 ms of
  work behind the preview's own 300 ms delay, a blank frame of at most 31 ms,
  and diagrams redrawn within about 130 ms.
- `checkGithubFile` in `extension.mts` resolves the repository of the document,
  looks for a github.com remote (preferring `origin`), and decides. Files that
  cannot exist on github.com are filtered in two layers: a fast scan of the
  repository's change lists (untracked and ignored entries, matched
  case-insensitively on URI paths), and the decisive
  `getObjectDetails('HEAD', relativePath)` check, which hides gitignored files
  and files that were never committed - `git status` does not report ignored
  files through the API at all. It throws when the git extension is not
  available, so the store keeps no verdict and the next render asks again.
- The verdicts follow git: `watchGitStartup` (called when the git API is
  resolved) listens to `onDidOpenRepository` and `onDidChangeState` (the end of
  git's first scan), because until the scan reaches the repository
  `getRepository` answers `null` and an early verdict would stay false;
  `watchRepositoryStatus` listens, once per repository, to its state so a file
  that is committed or removed changes its preview when `git status` finishes.
  Each event works every verdict out again. Requests for a document that arrive
  while its check runs are merged into one more check, so a burst of events (one
  per repository of a large workspace) costs at most two checks per document.
  `getGitApi` keeps only a resolved API, so a git extension that was disabled or
  not yet available is looked up again by the next check.

Remote parsing and URL building live in the pure `src/github-url.mts` module.

A remote may name an SSH alias from the user's SSH configuration instead of
`github.com` (`git@github-work:owner/repo.git`, where `Host github-work` has
`HostName github.com`). `findGithubRemoteResolved` keeps the order of
`findGithubRemote` (`origin` first) and, for an SSH URL whose host is not
`github.com` or `ssh.github.com` (`sshAliasOf`), asks `resolveSshAlias` in
`extension.mts` for the real host name. That function calls
`DesktopServices.resolveSshHost`, implemented by `src/ssh-host.mts` (desktop
bundle only: `node:child_process`), which runs `ssh -G <alias>` with
`execFile` (no shell, a 5 second timeout, the alias passed as one argument and
only after `sshAliasOf` checked that it is a plain host name) and reads the
`hostname` line (`parseSshHostname`). A resolved host is remembered for the
session; a failed lookup is not, so the next check tries again. The web
bundle has no `ssh`, so an alias is never resolved there and the entry stays
hidden. The diagnostic log names every lookup (`check: ssh alias <alias> ->
<host>`).

## Tests

One test file per module, all run with `npm test`:

- `test/color-mode.test.mts` - per-file mode resolution, including a per-file
  `auto` that beats a pinned global mode.
- `test/preferences-menu.test.mts` - the option table: every setting value is
  an option, the group order and labels, the plain and checked commands with
  opposite conditions, and the context values.
- `test/export-html.test.mts` - `forceTheme`, `prepareMermaidHtml`,
  `hasMathHtml`, the math stylesheet of `buildStandaloneHtml`,
  `buildStandaloneHtml`, `buildRendererPageHtml`, `parseRendererMessage`,
  `exportFileName`, `toLocalFileUri`, HTML escaping.
- `test/url-resolution.test.mts` - every resolution rule: anchors,
  relative and root paths, schemes, Windows drives, `srcset`, quoting
  styles, entities, encoded and Arabic names, and skipped raw content.
- `test/image-embedding.test.mts` - MIME mapping, embeddable schemes, the
  size cap, de-duplication, failures, and base64 equality with `Buffer`.
- `test/busy-guard.test.mts` - busy keys, independent keys, and stale releases.
- `test/workspace-trust.test.mts` - the pure trust-gate decision for the
  trusted and untrusted cases. `test/remote-open.test.mts` drives the real
  desktop bundle and asserts the five gated commands are blocked when the
  window is untrusted; `test/markdown-plugin.test.mts` locks that raw HTML
  such as `<script>` passes through (the reason for the gate).
- `test/page-server-routes.test.mts` - token encoding and uniqueness, exact
  route matching, and the local, served, and unsupported open modes.
- `test/page-server.test.mts` - real HTTP requests to the server: headers,
  `HEAD`, `404` and `405`, random tokens, both timeouts, and `dispose`.
- `test/cdp-pipe.test.mts` - NUL framing (split chunks, multi-byte split,
  several messages), id correlation, error responses, event delivery and
  unsubscribe, ignored malformed messages, `close`, and a failing write.
- `test/load-tracker.test.mts` - only the `load` of the awaited navigation
  counts (not an earlier page's, another session's, or another event's), a
  `load` that came first still resolves, and several waiters are released.
- `test/browser-locator.test.mts` - the setting wins and is never replaced,
  Edge before Chrome on Windows, macOS bundles, and the Linux `PATH` order.
- `test/ready-marker.test.mts` - the readiness expression is valid JavaScript,
  subscribes before its first check, resolves for a page without diagrams once
  loaded, and for a page with diagrams only once the marker is set;
  `assertReady` accepts only `true` and names the cause of an exception.
- `test/pdf-export.test.mts` - the print parameters, base64 decoding, and the
  rejection of an empty reply or of data that is not a PDF.
- `test/missing-browser.test.mts` - the notification text and buttons per
  format, the local and remote wording, a wrong setting named with its path,
  and the button-to-command map.
- `test/machine-label.test.mts` - the machine label of every remote kind, the
  fallbacks for missing host facts, and `readHostInfo`.
- `test/pdf-command.test.mts` - the real desktop bundle and the real browser
  through `exportPdf` (skipped without a browser): a PDF for a plain page and
  for a page with diagrams, a PDF for a page with formulas (reads
  `dist/katex-export.css` from the real disk), a cancellation that writes nothing, a missing
  browser with its three buttons, and a render failure that leaves nothing
  behind.
- `test/print-theme.test.mts` - with print media emulated in the real browser,
  a dark page stays dark on screen and is fully light in print.
- `test/desktop-harness.mts`, `test/disk-uri.mts`, `test/isolated-temp.mts` -
  test support: the desktop bundle with a `vscode` stand-in over the real
  disk, its URI and file system, and a per-process temporary directory (test
  files run in parallel and share the system one). Not test files.
- `e2e/export-pdf.spec.ts` - a real VS Code window runs `exportPdf` through a
  keybinding with `{ resource, target }` and the output is a PDF.
- `test/headless-export.test.mts` - the launch arguments, and (skipped when no
  browser is installed) a real browser that prints a PDF, waits for the ready
  marker, hands over a page whose body arrives late complete (with and without
  the marker; the local server it uses moves off the ports Chromium refuses
  with `ERR_UNSAFE_PORT`, which the system can hand out), stops on a timeout
  and on an aborted signal, and always deletes
  its temporary profile; a missing executable fails clearly, and a process
  that exits at once (Node given the browser arguments) reports its exit code
  and its standard error.
- `test/browser-exit.test.mts` - the bounded output tail, both sandbox
  failure texts, and the exit message for an exit code, a signal, a blocked
  sandbox, and a long output; the failure notice and its guide button; the
  guide link must match a heading of `docs/guide/troubleshooting.md`.
- `test/pdf-command.test.mts` also drives a stand-in browser (a shell script
  that prints `No usable sandbox!` and exits with 1; skipped on Windows)
  through `exportPdf`: one error with the guide button, and the guide address
  reaches `openExternal` only when the button is picked.
- `test/remote-open.test.mts` - the real desktop bundle activated against a
  remote-window stand-in. Its math tests render a body with a formula and
  check that `Open in Browser` (local and served), `Print...`, and both
  `Export As HTML` themes bake the math stylesheet in, and that a page
  without formulas neither carries nor even reads it. Deleting the
  `katexCss` argument at any of the three page builders in `extension.mts`,
  or the read in `readKatexCss`, fails these tests. Its other tests: the page
  is served and opened through the mapped
  address, links stay as written, no `file://` leaks, `Print...` prints, the
  server stops on deactivation, mapping and open failures are reported, the
  only the progress bar appears for `Open in Browser` in both window kinds,
  repeated clicks open one window, `Export As HTML` reports only the file
  location (with an `Open File` button locally, none remotely) and a failed
  write as an error, and a local window never starts the server.
- `test/export-body.test.mts` - the whole body preparation: embedding,
  `data-src`, `srcset`, missing images, links left as written, independence
  from the save folder, and code samples.
- `test/github-url.test.mts` - GitHub remote parsing (HTTPS, SSH, scp-like
  forms, sub-group owners), remote selection, SSH alias detection and
  resolution (`sshAliasOf`, `parseSshHostname`, `findGithubRemoteResolved`),
  repository-relative paths, blob URL building, and the untracked/ignored
  change-list filter with case-insensitive path matching.
- `test/ssh-host.test.mts` - `resolveSshHost`: the `ssh -G` call (one
  argument, no shell, a timeout), every failure answering `undefined`, and
  one real call when `ssh` is installed.
- `test/github-verdicts.test.mts` - the verdict store with a fake host: the
  first render, one rebuild shared by several documents, no rebuild for a
  document that is not on GitHub or for a confirmation, rebuilds in both
  directions, merged rechecks, a failed check, and the default pause.
- `test/github-command.test.mts` - the Open File on GitHub wiring end to
  end: the extension bundle loaded with a vscode stand-in and a fake git
  API; it renders through the plugin and reads the context values of the
  page, driving the first render, the rebuild after the answer, two previews
  with different verdicts, git that starts late (repository opened, first
  scan over, git absent at first), `git status` changes, a burst of events,
  the HEAD existence check, the SSH alias lookup, and the command itself.
- `test/mermaid-theme-logic.test.mts` - the pure logic of the preview
  script.
- `test/mermaid-diagram-theme.test.mts` - diagram type detection, the
  theme selection per brightness, the directive builder, and the injection
  with its user-config exemptions.
- `test/mermaid-theme-palettes.test.mts` - the frozen pure theme variable
  snapshots and their key coverage.
- `test/mermaid-render-logic.test.mts` - the pure logic of the export
  renderer: brightness resolution and lock tests for the fallback config
  of both brightnesses.
- `test/markdown-plugin.test.mts` - the GFM plugin (task lists, alerts,
  emoji, code direction, the render wrapper, and the dollar-brace rule against
  a stand-in for the built-in math rule) against a real Markdown-it
  instance, with the render options injected.
- `test/theme-extract.test.mts` - extraction and validation helpers.
- `test/theme-compose.test.mts` - composition templates plus the hash lock:
  the composed output must equal recorded SHA-256 hashes, so any snapshot
  change fails the test until the new output is deliberately reviewed and
  the hashes are updated.
- `test/theme-audit.test.mts` - the audit diff/classification/surface helpers,
  the manual-surface freshness guard, and a coverage test that locks the
  `surface.md` corpus (tags, classes, attributes) so the surface cannot
  silently shrink.
- `test/viewer-geometry.test.mts` - the pure geometry of the viewer: fit,
  zoom around a point, pan limits, wheel and pinch math, double-click
  targets, and the animation rectangles.
- `test/viewer-eligibility.test.mts` - which clicks open the viewer, and
  vector source detection.
- `test/webview-context-menu.test.mts` - the `webview/context` entries of
  `package.json`: every command outside the two submenus is
  listed, every entry (commands and the submenus) is hidden while the viewer
  layer is under the pointer, the `Export As...` submenu holds the three
  formats in order with PDF desktop only, the `Preferences` submenu matches
  the option table (a plain and a checked command per option, never shown
  together, hidden from the Command Palette, and no command of the earlier
  separate width, direction, or theme entries remains), no whole-document PNG
  export is declared, each block
  command is titled for its block with the exact `when` clause and no Command
  Palette entry, and the manifest, the protocol module, and the preview
  scripts agree; the PDF command is listed in the Command Palette for
  Markdown files on desktop.
- `test/block-image-protocol.test.mts` - the contract: every kind has a
  command and a label, the allowed scales and radii and their defaults,
  capture ids (with their scale and radius) round-trip and reject the built-in
  image ids, a scale or radius outside the list, and every malformed id, the
  command argument is validated, and the availability check.
- `test/block-image-command.test.mts` - the controller with a fake host: the
  key is written only on change and on the first refresh, a failing listing
  counts as unavailable, a copy sends the right id, refuses a context of
  another kind, tells the user when the command has gone and corrects the
  key, reports a failing command, sends the scale and radius of the settings,
  and shows
  the one-time scale notice only after a copy that worked at the default
  scale (and says that zoom and display scaling do not change it), only for a
  user who never wrote the setting, never twice, opens the
  settings only when its action is chosen, and does not show a notice it
  cannot remember.
- `test/block-image-logic.test.mts` - the selectors, heading levels, section
  boundaries, the scale and canvas plan (every allowed scale, stepping down to
  a smaller scale, never above the requested one) at and beyond the limits, empty and
  invalid sizes, which overflow values are cut, when a picture is requested
  again with CORS, transparent colors, the picture hosts, the progress text
  and percentage, the minimum display time of the bar, the canvas address to
  blob conversion, and the messages.
- `test/preview-settings.test.mts` - the injected configuration readers,
  including the image scale (every allowed value, a fallback to 1 for any
  other, a number written as text included) and whether a setting was written.
- `test/bundle.test.mts` - also the math stylesheet: `buildKatexExportCss`
  keeps the hiding rule and all 20 font faces, inlines every font as a
  `data:` address (none stays a relative path), and the inlined fonts equal
  the package's woff2 files byte for byte; `copyKatexExportCss` writes it.
  The bundle output: the desktop bundle requires
  only `vscode` and `node:` built-ins, the web bundle requires only
  `vscode`, only the desktop bundle contains the page server and the headless
  engine, both export `activate`, the preview script, the block image script,
  and the Mermaid renderer are classic scripts (the block image script keeps
  its context value, capture id, `copyImage`, and clipboard write, and no
  extension bundle carries the page script), the renderer bundle executes end-to-end in a
  `require`-less browser-like sandbox, and the stylesheets are copied
  unchanged.
- `e2e/block-image.spec.ts` (helpers in `e2e/block-image-helpers.mts`,
  fixture `fixtures/block-image.md`) - a real VS Code window: the context
  menu over a table, a code block, a diagram, and a heading offers exactly its
  own entry and nothing over a paragraph or an alert; a click puts a real
  image on the clipboard (checked through Electron's clipboard, with content
  and not blank) and the page is not rebuilt (a token set on the page
  survives every copy); a block far below the visible part copies without
  moving the scroll; a section that holds a picture contains the whole
  picture; a copy never opens the zoom viewer, and a viewer that a stray click
  opened is closed before the next right click.
- `e2e/block-image-fidelity.spec.ts` (fixture
  `fixtures/block-image-fidelity.md`, measuring helper `analyzePng`) - the
  copied images, in left-to-right and right-to-left previews, are measured in
  a plain Chromium page: a tall table, a table wider than the column, a code
  block, a code block wider than the column, a diagram, and a section holding
  lists, a blockquote, an alert, task lists, a code block, a diagram, and a
  table each start and end at the padding (nothing is cut on either side) and
  show no scrollbar; a section with a picture that cannot be fetched fails the
  whole copy, names the host, leaves the clipboard empty, and the preview shows
  no blocked-content warning.
- `e2e/block-image-remote.spec.ts` - a local HTTPS server (the preview allows
  only `https:` pictures; the test certificate is in `fixtures/tls/`, and the
  window starts with `--ignore-certificate-errors`) serves a picture that
  answers a CORS request after a delay, with or without
  `Access-Control-Allow-Origin`: the progress bar shows "0 of 1" and is
  replaced by the message within one frame (a mutation timeline measures the
  hand-over); with CORS the copy succeeds, reaches the clipboard, and the message
  ends with one green check mark; without CORS the copy fails as a whole with
  the host in the message and no check mark. With the preview theme pinned to
  light in a dark window, and to dark in a light window, the messages take the
  preview's background and `data-theme-mode`. The bar stays visible for at least
  480 ms.
- `e2e/block-image-scale-setting.spec.ts` - for the default and for each of
  the five scales, a table is copied and the image is as wide as the block plus
  its padding times the scale; the specs that measure pixels
  (`block-image.spec.ts`, `block-image-fidelity.spec.ts`,
  `block-image-scale.spec.ts`) write `measuredScaleSettings` (scale 2, from
  `block-image-helpers.mts`) into the settings of their window. A user who never
  wrote the setting sees the scale notice once after a copy, and not again; a user
  who wrote it (even the default) never sees it.
- `e2e/block-image-radius.spec.ts` (measuring helper `sampleCorners`) - a table
  is copied at the default radius, at `0`, and at `16`: the four corners of
  the PNG are read for transparency, so the default rounds the corners
  (transparent corners, opaque top edge), `0` keeps them square and opaque,
  and a chosen radius rounds more than the default. The transparent corners
  prove the `blockImageRadius` setting reaches the drawn image.
- `e2e/block-image-speed.spec.ts` (fixture `fixtures/block-image-speed.md`) - a
  section with emoji and a list and a plain section are each copied six times;
  every copy, from the request to the message, takes at most 400 ms.
- `e2e/block-image-scale.spec.ts` (fixture `fixtures/block-image-scale.md`,
  measuring helper `tableLines`) - VS Code runs at a device scale of 1.25
  (`--force-device-scale-factor=1.25`); three tables with two-word cells are
  copied and the border lines found in each image give row heights and column
  widths equal to the page's, so no cell breaks onto a second line and the
  bottom border stays inside the image.
- `e2e/block-image-unavailable.spec.ts` - with the built-in Markdown
  extension disabled the preview command does not exist, and running a block
  command shows the "not available" notice instead of failing silently.
- `e2e/image-viewer.spec.ts` - a UI test that opens the built-in preview
  of `fixtures/image-viewer.md` in a real VS Code window and drives the
  viewer: image and diagram opening, the layer's context menu (built-in
  entries only), wheel zoom, fit reset, `Esc`, and the linked-image
  exemption.
- `e2e/export-links.spec.ts` - builds exported pages from the
  `export-*.md` fixtures (markdown-it plus the real plugin, with the
  engine's cached image rule simulated: the first render writes `src` and
  `data-src`, with or without a resource provider) and opens them in
  Playwright's Chromium: every local and remote image loads in both the
  cold-cache and the preview-rendered-first case, a missing one does not,
  `#anchor` links only change the hash, and sibling-document links point at
  the right file. No VS Code window is needed.
- `e2e/export-html.spec.ts` - a real VS Code window with keybindings bound
  to the `Export As...` HTML commands with `{ resource, target }`: it presses
  them, then opens the written files in Playwright's Chromium and checks the
  pinned theme, embedded local images (including `srcset`), the remote image
  kept as a link, the missing image keeping its written path, and links left
  as written when the file is saved at a different folder depth.
- `e2e/preferences-menu.spec.ts` (fixture `fixtures/preferences-menu.md`) - a
  real VS Code window: the context menu offers `Preferences`, whose submenu
  lists the ten options in three groups split by separators with the mark on
  `Width Normal`, `Direction LTR`, and `Theme Auto`; choosing `Width Wide`,
  `Direction RTL`, and `Theme Dark` moves each mark to the chosen option.
  The preview is rebuilt after every choice, so the spec looks the preview
  frame up again each time.
- `e2e/github-entry.spec.ts` - a real VS Code window over throwaway git
  repositories (it needs `git` on `PATH`): the page of a preview carries
  `mpghGitHubFile` and the context menu lists `Open File on GitHub` for a
  repository with a GitHub remote and not for one without a remote; and two
  previews open together (two locked previews, in two groups) carry the
  verdict of their own file, a committed file `true` and an untracked one
  `false`. The preview is rebuilt once when the answer arrives, so the spec
  looks the preview frame up again while it waits.
- `e2e/mermaid-themes.spec.ts` - UI tests (`npm run test:e2e`) that launch
  a real VS Code window with the extension, open the built-in preview of a
  fixture covering every diagram type, and pin the computed colors of the
  reported regressions to the pure website themes in dark and light mode.

## Workflows

- `npm run build` - regenerate the stylesheets from the committed snapshot
  (offline, deterministic) and bundle `src/` into `dist/`.
- `npm run watch` - rebundle `src/` on every change.
- `npm run sync:themes` - fetch GitHub's current CSS and rewrite the snapshot
  (online, manual; review the `build/palettes` diff afterwards).
- `npm run typecheck` - `tsc -p tsconfig.json` (`strict`, no emit).
- `npm test` - every `test/**/*.test.mts` file.
- `npm run test:web` - opens the extension in VS Code for the Web in a
  browser (`@vscode/test-web`, manual, run `npm run build` first) to check
  the web bundle and that the desktop-only commands are hidden.
- `npm run package` - `vsce package` (runs `vscode:prepublish`, i.e. the
  production build, first), using the `@vscode/vsce` pinned in
  `devDependencies` instead of a global install.
- `npm run prettier` - format the whole project with prettier.
- `npm run prettier:check` - verify formatting without writing.
- `npm run changelog` - regenerate `CHANGELOG.md` with git-cliff.
- CI - the GitHub Actions workflow (`.github/workflows/ci.yml`): on push and
  pull request, a Windows/macOS/Linux matrix runs `npm ci`, `npm run typecheck`,
  `npm test`, `npm run build`, and `npm run package` with
  `permissions: contents: read`.
- Publish - `.github/workflows/publish.yml` and `.github/workflows/publish-openvsx.yml`:
  triggered only by `workflow_dispatch`, download the tested `.vsix` from the
  GitHub Release, and publish it with `--packagePath` (no rebuild) to the
  Visual Studio Marketplace (`vsce publish --oidc`) and Open VSX
  (`ovsx publish`). Each takes an optional `gate` input checked against the
  `RELEASE_GATE` secret; the gate is an anti-accident check only, not a
  security secret.

## Commit tooling

Every commit goes through two `.husky` hooks. `commit-msg` validates the
message with commitlint: a scope is required, the header and each body line
stay within 70 characters, and both the type and the scope must come from
the lists in `commitlint.config.js`. `pre-commit` runs lint-staged (prettier
on staged files), the type check, and the full test suite.

`commitlint.config.js` defines each scope as a [name, description, files]
triple and exports the list, so a commit-message generator can map changed
files to the correct scope deterministically.

`cliff.toml` generates `CHANGELOG.md` from the same commits. Only `feat`,
`fix`, and `perf` commits appear there; breaking changes always appear in
their own group. A negative scope (e.g. `-theme`) marks a small internal
commit that is excluded from the changelog and is only valid with `feat`,
`fix`, or `perf`.
