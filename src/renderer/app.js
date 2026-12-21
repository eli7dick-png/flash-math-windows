/*
 * Flash Math for Windows: renderer. Three views (sign in, library, viewer)
 * and the in-app print dialog. Everything that touches the network or the
 * printer goes through window.fm (preload) to the main process.
 */
import * as pdfjsLib from './vendor/pdfjs/pdf.min.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = './vendor/pdfjs/pdf.worker.min.mjs';

const fm = window.fm;
const $ = (id) => document.getElementById(id);
const COLORS = { alg1: '--c-alg1', geo: '--c-geo', alg2: '--c-alg2', pre: '--c-pre' };

const state = {
  view: null,
  library: null,
  doc: null, // { id, title, remaining, pdf }
  zoom: 1,
  renderToken: 0,
  observer: null,
  courseFilter: 'all',
};

// ---------------- small helpers ----------------
function h(tag, attrs = {}, children = []) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'vars') for (const [n, val] of Object.entries(v)) el.style.setProperty(n, val);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of [].concat(children)) if (c) el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  return el;
}

let toastTimer;
function toast(msg, isError = false) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.toggle('err', isError);
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 4500);
}

/** Unwrap { ok, data } / { ok:false, error } from the main process. */
async function call(promise) {
  const res = await promise;
  if (res && res.ok) return res.data;
  const err = new Error((res && res.error && res.error.message) || 'Something went wrong.');
  Object.assign(err, (res && res.error) || {});
  throw err;
}

function show(view) {
  for (const v of ['signin', 'library', 'viewer']) $(`view-${v}`).hidden = v !== view;
  state.view = view;
  document.body.dataset.view = view;
}

function courseVar(courseId) {
  return COLORS[courseId] ? `var(${COLORS[courseId]})` : 'var(--ink)';
}

// ---------------- deterrents ----------------
document.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('dragstart', (e) => e.preventDefault());
document.addEventListener('drop', (e) => e.preventDefault());
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('copy', (e) => {
  if (state.view === 'viewer') e.preventDefault();
});
document.addEventListener('selectstart', (e) => {
  if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
});
window.addEventListener(
  'keydown',
  (e) => {
    const k = (e.key || '').toLowerCase();
    if ((e.ctrlKey || e.metaKey) && ['s', 'p', 'u', 'o'].includes(k)) {
      e.preventDefault();
      e.stopPropagation();
    }
  },
  true
);
fm.onBlockedShortcut(({ tag }) => {
  if (tag === 'print') toast(state.view === 'viewer' ? 'Use the Print button: it prints a licensed copy and counts toward your limit.' : 'Open a unit, then use its Print button.');
  if (tag === 'save') toast('Units can be viewed and printed, but not saved.');
});
fm.onSessionExpired(({ message }) => {
  closePrintDialog(true);
  state.library = null;
  showSignIn(message);
});

// External links (only keys the main process knows about).
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-open]');
  if (t) {
    e.preventDefault();
    fm.open(t.getAttribute('data-open'));
  }
});

// ---------------- sign in ----------------
function showSignIn(errorMsg) {
  show('signin');
  const err = $('signin-error');
  err.hidden = !errorMsg;
  err.textContent = errorMsg || '';
  $('signin-password').value = '';
  setTimeout(() => ($('signin-email').value ? $('signin-password') : $('signin-email')).focus(), 30);
}

$('signin-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('signin-email').value.trim();
  const password = $('signin-password').value;
  const err = $('signin-error');
  const btn = $('signin-submit');
  if (!email || !password) {
    err.textContent = 'Enter your email and password.';
    err.hidden = false;
    return;
  }
  btn.disabled = true;
  btn.textContent = 'Signing in…';
  err.hidden = true;
  try {
    await call(fm.auth.signIn(email, password));
    $('signin-password').value = '';
    await showLibrary(true);
  } catch (ex) {
    err.textContent = ex.message;
    err.hidden = false;
    $('signin-password').select();
  } finally {
    btn.disabled = false;
    btn.textContent = 'Sign in';
  }
});

// ---------------- library ----------------
function libPanel(title, text, buttons = []) {
  const s = $('lib-state');
  s.replaceChildren(h('div', { class: 'panel center' }, [h('h2', { text: title }), h('p', { class: 'muted', text }), ...buttons]));
}

function skeletons() {
  const grid = h('div', { class: 'unit-list' });
  for (let i = 0; i < 8; i++) grid.appendChild(h('div', { class: 'skeleton' }));
  $('lib-state').replaceChildren(grid);
}

function renderAccount(data) {
  $('acct-email').textContent = data.user.email;
  const st = $('acct-status');
  st.textContent = data.active ? 'Active license' : 'Not subscribed';
  st.classList.toggle('on', data.active);
}

function renderInactive() {
  libPanel(
    'Your login is not subscribed yet',
    'Subscribe on the website to open the full library. If your school bought a license, ask your administrator to activate your login, then refresh.',
    [
      h('button', { class: 'btn btn-flash', type: 'button', text: 'Subscribe on the web', 'data-open': 'subscribe' }),
      h('button', { class: 'btn btn-ghost', type: 'button', text: 'Refresh status', onclick: () => showLibrary(true) }),
    ]
  );
}

function groupsOf(docs) {
  const groups = [];
  const by = {};
  for (const d of docs) {
    if (!by[d.courseId]) {
      by[d.courseId] = { id: d.courseId, name: d.course, docs: [] };
      groups.push(by[d.courseId]);
    }
    by[d.courseId].docs.push(d);
  }
  return groups;
}

function unitCard(d, color) {
  const label = d.unit ? `UNIT ${String(d.unit).padStart(2, '0')}` : 'RESOURCE';
  if (!d.available) {
    return h('article', { class: 'unit off', vars: { '--c': color } }, [
      h('span', { class: 'n', text: label }),
      h('h3', { text: d.title }),
      h('div', { class: 'row' }, [h('span', { class: 'badge soon', text: 'In production' })]),
    ]);
  }
  const left = Number(d.printsRemaining);
  const open = () => openViewer(d.id, `${d.course} · Unit ${d.unit}: ${d.title}`);
  return h(
    'article',
    {
      class: 'unit live',
      vars: { '--c': color },
      tabindex: '0',
      role: 'button',
      'aria-label': `Open ${d.title}`,
      onclick: open,
      onkeydown: (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          open();
        }
      },
    },
    [
      h('span', { class: 'n', text: label }),
      h('h3', { text: d.title }),
      h('div', { class: 'row' }, [
        h('span', { class: `prints${left === 0 ? ' zero' : ''}`, text: Number.isFinite(left) ? `${left} of ${d.printsAllowed} prints left` : '' }),
        h('span', { class: 'btn btn-sm', text: 'Open' }),
      ]),
    ]
  );
}

function renderLibrary(data) {
  const s = $('lib-state');
  const groups = groupsOf(data.docs);
  const live = data.docs.filter((d) => d.available).length;

  const notice = h('div', { class: 'panel notice' }, [
    h('div', {}, [
      h('strong', { text: 'Every page you open is licensed to you.' }),
      h('small', { text: `Each unit can be printed ${data.maxPrints} times. ${live} of ${data.docs.length} units are ready. Need more prints? Ask your administrator.` }),
    ]),
  ]);

  const tabs = h('div', { class: 'course-tabs', role: 'toolbar', 'aria-label': 'Filter by course' });
  const addChip = (id, name, color) => {
    tabs.appendChild(
      h(
        'button',
        {
          class: 'chip',
          type: 'button',
          'aria-pressed': String(state.courseFilter === id),
          vars: color ? { '--c': color } : undefined,
          onclick: () => {
            state.courseFilter = id;
            renderLibrary(data);
          },
        },
        [color ? h('i', { 'aria-hidden': 'true' }) : null, name]
      )
    );
  };
  addChip('all', 'All courses');
  groups.forEach((g) => addChip(g.id, g.name, courseVar(g.id)));

  const sections = groups
    .filter((g) => state.courseFilter === 'all' || state.courseFilter === g.id)
    .map((g) => {
      const color = courseVar(g.id);
      const ready = g.docs.filter((d) => d.available).length;
      return h('section', { class: 'lib-course', vars: { '--c': color }, 'aria-label': g.name }, [
        h('h2', {}, [h('i', { 'aria-hidden': 'true' }), g.name, h('small', { text: `${ready}/${g.docs.length} READY` })]),
        h('div', { class: 'unit-list' }, g.docs.map((d) => unitCard(d, color))),
      ]);
    });

  s.replaceChildren(notice, tabs, ...sections);
}

async function showLibrary(force = false) {
  show('library');
  if (state.library && !force) {
    renderAccount(state.library);
    return state.library.active ? renderLibrary(state.library) : renderInactive();
  }
  skeletons();
  try {
    const data = await call(fm.library());
    state.library = data;
    renderAccount(data);
    if (data.active) renderLibrary(data);
    else renderInactive();
  } catch (e) {
    if (e.code === 'expired' || e.status === 401) return; // onSessionExpired handles it
    libPanel('Could not load your library', e.message, [h('button', { class: 'btn', type: 'button', text: 'Try again', onclick: () => showLibrary(true) })]);
  }
}

$('refresh-btn').addEventListener('click', () => showLibrary(true));
$('signout-btn').addEventListener('click', async () => {
  await fm.auth.signOut();
  state.library = null;
  state.doc = null;
  showSignIn();
});

// ---------------- viewer ----------------
function viewerMessage(text, button) {
  const box = h('div', { class: 'viewer-msg' }, [h('div', { text })]);
  if (button) box.appendChild(button);
  $('pages').replaceChildren(box);
}

function setTitle(text) {
  const t = $('doc-title');
  t.replaceChildren(document.createTextNode(text), h('small', { text: 'Flash Math · licensed copy' }));
  document.title = `${text} | Flash Math`;
}

function updatePrintButton() {
  const btn = $('print-btn');
  const r = state.doc ? state.doc.remaining : null;
  btn.textContent = r === null || r === undefined ? 'Print' : r > 0 ? `Print (${r} left)` : 'No prints left';
  btn.disabled = !state.doc || !state.doc.pdf || r === 0;
}

function baseScale(page) {
  const vp = page.getViewport({ scale: 1 });
  const avail = Math.min($('pages').clientWidth - 48, 1100);
  return Math.max(0.4, Math.min(avail / vp.width, 2));
}

async function renderPage(page, canvas, token) {
  const vp = page.getViewport({ scale: baseScale(page) * state.zoom });
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  canvas.width = Math.floor(vp.width * dpr);
  canvas.height = Math.floor(vp.height * dpr);
  canvas.style.width = `${Math.floor(vp.width)}px`;
  canvas.style.height = `${Math.floor(vp.height)}px`;
  if (token !== state.renderToken) return;
  await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined }).promise;
  canvas.dataset.rendered = String(token);
}

async function renderAll() {
  const doc = state.doc && state.doc.pdf;
  if (!doc) return;
  const token = ++state.renderToken;
  $('zoom-label').textContent = `${Math.round(state.zoom * 100)}%`;
  $('page-count').textContent = `${doc.numPages} page${doc.numPages === 1 ? '' : 's'}`;
  if (state.observer) state.observer.disconnect();
  const first = await doc.getPage(1);
  const vp = first.getViewport({ scale: baseScale(first) * state.zoom });
  const canvases = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const c = h('canvas', { class: 'page-canvas', role: 'img', 'aria-label': `Page ${n} of ${doc.numPages}`, 'data-page': String(n) });
    c.style.width = `${Math.floor(vp.width)}px`;
    c.style.height = `${Math.floor(vp.height)}px`;
    canvases.push(c);
  }
  $('pages').replaceChildren(...canvases);
  state.observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const c = entry.target;
        if (c.dataset.rendered === String(token)) continue;
        state.observer.unobserve(c);
        doc.getPage(Number(c.dataset.page)).then((p) => renderPage(p, c, token)).catch(() => {});
      }
    },
    { root: $('pages'), rootMargin: '800px 0px' }
  );
  canvases.forEach((c) => state.observer.observe(c));
}

async function closeDoc() {
  if (state.observer) state.observer.disconnect();
  state.renderToken++;
  if (state.doc && state.doc.pdf) {
    try {
      await state.doc.pdf.destroy();
    } catch {
      /* ignore */
    }
  }
  state.doc = null;
  $('pages').replaceChildren();
}

async function openViewer(docId, fallbackTitle) {
  await closeDoc();
  show('viewer');
  state.zoom = 1;
  state.doc = { id: docId, title: fallbackTitle, remaining: null, pdf: null };
  setTitle(fallbackTitle || 'Loading…');
  $('page-count').textContent = '';
  updatePrintButton();
  const spinner = h('div', { class: 'viewer-msg' }, [h('div', { class: 'spinner' }), h('div', { text: 'Preparing your licensed copy…' })]);
  $('pages').replaceChildren(spinner);
  try {
    const res = await call(fm.openDocument(docId));
    if (!state.doc || state.doc.id !== docId) return;
    state.doc.title = res.title || fallbackTitle;
    state.doc.remaining = res.remaining;
    setTitle(state.doc.title);
    const pdf = await pdfjsLib.getDocument({ data: res.bytes, isEvalSupported: false, disableAutoFetch: true, enableXfa: false }).promise;
    if (!state.doc || state.doc.id !== docId) {
      pdf.destroy();
      return;
    }
    state.doc.pdf = pdf;
    updatePrintButton();
    await renderAll();
  } catch (e) {
    if (e.code === 'expired' || e.status === 401) return;
    viewerMessage(e.message || 'Could not open this unit.', h('button', { class: 'btn btn-light btn-sm', type: 'button', text: 'Back to library', onclick: backToLibrary }));
  }
}

async function backToLibrary() {
  await closeDoc();
  await showLibrary(false);
}

$('back-btn').addEventListener('click', backToLibrary);
$('zoom-in').addEventListener('click', () => {
  state.zoom = Math.min(3, +(state.zoom + 0.15).toFixed(2));
  renderAll();
});
$('zoom-out').addEventListener('click', () => {
  state.zoom = Math.max(0.4, +(state.zoom - 0.15).toFixed(2));
  renderAll();
});
$('zoom-fit').addEventListener('click', () => {
  state.zoom = 1;
  renderAll();
});
let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => state.view === 'viewer' && renderAll(), 250);
});
$('pages').addEventListener(
  'wheel',
  (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    state.zoom = Math.min(3, Math.max(0.4, +(state.zoom + (e.deltaY < 0 ? 0.1 : -0.1)).toFixed(2)));
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(renderAll, 120);
  },
  { passive: false }
);

// ---------------- print dialog ----------------
const dialog = $('print-dialog');
const pd = { printers: [], selected: null, busy: false };

function setRemaining(n) {
  $('pd-remaining').textContent = n === null || n === undefined ? '–' : String(n);
  $('pd-remaining-label').textContent = n === 1 ? 'print left for this unit' : 'prints left for this unit';
}

function syncPrintButton() {
  const r = state.doc ? state.doc.remaining : null;
  $('pd-print').disabled = pd.busy || !pd.selected || r === 0;
  $('pd-refresh').disabled = pd.busy;
  $('pd-cancel').disabled = pd.busy;
}

function renderPrinters(list) {
  const wrap = $('pd-printers');
  const empty = $('pd-empty');
  pd.printers = list.allowed;
  if (!pd.printers.some((p) => p.name === pd.selected)) {
    pd.selected = (pd.printers.find((p) => p.isDefault) || pd.printers[0] || {}).name || null;
  }
  if (!pd.printers.length) {
    $('pd-printers-wrap').hidden = true;
    empty.hidden = false;
    const hiddenTxt = list.hiddenCount
      ? ` ${list.hiddenCount} save-to-file printer${list.hiddenCount === 1 ? ' was' : 's were'} found (${list.hiddenNames.slice(0, 3).join(', ')}${list.hiddenCount > 3 ? ', …' : ''}), but licensed copies can only go to paper.`
      : '';
    empty.replaceChildren(
      h('b', { text: 'No physical printer found' }),
      document.createTextNode(
        `Connect a printer (USB, network or your school's print queue), make sure it shows in Windows Settings › Bluetooth & devices › Printers & scanners, then press Refresh printers.${hiddenTxt} No print has been used.`
      )
    );
  } else {
    $('pd-printers-wrap').hidden = false;
    empty.hidden = true;
    wrap.replaceChildren(
      ...pd.printers.map((p) => {
        const input = h('input', { type: 'radio', name: 'printer', value: p.name, checked: p.name === pd.selected });
        const row = h('label', { class: `printer${p.name === pd.selected ? ' selected' : ''}` }, [
          input,
          h('div', {}, [h('div', { class: 'pn', text: p.displayName }), h('div', { class: 'pd', text: [p.isDefault ? 'Default printer' : '', p.description].filter(Boolean).join(' · ') || 'Ready' })]),
        ]);
        input.addEventListener('change', () => {
          pd.selected = p.name;
          wrap.querySelectorAll('.printer').forEach((r) => r.classList.toggle('selected', r === row));
          syncPrintButton();
        });
        return row;
      })
    );
  }
  syncPrintButton();
}

async function loadPrinters() {
  $('pd-printers').replaceChildren(h('div', { class: 'pd-progress' }, [h('div', { class: 'spinner dark' }), h('span', { text: 'Looking for printers…' })]));
  try {
    renderPrinters(await call(fm.listPrinters()));
  } catch (e) {
    renderPrinters({ allowed: [], hiddenCount: 0, hiddenNames: [] });
    toast(e.message, true);
  }
}

function progress(text) {
  const box = $('pd-progress');
  box.hidden = !text;
  $('pd-progress-text').textContent = text || '';
}

async function openPrintDialog() {
  if (!state.doc || !state.doc.pdf) return;
  pd.busy = false;
  progress('');
  $('pd-doc').textContent = state.doc.title;
  setRemaining(state.doc.remaining);
  dialog.showModal();
  syncPrintButton();
  // Fresh allowance from the server (no print consumed).
  call(fm.printAllowance(state.doc.id))
    .then((a) => {
      if (state.doc && typeof a.remaining === 'number') {
        state.doc.remaining = a.remaining;
        setRemaining(a.remaining);
        updatePrintButton();
        syncPrintButton();
      }
    })
    .catch(() => {});
  await loadPrinters();
}

function closePrintDialog(force = false) {
  if (pd.busy && !force) return;
  if (dialog.open) dialog.close();
}

const STAGES = {
  checking: 'Checking the printer…',
  counting: 'Counting this print…',
  rendering: 'Preparing pages…',
  printing: 'Sending to the printer…',
};
fm.onPrintProgress(({ stage }) => progress(STAGES[stage] || 'Working…'));

async function doPrint() {
  if (!pd.selected || !state.doc) return;
  pd.busy = true;
  syncPrintButton();
  progress(STAGES.checking);
  try {
    const r = await call(fm.print(state.doc.id, pd.selected));
    if (typeof r.remaining === 'number') state.doc.remaining = r.remaining;
    updatePrintButton();
    pd.busy = false;
    closePrintDialog();
    const left = state.doc.remaining;
    toast(left > 0 ? `Sent to printer. ${left} print${left === 1 ? '' : 's'} left for this unit.` : 'Sent to printer. That was your last print for this unit.');
    refreshLibraryCounts();
  } catch (e) {
    pd.busy = false;
    progress('');
    if (e.code === 'limit') {
      state.doc.remaining = 0;
      setRemaining(0);
    } else if (typeof e.remaining === 'number') {
      state.doc.remaining = e.remaining;
      setRemaining(e.remaining);
    }
    updatePrintButton();
    syncPrintButton();
    if (e.code === 'expired' || e.status === 401) return;
    if (e.code === 'printer') loadPrinters();
    toast(e.message, true);
    if (e.counted) refreshLibraryCounts();
  }
}

function refreshLibraryCounts() {
  call(fm.library())
    .then((d) => {
      state.library = d;
    })
    .catch(() => {});
}

$('print-btn').addEventListener('click', openPrintDialog);
$('pd-cancel').addEventListener('click', () => closePrintDialog());
$('pd-refresh').addEventListener('click', loadPrinters);
$('pd-print').addEventListener('click', doPrint);
dialog.addEventListener('cancel', (e) => {
  if (pd.busy) e.preventDefault();
});

// ---------------- boot ----------------
(async function boot() {
  try {
    const info = await call(fm.appInfo());
    $('app-version').textContent = `Flash Math for Windows ${info.version}`;
  } catch {
    /* ignore */
  }
  let status = { signedIn: false };
  try {
    status = await call(fm.auth.status());
  } catch {
    /* ignore */
  }
  if (status.signedIn) {
    $('signin-email').value = status.email || '';
    await showLibrary(true);
  } else {
    showSignIn();
  }
  document.body.dataset.ready = '1';
})();

// Exposed for automated screenshots only (no privileges: just UI navigation).
window.__fmTest = { openViewer, openPrintDialog, showLibrary, state };
