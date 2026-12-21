# Flash Math for Windows

A Windows desktop reader for the Flash Math teacher library (Electron). Teachers sign
in with their website account, browse their courses and units, read the stamped
PDFs, and print licensed copies through a counted, in-app print dialog. Packaged as
**MSIX/AppX for the Microsoft Store** (plus an NSIS installer for local testing) by
GitHub Actions on `windows-latest`.

It talks to the same backend as the website (`https://flashmath-curriculum.netlify.app`):

| Call | Purpose |
|---|---|
| `POST /.netlify/identity/token` `grant_type=password` / `refresh_token` | GoTrue sign-in and token refresh |
| `GET /.netlify/identity/user`, `POST /.netlify/identity/logout` | account email, sign-out |
| `GET /api/library` | account state, units, prints used/remaining |
| `GET /api/get-document?doc=ID` (+ `X-Requested-With: viewer`) | stamped PDF; `X-Prints-Remaining`, `X-Doc-Title` |
| `GET /api/print-document?doc=ID` | allowance only (no print used) |
| `POST /api/print-document {"doc":ID}` (+ `X-Requested-With: viewer`) | **uses one print**, returns the PDF with a print serial; `403 {code:"limit"}` when used up |

The 2-prints-per-unit limit is enforced by the server; the app cannot get around it.

---

## Layout

```
config/app.config.json      the ONE place for the API base URL and site links
src/main/                   main process (Node)
  main.js                   windows, IPC, lifecycle
  auth.js                   GoTrue client + safeStorage token store
  api.js                    /api client (Bearer token, one refresh+retry on 401)
  printers.js               virtual/file printer filter (pure, unit-tested)
  printer-service.js        getPrintersAsync() + Windows Get-Printer driver/port details
  print-job.js              counted print: approve on server -> hidden window -> silent print
  security.js               CSP, shortcut blocking, navigation/permission lockdown
  protocol.js               app://bundle/ file server for the UI (no file://)
  e2e.js                    screenshot automation (dev only, excluded from the package)
src/preload/                contextBridge APIs (main UI, print window)
src/renderer/               UI: index.html/app.js/app.css, print.html/print.js,
                            vendored pdf.js (vendor/pdfjs) and the site's fonts
build/icon.ico, icon.png    exe/installer icon
build/appx/                 Store tiles/logos at scale-100…400 + targetsize variants
assets/logo*.svg            source artwork for `npm run icons`
electron-builder.yml        appx + nsis targets, Electron fuses
.github/workflows/build-windows.yml
test/                       unit tests + mock API server (+ fixture PDF)
scripts/                    icons, syntax check, vendor refresh, screenshots
```

## Develop

```bash
npm ci
npm run lint && npm run check && npm test

# against the live site
npm start
# with devtools allowed and the mock server (login: ms.rivera@lincolnhs.org / correct-horse)
npm run mock                                   # terminal 1
FM_API_BASE=http://127.0.0.1:8787 npm run dev  # terminal 2
# headless screenshots of every screen (Linux: needs xvfb-run)
npm run screenshots                            # -> screenshots/*.png
```

`FM_API_BASE`, `FM_DEV`, `FM_FAKE_PRINTERS` and the `FM_E2E_*` variables are ignored
in a packaged build (`app.isPackaged`), so a shipped app always uses
`config/app.config.json` and always runs with devtools off.

To point the app at another deployment, edit `config/app.config.json` (`apiBase`, plus
the relative `links`), then rebuild.

## Protection (what the app does)

- `setContentProtection(true)` on every window (main, hidden print window, and via
  `browser-window-created`): screenshots, Snipping Tool, recording and screen sharing
  show black/nothing on Windows 10 2004+ (hence `minVersion 10.0.19041.0`).
- No menu. DevTools off in production (`webPreferences.devTools:false`, F12 /
  Ctrl+Shift+I blocked, `devtools-opened` closes them), `contextIsolation`,
  `sandbox`, no `nodeIntegration`, no `<webview>`.
- Ctrl+S / Ctrl+P / Ctrl+O / Ctrl+U, reload, page zoom, right-click, text selection
  in the viewer, drag and drop are blocked; `@media print` hides the UI.
- Strict CSP (`default-src 'none'`, scripts only from the app, no inline, no eval)
  sent as a header by the `app://` handler and repeated in a meta tag.
- The UI runs in its own in-memory session that cannot make any http(s) request; all
  network traffic goes through the main process. Tokens never reach the renderer.
- Navigation away from `app://bundle/` is cancelled; links to the site (and
  `mailto:`) open in the default browser; everything else is dropped. No permissions
  are granted (camera, clipboard read, notifications…). Downloads are cancelled.
- Electron fuses: no `ELECTRON_RUN_AS_NODE`, no `--inspect`, no `NODE_OPTIONS`,
  asar integrity validation, load only from asar, no `file://` privileges.
- Refresh token stored with `safeStorage` (DPAPI). If OS encryption is unavailable,
  the session is kept in memory only.

As on the website, the real protection is the server-side stamping (name, school,
date on every page; serial on every print) and the server-side print counter.
Content protection stops casual screenshots; it cannot stop a phone camera.

## Printing

1. The dialog lists printers from `webContents.getPrintersAsync()`. On Windows the
   main process also runs `Get-Printer` (PowerShell, cached 30 s) to learn each
   queue's **driver** and **port**, because Chromium does not expose the port.
2. Hidden: anything whose name/driver matches Microsoft Print to PDF, Microsoft XPS
   Document Writer, OneNote / Send To OneNote, Fax, Adobe PDF, CutePDF, PDF24, doPDF,
   Foxit, Nitro, Bullzip, PDFCreator, novaPDF, Snagit, or contains "PDF"/"XPS"; and any
   queue whose port is `FILE:`, `PORTPROMPT:`, `nul`, a file path, `SHRFAX:`, or a
   `file:`/`cups-pdf:` URI. A renamed "Microsoft Print to PDF" is still caught by its
   driver or `PORTPROMPT:` port. See `src/main/printers.js` and `test/printers.test.js`.
3. On **Print 1 copy** the main process re-reads the printer list and refuses any
   name that is not an allowed physical printer (it never trusts the renderer).
4. Only then `POST /api/print-document` (uses one print). If the server says no
   (limit, network, …) nothing prints and nothing is counted.
5. The returned stamped PDF is rasterised at 200 dpi (`printDpi`) in a hidden,
   content-protected window and sent with
   `webContents.print({ silent: true, deviceName, copies: 1, margins: none, pageSize })`.
   Copies are fixed at 1.
6. Remaining prints are shown on the Print button, in the dialog (fresh from the
   server when it opens) and on each library card. With no physical printer the
   dialog explains how to add one and that no print was used.

If spooling fails *after* the server counted the print, the app says so plainly
and tells the teacher to ask an administrator to restore it (the site's admin page can
grant extra prints). There is no client-side "undo" endpoint by design.

---

## Microsoft Store: first submission

### 1. Reserve the app and copy its identity

1. Partner Center (<https://partner.microsoft.com/dashboard>) → **Apps and games** →
   **New product** → **MSIX or PWA app** → reserve the name *Flash Math*.
2. Open the app → **Product management** → **Product identity**. Copy into
   `electron-builder.yml` → `appx:`

   | Partner Center | electron-builder.yml |
   |---|---|
   | `Package/Identity/Name` (e.g. `12345FlashMath.FlashMath`) | `identityName` |
   | `Package/Identity/Publisher` (e.g. `CN=1A2B3C4D-…`) | `publisher` |
   | `Package/Properties/PublisherDisplayName` | `publisherDisplayName` |

   `applicationId` (`FlashMath`) can stay as is; don't change it after release.
   The workflow prints a warning while `PLACEHOLDER` is still in the file.
3. Bump `version` in `package.json` for every submission (the Store needs a higher
   package version each time; electron-builder turns `1.2.3` into `1.2.3.0`).

### 2. Build

- Push to `main` (or **Actions → Build Windows (MSIX + NSIS) → Run workflow**).
- The job runs lint, syntax check and unit tests, then
  `electron-builder --win appx --x64 --arm64` and `electron-builder --win nsis --x64`.
- Artifacts: `flash-math-appx-<sha>` (`Flash Math-<version>-x64.appx`,
  `…-arm64.appx`) and `flash-math-setup-<sha>` (the NSIS `.exe`).
- The packages are **unsigned**; that is fine for Store upload (the Store signs what
  it distributes). To sideload an `.appx` for testing you would need to sign it with a
  cert whose subject equals `publisher`; for quick local testing use the NSIS installer
  instead (SmartScreen will warn because it is unsigned).

### 3. Submit

1. **Pricing and availability**: markets, free, visibility.
2. **Properties**: category *Education*; privacy policy URL
   **`https://flashmath-curriculum.netlify.app/privacy`** (required because the app
   collects an email and password). Support contact: the support email.
3. **Age ratings**: complete the IARC questionnaire (no user-generated content, no
   purchases inside the app, shares no location).
4. **Packages**: upload both `.appx` files (x64 and arm64) in one submission.
   Device family: Windows 10/11 Desktop. Minimum OS is 10.0.19041 (2004).
5. **Store listings** (see notes below), screenshots at 1366×768 or larger.
6. **Submission options → Notes for certification**: give testers a working
   **test account** (email + password with an active license and at least one live
   unit) and explain that printing needs a physical printer and uses 2 prints per unit;
   ask an admin to grant the test account extra prints first. Mention that screenshots
   of the app window come out black on purpose (content protection), so testers do not
   report it as a rendering bug.
7. The `runFullTrust` restricted capability is added automatically for Electron
   (desktop bridge) apps. If asked, justify it as: "Win32 desktop application built
   with Electron; full trust is required to run the desktop process and use the
   system print spooler."

### Store listing notes

- **Short description**: "Open and print your licensed Flash Math curriculum units."
- **Description** points: sign in with your Flash Math teacher account; Algebra 1,
  Geometry, Algebra 2 and Precalculus units; read pages at any zoom; print licensed
  copies straight to your classroom printer (prints per unit set by your license);
  pages are stamped with your name and school. Requires an active Flash Math
  subscription or school license; new teachers subscribe on the website.
- Don't describe the app as "DRM-free" or promise that copying is impossible.
- Screenshots: the Store needs real screenshots, and **window captures of this app
  are black** because of content protection. Take them from an unpackaged dev run
  (`npm run screenshots`, Linux/xvfb, mock data) or temporarily comment out
  `setContentProtection` in a local build. Don't ship that change.
- The website needs the **`/privacy`** page before submission (added in
  `flash-math-site/public/privacy.html`, linked from the footer, redirect in
  `netlify.toml`). It is a placeholder that should be reviewed, and it must be deployed
  before you submit.
- Keep the in-app sign-in free of purchase flows: "Subscribe on the web" opens the
  website in the browser. Selling digital content inside a Store app would bring in
  Store commerce policies, so keep the app as a reader for existing accounts.

## Regenerating assets

```bash
npm run icons    # build/icon.ico, build/icon.png, build/appx/* from assets/*.svg (uses sharp)
npm run vendor   # refresh pdf.js (needs `npm i -D pdfjs-dist@6.5.438`) and fonts from ../flash-math-site
```

Only scale-qualified (`.scale-100` … `.scale-400`) and `targetsize-*` tile names are
generated. electron-builder runs `makepri` on them; don't add unqualified duplicates,
or makepri fails with conflicting candidates.
