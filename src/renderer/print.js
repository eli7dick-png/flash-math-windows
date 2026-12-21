/*
 * Hidden print window. Receives the server-stamped PDF (already counted),
 * rasterises each page with pdf.js and lays the pages out one per sheet.
 * The main process then calls webContents.print({ silent: true, ... }).
 */
import * as pdfjsLib from './vendor/pdfjs/pdf.min.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = './vendor/pdfjs/pdf.worker.min.mjs';

const bridge = window.printBridge;

async function build({ bytes, dpi }) {
  const scale = Math.max(1, Math.min(Number(dpi) || 200, 300)) / 72;
  const task = pdfjsLib.getDocument({ data: bytes, isEvalSupported: false, enableXfa: false });
  const doc = await task.promise;
  const sheets = document.getElementById('sheets');
  let widthPt = 612;
  let heightPt = 792;
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const vp1 = page.getViewport({ scale: 1 });
    if (n === 1) {
      widthPt = vp1.width;
      heightPt = vp1.height;
    }
    const vp = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(vp.width);
    canvas.height = Math.floor(vp.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
    const img = document.createElement('img');
    img.className = 'sheet';
    img.alt = '';
    img.src = URL.createObjectURL(blob);
    sheets.appendChild(img);
    page.cleanup();
  }
  await task.destroy();
  // CSSOM rule (allowed by the CSP, unlike an inline <style>).
  document.styleSheets[0].insertRule(`@page { size: ${widthPt}pt ${heightPt}pt; margin: 0; }`, 0);
  await Promise.all([...document.images].map((img) => img.decode().catch(() => {})));
  return { pages: document.images.length, widthPt, heightPt };
}

bridge.onDocument((payload) => {
  build(payload)
    .then((info) => bridge.ready(info))
    .catch((e) => bridge.failed(e && e.message));
});

// No interaction in this window.
document.addEventListener('contextmenu', (e) => e.preventDefault());
