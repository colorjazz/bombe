// Brûle la pile — application de l'enseignant.
// Les copies restent en mémoire dans cet onglet ; seule la clé d'accès est retenue sur l'appareil.

const MAX_SIDE = 2000;          // pixels, côté le plus long d'une page envoyée (précision du surlignage)
const JPEG_QUALITY = 0.85;
const MAX_PAGES_PER_COPY = 30;
const LONG_COPY = 10;            // au-delà, les pages sont réduites avant l'envoi (taille de la requête)
const MAX_RUBRIC_PAGES = 10;
const CONCURRENCY = 5;
const KEY_STORAGE = 'ce.accessKey';
const PDFJS = '/vendor/pdfjs'; // pdf.js 3.11.174, hébergé sur le site

import { t, tr, trTo, lang, startI18n } from './i18n.js';
import { refineToInk } from './boxes.js';
import { looksSideways, rotateDataUrl } from './orient.js';
import { startCamera } from './camera.js';
import { PDA_NOTIONS, PDA_SEC_NOTIONS, notionsFor, pdaDefault, cote } from './pda.js';
import { buildDocx } from './docx.js';

const $ = (id) => document.getElementById(id);
// Orthopédagogie (4e choix de « Vous enseignez au ») : correction de la langue + fiche du scripteur. Déclarée ici :
// setKind, appelée tôt au démarrage, s'en sert.
let ortho = false;
try { ortho = localStorage.getItem('ce.ortho') === '1'; } catch { /* ignoré */ }
// Fiche d'autocorrection (cégep, 3e onglet) : préparer les fiches à partir des textes, ou vérifier des fiches remplies.
let fiche = false, ficheMode = 'preparer';
try { fiche = localStorage.getItem('ce.fiche') === '1'; ficheMode = localStorage.getItem('ce.ficheMode') === 'verifier' ? 'verifier' : 'preparer'; } catch { /* ignoré */ }
// Mode guidé : la tâche choisie, l'étape en cours, et le nombre de pages par élève (« 5 » : nombre variable).
// À chaque visite, le mode guidé redemande la tâche.
// on : mode guidé ; sinon autonome, avec son affichage simple ou avancé (« ce.ui »).
const guide = { task: null, step: 'tache', per: '1', on: true };
// Mode autonome : trois étapes (par défaut) ou l'ancienne présentation, tout sur une page (« ce.pres »).
const steps = { step: 1, more: false, classic: false };
try { steps.classic = localStorage.getItem('ce.pres') === 'classique'; } catch { /* ignoré */ }
try {
  guide.per = localStorage.getItem('ce.guidePer') || '1';
  const m = localStorage.getItem('ce.mode');
  guide.on = m ? m === 'guide' : localStorage.getItem('ce.ui') !== 'adv'; // avant « ce.mode » : « ce.ui » valait guide ou adv
} catch { /* ignoré */ }

const state = {
  key: null,
  pagesLeft: null,
  rubricPages: [],   // { id, url }
  pages: [],         // { id, url, file, startsNew }
  status: {},        // id de la première page d'une copie → { state: 'running'|'error', msg }
  results: [],
  open: new Set(),
  running: false,
  kind: 'content', // 'content' : correction de copies · 'lang' : correction de la langue
  exported: true,
  evalComments: [], // commentaires types de l'évaluation en cours (Mes évaluations)
};

// ---------- Petits utilitaires ----------

const uid = () => crypto.randomUUID();
const pctText = (n) => (lang === 'en' ? `${n}%` : `${n} %`); // typographie : « 85 % » en français, « 85% » en anglais
// Accord du nombre : « 1 copie », « 3 copies » (au lieu de « copie(s) »).
const pl = (n, one, many) => `${n} ${n > 1 ? many : one}`;
const fmt = (n) => (n == null ? '—' : Number(n).toLocaleString(lang === 'en' ? 'en-CA' : 'fr-CA', { maximumFractionDigits: 2 }));

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k.includes('-')) el.setAttribute(k, v);
    else if (v !== false && v != null) el[k] = v;
  }
  el.append(...children.flat(Infinity).filter((c) => c != null && c !== false));
  return el;
}
// Icônes au trait (SVG), à la place des emoji. Définies tôt : des fonctions appelées au démarrage les utilisent.
const ICONES = {
  groupe: '<circle cx="9" cy="8.5" r="3.3"/><path d="M3 19.5a6 6 0 0 1 12 0"/><circle cx="16.8" cy="10" r="2.6"/><path d="M14.4 14.6a4.8 4.8 0 0 1 6.9 4.4"/>',
  eleve: '<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0"/>',
  evolution: '<path d="M3 17.5l6-6 4 4 8-8"/><path d="M15.5 7.5H21v5.5"/>',
  cible: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="3"/><path d="M12 2.5v4M12 17.5v4M2.5 12h4M17.5 12h4"/>',
  imprimante: '<path d="M7 8V3.5h7.5L17 6v2"/><path d="M14.5 3.5V6H17"/><rect x="3" y="8" width="18" height="8.5" rx="2"/><path d="M6 13h12"/><rect x="7" y="13" width="10" height="7.5" rx=".8"/>',
  pi: '<rect x="5" y="4.5" width="14" height="16.5" rx="2"/><rect x="9" y="2.8" width="6" height="3.4" rx="1"/><path d="M9 13.5l2.2 2.2L15.5 11.4"/>',
};
const icone = (k) => h('span', { class: 'ico-svg', 'aria-hidden': 'true', innerHTML: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONES[k] || ''}</svg>` });

const store = {
  get: () => { try { return localStorage.getItem(KEY_STORAGE); } catch { return null; } },
  set: (v) => { try { localStorage.setItem(KEY_STORAGE, v); } catch { /* navigation privée */ } },
  del: () => { try { localStorage.removeItem(KEY_STORAGE); } catch { /* idem */ } },
};

function banner(type, text) {
  $('banner').replaceChildren(text ? h('div', { class: `banner ${type}` }, h('span', { textContent: text }),
    h('button', { class: 'icon-btn', type: 'button', textContent: '×', onclick: () => banner() })) : '');
}

async function api(path, { method = 'GET', body, auth = true } = {}) {
  const res = await fetch(path, {
    method,
    headers: { 'X-Lang': $('out-lang').value || lang, ...(state.qc && $('qc').checked ? { 'X-Region': 'qc' } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...(auth && state.key ? { Authorization: `Bearer ${state.key}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Erreur ${res.status}`), { status: res.status });
  return data;
}

// ---------- Accès (clé, essai, achat) ----------

function setBalance(pages) {
  state.pagesLeft = pages;
  const b = $('balance');
  b.hidden = pages == null;
  b.textContent = `${fmt(pages)} page${pages > 1 ? 's' : ''} restante${pages > 1 ? 's' : ''}`;
  b.classList.toggle('low', pages < 30);
  b.dataset.buy = tr('Acheter');
  renderSummary();
}

async function useKey(key) {
  if (state.key && state.key !== key.trim().toUpperCase()) { evals.list = null; evals.cur = null; evalsBar(); } // autre clé : autres évaluations
  state.key = key.trim().toUpperCase();
  const data = await api('/api/balance');
  store.set(state.key);
  setBalance(data.pages);
  state.qc = !!data.qc; $('qc-field').hidden = !state.qc; // option offerte seulement si le serveur a la clé Vertex
  $('gate').hidden = true;
  $('app').hidden = false;
  $('buy-open').hidden = $('logout').hidden = $('invite-open').hidden = false;
}

function showGate(msg = '') {
  state.key = null;
  $('gate').hidden = false;
  $('app').hidden = true;
  $('balance').hidden = $('buy-open').hidden = $('logout').hidden = $('invite-open').hidden = true;
  $('gate-msg').textContent = msg;
}

// Accueil, une seule fois par appareil : les 3 étapes et les limites à connaître, avec un lien vers le guide.
function maybeWelcome() {
  let onboarded = false;
  try { onboarded = localStorage.getItem('ce.onboard') === '1'; } catch { /* ignoré */ }
  if (!onboarded && $('newkey').hidden && !$('app').hidden && !$('g-onboard')) { showOnboard(); return; }
  let seen = false;
  try { seen = localStorage.getItem('ce.welcome') === '1'; } catch { /* ignoré */ }
  const langFirst = state.kind === 'lang'; // primaire : la fenêtre parle de la correction de la langue, pas d'un corrigé
  $('welcome-lang').hidden = !langFirst; $('welcome-copies').hidden = langFirst;
  if (!seen && $('newkey').hidden && !$('app').hidden) $('welcome').hidden = false;
}
// Le navigateur se souvient qu'un essai y a été pris (sans garder la clé : sur un ordinateur partagé, le collègue
// suivant ne doit pas récupérer les pages d'un autre). Reprendre un essai demande alors un clic de plus.
const TRIAL_TAKEN = 'ce.trialTaken';
async function startTrial(force = false) {
  let taken = false;
  try { taken = localStorage.getItem(TRIAL_TAKEN) === '1'; } catch { /* navigation privée */ }
  if (taken && force !== true) { $('trial-taken').hidden = false; return; }
  $('trial-taken').hidden = true;
  $('trial').disabled = true;
  try {
    const { key } = await api('/api/trial', { method: 'POST', auth: false });
    try { localStorage.setItem(TRIAL_TAKEN, '1'); } catch { /* idem */ }
    await useKey(key);
    $('newkey-value').textContent = key;
    $('newkey').hidden = false;
  } catch (err) {
    $('gate-msg').textContent = err.message;
  } finally {
    $('trial').disabled = false;
  }
}

async function buy(pack) {
  $('buy-msg').textContent = '';
  try {
    const { url } = await api('/api/checkout', { method: 'POST', auth: false, body: { pack, key: state.key || undefined, ref: referralCode() || undefined } });
    if (state.results.length && !state.exported && !confirm(tr('Vos résultats non téléchargés seront perdus en quittant la page. Continuer vers le paiement ?'))) return;
    state.exported = true;
    location.href = url;
  } catch (err) {
    $('buy-msg').textContent = err.message;
  }
}

// ---------- Préparation des pages (redimensionnement, PDF → images) ----------

function canvasToJpeg(canvas) { return canvas.toDataURL('image/jpeg', JPEG_QUALITY); }

function fitCanvas(w, h, maxSide = MAX_SIDE) {
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * scale);
  c.height = Math.round(h * scale);
  return c;
}

// Bibliothèques chargées seulement au besoin (versions figées).
const LIBS = {
  heic: '/vendor/heic2any-0.0.4.min.js',
  mammoth: '/vendor/mammoth-1.8.0.browser.min.js',
  html2canvas: '/vendor/html2canvas-1.4.1.min.js',
  tesseract: '/vendor/tesseract-5.1.1/tesseract.min.js',
};
const loaded = {};
function loadLib(name) {
  loaded[name] ||= new Promise((resolve, reject) => {
    const s = h('script', { src: LIBS[name] });
    s.onload = resolve;
    s.onerror = () => { loaded[name] = null; reject(new Error(tr('module de lecture indisponible (rechargez la page)'))); };
    document.head.append(s);
  });
  return loaded[name];
}

const ext = (file) => (file.name.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
const isHeic = (file) => /heic|heif/.test(file.type) || ['heic', 'heif'].includes(ext(file));
const isImage = (file) => file.type.startsWith('image/') || ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'heic', 'heif'].includes(ext(file));
const isDocx = (file) => ext(file) === 'docx' || file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const isText = (file) => ext(file) === 'txt' || file.type === 'text/plain';

async function decodeImage(file) {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch (err) {
    // Photos d'iPhone (HEIC) : Chrome et Edge ne savent pas les lire, on les convertit d'abord.
    if (!isHeic(file)) throw new Error('image illisible');
    await loadLib('heic');
    const out = await window.heic2any({ blob: file, toType: 'image/jpeg', quality: 0.92 });
    return createImageBitmap(Array.isArray(out) ? out[0] : out);
  }
}

// Word et texte brut : mis en page comme des feuilles lettre, puis découpés en pages images.
async function documentToJpegs(html) {
  await loadLib('html2canvas');
  const sheet = h('div');
  sheet.style.cssText = 'position:fixed;left:-10000px;top:0;width:816px;padding:72px;box-sizing:border-box;background:#fff;color:#111;font:15px/1.6 Georgia,serif';
  sheet.innerHTML = html; // contenu converti localement (Word / texte), jamais exécuté : aucune balise script n'est produite
  sheet.querySelectorAll('script, iframe, object').forEach((el) => el.remove());
  sheet.querySelectorAll('img').forEach((img) => { img.style.maxWidth = '100%'; });
  // Tableaux (grilles d'évaluation) : bordures et cellules lisibles ; sans elles, l'IA voyait un bloc de texte sans colonnes.
  sheet.querySelectorAll('table').forEach((t) => { t.style.cssText = 'border-collapse:collapse;width:100%;table-layout:fixed;margin:8px 0'; });
  sheet.querySelectorAll('td, th').forEach((c) => { c.style.cssText = 'border:1px solid #555;padding:4px 6px;vertical-align:top;font-size:12px;line-height:1.35;overflow-wrap:anywhere'; });
  document.body.append(sheet);
  try {
    const full = await window.html2canvas(sheet, { scale: 2, backgroundColor: '#ffffff', logging: false });
    const pageH = 1056 * 2;
    const out = [];
    for (let y = 0; y < full.height; y += pageH) {
      const c = document.createElement('canvas');
      c.width = full.width; c.height = pageH;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(full, 0, y, full.width, Math.min(pageH, full.height - y), 0, 0, full.width, Math.min(pageH, full.height - y));
      const f = fitCanvas(c.width, c.height);
      f.getContext('2d').drawImage(c, 0, 0, f.width, f.height);
      out.push(canvasToJpeg(f));
    }
    return out;
  } finally {
    sheet.remove();
  }
}

// Commentaires Word déjà présents dans le fichier (d'un correcteur, ou un Word annoté réimporté) : leurs renvois
// (« [CO1.1] ») et leur texte ne font pas partie de la copie de l'élève.
function stripWordComments(root) {
  root.querySelectorAll('a[href^="#comment"], a[id^="comment-ref"]').forEach((a) => (a.closest('sup') || a).remove());
  root.querySelectorAll('[id^="comment-"]').forEach((n) => n.closest('dl, dd, li') ? n.closest('dl, dd, li').remove() : n.remove());
}

// Word : le texte est mis en page en images ; une grande image collée dans le document (grille numérisée, photo)
// devient sa propre page en pleine résolution, au lieu d'être réduite à la largeur d'une page.
async function docxToJpegs(file) {
  await loadLib('mammoth');
  const { value } = await window.mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() });
  if (!value.trim()) throw new Error('document vide');
  const tmp = document.createElement('div');
  tmp.innerHTML = value;
  stripWordComments(tmp);
  const big = [];
  for (const img of [...tmp.querySelectorAll('img')]) {
    const el = await loadImage(img.src).catch(() => null);
    if (el && Math.max(el.width, el.height) >= 900) { big.push(el); img.replaceWith(document.createTextNode(`[image ${big.length}, page à part]`)); }
  }
  const pages = tmp.textContent.replace(/\[image \d+, page à part\]/g, '').trim().length > 40 || !big.length ? await documentToJpegs(tmp.innerHTML) : [];
  for (const el of big) {
    const c = fitCanvas(el.width, el.height);
    c.getContext('2d').drawImage(el, 0, 0, c.width, c.height);
    pages.push(canvasToJpeg(c));
  }
  return pages;
}

// Texte d'un document Word, tableaux compris (une ligne par rangée, cellules séparées par « | ») : pour lire une
// grille, le texte exact vaut mieux qu'une image.
async function docxToText(file) {
  await loadLib('mammoth');
  const { value } = await window.mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() });
  const tmp = document.createElement('div');
  tmp.innerHTML = value;
  stripWordComments(tmp);
  const lines = [];
  const walk = (node) => {
    for (const n of node.children) {
      if (n.tagName === 'TABLE') {
        for (const tr of n.querySelectorAll('tr')) lines.push(`| ${[...tr.children].map((c) => c.textContent.replace(/\s+/g, ' ').trim()).join(' | ')} |`);
        lines.push('');
      } else if (/^(P|H[1-6]|LI)$/.test(n.tagName)) { const t = n.textContent.replace(/\s+/g, ' ').trim(); if (t) lines.push(n.tagName === 'LI' ? `- ${t}` : t); }
      else walk(n);
    }
  };
  walk(tmp);
  return lines.join('\n').trim();
}

async function textToJpegs(file) {
  const text = await file.text();
  if (!text.trim()) throw new Error('document vide');
  const esc = text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  return documentToJpegs(`<div style="white-space:pre-wrap">${esc}</div>`);
}

// `rot` : rotation horaire (0, 90, 180, 270) pour redresser une photo prise de côté.
async function imageToJpeg(file, maxSide = MAX_SIDE, quality = JPEG_QUALITY, rot = 0) {
  const bmp = await decodeImage(file);
  const side = rot % 180 !== 0;
  const c = fitCanvas(side ? bmp.height : bmp.width, side ? bmp.width : bmp.height, maxSide);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate((rot * Math.PI) / 180);
  const [w, hh] = side ? [c.height, c.width] : [c.width, c.height];
  ctx.drawImage(bmp, -w / 2, -hh / 2, w, hh);
  bmp.close?.();
  return c.toDataURL('image/jpeg', quality);
}

let pdfjsPromise;
function loadPdfJs() {
  pdfjsPromise ||= new Promise((resolve, reject) => {
    const s = h('script', { src: `${PDFJS}/pdf.min.js` });
    s.onload = () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = `${PDFJS}/pdf.worker.min.js`; resolve(window.pdfjsLib); };
    s.onerror = () => { pdfjsPromise = null; reject(new Error(tr('lecteur PDF indisponible (rechargez la page)'))); };
    document.head.append(s);
  });
  return pdfjsPromise;
}

async function pdfToJpegs(file, onPage) {
  const pdfjs = await loadPdfJs();
  const pdf = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  const out = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    onPage?.(i, pdf.numPages);
    const page = await pdf.getPage(i);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(3, MAX_SIDE / Math.max(base.width, base.height)) });
    const c = fitCanvas(viewport.width, viewport.height);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    out.push(canvasToJpeg(c));
    page.cleanup();
  }
  await pdf.destroy();
  return out;
}

// Raison d'un échec d'import, en mots simples (le détail technique va dans la console).
function fileTrouble(file) {
  if (isHeic(file)) return 'cette photo d’iPhone n’a pas pu être ouverte. Reprenez-la avec le bouton « Prendre les copies en photo », ou envoyez-la de nouveau.';
  if (ext(file) === 'pdf') return 'ce PDF n’a pas pu être ouvert (il est peut-être protégé par un mot de passe ou abîmé). Enregistrez-le de nouveau, puis réessayez.';
  if (file.type.startsWith('image/')) return 'cette photo est abîmée ou incomplète. Reprenez-la.';
  return 'ce fichier n’a pas pu être ouvert. Enregistrez-le en PDF, puis réessayez.';
}

async function filesToPages(files, progress = (text) => banner('info', text)) {
  const out = [];
  const errors = [];
  for (const [k, file] of files.entries()) {
    const of = files.length > 1 ? `Fichier ${k + 1}/${files.length} · ` : '';
    try {
      if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
        const urls = await pdfToJpegs(file, (i, n) => progress(`${of}Lecture de « ${file.name} » : page ${i}/${n}…`));
        urls.forEach((url, i) => out.push({ id: uid(), url, file: file.name, firstOfFile: i === 0 }));
      } else if (isImage(file)) {
        progress(`${of}Lecture de « ${file.name} »…`);
        // `source` garde la photo d'origine : la correction de la langue l'envoie en pleine résolution.
        out.push({ id: uid(), url: await imageToJpeg(file), file: file.name, firstOfFile: true, source: file });
      } else if (isDocx(file) || isText(file)) {
        progress(`${of}Mise en page de « ${file.name} »…`);
        const urls = await (isDocx(file) ? docxToJpegs(file) : textToJpegs(file));
        const docText = isDocx(file) ? await docxToText(file).catch(() => '') : await file.text();
        urls.forEach((url, i) => out.push({ id: uid(), url, file: file.name, firstOfFile: i === 0, ...(i === 0 && docText ? { docText } : {}) }));
      } else {
        errors.push(`${file.name} : ${tr(ext(file) === 'doc' ? 'ce type de fichier n’est pas accepté. Enregistrez-le en PDF ou en Word (.docx).' : 'ce type de fichier n’est pas accepté. Enregistrez-le en PDF.')}`);
      }
    } catch (err) {
      console.warn('Import impossible :', file.name, err);
      errors.push(`${file.name} : ${tr(fileTrouble(file))}`);
    }
  }
  if (out.length) progress('Vérification de l’orientation des pages…');
  const turned = await straighten(out);
  banner(errors.length ? 'err' : turned ? 'info' : '', errors.length ? `${tr(errors.length > 1 ? 'Ces fichiers n’ont pas pu être ajoutés' : 'Ce fichier n’a pas pu être ajouté')} — ${errors.join(' · ')}${out.length ? ` ${tr('Les autres sont prêts.')}` : ''}`
    : turned ? `${pl(turned, 'page photographiée de côté a été redressée', 'pages photographiées de côté ont été redressées')}. Vérifiez les miniatures (bouton ↻ pour pivoter).` : '');
  return out;
}

// Redresse les pages photographiées de côté : l'appli repère les lignes verticales, l'IA donne le sens (gratuit).
async function straighten(pages) {
  if (!state.key) return 0;
  let turned = 0, next = 0;
  const one = async (p) => {
    try {
      const img = await loadImage(p.url);
      if (!looksSideways(img)) return;
      // L'IA reçoit la page tournée dans les deux sens possibles et choisit celle qui se lit à l'endroit.
      // Seule la partie centrale de la page part, que le nom soit masqué ou non : l'en-tête est sur un bord (lequel, on ne
      // le sait pas encore), et la case « Masquer le nom » peut être cochée après l'import. Le centre suffit (18/18 sur de vraies copies).
      const small = await thumbnail(p.url, 768, [0.25, 0.15, 0.75, 0.85]);
      const images = await Promise.all([90, 270].map((d) => rotateDataUrl(small, d, 0.6)));
      const { choice } = await api('/api/orient', { method: 'POST', body: { images } });
      const rotation = choice ? 270 : 90;
      p.url = await rotateDataUrl(p.url, rotation);
      p.rot = rotation;
      turned++;
    } catch { /* en cas de doute, on laisse la page telle quelle : le bouton ↻ permet de la pivoter */ }
  };
  // 4 pages à la fois : l'IA met quelques secondes par page
  await Promise.all(Array.from({ length: Math.min(4, pages.length) }, async () => { while (next < pages.length) await one(pages[next++]); }));
  return turned;
}

async function rotatePage(p) {
  p.url = await rotateDataUrl(p.url, 90);
  p.rot = ((p.rot || 0) + 90) % 360;
  renderPages();
}

// ---------- Regroupement des pages en copies ----------

function applyMode() {
  const mode = $('mode').value;
  const per = Math.round(Number($('per').value));
  state.pages.forEach((p, i) => {
    // Tant que le regroupement n'est pas choisi (ou le nombre de pages pas saisi), on affiche un fichier par copie.
    p.startsNew = mode === 'auto' ? (p.autoStart ?? p.firstOfFile)
      : mode === 'fixed' && per >= 1 ? i % per === 0 : p.firstOfFile;
  });
  if (state.pages[0]) state.pages[0].startsNew = true;
}

// ---------- Détection automatique des copies ----------

// Option « masquer le nom » : le haut de la 1re page (en-tête avec le nom) est blanchi dans le navigateur
// avant l'envoi (le redressement des photos n'envoie jamais que le centre de la page) ; l'enseignant voit toujours la copie complète.
// Hauteur de la bande masquée (part de la page) et pages concernées : réglables, aperçu hachuré sur les miniatures.
const maskFrac = () => Number($('anon-h').value) || 0.14;
const masked = (i) => anonymous() && (i === 0 || $('anon-all').checked);
const anonymous = () => $('anon').checked;
// Nom masqué : la ligne « Nom : … » est repérée sur l'appareil (Tesseract, hébergé sur le site : rien n'est envoyé)
// et seule cette ligne est blanchie. Une bande fixe en haut de page cachait aussi le début des réponses sur les
// en-têtes courts, ou laissait passer le nom sur les en-têtes hauts. Nom introuvable (page de travers, pas de champ
// « Nom ») : repli sur la bande du haut, de la hauteur choisie dans les réglages.
const OCR_DIR = '/vendor/tesseract-5.1.1';
let ocrWorker = null;
const ocr = () => (ocrWorker ||= loadLib('tesseract')
  .then(() => window.Tesseract.createWorker('fra', 1, { workerPath: `${OCR_DIR}/worker.min.js`, corePath: OCR_DIR, langPath: OCR_DIR, gzip: false }))
  .catch((err) => { ocrWorker = null; throw err; }));
const NAME_LABEL = /^(nom|name|prénom|prenom)$/i;
const nameLines = new Map(); // url → [{ y0, y1 }] en fractions de la hauteur, ou null
function nameLine(url) {
  if (!nameLines.has(url)) nameLines.set(url, (async () => {
    try {
      const img = await loadImage(url);
      const k = Math.min(1, 1600 / img.width), w = Math.round(img.width * k), hh = Math.round(img.height * k * 0.45);
      const c = document.createElement('canvas'); c.width = w; c.height = hh;
      c.getContext('2d').drawImage(img, 0, 0, img.width, hh / k, 0, 0, w, hh);
      const { data } = await (await ocr()).recognize(c);
      const H = img.height * k;
      const hits = data.words.filter((x) => x.confidence >= 55 && NAME_LABEL.test(x.text.normalize('NFC').replace(/[^\p{L}]/gu, '')));
      // Le nom manuscrit déborde du libellé imprimé : la ligne est prise large (1,5 fois sa hauteur de chaque côté).
      return hits.length ? hits.map((x) => { const t = x.bbox.y1 - x.bbox.y0; return { y0: Math.max(0, (x.bbox.y0 - 1.5 * t) / H), y1: Math.min(1, (x.bbox.y1 + 1.5 * t) / H) }; }) : null;
    } catch { return null; }
  })());
  return nameLines.get(url);
}
// Zones masquées d'une page : la ligne du nom, sinon la bande du haut.
const maskZones = async (ref) => (await nameLine(ref)) || [{ y0: 0, y1: maskFrac(), fallback: true }];

// La ligne du nom, découpée sur la photo originale (elle ne quitte pas l'appareil), est montrée dans la fiche pour que
// l'enseignant tape le nom sans ouvrir la copie. Partie gauche de la page, là où s'écrit le nom.
const bands = new Map();
function nameBand(url) {
  if (!bands.has(url)) bands.set(url, (async () => {
    try {
      const img = await loadImage(url);
      const z = (await maskZones(url))[0];
      const y0 = img.height * z.y0, sh = img.height * (z.y1 - z.y0), sw = img.width * 0.7, w = 480;
      const c = document.createElement('canvas');
      c.width = w; c.height = Math.max(1, Math.round((w * sh) / sw));
      c.getContext('2d').drawImage(img, 0, y0, sw, sh, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', 0.85);
    } catch { return null; }
  })());
  return bands.get(url);
}

// Image envoyée : les zones du nom blanchies. ref = la photo affichée, sur laquelle le nom a été repéré
// (l'image envoyée peut être une version plus grande de la même page).
function maskName(url, ref = url) {
  return Promise.all([maskZones(ref), loadImage(url)]).then(([zones, img]) => {
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    g.fillStyle = '#fff';
    for (const z of zones) g.fillRect(0, Math.floor(c.height * z.y0), c.width, Math.ceil(c.height * (z.y1 - z.y0)));
    return c.toDataURL('image/jpeg', 0.9);
  });
}

// Page réduite (côté le plus long, qualité JPEG) : pour les travaux longs, la requête reste légère.
async function shrink(url, side, quality) {
  const img = await loadImage(url);
  const k = Math.min(1, side / Math.max(img.width, img.height));
  if (k === 1 && /^data:image\/jpeg/.test(url) && url.length < 400_000) return url;
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', quality);
}

// crop : [x0, y0, x1, y1] en fractions de l'image, pour n'en envoyer qu'une partie.
function thumbnail(url, size = 640, crop = null) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const [fx0, fy0, fx1, fy1] = crop || [0, 0, 1, 1];
      const sx = img.width * fx0, sy = img.height * fy0, sw = img.width * (fx1 - fx0), sh = img.height * (fy1 - fy0);
      const scale = Math.min(1, size / Math.max(sw, sh));
      const c = document.createElement('canvas');
      c.width = Math.round(sw * scale);
      c.height = Math.round(sh * scale);
      c.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
      resolve(c.toDataURL('image/jpeg', 0.6));
    };
    img.onerror = () => reject(new Error('image illisible'));
    img.src = url;
  });
}

// Aperçu des zones masquées sur la miniature ; le repérage du nom se fait en arrière-plan, puis l'aperçu se met à jour.
function maskPreview(p) {
  if (p.zonesFor !== p.url) { p.zonesFor = p.url; p.zones = null; const u = p.url; nameLine(u).then((z) => { if (p.url === u) { p.zones = z || false; renderPages(); } }); }
  const zones = p.zones || [{ y0: 0, y1: maskFrac(), fallback: p.zones === false }];
  return zones.map((z) => h('div', { class: `mask-band ${z.fallback ? 'fallback' : ''}`, style: `top:${z.y0 * 100}%;height:${(z.y1 - z.y0) * 100}%`,
    title: z.fallback ? tr('« Nom » non repéré : le haut de la page est masqué. Vérifiez qu’aucune réponse ne s’y trouve.') : tr('Ligne du nom repérée : masquée, non envoyée') }));
}

const SPLIT_BATCH = 40;
async function detectCopies() {
  const todo = state.pages.filter((p) => p.autoStart === undefined);
  if (!todo.length) { applyMode(); renderPages(); return; }
  state.detecting = true;
  banner();
  try {
    for (let i = 0; i < todo.length; i += SPLIT_BATCH) {
      state.detectProgress = `pages ${i + 1} à ${Math.min(i + SPLIT_BATCH, todo.length)} sur ${todo.length}`;
      renderPages();
      const batch = todo.slice(i, i + SPLIT_BATCH);
      const before = state.pages[state.pages.indexOf(batch[0]) - 1];
      const { pages } = await api('/api/split', { method: 'POST', body: {
        pages: await Promise.all(batch.map(async (p) => thumbnail(anonymous() ? await maskName(p.url) : p.url))), // page de début possible : toujours masquée
        previous: before ? await thumbnail(anonymous() ? await maskName(before.url) : before.url) : undefined,
      } });
      batch.forEach((p, j) => { p.autoStart = pages[j].startsNew; p.detectedName = pages[j].name; });
    }
    applyMode();
    if (!simpleContent()) banner('info', `${pl(bundles().length, 'copie trouvée', 'copies trouvées')}. Vérifiez que chaque copie correspond à un seul élève (cliquez sur une page pour l’agrandir) avant de corriger.`);
  } catch (err) {
    banner('err', `${err.message} Les pages non analysées restent regroupées par fichier.`);
  } finally {
    state.detecting = false;
    renderPages();
  }
}

function bundles() {
  const list = [];
  for (const p of state.pages) {
    if (p.startsNew || !list.length) list.push([]);
    list[list.length - 1].push(p);
  }
  return list;
}

function renderPages() {
  const list = bundles();
  $('pages-zone').hidden = !state.pages.length || (simpleContent() && !state.showPages);
  const mode = $('mode').value;
  $('per').hidden = mode !== 'fixed';
  // « Une photo ou un fichier par élève » avec un fichier de plusieurs pages : c'est peut-être toute une classe.
  const multi = mode === 'file' && list.some((b) => b.length > 1);
  $('mode-hint').hidden = !multi;
  if (multi) $('mode-hint').textContent = 'Attention : un fichier contient plusieurs pages ; il sera corrigé comme la copie d’un seul élève. S’il contient plusieurs élèves, choisissez « Trouver chaque copie pour moi ».';
  const nCopies = list.length;
  $('drop-done').hidden = !state.pages.length;
  $('drop-done').textContent = `✓ ${pl(nCopies, 'copie ajoutée', 'copies ajoutées')} (${pl(state.pages.length, 'page', 'pages')}). Vérifiez-les ci-dessous.`;
  if (state.detecting) {
    $('bundles').replaceChildren(h('div', { class: 'analyzing' },
      h('div', { class: 'spinner' }), h('b', { textContent: 'Un instant, nous analysons vos copies…' }),
      h('span', { class: 'muted small', textContent: `L'IA repère où commence chaque copie (${state.detectProgress || ''}). Cette étape est gratuite.` })));
    renderSummary();
    return;
  }
  const ready = !(mode === 'fixed' && !(Number($('per').value) >= 1));
  // Numéros que les copies recevront à la correction (les copies déjà relancées gardent le leur).
  let seq = state.seq || 0;
  const nos = list.map((b) => b[0].no ?? ++seq);
  $('bundles').replaceChildren(...list.map((b, bi) => {
    const st = state.status[b[0].id];
    const tooLong = ready && b.length > MAX_PAGES_PER_COPY;
    const label = st?.state === 'running' ? st.msg || 'Correction en cours…' : st?.state === 'error' ? `⚠︎ ${st.msg}` : tooLong ? `⚠︎ ${MAX_PAGES_PER_COPY} pages max : plusieurs élèves ? Utilisez « Nombre fixe de pages par élève » ou ✂︎` : '';
    return h('div', { class: 'bundle' },
      h('div', { class: 'bundle-head' },
        h('span', {}, `Copie ${nos[bi]}${b[0].detectedName ? ` · ${b[0].detectedName}` : ''} · ${b.length} page${b.length > 1 ? 's' : ''}`),
        h('span', { class: `st ${st?.state === 'error' || tooLong ? 'err' : ''}`, textContent: label }),
        bi > 0 ? h('button', { class: 'btn ghost merge', type: 'button', textContent: '↑ Même élève', title: 'Même élève que la copie au-dessus : les réunir', disabled: state.running,
          onclick: () => { b[0].startsNew = false; b[0].autoStart = false; renderPages(); } }) : null),
      h('div', { class: 'bundle-pages' }, b.map((p, pi) => [
        pi > 0 ? h('button', { class: 'split', type: 'button', title: 'Séparer : une nouvelle copie commence ici', textContent: '✂︎', disabled: state.running,
          onclick: () => { p.startsNew = true; p.autoStart = true; renderPages(); } }) : null,
        h('div', { class: 'thumb', title: p.file },
          ...(masked(pi) ? maskPreview(p) : []),
          h('img', { src: p.url, alt: `Page ${pi + 1}`, title: 'Agrandir', onclick: () => openZoom([p.url], `Copie ${nos[bi]} · page ${pi + 1} · ${p.file}`) }),
          h('button', { class: 'rot', type: 'button', textContent: '↻', title: 'Pivoter la page de 90°', disabled: state.running, onclick: () => rotatePage(p) }),
          h('button', { class: 'x', type: 'button', textContent: '×', title: 'Retirer cette page', disabled: state.running,
            onclick: () => removePage(p) })),
      ])));
  }));
  renderSummary();
}

function removePage(p) {
  const i = state.pages.indexOf(p);
  if (p.startsNew && state.pages[i + 1] && !state.pages[i + 1].startsNew) state.pages[i + 1].startsNew = true;
  state.pages.splice(i, 1);
  if (state.pages[0]) state.pages[0].startsNew = true;
  renderPages();
}

function renderSummary() {
  const list = bundles();
  const n = state.pages.length;
  const tooLong = list.some((b) => b.length > MAX_PAGES_PER_COPY);
  const mode = $('mode').value;
  const grouped = mode && !(mode === 'fixed' && !(Number($('per').value) >= 1));
  const mine = state.results.filter((r) => tabOf(r) === curTab()); // les autres onglets : encadré « elsewhere »
  $('summary').replaceChildren(...(n ? [h('b', { textContent: String(list.length) }), ` ${tr(list.length > 1 ? 'copies' : 'copie')} · `,
    h('b', { textContent: String(n) }), ` ${tr(n > 1 ? 'pages' : 'page')}`] : [ortho && state.kind === 'lang' ? (mine.length ? '✓ Tous les textes importés sont analysés.' : 'Aucun texte importé') : tr(mine.length ? '✓ Toutes les copies importées sont corrigées.' : 'Aucune copie importée')]));
  const cost = n * (state.kind === 'content' && $('deep').value === '1' ? 2 : 1);
  $('cost').textContent = n ? (cost > 1 ? `${cost} pages seront décomptées` : '1 page sera décomptée') : '';
  const enough = state.pagesLeft == null || state.pagesLeft >= cost;
  const run = $('run');
  const gridSum = state.grid ? state.grid.reduce((a, c) => a + (Number(c.max) || 0), 0) : null;
  const gridOk = state.kind === 'lang' || gridSum == null || Math.abs(gridSum - Number($('total').value)) < 1e-9;
  // Le nombre de points et les pages par élève ne servent qu'à la correction de copies (champs cachés en mode langue).
  const simple = simpleContent();
  const needGrid = byGrid() && !state.grid; // avec une grille : la grille lue fixe le total
  const needYear = state.kind === 'lang' && isPda() && !$('pda-year').value;
  const needTotal = state.kind === 'content' && !simple && !needGrid && !(Number($('total').value) > 0);
  run.disabled = state.noLevel || state.running || state.detecting || !n || !grouped || tooLong || !enough || !gridOk || needTotal || needGrid || needYear || state.reading
    || (state.kind === 'content' && !simple && !(Number($('per-student').value) >= 1));
  run.textContent = state.noLevel && !state.running ? L('Choisissez d’abord votre niveau (en haut)', 'First choose your level (at the top)')
    : state.running ? (state.kind === 'lang' ? 'Analyse en cours…' : 'Correction en cours…')
    : state.detecting ? 'Analyse des copies en cours…'
    : n && state.reading ? 'Lecture de la grille…'
    : n && needGrid ? 'Ajoutez votre grille (section 1)'
    : n && needYear ? (ortho && state.kind === 'lang' ? 'Choisissez l’année des élèves (réglages)' : 'Choisissez l’année de vos élèves (section 1)')
    : n && needTotal ? 'Indiquez le nombre de points'
    : n && state.kind === 'content' && !simple && !(Number($('per-student').value) >= 1) ? 'Indiquez le nombre de pages par élève'
    : n && !grouped ? 'Indiquez le nombre de pages par élève'
    : !enough ? 'Solde insuffisant : rechargez votre compte'
    : n && !gridOk ? `La grille totalise ${fmt(gridSum)} points au lieu de ${fmt(Number($('total').value))}`
    : ficheVerify() ? (n ? `Vérifier ${pl(list.length, 'fiche', 'fiches')}` : 'Vérifier')
    : ficheOn() ? (n ? `Analyser ${pl(list.length, 'texte', 'textes')}` : 'Analyser')
    : ortho && state.kind === 'lang' ? (orthoIntent === 'evolution' ? 'Analyser et suivre l’évolution' : n ? `Analyser ${pl(list.length, 'texte', 'textes')}` : 'Analyser')
    : n ? `${state.kind === 'lang' ? 'Analyser la langue de' : 'Corriger'} ${pl(list.length, 'copie', 'copies')}` : 'Corriger';
  renderReady(list, n, cost);
  renderElsewhere();
  $('demo-btn').hidden = !!(state.results.length || n || state.running || (ortho && state.kind === 'lang') || ficheOn()); // pas d'exemple pour l'orthopédagogie ni les fiches
  // Pas de résultats : ni recherche ni « Terminer » ; sur téléphone, la section entière attend la 1re copie corrigée.
  $('app').classList.toggle('no-results', !mine.length && !state.running);
  $('export').disabled = $('end').disabled = state.running || !state.results.length;
  // Pas de gros bouton vert tant qu'il n'y a rien à télécharger.
  $('export').hidden = $('print-all').hidden = !state.results.length;
  // Correction de la langue : pas d'impression groupée (chaque copie annotée s'imprime depuis sa vue), et un résumé plutôt que des notes.
  $('export-fiches').hidden = !state.results.some((r) => r.ortho && r.profile);
  const fprep = ficheOn() && !ficheVerify() && state.results.some((r) => r.fiche);
  $('fiche-students').hidden = $('fiche-keys').hidden = $('fiche-word').hidden = !fprep;
  $('fiche-checks').hidden = !(ficheVerify() && state.results.some((r) => r.kind === 'fichev'));
  if (ficheOn()) $('print-all').hidden = true; // les fiches ont leurs propres impressions
  const toDo = state.results.filter((r) => r.ortho && r.evo !== 'prev' && !r.profile && !r.profileBusy).length; // un texte précédent n'a pas besoin de profil
  $('profile-all').hidden = toDo < 2 || orthoIntent === 'evolution'; // un seul élève : son bouton dans la carte suffit ; évolution : le profil s'établit seul
  $('profile-all').textContent = `Établir les ${toDo} profils`;
  $('export').textContent = ficheVerify() ? 'Télécharger les vérifications (Excel)' : tr(state.kind === 'lang' ? 'Télécharger le résumé des fautes (Excel)' : 'Télécharger les notes (Excel)');
  $('print-all').textContent = tr(state.kind === 'lang' ? 'Imprimer toutes les copies annotées' : 'Imprimer toutes les copies…');
  $('print-all').disabled = state.running || !state.results.some((r) => tabOf(r) === curTab());
  $('pdf-all').hidden = $('print-all').hidden; $('pdf-all').disabled = $('print-all').disabled; // juste à côté de « Imprimer »
  $('new-group').hidden = !state.results.some((r) => !r.demo); $('new-group').disabled = state.running;
  renderCalib();
  gUpdate();
  stUpdate();
}

// Résultats d'un autre onglet : ils n'apparaissent que dans leur onglet. Sans cet encadré, l'enseignante qui change
// d'onglet (ou de niveau) après l'analyse voyait « tout est analysé »… et aucune copie.
const taskOf = (r) => (r.kind === 'fichev' ? 'fichev' : r.kind !== 'lang' ? 'examen' : r.ortho ? 'ortho' : r.fiche ? 'fichep' : 'langue');
function renderElsewhere() {
  const box = $('elsewhere');
  const groups = new Map();
  for (const r of state.results) if (tabOf(r) !== curTab() && !r.demo) groups.set(taskOf(r), [...(groups.get(taskOf(r)) || []), r]);
  box.hidden = !groups.size || state.running;
  if (box.hidden) return;
  const what = { examen: (n) => [L(pl(n, 'copie corrigée', 'copies corrigées'), `${n} graded paper${n > 1 ? 's' : ''}`), L('Correction de copies', 'Grading papers')],
    langue: (n) => [L(pl(n, 'copie analysée', 'copies analysées'), `${n} analyzed paper${n > 1 ? 's' : ''}`), L('Correction de la langue', 'Language correction')],
    ortho: (n) => [pl(n, 'texte analysé', 'textes analysés'), 'Orthopédagogie'],
    fichep: (n) => [pl(n, 'texte analysé', 'textes analysés'), 'Fiche d’autocorrection'],
    fichev: (n) => [pl(n, 'fiche vérifiée', 'fiches vérifiées'), 'Fiche d’autocorrection'] };
  box.replaceChildren(...[...groups].map(([t, list]) => {
    const [count, place] = what[t](list.length);
    return h('div', { class: 'elsewhere-row' }, h('span', {}, L('Vos ', 'Your '), h('b', { textContent: count }), L(` sont dans « ${place} ».`, ` are in “${place}”.`)),
      h('button', { type: 'button', class: 'btn small', textContent: L('Les afficher', 'Show them'), onclick: () => showTaskResults(t) }));
  }));
}
// Ouvre l'onglet de ces résultats (et le niveau où il existe : fiches au cégep, orthopédagogie hors cégep).
function showTaskResults(t) {
  if (t === 'fichev' || t === 'fichep') {
    if (!ficheAvailable()) setNiveau('cegep', false);
    ficheMode = t === 'fichev' ? 'verifier' : 'preparer';
    try { localStorage.setItem('ce.ficheMode', ficheMode); } catch { /* ignoré */ }
  }
  if (t === 'ortho' && !orthoAvailable()) setNiveau('secondaire', false);
  const task = t === 'fichev' || t === 'fichep' ? 'fiche' : t;
  if (isGuided()) gTask(task); else setKind(task === 'examen' ? 'content' : task === 'langue' ? 'lang' : task);
  setTimeout(() => $('cards').scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
}

// ---------- Mode simple ----------
// Correction des copies en mode simple : pas de section 1. L'enseignant dépose tout au même endroit (copies, et
// corrigé ou grille), l'appli reconnaît chaque fichier, lit la grille, trouve chaque copie et le barème.
// Le mode avancé garde tous les réglages ; il ne fait que préciser ce que le mode simple a deviné.
const simpleContent = () => state.kind === 'content' && !uiAdv();

// Résumé « C'est prêt » : ce que l'appli a compris, chaque ligne vérifiable (« Voir »).
function renderReady(list, n, cost) {
  const box = $('ready');
  box.hidden = !simpleContent() || !(n || (state.rubricPages.length && !guidedExam()));
  if (box.hidden) return;
  // ok : true (✓), false (!) ou 'wait' (en cours).
  const line = (ok, title, sub, onSee, seeLabel = 'Voir') => h('div', { class: 'ready-line' }, ok === 'wait' ? h('span', { class: 'wait' }, h('i', { class: 'spinner' })) : h('span', { class: ok ? 'ok' : 'warn', textContent: ok ? '✓' : '!' }),
    h('div', {}, h('b', { textContent: tr(title) }), sub ? h('div', { class: 'muted small', textContent: tr(sub) }) : null),
    onSee ? h('button', { class: 'link', type: 'button', textContent: tr(seeLabel), onclick: onSee }) : null);
  const seeRubric = () => { setUiMode(true); setTimeout(() => ($('grid-editor').hidden ? $('rubric-thumbs') : $('grid-editor')).scrollIntoView({ behavior: 'smooth', block: 'start' }), 60); };
  const gridSum = state.grid ? state.grid.reduce((a, c) => a + (Number(c.max) || 0), 0) : 0;
  const key = state.reading ? line(true, 'Lecture de la grille…', `${pl(state.rubricPages.length, 'page', 'pages')}`)
    : state.grid ? line(true, 'Grille lue', `${pl(state.grid.length, 'critère', 'critères')} · ${fmt(gridSum)} points`, seeRubric)
    : state.rubricPages.length ? line(true, 'Corrigé ajouté', Number($('total').value) > 0 ? `${fmt(Number($('total').value))} points` : 'barème lu sur les copies', seeRubric)
    : line(false, 'Sans votre corrigé', 'les notes risquent d’être un peu généreuses. Pour des notes plus justes, ajoutez votre corrigé ou votre grille au même endroit.');
  // Pendant la recherche des copies, pas de nombre (il serait faux) : une ligne « en cours ».
  const copiesLine = state.detecting ? line('wait', 'Je repère où commence chaque copie…', `${pl(n, 'page', 'pages')} · gratuit, quelques secondes`)
    : line(true, `${pl(list.length, 'copie trouvée', 'copies trouvées')}`, `${pl(n, 'page', 'pages')}${cost && state.pagesLeft != null && state.pagesLeft >= cost ? ` · il vous restera ${pl(state.pagesLeft - cost, 'page', 'pages')}` : ''}`,
      () => { state.showPages = !state.showPages; renderPages(); if (state.showPages) $('pages-zone').scrollIntoView({ behavior: 'smooth', block: 'start' }); });
  // Noms : masqués par défaut (Loi 25) ; c'est l'enseignant qui choisit de les faire lire par l'IA, en connaissance de cause.
  const setAnon = (on) => { $('anon').checked = on; $('anon').dispatchEvent(new Event('change')); renderSummary(); };
  const names = !n ? null : anonymous()
    ? line(true, 'Noms masqués', 'sur votre appareil, avant l’envoi : vous tapez les noms après la correction', () => {
      if (confirm(tr('Faire lire les noms par l’IA ?\n\nLe nom de chaque élève sera envoyé avec sa copie, et rempli automatiquement dans les résultats. Assurez-vous d’en avoir l’autorisation de votre école (Loi 25).'))) setAnon(false);
    }, 'Lire les noms')
    : line(false, 'Noms lus par l’IA', 'le nom de l’élève est envoyé avec sa copie', () => setAnon(true), 'Masquer');
  box.replaceChildren(...[h('b', { class: 'ready-title', textContent: tr(!n ? (state.results.length ? 'D’autres copies ? Déposez-les ici' : 'Déposez maintenant les copies') : state.detecting ? 'Un instant…' : 'C’est prêt') }), guidedExam() ? null : key,
    n ? copiesLine : null, names].filter(Boolean)); // replaceChildren afficherait « null »
}

// Dépôt unique (mode simple) : chaque fichier est classé grille, corrigé ou copie (gratuit), d'après sa 1re page.
async function sortDrop(added) {
  const byFile = [];
  for (const p of added) { const last = byFile.at(-1); if (last && last.name === p.file && !p.firstOfFile) last.pages.push(p); else byFile.push({ name: p.file, pages: [p] }); }
  let types = byFile.map(() => ({ type: 'copie', total: 0 }));
  try { ({ types } = await api('/api/classify', { method: 'POST', body: { files: await Promise.all(byFile.map(async (f) => ({ page: await thumbnail(f.pages[0].url, 640) }))) } })); } catch { /* en cas d'échec : des copies */ }
  const copies = [], keys = [];
  byFile.forEach((f, k) => (['grille', 'corrige'].includes(types[k]?.type) ? keys : copies).push({ ...f, ...types[k] }));
  if (keys.length) {
    state.rubricPages.push(...keys.flatMap((f) => f.pages.map(({ id, url, docText, file }) => ({ id, url, docText, file }))).slice(0, MAX_RUBRIC_PAGES));
    const total = keys.find((f) => f.total > 0)?.total;
    if (total && !(Number($('total').value) > 0)) $('total').value = String(total);
    setMethod(keys.some((f) => f.type === 'grille') ? 'grid' : 'points');
    renderRubric();
    banner('info', keys.map((f) => `« ${f.name} » : ${f.type === 'grille' ? 'grille d’évaluation' : 'corrigé'}`).join(' · ') + ' (pas facturé). Ce n’est pas ça ? Passez en mode avancé.');
    if (byGrid() && !state.grid) makeGrid();
  } else if (byGrid() && !state.grid) setMethod('points'); // pas de grille déposée : correction par points
  return copies.flatMap((f) => f.pages);
}

function renderRubric() {
  $('rubric-thumbs').replaceChildren(...state.rubricPages.map((p) => h('div', { class: 'thumb' },
    h('img', { src: p.url, alt: tr('Corrigé'), title: tr('Agrandir'), style: 'cursor:zoom-in', onclick: () => openZoom(state.rubricPages.map((x) => x.url), tr(byGrid() ? 'Grille' : 'Corrigé')) }),
    h('button', { class: 'x', type: 'button', textContent: '×', onclick: () => {
      state.rubricPages = state.rubricPages.filter((x) => x !== p); renderRubric();
    } }))));
  const n = state.rubricPages.length;
  $('rubric-done').hidden = !n;
  $('rubric-done').textContent = byGrid() ? `✓ Grille ajoutée (${pl(n, 'page', 'pages')}). Elle n’est pas facturée.` : `✓ Corrigé ajouté (${pl(n, 'page', 'pages')}). Il n’est pas facturé.`;
  gUpdate();
}

// ---------- Grille détaillée ----------

const toNumber = (v) => Number(String(v).trim().replace(/\s/g, '').replace(',', '.'));
// Les grilles générées contiennent parfois des lettres cyrilliques ou grecques identiques en apparence.
const HOMOGLYPHS = { 'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'х': 'x', 'у': 'y', 'і': 'i', 'ј': 'j', 'ѕ': 's', 'А': 'A', 'Е': 'E', 'О': 'O', 'Р': 'P', 'С': 'C', 'Х': 'X', 'Т': 'T', 'Н': 'H', 'К': 'K', 'М': 'M', 'В': 'B', 'ο': 'o', 'α': 'a' };
const cleanText = (t) => String(t).replace(/[аеорсхуіјѕАЕОРСХТНКМВοα]/g, (c) => HOMOGLYPHS[c]);

function updateGridTotal() {
  if (!state.grid) return;
  const sum = state.grid.reduce((a, c) => a + (Number(c.max) || 0), 0);
  const el = $('grid-total');
  if (byGrid()) { // avec une grille, le total est celui de la grille
    $('total').value = sum > 0 ? String(sum) : '';
    el.textContent = `Total : ${fmt(sum)} points`; el.className = 'small ok';
  } else {
    const total = Number($('total').value);
    el.textContent = `Total : ${fmt(sum)} / ${fmt(total)} points`;
    el.className = `small ${Math.abs(sum - total) < 1e-9 ? 'ok' : 'bad'}`;
  }
  renderSummary();
}

// Chaque critère : son nom, ses points maximum, puis un niveau par ligne (étiquette, points, description).
function renderGrid() {
  $('grid-editor').hidden = !state.grid;
  $('make-grid').textContent = state.reading ? 'Un instant, lecture de la grille…'
    : byGrid() ? (state.grid ? 'Relire ma grille' : 'Lire ma grille')
    : state.grid ? 'Régénérer la grille' : 'Préparer une grille détaillée (gratuit)';
  if (!state.grid) { renderSummary(); return; }
  // Grille vérifiée : repliable (elle reste appliquée), et repliée d'office au lancement de la correction.
  $('grid-fold').textContent = tr(state.gridFolded ? 'Afficher la grille ▾' : 'Replier ▴');
  $('grid-help').hidden = $('grid-criteria').hidden = !!state.gridFolded;
  const row = (c, l) => h('div', { class: 'lvl' },
    h('input', { type: 'text', class: 'lvl-label', value: l.label || '', placeholder: '—', 'aria-label': 'Niveau', title: 'Niveau (A, B, 4…)', oninput: (e) => { l.label = e.target.value.trim(); } }),
    h('input', { type: 'text', class: 'num', value: ptsText(l), 'aria-label': 'Points du niveau', title: 'Points (ou une plage : 18-20)',
      onchange: (e) => {
        const [a, b] = e.target.value.split(/\s*(?:[-–]|à|to)\s*/).map((x) => Math.max(0, Math.min(c.max, toNumber(x) || 0)));
        if (b != null && b > a) { l.min = a; l.points = b; } else { delete l.min; l.points = a; }
        e.target.value = ptsText(l);
      } }),
    h('textarea', { rows: 2, value: l.description, 'aria-label': 'Description du niveau', oninput: (e) => { l.description = e.target.value; } }),
    h('button', { class: 'icon-btn', type: 'button', textContent: '×', title: 'Retirer ce niveau', onclick: () => { c.levels = c.levels.filter((x) => x !== l); renderGrid(); } }));
  $('grid-criteria').replaceChildren(conversionBox() || '', ...state.grid.map((c, i) => h('div', { class: 'crit' },
    h('div', { class: 'crit-top' },
      h('span', { class: 'crit-no', textContent: String(i + 1) }),
      h('input', { type: 'text', value: c.name, 'aria-label': 'Critère', oninput: (e) => { c.name = e.target.value; } }),
      h('label', { class: 'crit-max' }, 'sur ', h('input', { type: 'text', inputMode: 'decimal', class: 'num', value: fmt(c.max), 'aria-label': 'Points maximum',
        oninput: (e) => { c.max = toNumber(e.target.value); updateGridTotal(); } }), ' pts')),
    h('div', { class: 'lvl lvl-head muted small' }, h('span', { textContent: 'Niveau' }), h('span', { textContent: 'Points' }), h('span', { textContent: 'Description' }), h('span')),
    ...c.levels.map((l) => row(c, l)),
    h('button', { class: 'btn ghost small', type: 'button', textContent: '+ Ajouter un niveau', onclick: () => { c.levels.push({ label: '', points: 0, description: '' }); renderGrid(); } }),
    c.note ? h('div', { class: 'muted small', textContent: `Remarque transmise à l'IA : ${c.note}` }) : null)));
  updateGridTotal();
}

// Rendu des résultats avec une grille : par lettres (le niveau de chaque critère, et une cote globale) ou par points.
// Les points restent calculés en coulisse (conversion de la grille) : ils donnent la cote globale.
const labelled = (grid) => !!grid?.some((c) => c.levels.some((l) => l.label));
// Par défaut, le rendu suit la grille : une grille écrite en points s'affiche en points, une grille de cotes en lettres.
// Le choix de l'enseignant est retenu pour ce type de grille.
const renderKey = () => `ce.render.${state.gridPoints ? 'p' : 'l'}`;
const renderMode = () => {
  if (!labelled(state.grid)) return 'points';
  let pref = null;
  try { pref = localStorage.getItem(renderKey()); } catch { /* ignoré */ }
  // Au cégep, on attend une note sur 100 : les points par défaut, même avec des niveaux nommés (Excellent, Bien…).
  return pref || (state.gridPoints || $('lang-level').value === 'cegep' ? 'points' : 'letters');
};
const byLetters = (r) => r.render === 'letters' && labelled(r.grid);
// Niveau d'un critère : celui de la grille dont les points sont les plus proches.
// Niveau en plage (« A : 18 à 20 ») : celui qui contient les points.
const inLevel = (l, pts) => (l.min != null ? pts >= l.min - 1e-9 && pts <= l.points + 1e-9 : Math.abs(l.points - pts) < 1e-9);
const ptsText = (l) => (l.min != null ? `${fmt(l.min)}–${fmt(l.points)}` : fmt(l.points));
function levelOf(r, i, points) {
  const lv = r.grid?.[i]?.levels?.filter((l) => l.label) || [];
  const hit = lv.find((l) => inLevel(l, points));
  if (hit) return hit.label;
  return lv.length ? lv.reduce((a, l) => (Math.abs(l.points - points) < Math.abs(a.points - points) ? l : a)).label : fmt(points);
}
// Cote globale : le niveau dont le pourcentage (table de conversion de la grille) est le plus proche du total obtenu.
function globalLetter(r) {
  const pct = (100 * r.grade) / r.total, table = new Map();
  r.grid.forEach((c) => c.levels.forEach((l) => { if (l.label && c.max > 0) (table.get(l.label) || table.set(l.label, []).get(l.label)).push((100 * l.points) / c.max); }));
  let best = null;
  for (const [label, v] of table) { const m = v.reduce((a, x) => a + x, 0) / v.length; if (!best || Math.abs(m - pct) < Math.abs(best.m - pct)) best = { label, m }; }
  return best?.label ?? fmt(r.grade);
}
// Rendu par lettres : les points cités par l'IA dans la justification (« Niveau C retenu (12/20) ») sont retirés.
const noPoints = (t) => String(t || '').replace(/\s*\((?:\d+(?:[.,]\d+)?\s*(?:\/\s*\d+(?:[.,]\d+)?|pts?|points?))\)/gi, '');
const edited = (q) => q.ai != null && q.points !== q.ai; // note changée par l'enseignant
const markText = (r) => (r.grade == null ? null : byLetters(r) ? globalLetter(r) : `${fmt(r.grade)} / ${fmt(r.total)}`);
const qMarkText = (r, q, i) => (byLetters(r) ? levelOf(r, i, q.points) : `${fmt(q.points)} / ${fmt(q.max)}`);

// Conversion des niveaux en points, commune à toute la grille : « Acceptable (C) = 60 % » donne 6 sur un critère de 10 et
// 12 sur un critère de 20. Les grilles d'école ont leur propre table (souvent non linéaire) ; la changer ici évite de
// corriger les points niveau par niveau dans chaque critère. Le pourcentage affiché est déduit des points actuels.
function conversionBox() {
  const labels = [];
  for (const c of state.grid) for (const l of c.levels) if (l.label && !labels.includes(l.label)) labels.push(l.label);
  if (labels.length < 2) return null;
  const pctOf = (label) => {
    const v = state.grid.flatMap((c) => c.levels.filter((l) => l.label === label && c.max > 0).map((l) => (100 * l.points) / c.max)).sort((x, y) => x - y);
    return v.length ? Math.round(v[Math.floor(v.length / 2)] * 10) / 10 : 0;
  };
  const unit = $('whole').value === '1' ? 1 : 0.5;
  const apply = (label, pct) => {
    for (const c of state.grid) for (const l of c.levels) if (l.label === label) {
      const top = Math.min(c.max, Math.max(0, Math.round((c.max * pct) / 100 / unit) * unit));
      if (l.min != null) l.min = Math.min(top, Math.round(((l.min * top) / (l.points || 1)) / unit) * unit); // la plage suit
      l.points = top;
    }
    setTimeout(renderGrid, 0); // après la fin de l'événement : redessiner pendant « change » casse le champ qui perd le focus
  };
  const ex = state.grid.find((c) => c.max > 0);
  const mode = renderMode();
  const pick = (m) => { try { localStorage.setItem(renderKey(), m); } catch { /* ignoré */ } renderGrid(); };
  return h('div', { class: 'conv' },
    h('div', { class: 'render-row' }, h('b', { textContent: 'Résultats affichés' }),
      h('div', { class: 'seg' }, h('button', { type: 'button', textContent: 'Par lettres', 'aria-pressed': String(mode === 'letters'), onclick: () => pick('letters') }),
        h('button', { type: 'button', textContent: 'Par points', 'aria-pressed': String(mode === 'points'), onclick: () => pick('points') }))),
    h('b', { textContent: 'Conversion des niveaux en points (pour tous les critères)' }),
    h('div', { class: 'conv-rows' }, ...labels.map((label) => h('label', { class: 'conv-row' }, h('b', { textContent: label }),
      h('input', { type: 'text', inputMode: 'decimal', class: 'num', value: fmt(pctOf(label)), 'aria-label': `${label} : pourcentage des points du critère`,
        onchange: (e) => apply(label, Math.max(0, Math.min(100, toNumber(e.target.value) || 0))) }), '%'))),
    h('span', { class: 'muted small', textContent: `Entrez la table de votre grille : le pourcentage des points du critère pour chaque niveau.${ex ? ` Ex. : sur ${fmt(ex.max)} points, ${labels[0]} = ${fmt(ex.levels.find((l) => l.label === labels[0])?.points ?? ex.max)}.` : ''}` }));
}

// « Avec une grille » : l'IA recopie la grille de l'enseignant telle quelle (critères, niveaux, points).
// Sinon : elle rédige une grille détaillée à partir des consignes et du corrigé.
// Consignes tapées + texte exact des grilles importées en Word ou en texte.
const rubricText = () => [$('rubric').value.trim(), ...state.rubricPages.filter((p) => p.docText).map((p) => `TEXTE DU FICHIER « ${p.file} » :\n${p.docText}`)].filter(Boolean).join('\n\n');

async function makeGrid() {
  if (state.grid && !confirm(tr('Remplacer la grille actuelle par une nouvelle ?'))) return;
  const copy = byGrid();
  if (copy && !state.rubricPages.length && !$('rubric').value.trim()) { banner('err', 'Ajoutez d’abord votre grille : glissez-la dans la zone, ou tapez-la dans l’encadré.'); return; }
  const btn = $('make-grid');
  btn.disabled = true;
  state.reading = true;
  const n = state.rubricPages.length;
  btn.textContent = copy ? (n > 2 ? `Un instant, lecture de la grille (${n} pages, environ ${n > 5 ? 'une minute' : '30 secondes'})…` : 'Un instant, lecture de la grille…') : 'Un instant, l’IA prépare la grille…';
  $('grid-error').hidden = true;
  renderSummary();
  try {
    const { grid, pointsWritten } = await api('/api/rubric', { method: 'POST', body: {
      rubric: rubricText(), rubricPages: state.rubricPages.map((p) => p.url), copy,
      total: copy ? undefined : Number($('total').value), wholePoints: $('whole').value === '1',
    } });
    state.grid = grid.map((c) => ({ ...c, name: cleanText(c.name), levels: c.levels.map((l) => ({ ...l, label: cleanText(l.label || ''), description: cleanText(l.description) })) }));
    state.gridFromCopy = copy;
    state.gridFolded = false;
    state.gridPoints = pointsWritten !== false;
    banner('info', copy ? 'Grille lue : vérifiez qu’elle est identique à la vôtre et corrigez au besoin. Elle sera appliquée à toutes les copies.'
      : 'Grille préparée : relisez-la et ajustez au besoin. Elle sera appliquée à toutes les copies.');
    if (copy) setTimeout(() => $('grid-editor').scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
  } catch (err) {
    // Sous le bouton, là où l'enseignant regarde (le bandeau général est plus bas, dans la section des copies).
    $('grid-error').textContent = `⚠︎ ${tr(err.message)}`;
    $('grid-error').hidden = false;
    banner('err', err.message);
  } finally {
    btn.disabled = false;
    state.reading = false;
    renderGrid();
  }
}

// Façon de corriger : points par question (corrigé) ou grille de l'enseignant (critères et niveaux).
const byGrid = () => state.kind === 'content' && state.method === 'grid';
try { state.method = localStorage.getItem('ce.method') === 'grid' ? 'grid' : 'points'; } catch { state.method = 'points'; }
function applyMethod() {
  const g = state.method === 'grid';
  $('m-points').setAttribute('aria-pressed', String(!g));
  $('m-grid').setAttribute('aria-pressed', String(g));
  $('f-total-pts').hidden = g;
  $('grid-tools').classList.toggle('adv', !g);
  $('rubric-drop-pc').textContent = tr(g ? 'Glissez votre grille d’évaluation ici, ou cliquez pour ouvrir le dossier' : 'Glissez votre corrigé ici, ou cliquez pour ouvrir le dossier');
  $('rubric-drop-touch').textContent = tr(g ? 'Choisir la grille (photo ou fichier)' : 'Choisir le corrigé (photo ou fichier)');
  $('rubric-drop-sub').textContent = tr(g ? 'PDF, photo, Word ou texte (.txt) · vierge, sans nom d’élève · non facturé' : 'PDF, photo, Word ou texte (.txt) · facultatif · non facturé');
  $('grid-tools-hint').textContent = tr(g ? 'L’outil recopie votre grille telle quelle : vos critères, vos niveaux, vos points. Vous la vérifiez, puis chaque copie reçoit un niveau par critère.'
    : 'Recommandé pour les travaux de rédaction : l\'IA rédige des niveaux précis pour chaque critère, vous les validez, et la même grille s\'applique à toutes les copies. Les notes deviennent beaucoup plus constantes.');
  $('rubric').placeholder = tr(g ? 'Facultatif : précisez ce que l’outil doit savoir pour appliquer votre grille (attentes de la tâche, réponses attendues, ce qu’il ne faut pas pénaliser…).\n\nVous pouvez aussi taper votre grille ici.'
    : 'Expliquez ou précisez la correction : points par question, réponses acceptées, ce qui vaut des points partiels, ce qu’il ne faut pas pénaliser…\n\nVous pouvez aussi taper tout votre corrigé ici.');
  if (!g && state.gridFromCopy) { state.grid = null; state.gridFromCopy = false; $('total').value = ''; } // la grille lue ne sert qu'en mode grille
  renderGrid();
  renderRubric();
}
function setMethod(m) {
  state.method = m;
  try { localStorage.setItem('ce.method', m); } catch { /* ignoré */ }
  applyMethod();
}

// ---------- Correction ----------

// Coupure passagère : réseau perdu (souvent l'écran du téléphone qui s'éteint), IA surchargée ou limite atteinte.
// La copie n'est pas mise en erreur : on attend que la page soit visible et le réseau revenu, puis on réessaie.
const RETRY_WAITS = [5, 15, 40]; // secondes
const transient = (err) => !err.status || err.status === 429 || err.status >= 500;
const pageReady = () => new Promise((res) => {
  const ok = () => !document.hidden && navigator.onLine !== false;
  if (ok()) return res();
  const check = () => { if (ok()) { document.removeEventListener('visibilitychange', check); window.removeEventListener('online', check); res(); } };
  document.addEventListener('visibilitychange', check); window.addEventListener('online', check);
});
async function withRetry(fn, onWait) {
  for (let attempt = 0; ; attempt++) {
    try { return await fn(); } catch (err) {
      if (state.stopping || !transient(err) || attempt >= RETRY_WAITS.length) throw err;
      onWait(RETRY_WAITS[attempt], !err.status);
      // Attente interrompue si l'enseignant arrête la correction.
      for (let t = 0; t < RETRY_WAITS[attempt] * 2 && !state.stopping; t++) await new Promise((r) => setTimeout(r, 500));
      if (state.stopping) throw err;
      await pageReady();
    }
  }
}

// L'écran reste allumé pendant la correction : un téléphone qui se met en veille coupe les connexions en cours.
let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && !wakeLock && navigator.wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }
    if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { /* refusé (économie d'énergie) : la reprise automatique prend le relais */ }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && state.running) keepAwake(true); });

// only : les copies à corriger (par défaut toutes) ; le mode caméra n'envoie que les copies complètes.
// Calibrer d'abord : quelques copies seulement, que l'enseignant relit et ajuste avant de lancer le reste.
const CALIB_COPIES = 3;

// Clé de l'évaluation en cours : le découpage en questions et le calibrage ne valent que pour la même évaluation.
const examKeyNow = () => JSON.stringify([$('exam').value.trim(), Number($('total').value), $('whole').value === '1',
  $('rubric').value.trim(), state.rubricPages.length, !!state.grid]);

// Calibrage : chaque note changée par l'enseignant devient un exemple (réponse résumée, note proposée, sa note, sa raison).
function calibration(examKey) {
  const out = [];
  for (const r of state.results) {
    if (tabOf(r) !== 'content' || r.examKey !== examKey) continue;
    for (const q of r.questions) {
      if (q.ai != null && q.points !== q.ai) out.push({ question: q.question, max: q.max, answer: q.answer || '', ai: q.ai, teacher: q.points, why: (q.why || '').trim() });
    }
  }
  // Les plus récents d'abord, et ceux qui ont une raison en priorité.
  return out.sort((x, y) => !!y.why - !!x.why).slice(0, 15);
}

function renderCalib() {
  const n = state.kind === 'content' ? calibration(examKeyNow()).length : 0;
  $('calib-info').hidden = !n;
  if (n) $('calib-info').replaceChildren(icone('cible'), `Calibrage : ${n > 1 ? `${n} notes que vous avez ajustées guideront` : 'la note que vous avez ajustée guidera'} la correction des prochaines copies.`);
  const pending = bundles().length;
  $('calib-run').hidden = state.kind !== 'content' || state.running || !!n || pending <= CALIB_COPIES + 1;
  $('calib-run').disabled = $('run').disabled;
}

async function runAll(only, calibrating = false) {
  const list = only || bundles();
  if (!list.length) return;
  state.running = true;
  // Textes déposés sans choisir de tâche : groupe s'il y en a plusieurs, sinon un élève (les options du haut suivent).
  if (ortho && state.kind === 'lang' && !orthoIntent) { orthoIntent = bundles().length > 1 ? 'groupe' : 'eleve'; try { localStorage.setItem('ce.orthoIntent', orthoIntent); } catch { /* ignoré */ } orthoTitles(); }
  if (ortho && state.kind === 'lang') showIntents = false; // une analyse lancée : le menu des tâches laisse la place aux résultats
  state.evoBatch = (state.evoBatch || 0) + 1;
  const evoDoc = state.evoDoc; // ancienne fiche importée pour « Suivre l'évolution »
  renderDash();
  if (state.grid && byGrid() && !state.gridFolded) { state.gridFolded = true; renderGrid(); }
  state.stopping = false;
  $('stop-run').disabled = false;
  $('stop-run').textContent = tr('Arrêter');
  keepAwake(true);
  list.forEach((b) => { state.status[b[0].id] = null; });
  $('done-msg').hidden = true; $('adjust').hidden = true;
  if (state.results.some((r) => r.demo)) state.results = state.results.filter((r) => !r.demo); // l'exemple laisse la place aux vraies copies
  banner();
  renderPages();

  const settings = {
    exam: $('exam').value.trim(),
    group: $('group').value.trim(),
    total: Number($('total').value),
    // Mode simple, sans grille ni barème tapé : l'IA prend les points indiqués sur la copie ou le corrigé.
    autoTotal: simpleContent() && !state.grid && !(Number($('total').value) > 0),
    wholePoints: $('whole').value === '1',
    deep: $('deep').value === '1',
    checkLanguage: $('language').checked,
    rubric: state.grid && byGrid() ? $('rubric').value.trim() : rubricText(), // corrigé en Word : son texte exact aide à lire les réponses
    rubricPages: state.rubricPages.map((p) => p.url),
    grid: state.grid || undefined,
    anonymous: anonymous(),
    // Annotations sur la copie : ✓ vert, encadré rouge et ✗, note en marge à côté de chaque réponse.
    // Mesuré sur 9 vraies copies : 88 cadres justes sur 88. localStorage « ce.annot » = « 0 » les retire (dépannage).
    annotate: (() => { try { return localStorage.getItem('ce.annot') !== '0'; } catch { return true; } })(),
    outLang: $('out-lang').value || lang,
  };
  const hasKey = !!(settings.rubric || settings.rubricPages.length || settings.grid);
  // Même examen que la copie déjà corrigée : on réutilise son découpage en questions (voir plus bas).
  const examKey = examKeyNow();
  // Calibrage : les notes déjà ajustées par l'enseignant pour cette évaluation guident les copies suivantes.
  if (state.kind === 'content') settings.calibration = calibration(examKey);
  if (state.structure?.key !== examKey) state.structure = null;

  // N° de copie dans l'ordre d'importation, gardé si la copie est relancée : il permet de retrouver la copie papier.
  for (const b of list) b[0].no ??= (state.seq = (state.seq || 0) + 1);
  let next = 0, done = 0, failed = 0, stop = '';
  // Temps restant : moyenne des copies déjà corrigées (ou estimation de départ), réparti sur les corrections en parallèle.
  const durations = [];
  const started = new Map(); // id → début de correction
  const guess = (b) => (state.kind === 'lang' ? 8 + 6 * b.length : (settings.deep ? 30 : 15) + 4 * b.length) * 1000;
  const updateProgress = () => {
    const finished = done + failed;
    const avg = (b) => (durations.length ? durations.reduce((x, y) => x + y, 0) / durations.length : guess(b));
    let work = 0;
    for (const b of list.slice(next)) work += avg(b);
    for (const [, t] of started) work += Math.max(avg(list[0]) * 0.15, avg(list[0]) - (Date.now() - t));
    const lanes = Math.max(1, Math.min(CONCURRENCY, list.length - finished));
    const min = Math.ceil(work / lanes / 60000);
    $('progress-count').textContent = `Correction : ${finished} / ${pl(list.length, 'copie', 'copies')}`;
    $('progress-eta').textContent = state.stopping ? 'Arrêt : les copies déjà parties se terminent…' : finished === list.length ? '' : min <= 1 ? 'Moins d’une minute restante' : `Environ ${min} min restantes`;
    $('progress-bar').style.width = `${Math.round((finished / list.length) * 100)}%`;
  };
  $('progress').hidden = false;
  updateProgress();
  const timer = setInterval(updateProgress, 1000);

  const one = async (b) => {
    const id = b[0].id;
    started.set(id, Date.now());
    state.status[id] = { state: 'running' };
    renderPages();
    const waiting = (sec, offline) => {
      state.status[id] = { state: 'running', msg: offline ? `Connexion perdue : nouvel essai dans ${sec} s…` : `IA occupée : nouvel essai dans ${sec} s…` };
      if (offline) banner('info', 'Connexion perdue : la correction reprendra toute seule. Gardez cette page ouverte et l’écran allumé.');
      renderPages();
    };
    try {
      if (ficheVerify()) {
        const r = await withRetry(() => checkFiche(b), waiting);
        setBalance(r.pagesLeft);
        state.results.unshift({ kind: 'fichev', id, no: b[0].no, file: b[0].file, exam: settings.exam, group: settings.group, name: r.name, pageCount: b.length,
          pageUrls: b.map((p) => p.url), band: anonymous() ? maskFrac() : 0, rows: r.rows, general: r.general, refId: '', flags: [] });
      } else if (state.kind === 'lang') {
        const r = await withRetry(() => analyzeLanguage(b), waiting);
        setBalance(r.pagesLeft);
        const res = { kind: 'lang', id, no: b[0].no, file: b[0].file, exam: settings.exam, group: r.group || settings.group, name: r.name, pageCount: b.length, band: anonymous() ? maskFrac() : 0,
          pages: b.map((p, i) => ({ url: p.url, errors: r.pages[i].errors, failed: !!r.pages[i].failed, reread: r.pages[i].reread, sent: r.urls[i], words: r.pages[i].words, text: r.pages[i].text })),
          scoring: langScoring(), pda: pdaScoring(), ortho: isOrtho(), fiche: ficheOn(), level: $('lang-level').value, conditions: isOrtho() ? orthoConditions() : [],
          ...(isOrtho() && b[0].evo ? { evo: b[0].evo, evoBatch: state.evoBatch, evoDoc: b[0].evo === 'new' ? evoDoc : null } : {}),
          flags: r.failedPages ? [`${r.failedPages} page(s) n'ont pas pu être analysées (non décomptées).`] : [] };
        langGrade(res);
        state.results.unshift(res);
        reread(res);
      } else {
      const pages = await Promise.all(b.map(async (p, i) => {
        const url = masked(i) ? await maskName(p.url) : p.url;
        return b.length > LONG_COPY ? shrink(url, 1500, 0.72) : url; // travail long : ~250 Ko par page
      }));
      const r = await withRetry(() => api('/api/grade', { method: 'POST', body: { ...settings, pages, structure: state.structure?.list, avoid: openings(examKey) } }), waiting);
      // 1re copie bien corrigée avec un corrigé : ses questions servent de modèle pour les suivantes. Elles sont
      // découpées pareil, et les deux corrections du mode approfondi partent en même temps (deux fois plus rapide).
      // Seulement si les points maximum totalisent le barème : une question oubliée ne se propage pas.
      // Sans corrigé aussi : sinon chaque copie recevait son propre découpage (pas les mêmes points pour une même question).
      const refTotal = settings.total > 0 ? settings.total : r.total;
      if (!state.structure && !settings.grid && !r.illegible && r.questions.length && refTotal > 0
        && Math.abs(r.questions.reduce((x, q) => x + q.max, 0) - refTotal) < 1e-9) {
        state.structure = { key: examKey, list: r.questions.map((q) => ({ name: q.question, max: q.max })) };
      }
      setBalance(r.pagesLeft);
      // Barème trouvé par l'IA sur la 1re copie : les suivantes sont corrigées sur le même total.
      if (settings.autoTotal && !r.illegible && r.total > 0 && !(Number($('total').value) > 0)) { $('total').value = String(r.total); settings.total = r.total; settings.autoTotal = false; }
      state.results.unshift({
        id, no: b[0].no, file: b[0].file, pageUrls: b.map((p) => p.url), band: anonymous() ? maskFrac() : 0, exam: settings.exam, group: r.group || settings.group, name: r.name, reliability: r.reliability, grade: r.grade, total: r.total,
        // `ai` : la note proposée, pour repérer celles que l'enseignant change (calibrage).
        unit: settings.wholePoints ? 1 : 0.5, questions: r.questions.map((q) => ({ ...q, ai: r.illegible ? null : q.points })), examKey, lang: settings.outLang,
        grid: settings.grid && settings.grid.length === r.questions.length ? structuredClone(settings.grid) : null, // niveaux par critère
        render: settings.grid ? renderMode() : 'points',
        comment: r.comment, pageCount: b.length, illegible: !!r.illegible,
        flags: r.flags, noKey: !hasKey, // sans corrigé : une seule mention après la correction, pas un ⚠︎ sur chaque copie
      });
      }
      state.exported = false;
      state.pages = state.pages.filter((p) => !b.includes(p));
      if (state.pages[0]) state.pages[0].startsNew = true;
      delete state.status[id];
      durations.push(Date.now() - started.get(id));
      done++;
      renderResults();
    } catch (err) {
      failed++;
      state.status[id] = { state: 'error', msg: err.status ? err.message : 'Connexion perdue. Relancez la correction.' };
      if (err.status === 402 || err.status === 401) stop = err.message;
    }
    started.delete(id);
    updateProgress();
    renderPages();
  };
  const worker = async () => { while (next < list.length && !stop && !state.stopping) await one(list[next++]); };
  // Grosse pile en mode approfondi : la 1re copie passe seule, pour que toutes les autres profitent de son découpage
  // (leurs deux corrections partent alors en même temps). En mode rapide, attendre coûte plus que ça ne rapporte
  // (mesuré : 12 copies en 54 s contre 57 s) ; le découpage s'applique dès qu'une copie est finie.
  if (settings.deep && state.kind === 'content' && hasKey && !settings.grid && !state.structure && list.length > CONCURRENCY) await one(list[next++]);
  // Sans corrigé : la 1re copie passe seule ; son découpage et son barème servent ensuite à toutes les autres.
  else if (state.kind === 'content' && !hasKey && !settings.grid && !state.structure && list.length > 1) await one(list[next++]);
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  clearInterval(timer);
  $('progress').hidden = true;
  state.running = false;
  foldOpen.s2 = false; // l'ajout se replie : le tableau de bord prend la place
  if (state.evoDoc || $('evo-prev-name').textContent || $('evo-new-name').textContent) { // zones vidées pour l'élève suivant
    state.evoDoc = null; $('evo-prev-name').textContent = $('evo-new-name').textContent = $('evo-doc-name').textContent = '';
  }
  keepAwake(false);
  renderPages();
  if (stop) banner('err', stop);
  else if (state.stopping) banner('info', `Correction arrêtée : ${pl(done, 'copie corrigée', 'copies corrigées')}. Les ${list.length - done} autres restent dans la liste : relancez quand vous voulez.`);
  else if (failed) banner('err', `${pl(done, 'copie corrigée', 'copies corrigées')}, ${failed} en erreur : elles restent dans la liste, relancez pour réessayer.`);
  else if (state.kind === 'lang') banner('ok', `${pl(done, 'copie analysée', 'copies analysées')}.${state.results.some((r) => r.flags?.length) ? ' Vérifiez en priorité les copies marquées ⚠︎.' : ''}`);
  else if (calibrating) banner('ok', `${pl(done, 'copie corrigée', 'copies corrigées')} pour le calibrage. Relisez-les et changez les notes qui ne vous conviennent pas (la raison est facultative), puis cliquez sur « Corriger » : vos ajustements guideront le reste de la pile.`);
  else if (!hasKey && simpleContent()) banner(); // dit sous les résultats (done-msg)
  else if (!hasKey) banner('info', `${pl(done, 'copie corrigée', 'copies corrigées')} sans votre corrigé : les notes risquent d’être un peu généreuses. Relisez-les, ou ajoutez votre corrigé pour des notes plus justes.`);
  else banner('ok', `${pl(done, 'copie corrigée', 'copies corrigées')}.${state.results.some((r) => r.flags?.length) ? ' Vérifiez en priorité les copies marquées ⚠︎.' : ''}`);
  // Les résultats sont dans l'autre colonne (ou plus bas sur téléphone) : on y emmène l'enseignant, 1re copie ouverte.
  if (done && !stop) {
    const first = state.results.find((r) => list.some((b) => b[0].id === r.id));
    if (first && !state.open.size) { state.open.add(first.id); renderResults(); }
    $('done-msg').hidden = false;
    $('done-msg').textContent = ortho && state.kind === 'lang'
      ? orthoIntent === 'evolution' ? `✓ ${pl(done, 'texte analysé', 'textes analysés')}. Le suivi s’enchaîne seul (relecture, profil, comparaison) : suivez les étapes dans le tableau de bord.`
        : `✓ ${pl(done, 'texte analysé', 'textes analysés')}. Relisez les erreurs dans ${done > 1 ? 'chaque copie annotée' : 'la copie annotée'} (retirez les fausses, ajoutez les oubliées), puis « ${{ groupe: 'Établir les profils du groupe', pi: 'Établir le bilan pour le PI' }[orthoIntent] || 'Établir le profil'} ».`
      : state.kind === 'lang'
      ? `✓ ${pl(done, 'copie analysée', 'copies analysées')}. Ouvrez une copie annotée pour voir les fautes surlignées ; retirez celles qui n'en sont pas, ajoutez celles qui manquent.`
      : byGrid() && renderMode() === 'letters' ? `✓ ${pl(done, 'copie corrigée', 'copies corrigées')}. Ouvrez une copie pour voir et modifier ses niveaux. En rose : les critères sous le niveau le plus élevé.`
      : byGrid() ? `✓ ${pl(done, 'copie corrigée', 'copies corrigées')}. Ouvrez une copie pour voir et modifier ses niveaux. En rose : les critères où des points ont été retirés.`
      : `✓ ${pl(done, 'copie corrigée', 'copies corrigées')}. Ouvrez une copie pour voir et modifier sa note. En rose : les questions où des points ont été retirés.${hasKey ? '' : ' Sans votre corrigé, les notes risquent d’être un peu généreuses : relisez-les.'}`;
    // Pas d'accord : dire tout de suite qu'on peut corriger l'IA ou changer les réglages (sinon on conclut « ça corrige mal »).
    const toSettings = (e) => { e.preventDefault(); toAdvanced(); $('app').querySelector('.s1').scrollIntoView({ behavior: 'smooth', block: 'start' }); };
    $('adjust').replaceChildren(h('b', { textContent: tr('Pas d’accord ? ') }),
      tr(state.kind === 'lang' ? 'Dans la copie annotée, le × retire une fausse faute et « + Ajouter une faute » en ajoute une. Pour une correction plus ou moins sévère, ou une autre année : '
        : 'Ouvrez une copie et touchez « Modifier les notes » : chaque point se change. Pour tout recorriger autrement (barème, demi-points, sévérité, double correction) : '),
      h('a', { href: '#', textContent: tr('changer les réglages'), onclick: toSettings }), '.');
    $('adjust').hidden = false;
    $('done-msg').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

// ---------- Résultats ----------

function showRelHelp() { $('rel-help').hidden = false; }
const infoButton = () => h('button', { type: 'button', class: 'info', textContent: 'ⓘ', 'aria-label': 'Que veut dire la fiabilité ?', onclick: showRelHelp });

function recompute(r) {
  r.illegible = false; // l'enseignant a noté la copie lui-même
  r.grade = Math.min(r.total, r.questions.reduce((a, q) => a + q.points, 0));
  state.exported = false;
}

function renderStats() {
  const graded = state.results.filter((r) => tabOf(r) === curTab() && r.grade != null && r.total > 0);
  $('stats').hidden = !graded.length;
  renderQuestionStats(graded);
  if (!graded.length) return;
  const pct = graded.map((r) => (r.grade / r.total) * 100);
  const avg = pct.reduce((a, b) => a + b, 0) / pct.length;
  const flagged = graded.filter((r) => r.flags.length).length;
  const withRel = graded.filter((r) => r.reliability != null);
  const rel = withRel.length ? pctText(fmt(withRel.reduce((a, r) => a + r.reliability, 0) / withRel.length)) : '—';
  const stat = (v, l) => h('div', { class: 'stat' }, h('div', { class: 'v', textContent: v }), h('div', { class: 'l', textContent: l }));
  // Rendu par lettres : la répartition des cotes plutôt qu'une moyenne en pourcentage.
  const letters = graded.every(byLetters);
  const spread = () => {
    const n = new Map();
    for (const r of graded) { const g = globalLetter(r); n.set(g, (n.get(g) || 0) + 1); }
    const order = graded[0].grid.flatMap((c) => c.levels.map((l) => l.label)).filter((l, k, a) => l && a.indexOf(l) === k);
    return [...n].sort((x, y) => order.indexOf(x[0]) - order.indexOf(y[0])).map(([g, k]) => `${g} : ${k}`).join(' · ');
  };
  // Fiabilité : seulement en correction approfondie (sinon « — » inquiète sans rien dire).
  $('stats').replaceChildren(...[stat(String(graded.length), 'copies'),
    letters ? h('div', { class: 'stat' }, h('div', { class: 'v spread', textContent: spread() }), h('div', { class: 'l', textContent: 'cotes de la classe' })) : stat(pctText(fmt(avg)), `moyenne · de ${pctText(fmt(Math.min(...pct)))} à ${pctText(fmt(Math.max(...pct)))}`),
    withRel.length ? h('div', { class: 'stat' }, h('div', { class: 'v', textContent: rel }),
      h('div', { class: 'l' }, 'fiabilité moyenne ', infoButton())) : null, flagged ? stat(String(flagged), 'à vérifier ⚠︎') : null].filter(Boolean)); // replaceChildren afficherait « null »
}

// Moyenne de la classe par question : repère les questions mal comprises.
// Par position quand toutes les copies ont le même découpage, sinon par intitulé de question.
function questionAverages(graded) {
  const shape = graded[0]?.questions || [];
  const same = shape.length > 0 && graded.every((r) => r.questions.length === shape.length);
  const rows = new Map();
  for (const r of graded) r.questions.forEach((q, i) => {
    const k = same ? i : `${q.question}/${q.max}`;
    if (!rows.has(k)) rows.set(k, { label: same ? shape[i].question : q.question, max: q.max, sum: 0, n: 0, i });
    const row = rows.get(k); row.sum += q.points; row.n++;
  });
  return [...rows.values()].filter((q) => q.max > 0).map((q) => ({ ...q, avg: q.sum / q.n, pct: (q.sum / q.n / q.max) * 100 }));
}

function renderQuestionStats(graded) {
  const list = state.kind === 'content' && graded.length >= 2 ? questionAverages(graded) : [];
  $('qstats').hidden = list.length < 2;
  if (list.length < 2) return;
  const weakest = list.reduce((a, b) => (b.pct < a.pct ? b : a));
  // Rendu par lettres : le niveau moyen de la classe à chaque critère, sans points ni pourcentage.
  const letters = graded.every(byLetters);
  const value = (q) => (letters ? levelOf(graded[0], q.i, q.avg) : pctText(fmt(Math.round(q.pct))));
  $('qstats').querySelector('summary').replaceChildren(h('b', {}, letters ? 'Niveau moyen par critère' : graded.every((r) => r.grid) ? 'Moyenne par critère' : 'Moyenne par question'),
    h('span', { class: 'muted' }, ` · ${letters ? 'le plus faible' : 'la plus faible'} : ${weakest.label} (${value(weakest)})`));
  $('qstats-rows').replaceChildren(...list.map((q) => h('div', { class: 'qrow' },
    h('span', { class: 'ql', title: q.label, textContent: q.label }),
    h('span', { class: 'qbar' }, h('i', { class: q.pct < 60 ? 'lo' : q.pct < 75 ? 'mid' : 'hi', style: `width:${Math.round(q.pct)}%` })),
    h('span', { class: 'qv', textContent: letters ? value(q) : `${fmt(Math.round(q.avg * 10) / 10)} / ${fmt(q.max)} · ${pctText(fmt(Math.round(q.pct)))}` }))));
}

// Onglet d'un résultat et onglet affiché : copies, langue (et fiches préparées), fiches vérifiées.
const tabOf = (r) => (r.kind === 'fichev' ? 'fichev' : r.kind === 'lang' ? 'lang' : 'content');
const curTab = () => (state.kind !== 'lang' ? 'content' : ficheVerify() ? 'fichev' : 'lang');
// Copies affichées dans les résultats (onglet courant, recherche), dans l'ordre de la pile.
function shownResults() {
  const q = $('search').value.trim().toLowerCase();
  return state.results.filter((r) => tabOf(r) === curTab())
    .filter((r) => !q || `${r.name} ${r.group} ${r.exam} ${r.file}`.toLowerCase().includes(q))
    .sort((x, y) => (x.no ?? 0) - (y.no ?? 0));
}

function renderResults() {
  const mine = state.results.filter((r) => tabOf(r) === curTab());
  const shown = shownResults();
  const orth = ortho && state.kind === 'lang';
  $('empty').hidden = !!mine.length || orth; // orthopédagogie : l'accueil du tableau de bord en tient lieu
  document.body.classList.toggle('has-results', !!mine.length); // résultats plus larges sur ordinateur
  $('cards').replaceChildren(...shown.map((r) => (r.kind === 'fichev' ? ficheCard(r) : r.kind === 'lang' ? langCard(r) : card(r))));
  stSplit();
  renderDash();
  renderStats();
  renderSummary();
}

const copyTitle = (r) => [r.no ? `Copie ${r.no}` : '', r.name].filter(Boolean).join(' · ');
const copyLabel = (r) => [r.no ? `Copie ${r.no}` : '', r.file, r.exam, pl(r.pageCount, 'page', 'pages')].filter(Boolean).join(' · ');

// Agrandissement des pages (miniatures avant correction, ou copie corrigée à côté de sa fiche).
// nav : { list, i } pour passer d'une copie corrigée à l'autre sans fermer (flèches, clavier, glisser du doigt).
let zoomNav = null;
function openZoom(urls, title, nav = null) {
  zoomNav = nav;
  $('zoom-pages').classList.remove('big');
  $('zoom-title').textContent = title;
  $('zoom-pages').replaceChildren(...urls.map((url, i) => h('img', { src: url, alt: `Page ${i + 1}` })));
  $('zoom-pages').scrollTop = 0;
  $('zoom-nav').hidden = !nav;
  if (nav) {
    $('zoom-pos').textContent = tr(`${nav.i + 1} sur ${nav.list.length}`);
    $('zoom-prev').disabled = nav.i === 0;
    $('zoom-next').disabled = nav.i === nav.list.length - 1;
  }
  $('zoom').hidden = false;
  modalOpened('zoom');
}
async function openCorrected(r) {
  const list = shownResults().filter((x) => x.pageUrls && x.kind !== 'lang');
  const i = list.indexOf(r);
  openZoom(await annotatedPages(r), copyTitle(r), list.length > 1 && i >= 0 ? { list, i } : null);
}
let zoomBusy = false;
async function zoomStep(d) {
  const nav = zoomNav;
  if (!nav || zoomBusy || $('zoom').hidden) return;
  const r = nav.list[nav.i + d];
  if (!r) return;
  zoomBusy = true;
  try { openZoom(await annotatedPages(r), copyTitle(r), { list: nav.list, i: nav.i + d }); } finally { zoomBusy = false; }
}

// Champ du nom ; avec le nom masqué, la bande du nom de la photo originale dessous, tant que le nom n'est pas tapé.
function nameCell(r) {
  const first = r.pageUrls?.[0] || r.pages?.[0]?.url;
  const band = r.band && first ? h('button', { type: 'button', class: 'name-band', title: tr('Photo de l’en-tête (restée sur votre appareil) : cliquez pour agrandir'),
    'aria-label': tr('Voir l’en-tête de la copie'), hidden: !!r.name, onclick: () => openZoom([first], copyTitle(r) || tr('Copie')) }) : null;
  // Seulement si la ligne « Nom : » a été trouvée : sinon la bande montrerait une ligne quelconque de la copie.
  if (band) nameLine(first).then((z) => (z ? nameBand(first) : null)).then((src) => { if (src) band.append(h('img', { src, alt: '' })); else band.remove(); });
  const input = h('input', { class: 'name', type: 'text', value: r.name, placeholder: r.no ? `✎ Tapez le nom (copie ${r.no})` : '✎ Tapez le nom', 'aria-label': "Nom de l'élève",
    oninput: (e) => { r.name = e.target.value; state.exported = false; if (band) band.hidden = !!r.name.trim(); } });
  return band ? h('div', { class: 'name-cell' }, input, band) : input;
}

// Fiche d'une copie : une ligne compacte (n°, nom, groupe, note), toujours fermée ; un clic sur la ligne l'ouvre.
function cardShell(r, cells, body) {
  const el = h('article', { class: `card ${r.flags.length ? 'flag' : ''}`, 'data-id': r.id });
  // Le libellé change (et ne pivote pas : « Voir » à l'envers était illisible).
  const setOpen = (on) => { body.hidden = !on; el.classList.toggle('open', on); el.querySelector('.chev').textContent = tr(on ? 'Fermer ▴' : 'Voir ▾'); };
  const head = h('div', { class: 'card-head', onclick: (e) => {
    // Deux colonnes : un clic n'importe où sur la ligne choisit la copie (elle s'affiche à droite).
    if ($('app').classList.contains('st-split')) { if (!(state.open.size === 1 && state.open.has(r.id))) { state.open = new Set([r.id]); renderResults(); } return; }
    if (e.target.closest('input, textarea, select, button:not(.chev)')) return;
    if (state.open.has(r.id)) state.open.delete(r.id); else state.open.add(r.id);
    setOpen(state.open.has(r.id));
  } },
    h('span', { class: 'no', title: r.flags.length ? 'À vérifier' : '', textContent: `${r.flags.length ? '⚠︎ ' : ''}${r.no ?? ''}` }),
    nameCell(r),
    h('input', { class: 'group', type: 'text', value: r.group, placeholder: 'Groupe', 'aria-label': 'Groupe',
      oninput: (e) => { r.group = e.target.value; state.exported = false; } }),
    ...cells,
    h('button', { class: 'icon-btn chev', type: 'button', textContent: 'Voir ▾', 'aria-label': 'Détails' }));
  if (stepsOn()) body.append(h('div', { class: 'st-verify' }, h('button', { type: 'button', class: `btn small${r.checked ? ' done' : ''}`,
    textContent: r.checked ? L('✓ Vérifiée', '✓ Checked') : L('Marquer comme vérifiée', 'Mark as checked'), onclick: () => stCheck(r) })));
  el.classList.toggle('checked', !!r.checked);
  el.append(head, body);
  setOpen(state.open.has(r.id));
  return el;
}

// Copie corrigée « comme à la main » : ✓ vert pour une bonne réponse, encadré rouge (et ✗ si aucun point) sinon,
// avec les points et une courte note
// dans une marge ajoutée à droite ; la note en haut de la 1re page ; les critères d'ensemble et le commentaire
// en bas de la dernière. Tout est dessiné ici, dans le navigateur : rien de plus n'est envoyé ni payé.
const RED = '#d6283a', GREEN = '#14873e';
// Numéro de la question tel qu'écrit sur l'examen (« 4.1 », « Q3 », « 2b ») ; sinon son rang.
// L'IA ajoute parfois son propre rang devant (« 1. 4.1 Traité… ») : on garde le dernier numéro de la série.
const qLabel = (q, i) => {
  const num = '\\d{1,2}(?!\\d)(?:[.,]\\d{1,2}(?!\\d))*[a-z]?(?![a-zà-ü])'; // 1 ou 2 chiffres : « 1960 » n'est pas un numéro
  const nums = String(q.question).match(new RegExp(`^\\s*(?:(?:Q|question)\\s*)?(?:${num}[.)]?\\s*)+`, 'i'))?.[0].match(new RegExp(num, 'gi'));
  return nums?.length ? `Q${nums[nums.length - 1].replace(',', '.')}` : `Q${i + 1}`;
};
function wrapText(ctx, text, width) {
  const lines = []; let line = '';
  for (const w of String(text).split(/\s+/).filter(Boolean)) {
    const t = line ? `${line} ${w}` : w;
    if (ctx.measureText(t).width > width && line) { lines.push(line); line = w; } else line = t;
  }
  if (line) lines.push(line);
  return lines;
}
// forPrint : image réduite et gardée en mémoire comme fichier (blob) — imprimer 150 copies d'un coup reste léger.
async function annotatedPages(r, { forPrint = false } = {}) {
  const out = [];
  // Avec une grille, les critères jugent l'ensemble de la copie : ils sont listés dans l'ordre de la grille, sous la note,
  // plutôt qu'accrochés çà et là sur la page (« Q3 » avant « Q1 »).
  const byCrit = !!r.grid;
  const general = r.questions.map((q, i) => ({ q, i })).filter(({ q }) => byCrit || !q.box || !(q.page >= 1 && q.page <= r.pageUrls.length));
  const generalPage = byCrit ? 0 : r.pageUrls.length - 1;
  for (let pi = 0; pi < r.pageUrls.length; pi++) {
    const img = await loadImage(r.pageUrls[pi]);
    const W = img.width, M = Math.round(W * 0.34), pad = Math.round(M * 0.07), u = W / 1000;
    const big = Math.round(26 * u), mid = Math.round(22 * u), small = Math.round(18 * u);
    // Mise en page de la marge d'abord, pour connaître la hauteur nécessaire.
    const probe = document.createElement('canvas').getContext('2d');
    const items = [];
    let y = pad;
    if (pi === 0) { items.push({ kind: 'grade', y }); y += big * 2.6; }
    const here = byCrit ? [] : r.questions.map((q, i) => ({ q, i })).filter(({ q }) => q.box && q.page === pi + 1).sort((a, b) => a.q.box[0] - b.q.box[0]);
    for (const { q, i } of here) {
      y = Math.max(y, q.box[0] * img.height);
      probe.font = `${mid}px sans-serif`;
      const lines = wrapText(probe, (edited(q) ? trTo(r.lang || lang, 'Note ajustée par l’enseignant.') : q.margin || q.justification), M - 2 * pad);
      items.push({ kind: 'note', q, i, y, lines });
      y += mid * 1.3 + lines.length * mid * 1.2 + mid;
    }
    if (pi === generalPage) {
      for (const { q, i } of general) {
        probe.font = `${small}px sans-serif`;
        const lines = wrapText(probe, (edited(q) ? trTo(r.lang || lang, 'Note ajustée par l’enseignant.') : q.margin || q.justification), M - 2 * pad);
        probe.font = `bold ${mid}px sans-serif`;
        const headLines = wrapText(probe, `${byCrit ? q.question : qLabel(q, i)} · ${qMarkText(r, q, i)}`, M - 2 * pad);
        items.push({ kind: 'general', q, i, y, lines, headLines });
        y += mid * 1.3 * headLines.length + lines.length * small * 1.2 + mid * 0.6;
      }
    }
    if (pi === r.pageUrls.length - 1) {
      if (r.comment) {
        probe.font = `italic ${small}px sans-serif`;
        const lines = wrapText(probe, r.comment, M - 2 * pad);
        items.push({ kind: 'comment', y: y + mid * 0.5, lines });
        y += mid + lines.length * small * 1.25;
      }
    }
    const c = document.createElement('canvas');
    c.width = W + M; c.height = Math.max(img.height, Math.ceil(y + pad));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0);
    ctx.strokeStyle = '#e5e5e5'; ctx.lineWidth = Math.max(1, u); ctx.beginPath(); ctx.moveTo(W + 0.5, 0); ctx.lineTo(W + 0.5, c.height); ctx.stroke();
    const x = W + pad;
    for (const it of items) {
      ctx.fillStyle = RED; ctx.strokeStyle = RED; ctx.textBaseline = 'top';
      if (it.kind === 'grade') {
        ctx.font = `bold ${big * 1.6}px sans-serif`;
        ctx.fillText(markText(r) ?? trTo(r.lang || lang, 'Illisible'), x, it.y);
        continue;
      }
      if (it.kind === 'comment') {
        ctx.fillStyle = '#222'; ctx.font = `italic ${small}px sans-serif`;
        it.lines.forEach((l, k) => ctx.fillText(l, x, it.y + k * small * 1.25));
        continue;
      }
      const { q, i } = it;
      const head = `${byCrit ? q.question : qLabel(q, i)} · ${qMarkText(r, q, i)}`;
      if (it.kind === 'note') {
        const [t, l, b, rr] = q.box;
        // Marque au bout de la réponse : ✓ vert (tous les points) ou ✗ rouge (aucun point) ; la réponse encadrée en rouge
        // dès qu'elle perd des points (réponse partielle : encadré seul).
        const sz = Math.min(34 * u, (b - t) * img.height * 0.8), cx = Math.min(rr * W + sz * 0.4, W - sz * 1.2), cy = (t + b) / 2 * img.height;
        let from = [rr * W, t * img.height]; // point de départ du trait vers la marge
        ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        if (q.points >= q.max) {
          ctx.strokeStyle = ctx.fillStyle = GREEN;
          ctx.lineWidth = Math.max(2, 3.5 * u);
          ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + sz * 0.35, cy + sz * 0.4); ctx.lineTo(cx + sz, cy - sz * 0.5); ctx.stroke();
          from = [cx + sz, cy - sz * 0.5];
        } else {
          ctx.lineWidth = Math.max(2, 2.5 * u);
          ctx.strokeRect(l * W, t * img.height, (rr - l) * W, (b - t) * img.height);
          if (q.points <= 0) {
            const h2 = sz * 0.42, mx = cx + sz * 0.5;
            ctx.lineWidth = Math.max(2, 3.5 * u);
            ctx.beginPath(); ctx.moveTo(mx - h2, cy - h2); ctx.lineTo(mx + h2, cy + h2); ctx.moveTo(mx + h2, cy - h2); ctx.lineTo(mx - h2, cy + h2); ctx.stroke();
          }
        }
        ctx.lineCap = 'butt'; ctx.lineJoin = 'miter';
        // Trait de la réponse vers sa note dans la marge : seulement quand la réponse perd des points
        // (les bonnes réponses ont déjà leur ✓ ; des dizaines de traits verts rendaient la copie illisible).
        if (q.points < q.max) {
          ctx.lineWidth = Math.max(1, 1.2 * u); ctx.globalAlpha = 0.6;
          ctx.beginPath(); ctx.moveTo(...from); ctx.lineTo(x - pad * 0.4, it.y + mid * 0.6); ctx.stroke(); ctx.globalAlpha = 1;
        }
      }
      ctx.font = `bold ${mid}px sans-serif`;
      const heads = it.headLines || [head];
      heads.forEach((l, k) => ctx.fillText(l, x, it.y + k * mid * 1.3));
      ctx.font = `${it.kind === 'note' ? mid : small}px sans-serif`;
      const lh = (it.kind === 'note' ? mid : small) * 1.2;
      it.lines.forEach((l, k) => ctx.fillText(l, x, it.y + mid * 1.3 * heads.length + k * lh));
    }
    if (!forPrint) { out.push(c.toDataURL('image/jpeg', 0.85)); continue; }
    const k = Math.min(1, 1700 / c.width);
    const lite = document.createElement('canvas');
    lite.width = Math.round(c.width * k); lite.height = Math.round(c.height * k);
    lite.getContext('2d').drawImage(c, 0, 0, lite.width, lite.height);
    out.push(URL.createObjectURL(await new Promise((res) => lite.toBlob(res, 'image/jpeg', 0.82))));
  }
  return out;
}

// Impression en lot, dans l'ordre de la pile : pour chaque élève, sa fiche de résultats et/ou sa copie annotée.
// Fiches seules : plusieurs par feuille, à découper ; avec les copies : chaque élève commence une nouvelle feuille.
const escHtml = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function resultSheet(r) {
  const rows = r.questions.map((q, i) => `<tr><td class="q">${escHtml(r.grid ? String(i + 1) : qLabel(q, i))}</td><td>${escHtml(q.question)}</td><td class="p">${escHtml(qMarkText(r, q, i)).replace(/ \/ /, '&nbsp;/&nbsp;')}</td><td>${escHtml(edited(q) ? trTo(r.lang || lang, 'Note ajustée par l’enseignant.') : byLetters(r) ? noPoints(q.justification) : q.justification)}</td></tr>`).join('');
  return `<div class="head"><div><b>${escHtml(r.name || trTo(r.lang || lang, 'Nom à compléter'))}</b>${r.group ? ` · ${escHtml(r.group)}` : ''}${r.exam ? `<br><small>${escHtml(r.exam)}</small>` : ''}</div>
    <div class="grade">${escHtml(markText(r) ?? trTo(r.lang || lang, 'Illisible'))}</div></div>
    <table><thead><tr><th></th><th>${trTo(r.lang || lang, r.grid ? 'Critère' : 'Question')}</th><th>${trTo(r.lang || lang, byLetters(r) ? 'Niveau' : 'Points')}</th><th>${trTo(r.lang || lang, 'Justification')}</th></tr></thead><tbody>${rows}</tbody></table>
    ${r.comment ? `<p class="comment">${escHtml(r.comment)}</p>` : ''}`;
}
// ---------- Télécharger en PDF ----------
// Un vrai fichier PDF, sans passer par la fenêtre d'impression : chaque feuille du document d'impression devient
// une image JPEG (la copie annotée telle quelle ; les fiches, dessinées avec html2canvas), placée sur une page lettre.
// Le PDF est écrit ici (quelques objets et une table de renvois) : aucune bibliothèque de plus, rien n'est envoyé.
function pdfFile(pages, title) { // pages : [[{ jpg, w, h, x, y, dw, dh }]], en points depuis le coin supérieur gauche
  const enc = new TextEncoder(), parts = [], offs = [];
  let len = 0;
  const put = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); len += b.length; };
  let next = 3; // 1 : catalogue, 2 : arbre des pages
  const plan = pages.map((items) => ({ page: next++, content: next++, imgs: items.map(() => next++), items }));
  const info = next++;
  const obj = (id, ...body) => { offs[id] = len; put(`${id} 0 obj\n`); body.forEach(put); put('\nendobj\n'); };
  put('%PDF-1.4\n%\u00e2\u00e3\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Kids [${plan.map((p) => `${p.page} 0 R`).join(' ')}] /Count ${plan.length} >>`);
  const n2 = (v) => (Math.round(v * 100) / 100).toString();
  for (const p of plan) {
    obj(p.page, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << ${p.imgs.map((id, i) => `/Im${i} ${id} 0 R`).join(' ')} >> >> /Contents ${p.content} 0 R >>`);
    const ops = p.items.map((it, i) => `q ${n2(it.dw)} 0 0 ${n2(it.dh)} ${n2(it.x)} ${n2(792 - it.y - it.dh)} cm /Im${i} Do Q`).join('\n');
    obj(p.content, `<< /Length ${enc.encode(ops).length} >>\nstream\n`, ops, '\nendstream');
    p.items.forEach((it, i) => obj(p.imgs[i], `<< /Type /XObject /Subtype /Image /Width ${it.w} /Height ${it.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${it.jpg.length} >>\nstream\n`, it.jpg, '\nendstream'));
  }
  // Titre du document (UTF-16, pour les accents).
  const hex = [...String(title)].map((c) => c.charCodeAt(0).toString(16).padStart(4, '0')).join('');
  obj(info, `<< /Title <FEFF${hex}> /Producer (Brule la pile) >>`);
  const xref = len;
  put(`xref\n0 ${next}\n0000000000 65535 f \n${offs.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`);
  put(`trailer\n<< /Size ${next} /Root 1 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}

// Nom du fichier sans accents ni espaces : certains navigateurs remplacent sinon le nom par « download ».
const pdfName = (title) => String(title).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'copies';
const jpegOf = (canvas) => new Promise((res) => canvas.toBlob(async (b) => res(new Uint8Array(await b.arrayBuffer())), 'image/jpeg', 0.85));

// Document d'impression (HTML) → PDF téléchargé. Les sections de premier niveau sont les blocs : une section
// « sheet » occupe sa propre page ; les autres (fiches de résultats seules) se suivent et passent à la page suivante
// quand elles ne tiennent plus. Un bloc trop haut est réduit pour tenir sur la page.
async function savePdf(html, title, marginMm, progress = () => {}) {
  const M = (marginMm * 72) / 25.4, CW = 612 - 2 * M, CH = 792 - 2 * M, gap = 6;
  const cssW = Math.round((CW / 72) * 96); // largeur de la page imprimable, en pixels CSS
  const frame = h('iframe', { 'aria-hidden': 'true', tabindex: '-1', style: `position:fixed;left:-10000px;top:0;width:${cssW}px;height:1200px;border:0;visibility:hidden` });
  document.body.append(frame);
  try {
    const doc = frame.contentDocument;
    doc.open();
    doc.write(html.replace(/<script>[\s\S]*?<\/script>/g, '').replace('</head>', `<style>@media screen{body{margin:0!important;width:${cssW}px!important;max-width:none!important}
      .sheet,.page{border:0!important;padding-bottom:0!important;margin-bottom:0!important}.page{height:auto!important}}</style></head>`));
    doc.close();
    await Promise.all([...doc.images].map((im) => (im.complete ? null : new Promise((r) => { im.onload = im.onerror = r; }))));
    const blocks = [...doc.body.children].filter((el) => el.tagName === 'SECTION');
    const pages = [];
    let cur = null, y = 0;
    const place = (shot, own) => {
      let dw = CW, dh = (shot.h * CW) / shot.w;
      if (dh > CH) { dw *= CH / dh; dh = CH; }
      if (own || !cur || y + dh > CH) { cur = []; pages.push(cur); y = 0; }
      cur.push({ ...shot, x: M + (CW - dw) / 2, y: M + y, dw, dh });
      y += dh + gap;
      if (own) cur = null;
    };
    for (const [k, el] of blocks.entries()) {
      progress(k + 1, blocks.length);
      const img = el.classList.contains('page') && el.children.length === 1 ? el.querySelector('img') : null;
      let shot;
      if (img && /^(blob:|data:image\/jpeg)/.test(img.src)) { // copie annotée : l'image JPEG telle quelle, sans perte
        shot = { jpg: new Uint8Array(await (await fetch(img.src)).arrayBuffer()), w: img.naturalWidth, h: img.naturalHeight };
      } else {
        await loadLib('html2canvas');
        const c = await window.html2canvas(el, { scale: 2, backgroundColor: '#ffffff', logging: false, windowWidth: cssW });
        shot = { jpg: await jpegOf(c), w: c.width, h: c.height };
      }
      place(shot, el.classList.contains('sheet'));
    }
    if (!pages.length) throw new Error(tr('Rien à mettre dans le PDF.'));
    const a = h('a', { href: URL.createObjectURL(pdfFile(pages, title)), download: `${pdfName(title)}.pdf` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  } finally { frame.remove(); }
}

// Sortie d'une impression : la fenêtre du navigateur (Imprimer) ou un fichier PDF (Télécharger en PDF).
// La fenêtre s'ouvre au clic : ouverte après le travail, certains navigateurs la bloquent.
function printOut(pdf, lng) {
  if (pdf) {
    return { wait: (msg) => banner('info', msg),
      done: async (html, title, margin) => {
        await savePdf(html, title, margin, (k, n) => banner('info', n > 1 ? tr(`Création du PDF : ${k} / ${n}…`) : tr('Création du PDF…')));
        banner('ok', tr('PDF téléchargé : il est dans vos téléchargements.'));
      } };
  }
  const w = window.open('', '_blank');
  if (!w) { alert(tr('Autorisez les fenêtres surgissantes pour imprimer.')); return null; }
  return { wait: (msg) => { w.document.open(); w.document.write(`<!doctype html><html lang="${lng}"><head><meta charset="utf-8"></head><body style="font:15px system-ui;margin:24px">${msg}</body></html>`); w.document.close(); },
    done: (html) => { w.document.open(); w.document.write(html); w.document.close(); } };
}

async function printBatch(list, { copies = true, results = false, pdf = false } = {}) {
  const pl = list[0]?.lang || lang;
  const out = printOut(pdf, pl);
  if (!out) return;
  try { await printBatchTo(out, list, { copies, results, pdf }); } catch (err) { banner('err', err.message); }
}
async function printBatchTo(out, list, { copies, results, pdf }) {
  const wait = (msg) => out.wait(msg);
  // Titre de la fenêtre = nom du PDF enregistré : dans la langue des copies, avec le nom de l'élève ou de l'évaluation.
  const pl = list[0]?.lang || lang;
  const title = list.length === 1 ? `${list[0].name || `${trTo(pl, 'Copie')} ${list[0].no ?? ''}`.trim()} — ${trTo(pl, 'copie corrigée')}`
    : `${list[0]?.exam ? `${list[0].exam} — ` : ''}${trTo(pl, 'Copies corrigées')}`;
  wait(tr('Préparation de l’impression…'));
  const parts = [];
  for (const [k, r] of list.entries()) {
    if (list.length > 1) wait(tr(`Préparation de l’impression : ${k + 1} / ${list.length}…`));
    if (results) parts.push(`<section class="result${copies ? ' sheet' : ''}">${resultSheet(r)}</section>`);
    if (copies && r.pageUrls) for (const url of await annotatedPages(r, { forPrint: true })) parts.push(`<section class="sheet page"><img src="${url}"></section>`);
  }
  await out.done(`<!doctype html><html lang="${pl}"><head><meta charset="utf-8"><title>${escHtml(title)}</title>
    <style>@page{size:letter;margin:8mm}body{margin:0;font:11px/1.35 system-ui,sans-serif;color:#111}
    .sheet{break-after:page;page-break-after:always}.sheet:last-child{break-after:auto;page-break-after:auto}
    .page{height:calc(279.4mm - 16mm);display:flex;align-items:flex-start;justify-content:center}.page img{max-width:100%;max-height:100%;object-fit:contain}
    .result{break-inside:avoid;page-break-inside:avoid;padding:6px 2px 10px;border-bottom:1px dashed #999;margin-bottom:8px}.result.sheet{border:0}
    .head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;font-size:13px}.grade{font-size:20px;font-weight:800;color:#d6283a;white-space:nowrap}
    table{width:100%;border-collapse:collapse;margin-top:6px}th,td{text-align:left;vertical-align:top;padding:3px 4px;border-top:1px solid #ddd}th{font-size:10px;color:#555}
    td.q{font-weight:700;white-space:nowrap}td.p{white-space:nowrap}.comment{margin:6px 0 0;font-style:italic}
    @media screen{body{margin:16px;max-width:780px}.page{height:auto;border-bottom:1px dashed #bbb;padding-bottom:12px;margin-bottom:12px}}</style></head><body>
    ${parts.join('')}<script>window.onload=()=>window.print()<\/script></body></html>`, title, 8);
}

// Début des commentaires déjà rédigés pour cette évaluation, sans le nom des élèves : l'IA évite de les répéter.
function openings(examKey, except) {
  return state.results.filter((x) => x !== except && x.kind !== 'lang' && x.examKey === examKey && x.comment).slice(0, 8).map((x) => {
    const names = String(x.name || '').toLowerCase().split(/\s+/).filter((w) => w.length > 1);
    return x.comment.split(/\s+/).filter((w) => !names.includes(w.toLowerCase().replace(/[^\p{L}-]/gu, ''))).slice(0, 9).join(' ');
  });
}

// « Réécrire le commentaire » (gratuit) : refait le commentaire selon les notes et les niveaux validés par l'enseignant.
async function rewrite(r, box, btn) {
  btn.disabled = true; const label = btn.textContent; btn.textContent = 'Un instant…';
  try {
    const letters = byLetters(r);
    const { comment } = await api('/api/comment', { method: 'POST', body: {
      lang: r.lang || lang, letters, letter: letters && r.grade != null ? globalLetter(r) : undefined, grade: r.grade, total: r.total,
      questions: r.questions.map((q, i) => ({ question: q.question, answer: q.answer, justification: letters ? noPoints(q.justification) : q.justification,
        points: q.points, max: q.max, level: letters ? levelOf(r, i, q.points) : undefined })),
      avoid: openings(r.examKey, r), previous: [...(r.versions || []), box.value].filter(Boolean).slice(-5),
      // Prénom seulement (le nom de famille ne sert pas), et l'ordre d'enseignement : le vocabulaire suit l'âge.
      firstName: anonymous() ? undefined : String(r.name || '').trim().split(/\s+/)[0] || undefined, niveau: $('lang-level').value } });
    if (comment) { r.versions = [...(r.versions || []), box.value].filter(Boolean).slice(-5); r.comment = comment; box.value = comment; state.exported = false; }
  } catch (err) { banner('err', err.message); }
  btn.disabled = false; btn.textContent = label;
}

// Mode simple : un seul bouton principal ; le reste dans « Plus d'options ».
function simpleActions(r, commentBox) {
  const opt = (label, onclick, cls = '') => h('button', { class: `btn ghost small ${cls}`, type: 'button', textContent: tr(label), onclick });
  return h('div', { class: 'card-simple' },
    r.pageUrls ? h('button', { class: 'btn primary block', type: 'button', textContent: tr('Voir la copie corrigée'), onclick: () => openCorrected(r) }) : null,
    h('details', { class: 'more' }, h('summary', { textContent: tr('Plus d’options') }),
      h('div', { class: 'more-list' },
        opt(r.showTable ? '▴ Résumé des notes' : '✎ Modifier les notes', () => { r.showTable = !r.showTable; renderResults(); }),
        opt('↻ Réécrire le commentaire', (e) => rewrite(r, commentBox, e.currentTarget)),
        r.pageUrls ? h('button', { class: 'btn ghost small', type: 'button', onclick: () => printBatch([r], { copies: true }) }, icone('imprimante'), tr('Imprimer cette copie')) : null,
        r.pageUrls ? h('button', { class: 'btn ghost small', type: 'button', textContent: tr('Télécharger en PDF'), onclick: () => printBatch([r], { copies: true, pdf: true }) }) : null,
        opt('Supprimer', () => { if (!confirm(tr(`Supprimer la correction de ${r.name || 'cet élève'} ?`))) return; state.results = state.results.filter((x) => x !== r); renderResults(); }, 'danger'))),
    h('span', { class: 'muted small', textContent: copyLabel(r) }));
}

function card(r) {
  const commentBox = h('textarea', { rows: 6, class: 'comment-box', value: r.comment, oninput: (e) => { r.comment = e.target.value; state.exported = false; } });
  const gradeEl = h('span', { class: 'grade' });
  const updateGrade = () => { gradeEl.replaceChildren(...(r.grade == null ? [tr('Illisible')] : byLetters(r) ? [globalLetter(r)] : [fmt(r.grade), h('small', {}, ` / ${fmt(r.total)}`)])); };
  updateGrade();

  // Mode simple : un résumé des notes ; le tableau complet (modifiable) s'ouvre avec « Modifier les notes ».
  const simple = simpleContent(), compact = simple && !r.showTable;
  // Avec l'explication de chaque question : c'est elle qui montre que la note est raisonnée (et qu'on peut ne pas être d'accord).
  const summary = compact ? h('div', { class: 'qsum' }, r.questions.map((q, i) => h('div', { class: q.points < q.max ? 'lost' : '' },
    h('div', { class: 'qrow' }, h('span', { textContent: q.question }), h('b', { textContent: qMarkText(r, q, i) })),
    q.justification ? h('p', { class: 'qwhy', textContent: q.justification }) : null))) : null;
  const body = h('div', { class: 'card-body' },
    r.flags.length ? h('div', { class: 'flags' }, r.flags.map((f) => h('div', { textContent: `⚠︎ ${f}` }))) : null,
    summary,
    h('table', { class: 'qtable', hidden: compact },
      h('thead', {}, h('tr', {}, h('th', { textContent: r.grid ? 'Critère' : 'Question' }), h('th', { textContent: r.grid ? 'Niveau' : 'Points' }), h('th', { textContent: 'Justification' }))),
      h('tbody', {}, r.questions.map((qq, qi) => {
        const rowClass = () => [qq.points < qq.max ? 'lost' : '', qq.second != null ? 'disputed' : ''].join(' ');
        const row = h('tr', { class: rowClass() });
        const second = qq.second != null
          ? h('div', { class: 'second', textContent: qq.first != null
            ? `⚖︎ Corrections : ${fmt(qq.first)} et ${fmt(qq.second)} → moyenne retenue`
            : `⚖︎ 2e correction : ${fmt(qq.second)} / ${fmt(qq.max)}` }) : null;
        // Note changée : une raison facultative, qui aide le calibrage des copies suivantes.
        const why = h('input', { type: 'text', class: 'why', value: qq.why || '', maxlength: 300, placeholder: 'Pourquoi ? (facultatif, guide les prochaines copies)',
          'aria-label': 'Raison du changement de note', oninput: () => { qq.why = why.value; } });
        // Note changée par l'enseignant : sa note d'abord, la justification de l'IA devient « proposition initiale »
        // (sinon « Niveau C retenu » restait affiché à côté d'un B, jusque dans l'export).
        const changed = h('div', { class: 'changed' }), justText = h('span');
        const showWhy = () => {
          const edited = qq.ai != null && qq.points !== qq.ai;
          why.hidden = !edited;
          changed.hidden = !edited;
          if (edited) changed.textContent = `✎ ${tr('Votre choix')} : ${byLetters(r) ? levelOf(r, qi, qq.points) : `${fmt(qq.points)} / ${fmt(qq.max)}`} (${tr('proposé')} : ${byLetters(r) ? levelOf(r, qi, qq.ai) : fmt(qq.ai)})`;
          justText.className = edited ? 'initial' : '';
          justText.textContent = `${edited ? `${tr('Proposition initiale')} : ` : ''}${byLetters(r) ? noPoints(qq.justification) : qq.justification}`;
        };
        const input = h('input', { type: 'text', inputMode: 'decimal', class: 'num', value: fmt(qq.points), 'aria-label': 'Points',
          onchange: () => {
            const v = Math.round((toNumber(input.value) || 0) / r.unit) * r.unit;
            qq.points = Math.min(qq.max, Math.max(0, v));
            input.value = fmt(qq.points);
            qq.second = null; // l'enseignant a tranché
            second?.remove();
            row.className = rowClass();
            showWhy();
            recompute(r); updateGrade(); renderStats(); renderCalib();
            const ok = h('span', { class: 'saved', textContent: '✓ Note modifiée' });
            const cell = row.querySelector('td.pts'); cell?.querySelector('.saved')?.remove(); cell?.append(ok); setTimeout(() => ok.remove(), 2500);
          } });
        // Avec une grille : on choisit un niveau (A, B…), qui donne ses points ; les points restent modifiables.
        const levels = r.grid?.[qi]?.levels?.length ? [...r.grid[qi].levels].sort((x, y) => y.points - x.points) : null;
        const letters = byLetters(r); // rendu par lettres : le niveau seulement, sans points
        const level = levels ? h('select', { class: 'lvl-pick', 'aria-label': 'Niveau', onchange: (e) => {
          input.value = fmt(Number(e.target.value)); input.dispatchEvent(new Event('change')); } },
        ...levels.map((l) => h('option', { value: String(l.points), textContent: letters ? l.label || ptsText(l) : `${l.label || ptsText(l)}${l.label ? ` · ${ptsText(l)} pts` : ' pts'}`, selected: l === levels.find((x) => inLevel(x, qq.points)) })),
        levels.some((l) => inLevel(l, qq.points)) ? null : h('option', { value: String(qq.points), textContent: `Autre · ${fmt(qq.points)} pts`, selected: true })) : null;
        if (level) input.addEventListener('change', () => { level.value = String(levels.find((l) => inLevel(l, qq.points))?.points ?? qq.points); });
        row.append(h('td', { class: 'q', textContent: qq.question }),
          h('td', { class: 'pts' }, level, letters && level ? null : [input, h('span', { class: 'muted', textContent: ` / ${fmt(qq.max)}` })], second),
          h('td', { class: 'just' }, changed, justText, why));
        showWhy();
        return row;
      }))),
    h('label', { class: 'field comment' }, 'Commentaire pour l\'élève',
      commentBox),
    commentBank(r, commentBox),
    simple ? null : h('button', { class: 'btn ghost small rewrite', type: 'button', textContent: '↻ Réécrire le commentaire', title: 'Selon vos notes et vos niveaux (gratuit)',
      onclick: (e) => rewrite(r, commentBox, e.currentTarget) }),
    simple ? simpleActions(r, commentBox) : h('div', { class: 'card-foot' },
      h('span', { textContent: copyLabel(r) }),
      h('div', { style: 'display:flex;gap:.4rem;flex-wrap:wrap' },
        r.pageUrls ? h('button', { class: 'btn small', type: 'button', textContent: 'Voir la copie corrigée', onclick: () => openCorrected(r) }) : null,
        r.pageUrls ? h('button', { class: 'btn small', type: 'button', textContent: 'Imprimer cette copie', title: 'Imprimer la copie corrigée pour l’élève', onclick: () => printBatch([r], { copies: true }) }) : null,
        r.pageUrls ? h('button', { class: 'btn small', type: 'button', textContent: 'Télécharger en PDF', title: 'La copie corrigée en fichier PDF, pour l’envoyer à l’élève', onclick: () => printBatch([r], { copies: true, pdf: true }) }) : null,
        h('button', { class: 'btn ghost small', type: 'button', style: 'margin-left:1rem', textContent: 'Supprimer', onclick: () => {
          if (!confirm(tr(`Supprimer la correction de ${r.name || 'cet élève'} ?`))) return;
          state.results = state.results.filter((x) => x !== r); renderResults();
        } }))));
  return cardShell(r, [
    r.reliability == null ? h('span') : h('button', {
      type: 'button', class: `rel ${r.reliability >= 90 ? 'hi' : r.reliability >= 80 ? 'mid' : 'lo'}`,
      title: 'Fiabilité de la correction : cliquez pour en savoir plus', onclick: showRelHelp,
      textContent: `${pctText(r.reliability)} ⓘ` }),
    gradeEl], body);
}

// ---------- Correction de la langue ----------

const CATS = {
  orthographe: { label: 'Orthographe', cls: 'c-orth', color: '#f43f5e' },
  accord: { label: 'Accords', cls: 'c-acc', color: '#f59e0b' },
  conjugaison: { label: 'Conjugaison', cls: 'c-conj', color: '#a855f7' },
  ponctuation: { label: 'Ponctuation', cls: 'c-ponc', color: '#38bdf8' },
  syntaxe: { label: 'Syntaxe', cls: 'c-synt', color: '#10b981' },
  vocabulaire: { label: 'Vocabulaire', cls: 'c-voc', color: '#94a3b8' },
};

// Photos envoyées en pleine résolution (comme la version Gemini d'origine), une requête par page.
const LANG_MAX_SIDE = 4096;
async function analyzeLanguage(bundle) {
  const anon = anonymous();
  const urls = await Promise.all(bundle.map(async (p, i) => {
    const url = p.source ? await imageToJpeg(p.source, LANG_MAX_SIDE, 0.9, p.rot || 0) : p.url;
    return masked(i) ? maskName(url, bundle[i].url) : url;
  }));
  const parts = await Promise.all(urls.map((url, i) => api('/api/language', { method: 'POST',
    body: { pages: [url], identify: i === 0 && !anon, ...langSettings() } }).catch((error) => ({ error }))));
  const blocking = parts.find((x) => x.error && (x.error.status === 401 || x.error.status === 402));
  if (blocking) throw blocking.error;
  if (parts.every((x) => x.error)) throw parts[0].error;
  return {
    name: parts[0].name || '', group: parts[0].group || '', urls,
    pages: parts.map((x) => (x.error ? { errors: [], failed: true } : x.pages[0])),
    failedPages: parts.reduce((a, x) => a + (x.error ? 1 : x.failedPages || 0), 0),
    pagesLeft: Math.min(...parts.filter((x) => !x.error).map((x) => x.pagesLeft)),
  };
}

// Relecture : une seconde lecture de chaque page, qui connaît les fautes déjà relevées et cherche les oubliées.
// L'enseignant voit la copie dès la première lecture ; les fautes ajoutées arrivent environ 40 s plus tard (gratuit).
// Chaque faute passe aussi à la loupe (voir verifyErrors) : celles qui disparaissent quand on agrandit le mot sont marquées « à vérifier ».
function reread(res) {
  const todo = res.pages.filter((p) => p.reread && p.sent);
  res.rereading = todo.length;
  if (!todo.length) setTimeout(() => { evoTick(); if (res.fiche) queueKey(res); }, 0);
  const refresh = () => { langGrade(res); state.exported = false; renderResults(); if (viewing === res) renderViewer(); };
  for (const p of todo) {
    const first = verifyErrors(p, p.errors).then(refresh);
    const more = api('/api/language-reread', { method: 'POST', body: { page: p.sent, ...p.reread, ...langSettings(),
      known: p.errors.map(({ text, correction, box }) => ({ text, correction, box })) } })
      .then(async (r) => { await verifyErrors(p, r.errors); p.errors.push(...r.errors); })
      .catch(() => { /* la première lecture reste valable */ });
    Promise.all([first, more]).finally(() => {
      delete p.sent; // libère la mémoire : l'image envoyée n'est plus utile
      res.rereading--;
      refresh();
      if (!res.rereading) { evoTick(); if (res.fiche) queueKey(res); }
    });
  }
}

// Vérification à la loupe : le mot de chaque faute est recadré, agrandi et recopié lettre par lettre par l'IA.
// Si ce qu'elle lit égale la correction (« guerre » bien écrit, lu « guere » sur la page entière), la faute est douteuse.
async function verifyErrors(p, errors) {
  const located = errors.filter((e) => e.box && !e.manual);
  if (!located.length) return;
  try {
    const img = await loadImage(p.sent);
    const crops = located.map((e) => {
      const [y0, x0, y1, x1] = e.box.map((v) => v / 1000);
      const h = (y1 - y0) * img.height;
      const sx = Math.max(0, x0 * img.width - h * 1.2), sy = Math.max(0, y0 * img.height - h * 0.6);
      const sw = Math.min(img.width - sx, (x1 - x0) * img.width + h * 2.4), sh = Math.min(img.height - sy, h * 2.2);
      const k = Math.min(Math.max(1, 220 / sh), 1400 / sw);
      const c = document.createElement('canvas');
      c.width = Math.round(sw * k); c.height = Math.round(sh * k);
      c.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
      return { image: c.toDataURL('image/jpeg', 0.85), text: e.text, correction: e.correction };
    });
    const batches = [];
    for (let i = 0; i < crops.length; i += 12) batches.push(i);
    await Promise.all(batches.map(async (i) => {
      const { results } = await api('/api/language-verify', { method: 'POST', body: { crops: crops.slice(i, i + 12) } });
      results.forEach((r, j) => {
        const e = located[i + j];
        // À la loupe, l'IA lit parfois le mot bien écrit alors que l'élève a fait la faute (« sistème » lu « système ») :
        // un désaccord ne retire donc jamais la faute, il la marque « à vérifier » (montrée, non comptée).
        if (r && !r.error) e.doubtful = true;
      });
    }));
  } catch { /* vérification impossible : les fautes restent telles quelles */ }
}

// Pixels d'une page : servent à resserrer sur l'encre un cadre tracé à la main (voir boxes.js).
const loadImage = (url) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
async function pageData(url) {
  const img = await loadImage(url);
  const c = document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0);
  return g.getImageData(0, 0, c.width, c.height);
}

const langSettings = () => ({ ...(isOrtho() ? { ortho: true } : {}), ...(isPda() ? {
  level: 'primaire', categories: Object.keys(CATS),
  pda: { level: $('lang-level').value, year: Number($('pda-year').value), notions: notions().map((n) => ({ id: n.id, cat: n.cat, label: n.label, state: pdaState(n) })).filter((n) => n.state !== 'ignore'),
    ignored: notions().filter((n) => pdaState(n) === 'ignore').map((n) => n.label) },
} : {
  level: $('lang-level').value,
  categories: [...document.querySelectorAll('#lang-cats input:checked')].map((i) => i.value),
}) });

// Primaire : les fautes qui comptent selon l'année et l'étape (Progression des apprentissages, voir pda.js),
// modifiables notion par notion. Une modification tient jusqu'au changement d'année ou d'étape.
// Primaire et secondaire : même fonctionnement, chacun avec les notions de sa Progression des apprentissages (pda.js).
const pdaLevel = () => ['primaire', 'secondaire'].includes($('lang-level').value);
const isPda = () => pdaLevel() && $('out-lang').value !== 'en'; // la PDA ne vise que le français
const notions = () => notionsFor($('lang-level').value);
// Années proposées selon le niveau : 1re à 6e année au primaire, 1re à 5e secondaire.
// Tant que l'enseignante n'a pas choisi son année, aucune n'est présélectionnée : une « 4e année » par défaut donnait
// en silence les notions d'une autre année (test d'utilisabilité, enseignante de 3e).
let yearSet = false;
try { yearSet = localStorage.getItem('ce.yearSet') === '1'; } catch { /* ignoré */ }
function fillYears() {
  const sec = $('lang-level').value === 'secondaire', n = sec ? 5 : 6, sel = $('pda-year');
  const want = n + (yearSet ? 0 : 1);
  if (sel.options.length === want && sel.dataset.level === $('lang-level').value) return;
  const keep = yearSet ? Math.min(Number(sel.value) || (sec ? 3 : 4), n) : 0;
  sel.replaceChildren(...(yearSet ? [] : [h('option', { value: '', textContent: tr('— Choisissez l’année —'), selected: true })]),
    ...Array.from({ length: n }, (_, i) => h('option', { value: String(i + 1),
      textContent: tr(`${i + 1}${i ? 'e' : 're'} ${sec ? 'secondaire' : 'année'}`), selected: i + 1 === keep })));
  sel.dataset.level = $('lang-level').value;
}
let pdaOver = {};
try { pdaOver = JSON.parse(localStorage.getItem('ce.pda') || '{}') || {}; } catch { /* ignoré */ }
const pdaState = (n) => pdaOver[n.id] || pdaDefault(n, Number($('pda-year').value), Number($('pda-step').value));
const L = (fr, en) => (lang === 'en' ? en : fr); // textes du primaire construits ici (l'interface anglaise les affiche en anglais)
const PDA_STATES = { count: L('Acquise', 'Mastered'), grey: L('En apprentissage', 'Being learned'), ignore: L('Pas encore vue', 'Not yet taught') };
const notionLabel = (x) => (x ? L(x.label, x.en) : '');
const plural = (n, fr, frs, en, ens) => `${n} ${n > 1 ? L(frs, ens) : L(fr, en)}`;
function renderPda() {
  fillYears();
  const on = isPda();
  $('pda').hidden = !on;
  $('pda-en-note').hidden = on || lang === 'en' || !pdaLevel(); // site français, copies en anglais
  // Exemples à l'image d'une classe du primaire (groupe « 4e B » plutôt que « 541 »).
  // Primaire (avec ou sans la PDA, qui ne vise que les copies en français) : exemples d'une classe du primaire.
  // Exemples à l'image du niveau d'enseignement (« Vous enseignez au »), dans les deux onglets.
  const year = Number($('pda-year').value), lvl = $('lang-level').value, prim = lvl === 'primaire';
  $('exam').placeholder = tr(prim ? 'Ex. : Écriture — Raconte ta fin de semaine' : lvl === 'cegep' ? 'Ex. : Dissertation critique — Philosophie' : 'Ex. : Examen — Révolution tranquille');
  $('group').placeholder = lvl === 'cegep' ? tr('Ex. : Groupe 01') : !prim ? tr('Ex. : 541') : L(`Ex. : ${year}${year === 1 ? 're' : 'e'} B`, on ? `E.g., Grade ${year}` : 'E.g., Grade 4');
  $('lang-cats-field').hidden = on;
  $('lang-scoring-row').hidden = on; // au primaire, la cote vient du pourcentage de fautes
  // Mode simple : l'année en boutons ; l'étape (d'après la date) et le reste se règlent dans « Modifier ».
  const sel = $('pda-year');
  $('pda-years').replaceChildren(...[...sel.options].filter((o) => o.value).map((o) => h('button', { type: 'button', 'aria-pressed': String(sel.value === o.value),
    textContent: o.textContent.replace(/ (année|secondaire|grade)$/i, ''), title: o.textContent,
    onclick: () => { sel.value = o.value; sel.dispatchEvent(new Event('change')); } })));
  const lim = [...document.querySelectorAll('#pda-cotes input')].map((i) => i.value);
  const unit = $('pda-cote-mode').value === 'count' ? L(' fautes', ' errors') : ' %';
  const coteTxt = ortho && state.kind === 'lang' ? '' : ` · ${L('cote', 'level')} : ${'ABCD'.split('').map((c, i) => `${c} ≤ ${lim[i]}${unit}`).join(', ')}`;
  $('lang-set-txt').textContent = on
    ? L(`Étape ${$('pda-step').value} (d’après la date) · fautes répétées comptées ${$('pda-once').value === '1' ? 'une fois' : 'chaque fois'}${coteTxt}`,
      `Term ${$('pda-step').value} (from today’s date) · repeated errors counted ${$('pda-once').value === '1' ? 'once' : 'each time'}${coteTxt}`)
    : tr('Toutes les fautes sont relevées : orthographe, accords, conjugaison, ponctuation, syntaxe, vocabulaire');
  if (!on) return;
  const by = (st) => notions().filter((x) => pdaState(x) === st).length;
  const counts = (k) => [plural(k('count'), 'acquise', 'acquises', 'mastered', 'mastered'), `${k('grey')} ${L('en apprentissage', 'being learned')}`,
    plural(k('ignore'), 'pas encore vue', 'pas encore vues', 'not yet taught', 'not yet taught')];
  $('pda-sum').textContent = $('pda-year').value ? counts(by).join(' · ') : tr('choisissez d’abord l’année');
  // Une catégorie par ligne, fermée par défaut : on n'ouvre que celle qu'on veut ajuster.
  $('pda-list').replaceChildren(...Object.entries(CATS).map(([cat, c]) => {
    const list = notions().filter((x) => x.cat === cat);
    if (!list.length) return null;
    const n = (st) => list.filter((x) => pdaState(x) === st).length;
    return h('details', { class: 'pda-group', open: pdaOpen.has(cat), ontoggle: (ev) => { if (ev.target.open) pdaOpen.add(cat); else pdaOpen.delete(cat); } },
      h('summary', {}, h('b', { class: `cat ${c.cls}`, textContent: c.label }),
        h('span', { class: 'pda-counts' }, ...counts(n).map((t, i) => h('span', { class: ['n-count', 'n-grey', 'n-ignore'][i], textContent: t })))),
      ...list.map((x) => h('label', { class: `pda-row st-${pdaState(x)}` }, h('span', { textContent: notionLabel(x) }),
        h('select', { onchange: (ev) => { pdaOver[x.id] = ev.target.value; savePda(); renderPda(); } },
          ...Object.entries(PDA_STATES).map(([v, t]) => h('option', { value: v, textContent: t, selected: pdaState(x) === v }))))));
  }).filter(Boolean));
}
const pdaOpen = new Set();
// Seuils de cote modifiés (ou passage en nombre de fautes) : les copies déjà analysées sont recotées tout de suite.
function applyCoteSettings() {
  const count = $('pda-cote-mode').value === 'count';
  document.querySelectorAll('#pda-cotes .cote-unit').forEach((u) => { u.textContent = count ? L('fautes', 'errors') : '%'; });
  const sc = pdaScoring();
  if (sc) for (const r of state.results) if (r.kind === 'lang' && r.pda) { r.pda.limits = sc.limits; r.pda.mode = sc.mode; }
  savePrefs(); renderPda(); renderResults();
}
function savePda() { try { localStorage.setItem('ce.pda', JSON.stringify(pdaOver)); } catch { /* ignoré */ } }
const pdaScoring = () => (isPda() ? {
  year: Number($('pda-year').value), once: $('pda-once').value === '1',
  limits: [...document.querySelectorAll('#pda-cotes input')].map((i) => Number(String(i.value).replace(',', '.')) || 0),
  mode: $('pda-cote-mode').value, // « pct » : % de fautes ; « count » : nombre de fautes (selon la grille de l'école)
} : null);

function langScoring() {
  const num = (id) => Number(String($(id).value).replace(',', '.'));
  const total = num('lang-total'), per = num('lang-per'), max = num('lang-max');
  return total > 0 && per > 0 ? { total, per, max: max > 0 ? max : total } : null;
}

// Note de langue : total − (points par faute × nombre de fautes), plafonné au retrait maximum.
// Les fautes à la lecture incertaine sont montrées « à vérifier » mais ne comptent pas dans la note.
// Primaire : les fautes d'une notion en apprentissage sont grises (montrées, non comptées), et la cote vient du
// pourcentage de fautes comptées sur le nombre de mots ; une même faute répétée peut ne compter qu'une fois.
const counted = (errors) => errors.filter((e) => !e.doubtful && !e.grey);
const repeated = (r, errors) => {
  if (!r.pda?.once) return [];
  const seen = new Set();
  return counted(errors).filter((e) => { const k = `${e.text}→${e.correction}`.toLowerCase().trim(); if (seen.has(k)) return true; seen.add(k); return false; });
};
function langGrade(r) {
  if (r.pda) {
    const errors = r.pages.flatMap((p) => p.errors);
    const dup = repeated(r, errors);
    const count = counted(errors).length - dup.length;
    r.words = r.pages.some((p) => p.words == null) ? null : r.pages.reduce((a, p) => a + p.words, 0);
    r.pct = r.words ? (100 * count) / r.words : null;
    r.cote = r.pda.mode === 'count' ? cote(count, r.pda.limits) : r.pct == null ? null : cote(Math.round(r.pct * 10) / 10, r.pda.limits);
    r.grade = null; r.total = null; r.dup = dup;
    return count;
  }
  const count = r.pages.reduce((a, p) => a + counted(p.errors).length, 0);
  if (!r.scoring) { r.grade = null; r.total = null; return count; }
  r.total = r.scoring.total;
  r.grade = Math.max(0, r.scoring.total - Math.min(r.scoring.max, r.scoring.per * count));
  return count;
}

function categoryChips(errors) {
  const grey = errors.filter((e) => e.grey).length; // primaire : notions en apprentissage, à part
  return h('div', { class: 'chips' }, Object.entries(CATS).map(([k, c]) => {
    const n = errors.filter((e) => e.category === k && !e.grey).length;
    return n ? h('span', { class: `cat ${c.cls}`, textContent: `${c.label} ${n}` }) : null;
  }), grey ? h('span', { class: 'cat c-grey', textContent: `${L('En apprentissage', 'Being learned')} ${grey}` }) : null);
}

// Primaire : « 214 mots · 7 fautes comptées · 3,3 % → B ».
const greyCount = (r) => r.pages.reduce((a, p) => a + p.errors.filter((e) => e.grey).length, 0);
const pdaLine = (r, n) => `${!r.words ? L('mots non comptés', 'words not counted') : plural(r.words, 'mot', 'mots', 'word', 'words')} · ${plural(n, 'faute retenue', 'fautes retenues', 'error counted', 'errors counted')}${r.pct == null ? '' : ` · ${pctText(fmt(Math.round(r.pct * 10) / 10))}`}`;

// ---------- Orthopédagogie : fiche du scripteur ----------
// Sous-types renvoyés par l'analyse en orthopédagogie (voir ORTHO_TYPES dans le serveur).
const SUBTYPES = {
  phonologique: 'Phonologique (son modifié)', morphologique: 'Morphologique (lettre muette, famille de mots)',
  visuo_orthographique: 'Visuo-orthographique (choix des lettres)', homophone_lexical: 'Homophones lexicaux',
  segmentation: 'Segmentation (mots soudés ou coupés)', majuscule_signes: 'Majuscules et signes',
  homophone_grammatical: 'Homophones grammaticaux', accord_gn: 'Accord dans le GN', accord_attribut: 'Accord de l’attribut',
  accord_sv_simple: 'Accord sujet-verbe simple', accord_sv_complexe: 'Accord sujet-verbe complexe (inversé, éloigné, écran)',
  pp_etre: 'Participe passé avec être', pp_avoir: 'Participe passé avec avoir', pp_seul: 'Participe passé sans auxiliaire',
  morphologie_verbale: 'Morphologie verbale (conjugaison)', homophone_verbal: 'Homophones verbaux (-é, -er, -ait)',
  delimitation: 'Délimitation des phrases', virgule_detachement: 'Virgule de détachement (complément en tête)', virgule: 'Autre virgule',
  ponctuation_autre: 'Autre ponctuation', structure_phrase: 'Structure de la phrase de base', subordination: 'Subordination',
  negation: 'Négation', pronom_preposition: 'Pronoms et prépositions', vocabulaire: 'Vocabulaire',
};
const SUB_CAT = { phonologique: 'orthographe', morphologique: 'orthographe', visuo_orthographique: 'orthographe', homophone_lexical: 'orthographe',
  segmentation: 'orthographe', majuscule_signes: 'orthographe', homophone_grammatical: 'orthographe', accord_gn: 'accord', accord_attribut: 'accord',
  accord_sv_simple: 'accord', accord_sv_complexe: 'accord', pp_etre: 'accord', pp_avoir: 'accord', pp_seul: 'accord', morphologie_verbale: 'conjugaison',
  homophone_verbal: 'conjugaison', delimitation: 'ponctuation', virgule_detachement: 'ponctuation', virgule: 'ponctuation', ponctuation_autre: 'ponctuation',
  structure_phrase: 'syntaxe', subordination: 'syntaxe', negation: 'syntaxe', pronom_preposition: 'syntaxe', vocabulaire: 'vocabulaire' };
// Codes du ministère (S, P, U, G, V) et étiquettes courtes, comme sur les copies (« G-GN », « U-phono »).
const SUB_CODE = { phonologique: 'U-phono', morphologique: 'U-morpho', visuo_orthographique: 'U-visuo', homophone_lexical: 'U-homo', segmentation: 'U-segm',
  majuscule_signes: 'U-maj', homophone_grammatical: 'G-homo', accord_gn: 'G-GN', accord_attribut: 'G-attr', accord_sv_simple: 'G-SV', accord_sv_complexe: 'G-SV+',
  pp_etre: 'G-PP être', pp_avoir: 'G-PP avoir', pp_seul: 'G-PP seul', morphologie_verbale: 'G-conj', homophone_verbal: 'G-é/er', delimitation: 'P-délim',
  virgule_detachement: 'P-vir CP', virgule: 'P-vir', ponctuation_autre: 'P-autre', structure_phrase: 'S-P', subordination: 'S-sub', negation: 'S-nég',
  pronom_preposition: 'S-pron', vocabulaire: 'V' };
const CAT_CODE = { orthographe: 'U', accord: 'G', conjugaison: 'G', ponctuation: 'P', syntaxe: 'S', vocabulaire: 'V' };
const CODE_NAMES = { U: 'U · Orthographe d’usage', G: 'G · Orthographe grammaticale', P: 'P · Ponctuation', S: 'S · Syntaxe', V: 'V · Vocabulaire' };
const subLabel = (k) => `${SUB_CODE[k]} · ${SUBTYPES[k]}`;
// Conditions de rédaction (outils d'aide) : notées dans le profil et prises en compte dans la comparaison.
const CONDITIONS = ['Sans aide', 'WordQ', 'Lexibar', 'Antidote', 'Synthèse vocale', 'Dictée vocale'];
function conditionChips(r, onChange) {
  const on = new Set(r.conditions || []);
  return h('div', { class: 'cond-chips', role: 'group', 'aria-label': 'Conditions de rédaction' }, h('span', { class: 'muted small', textContent: 'Conditions de rédaction :' }),
    ...CONDITIONS.map((c) => h('button', { type: 'button', class: 'cond', 'aria-pressed': String(on.has(c)), textContent: c, onclick: () => {
      if (on.has(c)) on.delete(c); else { on.add(c); if (c === 'Sans aide') CONDITIONS.slice(1).forEach((x) => on.delete(x)); else on.delete('Sans aide'); }
      r.conditions = CONDITIONS.filter((x) => on.has(x)); onChange?.(); renderResults();
    } })));
}
// Indices calculés sur la transcription (indicatifs) : phrases selon la ponctuation de l'élève, longueur moyenne,
// diversité du vocabulaire, subordonnants. Un élève qui fait peu d'erreurs avec des phrases très courtes évite peut-être la difficulté.
function textIndices(r) {
  const text = r.pages.map((p) => p.text || '').join('\n').trim();
  if (!text) return null;
  const tokens = (text.toLowerCase().match(/[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*/gu) || []);
  if (tokens.length < 20) return null;
  const sentences = text.split(/[.!?…]+(?:\s|$)/u).filter((x) => /\p{L}/u.test(x)).length || 1;
  const distinct = new Set(tokens).size;
  const subord = tokens.filter((w) => ['qui', 'que', 'qu', 'dont', 'où', 'quand', 'lorsque', 'lorsqu', 'puisque', 'puisqu', 'si'].includes(w)).length;
  return { words: tokens.length, sentences, avgLen: Math.round((10 * tokens.length) / sentences) / 10, distinct, diversity: Math.round((100 * distinct) / tokens.length), subord };
}

// Tâche choisie à l'arrivée dans l'onglet (« Que voulez-vous faire aujourd'hui ? »), retenue sur l'appareil.
let orthoIntent = '';
try { orthoIntent = localStorage.getItem('ce.orthoIntent') || ''; } catch { /* ignoré */ }
// Onglet Orthopédagogie : en français, au primaire et au secondaire (selon la Progression des apprentissages).
function orthoAvailable() { return lang !== 'en' && $('lang-level').value !== 'cegep'; }
function ficheAvailable() { return lang !== 'en' && $('lang-level').value === 'cegep'; }
const ficheOn = () => fiche && state.kind === 'lang';
const ficheVerify = () => ficheOn() && ficheMode === 'verifier';
// Texte de la colonne des résultats tant qu'elle est vide (selon l'onglet et, pour les fiches, le mode).
function emptyText() {
  $('empty-text').textContent = ficheOn() ? (ficheVerify() ? 'Les fiches vérifiées apparaîtront ici : chaque case juste ou à revoir, la bonne réponse et un commentaire.' : 'Chaque texte analysé donne ici sa fiche à remplir et votre corrigé.')
    : ortho ? 'Les textes analysés apparaîtront ici, avec les erreurs classées par type, puis le profil du scripteur.'
    : state.kind === 'lang' ? 'Les copies analysées apparaîtront ici, avec les fautes surlignées.'
    : 'Les copies corrigées apparaîtront ici, avec le détail des points par question.';
}
function isOrtho() { return ortho && state.kind === 'lang' && orthoAvailable() && isPda(); }
function renderOrtho() {
  const three = orthoAvailable() || ficheAvailable();
  $('kind-ortho').hidden = !orthoAvailable();
  $('kind-fiche').hidden = !ficheAvailable();
  $('fiche-modes').hidden = !ficheOn();
  document.querySelectorAll('#fiche-modes [data-fiche]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.fiche === ficheMode)));
  $('app').classList.toggle('fiche', ficheOn());
  $('app').classList.toggle('fiche-verif', ficheVerify());
  document.querySelector('.kind').classList.toggle('three', three);
  $('ortho-focus-field').hidden = !(ortho && state.kind === 'lang');
  $('pda-cote-field').hidden = ortho && state.kind === 'lang'; // l'orthopédagogue établit un profil, pas une cote
  const orth = ortho && state.kind === 'lang';
  const evo = orth && orthoIntent === 'evolution';
  $('evo-zones').hidden = !evo;
  $('app').classList.toggle('ortho-evo', evo); // les photos passent par les deux zones (texte précédent, nouveau texte)
  $('drop').hidden = evo;
  $('res-foot-ortho').hidden = !orth; $('res-foot-main').hidden = orth;
  $('app').classList.toggle('ortho', orth);
  arrangeOrtho(orth);
  orthoTitles();
}
// Les sections changent de place en orthopédagogie : ajout et réglages à gauche, tableau de bord et élèves à droite
// (sur téléphone : tableau de bord, ajout, élèves, réglages). Les déplacer garde leurs écouteurs.
function arrangeOrtho(on) {
  const cols = $('ortho-cols'), left = cols.querySelector('.left'), right = cols.querySelector('.right');
  const [s1, s2, s3] = ['.s1', '.s2', '.s3'].map((c) => $('app').querySelector(`section${c}`));
  if (on && s2.parentElement !== left) { left.append(s2, s1); right.append(s3); }
  if (!on && s2.parentElement === left) cols.after(s1, s2, s3);
  cols.hidden = !on;
}
const TASK_TITLES = { groupe: 'Ajouter les textes du groupe', eleve: 'Ajouter le texte de l’élève', evolution: 'Ajouter les deux textes', pi: 'Ajouter le texte de l’élève' };
let camLabel = null;
function orthoTitles() {
  if (!$('step3-title')) return;
  const orth = ortho && state.kind === 'lang';
  const cam = [...$('cam-open').childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
  if (cam) camLabel ??= cam.textContent;
  if (ficheOn()) {
    $('step1-title').textContent = 'Fiche d’autocorrection';
    $('step2-title').textContent = ficheVerify() ? 'Ajouter les fiches remplies (photos)' : 'Ajouter les textes des élèves';
    $('step3-title').textContent = ficheVerify() ? 'Fiches vérifiées' : 'Fiches d’autocorrection';
    if (cam) cam.textContent = ficheVerify() ? ' Prendre les fiches en photo' : ' Prendre les textes en photo';
    return;
  }
  $('step3-title').textContent = orth ? (orthoIntent === 'groupe' ? 'Élèves' : 'Textes analysés') : tr('Résultats');
  if (orth) { $('step1-title').textContent = 'Réglages de la séance'; $('step2-title').textContent = TASK_TITLES[orthoIntent] || 'Ajouter des textes'; }
  if (cam) { cam.textContent = orth ? (orthoIntent === 'groupe' ? ' Prendre les textes en photo' : ' Prendre le texte en photo') : camLabel; }
}
const profileErrors = (r) => r.pages.flatMap((p) => p.errors).filter((e) => !e.doubtful);
// La fiche reflète les erreurs validées : si l'orthopédagogue en retire ou en ajoute, la fiche est marquée à refaire.
const profileSig = (r) => JSON.stringify([profileErrors(r).map((e) => [e.text, e.correction, e.subtype || e.category, !!e.grey]), r.conditions || []]);
const codeOf = (e) => (e.subtype ? SUB_CODE[e.subtype] : CAT_CODE[e.category] || '');
// Erreurs récurrentes : comptées par le code (exactes), avec de vrais exemples tirés de la copie.
function recurrent(r) {
  const groups = new Map();
  for (const e of profileErrors(r)) {
    const k = e.subtype || `cat:${e.category}`;
    if (!groups.has(k)) groups.set(k, { code: codeOf(e), label: `${codeOf(e)} · ${e.subtype ? SUBTYPES[e.subtype] : CATS[e.category]?.label || '—'}`, cat: e.subtype ? SUB_CAT[e.subtype] : e.category, n: 0, grey: 0, ex: [] });
    const g = groups.get(k);
    g.n++; if (e.grey) g.grey++;
    const ex = `« ${e.text} » → « ${e.correction} »`;
    if (g.ex.length < 3 && !g.ex.includes(ex)) g.ex.push(ex);
  }
  return [...groups.values()].sort((a, b) => (b.n - b.grey) - (a.n - a.grey) || b.n - a.n);
}
// Effet de levier : les 2 (ou 3) types qui regroupent le plus d'erreurs, et la part du total qu'ils représentent.
function leverage(r) {
  const rec = recurrent(r).map((g) => ({ ...g, k: g.n - g.grey })).filter((g) => g.k > 0);
  const total = rec.reduce((a, g) => a + g.k, 0);
  // Seulement des types qui reviennent (au moins 2 erreurs) : avec une erreur de chaque, il n'y a pas de levier.
  const rep = rec.filter((g) => g.k >= 2);
  if (total < 4 || !rep.length) return '';
  const pick = rep.slice(0, rep[2] && rep[2].k >= 0.15 * total ? 3 : 2);
  const sum = pick.reduce((a, g) => a + g.k, 0);
  return `Travailler ${pick.map((g) => g.code).join(', ').replace(/, ([^,]*)$/, ' et $1')} toucherait ${sum} erreurs sur ${total} (${Math.round((100 * sum) / total)} %).`;
}
const whoLine = (r) => [r.name || copyLabel(r), r.group, r.exam].filter(Boolean).join(' · ');
const levelText = (r) => (r.pda?.year ? `${r.pda.year}${r.pda.year === 1 ? 're' : 'e'} ${r.level === 'primaire' ? 'année du primaire' : 'secondaire'}` : '');
const PROFILE_NOTE = 'Profil provisoire établi à partir des erreurs validées : à compléter par vos observations.';
const REC_HEAD = ['Type d’erreur', 'Nombre', 'Pour 100 mots', 'Exemples tirés du texte'];
// Contenu du profil, commun à l'écran, au texte copié et au document Word.
function profileSections(r) {
  const p = r.profile, rec = recurrent(r), ix = textIndices(r), lever = leverage(r);
  return [
    p.alert ? { title: 'À examiner en priorité', items: [p.alert], warn: true } : null,
    p.forces.length ? { title: 'Forces observées', items: p.forces } : null,
    { title: 'Erreurs récurrentes', head: REC_HEAD, table: rec.map((g) => [g.label, `${g.n - g.grey}${g.grey ? ` (+${g.grey} en apprentissage)` : ''}`, r.words ? fmt(Math.round((1000 * (g.n - g.grey)) / r.words) / 10) : '', g.ex.join(' ; ')]) },
    lever ? { title: 'Effet de levier', items: [lever] } : null,
    ix ? { title: 'Indices du texte (calculés, indicatifs)', lines: [['Phrases', `${ix.sentences}, selon la ponctuation de l’élève`], ['Longueur moyenne', `${fmt(ix.avgLen)} mots par phrase`],
      ['Mots différents', `${ix.distinct} sur ${ix.words} (${ix.diversity} %)`], ['Subordonnants', `${ix.subord} (qui, que, dont, où, quand, si…)`]] } : null,
    { title: 'Tendances', lines: [['Orthographe d’usage', p.usage], ['Orthographe grammaticale', p.grammar], ['Syntaxe et ponctuation', p.syntax], ['Organisation du texte', p.organisation]].filter(([, v]) => v) },
    p.tools ? { title: 'Outils d’aide', items: [p.tools] } : null,
    p.level ? { title: 'Palier provisoire (syntaxe et orthographe)', items: [`${p.level} / 5 — ${p.levelLabel}${p.levelWhy ? `. ${p.levelWhy}` : ''}`] } : null,
    p.targets.length ? { title: 'Cibles prioritaires', ordered: true, items: p.targets.map((t) => `${t.target}${t.why ? ` — ${t.why}` : ''}`) } : null,
    p.questions.length ? { title: 'Questions pour l’entretien métagraphique', items: p.questions.map((q) => (q.excerpt ? `À propos de « ${q.excerpt} » : ${q.question}` : q.question)) } : null,
    p.activities.length ? { title: 'Pistes d’intervention', items: p.activities } : null,
    p.adaptations.length ? { title: 'Mesures d’adaptation à envisager', items: p.adaptations } : null,
    p.pi ? { title: 'Bilan pour le plan d’intervention', items: [p.pi, ...(p.smart ? [`Objectif SMART suggéré : ${p.smart}`] : [])], pi: true } : null,
    ...progressSections(r),
  ].filter(Boolean).sort((a, b) => (orthoIntent === 'pi' ? (b.pi ? 1 : 0) - (a.pi ? 1 : 0) : 0));
}
const piText = (r) => [r.profile.pi, r.profile.smart ? `Objectif : ${r.profile.smart}` : ''].filter(Boolean).join('\n');
const profileHead = (r) => [levelText(r), r.words ? `${r.words} mots` : '', `${profileErrors(r).filter((e) => !e.grey).length} erreurs retenues`, r.conditions?.length ? `conditions : ${r.conditions.join(', ')}` : ''].filter(Boolean).join(' · ');
function profileText(r) {
  const out = [`PROFIL DU SCRIPTEUR (provisoire) — ${whoLine(r)}`, profileHead(r), ''];
  for (const sec of profileSections(r)) {
    out.push(sec.title.toUpperCase());
    if (sec.items) out.push(...sec.items.map((t, i) => (sec.ordered ? `${i + 1}. ${t}` : `- ${t}`)));
    if (sec.lines) out.push(...sec.lines.map(([k, v]) => `${k} : ${v}`));
    if (sec.table) out.push(...(sec.table.length ? sec.table.map((row) => `- ${row[0]} : ${row.slice(1).map((c, i) => (c ? `${sec.head[i + 1].toLowerCase()} ${c}` : '')).filter(Boolean).join(' ; ')}`) : ['- Aucune erreur retenue.']));
    out.push('');
  }
  out.push(PROFILE_NOTE);
  return out.join('\n');
}
function profileView(r) {
  return h('div', { class: 'prof-body' }, h('p', { class: 'muted small', style: 'margin:0', textContent: profileHead(r) }),
    ...profileSections(r).map((sec) => h('div', { class: `prof-sec${sec.warn ? ' warn' : ''}` }, h('h4', { textContent: sec.title }),
      sec.items ? h(sec.ordered ? 'ol' : 'ul', {}, sec.items.map((t) => h('li', { textContent: t }))) : null,
      sec.lines ? h('dl', {}, sec.lines.flatMap(([k, v]) => [h('dt', { textContent: k }), h('dd', { textContent: v })])) : null,
      sec.table ? (sec.table.length ? h('div', { class: 'prof-scroll' }, h('table', { class: `prof-table${sec.head.length === 3 ? ' cmp' : ''}` }, h('thead', {}, h('tr', {}, sec.head.map((t) => h('th', { textContent: t })))),
        h('tbody', {}, sec.table.map((row) => h('tr', {}, row.map((c, i) => h(i ? 'td' : 'th', { textContent: c }))))))) : h('p', { class: 'small', textContent: 'Aucune erreur retenue.' })) : null,
      sec.pi && r.profile?.pi ? h('button', { class: 'btn small', type: 'button', style: 'margin-top:.3rem', textContent: 'Copier le bilan', onclick: (ev) => copyFrom(ev.currentTarget, piText(r)) }) : null)),
    h('p', { class: 'faint small', style: 'margin:0', textContent: PROFILE_NOTE }));
}
// File d'attente : 3 fiches à la fois (une classe entière ne part pas d'un coup).
const profileQueue = [];
let profileActive = 0;
function queueProfile(r) {
  if (r.profileBusy || !r.ortho) return;
  r.profileBusy = true; r.profileErr = '';
  profileQueue.push(r); pumpProfiles(); renderResults();
}
function pumpProfiles() {
  while (profileActive < 3 && profileQueue.length) {
    const r = profileQueue.shift();
    profileActive++;
    const sig = profileSig(r);
    api('/api/profil', { method: 'POST', body: { level: r.level, year: r.pda?.year, words: r.words, text: r.pages.map((p) => p.text || '').join('\n\n'),
      focus: $('ortho-focus').value, conditions: r.conditions || [], indices: textIndices(r) || {}, errors: profileErrors(r).map(({ text, correction, category, subtype, explanation, grey }) => ({ text, correction, category, subtype, explanation, grey })) } })
      .then((p) => { r.profile = p; r.profileSig = sig; })
      .catch((e) => { r.profileErr = e.message || 'Le profil n’a pas pu être établi.'; })
      .finally(() => { r.profileBusy = false; profileActive--; renderResults(); pumpProfiles(); evoTick(); });
  }
}
// Type d'erreur modifiable en un clic dans la copie annotée (orthopédagogie). Changer de type peut changer la catégorie
// (ex. une « orthographe » qui est en fait un accord dans le GN) : le surlignage suit.
function subtypeSelect(r, e) {
  const sel = h('select', { class: 'sub-pick', title: 'Type d’erreur', onclick: (ev) => ev.stopPropagation(), onchange: (ev) => {
    const v = ev.target.value;
    if (v) { e.subtype = v; e.category = SUB_CAT[v]; } else delete e.subtype;
    state.exported = false; renderViewer(e); renderResults();
  } }, h('option', { value: '', textContent: `${CAT_CODE[e.category] || ''} · ${CATS[e.category]?.label || ''} (type à préciser)` }),
  ...Object.entries(CODE_NAMES).map(([c, name]) => h('optgroup', { label: name }, Object.keys(SUBTYPES).filter((k) => SUB_CODE[k].startsWith(c)).map((k) => h('option', { value: k, textContent: subLabel(k), selected: e.subtype === k })))));
  return sel;
}
function orthoConditions() { return CONDITIONS.filter((c) => document.querySelector(`#ortho-conds [data-cond="${c}"]`)?.getAttribute('aria-pressed') === 'true'); }
function profileBlock(r) {
  if (r.profileBusy) return h('p', { class: 'muted small prof-wait', textContent: 'Profil du scripteur en préparation…' });
  if (!r.profile) {
    // Établi à la demande : l'orthopédagogue relit d'abord les erreurs (fausses fautes retirées, oublis ajoutés).
    return h('div', { class: 'prof-cta' }, r.profileErr ? h('p', { class: 'small', style: 'margin:0;color:var(--danger,#b91c1c)', textContent: r.profileErr }) : null,
      conditionChips(r),
      h('button', { class: 'btn primary', type: 'button', disabled: !!r.rereading, textContent: r.rereading ? 'Relecture en cours…' : orthoIntent === 'pi' ? 'Établir le profil et le bilan pour le PI' : 'Établir le profil du scripteur', onclick: () => queueProfile(r) }),
      h('span', { class: 'muted small', textContent: 'Relisez d’abord les erreurs dans la copie annotée : le profil part des erreurs que vous avez validées. Gratuit.' }));
  }
  const stale = r.profileSig !== profileSig(r);
  const first = r.profile.targets[0]?.target;
  return h('details', { class: 'profile', open: !!r.profileOpen, ontoggle: (ev) => { r.profileOpen = ev.target.open; } },
    h('summary', {}, h('b', { textContent: 'Profil du scripteur' }), h('span', { class: 'muted small', textContent: ` · ${[r.profile.level ? `palier ${r.profile.level}/5` : '', first ? `cible : ${first}` : '', r.progress ? 'évolution suivie' : ''].filter(Boolean).join(' · ')}` })),
    stale ? h('div', { class: 'prof-stale small' }, 'Vous avez modifié les erreurs depuis ce profil. ',
      h('button', { class: 'btn small', type: 'button', textContent: 'Refaire le profil', onclick: () => queueProfile(r) })) : null,
    conditionChips(r),
    profileView(r),
    r.progressBusy ? h('p', { class: 'muted small prof-wait', textContent: 'Comparaison en cours…' }) : null,
    r.progressErr ? h('p', { class: 'small', style: 'margin:.3rem 0 0;color:var(--danger,#b91c1c)', textContent: r.progressErr }) : null,
    h('div', { class: 'prof-actions' },
      h('button', { class: 'btn small primary', type: 'button', textContent: 'Copier le profil', onclick: (ev) => copyFrom(ev.currentTarget, profileText(r)) }),
      h('button', { class: 'btn small', type: 'button', textContent: 'Word', title: 'Télécharger ce profil en Word', onclick: () => downloadFiches([r]) }),
      h('button', { class: 'btn small', type: 'button', disabled: !!r.progressBusy, textContent: r.progress ? 'Refaire la comparaison' : 'Suivre l’évolution', onclick: () => openProgress(r) }),
      stale ? null : h('button', { class: 'btn small ghost', type: 'button', textContent: 'Refaire', onclick: () => queueProfile(r) })));
}

// ---------- Progression : comparer avec une évaluation précédente du même élève ----------
// Deux sources : un autre texte de l'élève analysé dans cette séance (comparaison chiffrée, par 100 mots), ou un document
// de l'orthopédagogue (ancienne fiche, rapport, profil) en Word, PDF ou texte collé, lu dans le navigateur.
const per100 = (n, words) => (words ? `${fmt(Math.round((1000 * n) / words) / 10)} / 100 mots` : '');
function progressSections(r) {
  const g = r.progress;
  if (!g) return [];
  const rows = g.table?.map(([label, a, b]) => [label, a, b]) || [];
  return [
    { title: `Évolution depuis : ${g.from}`, items: [g.summary, ...(g.caution ? [`Prudence : ${g.caution}`] : [])].filter(Boolean) },
    rows.length ? { title: 'Avant / maintenant', head: ['Type d’erreur', 'Avant', 'Maintenant'], table: rows } : null,
    g.progress.length ? { title: 'Progrès', items: g.progress } : null,
    g.persistent.length ? { title: 'Difficultés persistantes', items: g.persistent } : null,
    g.fresh.length ? { title: 'Nouvelles difficultés', items: g.fresh } : null,
    g.targets.length ? { title: 'Cibles ajustées', ordered: true, items: g.targets.map((t) => `${t.target}${t.why ? ` — ${t.why}` : ''}`) } : null,
  ].filter(Boolean);
}
// Tableau chiffré entre deux copies de la séance : nombre d'erreurs par type, et taux par 100 mots quand on les connaît.
function compareTable(prev, cur) {
  const a = recurrent(prev), b = recurrent(cur);
  const labels = [...new Set([...b, ...a].map((x) => x.label))];
  const cell = (list, r, label) => { const g = list.find((x) => x.label === label); const n = g ? g.n - g.grey : 0; return `${n}${per100(n, r.words) ? ` (${per100(n, r.words)})` : ''}`; };
  return [['Type d’erreur', 'Avant', 'Maintenant'], ...labels.map((l) => [l, cell(a, prev, l), cell(b, cur, l)])];
}
let progressFor = null;
function openProgress(r) {
  progressFor = r;
  const others = state.results.filter((x) => x !== r && x.ortho);
  $('progress-title').textContent = `Suivre l’évolution — ${r.name || copyLabel(r)}`;
  $('progress-copy').replaceChildren(h('option', { value: '', textContent: others.length ? '— Choisir un autre texte de cet élève —' : '(aucun autre texte analysé dans cette séance)' }),
    ...others.map((x) => h('option', { value: x.id, textContent: whoLine(x) })));
  $('progress-copy').disabled = !others.length;
  $('progress-text').value = ''; $('progress-file').value = ''; $('progress-file-name').textContent = '';
  $('progress-err').textContent = '';
  $('progression').hidden = false;
}
async function pdfToText(file) {
  const pdfjs = await loadPdfJs();
  const pdf = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  const out = [];
  for (let i = 1; i <= Math.min(pdf.numPages, 20); i++) {
    const c = await (await pdf.getPage(i)).getTextContent();
    out.push(c.items.map((it) => it.str + (it.hasEOL ? '\n' : ' ')).join(''));
  }
  return out.join('\n').replace(/[ \t]+\n/g, '\n').trim();
}
$('progress-file').addEventListener('change', async () => {
  const f = $('progress-file').files[0];
  if (!f) return;
  $('progress-file-name').textContent = `Lecture de ${f.name}…`;
  try {
    const text = /\.docx$/i.test(f.name) ? await docxToText(f) : /\.pdf$/i.test(f.name) ? await pdfToText(f) : await f.text();
    if (!text.trim()) throw new Error('Aucun texte trouvé dans ce fichier (PDF numérisé ?). Copiez-collez plutôt le texte, ou analysez l’ancien texte dans la séance.');
    $('progress-text').value = text.slice(0, 12000);
    $('progress-file-name').textContent = `${f.name} : texte importé (vous pouvez le relire et retirer les renseignements personnels).`;
  } catch (e) { $('progress-file-name').textContent = ''; $('progress-err').textContent = e.message; }
});
$('progress-close').addEventListener('click', () => { $('progression').hidden = true; });
function runProgress(r, prevRes, docText, docName) {
  // Le nom de l'élève, s'il est connu, est retiré du document avant l'envoi.
  let doc = String(docText || '').trim();
  for (const part of String(r.name || '').split(/\s+/).filter((w) => w.length > 1)) doc = doc.replace(new RegExp(part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), 'l’élève');
  const errs = (x) => profileErrors(x).map(({ text, correction, category, subtype, grey }) => ({ text, correction, category, subtype, grey }));
  const from = prevRes ? `${prevRes.exam || 'texte précédent'}${prevRes.exam ? '' : ` (${copyLabel(prevRes)})`}` : (docName || 'évaluation précédente');
  const table = prevRes ? compareTable(prevRes, r).slice(1) : null;
  r.progressBusy = true; r.progressErr = ''; r.profileOpen = true; renderResults();
  api('/api/progression', { method: 'POST', body: {
    level: r.level, year: r.pda?.year,
    current: { words: r.words, conditions: r.conditions || [], errors: errs(r), profile: { usage: r.profile.usage, grammar: r.profile.grammar, syntax: r.profile.syntax, targets: r.profile.targets } },
    previous: prevRes ? { label: from, words: prevRes.words, conditions: prevRes.conditions || [], errors: errs(prevRes) } : { label: from, text: doc },
  } })
    .then((g) => { r.progress = { ...g, from, table, prevId: prevRes?.id || null }; })
    .catch((e) => { r.progressErr = e.message || 'La comparaison n’a pas pu être faite.'; })
    .finally(() => { r.progressBusy = false; renderResults(); });
}
$('progress-run').addEventListener('click', () => {
  const r = progressFor;
  if (!r) return;
  const prevRes = state.results.find((x) => x.id === $('progress-copy').value);
  const doc = $('progress-text').value.trim();
  if (!prevRes && !doc) { $('progress-err').textContent = 'Choisissez un autre texte de l’élève, ou importez une évaluation précédente.'; return; }
  $('progression').hidden = true;
  runProgress(r, prevRes, doc, $('progress-file').files[0]?.name);
});
// Document Word : une fiche par page, modifiable. Fabriqué dans le navigateur (voir docx.js).
function downloadFiches(list) {
  const blocks = [];
  list.forEach((r, i) => {
    if (i) blocks.push({ pagebreak: true });
    blocks.push({ title: 'Profil du scripteur' }, { p: whoLine(r), bold: true }, { p: `${profileHead(r)} · ${new Date().toLocaleDateString('fr-CA')}`, muted: true }, { p: PROFILE_NOTE, muted: true });
    for (const sec of profileSections(r)) {
      blocks.push({ h: sec.title });
      if (sec.items) blocks.push(...sec.items.map((t, i) => ({ bullet: t, ...(sec.ordered ? { mark: `${i + 1}.` } : {}) })));
      if (sec.lines) blocks.push(...sec.lines.map(([k, v]) => ({ bullet: `${k} : ${v}` })));
      if (sec.table) blocks.push(sec.table.length ? { table: [sec.head, ...sec.table], widths: sec.head.length === 4 ? [3000, 1100, 1300, 4680] : [3600, 3240, 3240] } : { p: 'Aucune erreur retenue.' });
    }
    blocks.push({ h: 'Mes observations' }, { p: ' ' });
  });
  const url = URL.createObjectURL(buildDocx(blocks));
  const base = list.length === 1 ? (list[0].name || copyLabel(list[0])) : [$('exam').value, $('group').value].filter(Boolean).join('_') || 'classe';
  const a = h('a', { href: url, download: `profils-scripteur_${base.replace(/[^\p{L}\p{N}_-]+/gu, '-')}_${new Date().toISOString().slice(0, 10)}.docx` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  state.exported = true;
}

// ---------- Orthopédagogie : accueil (« Que voulez-vous faire ? ») et tableau de bord ----------
// Tout est calculé ici, à partir des erreurs validées : pas d'appel à l'IA, rien n'est conservé.
const INTENTS = {
  groupe: { title: 'Dresser le profil d’un groupe', sub: 'Déposez les textes du groupe : vue d’ensemble U, G, P, S, V, sous-groupes de besoins, un profil par élève.',
    steps: ['Choisissez l’année des élèves, ce que vous voulez observer et les conditions de rédaction.', 'Déposez les textes du groupe (photos, PDF, Word), puis « Analyser ».', 'Relisez les erreurs, puis « Établir les profils » : le tableau du groupe et les sous-groupes de besoins se remplissent.'] },
  eleve: { title: 'Établir le profil d’un élève', sub: 'Un texte de l’élève : erreurs classées par type, forces, cibles, questions d’entretien métagraphique.',
    steps: ['Choisissez l’année de l’élève et ses conditions de rédaction.', 'Déposez son texte, puis « Analyser ».', 'Relisez les erreurs dans la copie annotée, puis « Établir le profil du scripteur ».'] },
  evolution: { title: 'Suivre l’évolution d’un élève', sub: 'Un texte récent et un texte (ou votre fiche) d’avant : ce qui progresse, ce qui persiste, les cibles à ajuster.',
    steps: ['Choisissez l’année de l’élève et ses conditions de rédaction.', 'Déposez son texte précédent (ou importez votre ancienne fiche) et son nouveau texte, puis « Analyser et suivre l’évolution ».', 'Le profil et l’évolution s’établissent après la relecture : avant / maintenant pour 100 mots, progrès, cibles ajustées.'] },
  pi: { title: 'Préparer un bilan pour le PI', sub: 'Le profil de l’élève et un paragraphe prêt à copier dans le plan d’intervention, avec un objectif SMART suggéré.',
    steps: ['Choisissez l’année de l’élève et ses conditions de rédaction.', 'Déposez son texte, puis « Analyser ».', 'Relisez les erreurs, puis « Établir le profil et le bilan » : « Copier le bilan » le met dans votre presse-papiers.'] },
};
// À l'ouverture de l'application, l'onglet part du menu « Que voulez-vous faire aujourd'hui ? » ; la dernière tâche y reste mise en évidence.
let showIntents = true;
function setIntent(k) {
  if (orthoIntent !== k) $('done-msg').hidden = true; // le message parlait de l'autre tâche
  orthoIntent = k; showIntents = false; foldOpen = { s1: false, s2: k === 'evolution' };
  try { localStorage.setItem('ce.orthoIntent', k); } catch { /* ignoré */ }
  renderOrtho(); renderSummary(); renderDash();
}
const CODE_PISTES = { 'G-GN': 'justification orale des accords (flèches d’accord, donneur et receveur)', 'G-attr': 'justification orale des accords (flèches d’accord)',
  'G-SV': 'repérage du sujet et du donneur d’accord', 'G-SV+': 'repérage du sujet éloigné ou inversé (encadrer « c’est… qui »)', 'G-PP être': 'justification des accords du participe passé',
  'G-PP avoir': 'justification des accords du participe passé', 'G-PP seul': 'justification des accords du participe passé', 'G-homo': 'remplacement par un mot témoin (avait / a, était / est)',
  'G-é/er': 'remplacement par un mot témoin (vendre / vendu)', 'G-conj': 'analyse du radical et de la terminaison', 'P-délim': 'lecture du texte à voix haute pour placer la ponctuation',
  'P-vir CP': 'repérer le complément de phrase placé en tête', 'P-vir': 'lecture à voix haute pour les pauses', 'U-phono': 'conscience phonologique (segmentation en syllabes et en sons)',
  'U-morpho': 'familles de mots et morphèmes', 'U-visuo': 'chantier orthographique et mémorisation des mots', 'U-homo': 'sens des homophones en contexte', 'U-segm': 'phrase dictée du jour',
  'S-P': 'combinaison de phrases et phrase de base', 'S-sub': 'combinaison de phrases (subordonnées)', 'S-nég': 'manipulation de la négation', V: 'banque de mots et synonymes' };
const CRITS = ['U', 'G', 'P', 'S', 'V'];
const CRIT_NAMES = { U: 'orthographe d’usage', G: 'orthographe grammaticale', P: 'ponctuation', S: 'syntaxe', V: 'vocabulaire' };
const HEAT = ['#cde2fb', '#9ec5f4', '#6da7ec', '#3987e5', '#256abf', '#184f95'];
const heat = (v) => (v > 0 ? HEAT[Math.min(5, Math.floor(v / 1.4))] : null);
function dashRow(r) {
  const errs = profileErrors(r).filter((e) => !e.grey);
  const by = Object.fromEntries(CRITS.map((c) => [c, errs.filter((e) => codeOf(e)[0] === c).length]));
  const top = recurrent(r).find((g) => g.n - g.grey > 0);
  // Évolution : avec un autre texte de la séance, total pour 100 mots avant et maintenant.
  let trend = r.progress ? 'suivie' : '';
  if (r.progress?.prevId) {
    const prev = state.results.find((x) => x.id === r.progress.prevId);
    const rate = (x) => (x?.words ? (100 * profileErrors(x).filter((e) => !e.grey).length) / x.words : null);
    const a = rate(prev), b = rate(r);
    if (a != null && b != null) trend = b < a * 0.9 ? '↗ moins d’erreurs' : b > a * 1.1 ? '↘ plus d’erreurs' : '= stable';
  }
  return { r, by, total: errs.length, top, trend };
}
function openStudent(r) {
  state.open.add(r.id); r.profileOpen = !!r.profile; renderResults();
  setTimeout(() => document.querySelector(`.card[data-id="${r.id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 30);
}
function intentsView() {
  const k = orthoIntent;
  // Tâche choisie, rien d'analysé : seulement sa marche à suivre (« Changer de tâche » est dans la barre du haut).
  if (k && !showIntents) return h('div', { class: 'dash-next' }, h('b', {}, icone(k), `${INTENTS[k].title} : la marche à suivre`), h('ol', {}, INTENTS[k].steps.map((t) => h('li', { textContent: t }))));
  return h('div', { class: 'dash-hello' },
    h('h3', { textContent: 'Que voulez-vous faire aujourd’hui ?' }),
    h('p', { class: 'muted small', textContent: 'Choisissez une tâche : l’onglet se règle pour vous. Vous pourrez toujours faire le reste ensuite.' }),
    h('div', { class: 'intents' }, Object.entries(INTENTS).map(([id, it]) => h('button', { type: 'button', class: `intent${k === id ? ' on' : ''}`, 'aria-pressed': String(k === id), onclick: () => setIntent(id) },
      h('span', { class: 'ico' }, icone(id)), h('span', {}, h('b', { textContent: it.title }), h('span', { textContent: it.sub }))))),
    k ? h('div', { class: 'dash-next' }, h('b', {}, icone(k), `${INTENTS[k].title} : la marche à suivre`), h('ol', {}, INTENTS[k].steps.map((t) => h('li', { textContent: t })))) : null);
}
function renderDash() {
  const el = $('ortho-dash');
  const orth = ortho && state.kind === 'lang';
  const mine = state.results.filter((r) => r.ortho);
  $('ortho-students').hidden = true; // le titre de la section le dit déjà
  $('app').querySelector('section.s3').hidden = orth && !mine.length; // rien à lister avant le premier texte
  if (!orth) return;
  renderBar(mine);
  renderFolds(mine);
  if (mine.length && mine.every((r) => r.evo === 'prev' || r.profile)) $('done-msg').hidden = true; // tout est établi : le rappel ne sert plus
  // Suivre l'évolution : un élève, deux textes. Pas de vue de groupe : le suivi pas à pas et l'avant / maintenant.
  const curEvo = orthoIntent === 'evolution' && !showIntents ? mine.filter((r) => r.evo === 'new').sort((a, b) => (b.evoBatch || 0) - (a.evoBatch || 0))[0] : null;
  // Nouveau suivi lancé : on n'affiche pas le précédent, terminé, pendant l'analyse des nouveaux textes.
  if (orthoIntent === 'evolution' && !showIntents && state.running && curEvo?.evoBatch !== state.evoBatch) {
    el.replaceChildren(h('div', { class: 'dash-card' }, h('h4', { textContent: 'Suivi en cours' }),
      h('ol', { class: 'evo-steps' }, ['Analyse des textes', 'Relecture des textes (gratuite)', 'Profil du nouveau texte', 'Comparaison'].map((t, i) =>
        h('li', { class: `evo-step ${i ? 'wait' : 'run'}` }, h('span', { class: 'dot', textContent: i ? '·' : '…' }), h('span', { textContent: t })))),
      h('p', { class: 'muted small', style: 'margin:.4rem 0 0', textContent: 'Tout s’enchaîne seul, en 1 à 3 minutes environ. Gardez l’écran allumé et restez sur cette page.' })));
    return;
  }
  if (curEvo) {
    el.replaceChildren(evoView(curEvo, mine.find((r) => r.evo === 'prev' && r.evoBatch === curEvo.evoBatch) || null));
    return;
  }
  if (orthoIntent === 'pi' && !showIntents && mine.some((r) => r.evo !== 'prev')) { el.replaceChildren(piView(mine.filter((r) => r.evo !== 'prev'))); return; }
  if (!mine.length || showIntents) {
    el.replaceChildren(intentsView());
    return;
  }
  const previous = mine.filter((r) => r.evo === 'prev').length;
  const group = mine.filter((r) => r.evo !== 'prev'); // un texte précédent (suivi de l'évolution) n'est pas un élève de plus
  const rows = [...group].sort((a, b) => (a.no ?? 0) - (b.no ?? 0)).map(dashRow);
  const done = group.filter((r) => r.profile).length;
  const rates = rows.filter((x) => x.r.words).map((x) => (100 * x.total) / x.r.words).sort((a, b) => a - b);
  const median = rates.length ? (rates.length % 2 ? rates[(rates.length - 1) / 2] : (rates[rates.length / 2 - 1] + rates[rates.length / 2]) / 2) : null;
  const alerts = group.filter((r) => r.profile?.alert);
  const year = levelText(mine[0]);
  const tile = (big, small, warn) => h('div', { class: `kpi${warn ? ' warn' : ''}` }, h('b', { textContent: big }), h('span', { textContent: small }));
  // Vue d'ensemble : U, G, P, S, V pour 100 mots (case plus foncée = plus d'erreurs).
  const cell = (x, c) => {
    const n = x.by[c], v = x.r.words ? (100 * n) / x.r.words : null, bg = v != null ? heat(v) : null;
    const dark = bg && HEAT.indexOf(bg) >= 3;
    return h('td', { class: 'hcell' }, h('div', { class: dark ? 'dark' : '', style: `background:${bg || '#f3f4f8'}`,
      title: `${x.r.name || copyLabel(x.r)} · ${c} (${CRIT_NAMES[c]}) : ${n} erreur${n > 1 ? 's' : ''}${x.r.words ? ` sur ${x.r.words} mots` : ''}`,
      textContent: n ? (v != null ? fmt(Math.round(v * 10) / 10) : String(n)) : '—' }));
  };
  const table = h('div', { class: 'dash-scroll' }, h('table', { class: 'ov' },
    h('thead', {}, h('tr', {}, h('th', { textContent: 'Élève' }), ...CRITS.map((c) => h('th', { class: 'c', title: CRIT_NAMES[c], textContent: c })),
      h('th', { textContent: 'Palier' }), h('th', { class: 'hide-m', textContent: 'Type le plus fréquent' }), h('th', { class: 'hide-m', textContent: 'Conditions' }), h('th', { class: 'hide-m', textContent: 'Évolution' }))),
    h('tbody', {}, rows.map((x) => h('tr', { onclick: () => openStudent(x.r), title: 'Ouvrir le profil, la copie annotée et l’évolution' },
      h('td', { class: 'nm' }, h('b', { textContent: x.r.name || `Copie ${x.r.no ?? ''}` }), h('small', { textContent: x.top ? x.top.label : 'aucune erreur' })),
      ...CRITS.map((c) => cell(x, c)),
      h('td', { class: 'pal' }, x.r.profile?.level ? `${x.r.profile.level}/5` : h('button', { class: 'todo', type: 'button', disabled: !!x.r.rereading || !!x.r.profileBusy, textContent: x.r.profileBusy ? '…' : 'Établir',
        onclick: (ev) => { ev.stopPropagation(); queueProfile(x.r); } })),
      h('td', { class: 'hide-m tgt' }, x.top ? h('span', {}, h('span', { class: 'code', textContent: x.top.code }), ` ${x.top.label.split(' · ')[1] || ''}`) : '—',
        x.r.profile?.alert ? h('span', { class: 'warn-txt', textContent: ' ⚠︎ à examiner' }) : null),
      h('td', { class: 'hide-m small', textContent: x.r.conditions?.join(', ') || '—' }),
      h('td', { class: `hide-m small${x.trend.startsWith('↗') ? ' up' : ''}`, textContent: x.trend || '—' }))))));
  const legend = h('div', { class: 'legend' }, h('span', { textContent: 'Erreurs pour 100 mots : 0' }), h('span', { class: 'ramp' }, HEAT.map((c) => h('i', { style: `background:${c}` }))),
    h('span', { textContent: '7 et +' }), h('span', { class: 'badge', textContent: 'U usage · G grammaire · P ponctuation · S syntaxe · V vocabulaire' }));
  // Sous-groupes de besoins : élèves dont le type d'erreur le plus fréquent (au moins 2 erreurs) est le même.
  const groups = new Map();
  for (const x of rows) {
    if (!x.top || x.top.n - x.top.grey < 2) continue;
    if (!groups.has(x.top.code)) groups.set(x.top.code, { label: x.top.label, list: [] });
    groups.get(x.top.code).list.push(x.r);
  }
  const chip = (r) => h('button', { type: 'button', class: 'who', textContent: r.name || `Copie ${r.no ?? ''}`, onclick: () => openStudent(r) });
  const subgroups = [
    ...(alerts.length ? [h('div', { class: 'grp warn' }, h('div', { class: 't' }, h('span', { textContent: '⚠︎ À examiner en priorité' }), h('em', { textContent: pl(alerts.length, 'élève', 'élèves') })),
      h('div', { class: 'whos' }, alerts.map(chip)), h('div', { class: 'act', textContent: alerts.map((r) => r.profile.alert).join(' ') }))] : []),
    ...[...groups.entries()].sort((a, b) => b[1].list.length - a[1].list.length).map(([code, g]) => h('div', { class: 'grp' },
      h('div', { class: 't' }, h('span', {}, h('span', { class: 'code', textContent: code }), ` ${g.label.split(' · ')[1] || ''}`), h('em', { textContent: pl(g.list.length, 'élève', 'élèves') })),
      h('div', { class: 'whos' }, g.list.map(chip)), CODE_PISTES[code] ? h('div', { class: 'act', textContent: `Piste : ${CODE_PISTES[code]}.` }) : null)),
  ];
  // Types d'erreurs les plus fréquents du groupe (une seule série : une seule couleur).
  const tally = new Map();
  for (const r of group) for (const g of recurrent(r)) { const k = g.n - g.grey; if (k) tally.set(g.label, (tally.get(g.label) || 0) + k); }
  const bars = [...tally.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
  const max = Math.max(1, ...bars.map(([, n]) => n));
  const barsEl = bars.length ? h('div', { class: 'bars' }, bars.map(([label, n]) => h('div', { class: 'brow', title: `${label} : ${n} erreur${n > 1 ? 's' : ''}` },
    h('span', { class: 'lab' }, h('span', { class: 'code', textContent: label.split(' · ')[0] }), ` ${label.split(' · ')[1] || ''}`),
    h('div', { class: 'track' }, h('div', { class: 'fill', style: `width:${(100 * n) / max}%` }), h('span', { class: 'val', style: `left:${(100 * n) / max}%`, textContent: String(n) }))))) : h('p', { class: 'muted small', textContent: 'Aucune erreur retenue.' });
  el.replaceChildren(...[
    h('div', { class: 'dash-head' }, h('div', {}, h('h3', { textContent: `Vue d’ensemble${year ? ` · ${year.replace(/^(\d+\w+) /, '$1 ')}` : ''}` }),
      h('p', { class: 'muted small', textContent: `${pl(group.length, 'élève', 'élèves')}${previous ? ` (+ ${pl(previous, 'texte précédent', 'textes précédents')}, pour l’évolution)` : ''}${$('ortho-focus').value.trim() ? ` · observer : ${$('ortho-focus').value.trim()}` : ''} · aucun texte conservé` })),
      h('div', { class: 'dash-btns' }, h('button', { class: 'btn small', type: 'button', textContent: 'Suivre l’évolution d’un élève', onclick: () => setIntent('evolution') }))),
    h('div', { class: 'kpis' }, tile(String(group.length), pl(group.length, 'élève', 'élèves').replace(/^\d+ /, '')), tile(`${done} / ${group.length}`, 'profils établis'),
      tile(median != null ? fmt(Math.round(median * 10) / 10) : '—', 'erreurs pour 100 mots (médiane)'), tile(String(alerts.length), alerts.length > 1 ? 'élèves à examiner en priorité' : 'élève à examiner en priorité', alerts.length > 0)),
    h('div', { class: 'dash-card' }, h('h4', { textContent: 'Vue d’ensemble du groupe' }), table, legend, h('p', { class: 'muted small', style: 'margin:.4rem 0 0', textContent: 'Touchez un élève pour ouvrir son profil, sa copie annotée et son évolution.' })),
    group.length > 1 ? h('div', { class: 'dash-two' },
      h('div', { class: 'dash-card' }, h('h4', { textContent: 'Sous-groupes de besoins suggérés' }), subgroups.length ? subgroups : h('p', { class: 'muted small', textContent: 'Pas encore de type d’erreur commun à plusieurs élèves (au moins 2 erreurs chacun).' })),
      h('div', { class: 'dash-card' }, h('h4', { textContent: 'Types d’erreurs les plus fréquents du groupe' }), barsEl, h('p', { class: 'muted small', style: 'margin:.4rem 0 0', textContent: 'Nombre d’erreurs, tous les textes de la séance.' }))) : null].filter(Boolean));
}


// Vue « Suivre l'évolution » : les étapes en direct, l'avant / maintenant (calculé dès l'analyse), puis la comparaison.
function evoView(cur, prev) {
  const who = (r) => r.name || `Copie ${r.no ?? ''}`;
  const rr = cur.rereading || prev?.rereading;
  const state1 = (ok, run, err) => (ok ? 'ok' : run ? 'run' : err ? 'err' : 'wait');
  const sProfile = state1(cur.profile, cur.profileBusy, cur.profileErr);
  const sCompare = state1(cur.progress, cur.progressBusy, cur.progressErr);
  const step = (label, st, extra) => h('li', { class: `evo-step ${st}` }, h('span', { class: 'dot', textContent: { ok: '✓', run: '…', err: '!', wait: '·' }[st] }), h('span', {}, label, extra || null));
  const retry = (fn) => h('button', { class: 'btn small', type: 'button', style: 'margin-left:.5rem', textContent: 'Réessayer', onclick: fn });
  const docName = cur.evoDoc?.name;
  const steps = h('ol', { class: 'evo-steps' },
    step(`Analyse des textes${prev ? ` : ${who(prev)} (précédent) et ${who(cur)} (nouveau)` : ''}`, 'ok'),
    step('Relecture des textes (gratuite)', rr ? 'run' : 'ok'),
    step('Profil du nouveau texte', rr ? 'wait' : sProfile, sProfile === 'err' ? retry(() => { cur.profileErr = ''; queueProfile(cur); }) : null),
    step(`Comparaison avec ${prev ? 'le texte précédent' : docName ? `votre fiche « ${docName} »` : 'l’évaluation précédente'}`, cur.profile ? sCompare : 'wait',
      sCompare === 'err' ? retry(() => runProgress(cur, prev, prev ? '' : cur.evoDoc?.text, prev ? '' : docName)) : null));
  const busy = rr || cur.profileBusy || cur.progressBusy;
  // Avant / maintenant, par critère, pour 100 mots (seulement avec un texte précédent analysé).
  const rate = (r, c) => { if (!r?.words) return null; const errs = profileErrors(r).filter((e) => !e.grey && (!c || codeOf(e)[0] === c)); return (100 * errs.length) / r.words; };
  const fmtR = (v) => (v == null ? '—' : fmt(Math.round(v * 10) / 10));
  const trend = (a, b) => (a == null || b == null ? '' : b < a * 0.9 ? '↗ moins d’erreurs' : b > a * 1.1 ? '↘ plus d’erreurs' : '= stable');
  const cmp = prev ? h('div', { class: 'dash-card' }, h('h4', { textContent: 'Avant / maintenant (erreurs pour 100 mots)' }),
    h('div', { class: 'dash-scroll' }, h('table', { class: 'ov evo-cmp' },
      h('thead', {}, h('tr', {}, ['Critère', 'Avant', 'Maintenant', 'Évolution'].map((t) => h('th', { textContent: t })))),
      h('tbody', {}, [...CRITS.map((c) => [`${c} · ${{ U: 'usage', G: 'grammaire', P: 'ponctuation', S: 'syntaxe', V: 'vocabulaire' }[c]}`, rate(prev, c), rate(cur, c)]), ['Total', rate(prev), rate(cur)]].map(([label, a, b]) => {
        const t = trend(a, b);
        return h('tr', { class: label === 'Total' ? 'tot' : '' }, h('td', { textContent: label }), h('td', { textContent: fmtR(a) }), h('td', { textContent: fmtR(b) }),
          h('td', { class: t.startsWith('↗') ? 'up' : t.startsWith('↘') ? 'down' : '', textContent: (a === 0 && b === 0) ? '—' : t || '—' }));
      })))),
    h('p', { class: 'muted small', style: 'margin:.4rem 0 0', textContent: `Avant : ${who(prev)}, ${prev.words ? `${prev.words} mots` : 'mots non comptés'}. Maintenant : ${who(cur)}, ${cur.words ? `${cur.words} mots` : 'mots non comptés'}. ${rr ? 'Les chiffres peuvent changer pendant la relecture.' : 'Vous avez retiré ou ajouté des erreurs ? Les chiffres suivent.'}` }))
    : null;
  const g = cur.progress;
  const list = (title, items) => (items?.length ? h('div', { class: 'prof-sec' }, h('h4', { textContent: title }), h('ul', {}, items.map((t) => h('li', { textContent: t })))) : null);
  const result = g ? h('div', { class: 'dash-card' }, h('h4', { textContent: `Évolution depuis : ${g.from}` }),
    h('p', { style: 'margin:0 0 .5rem', textContent: g.summary }),
    list('Progrès', g.progress), list('Difficultés persistantes', g.persistent), list('Nouvelles difficultés', g.fresh),
    g.targets.length ? h('div', { class: 'prof-sec' }, h('h4', { textContent: 'Cibles ajustées' }), h('ol', {}, g.targets.map((t) => h('li', { textContent: `${t.target}${t.why ? ` — ${t.why}` : ''}` })))) : null,
    g.caution ? h('p', { class: 'muted small', textContent: `Prudence : ${g.caution}` }) : null,
    h('div', { class: 'prof-actions' }, h('button', { class: 'btn small primary', type: 'button', textContent: 'Ouvrir le profil complet', onclick: () => openStudent(cur) }),
      h('button', { class: 'btn small', type: 'button', textContent: 'Copier le profil et l’évolution', onclick: (ev) => copyFrom(ev.currentTarget, profileText(cur)) }),
      h('button', { class: 'btn small', type: 'button', textContent: 'Word', onclick: () => downloadFiches([cur]) }))) : null;
  return h('div', { class: 'ortho-dash' },
    h('div', { class: 'dash-head' }, h('div', {}, h('h3', { textContent: `Suivi de l’évolution${levelText(cur) ? ` · ${levelText(cur)}` : ''}` }),
      h('p', { class: 'muted small', textContent: prev ? `Texte précédent : ${copyLabel(prev)} · Nouveau texte : ${copyLabel(cur)}` : docName ? `Évaluation précédente : votre fiche « ${docName} » · Nouveau texte : ${copyLabel(cur)}` : 'Aucun texte précédent : déposez-le pour comparer.' })),
      h('div', { class: 'dash-btns' }, h('button', { class: 'btn small', type: 'button', textContent: '← Tableau du groupe', onclick: () => setIntent('groupe') }))),
    h('div', { class: 'dash-card' }, h('h4', { textContent: g ? 'Suivi terminé' : 'Suivi en cours' }), steps,
      busy ? h('p', { class: 'muted small', style: 'margin:.4rem 0 0', textContent: 'Tout s’enchaîne seul, en 1 à 3 minutes environ. Gardez l’écran allumé et restez sur cette page.' }) : null),
    cmp, result);
}


// ---------- Barre du tableau de bord : la tâche en cours et ses options, toujours en haut ----------
function renderBar(mine) {
  const it = INTENTS[orthoIntent];
  const group = mine.filter((r) => r.evo !== 'prev');
  const missing = group.filter((r) => !r.profile && !r.profileBusy && !r.rereading);
  const ready = group.filter((r) => r.profile);
  const btn = (label, cls, fn, dis) => h('button', { class: `btn small ${cls || ''}`, type: 'button', disabled: !!dis, textContent: label, onclick: fn });
  const many = (n, one, plural) => (n > 1 ? `${plural} (${n})` : one);
  const a = [];
  const pick = showIntents || !it;
  if (!pick) {
    if (orthoIntent === 'groupe' && missing.length) a.push(btn(`Établir les profils du groupe (${missing.length})`, 'primary', () => missing.forEach(queueProfile)));
    if (orthoIntent === 'eleve' && missing.length) a.push(btn(many(missing.length, 'Établir le profil', 'Établir les profils'), 'primary', () => missing.forEach(queueProfile)));
    if (orthoIntent === 'pi' && missing.length) a.push(btn(many(missing.length, 'Établir le bilan pour le PI', 'Établir les bilans pour le PI'), 'primary', () => missing.forEach(queueProfile)));
    if (orthoIntent === 'pi' && ready.length) a.push(btn(many(ready.length, 'Imprimer le bilan pour le PI', 'Imprimer les bilans pour le PI'), ready.length && !missing.length ? 'primary' : '', () => printPi(ready)), btn('Bilan pour le PI (Word)', '', () => downloadPi(ready)));
    if (orthoIntent === 'groupe' && ready.length) a.push(btn('Télécharger les profils du groupe (Word)', '', () => $('export-fiches').click()));
    if (orthoIntent === 'eleve' && ready.length) a.push(btn(many(ready.length, 'Télécharger le profil (Word)', 'Télécharger les profils (Word)'), '', () => $('export-fiches').click()));
    if (orthoIntent === 'evolution') {
      const cur = mine.filter((r) => r.evo === 'new' && r.progress).sort((x, y) => (y.evoBatch || 0) - (x.evoBatch || 0))[0];
      if (cur) a.push(btn('Télécharger le suivi de l’évolution (Word)', 'primary', () => downloadFiches([cur])));
    }
    if (mine.length) a.push(btn('Exporter les erreurs (Excel)', '', () => $('export').click(), state.running));
    if (mine.length) a.push(btn('Terminer la séance', 'ghost', () => $('end').click(), state.running));
  }
  const change = pick ? (it && mine.length ? btn('← Retour au tableau de bord', '', () => { showIntents = false; renderDash(); }) : null)
    : btn('Changer de tâche', 'ghost', () => { showIntents = true; renderDash(); });
  $('ortho-bar').replaceChildren(...[h('div', { class: 'bar-task' }, h('span', { class: 'muted small', textContent: 'Tâche :' }), (it && !pick ? h('b', {}, icone(orthoIntent), it.title) : h('b', { textContent: 'à choisir' })), change),
    a.length ? h('div', { class: 'bar-actions' }, a) : null].filter(Boolean));
}

// Une fois les textes analysés, l'ajout et les réglages se replient en une ligne (le tableau de bord prend la place).
let foldOpen = { s1: false, s2: false };
function renderFolds(mine) {
  const s1 = $('app').querySelector('section.s1'), s2 = $('app').querySelector('section.s2');
  const yearOk = !!$('pda-year').value;
  const done = mine.length > 0 && !state.running && !state.pages.length;
  s2.classList.toggle('folded', done && !foldOpen.s2);
  s1.classList.toggle('folded', mine.length > 0 && yearOk && !foldOpen.s1);
  const line = (sec, text, label, key) => {
    let f = sec.querySelector(':scope > .fold-line');
    if (!f) { f = h('div', { class: 'fold-line' }); sec.querySelector(':scope > .band, :scope > .step-head').after(f); }
    f.replaceChildren(h('span', { class: 'muted small', textContent: text }), h('button', { class: 'btn small', type: 'button', textContent: label, onclick: () => { foldOpen[key] = true; renderDash(); } }));
  };
  const n = mine.filter((r) => r.evo !== 'prev').length;
  line(s2, orthoIntent === 'evolution' ? 'Le suivi est lancé.' : `${pl(n, 'texte analysé', 'textes analysés')}.`,
    orthoIntent === 'evolution' ? '+ Suivre un autre élève' : orthoIntent === 'groupe' ? '+ Ajouter d’autres textes' : '+ Ajouter un autre texte', 's2');
  const conds = orthoConditions();
  line(s1, [levelText({ pda: { year: Number($('pda-year').value) }, level: $('lang-level').value }), conds.length ? conds.join(', ') : 'conditions non précisées',
    $('ortho-focus').value.trim() ? `observer : ${$('ortho-focus').value.trim()}` : ''].filter(Boolean).join(' · '), 'Modifier', 's1');
}

// ---------- Bilan pour le PI : un document court, dans l'ordre d'un plan d'intervention ----------
function piSections(r) {
  const p = r.profile, rec = recurrent(r).filter((g) => g.n - g.grey > 0).slice(0, 3), lever = leverage(r);
  const per = (g) => (r.words ? `, ${fmt(Math.round((1000 * (g.n - g.grey)) / r.words) / 10)} pour 100 mots` : '');
  return [
    p.forces.length ? { title: 'Forces', items: p.forces } : null,
    p.targets.length ? { title: 'Besoins prioritaires', ordered: true, items: p.targets.map((t) => `${t.target}${t.why ? ` — ${t.why}` : ''}`) } : null,
    rec.length ? { title: 'Données (erreurs validées)', items: [...rec.map((g) => `${g.label} : ${pl(g.n - g.grey, 'erreur', 'erreurs')}${per(g)}`), ...(lever ? [lever] : [])] } : null,
    p.smart ? { title: 'Objectif SMART suggéré', items: [p.smart] } : null,
    p.activities.length ? { title: 'Moyens (pistes d’intervention)', items: p.activities } : null,
    p.adaptations.length ? { title: 'Mesures d’adaptation à envisager', items: p.adaptations } : null,
    p.pi ? { title: 'Bilan', items: [p.pi] } : null,
  ].filter(Boolean);
}
const PI_NOTE = 'Bilan provisoire préparé à partir des erreurs validées d’une production : à valider et à compléter par l’orthopédagogue.';
const piHead = (r) => [levelText(r), r.words ? `${r.words} mots` : '', r.conditions?.length ? `conditions : ${r.conditions.join(', ')}` : '', new Date().toLocaleDateString('fr-CA')].filter(Boolean).join(' · ');
function piFullText(r) {
  const out = [`BILAN POUR LE PLAN D’INTERVENTION — ${whoLine(r)}`, piHead(r), ''];
  for (const sec of piSections(r)) { out.push(sec.title.toUpperCase(), ...sec.items.map((t, i) => (sec.ordered ? `${i + 1}. ${t}` : `- ${t}`)), ''); }
  out.push(PI_NOTE);
  return out.join('\n');
}
function downloadPi(list) {
  const blocks = [];
  list.forEach((r, i) => {
    if (i) blocks.push({ pagebreak: true });
    blocks.push({ title: 'Bilan pour le plan d’intervention' }, { p: whoLine(r), bold: true }, { p: piHead(r), muted: true }, { p: PI_NOTE, muted: true });
    for (const sec of piSections(r)) { blocks.push({ h: sec.title }, ...sec.items.map((t, k) => ({ bullet: t, ...(sec.ordered ? { mark: `${k + 1}.` } : {}) }))); }
    blocks.push({ h: 'Décision de l’équipe' }, { p: ' ' });
  });
  const url = URL.createObjectURL(buildDocx(blocks));
  const base = list.length === 1 ? (list[0].name || copyLabel(list[0])) : 'eleves';
  const a = h('a', { href: url, download: `bilan-PI_${base.replace(/[^\p{L}\p{N}_-]+/gu, '-')}_${new Date().toISOString().slice(0, 10)}.docx` });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  state.exported = true;
}
function printPi(list) {
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const w = window.open('', '_blank');
  if (!w) { banner('err', 'La fenêtre d’impression a été bloquée : autorisez les fenêtres pour ce site, ou utilisez « Bilan pour le PI (Word) ».'); return; }
  const body = list.map((r, i) => `<section class="sheet"${i ? ' style="break-before:page"' : ''}><h1>Bilan pour le plan d’intervention</h1><p class="who">${esc(whoLine(r))}</p><p class="meta">${esc(piHead(r))}</p><p class="note">${esc(PI_NOTE)}</p>
    ${piSections(r).map((sec) => `<h2>${esc(sec.title)}</h2><${sec.ordered ? 'ol' : 'ul'}>${sec.items.map((t) => `<li>${esc(t)}</li>`).join('')}</${sec.ordered ? 'ol' : 'ul'}>`).join('')}
    <h2>Décision de l’équipe</h2><div class="blank"></div></section>`).join('');
  w.document.write(`<!doctype html><html lang="fr-CA"><head><meta charset="utf-8"><title>Bilan pour le PI</title><style>
    body{font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#111;margin:28px;max-width:760px}h1{font-size:20px;margin:0 0 4px}h2{font-size:15px;color:#1f3a8a;margin:18px 0 4px}
    .who{font-weight:700;margin:0}.meta,.note{color:#555;font-size:12px;margin:2px 0}ul,ol{margin:0;padding-left:20px}.blank{border:1px solid #bbb;border-radius:6px;height:90px}
    @media print{body{margin:0}}</style></head><body>${body}<script>window.onload=()=>setTimeout(()=>window.print(),200)<\/script></body></html>`);
  w.document.close();
  state.exported = true;
}
function piView(list) {
  return h('div', { class: 'ortho-dash' }, list.map((r) => {
    const head = h('div', { class: 'dash-head' }, h('div', {}, h('h3', { textContent: `Bilan pour le PI · ${r.name || `Copie ${r.no ?? ''}`}` }), h('p', { class: 'muted small', textContent: piHead(r) })));
    if (!r.profile) {
      return h('div', { class: 'dash-card' }, head, h('p', { class: 'small', style: 'margin:.5rem 0', textContent: r.rereading ? 'Relecture du texte en cours…' : r.profileBusy ? 'Bilan en préparation…'
        : 'Relisez d’abord les erreurs dans la copie annotée (retirez les fausses, ajoutez les oubliées), puis établissez le bilan.' }),
      r.profileErr ? h('p', { class: 'small', style: 'color:var(--danger,#b91c1c)', textContent: r.profileErr }) : null,
      h('div', { class: 'prof-actions' }, h('button', { class: 'btn small', type: 'button', textContent: 'Voir la copie annotée', onclick: () => openViewer(r) }),
        h('button', { class: 'btn small primary', type: 'button', disabled: !!r.rereading || !!r.profileBusy, textContent: 'Établir le bilan pour le PI', onclick: () => queueProfile(r) })));
    }
    return h('div', { class: 'dash-card' }, head,
      r.profileSig !== profileSig(r) ? h('div', { class: 'prof-stale small' }, 'Vous avez modifié les erreurs depuis ce bilan. ', h('button', { class: 'btn small', type: 'button', textContent: 'Refaire le bilan', onclick: () => queueProfile(r) })) : null,
      ...piSections(r).map((sec) => h('div', { class: 'prof-sec' }, h('h4', { textContent: sec.title }), h(sec.ordered ? 'ol' : 'ul', {}, sec.items.map((t) => h('li', { textContent: t }))))),
      h('p', { class: 'faint small', style: 'margin:.4rem 0 0', textContent: PI_NOTE }),
      h('div', { class: 'prof-actions' }, h('button', { class: 'btn small primary', type: 'button', textContent: 'Imprimer le bilan', onclick: () => printPi([r]) }),
        h('button', { class: 'btn small', type: 'button', textContent: 'Copier le bilan', onclick: (ev) => copyFrom(ev.currentTarget, piFullText(r)) }),
        h('button', { class: 'btn small', type: 'button', textContent: 'Word', onclick: () => downloadPi([r]) }),
        h('button', { class: 'btn small ghost', type: 'button', textContent: 'Profil complet', onclick: () => openStudent(r) })));
  }));
}

// ---------- Suivre l'évolution d'un élève : deux zones de dépôt, puis tout s'enchaîne ----------
// Texte précédent (analysé comme les autres) ou ancienne fiche (lue dans le navigateur) + nouveau texte. Après la
// relecture : le profil du nouveau texte, puis la comparaison. Chaque étape reste visible et modifiable.
state.evoDoc = null;
function evoZone(zoneId, inputId, nameId, tag) {
  dropzone($(zoneId), $(inputId), async (files, progress) => {
    const added = await filesToPages(files, progress);
    if (!added.length) return;
    state.pages = state.pages.filter((p) => p.evo !== tag); // une seule copie par zone : la dernière déposée
    added.forEach((p, i) => { p.evo = tag; p.firstOfFile = i === 0; });
    state.pages.push(...added);
    state.pages.sort((a, b) => (a.evo === 'prev' ? 0 : a.evo === 'new' ? 1 : 2) - (b.evo === 'prev' ? 0 : b.evo === 'new' ? 1 : 2));
    $('mode').value = 'file'; state.modeChosen = true; applyMode();
    $(nameId).textContent = `✓ ${files.map((f) => f.name).join(', ')}`;
    renderPages();
  });
}
evoZone('evo-prev', 'evo-prev-files', 'evo-prev-name', 'prev');
evoZone('evo-new', 'evo-new-files', 'evo-new-name', 'new');
$('evo-doc').addEventListener('change', async () => {
  const f = $('evo-doc').files[0];
  if (!f) return;
  try {
    const text = /\.docx$/i.test(f.name) ? await docxToText(f) : /\.pdf$/i.test(f.name) ? await pdfToText(f) : await f.text();
    if (!text.trim()) throw new Error('Aucun texte trouvé dans ce fichier (PDF numérisé ?).');
    state.evoDoc = { name: f.name, text: text.slice(0, 12000) };
    state.pages = state.pages.filter((p) => p.evo !== 'prev'); $('evo-prev-name').textContent = '';
    $('evo-doc-name').textContent = `✓ Ancienne fiche : ${f.name} (le nom de l’élève, s’il est connu, sera retiré avant l’envoi)`;
    renderPages();
  } catch (e) { $('evo-doc-name').textContent = e.message; }
  $('evo-doc').value = '';
});
// Appelée quand une relecture ou un profil se termine : fait avancer l'enchaînement.
function evoTick() {
  const cur = state.results.find((r) => r.ortho && r.evo === 'new' && !r.evoDone);
  if (!cur || cur.rereading) return;
  const prev = state.results.find((r) => r.ortho && r.evo === 'prev' && r.evoBatch === cur.evoBatch);
  if (prev?.rereading) return;
  if (!prev && !cur.evoDoc) { cur.evoDone = true; return; }
  if (!cur.profile) { if (!cur.profileBusy && !cur.profileErr) queueProfile(cur); return; }
  cur.evoDone = true;
  runProgress(cur, prev || null, prev ? '' : cur.evoDoc.text, prev ? '' : cur.evoDoc.name);
}
$('profile-all').addEventListener('click', () => state.results.filter((r) => r.ortho && r.evo !== 'prev' && !r.profile && !r.profileBusy && !r.rereading).forEach(queueProfile));
$('export-fiches').addEventListener('click', async () => {
  const btn = $('export-fiches');
  const mine = state.results.filter((r) => r.ortho);
  mine.filter((r) => r.evo !== 'prev' && !r.profile && !r.profileBusy && !r.rereading).forEach(queueProfile);
  if (mine.some((r) => r.profileBusy || r.rereading)) {
    btn.disabled = true; btn.textContent = 'Préparation des profils…';
    await new Promise((res) => { const t = setInterval(() => { if (!mine.some((r) => r.profileBusy || r.rereading)) { clearInterval(t); res(); } }, 500); });
    btn.disabled = false; btn.textContent = 'Télécharger les profils (Word)';
  }
  const ready = mine.filter((r) => r.profile);
  if (!ready.length) { banner('err', 'Aucun profil n’a pu être établi. Réessayez.'); return; }
  downloadFiches([...ready].sort((x, y) => (x.no ?? 0) - (y.no ?? 0)));
});

// ---------- Fiche d'autocorrection (cégep) ----------
// Préparer : à partir des fautes relevées et validées dans le texte de l'élève, la fiche à remplir (mot et contexte) et
// le corrigé complet (classe du mot, raisonnement, type d'erreur). Vérifier : la photo d'une fiche remplie, chaque case
// jugée, la bonne réponse et un commentaire. Aucune note.
const FICHE_COLS = ['Mot et contexte', 'Correction', 'Classe du mot', 'Raisonnement ou règle', 'Erreur d’usage, grammaticale ou de ponctuation'];
const FICHE_SHORT = ['Mot et contexte', 'Correction', 'Classe du mot', 'Raisonnement ou règle', 'Type d’erreur']; // libellés des cases sur téléphone
const ficheErrors = (r) => r.pages.flatMap((p) => p.errors).filter((e) => !e.doubtful);
// Quelques mots autour de la faute, tirés de la ligne recopiée par l'IA (sinon le mot seul).
function ficheContext(e) {
  const line = String(e.line || '').trim(), word = String(e.text || '').trim();
  if (!line || !word) return word;
  const at = line.toLowerCase().indexOf(word.toLowerCase());
  if (at < 0) return word;
  const before = line.slice(0, at).trim().split(/\s+/).filter(Boolean).slice(-5).join(' ');
  const after = line.slice(at + word.length).trim().split(/\s+/).filter(Boolean).slice(0, 3).join(' ');
  return `${before ? '… ' + before + ' ' : ''}${word}${after ? ' ' + after + ' …' : ''}`;
}
const keyMissing = (r) => ficheErrors(r).filter((e) => !e.fk);
// Corrigé : seulement pour les fautes qui n'en ont pas encore (une faute ajoutée ensuite n'oblige pas à tout refaire).
function queueKey(r) {
  if (!r.fiche || r.keyBusy || r.rereading) return;
  const todo = keyMissing(r);
  if (!todo.length) return;
  r.keyBusy = true; r.keyErr = ''; renderResults();
  api('/api/fiche', { method: 'POST', body: { errors: todo.map(({ text, correction, category, explanation, line }) => ({ text, correction, category, explanation, line })) } })
    .then((d) => { d.items.forEach((it) => { if (todo[it.index]) todo[it.index].fk = { classe: it.classe, type: it.type, reasoning: it.reasoning }; }); })
    .catch((e) => { r.keyErr = e.message || 'Le corrigé n’a pas pu être préparé.'; })
    .finally(() => { r.keyBusy = false; renderResults(); });
}
const keyRows = (r) => ficheErrors(r).map((e) => [ficheContext(e), e.correction, e.fk?.classe || '', e.fk?.reasoning || e.explanation || '', e.fk?.type || '']);
function ficheBlock(r) {
  const errs = ficheErrors(r), missing = keyMissing(r).length;
  const head = h('div', { class: 'fiche-head' }, h('b', { textContent: `Fiche d’autocorrection · ${pl(errs.length, 'faute', 'fautes')}` }),
    r.rereading ? h('span', { class: 'muted small', textContent: ' · relecture en cours : le corrigé se prépare ensuite' }) : r.keyBusy ? h('span', { class: 'muted small', textContent: ' · corrigé en préparation…' }) : null);
  const rows = keyRows(r);
  const table = errs.length ? h('div', { class: 'prof-scroll' }, h('table', { class: 'prof-table fiche-table' },
    h('thead', {}, h('tr', {}, FICHE_COLS.map((c, i) => h('th', { textContent: i === 4 ? 'Type' : c })))),
    h('tbody', {}, rows.map((row) => h('tr', {}, row.map((c, i) => h(i ? 'td' : 'th', { textContent: c || (i && r.keyBusy ? '…' : ''), 'data-label': FICHE_SHORT[i] }))))))) : h('p', { class: 'muted small', textContent: 'Aucune faute relevée : pas de fiche à remplir.' });
  return h('div', { class: 'fiche-block' }, head,
    r.keyErr ? h('p', { class: 'small', style: 'color:var(--danger,#b91c1c);margin:.3rem 0', textContent: r.keyErr }) : null,
    table,
    errs.length ? h('div', { class: 'prof-actions' },
      h('button', { class: 'btn small primary', type: 'button', textContent: 'Imprimer la fiche de l’élève', onclick: () => printFiches([r], 'eleve') }),
      h('button', { class: 'btn small', type: 'button', disabled: !!missing || !!r.keyBusy, textContent: 'Imprimer le corrigé', onclick: () => printFiches([r], 'corrige') }),
      h('button', { class: 'btn small', type: 'button', disabled: !!missing || !!r.keyBusy, textContent: 'Word (fiche et corrigé)', onclick: () => ficheWord([r]) }),
      missing && !r.keyBusy && !r.rereading ? h('button', { class: 'btn small', type: 'button', textContent: `Compléter le corrigé (${missing})`, onclick: () => queueKey(r) }) : null) : null,
    h('p', { class: 'faint small', style: 'margin:.3rem 0 0', textContent: 'Retirez les fausses fautes et ajoutez les oubliées dans la copie annotée : la fiche suit.' }));
}
// Impression : fiche de l'élève (mot et contexte, cases vides), corrigé, ou fiche vérifiée. En largeur, une fiche par feuille.
function printFiches(list, mode) {
  const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const w = window.open('', '_blank');
  if (!w) { alert(tr('Autorisez les fenêtres surgissantes pour imprimer.')); return; }
  const today = new Date().toLocaleDateString('fr-CA');
  const head = (r, title) => `<header><h1>${title}</h1><div class="meta"><span>Nom et prénom : <b>${esc(r.name || '')}</b><i></i></span><span>Date : <b>${mode === 'eleve' ? '' : today}</b><i></i></span><span>Enseignant(e) : <i></i></span></div></header>`;
  const sheets = list.map((r) => {
    if (mode === 'verif') {
      const cell = (val, v, exp) => `<td class="${v}"><div>${esc(val) || '<span class="vide">(vide)</span>'}</div><small>${v === 'juste' ? 'juste' : v === 'vide' ? 'à compléter' : 'à revoir'}${v !== 'juste' && exp ? ` : ${esc(exp)}` : ''}</small></td>`;
      const rows = r.rows.map((x) => `<tr><td>${esc(x.context)}</td>${cell(x.correction, x.verdicts.correction, x.expected.correction)}${cell(x.classe, x.verdicts.classe, x.expected.classe)}${cell(x.rule, x.verdicts.rule, '')}${cell(x.type, x.verdicts.type, x.expected.type)}</tr>${x.comment ? `<tr class="com"><td colspan="5">${esc(x.comment)}</td></tr>` : ''}`).join('');
      const missed = ficheMissed(r);
      return `<section class="sheet">${head(r, 'Fiche d’autocorrection vérifiée')}<table><thead><tr>${FICHE_COLS.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table>
        ${missed.length ? `<p class="note"><b>Fautes du texte non reprises sur la fiche :</b> ${missed.map((m) => `« ${esc(m)} »`).join(', ')}</p>` : ''}
        ${r.general ? `<p class="note"><b>Commentaire :</b> ${esc(r.general)}</p>` : ''}</section>`;
    }
    const rows = mode === 'eleve' ? ficheErrors(r).map((e) => [ficheContext(e), '', '', '', '']) : keyRows(r);
    return `<section class="sheet ${mode}">${head(r, mode === 'eleve' ? 'Fiche d’autocorrection' : 'Fiche d’autocorrection : corrigé')}
      <table><thead><tr>${FICHE_COLS.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>
      ${mode === 'eleve' ? `<p class="note">${pl(rows.length, 'faute', 'fautes')} relevées dans votre texte. Pour chacune : écrivez la correction, la classe du mot, le raisonnement ou la règle, et le type d’erreur (usage, grammaticale ou ponctuation).</p>` : ''}</section>`;
  }).join('');
  w.document.write(`<!doctype html><html lang="fr-CA"><head><meta charset="utf-8"><title>${mode === 'eleve' ? 'Fiches d’autocorrection' : mode === 'corrige' ? 'Corrigés des fiches' : 'Fiches vérifiées'}</title><style>
    @page{size:letter landscape;margin:10mm}body{font:11px/1.35 system-ui,-apple-system,"Segoe UI",sans-serif;color:#111;margin:0}
    .sheet{break-after:page;page-break-after:always}.sheet:last-child{break-after:auto;page-break-after:auto}
    header{display:flex;justify-content:space-between;align-items:end;gap:16px;margin-bottom:8px}h1{font-size:17px;margin:0}
    .meta{display:grid;gap:4px;font-size:11px}.meta span{display:flex;gap:6px;align-items:end}.meta i{display:inline-block;min-width:150px;border-bottom:1px solid #444}
    table{width:100%;border-collapse:collapse;table-layout:fixed}th,td{border:1px solid #444;padding:5px 6px;vertical-align:top;text-align:left}
    th{background:#eef0f6;font-size:10.5px}th:nth-child(1){width:22%}th:nth-child(2){width:15%}th:nth-child(3){width:12%}th:nth-child(4){width:35%}th:nth-child(5){width:16%}
    .eleve td{height:46px}.note{margin:8px 0 0;font-size:11px}
    td small{display:block;margin-top:2px;font-weight:700}td.juste small{color:#15803d}td.a_revoir small,td.vide small{color:#b45309}.vide{color:#999}
    tr.com td{background:#fafafa;font-style:italic;color:#333}
    @media screen{body{margin:16px}.sheet{border-bottom:1px dashed #bbb;padding-bottom:12px;margin-bottom:16px}}</style></head><body>${sheets}
    <script>window.onload=()=>setTimeout(()=>window.print(),150)<\/script></body></html>`);
  w.document.close();
  state.exported = true;
}
// Word : pour chaque élève, sa fiche à remplir puis le corrigé (pages en largeur, lignes hautes pour écrire à la main).
function ficheWord(list) {
  const blocks = [];
  const widths = [3000, 2050, 1640, 4790, 2200];
  list.forEach((r, i) => {
    if (i) blocks.push({ pagebreak: true });
    blocks.push({ title: 'Fiche d’autocorrection' }, { p: `Nom et prénom : ${r.name || '____________________'}      Date : ____________      Enseignant(e) : ____________________` },
      { table: [FICHE_COLS, ...ficheErrors(r).map((e) => [ficheContext(e), '', '', '', ''])], widths, rowHeight: 900 },
      { pagebreak: true }, { title: 'Fiche d’autocorrection : corrigé' }, { p: [r.name, r.group, copyLabel(r)].filter(Boolean).join(' · '), muted: true },
      { table: [FICHE_COLS, ...keyRows(r)], widths });
  });
  const url = URL.createObjectURL(buildDocx(blocks, { landscape: true }));
  const base = list.length === 1 ? (list[0].name || copyLabel(list[0])) : 'classe';
  const a = h('a', { href: url, download: `fiches-autocorrection_${base.replace(/[^\p{L}\p{N}_-]+/gu, '-')}_${new Date().toISOString().slice(0, 10)}.docx` });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  state.exported = true;
}
// Vérification d'une fiche remplie (photos) : le nom est masqué avant l'envoi si l'option est cochée.
async function checkFiche(bundle) {
  const anon = anonymous();
  const pages = await Promise.all(bundle.map(async (p, i) => {
    const url = p.source ? await imageToJpeg(p.source, LANG_MAX_SIDE, 0.9, p.rot || 0) : p.url;
    return masked(i) ? maskName(url, bundle[i].url) : url;
  }));
  return api('/api/fiche-verifier', { method: 'POST', body: { pages, identify: !anon } });
}
// Comparaison avec un corrigé préparé dans la séance : les fautes du texte que l'élève n'a pas reprises sur sa fiche.
const normTxt = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
function ficheMissed(r) {
  const ref = state.results.find((x) => x.id === r.refId);
  if (!ref) return [];
  const listed = r.rows.map((x) => `${normTxt(x.context)} ${normTxt(x.correction)}`);
  return ficheErrors(ref).filter((e) => !listed.some((l) => l.includes(normTxt(e.correction)) || (normTxt(e.text) && l.includes(normTxt(e.text))))).map((e) => `${e.text} → ${e.correction}`);
}
const VERDICTS = { juste: 'Juste', a_revoir: 'À revoir', vide: 'À compléter' };
function ficheCard(r) {
  const n = r.rows.length, toFix = r.rows.filter((x) => Object.values(x.verdicts).some((v) => v !== 'juste')).length;
  // Note courte dans la tête (sur téléphone, le nom doit rester lisible) ; le nombre de lignes passe dessous.
  const detail = pl(n, 'ligne vérifiée', 'lignes vérifiées'), verdict = toFix ? `${toFix} à revoir` : 'Tout est juste';
  const chip = (x, k) => h('button', { type: 'button', class: `verdict ${x.verdicts[k]}`, title: 'Toucher pour changer', textContent: VERDICTS[x.verdicts[k]],
    onclick: () => { x.verdicts[k] = x.verdicts[k] === 'juste' ? 'a_revoir' : 'juste'; state.exported = false; renderResults(); } });
  const cell = (x, k, val, exp) => h('td', { 'data-label': FICHE_SHORT[{ correction: 1, classe: 2, rule: 3, type: 4 }[k]] }, h('div', { textContent: val || '—' }), chip(x, k), x.verdicts[k] !== 'juste' && exp ? h('div', { class: 'expected', textContent: `Attendu : ${exp}` }) : null);
  const preps = state.results.filter((x) => x.kind === 'lang' && x.fiche);
  const missed = ficheMissed(r);
  return cardShell(r, [h('span', { class: 'detail', textContent: detail }), h('span', { class: 'grade' }, verdict, h('small', { class: 'pc-wide', textContent: ` · ${detail}` }))],
    h('div', { class: 'card-body' },
      h('div', { class: 'prof-scroll' }, h('table', { class: 'prof-table fiche-table check' },
        h('thead', {}, h('tr', {}, FICHE_COLS.map((c, i) => h('th', { textContent: i === 4 ? 'Type' : c })))),
        h('tbody', {}, r.rows.flatMap((x) => [h('tr', {}, h('th', { textContent: x.context }), cell(x, 'correction', x.correction, x.expected.correction), cell(x, 'classe', x.classe, x.expected.classe),
          cell(x, 'rule', x.rule, ''), cell(x, 'type', x.type, x.expected.type)),
          h('tr', { class: 'com' }, h('td', { colSpan: 5 }, h('textarea', { rows: 2, value: x.comment, 'aria-label': 'Commentaire', oninput: (ev) => { x.comment = ev.target.value; state.exported = false; } })))])))),
      preps.length ? h('label', { class: 'field small', style: 'margin-top:.5rem' }, 'Comparer avec le corrigé préparé de :',
        h('select', { onchange: (ev) => { r.refId = ev.target.value; renderResults(); } }, h('option', { value: '', textContent: '— aucun —' }),
          preps.map((x) => h('option', { value: x.id, selected: r.refId === x.id, textContent: [x.name || `Copie ${x.no ?? ''}`, x.group, x.file].filter(Boolean).join(' · ') })))) : null,
      missed.length ? h('p', { class: 'small fiche-missed' }, h('b', { textContent: `Fautes du texte non reprises sur la fiche (${missed.length}) : ` }), missed.join(' ; ')) : null,
      h('label', { class: 'field' }, 'Commentaire général', h('textarea', { rows: 3, value: r.general, oninput: (ev) => { r.general = ev.target.value; state.exported = false; } })),
      h('div', { class: 'card-foot' }, h('span', { textContent: copyLabel(r) }),
        h('div', { style: 'display:flex;gap:.4rem;flex-wrap:wrap' },
          h('button', { class: 'btn small', type: 'button', textContent: 'Voir la fiche', onclick: () => openZoom(r.pageUrls, r.name || copyLabel(r)) }),
          h('button', { class: 'btn primary small', type: 'button', textContent: 'Imprimer la fiche vérifiée', onclick: () => printFiches([r], 'verif') }),
          h('button', { class: 'btn ghost small', type: 'button', textContent: 'Supprimer', onclick: () => { if (!confirm(tr(`Supprimer la vérification de ${r.name || 'cet élève'} ?`))) return; state.results = state.results.filter((x) => x !== r); renderResults(); } })))));
}
$('fiche-students').addEventListener('click', () => printFiches(shownResults().filter((r) => r.fiche && ficheErrors(r).length), 'eleve'));
$('fiche-keys').addEventListener('click', () => printFiches(shownResults().filter((r) => r.fiche && ficheErrors(r).length && !keyMissing(r).length), 'corrige'));
$('fiche-word').addEventListener('click', () => ficheWord(shownResults().filter((r) => r.fiche && ficheErrors(r).length)));
$('fiche-checks').addEventListener('click', () => printFiches(shownResults().filter((r) => r.kind === 'fichev'), 'verif'));

function langCard(r) {
  const errors = r.pages.flatMap((p) => p.errors);
  const n = r.pda ? langGrade(r) : counted(errors).length;
  const grey = errors.filter((e) => e.grey).length;
  const gradeEl = h('span', { class: 'grade' });
  // Ligne courte (le nom de l'élève doit rester lisible) ; le nombre de mots est dans le détail de la copie.
  const detail = r.pda ? `${r.pct == null ? '' : `${pctText(fmt(Math.round(r.pct * 10) / 10))} · `}${plural(n, 'faute retenue', 'fautes retenues', 'error', 'errors')}`
    : r.grade == null ? '' : `${n} faute(s)`;
  gradeEl.replaceChildren(r.ortho ? h('span', {}, r.profile?.level ? `Palier ${r.profile.level}/5` : `${n}`, h('small', {}, r.profile?.level ? ` · ${n} erreur${n > 1 ? 's' : ''}` : ` erreur${n > 1 ? 's' : ''}`))
    : r.pda ? h('span', {}, r.cote || '—', h('small', {}, ` · ${detail}`))
    : r.grade == null ? `${n} faute${n > 1 ? 's' : ''}`
    : h('span', {}, fmt(r.grade), h('small', {}, ` / ${fmt(r.total)} · ${detail}`)));
  // Sur téléphone, le détail passe sous le nom (sinon « Rosalie Gagné » devenait « Rosa »).
  return cardShell(r, [h('span', { class: 'detail', textContent: detail }), gradeEl],
    h('div', { class: 'card-body' },
      r.flags.length ? h('div', { class: 'flags' }, r.flags.map((f) => h('div', { textContent: `⚠︎ ${f}` }))) : null,
      errors.length ? categoryChips(errors) : h('p', { class: 'muted small', style: 'margin:0', textContent: 'Aucune faute relevée.' }),
      r.pda ? h('p', { class: 'small', style: 'margin:0', textContent: pdaLine(r, n) }) : null,
      r.pda && (grey || r.dup?.length) ? h('p', { class: 'muted small', style: 'margin:0', textContent: [grey ? `${plural(grey, 'faute', 'fautes', 'error', 'errors')} ${L('en gris : notion en apprentissage, ne compte pas', 'in grey: being learned, not counted')}` : '', r.dup?.length ? `${plural(r.dup.length, 'faute répétée, retenue', 'fautes répétées, retenues', 'repeated error, counted', 'repeated errors, counted')} ${L('une seule fois', 'once')}` : ''].filter(Boolean).join(' · ') }) : null,
      r.rereading ? h('p', { class: 'muted small', style: 'margin:0', textContent: 'Relecture en cours : d’autres fautes peuvent s’ajouter…' }) : null,
      r.ortho ? profileBlock(r) : null,
      r.fiche ? ficheBlock(r) : null,
      h('div', { class: 'card-foot' },
        h('span', { textContent: copyLabel(r) }),
        h('div', { style: 'display:flex;gap:.4rem;flex-wrap:wrap' },
          h('button', { class: 'btn primary small', type: 'button', textContent: 'Voir la copie annotée', onclick: () => openViewer(r) }),
          h('button', { class: 'btn small', type: 'button', textContent: tr('Imprimer / PDF'), title: tr('Copie surlignée et liste des fautes, avec la correction et l’explication'), onclick: () => printLangCopies([r]) }),
          h('button', { class: 'btn ghost small', type: 'button', style: 'margin-left:1rem', textContent: 'Supprimer', onclick: () => {
            if (!confirm(tr(`Supprimer l'analyse de ${r.name || 'cet élève'} ?`))) return;
            state.results = state.results.filter((x) => x !== r); renderResults();
          } })))));
}

// Visionneuse : la copie avec les fautes surlignées, et la liste des fautes (supprimables si l'IA s'est trompée).
let viewing = null;
let adding = null; // ajout d'une faute oubliée : { stage: 'draw' } puis { stage: 'form', page, box }
// Dernière faute retirée de la copie ouverte : « Annuler » la remet à sa place.
let removed = null;
// « Retour » du téléphone ou du navigateur : ferme la copie ouverte au lieu de quitter l'appli (et de perdre les résultats).
function modalOpened(id) { if (history.state?.modal !== id) history.pushState({ modal: id }, ''); }
function modalClose(id) {
  if (history.state?.modal === id) { history.back(); return; } // repasse par popstate, qui ferme
  $(id).hidden = true; if (id === 'viewer') viewing = null;
}
window.addEventListener('popstate', () => {
  for (const id of ['zoom', 'viewer']) if (!$(id).hidden) { $(id).hidden = true; if (id === 'viewer') viewing = null; }
});

function openViewer(r) {
  modalOpened('viewer');
  viewing = r;
  adding = null;
  removed = null;
  $('viewer-pages').classList.remove('zoom');
  $('viewer').hidden = false;
  renderViewer();
}

function renderViewer(focus) {
  const r = viewing;
  const count = langGrade(r);
  $('viewer-title').textContent = r.pda ? `${copyTitle(r) || 'Élève'} · ${pdaLine(r, count)}${r.cote && !r.ortho ? ` → ${r.cote}` : ''}`
    : `${copyTitle(r) || 'Élève'} · ${count} faute(s)${r.grade != null ? ` · ${fmt(r.grade)} / ${fmt(r.total)}` : ''}`;
  let n = 0;
  const numbered = r.pages.map((p) => p.errors.map((e) => ({ e, p, n: ++n })));
  const place = (el, [y0, x0, y1, x1]) => { el.style.cssText = `top:${y0 / 10}%;left:${x0 / 10}%;height:${(y1 - y0) / 10}%;width:${(x1 - x0) / 10}%`; return el; };
  $('viewer-add').textContent = adding ? 'Annuler l’ajout' : '+ Ajouter une faute';
  $('viewer-hint').hidden = adding?.stage !== 'draw';
  $('viewer-pages').replaceChildren(...r.pages.map((p, pi) => {
    const wrap = h('div', { class: `page-wrap ${adding?.stage === 'draw' ? 'adding' : ''}` },
      h('img', { src: p.url, alt: `Page ${pi + 1}`, title: adding ? '' : 'Cliquez pour agrandir ou réduire', draggable: false,
        onclick: () => { if (!adding) $('viewer-pages').classList.toggle('zoom'); } }),
      numbered[pi].filter(({ e }) => e.box).map(({ e, n: k }) => place(h('div', { class: `hl ${CATS[e.category].cls} ${e.grey ? 'grey' : ''} ${focus === e ? 'focus' : ''}`,
        title: `${e.text} → ${e.correction}\n${e.explanation}`, onclick: () => { if (!adding) renderViewer(e); } }, h('span', { textContent: String(k) })), e.box)),
      adding?.stage === 'form' && adding.page === p ? place(h('div', { class: 'hl draft' }), adding.box) : null);
    if (adding?.stage === 'draw') drawBox(wrap, p);
    return wrap;
  }));
  const items = numbered.flat();
  $('viewer-list').replaceChildren(...[
    removed?.r === r ? h('div', { class: 'undo-bar' }, h('span', { textContent: `${tr('Faute retirée')} : « ${removed.e.text} »` }),
      h('button', { class: 'btn small', type: 'button', textContent: tr('↶ Remettre'), onclick: () => {
        const { p, e, at } = removed;
        p.errors.splice(Math.min(at, p.errors.length), 0, e);
        removed = null; state.exported = false;
        renderViewer(e); renderResults();
      } })) : null,
    adding?.stage === 'form' ? addErrorForm() : null,
    items.length ? categoryChips(items.map((i) => i.e)) : h('p', { class: 'muted', textContent: 'Aucune faute relevée.' }),
    ...items.map(({ e, p, n: k }) => {
      const el = h('div', { class: `err ${CATS[e.category].cls} ${e.grey ? 'grey' : ''} ${focus === e ? 'focus' : ''}`, onclick: () => renderViewer(e) },
        h('div', { class: 'err-head' }, h('b', { textContent: `${k}. ${r.ortho ? '' : CATS[e.category].label}${e.box ? '' : ' (non localisée)'}${e.doubtful ? ' · à vérifier' : ''}${e.grey ? L(' · notion en apprentissage : ne compte pas', ' · being learned: not counted') : ''}${r.dup?.includes(e) ? L(' · répétée : retenue une seule fois', ' · repeated: counted once') : ''}` }), r.ortho ? subtypeSelect(r, e) : null,
          h('button', { class: 'icon-btn', type: 'button', textContent: '×', title: "Ce n'est pas une faute : retirer", onclick: (ev) => {
            ev.stopPropagation();
            removed = { r, p, e, at: p.errors.indexOf(e) };
            p.errors = p.errors.filter((x) => x !== e);
            state.exported = false;
            renderViewer(); renderResults();
          } })),
        h('div', { class: 'fix' }, h('s', { textContent: e.text }), ' → ', h('b', { textContent: e.correction })),
        h('div', { class: 'muted small', textContent: e.explanation }),
        e.notion ? h('div', { class: 'faint small', textContent: `${L('Progression des apprentissages', 'Quebec curriculum')} : ${notionLabel([...PDA_NOTIONS, ...PDA_SEC_NOTIONS].find((x) => x.id === e.notion))}` }) : null);
      if (focus === e) setTimeout(() => el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 0);
      return el;
    })].filter(Boolean)); // replaceChildren afficherait « null » en texte
}

// Tracer un cadre à la souris ou au doigt autour d'une faute que l'IA a oubliée.
function drawBox(wrap, page) {
  let start = null, draft = null;
  const at = (ev) => { const r = wrap.getBoundingClientRect();
    return [Math.max(0, Math.min(1000, ((ev.clientY - r.top) / r.height) * 1000)), Math.max(0, Math.min(1000, ((ev.clientX - r.left) / r.width) * 1000))]; };
  const boxOf = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
  wrap.addEventListener('pointerdown', (ev) => {
    ev.preventDefault(); wrap.setPointerCapture(ev.pointerId);
    start = at(ev); draft = h('div', { class: 'hl draft' }); wrap.append(draft);
  });
  wrap.addEventListener('pointermove', (ev) => {
    if (!start) return;
    const [y0, x0, y1, x1] = boxOf(start, at(ev));
    draft.style.cssText = `top:${y0 / 10}%;left:${x0 / 10}%;height:${(y1 - y0) / 10}%;width:${(x1 - x0) / 10}%`;
  });
  wrap.addEventListener('pointerup', (ev) => {
    if (!start) return;
    const box = boxOf(start, at(ev));
    start = null;
    if (box[2] - box[0] < 5 || box[3] - box[1] < 5) { draft.remove(); return; } // simple clic : on ignore
    adding = { stage: 'form', page, box };
    renderViewer();
  });
}

function addErrorForm() {
  const field = (label, input) => h('label', { class: 'field' }, label, input);
  const text = h('input', { type: 'text', placeholder: 'Ex. : ils mange' });
  const fix = h('input', { type: 'text', placeholder: 'Ex. : ils mangent' });
  const cat = h('select', {}, Object.entries(CATS).map(([k, c]) => h('option', { value: k, textContent: c.label })));
  const why = h('input', { type: 'text', placeholder: 'Ex. : accord du verbe avec le sujet' });
  // Orthopédagogie : le type d'erreur (pour la fiche du scripteur), limité à ceux de la catégorie choisie.
  const sub = h('select', {});
  const fillSub = () => sub.replaceChildren(h('option', { value: '', textContent: '— Type (facultatif) —' }),
    ...Object.keys(SUBTYPES).filter((k) => SUB_CAT[k] === cat.value).map((k) => h('option', { value: k, textContent: subLabel(k) })));
  fillSub(); cat.addEventListener('change', fillSub);
  const save = async () => {
    if (!text.value.trim() || !fix.value.trim()) { text.focus(); return; }
    const { page, box } = adding;
    // Le cadre tracé à la main est resserré sur l'encre du mot (on garde le tracé si l'encre n'est pas trouvée).
    let snapped = box;
    try { snapped = refineToInk(await pageData(page.url), box); } catch { /* tracé gardé */ }
    const e = { text: text.value.trim(), correction: fix.value.trim(), category: cat.value, explanation: why.value.trim(), box: snapped, manual: true, ...(sub.value ? { subtype: sub.value } : {}) };
    page.errors.push(e);
    adding = null;
    state.exported = false;
    renderViewer(e); renderResults();
  };
  setTimeout(() => text.focus(), 0);
  return h('div', { class: 'err add-form' },
    h('b', { textContent: 'Nouvelle faute' }),
    field('Mot ou passage écrit', text), field('Correction', fix), field('Catégorie', cat), viewing?.ortho ? field('Type d’erreur', sub) : null, field('Explication (facultatif)', why),
    h('div', { style: 'display:flex;gap:.5rem' },
      h('button', { class: 'btn primary small', type: 'button', textContent: 'Ajouter', onclick: save }),
      h('button', { class: 'btn ghost small', type: 'button', textContent: 'Annuler', onclick: () => { adding = null; renderViewer(); } })));
}

// Impression : chaque page avec ses surlignages dessinés, puis la liste des corrections. « Enregistrer en PDF » depuis l'impression.
// Impression de la correction de la langue : chaque page avec ses surlignages, puis la liste numérotée des fautes
// (correction et explication). Une copie (depuis sa vue ou sa carte) ou toutes les copies affichées, en un seul document :
// « Enregistrer en PDF » dans la fenêtre d'impression donne un PDF de la classe.
function printViewer() { printLangCopies([viewing]); }
async function printLangCopies(list, { pdf = false } = {}) {
  const out = printOut(pdf, lang); // la fenêtre s'ouvre tout de suite, au clic
  if (!out) return;
  try { await printLangTo(out, list); } catch (err) { banner('err', err.message); }
}
async function printLangTo(out, list) {
  out.wait(tr('Préparation de l’impression…'));
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const sheets = [];
  for (const r of list) {
    let n = 0;
    const title = `<h1>${esc(copyTitle(r) || tr('Élève'))}${r.group ? ` · ${esc(r.group)}` : ''} — ${r.pda ? `${esc(pdaLine(r, langGrade(r)))}${r.cote && !r.ortho ? ` → ${r.cote}` : ''}${greyCount(r) ? ` (+${greyCount(r)} ${esc(L('en apprentissage', 'being learned'))})` : ''}` : tr(`${r.pages.reduce((a, p) => a + p.errors.length, 0)} faute(s)`)}${r.grade != null ? ` · ${fmt(r.grade)} / ${fmt(r.total)}` : ''}</h1>`;
    for (const [pi, p] of r.pages.entries()) {
      const items = [];
      const img = await new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = p.url; });
      if (!img) continue;
      const c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0);
      for (const e of p.errors) {
        const k = ++n;
        // Primaire : une faute « en apprentissage » est imprimée en gris, avec « ne compte pas », comme à l'écran.
        const color = e.grey ? '#9ca3af' : CATS[e.category].color;
        items.push(`<li${e.grey ? ' style="color:#6b7280"' : ''}><b style="color:${color}">${k}. ${esc(tr(CATS[e.category].label))}${e.grey ? ` · ${esc(L('en apprentissage, ne compte pas', 'being learned, not counted'))}` : ''}</b> — <s>${esc(e.text)}</s> → <b>${esc(e.correction)}</b><br><small>${esc(e.explanation)}</small></li>`);
        if (!e.box) continue;
        const [y0, x0, y1, x1] = e.box.map((v) => v / 1000);
        ctx.strokeStyle = ctx.fillStyle = color;
        ctx.setLineDash(e.grey ? [8, 6] : []);
        ctx.lineWidth = Math.max(2, c.width / 500);
        ctx.globalAlpha = 0.22; ctx.fillRect(x0 * c.width, y0 * c.height, (x1 - x0) * c.width, (y1 - y0) * c.height);
        ctx.globalAlpha = 1; ctx.strokeRect(x0 * c.width, y0 * c.height, (x1 - x0) * c.width, (y1 - y0) * c.height);
        ctx.font = `bold ${Math.round(c.width / 55)}px sans-serif`;
        ctx.fillText(String(k), x0 * c.width, y0 * c.height - 4);
      }
      // Image réduite selon la longueur de la liste (2 colonnes, environ 9 mm par faute) pour tenir sur une seule feuille.
      const imgMax = Math.max(110, Math.min(205, 248 - Math.ceil(items.length / 2) * 9));
      sheets.push(`<section class="sheet">${pi === 0 ? title : ''}<img src="${c.toDataURL('image/jpeg', 0.85)}" style="max-height:${imgMax}mm">${items.length ? `<ol>${items.join('')}</ol>` : ''}</section>`);
    }
  }
  const docTitle = list.length === 1 ? `${list[0].name || tr('Copie')} — ${tr('correction de la langue')}` : tr('Correction de la langue');
  await out.done(`<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>${esc(docTitle)}</title>
    <style>@page{size:letter;margin:10mm}body{font:10.5px/1.35 system-ui,sans-serif;margin:0;color:#111}
    h1{font-size:14px;margin:0 0 4px}.sheet{break-after:page;page-break-after:always}.sheet:last-child{break-after:auto;page-break-after:auto}
    img{display:block;max-width:100%;max-height:205mm;margin:0 auto 6px;object-fit:contain}
    ol{list-style:none;padding:0;margin:0;column-count:2;column-gap:14px}li{break-inside:avoid;margin:0 0 4px}
    @media screen{body{margin:16px;width:740px}.sheet{border-bottom:1px dashed #bbb;padding-bottom:12px;margin-bottom:12px}}</style></head><body>
    ${sheets.join('')}
    <script>window.onload=()=>{
      // Chaque page de copie tient sur une feuille : on réduit l'image tant que la feuille déborde (lettre, marges de 10 mm).
      const max=(279.4-20)*96/25.4-4;
      document.querySelectorAll('.sheet').forEach((s)=>{const im=s.querySelector('img');
        while(s.offsetHeight>max&&im.offsetHeight>250)im.style.maxHeight=(im.offsetHeight-15)+'px';});
      window.print();}<\/script></body></html>`, docTitle, 10);
  state.exported = true;
}

// Trois onglets : copies, langue, orthopédagogie. L'orthopédagogie est la correction de la langue avec, en plus,
// les erreurs classées par type et la fiche du scripteur (state.kind reste « lang » ; « ortho » dit l'onglet).
function setKind(kind) {
  if (state.running) return;
  if (kind === 'ortho' && !orthoAvailable()) kind = 'lang';
  if (kind === 'fiche' && !ficheAvailable()) kind = 'lang';
  const before = ortho ? 'ortho' : fiche ? 'fiche' : state.kind;
  const tab = kind;
  if (before !== tab) { banner(); $('done-msg').hidden = $('adjust').hidden = true; steps.step = 1; } // « 4 copies analysées » parlait de l'autre onglet
  ortho = tab === 'ortho';
  fiche = tab === 'fiche';
  kind = ortho || fiche ? 'lang' : tab;
  state.kind = kind;
  try { localStorage.setItem('ce.kind', kind); localStorage.setItem('ce.ortho', ortho ? '1' : '0'); localStorage.setItem('ce.fiche', fiche ? '1' : '0'); } catch { /* ignoré */ } // une prof retrouve son onglet
  for (const [id, t] of [['kind-content', 'content'], ['kind-lang', 'lang'], ['kind-ortho', 'ortho'], ['kind-fiche', 'fiche']]) {
    $(id).classList.toggle('active', tab === t);
    $(id).setAttribute('aria-selected', String(tab === t));
  }
  document.querySelector('.kind').dataset.active = tab;
  $('app').dataset.kind = kind; // mode simple : la correction des copies n'a plus de section 1
  setUiMode(uiAdv()); // titre et numéro des étapes
  $('content-settings').hidden = kind !== 'content';
  $('lang-settings').hidden = kind !== 'lang';
  renderPda(); // exemples du primaire seulement en correction de la langue
  renderOrtho();
  emptyText();
  renderSummary();
  renderResults();
}

// ---------- Export ----------

function csvCell(v) {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // empêche Excel d'interpréter une formule
  return `"${s.replace(/"/g, '""')}"`;
}

function downloadCSV(rows, suffix) {
  // Excel : « ; » en français, « , » en anglais ; en-têtes traduits.
  const sep = lang === 'en' ? ',' : ';';
  rows[0] = rows[0].map(tr);
  const csv = '\uFEFF' + rows.map((row) => row.map(csvCell).join(sep)).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const name = [$('exam').value, $('group').value].filter(Boolean).join('_').replace(/[^\p{L}\p{N}_-]+/gu, '-') || 'corrections';
  const a = h('a', { href: url, download: `${name}${suffix}_${new Date().toISOString().slice(0, 10)}.csv` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportCSV() {
  const num = (n) => (lang === 'en' ? String(n) : String(n).replace('.', ','));
  if (curTab() === 'fichev') { // fiches vérifiées : une ligne du tableur par ligne de fiche, aucune note
    const V = { juste: 'juste', a_revoir: 'à revoir', vide: 'vide' };
    const rows = [['N° copie', 'Élève', 'Groupe', 'Mot et contexte', 'Correction', 'Vérification', 'Classe du mot', 'Vérification', 'Raisonnement ou règle', 'Vérification', 'Type', 'Vérification', 'Commentaire']];
    for (const r of shownResults()) for (const x of r.rows) rows.push([r.no ?? '', r.name, r.group, x.context, x.correction, V[x.verdicts.correction], x.classe, V[x.verdicts.classe], x.rule, V[x.verdicts.rule], x.type, V[x.verdicts.type], x.comment]);
    downloadCSV(rows, '_fiches-verifiees');
    state.exported = true;
    return;
  }
  const langRes = state.results.filter((r) => r.kind === 'lang');
  if (langRes.length) {
    const keys = Object.keys(CATS);
    const pda = langRes.some((r) => r.pda);
    const rows = [['N° copie', 'Fichier', 'Évaluation', 'Groupe', 'Élève', 'Fautes', ...keys.map((k) => CATS[k].label),
      ...(pda ? [L('Mots', 'Words'), L('% de fautes', '% errors'), L('Cote', 'Level')] : ['Note', 'Sur']), 'Détail des fautes']];
    for (const r of [...langRes].sort((x, y) => (x.no ?? 0) - (y.no ?? 0))) {
      const errs = r.pages.flatMap((p) => p.errors);
      const n = langGrade(r);
      const ok = counted(errs).filter((e) => !r.dup?.includes(e));
      rows.push([r.no ?? '', r.file || '', r.exam, r.group, r.name, n, ...keys.map((k) => ok.filter((e) => e.category === k).length),
        ...(pda ? [r.words ?? '', r.pct == null ? '' : num(Math.round(r.pct * 10) / 10), r.cote || '']
          : [r.grade == null ? '' : num(r.grade), r.grade == null ? '' : num(r.total)]),
        errs.map((e) => `${e.text} → ${e.correction} (${e.explanation})${e.doubtful ? ' [à vérifier, non comptée]' : ''}${e.grey ? L(' [notion en apprentissage : ne compte pas]', ' [being learned: not counted]') : ''}${r.dup?.includes(e) ? L(' [répétée : retenue une seule fois]', ' [repeated: counted once]') : ''}`).join(' | ')]);
    }
    downloadCSV(rows, lang === 'en' ? '_writing' : '_langue');
  }
  const content = state.results.filter((r) => tabOf(r) === 'content');
  if (!content.length) { state.exported = true; return; }
  // Une colonne par question quand toutes les copies ont le même découpage (prêt pour le logiciel de notes).
  // Par groupe et nom ; à égalité (noms absents), par n° de copie.
  const byName = (x, y) => `${x.group} ${x.name}`.localeCompare(`${y.group} ${y.name}`, 'fr', { sensitivity: 'base', numeric: true }) || (x.no ?? 0) - (y.no ?? 0);
  const sorted = [...content].sort(byName);
  const shape = sorted.find((r) => !r.illegible)?.questions || [];
  const perQuestion = shape.length > 0 && sorted.every((r) => r.illegible || r.questions.length === shape.length);
  // Avec une grille : une colonne de points et une colonne de niveau par critère, nommées d'après la grille.
  const grid = perQuestion ? sorted.find((r) => r.grid)?.grid : null;
  const labelled = grid && grid.some((c) => c.levels.some((l) => l.label));
  const levelOf = (r, i, pts = r.questions[i]?.points) => r.grid?.[i]?.levels.find((l) => inLevel(l, pts))?.label || '';
  const numbered = (q, i) => (/^\s*\d/.test(q.question) ? q.question : `${i + 1}. ${q.question}`); // « 1. Hypothèse » est déjà numéroté
  const qHeads = !perQuestion ? [] : grid ? shape.flatMap((q, i) => [`${numbered(q, i)} (/${num(q.max)})`, ...(labelled ? [`${numbered(q, i)} : niveau`] : [])])
    : shape.map((q, i) => `Q${i + 1} (/${num(q.max)})`);
  // Rendu par lettres (grille) : la cote globale et le niveau de chaque critère, sans points.
  if (grid && labelled && sorted.every((r) => r.illegible || byLetters(r))) {
    const rowsL = [['N° copie', 'Fichier', 'Évaluation', 'Groupe', 'Élève', 'Cote', ...shape.map((q, i) => numbered(q, i)), 'Détail par critère', 'Commentaire', 'À vérifier']];
    for (const r of sorted) {
      const ok = r.grade != null;
      rowsL.push([r.no ?? '', r.file || '', r.exam, r.group, r.name, ok ? globalLetter(r) : tr('Illisible'),
        ...shape.map((_, i) => (ok && r.questions[i] ? levelOf(r, i, r.questions[i].points) : '')),
        r.questions.map((q, i) => `${q.question}${lang === 'en' ? ':' : ' :'} ${levelOf(r, i, q.points)}${edited(q) ? ` (${tr('modifié par l’enseignant')} ; ${tr('proposé')} : ${levelOf(r, i, q.ai)})` : q.justification ? ` (${noPoints(q.justification)})` : ''}`).join(' | '),
        r.comment, r.flags.join(' ')]);
    }
    downloadCSV(rowsL, '');
    state.exported = true;
    return;
  }
  const rows = [['N° copie', 'Fichier', 'Évaluation', 'Groupe', 'Élève', 'Note', 'Sur', 'Pourcentage', ...qHeads, 'Fiabilité (%)', 'Détail par question', 'Commentaire', 'À vérifier']];
  for (const r of sorted) {
    const ok = r.grade != null;
    rows.push([r.no ?? '', r.file || '', r.exam, r.group, r.name, ok ? num(r.grade) : tr('Illisible'), num(r.total), ok ? num(Math.round((r.grade / r.total) * 1000) / 10) : '',
      ...(perQuestion ? shape.flatMap((_, i) => [ok && r.questions[i] ? num(r.questions[i].points) : '', ...(labelled ? [ok ? levelOf(r, i) : ''] : [])]) : []), r.reliability ?? '',
      r.questions.map((q) => `${q.question}${lang === 'en' ? ':' : ' :'} ${num(q.points)}/${num(q.max)}${edited(q) ? ` (${tr('modifié par l’enseignant')} ; ${tr('proposé')} : ${num(q.ai)})` : q.points < q.max && q.justification ? ` (${q.justification})` : ''}`).join(' | '),
      r.comment, r.flags.join(' ')]);
  }
  downloadCSV(rows, '');
  state.exported = true;
}

// Une seule fenêtre, dans l'appli (et non trois boîtes du navigateur où un « OK » par réflexe effaçait la clé).
// group : ouverte par « Nouveau groupe, même barème » : seulement ce choix (et de quoi enregistrer les notes avant).
function endSession(group = false) {
  const has = state.results.length > 0;
  $('end-save').hidden = !has;
  $('end-warn').hidden = !has || state.exported;
  $('end-warn').textContent = tr(group ? 'Les copies de ce groupe ne sont pas encore enregistrées : téléchargez les notes ou les copies d’abord, car elles seront effacées.'
    : 'Vos notes ne sont pas encore enregistrées : téléchargez-les ou imprimez-les d\'abord, car tout sera effacé.');
  $('end-title').textContent = tr(group ? 'Corriger un autre groupe' : 'Terminer la session');
  $('end-keep').hidden = $('end-forget').hidden = $('end-forget-note').hidden = group;
  $('end-group').hidden = $('end-group-note').hidden = !has;
  $('end-key').textContent = state.key || '';
  $('end-modal').hidden = false;
}
// Nouveau groupe : on efface les copies et les résultats, et on garde tout le barème : corrigé (photos et texte),
// grille, consignes, nom de l'évaluation, réglages. On revient au dépôt des copies.
function newGroup() {
  $('end-modal').hidden = true;
  Object.assign(state, { results: [], pages: [], status: {}, open: new Set(), exported: true, seq: 0 });
  ['group', 'search'].forEach((id) => { $(id).value = ''; });
  $('done-msg').hidden = $('adjust').hidden = true;
  renderPages(); renderResults(); savePrefs();
  if (isGuided() && guidedExam()) gSet('copies'); else if (stepsOn()) stGo(2);
  banner('ok', tr('Prêt pour le groupe suivant : le corrigé, la grille et les consignes sont gardés. Ajoutez les copies du nouveau groupe.'));
  setTimeout(() => $('banner').scrollIntoView({ behavior: 'smooth', block: 'center' }), 60);
}
function finishSession(forget) {
  $('end-modal').hidden = true;
  // Ordinateur partagé : la clé mémorisée permettrait au suivant d'utiliser les pages restantes.
  Object.assign(state, { results: [], pages: [], rubricPages: [], status: {}, open: new Set(), exported: true, seq: 0, structure: null });
  $('mode').value = 'file'; $('per').value = ''; state.modeChosen = state.modeBySelect = false;
  ['exam', 'group', 'rubric', 'search'].forEach((id) => { $(id).value = ''; });
  state.grid = null;
  evals.cur = null; state.evalComments = []; evalsBar(); // l'évaluation sauvegardée reste avec la clé
  $('done-msg').hidden = $('adjust').hidden = true;
  renderRubric(); renderGrid(); renderPages(); renderResults(); savePrefs();
  if (forget) { store.del(); location.reload(); return; }
  banner('ok', 'Session terminée : tout a été effacé.');
}

// ---------- Mes évaluations ----------
// Le barème d'une évaluation (corrigé, grille, consignes, découpage des questions, réglages, commentaires types),
// gardé sur le serveur avec la clé de l'enseignant, à sa demande. Jamais de copie d'élève, de nom ni de note.
const evals = { list: null, cur: null }; // cur : { id, name } de l'évaluation ouverte ou sauvegardée dans cette session
const EVAL_MAX = 1_850_000; // un peu sous la limite du serveur
const fmtDay = (ms) => new Date(ms).toLocaleDateString(lang === 'en' ? 'en-CA' : 'fr-CA', { day: 'numeric', month: 'short', year: 'numeric' });

function evalsBar() {
  const c = evals.cur;
  $('evals-cur').replaceChildren(...(c ? [h('span', { class: 'muted small', textContent: tr('Évaluation ouverte :') }), ' ', h('b', { textContent: c.name })]
    : [h('b', { textContent: tr('Mes évaluations') }), ' ', h('span', { class: 'muted small', textContent: tr('· corrigé, grille et consignes, gardés avec votre clé') })]));
  $('evals-save').textContent = tr(c ? 'Sauvegarder les changements' : 'Sauvegarder cette évaluation');
}

async function evalsLoad() {
  try { evals.list = (await api('/api/evals')).evals; } catch (err) { evals.list = null; throw err; }
  return evals.list;
}

// Ce qui est gardé : les champs du barème tels qu'à l'écran. Photos du corrigé réduites (lisibles par l'IA).
async function evalCapture(side = 1600, quality = 0.72) {
  const photos = [];
  for (const p of state.rubricPages) photos.push({ url: await shrink(p.url, side, quality), docText: p.docText || undefined, file: p.file || undefined });
  return {
    v: 1, method: state.method, exam: $('exam').value.trim(), total: $('total').value, perStudent: $('per-student').value,
    whole: $('whole').value, deep: $('deep').value, language: $('language').checked, outLang: $('out-lang').value,
    rubric: $('rubric').value, photos, grid: state.grid || null,
    structure: state.structure && state.structure.key === examKeyNow() ? state.structure.list : null,
    comments: state.evalComments,
  };
}
async function evalData() {
  let d = await evalCapture();
  if (JSON.stringify(d).length > EVAL_MAX) d = await evalCapture(1200, 0.6);
  if (JSON.stringify(d).length > EVAL_MAX) throw new Error(tr('Le corrigé est trop lourd pour être sauvegardé : retirez quelques photos, ou tapez-le.'));
  return d;
}

function evalApply(d) {
  const set = (id, v) => { if (v == null) return; const el = $(id); if (el.type === 'checkbox') el.checked = !!v; else el.value = String(v); el.dispatchEvent(new Event('input')); el.dispatchEvent(new Event('change')); };
  setMethod(d.method === 'grid' ? 'grid' : 'points');
  set('exam', d.exam ?? ''); set('total', d.total ?? ''); set('per-student', d.perStudent ?? '');
  set('whole', d.whole); set('deep', d.deep); set('language', d.language); set('out-lang', d.outLang);
  set('rubric', d.rubric ?? '');
  state.rubricPages = (d.photos || []).map((p) => ({ id: uid(), url: p.url, docText: p.docText, file: p.file }));
  state.grid = d.grid || null; state.gridFromCopy = false;
  state.evalComments = Array.isArray(d.comments) ? d.comments.slice() : [];
  renderGrid(); renderRubric();
  state.structure = d.structure?.length ? { key: examKeyNow(), list: d.structure } : null; // après les champs : même clé d'examen
  savePrefs(); renderPages(); renderResults();
}

async function evalOpen(id) {
  if (state.running) return;
  const e = await api(`/api/eval?id=${encodeURIComponent(id)}`);
  evalApply(e.data);
  evals.cur = { id: e.id, name: e.name };
  evalsBar();
  $('evals-modal').hidden = true;
  if (isGuided() && guidedExam()) gSet('copies'); else if (stepsOn()) stGo(state.pages.length ? 2 : 1);
  banner('ok', tr(`« ${e.name} » est ouverte : corrigé, grille et consignes sont en place. Ajoutez les copies.`));
}

function evalsRender() {
  const box = $('evals-list');
  if (!evals.list) { box.replaceChildren(h('p', { class: 'muted small', textContent: tr('Chargement…') })); return; }
  if (!evals.list.length) { box.replaceChildren(h('p', { class: 'muted small', textContent: tr('Aucune évaluation sauvegardée pour l’instant. Préparez votre corrigé ou votre grille, puis « Sauvegarder cette évaluation ».') })); return; }
  const btn = (label, onclick, cls = 'ghost') => h('button', { class: `btn small ${cls}`, type: 'button', textContent: tr(label), onclick });
  box.replaceChildren(...evals.list.map((e) => h('div', { class: `evals-row${evals.cur?.id === e.id ? ' cur' : ''}` },
    h('div', { class: 'who' }, h('b', { textContent: e.name }),
      h('span', { class: 'muted small', textContent: `${tr(e.kind === 'grid' ? 'Grille' : 'Points par question')} · ${tr(`modifiée le ${fmtDay(e.updated_at)}`)}` })),
    h('div', { class: 'acts' },
      btn('Ouvrir', () => evalOpen(e.id).catch((err) => banner('err', err.message)), 'primary'),
      btn('Renommer', async () => {
        const name = prompt(tr('Nouveau nom :'), e.name);
        if (!name || !name.trim() || name.trim() === e.name) return;
        try {
          const full = await api(`/api/eval?id=${encodeURIComponent(e.id)}`);
          await api('/api/evals', { method: 'POST', body: { id: e.id, name: name.trim(), kind: full.kind, data: full.data } });
          if (evals.cur?.id === e.id) { evals.cur.name = name.trim(); evalsBar(); }
          await evalsLoad(); evalsRender();
        } catch (err) { banner('err', err.message); }
      }),
      btn('Fichier', () => evalsExport([e]).catch((err) => banner('err', err.message))),
      btn('Supprimer', async () => {
        if (!confirm(tr(`Supprimer « ${e.name} » ? Cette évaluation sauvegardée sera effacée.`))) return;
        try {
          await api('/api/evals/delete', { method: 'POST', body: { id: e.id } });
          if (evals.cur?.id === e.id) { evals.cur = null; evalsBar(); }
          await evalsLoad(); evalsRender();
        } catch (err) { banner('err', err.message); }
      }, 'ghost danger')))));
}

async function evalsShow() {
  $('evals-modal').hidden = false;
  evals.list = null; evalsRender();
  try { await evalsLoad(); } catch (err) { $('evals-list').replaceChildren(h('p', { class: 'small', style: 'color:var(--red)', textContent: err.message })); return; }
  evalsRender();
}

// Ce qui sera gardé, en clair, avant de sauvegarder.
function evalsWhat() {
  const n = state.rubricPages.length, parts = [];
  if (n) parts.push(pl(n, byGrid() ? 'page de grille' : 'page de corrigé', byGrid() ? 'pages de grille' : 'pages de corrigé'));
  if ($('rubric').value.trim()) parts.push(tr('les consignes et précisions'));
  if (state.grid) parts.push(tr(`la grille (${pl(state.grid.length, 'critère', 'critères')})`));
  if (Number($('total').value) > 0) parts.push(tr(`le total (${$('total').value} points)`));
  if (state.structure && state.structure.key === examKeyNow()) parts.push(tr(`le découpage en ${pl(state.structure.list.length, 'question', 'questions')}`));
  if (state.evalComments.length) parts.push(pl(state.evalComments.length, 'commentaire type', 'commentaires types'));
  parts.push(tr('les réglages'));
  return parts;
}
function evalsCmts() {
  const list = state.evalComments;
  $('evals-cmts').replaceChildren(...(list.length ? [h('b', { class: 'small', textContent: tr('Commentaires types') }), h('ul', {}, list.map((c, i) => h('li', {},
    h('span', { textContent: c }), h('button', { class: 'icon-btn', type: 'button', textContent: '×', title: tr('Retirer'), 'aria-label': tr('Retirer'),
      onclick: () => { state.evalComments.splice(i, 1); evalsCmts(); renderResults(); } }))))] : []));
}
function evalsSaveShow() {
  if (!state.rubricPages.length && !$('rubric').value.trim() && !state.grid && !(Number($('total').value) > 0)) {
    banner('info', tr('Rien à sauvegarder pour l’instant : ajoutez votre corrigé, votre grille ou vos consignes, puis sauvegardez.'));
    return;
  }
  const c = evals.cur;
  $('evals-name').value = c?.name || $('exam').value.trim();
  $('evals-what').textContent = `${tr('Sera gardé :')} ${evalsWhat().join(', ')}.`;
  evalsCmts();
  $('evals-update').hidden = !c;
  if (c) $('evals-update').textContent = tr(`Mettre à jour « ${c.name} »`);
  $('evals-new').textContent = tr(c ? 'Sauvegarder comme nouvelle' : 'Sauvegarder');
  $('evals-new').classList.toggle('primary', !c); $('evals-new').classList.toggle('ghost', !!c);
  $('evals-save-modal').hidden = false;
  $('evals-name').focus();
}
async function evalsSave(asNew) {
  const name = $('evals-name').value.trim();
  if (!name) { $('evals-name').focus(); return; }
  const btns = [$('evals-update'), $('evals-new')];
  btns.forEach((b) => { b.disabled = true; });
  try {
    const data = await evalData();
    const r = await api('/api/evals', { method: 'POST', body: { id: asNew ? undefined : evals.cur?.id, name, kind: byGrid() ? 'grid' : 'content', data } });
    evals.cur = { id: r.id, name: r.name };
    evalsBar();
    $('evals-save-modal').hidden = true;
    banner('ok', tr(`« ${r.name} » est sauvegardée. Retrouvez-la dans « Ouvrir une évaluation », sur tout appareil où vous entrez votre clé.`));
    evalsLoad().catch(() => {});
  } catch (err) { banner('err', err.message); $('evals-save-modal').hidden = true; }
  btns.forEach((b) => { b.disabled = false; });
}

// Fichier : copie de sécurité, ou évaluation donnée à un collègue (il l'importe avec sa clé).
async function evalsExport(list) {
  if (!list) list = await evalsLoad();
  if (!list.length) { banner('info', tr('Aucune évaluation à mettre dans le fichier.')); return; }
  const out = [];
  for (const e of list) { const f = await api(`/api/eval?id=${encodeURIComponent(e.id)}`); out.push({ name: f.name, kind: f.kind, data: f.data }); }
  const blob = new Blob([JSON.stringify({ app: 'brulelapile-evaluations', v: 1, evals: out })], { type: 'application/json' });
  const base = list.length === 1 ? pdfName(list[0].name) : 'mes-evaluations';
  const a = h('a', { href: URL.createObjectURL(blob), download: `${base}_${new Date().toISOString().slice(0, 10)}.json` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
async function evalsImport(file) {
  let doc;
  try { doc = JSON.parse(await file.text()); } catch { doc = null; }
  if (doc?.app !== 'brulelapile-evaluations' || !Array.isArray(doc.evals)) throw new Error(tr('Ce fichier n’est pas un fichier « Mes évaluations ».'));
  let n = 0;
  for (const e of doc.evals) {
    if (!e?.name || !e.data) continue;
    await api('/api/evals', { method: 'POST', body: { name: e.name, kind: e.kind, data: e.data } });
    n++;
  }
  await evalsLoad(); evalsRender();
  banner('ok', tr(pl(n, 'évaluation importée', 'évaluations importées')));
}

// Commentaires types : sous le commentaire de chaque copie, pour en insérer un ou garder celui-ci.
function commentBank(r, box) {
  const sel = state.evalComments.length ? h('select', { 'aria-label': tr('Insérer un commentaire type'), onchange: (e) => {
    const c = state.evalComments[Number(e.target.value)];
    e.target.value = '';
    if (c == null) return;
    box.value = box.value.trim() ? `${box.value.trim()}\n${c}` : c;
    r.comment = box.value; state.exported = false;
  } }, h('option', { value: '', textContent: tr('Insérer un commentaire type…') }),
  ...state.evalComments.map((c, i) => h('option', { value: String(i), textContent: c.length > 80 ? `${c.slice(0, 78)}…` : c }))) : null;
  const keep = h('button', { class: 'btn ghost small', type: 'button', textContent: tr('+ Garder comme commentaire type'),
    title: tr('Pour le réutiliser avec d’autres copies de cette évaluation (le nom de l’élève est retiré)'), onclick: () => keepComment(r, box.value) });
  return h('div', { class: 'cbank' }, sel, keep);
}
async function keepComment(r, text) {
  let c = String(text || '').trim();
  if (!c) { banner('info', tr('Écrivez d’abord le commentaire, puis gardez-le.')); return; }
  for (const w of String(r.name || '').split(/\s+/).filter((x) => x.length > 1)) c = c.replace(new RegExp(`(?<!\\p{L})${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\p{L})`, 'giu'), tr('[prénom]'));
  if (!state.evalComments.includes(c)) state.evalComments.push(c);
  renderResults();
  if (!evals.cur) { banner('ok', tr('Commentaire type gardé pour cette session. Sauvegardez l’évaluation pour le retrouver la prochaine fois.')); return; }
  try {
    await api('/api/evals/comments', { method: 'POST', body: { id: evals.cur.id, comments: state.evalComments } });
    banner('ok', tr(`Commentaire type gardé dans « ${evals.cur.name} ».`));
  } catch (err) { banner('err', err.message); }
}

$('evals-open').addEventListener('click', () => evalsShow());
$('evals-save').addEventListener('click', evalsSaveShow);
$('evals-update').addEventListener('click', () => evalsSave(false));
$('evals-new').addEventListener('click', () => evalsSave(true));
$('evals-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') evalsSave(!evals.cur); });
$('evals-export').addEventListener('click', () => evalsExport().catch((err) => banner('err', err.message)));
$('evals-import').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) evalsImport(f).catch((err) => banner('err', err.message)); });
$('evals-claim').addEventListener('click', async () => {
  const from = $('evals-from').value.trim();
  if (!from) { $('evals-from').focus(); return; }
  try {
    const { moved } = await api('/api/evals/claim', { method: 'POST', body: { from } });
    $('evals-from').value = '';
    await evalsLoad(); evalsRender();
    banner('ok', tr(`${pl(moved, 'évaluation récupérée', 'évaluations récupérées')} : elles sont maintenant avec votre clé.`));
  } catch (err) { banner('err', err.message); }
});
document.querySelectorAll('[data-close-evals]').forEach((b) => b.addEventListener('click', () => { $('evals-modal').hidden = true; }));
document.querySelectorAll('[data-close-evsave]').forEach((b) => b.addEventListener('click', () => { $('evals-save-modal').hidden = true; }));
evalsBar();

// ---------- Mode caméra ----------

// L'enseignant photographie chaque feuille avec le gros bouton ; les cadres aux coins montrent la feuille trouvée,
// et seule la feuille est gardée. À la fin, l'appli trouve où commence chaque copie (comme pour un PDF du photocopieur),
// sauf si un nombre de pages par élève est réglé (mode avancé).
const camState = { session: null, shots: [] };

function camCount() {
  const n = camState.shots.length;
  $('cam-count').textContent = n ? tr(pl(n, 'page photographiée', 'pages photographiées')) : '';
  const last = camState.shots.at(-1);
  $('cam-last').hidden = $('cam-undo').hidden = !last;
  if (last) $('cam-last').src = last.url;
}

async function camCapture(canvas) {
  const flash = $('cam-flash');
  flash.classList.add('on'); setTimeout(() => flash.classList.remove('on'), 60);
  const no = camState.shots.length + 1;
  const page = fitCanvas(canvas.width, canvas.height);
  page.getContext('2d').drawImage(canvas, 0, 0, page.width, page.height);
  // La photo pleine définition sert à la correction de la langue (comme une photo importée).
  const full = fitCanvas(canvas.width, canvas.height, LANG_MAX_SIDE);
  full.getContext('2d').drawImage(canvas, 0, 0, full.width, full.height);
  const blob = await new Promise((r) => full.toBlob(r, 'image/jpeg', 0.9));
  const p = { id: uid(), url: canvasToJpeg(page), file: `Photo ${no}`, firstOfFile: true, source: new File([blob], `photo-${no}.jpg`, { type: 'image/jpeg' }) };
  camState.shots.push(p);
  state.pages.push(p);
  applyMode();
  camCount();
}

// Cibles aux quatre coins : sans feuille, elles montrent où la placer (format lettre) ; ensuite elles suivent la feuille.
function camTarget(box, kind) {
  const v = $('cam-video'), t = $('cam-target');
  if (!v.videoWidth) return;
  const r = v.getBoundingClientRect();
  const s = Math.min(r.width / v.videoWidth, r.height / v.videoHeight); // la vidéo est affichée en entier (contain)
  const w = v.videoWidth * s, hgt = v.videoHeight * s, ox = (r.width - w) / 2, oy = (r.height - hgt) / 2;
  let b = box;
  if (!b) { // guide : une feuille lettre (8,5 × 11) qui occupe 82 % de l'image
    const fw = Math.min(0.82 * w, (0.82 * hgt * 8.5) / 11) / w, fh = (fw * w * 11) / 8.5 / hgt;
    b = { x0: (1 - fw) / 2, y0: (1 - fh) / 2, x1: (1 + fw) / 2, y1: (1 + fh) / 2 };
  }
  Object.assign(t.style, { left: `${ox + b.x0 * w}px`, top: `${oy + b.y0 * hgt}px`, width: `${(b.x1 - b.x0) * w}px`, height: `${(b.y1 - b.y0) * hgt}px` });
  t.className = `cam-target ${box ? kind : 'guide'}`;
}

async function openCamera() {
  if (state.running) return;
  camState.shots = [];
  $('cam').hidden = false;
  // Le geste « retour » du téléphone ferme la caméra au lieu de quitter le site.
  history.pushState({ cam: true }, '');
  camCount();
  const status = $('cam-status');
  try {
    camState.session = await startCamera($('cam-video'), {
      onCapture: camCapture,
      onStatus: (msg, kind, box) => { status.textContent = tr(msg); status.className = `cam-status ${kind}`; camTarget(box, kind); },
    });
  } catch (err) {
    $('cam').hidden = true;
    if (history.state?.cam) history.back();
    banner('err', 'Caméra indisponible : autorisez l’accès à la caméra pour ce site, puis réessayez.');
  }
}

function closeCamera(fromHistory) {
  if ($('cam').hidden) return;
  if (!fromHistory && history.state?.cam) { history.back(); return; } // repasse par popstate, qui ferme
  camState.session?.stop();
  camState.session = null;
  $('cam').hidden = true;
  const n = camState.shots.length;
  if (!n) { renderPages(); return; }
  // Plusieurs feuilles : l'appli trouve où commence chaque copie (un nombre de pages par élève réglé passe avant).
  const fixed = $('mode').value === 'fixed' && Number($('per').value) >= 1;
  if (!fixed && state.pages.length > 1) $('mode').value = 'auto';
  applyMode();
  if ($('mode').value === 'auto') detectCopies(); else renderPages();
  if (!simpleContent()) banner('info', `${pl(n, 'page photographiée', 'pages photographiées')}. Vérifiez les miniatures (photo floue, page de trop), puis lancez la correction.`);
  setTimeout(() => (simpleContent() ? $('ready') : $('pages-zone')).scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
}

if (navigator.mediaDevices?.getUserMedia) $('cam-open').hidden = $('cam-hint').hidden = false;
// Téléphone : la caméra de l'appli (toute la pile à la suite, sans quitter la page) passe avant la zone de dépôt,
// qui sert aux photos déjà prises et aux fichiers. La caméra du téléphone, elle, ne prend qu'une photo à la fois.
const touchCam = !!navigator.mediaDevices?.getUserMedia && matchMedia('(pointer: coarse)').matches;
if (touchCam) { $('drop').before($('cam-open')); $('cam-open').classList.add('primary', 'big', 'block', 'cam-main'); $('drop').classList.add('drop-small'); }
$('cam-open').addEventListener('click', openCamera);
$('cam-done').addEventListener('click', () => closeCamera());
window.addEventListener('popstate', () => closeCamera(true));
$('cam-shoot').addEventListener('click', () => camState.session?.capture());
$('cam-last').addEventListener('click', () => openZoom([camState.shots.at(-1).url], tr('Dernière photo')));
// « Reprendre » : la dernière photo est retirée, l'enseignant la refait.
$('cam-undo').addEventListener('click', () => {
  const p = camState.shots.pop();
  if (p) removePage(p);
  camCount();
});

// ---------- Événements ----------

// Pendant l'import, l'avancement s'affiche dans la zone de dépôt elle-même : sans signe de vie, on a tendance à
// glisser les fichiers une deuxième fois. Un fichier déjà en cours d'import est ignoré.
function dropzone(zone, input, onFiles) {
  const status = h('span', { class: 'import-status', 'aria-live': 'polite' });
  zone.append(status);
  const pending = new Set();
  let running = 0;
  const sig = (f) => `${f.name}|${f.size}|${f.lastModified}`;
  const take = async (list) => {
    const files = list.filter((f) => !pending.has(sig(f)));
    if (!files.length) { if (running) status.textContent = 'Déjà en cours d’importation, patientez…'; return; }
    files.forEach((f) => pending.add(sig(f)));
    running++;
    zone.classList.add('busy');
    status.textContent = files.length > 1 ? `Importation de ${files.length} fichiers…` : 'Importation…';
    try {
      await onFiles(files, (text) => { status.textContent = text; });
    } finally {
      files.forEach((f) => pending.delete(sig(f)));
      if (!--running) { zone.classList.remove('busy'); status.textContent = ''; }
    }
  };
  input.addEventListener('change', () => { take([...input.files]); input.value = ''; });
  ['dragenter', 'dragover'].forEach((t) => zone.addEventListener(t, (e) => { e.preventDefault(); zone.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((t) => zone.addEventListener(t, () => zone.classList.remove('over')));
  zone.addEventListener('drop', (e) => { e.preventDefault(); take([...e.dataTransfer.files]); });
}

dropzone($('drop'), $('files'), async (files, progress) => {
  let added = await filesToPages(files, progress);
  // Une seule photo ajoutée au téléphone (souvent prise avec la caméra du téléphone) : la caméra de l'appli fait toute la pile.
  if (touchCam && files.length === 1 && files[0].type.startsWith('image/') && state.pages.length < 2 && !state.camTipShown) {
    state.camTipShown = true;
    setTimeout(() => banner('info', 'Toute une classe à photographier ? Touchez « Prendre les copies en photo » : vous photographiez les pages à la suite, sans quitter l’appli. Vous pouvez aussi choisir plusieurs photos d’un coup dans votre galerie.'), 0);
  }
  if (simpleContent() && !guidedExam() && added.length) { progress(tr('Un instant : je regarde ce que vous avez déposé…')); added = await sortDrop(added); progress(''); }
  state.pages.push(...added);
  // Regroupement choisi pour l'enseignant (il peut changer ensuite) : des photos ou fichiers d'une page = un élève
  // chacun ; un fichier de plusieurs pages (PDF du photocopieur) = on trouve où commence chaque copie.
  // Mode simple : plusieurs documents (PDF ou Word de plusieurs pages, remis par chaque élève) = un fichier par élève ;
  // des photos d'une page chacune = des pages à regrouper (l'IA trouve où commence chaque copie).
  const docs = [...new Set(state.pages.map((p) => p.file))];
  const multi = docs.filter((f) => state.pages.filter((p) => p.file === f).length > 1 || /\.docx$/i.test(f));
  if (guidedExam()) $('mode').value = gMode();
  else if (!state.modeChosen) {
    $('mode').value = simpleContent()
      ? (docs.length > 1 && multi.length === docs.length) || (docs.length === 1 && /\.docx$/i.test(docs[0])) ? 'file' : docs.length === 1 && !multi.length ? 'file' : 'auto'
      : !state.pages.some((p) => !p.firstOfFile) ? 'file' : 'auto';
  }
  applyMode();
  if ($('mode').value === 'auto') { renderPages(); await detectCopies(); return; }
  renderPages();
  // Après la fin de l'import (la zone de dépôt reprend sa taille) : le bouton Corriger vient dans l'écran.
  if (!state.running) setTimeout(() => $('run').scrollIntoView({ behavior: 'smooth', block: 'center' }), 80);
});
dropzone($('rubric-drop'), $('rubric-files'), async (files, progress) => {
  const added = await filesToPages(files, progress);
  state.rubricPages.push(...added.map(({ id, url, docText, file }) => ({ id, url, docText, file })));
  if (state.rubricPages.length > MAX_RUBRIC_PAGES) {
    state.rubricPages.length = MAX_RUBRIC_PAGES;
    banner('err', `Corrigé limité à ${MAX_RUBRIC_PAGES} pages : les suivantes ont été ignorées.`);
  }
  renderRubric();
  if (byGrid() && !state.grid && added.length) makeGrid(); // la grille déposée est lue tout de suite
});
$('m-points').addEventListener('click', () => setMethod('points'));
$('m-grid').addEventListener('click', () => setMethod('grid'));

$('mode').addEventListener('change', () => {
  state.modeChosen = true; state.modeBySelect = true;
  applyMode(); renderPages();
  if ($('mode').value === 'auto') detectCopies();
});
$('per').addEventListener('input', () => { applyMode(); renderPages(); });
// Regroupement de départ, tant qu'aucune page n'est déposée. « Pages par élève » est un réglage de la correction de
// copies, visible seulement en affichage avancé : ailleurs (langue, fiches, affichage simple), l'appli regroupe
// elle-même (un fichier par élève, ou elle trouve où commence chaque copie). Avant, la valeur retenue s'appliquait
// partout sans être affichée : 4 fiches photographiées devenaient 2 « copies » de 2 pages.
function baseGrouping() {
  if (state.pages.length || state.modeBySelect || guidedExam()) return; // le parcours guidé règle le sien à l'étape des copies
  if (state.kind === 'content' && uiAdv() && Number($('per-student').value) >= 1) { applyPerStudent(); return; }
  // Fiches remplies : une photo (ou une page du PDF numérisé) = une fiche. Une fiche de deux pages : « ↑ Même élève ».
  if (ficheVerify()) { state.modeChosen = true; $('mode').value = 'fixed'; $('per').value = '1'; applyMode(); return; }
  state.modeChosen = false; $('mode').value = 'file'; $('per').value = ''; applyMode();
}
// « Pages par élève » (obligatoire, section 1) : fixe le regroupement des copies. Le menu « Comment sont vos copies ? »
// reste en affichage avancé pour les cas particuliers (nombre de pages variable : « Trouver chaque copie pour moi »).
function applyPerStudent() {
  const v = Math.round(Number($('per-student').value));
  if (v >= 1) { $('mode').value = v === 1 ? 'file' : 'fixed'; $('per').value = v === 1 ? '' : String(v); state.modeChosen = true; }
  applyMode(); renderPages();
}
$('per-student').addEventListener('input', applyPerStudent);
$('clear-pages').addEventListener('click', () => { if (!confirm(tr('Retirer toutes les pages ?'))) return; state.pages = []; state.status = {}; state.modeChosen = state.modeBySelect = false; $('mode').value = 'file'; renderPages(); });
$('total').addEventListener('input', () => { renderSummary(); updateGridTotal(); });
$('make-grid').addEventListener('click', makeGrid);
$('kind-content').addEventListener('click', () => setKind('content'));
$('kind-lang').addEventListener('click', () => setKind('lang'));
$('kind-ortho').addEventListener('click', () => setKind('ortho'));
$('kind-fiche').addEventListener('click', () => setKind('fiche'));
document.querySelectorAll('#fiche-modes [data-fiche]').forEach((b) => b.addEventListener('click', () => {
  if (state.running) return;
  ficheMode = b.dataset.fiche;
  try { localStorage.setItem('ce.ficheMode', ficheMode); } catch { /* ignoré */ }
  baseGrouping(); // préparer : l'appli trouve chaque texte ; vérifier : une page = une fiche
  renderOrtho(); emptyText(); renderSummary(); renderResults();
}));
$('viewer-print').addEventListener('click', printViewer);
$('viewer-pdf').addEventListener('click', () => printLangCopies([viewing], { pdf: true }));
$('viewer-add').addEventListener('click', () => { adding = adding ? null : { stage: 'draw' }; renderViewer(); });
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (adding && !$('viewer').hidden) { adding = null; renderViewer(); return; }
  if (!$('cam').hidden) { closeCamera(); return; }
  for (const id of ['zoom', 'viewer', 'rel-help', 'buy', 'invite']) {
    if (!$(id).hidden) { if (id === 'zoom' || id === 'viewer') modalClose(id); else $(id).hidden = true; return; }
  }
});
$('zoom-close').addEventListener('click', () => modalClose('zoom'));
$('zoom-pages').addEventListener('click', (e) => { if (e.target.tagName === 'IMG') $('zoom-pages').classList.toggle('big'); });
$('zoom-prev').addEventListener('click', () => zoomStep(-1));
$('zoom-next').addEventListener('click', () => zoomStep(1));
document.addEventListener('keydown', (e) => { if (zoomNav && !$('zoom').hidden && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) zoomStep(e.key === 'ArrowLeft' ? -1 : 1); });
{ // Glisser du doigt vers la gauche : copie suivante ; vers la droite : précédente (pas pendant un zoom à deux doigts).
  let x0 = null, y0 = 0;
  $('zoom-pages').addEventListener('touchstart', (e) => { if (e.touches.length === 1) { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; } else x0 = null; }, { passive: true });
  $('zoom-pages').addEventListener('touchend', (e) => {
    if (x0 == null || !zoomNav) return;
    const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
    x0 = null;
    if (Math.abs(dx) > 70 && Math.abs(dy) < 50 && (window.visualViewport?.scale ?? 1) <= 1.05) zoomStep(dx < 0 ? 1 : -1);
  }, { passive: true });
}
document.querySelectorAll('[data-close-viewer]').forEach((b) => b.addEventListener('click', () => modalClose('viewer')));
$('grid-remove').addEventListener('click', () => { state.grid = null; state.gridFolded = false; renderGrid(); });
$('grid-fold').addEventListener('click', () => { state.gridFolded = !state.gridFolded; renderGrid(); });
$('deep').addEventListener('change', renderSummary);
// Arrêter : plus aucune nouvelle copie ne part. Celles déjà envoyées se terminent (leurs pages sont déjà décomptées,
// autant recevoir leur résultat) ; les autres restent dans la liste, sans rien décompter.
$('stop-run').addEventListener('click', () => {
  state.stopping = true;
  $('stop-run').disabled = true;
  $('stop-run').textContent = tr('Arrêt en cours…');
  $('progress-eta').textContent = tr('Arrêt : les copies déjà parties se terminent…');
});
// Impression en lot : toutes les copies corrigées affichées (filtre de recherche compris), dans l'ordre de la pile.
const printable = () => {
  const q = $('search').value.trim().toLowerCase();
  return state.results.filter((r) => tabOf(r) === 'content' && (!q || `${r.name} ${r.group} ${r.exam} ${r.file}`.toLowerCase().includes(q)))
    .sort((x, y) => (x.no ?? 0) - (y.no ?? 0));
};
const openPrint = (pdf) => {
  if (state.kind === 'lang') { printLangCopies(shownResults().filter((r) => r.kind === 'lang'), { pdf }); return; }
  $('print-count').textContent = tr(pl(printable().length, 'copie corrigée', 'copies corrigées'));
  $('print-opts').hidden = false;
  (pdf ? $('print-pdf') : $('print-go')).focus();
};
$('print-all').addEventListener('click', () => openPrint(false));
$('pdf-all').addEventListener('click', () => openPrint(true));
const goPrint = (pdf) => {
  const copies = $('print-copies').checked, results = $('print-results').checked;
  if (!copies && !results) return;
  $('print-opts').hidden = true;
  printBatch(printable(), { copies, results, pdf });
};
$('print-go').addEventListener('click', () => goPrint(false));
$('print-pdf').addEventListener('click', () => goPrint(true));
document.querySelectorAll('[data-close-print]').forEach((b) => b.addEventListener('click', () => { $('print-opts').hidden = true; }));
$('awake-ok').addEventListener('click', () => {
  $('awake').hidden = true;
  try { sessionStorage.setItem('ce.awake', '1'); } catch { /* ignoré */ }
  runAll();
});
$('calib-run').addEventListener('click', () => { if (!state.running) runAll(bundles().slice(0, CALIB_COPIES), true); });

$('run').addEventListener('click', () => {
  // Téléphone : le rappel « gardez l'écran allumé » est une ligne sous le bouton (une fenêtre de plus agaçait).
  runAll();
});
$('search').addEventListener('input', renderResults);
$('export').addEventListener('click', exportCSV);
$('end').addEventListener('click', () => endSession());
$('end-keep').addEventListener('click', () => finishSession(false));
$('end-forget').addEventListener('click', () => finishSession(true));
$('end-export').addEventListener('click', () => { exportCSV(); $('end-warn').hidden = true; });
$('end-print').addEventListener('click', () => { $('end-modal').hidden = true; $('print-all').click(); });
$('end-pdf').addEventListener('click', () => { $('end-modal').hidden = true; $('pdf-all').click(); });
$('end-group').addEventListener('click', newGroup);
$('new-group').addEventListener('click', () => endSession(true));
document.querySelectorAll('[data-close-end]').forEach((b) => b.addEventListener('click', () => { $('end-modal').hidden = true; }));

$('trial').addEventListener('click', () => startTrial());
$('trial-anyway').addEventListener('click', () => startTrial(true));
$('key-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await useKey($('key-input').value); maybeWelcome(); } catch (err) { showGate(err.message); }
});
$('logout').addEventListener('click', () => {
  if (state.results.length && !state.exported && !confirm(tr('Des résultats ne sont pas téléchargés. Continuer ?'))) return;
  store.del(); location.reload();
});
$('buy-open').addEventListener('click', () => { $('buy').hidden = false; });

// ---------- Exemple corrigé ----------
// Pour qui n'a pas ses copies sous la main : 3 copies fictives déjà corrigées (aucune IA, aucune page décomptée),
// affichées comme de vrais résultats, dans l'onglet en cours (copies d'histoire ou textes de 3e année).
async function loadDemo() {
  const d = await (await fetch('exemple/demo.json')).json();
  const ex = L(' (exemple)', ' (example)');
  if (state.kind === 'lang') {
    for (const c of [...d.lang].reverse()) {
      const url = `exemple/${c.img}`;
      const res = { kind: 'lang', id: uid(), file: 'exemple', exam: '', group: '', name: c.name + ex, pageCount: 1, band: 0, demo: true,
        pages: [{ url, errors: c.errors.map((e) => ({ ...e, grey: false })), failed: false, reread: false, sent: url, words: c.words, text: '' }],
        scoring: langScoring(), pda: pdaScoring(), flags: [] };
      langGrade(res);
      state.results.unshift(res);
    }
  } else {
    for (const c of [...d.content].reverse()) {
      const grade = c.questions.reduce((a, q) => a + q.points, 0);
      state.results.unshift({ id: uid(), file: 'exemple', pageUrls: [`exemple/${c.img}`], band: 0, exam: '', group: c.group, name: c.name + ex, reliability: null,
        grade, total: c.total, unit: 0.5, questions: c.questions.map((q) => ({ ...q, ai: q.points })), examKey: 'exemple', lang, grid: null, render: 'points',
        comment: c.comment, pageCount: 1, illegible: false, flags: [], noKey: false, demo: true });
    }
  }
  state.open.add(state.results[0].id);
  renderResults();
  banner('ok', tr(state.kind === 'lang' ? 'Voici 3 textes d’exemple corrigés (rien n’a été décompté). Touchez « Voir la copie annotée » : les fautes sont surlignées sur l’écriture de l’élève. À votre tour : déposez les textes de vos élèves.'
    : 'Voici 3 copies d’exemple corrigées avec leur corrigé (rien n’a été décompté). Touchez « Voir la copie corrigée » pour voir les annotations. À votre tour : déposez vos copies.'));
  setTimeout(() => $('cards').scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
}
$('demo-btn').addEventListener('click', () => loadDemo().then(() => { if (guidedExam()) gSet('resultats'); }).catch((e) => banner('err', e.message)));
$('newkey-demo').addEventListener('click', () => { $('newkey').hidden = true; try { localStorage.setItem('ce.welcome', '1'); } catch { /* ignoré */ } loadDemo().catch((e) => banner('err', e.message)); });

// ---------- Parrainage ----------
// Code reçu par un lien d'invitation (gardé 60 jours par lang.js) : bonus du filleul à son premier achat.
function referralCode() {
  try {
    const r = JSON.parse(localStorage.getItem('ce.ref') || 'null');
    return r && Date.now() - r.at < 60 * 86400000 ? r.code : '';
  } catch { return ''; }
}
new MutationObserver(() => { if (!$('buy').hidden) $('buy-ref').hidden = !referralCode(); }).observe($('buy'), { attributes: true, attributeFilter: ['hidden'] });
// Message écrit à la première personne, sans émoji : le prof l'envoie tel quel, ou l'ajuste.
const inviteText = (link) => L(`Salut,

Je voulais te parler d'un outil que j'utilise pour corriger mes copies : Brûle la pile. Tu photographies les copies, même écrites à la main, et il propose une note, un commentaire pour l'élève et surligne les fautes de français. C'est toi qui relis et qui décides de la note. Ça me fait gagner beaucoup de temps.

Tu peux l'essayer gratuitement avec 30 pages. Si tu prends un forfait en passant par mon lien, tu reçois 100 pages de plus :
${link}

Dis-moi ce que tu en penses !`, `Hi,

I wanted to tell you about a tool I use to mark my papers: Burn the Pile. You take photos of the papers, even handwritten ones, and it suggests a mark, a comment for the student and highlights spelling and grammar errors. You review everything and decide on the mark. It saves me a lot of time.

You can try it for free with 30 pages. If you buy a pack through my link, you get 100 extra pages:
${link}

Let me know what you think!`);
$('invite-open').addEventListener('click', async () => {
  $('invite').hidden = false;
  $('invite-stats').textContent = '';
  try {
    const r = await api('/api/referral');
    $('invite-link').value = r.link;
    if (!$('invite-text').dataset.edited) $('invite-text').value = inviteText(r.link);
    $('invite-stats').textContent = [
      r.count ? L(`Merci ! ${r.count} collègue${r.count > 1 ? 's' : ''} parrainé${r.count > 1 ? 's' : ''} : ${r.pages} pages gagnées.`, `Thank you! ${r.count} colleague${r.count > 1 ? 's' : ''} referred: ${r.pages} pages earned.`) : '',
      r.pending ? L(`En attente : ${r.pending} collègue${r.pending > 1 ? 's' : ''} (vos 200 pages arrivent dès ${r.pending > 1 ? 'qu’ils auront' : 'qu’il aura'} corrigé 30 pages).`, `Pending: ${r.pending} colleague${r.pending > 1 ? 's' : ''} (your 200 pages arrive once they have marked 30 pages).`) : '',
      !r.count && !r.pending ? L('Personne encore : votre premier parrainage vous donnera 200 pages.', 'No one yet: your first referral earns you 200 pages.') : '',
      r.left < r.reward.max ? L(`Encore ${r.left} parrainage${r.left > 1 ? 's' : ''} possible${r.left > 1 ? 's' : ''}.`, `${r.left} referral${r.left > 1 ? 's' : ''} left.`) : '',
    ].filter(Boolean).join(' ');
  } catch (err) { $('invite-stats').textContent = err.message; }
});
$('invite-text').addEventListener('input', () => { $('invite-text').dataset.edited = '1'; });
const copyFrom = async (btn, text) => {
  const label = btn.textContent;
  try { await navigator.clipboard.writeText(text); btn.textContent = tr('✓ Copié'); } catch { btn.textContent = '—'; }
  setTimeout(() => { btn.textContent = label; }, 2200);
};
$('invite-copy').addEventListener('click', (e) => copyFrom(e.currentTarget, $('invite-text').value));
$('invite-copy-link').addEventListener('click', (e) => copyFrom(e.currentTarget, $('invite-link').value));
document.querySelectorAll('[data-close-invite]').forEach((b) => b.addEventListener('click', () => { $('invite').hidden = true; }));
document.querySelectorAll('[data-open-buy]').forEach((b) => b.addEventListener('click', () => { $('buy').hidden = false; }));
document.querySelectorAll('[data-close-buy]').forEach((b) => b.addEventListener('click', () => { $('buy').hidden = true; }));
document.querySelectorAll('[data-pack]').forEach((b) => b.addEventListener('click', () => buy(b.dataset.pack)));
document.querySelectorAll('[data-close-rel]').forEach((b) => b.addEventListener('click', () => { $('rel-help').hidden = true; }));
// La fenêtre de la clé contient l'essentiel de l'accueil : pas de 2e fenêtre juste après.
document.querySelector('[data-close-newkey]').addEventListener('click', () => { $('newkey').hidden = true; try { localStorage.setItem('ce.welcome', '1'); } catch { /* ignoré */ } maybeWelcome(); });
$('welcome-demo').addEventListener('click', () => { $('welcome').hidden = true; try { localStorage.setItem('ce.welcome', '1'); } catch { /* ignoré */ } loadDemo().catch((e) => banner('err', e.message)); });
$('welcome-ok').addEventListener('click', () => { $('welcome').hidden = true; try { localStorage.setItem('ce.welcome', '1'); } catch { /* ignoré */ } });
$('newkey-copy').addEventListener('click', () => navigator.clipboard?.writeText($('newkey-value').textContent));

window.addEventListener('beforeunload', (e) => {
  if (state.running || (state.results.length && !state.exported)) e.preventDefault();
});

// Réglages de l'enseignant retenus d'une session à l'autre (dans ce navigateur seulement ; aucune donnée d'élève).
// Le corrigé tapé et le nom de l'évaluation ne sont gardés que jusqu'à la fermeture de l'onglet : assez pour corriger
// plusieurs groupes de suite, sans laisser le corrigé sur un ordinateur partagé. « Terminer la session » les efface aussi.
// Le regroupement des pages n'est pas retenu : il repart toujours d'un choix neutre.
const PREF_IDS = ['total', 'per-student', 'whole', 'deep', 'language', 'lang-level', 'pda-year', 'pda-once', 'pda-a', 'pda-b', 'pda-c', 'pda-d', 'pda-cote-mode', 'lang-total', 'lang-per', 'lang-max', 'anon', 'anon-h', 'anon-all', 'out-lang', 'qc'];
const TAB_IDS = ['exam', 'rubric'];
function savePrefs() {
  const prefs = Object.fromEntries(PREF_IDS.map((id) => [id, $(id).type === 'checkbox' ? $(id).checked : $(id).value]));
  prefs.cats = [...document.querySelectorAll('#lang-cats input')].filter((i) => i.checked).map((i) => i.value);
  prefs.anonV = 2;
  try { localStorage.setItem('ce.prefs', JSON.stringify(prefs)); } catch { /* navigation privée */ }
  try { sessionStorage.setItem('ce.tab', JSON.stringify(Object.fromEntries(TAB_IDS.map((id) => [id, $(id).value])))); } catch { /* ignoré */ }
}
function loadPrefs() {
  let prefs = null;
  try { prefs = JSON.parse(localStorage.getItem('ce.prefs') || 'null'); } catch { /* ignoré */ }
  try { const tab = JSON.parse(sessionStorage.getItem('ce.tab') || 'null'); if (tab) TAB_IDS.forEach((id) => { if (tab[id]) $(id).value = tab[id]; }); } catch { /* ignoré */ }
  if (!prefs) return;
  // Masquage du nom activé par défaut (guide du ministère : aucun renseignement personnel envoyé à une IA) :
  // appliqué une fois aussi à qui l'avait laissé décoché avant ; un choix fait ensuite est respecté.
  if (prefs.anonV !== 2) delete prefs.anon;
  for (const id of PREF_IDS) {
    if (prefs[id] == null) continue;
    if ($(id).type === 'checkbox') $(id).checked = !!prefs[id];
    else if ($(id).tagName !== 'SELECT' || [...$(id).options].some((o) => o.value === prefs[id])) $(id).value = prefs[id];
  }
  if (Array.isArray(prefs.cats)) document.querySelectorAll('#lang-cats input').forEach((i) => { i.checked = prefs.cats.includes(i.value); });
}
$('out-lang').value = lang; // par défaut la langue du site ; le choix de l'enseignant est ensuite retenu
// Étape selon la date (calendrier scolaire du Québec) : 1re jusqu'à la mi-novembre, 2e jusqu'à février, 3e ensuite.
// Elle n'est pas mémorisée (absente de PREF_IDS) : elle avance d'elle-même avec l'année scolaire.
{ const d = new Date(), m = d.getMonth() + 1; $('pda-step').value = m >= 8 && (m < 11 || (m === 11 && d.getDate() <= 15)) ? '1' : m >= 11 || m <= 2 ? '2' : '3'; }
loadPrefs(); // le regroupement de départ (pages par élève) se fait avec l'onglet et l'affichage : baseGrouping
$('anon-opts').hidden = !anonymous();
$('consent-link').href = lang === 'en' ? 'consent.html' : 'consentement.html';
for (const id of [...PREF_IDS, ...TAB_IDS]) $(id).addEventListener('change', savePrefs);
['anon', 'anon-h', 'anon-all'].forEach((id) => $(id).addEventListener('change', () => { $('anon-opts').hidden = !anonymous(); renderPages(); }));
document.querySelectorAll('#lang-cats input').forEach((i) => i.addEventListener('change', savePrefs));
['pda-year', 'pda-step'].forEach((id) => $(id).addEventListener('change', () => { pdaOver = {}; savePda(); renderPda(); renderSummary(); }));
$('pda-year').addEventListener('change', () => {
  if (!$('pda-year').value || yearSet) return;
  yearSet = true; try { localStorage.setItem('ce.yearSet', '1'); } catch { /* ignoré */ }
  const v = $('pda-year').value; fillYears(); $('pda-year').value = v; savePrefs(); renderPda();
});
$('lang-level').addEventListener('change', renderPda);
$('out-lang').addEventListener('change', renderPda);
$('pda-reset').addEventListener('click', () => { pdaOver = {}; savePda(); renderPda(); });
renderPda();

// Affichage simple (par défaut) ou avancé : le mode simple cache les réglages fins (classe « adv »), qui restent appliqués.
// Si l'un d'eux n'a pas sa valeur par défaut, une ligne le signale : rien ne change en douce (ex. double correction facturée).
// L'année (boutons du mode simple), l'étape (d'après la date) et le nom de l'évaluation ne sont pas des réglages « cachés ».
// ---------- Mode guidé ----------
// « Guidé » remplace l'ancien mode simple : une question par écran. Le parcours « Corriger un examen » pilote les
// vrais réglages de l'appli (façon de corriger, total, corrigé ou grille, précisions, copies) : seuls les éléments de
// l'étape en cours sont affichés, à leur place habituelle. Les autres tâches ouvrent leur onglet, en version simple.
// « Autonome » : toute la page, avec les réglages avancés.
// Déclarées (hissées) : le résumé et les copies les appellent dès le démarrage, avant cette section.
function isGuided() { return guide.on; }
function guidedExam() { return isGuided() && guide.task === 'examen' && state.kind === 'content'; }
const G_ORDER = ['methode', 'points', 'corrige', 'consignes', 'copies', 'pret'];
const G_SVG = {
  examen: '<rect x="5" y="3.5" width="14" height="17" rx="2"/><path d="M8.5 9l1.5 1.5L13 7.5"/><path d="M8.5 15h7"/>',
  langue: '<path d="M5 5h14M12 5v14"/><path d="M8.5 19h7"/>',
  ortho: '<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0"/>',
  fiche: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/><path d="M15 16.5l1.5 1.5 3-3"/>',
  points: '<path d="M5 7h3M5 12h3M5 17h3"/><path d="M11 7h8M11 12h8M11 17h8"/>',
  grille: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17M3.5 14.5h17M9.5 4.5v15"/>',
  primaire: '<path d="M4 19V8l8-4 8 4v11"/><path d="M9 19v-5h6v5"/><path d="M3 19h18"/>',
  secondaire: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 9h8M8 13h8M8 17h5"/>',
  cegep: '<path d="M2.5 9.5L12 5l9.5 4.5L12 14z"/><path d="M6.5 11.5v4.5c3 2 8 2 11 0v-4.5"/><path d="M21.5 9.5v5"/>',
  guide: '<circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/>',
  autonome: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
  alerte: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17h0"/>',
  lire: '<path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  excel: '<rect x="4" y="3.5" width="16" height="17" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/>',
  imprimer: '<path d="M7 8V3.5h10V8"/><rect x="3" y="8" width="18" height="8.5" rx="2"/><rect x="7" y="13" width="10" height="7.5" rx=".8"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h0"/>',
};
const gIcon = (k, cls = 'g-ico') => h('span', { class: cls, 'aria-hidden': 'true', innerHTML: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${G_SVG[k]}</svg>` });
// Un choix : une grande carte (icône, titre, explication) ; pressed = sélectionné.
const gChoice = (icon, title, sub, onclick, pressed = false, tag = null) => h('button', { type: 'button', class: 'g-choice', 'aria-pressed': String(pressed), onclick },
  gIcon(icon), h('span', {}, h('b', {}, title, tag ? h('span', { class: `g-tag${tag.rec ? ' rec' : ''}`, textContent: tag.text }) : null), h('span', { class: 'g-d', textContent: sub })));
const gHint = (text) => h('p', { class: 'g-hint' }, gIcon('info', 'g-hint-ico'), h('span', { textContent: text }));
const gGrid = () => byGrid();
const gPts = (x) => L(`${fmt(x)} point${x > 1 ? 's' : ''}`, `${fmt(x)} point${x === 1 ? '' : 's'}`);
const gStepName = (k) => [L('La façon de corriger', 'How you grade'), gGrid() ? L('Les pages', 'Pages') : L('Le total et les pages', 'Total and pages'),
  gGrid() ? L('La grille', 'The rubric') : L('Le corrigé', 'The answer key'), L('Les consignes', 'Instructions'), L('Les copies', 'The papers'), L('Vérifier et lancer', 'Check and start')][k];

// Les éléments du mode guidé (en-tête, contenu, navigation) vont dans la section où se trouvent les vrais réglages
// de l'étape : section 1 pour le corrigé et les consignes, section 2 pour les copies, sinon le panneau « guide ».
const gEls = { head: h('div', { class: 'g-el g-head' }), body: h('div', { class: 'g-el g-body' }), nav: h('div', { class: 'g-el g-nav' }) };
let gBannerHome = null; // place d'origine du bandeau des messages (section 2), pour l'y remettre en mode autonome

function gSet(step) {
  guide.step = step;
  gBuild();
  window.scrollTo({ top: 0 });
}
function gTask(task) {
  guide.task = task;
  if (task === 'examen') {
    setKind('content');
    guide.step = state.running ? 'encours' : state.results.some((r) => tabOf(r) === 'content') ? 'resultats' : 'methode';
  } else {
    setKind(task === 'langue' ? 'lang' : task); // langue, ortho, fiche : l'onglet habituel, en version simple
    guide.step = 'libre';
  }
  gBuild();
  window.scrollTo({ top: 0 });
}
const gNext = () => gSet(G_ORDER[G_ORDER.indexOf(guide.step) + 1] || 'pret');
const gBack = () => gSet(guide.step === 'methode' ? 'tache' : G_ORDER[G_ORDER.indexOf(guide.step) - 1] || 'tache');

// Regroupement des pages selon la réponse « pages par élève » : un document par élève (Word, PDF de plusieurs pages)
// reste un élève par fichier ; sinon, des paquets de 1 à 4 pages ; « 5 et plus » : l'appli trouve chaque copie.
function gMode() {
  const docs = [...new Set(state.pages.map((p) => p.file))];
  const multi = docs.filter((f) => state.pages.filter((p) => p.file === f).length > 1 || /\.docx$/i.test(f));
  if ((docs.length > 1 && multi.length === docs.length) || (docs.length === 1 && /\.docx$/i.test(docs[0]))) return 'file';
  const per = Number(guide.per);
  if (per >= 1 && per <= 4) { $('per').value = String(per); return 'fixed'; }
  return 'auto';
}
function gApplyMode() {
  const before = $('mode').value;
  $('mode').value = gMode();
  state.modeChosen = true;
  applyMode();
  if ($('mode').value === 'auto' && before !== 'auto' && state.pages.length > 1) detectCopies(); else renderPages();
}

function gBuild() {
  const app = $('app');
  const guided = isGuided();
  if (!gBannerHome) gBannerHome = { parent: $('banner').parentElement, next: $('banner').nextSibling };
  const wiz = guided && (guide.step === 'tache' || guidedExam());
  app.classList.toggle('guided', guided);
  $('mode-guide').setAttribute('aria-pressed', String(guided));
  $('mode-auto').setAttribute('aria-pressed', String(!guided));
  app.classList.toggle('g-wiz', wiz);
  app.dataset.g = wiz ? guide.step : '';
  $('g-tasks').hidden = !guided || guide.step === 'tache';
  if (!wiz) {
    Object.values(gEls).forEach((el) => el.remove());
    $('guide').hidden = true;
    if ($('banner').parentElement !== gBannerHome.parent) gBannerHome.parent.insertBefore($('banner'), gBannerHome.next);
    return;
  }
  const step = guide.step;
  const host = ['corrige', 'consignes'].includes(step) ? app.querySelector('.s1') : ['copies', 'encours'].includes(step) ? app.querySelector('.s2') : $('guide');
  $('guide').hidden = host !== $('guide');
  const k = G_ORDER.indexOf(step);
  const [q, sub] = gTitles(step);
  gEls.head.replaceChildren(...[
    k >= 0 ? h('div', { class: 'g-prog' }, h('span', {}, L('Corriger un examen · ', 'Grade a test · '), h('b', { textContent: L(`Étape ${k + 1} sur ${G_ORDER.length}`, `Step ${k + 1} of ${G_ORDER.length}`) }), ` : ${gStepName(k)}`),
      h('span', { class: 'g-dots', 'aria-hidden': 'true' }, G_ORDER.map((_, i) => h('i', { class: i < k ? 'done' : i === k ? 'now' : '' })))) : null,
    h('h2', { class: 'g-q', textContent: q }),
    sub ? h('p', { class: 'g-sub', textContent: sub }) : null].filter(Boolean));
  gEls.body.replaceChildren(...gBody(step));
  host.prepend(gEls.head, gEls.body);
  gEls.head.after($('banner')); // les messages de l'appli restent visibles, juste sous la question
  host.append(gEls.nav);
  if (step === 'copies' && !state.pages.length) gApplyMode(); // la caméra suit aussi les pages par élève
  gUpdate();
}

function gTitles(step) {
  const g = gGrid();
  return {
    tache: [L('Que voulez-vous faire aujourd’hui ?', 'What would you like to do today?'), L('Choisissez une tâche : je vous guide pas à pas.', 'Choose a task: I’ll guide you step by step.')],
    methode: [L('Comment ce travail est-il corrigé ?', 'How is this work graded?'), L('Ça change la façon dont l’appli lit votre corrigé.', 'This changes how the app reads your answer key.')],
    points: g ? [L('Combien de pages chaque élève a-t-il remises ?', 'How many pages did each student hand in?'), L('Le total des points viendra de votre grille.', 'The total will come from your rubric.')]
      : [L('Le travail est noté sur combien ?', 'What is the work out of?'), ''],
    corrige: g ? [L('Ajoutez votre grille d’évaluation', 'Add your rubric'), L('Une grille vierge, sans nom d’élève. L’appli la recopie telle quelle (vos critères, vos niveaux, vos points) et vous la montre pour vérification. Elle n’utilise aucune page.', 'A blank rubric, with no student name. The app copies it as is (your criteria, levels and points) and shows it to you to check. It uses no pages.')]
      : [L('Ajoutez votre corrigé', 'Add your answer key'), L('Facultatif, mais la correction sera plus juste. Le corrigé n’utilise aucune page.', 'Optional, but grading will be more accurate. The answer key uses no pages.')],
    consignes: [L('Des consignes pour la correction ?', 'Any grading instructions?'), L('Ce que vous diriez à un collègue qui corrigerait à votre place. Facultatif, mais ça rend la correction plus juste.', 'What you would tell a colleague grading in your place. Optional, but it makes grading more accurate.')],
    copies: [L('Ajoutez les copies des élèves', 'Add the students’ papers'), L('Toute la pile d’un coup : photos, PDF numérisé ou fichiers Word.', 'The whole pile at once: photos, a scanned PDF or Word files.')],
    pret: [L('Tout est prêt', 'Everything is ready'), L('Vérifiez d’un coup d’œil. Touchez « Modifier » pour changer une réponse.', 'Check at a glance. Tap “Change” to change an answer.')],
    encours: [L('Correction en cours…', 'Grading in progress…'), L('Gardez cette page ouverte : les copies corrigées s’affichent au fur et à mesure.', 'Keep this page open: graded papers appear as they are done.')],
    resultats: [state.results.length && state.results.every((r) => r.demo) ? L('Voici un exemple corrigé', 'Here is a graded example') : L('C’est corrigé !', 'All graded!'), ''],
  }[step] || ['', ''];
}

function gBody(step) {
  if (step === 'tache') {
    const lvl = $('lang-level').value;
    const tasks = [
      ['examen', 'examen', L('Corriger un examen ou un travail', 'Grade a test or an assignment'), L('Avec votre corrigé ou votre grille : une note et un commentaire pour chaque élève.', 'With your answer key or rubric: a grade and a comment for each student.')],
      ['langue', 'langue', L('Corriger la langue d’un texte', 'Correct the language of a text'), lvl === 'primaire' ? L('Fautes surlignées et cote selon la Progression des apprentissages.', 'Errors highlighted, with a grade.') : L('Orthographe, accords, ponctuation : fautes surlignées, cote ou nombre de fautes.', 'Spelling, agreement, punctuation: errors highlighted, with a grade or an error count.')],
      orthoAvailable() ? ['ortho', 'ortho', L('Orthopédagogie', 'Remedial teaching'), L('Profil du scripteur, suivi de l’évolution, bilan pour le plan d’intervention.', 'Writer profile, progress tracking, summary for the intervention plan.'), true] : null,
      ficheAvailable() ? ['fiche', 'fiche', L('Fiche d’autocorrection', 'Self-correction sheet'), L('Préparer les fiches des élèves à partir de leurs textes, puis vérifier les fiches remplies.', 'Prepare students’ sheets from their texts, then check the completed sheets.'), true] : null,
    ].filter(Boolean);
    return [h('div', { class: 'g-choices' }, tasks.map(([id, icon, title, sub, beta]) => gChoice(icon, title, sub, () => gTask(id), false, beta ? { text: L('Bêta', 'Beta') } : null)))];
  }
  if (step === 'methode') {
    const pick = (m) => { setMethod(m); gBuild(); };
    const mine = evals.list?.length ? h('button', { type: 'button', class: 'btn ghost', style: 'justify-self:center',
      textContent: L(`Ou reprendre une de mes évaluations sauvegardées (${evals.list.length})`, `Or reuse one of my saved assessments (${evals.list.length})`), onclick: () => evalsShow() }) : null;
    if (!evals.list && state.key) evalsLoad().then((l) => { if (l.length && guide.step === 'methode') gBuild(); }).catch(() => {});
    return [h('div', { class: 'g-choices' },
      gChoice('points', L('Des points par question', 'Points per question'), L('Examen, questionnaire, exercices : chaque question vaut des points.', 'Test, quiz, exercises: each question is worth points.'), () => pick('points'), !gGrid()),
      gChoice('grille', L('Avec une grille', 'With a rubric'), L('Rédaction, projet, oral : des critères et des niveaux (A, B, C…).', 'Essay, project, oral: criteria and levels (A, B, C…).'), () => pick('grid'), gGrid())),
      ...(mine ? [mine] : [])]; // pas d'évaluation sauvegardée : rien (un null s'afficherait « null »)
  }
  if (step === 'points') {
    const out = [];
    if (!gGrid()) {
      const total = h('input', { id: 'g-total', class: 'g-num', type: 'number', min: '1', max: '1000', inputmode: 'decimal', value: $('total').value, 'aria-label': L('Total des points', 'Total points'),
        oninput: (e) => { $('total').value = e.target.value; $('total').dispatchEvent(new Event('input')); paint(); } });
      const chips = h('div', { class: 'g-chips' }, ['10', '20', '25', '50', '100'].map((v) => h('button', { type: 'button', class: 'g-chip', textContent: v,
        onclick: () => { total.value = v; total.dispatchEvent(new Event('input')); } })));
      const paint = () => chips.querySelectorAll('.g-chip').forEach((c) => c.setAttribute('aria-pressed', String(c.textContent === total.value)));
      paint();
      out.push(chips, h('div', { class: 'g-numrow' }, total, h('span', { textContent: L('points', 'points') })),
        h('h3', { class: 'g-q2', textContent: L('Combien de pages chaque élève a-t-il remises ?', 'How many pages did each student hand in?') }));
    }
    const pages = h('div', { class: 'g-chips' }, [['1', '1'], ['2', '2'], ['3', '3'], ['4', '4'], ['5', L('5 et plus', '5 or more')]].map(([v, t]) => h('button', { type: 'button', class: 'g-chip', textContent: t, 'aria-pressed': String(guide.per === v),
      onclick: () => { guide.per = v; try { localStorage.setItem('ce.guidePer', v); } catch { /* ignoré */ } if (state.pages.length) gApplyMode(); gBuild(); } })));
    out.push(pages, gHint(guide.per === '5' ? L('Nombre de pages variable : l’appli trouvera elle-même où commence chaque copie.', 'Varying number of pages: the app will find where each paper starts.')
      : L('Avec le nombre de pages, l’appli sépare les copies toute seule quand vous ajoutez toute la pile d’un coup.', 'With the number of pages, the app separates the papers when you add the whole pile at once.')));
    return out;
  }
  if (step === 'consignes') {
    const list = gGrid() ? L(['Ne pas pénaliser la langue (évaluée à part)', 'Être exigeant sur les arguments', 'Commentaires courts', 'Tutoyer l’élève'], ['Don’t penalize language (graded separately)', 'Be demanding on arguments', 'Short comments', 'Encouraging tone'])
      : L(['Points partiels permis', 'Accepter les réponses équivalentes', 'Ne pas pénaliser l’orthographe', 'Commentaires courts', 'Tutoyer l’élève'], ['Partial credit allowed', 'Accept equivalent answers', 'Don’t penalize spelling', 'Short comments', 'Encouraging tone']);
    const lines = () => $('rubric').value.split('\n').map((x) => x.trim()).filter(Boolean);
    const chips = h('div', { class: 'g-chips multi' }, list.map((c) => h('button', { type: 'button', class: 'g-chip', textContent: c, 'aria-pressed': String(lines().includes(c)),
      onclick: () => {
        const cur = $('rubric').value.split('\n');
        const i = cur.findIndex((x) => x.trim() === c);
        if (i >= 0) cur.splice(i, 1); else { if (cur.length && !cur.at(-1).trim()) cur.pop(); cur.push(c); }
        $('rubric').value = cur.join('\n').replace(/^\n+/, '');
        $('rubric').dispatchEvent(new Event('input'));
      } })));
    return [h('p', { class: 'g-small', textContent: L('Touchez pour ajouter :', 'Tap to add:') }), chips];
  }
  if (step === 'pret') return [h('div', { class: 'g-recap', id: 'g-recap' }), h('p', { class: 'g-cost', id: 'g-cost' })];
  if (step === 'resultats') {
    const res = state.results.filter((r) => tabOf(r) === 'content');
    const flagged = res.filter((r) => r.flags?.length);
    const left = state.pages.length && !state.running ? bundles().length : 0; // copies restées dans la pile : échec ou arrêt
    const act = (icon, title, sub, onclick, primary = false) => h('button', { type: 'button', class: `btn g-act${primary ? ' primary' : ''}`, onclick }, gIcon(icon, 'g-act-ico'), h('b', { textContent: title }), h('small', { textContent: sub }));
    const toCards = () => setTimeout(() => (document.querySelector('#cards .card.flag') || $('cards')).scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
    return [
      h('p', { class: 'g-sub', textContent: res.every((r) => r.demo) ? L('Rien n’a été décompté. À votre tour : « Ajouter mes copies ».', 'Nothing was used. Your turn: “Add my papers”.')
        : L('Les notes sont des propositions : tout est modifiable.', 'Grades are suggestions: everything can be changed.') }), // le nombre de copies est dans le message de l'appli, juste au-dessus
      h('h3', { class: 'g-q2', textContent: L('Et maintenant ?', 'What next?') }),
      h('div', { class: 'g-acts' },
        left ? act('alerte', left > 1 ? L(`Corriger les ${left} copies restantes`, `Grade the ${left} remaining papers`) : L('Corriger la copie restante', 'Grade the remaining paper'),
          left > 1 ? L('Elles n’ont pas pu être corrigées (réseau, photo illisible) ou la correction a été arrêtée : vous pouvez les relancer.', 'They could not be graded (network, unreadable photo) or grading was stopped: you can try again.')
            : L('Elle n’a pas pu être corrigée (réseau, photo illisible) ou la correction a été arrêtée : vous pouvez la relancer.', 'It could not be graded (network, unreadable photo) or grading was stopped: you can try again.'),
          () => gSet('pret'), true) : null,
        flagged.length ? act('alerte', L(`Vérifier ${flagged.length > 1 ? `les ${flagged.length} copies signalées` : 'la copie signalée'}`, `Check the ${flagged.length > 1 ? `${flagged.length} flagged papers` : 'flagged paper'}`), L('Elles sont marquées ⚠︎ dans la liste ci-dessous.', 'They are marked ⚠︎ in the list below.'),
          () => { flagged.forEach((r) => state.open.add(r.id)); renderResults(); toCards(); }, !left)
          : act('lire', L('Relire les copies corrigées', 'Review the graded papers'), L('Touchez une copie pour voir le détail de sa note.', 'Tap a paper to see how it was graded.'), () => toCards(), !left),
        act('excel', L('Télécharger les notes (Excel)', 'Download the grades (Excel)'), L('Pour votre carnet de notes. Rien n’est conservé ici : téléchargez avant de partir.', 'For your gradebook. Nothing is kept here: download before you leave.'), () => $('export').click()),
        act('imprimer', L('Imprimer les copies corrigées', 'Print the graded papers'), L('Pour les remettre aux élèves.', 'To hand back to students.'), () => $('print-all').click()),
        act('imprimer', L('Télécharger en PDF', 'Download as PDF'), L('Un fichier avec les copies corrigées, à envoyer aux élèves ou à garder.', 'A file with the graded papers, to send to students or keep.'), () => $('pdf-all').click()),
        res.some((r) => !r.demo) ? act('grille', evals.cur ? L('Sauvegarder les changements', 'Save changes') : L('Sauvegarder cette évaluation', 'Save this assessment'),
          L('Le corrigé, la grille, les consignes et vos commentaires types, pour la prochaine fois. Rien des copies.', 'The answer key, rubric, instructions and your reusable comments, for next time. Nothing from the papers.'), evalsSaveShow) : null,
        res.some((r) => !r.demo) ? act('examen', L('Corriger un autre groupe', 'Grade another group'), L('Même corrigé, même grille, mêmes consignes : ajoutez seulement les copies.', 'Same answer key, rubric and instructions: just add the papers.'), () => endSession(true)) : null),
    ];
  }
  return [];
}

// Mise à jour légère (appelée par renderSummary) : boutons, récapitulatif, passage à « en cours » puis aux résultats.
function gUpdate() {
  if (!isGuided() || !$('app').classList.contains('g-wiz')) return;
  const step = guide.step;
  // Correction lancée depuis le parcours : l'écran « en cours ». Ailleurs (le menu des tâches, par exemple), on n'y ramène pas.
  if (guidedExam() && state.running && ['pret', 'copies'].includes(step)) { gSet('encours'); return; }
  if (step === 'encours' && !state.running) { gSet(state.results.some((r) => tabOf(r) === 'content') ? 'resultats' : 'copies'); return; }
  const nav = [];
  const btn = (text, cls, onclick, disabled = false) => h('button', { type: 'button', class: `btn ${cls}`, textContent: text, disabled, onclick });
  const back = btn(L('Retour', 'Back'), 'ghost', gBack);
  const n = state.pages.length, list = bundles();
  if (step === 'methode') nav.push(back, btn(L('Suivant', 'Next'), 'primary', gNext));
  else if (step === 'points') nav.push(back, btn(L('Suivant', 'Next'), 'primary', gNext, !(gGrid() || Number($('total').value) > 0)));
  else if (step === 'corrige') {
    const has = gGrid() ? !!state.grid : state.rubricPages.length > 0;
    nav.push(back, btn(state.reading ? L('Lecture de la grille…', 'Reading the rubric…') : has || (gGrid() && state.rubricPages.length) ? L('Suivant', 'Next')
      : gGrid() ? L('Je la taperai à l’étape suivante', 'I’ll type it in the next step') : L('Continuer sans corrigé', 'Continue without a key'), 'primary', gNext, !!state.reading));
  } else if (step === 'consignes') {
    nav.push(back, btn($('rubric').value.trim() ? L('Suivant', 'Next') : L('Pas de consignes', 'No instructions'), 'primary', () => {
      // Grille tapée à la main (aucune photo de grille) : l'appli la lit avant la correction.
      if (gGrid() && !state.grid && !state.reading && !state.rubricPages.length && $('rubric').value.trim()) makeGrid();
      gNext();
    }));
    gEls.body.querySelectorAll('.g-chip').forEach((c) => c.setAttribute('aria-pressed', String($('rubric').value.split('\n').map((x) => x.trim()).includes(c.textContent))));
  } else if (step === 'copies') nav.push(back, btn(state.detecting ? L('Un instant…', 'One moment…') : L('Suivant', 'Next'), 'primary', gNext, !n || state.detecting));
  else if (step === 'pret') {
    gRecap();
    const run = $('run');
    const why = state.detecting ? L('Analyse des copies en cours…', 'Analyzing the papers…') : state.reading ? L('Lecture de la grille…', 'Reading the rubric…')
      : gGrid() && !state.grid ? L('Il manque la grille : ajoutez-la à l’étape 3, ou tapez-la à l’étape 4.', 'The rubric is missing: add it in step 3, or type it in step 4.')
      : !n ? L('Ajoutez d’abord les copies (étape 5).', 'Add the papers first (step 5).') : run.textContent;
    const label = list.length > 1 ? L(`Corriger les ${list.length} copies`, `Grade the ${list.length} papers`) : L('Corriger la copie', 'Grade the paper');
    nav.push(back, btn(label, 'primary big', () => run.click(), run.disabled));
    if (run.disabled && n) nav.push(h('p', { class: 'g-why', textContent: why }));
  } else if (step === 'resultats' && state.results.length && state.results.every((r) => r.demo)) {
    // Exemple : on le retire et on revient aux copies, sans effacer le corrigé ni les consignes déjà donnés.
    nav.push(btn(L('Toutes les tâches', 'All tasks'), 'ghost', () => gSet('tache')), btn(L('Ajouter mes copies', 'Add my papers'), 'primary', () => {
      state.results = state.results.filter((r) => !r.demo); state.open = new Set(); banner(); renderResults(); gSet('copies');
    }));
  } else if (step === 'resultats') {
    nav.push(btn(L('Corriger un autre travail', 'Grade another assignment'), 'ghost', () => {
      if (state.results.some((r) => !r.demo) && !state.exported && !confirm(L('Les notes n’ont pas été téléchargées. Tout effacer quand même et corriger un autre travail ?', 'The grades were not downloaded. Erase everything anyway and grade another assignment?'))) return;
      finishSession(false); banner(); gSet('methode');
    }), btn(L('Toutes les tâches', 'All tasks'), '', () => gSet('tache')));
  }
  gEls.nav.replaceChildren(...nav);
  gEls.nav.hidden = !nav.length;
}

function gRecap() {
  const box = $('g-recap');
  if (!box) return;
  const n = state.pages.length, list = bundles();
  const gridSum = state.grid ? state.grid.reduce((a, c) => a + (Number(c.max) || 0), 0) : 0;
  const per = guide.per === '5' ? L('nombre de pages variable', 'varying number of pages') : L(`${pl(Number(guide.per), 'page', 'pages')} par élève`, `${guide.per} page${guide.per === '1' ? '' : 's'} per student`);
  const rub = $('rubric').value.split('\n').map((x) => x.trim()).filter(Boolean);
  const row = (k, v, step) => h('div', { class: 'g-row' }, h('span', { class: 'k', textContent: k }), h('b', { textContent: v }),
    h('button', { type: 'button', class: 'linklike', textContent: L('Modifier', 'Change'), onclick: () => gSet(step) }));
  box.replaceChildren(
    row(L('Façon de corriger', 'Grading'), gGrid() ? L('Avec une grille', 'With a rubric') : L('Des points par question', 'Points per question'), 'methode'),
    row(L('Total', 'Total'), `${gGrid() ? (state.grid ? L(`${gPts(gridSum)} (selon la grille)`, `${gPts(gridSum)} (from the rubric)`) : L('selon la grille', 'from the rubric')) : gPts(Number($('total').value) || 0)} · ${per}`, 'points'),
    gGrid() ? row(L('Grille', 'Rubric'), state.reading ? L('Lecture en cours…', 'Reading…') : state.grid ? L(`${pl(state.grid.length, 'critère', 'critères')}, sur ${gPts(gridSum)}`, `${state.grid.length} criteri${state.grid.length > 1 ? 'a' : 'on'}, out of ${gPts(gridSum)}`) : L('Manquante', 'Missing'), 'corrige')
      : row(L('Corrigé', 'Answer key'), state.rubricPages.length ? L(`Ajouté (${pl(state.rubricPages.length, 'page', 'pages')})`, `Added (${state.rubricPages.length} page${state.rubricPages.length > 1 ? 's' : ''})`) : L('Aucun : l’appli corrigera à partir des questions', 'None: the app will grade from the questions'), 'corrige'),
    row(L('Consignes', 'Instructions'), rub.length ? rub.join(' · ') : L('Aucune', 'None'), 'consignes'),
    gAdvRow(row),
    row(L('Copies', 'Papers'), n ? L(`${pl(list.length, 'copie', 'copies')} · ${pl(n, 'page', 'pages')}`, `${list.length} paper${list.length > 1 ? 's' : ''} · ${n} page${n > 1 ? 's' : ''}`) : L('Aucune', 'None'), 'copies'));
  const cost = n * ($('deep').value === '1' ? 2 : 1);
  $('g-cost').replaceChildren(...(n ? [L('Cette correction utilisera ', 'This grading will use '), h('b', { textContent: L(pl(cost, 'page', 'pages'), `${cost} page${cost > 1 ? 's' : ''}`) }),
    ...(state.pagesLeft != null ? [L('. Il vous en restera ', '. You will have '), h('b', { textContent: String(Math.max(0, state.pagesLeft - cost)) }), L('.', ' left.')] : ['.'])] : []));
}

// Réglages fins changés en mode autonome (ils restent appliqués) : une ligne du récapitulatif les rappelle.
function gAdvRow(row) {
  if (advControls().every(isDefault)) return '';
  const on = [$('deep').value === '1' ? L('correction approfondie (2 pages par page)', 'in-depth grading (2 pages per page)') : null,
    $('whole').value === '1' ? L('points entiers seulement', 'whole points only') : null,
    $('language').checked ? L('orthographe comptée dans la note', 'spelling counted in the grade') : null].filter(Boolean);
  return h('div', { class: 'g-row' }, h('span', { class: 'k', textContent: L('Autres réglages', 'Other settings') }),
    h('b', { textContent: on.length ? on.join(' · ') : L('modifiés en mode autonome', 'changed in independent mode') }),
    h('button', { type: 'button', class: 'linklike', textContent: L('Modifier', 'Change'), onclick: () => { toAdvanced(); $('app').querySelector('.s1').scrollIntoView({ behavior: 'smooth', block: 'start' }); } }));
}

// Première arrivée avec la clé : le niveau (s'il n'a pas été choisi sur l'accueil), puis guidé ou autonome.
// Ces choix sont retenus ; ils se changent en tout temps en haut de la page.
let gAskLevel = false;
function showOnboard() {
  const box = h('div', { class: 'modal g-onboard', id: 'g-onboard' });
  const panel = h('div', { class: 'panel stack' });
  box.append(panel);
  const done = (adv) => {
    try { localStorage.setItem('ce.onboard', '1'); } catch { /* ignoré */ }
    box.remove();
    setGuided(!adv);
    if (adv) maybeWelcome();
    else { try { localStorage.setItem('ce.welcome', '1'); } catch { /* ignoré */ } if (guide.step === 'libre') gBuild(); else gSet('tache'); } // arrivé par le lien de l'orthopédagogie : il y reste
  };
  const modeScreen = () => panel.replaceChildren(
    h('h2', { textContent: L('Comment voulez-vous travailler ?', 'How would you like to work?') }),
    h('p', { class: 'g-sub', textContent: L('Vous pourrez changer d’idée en tout temps, en haut de la page.', 'You can change your mind at any time, at the top of the page.') }),
    h('div', { class: 'g-choices' },
      gChoice('guide', L('Guidé', 'Guided'), L('Je vous pose quelques questions, une à la fois, et je vous montre quoi faire.', 'I ask you a few questions, one at a time, and show you what to do.'), () => done(false), false, { text: L('Pour commencer', 'To start'), rec: true }),
      gChoice('autonome', L('Autonome', 'Independent'), L('Toutes les options sur une seule page.', 'All the options on a single page.'), () => done(true))));
  if (gAskLevel) {
    panel.replaceChildren(
      h('h2', { textContent: L('Bienvenue ! Vous enseignez…', 'Welcome! You teach…') }),
      h('p', { class: 'g-sub', textContent: L('L’appli s’adapte à votre niveau : exemples, barèmes et options. Vous pourrez le changer en tout temps.', 'The app adapts to your level: examples, scales and options. You can change it at any time.') }),
      h('div', { class: 'g-choices three' }, [['primaire', L('au primaire', 'Elementary')], ['secondaire', L('au secondaire', 'Middle & high school')], ['cegep', L('au cégep', 'Post-secondary')]].map(([n, t]) =>
        h('button', { type: 'button', class: 'g-choice big', onclick: () => { setNiveau(n, false); modeScreen(); } }, gIcon(n), h('b', { textContent: t })))));
  } else modeScreen();
  document.body.append(box);
}
function setGuided(on, adv) {
  guide.on = on;
  try { localStorage.setItem('ce.mode', on ? 'guide' : 'auto'); } catch { /* ignoré */ }
  if (on) { guide.step = 'tache'; setUiMode(false); }
  else {
    let sub = null;
    try { sub = localStorage.getItem('ce.ui'); } catch { /* ignoré */ }
    // Copies déjà regroupées dans le parcours : le mode autonome reprend la réponse (pages par élève).
    if (state.pages.length && guide.task === 'examen' && guide.per !== '5') $('per-student').value = guide.per;
    setUiMode(adv ?? sub === 'adv');
  }
  window.scrollTo({ top: 0 });
}
// « Modifier les réglages » : les réglages fins sont en mode autonome, affichage avancé.
function toAdvanced() {
  if (guide.on) { steps.more = true; setGuided(false, true); }
  else if (stepsOn()) { steps.more = true; setUiMode(true); }
  else setUiMode(true);
}
$('mode-guide').addEventListener('click', () => { if (!guide.on) setGuided(true); });
$('mode-auto').addEventListener('click', () => { if (guide.on) setGuided(false); });
$('g-tasks').addEventListener('click', () => gSet('tache'));
$('rubric').addEventListener('input', () => gUpdate());

// ---------- Mode autonome en trois étapes ----------
// Une section à la fois : 1. l'évaluation (ou les élèves, en langue), 2. les copies, 3. les résultats. La barre du haut
// montre où on en est ; on clique pour revenir. Les réglages fins sont repliés (« Plus d'options »). Pas d'écran
// d'attente : « Corriger » ouvre les résultats, les copies arrivent une à une. « Ancienne présentation » remet tout sur
// une page, avec Simple / Avancé. L'orthopédagogie garde son tableau de bord.
function stepsOn() { return !guide.on && !steps.classic && !(ortho && state.kind === 'lang'); }
// Affichage simple ou avancé selon le mode : guidé, toujours simple ; trois étapes : l'essentiel (la langue a son
// affichage simple), « Plus d'options » ouvre le reste ; ancienne présentation : le choix de l'enseignant.
function uiFor(adv) {
  if (guide.on) return false;
  if (stepsOn()) return state.kind === 'content' || steps.more;
  return adv;
}
let stHome = null; // place d'origine de la barre de progression et de l'encadré « ailleurs » (section 2)
const stEls = { nav1: h('div', { class: 'st-nav' }), nav2: h('div', { class: 'st-nav' }), res: h('div', { class: 'st-res' }) };
function stGo(n) {
  if (n === 3 && !state.results.some((r) => tabOf(r) === curTab()) && !state.running) { banner('info', L('Lancez d’abord la correction (étape 2).', 'Start the grading first (step 2).')); return; }
  steps.step = n;
  stBuild();
  window.scrollTo({ top: 0 });
}
function stMissing() {
  if (state.noLevel) return L('Choisissez d’abord votre niveau, en haut de la page.', 'First choose your level, at the top of the page.');
  if (state.kind === 'content') {
    if (byGrid()) { if (state.reading) return L('Lecture de la grille…', 'Reading the rubric…'); if (!state.grid) return L('Ajoutez votre grille (ou tapez-la, puis « Lire la grille »).', 'Add your rubric (or type it, then read it).'); }
    else if (!(Number($('total').value) > 0)) return L('Indiquez le total des points.', 'Enter the total points.');
    if (!(Number($('per-student').value) >= 1)) return L('Indiquez le nombre de pages par élève.', 'Enter the number of pages per student.');
  } else if (isPda() && !$('pda-year').value) return L('Choisissez l’année de vos élèves.', 'Choose your students’ grade.');
  return '';
}
function stBuild() {
  const app = $('app'), on = stepsOn();
  app.classList.toggle('steps', on);
  app.classList.toggle('more', on && steps.more);
  app.dataset.sstep = on ? String(steps.step) : '';
  $('steps-bar').hidden = !on;
  $('pres-toggle').hidden = guide.on;
  $('pres-toggle').textContent = steps.classic ? L('Nouvelle présentation (3 étapes)', 'New layout (3 steps)') : L('Ancienne présentation', 'Previous layout');
  if (!gBannerHome) gBannerHome = { parent: $('banner').parentElement, next: $('banner').nextSibling };
  if (!stHome) stHome = { parent: $('progress').parentElement, next: $('progress').nextSibling, elsewhere: [$('elsewhere').parentElement, $('elsewhere').nextSibling] };
  if (!on) {
    Object.values(stEls).forEach((el) => el.remove());
    if ($('progress').parentElement !== stHome.parent) stHome.parent.insertBefore($('progress'), stHome.next);
    if ($('elsewhere').parentElement !== stHome.elsewhere[0]) stHome.elsewhere[0].insertBefore($('elsewhere'), stHome.elsewhere[1]);
    if (!app.classList.contains('g-wiz') && $('banner').parentElement !== gBannerHome.parent) gBannerHome.parent.insertBefore($('banner'), gBannerHome.next);
    stSplit();
    return;
  }
  const sec = app.querySelector(`.s${steps.step}`);
  // Messages de l'appli : dans la section affichée, sous son titre ; la progression de la correction, aux résultats.
  sec.querySelector(':scope > .band').after($('banner'));
  $('banner').after($('elsewhere')); // résultats d'un autre onglet : visible à chaque étape
  if (steps.step === 3) { sec.querySelector(':scope > .band').after($('progress')); $('progress').after(stEls.res); }
  else if ($('progress').parentElement !== stHome.parent) stHome.parent.insertBefore($('progress'), stHome.next);
  app.querySelector('.s1').append(stEls.nav1);
  app.querySelector('.s2').append(stEls.nav2);
  if (steps.step !== 3) stEls.res.remove();
  $('adv-note').hidden = steps.more || state.kind !== 'content' || advControls().every(isDefault);
  stUpdate();
  stSplit();
}
// Mise à jour légère (appelée par renderSummary) : barre des étapes, boutons, passage aux résultats.
function stUpdate() {
  if (!stepsOn() || !$('app').classList.contains('steps')) return;
  if (state.running && steps.step === 2) { stGo(3); return; } // « Corriger » : les résultats s'ouvrent tout de suite
  const mine = state.results.filter((r) => tabOf(r) === curTab());
  const fv = ficheVerify(), fp = ficheOn() && !fv;
  const t1 = state.kind === 'content' ? L('Votre évaluation', 'Your assessment') : fiche ? L('La fiche', 'The sheet') : L('Vos élèves', 'Your students');
  const t2 = fv ? L('Les fiches remplies', 'Completed sheets') : state.kind === 'lang' ? L('Les textes', 'The texts') : L('Les copies', 'The papers');
  $('st-t1').textContent = t1; $('st-t2').textContent = t2; $('st-t3').textContent = fp ? L('Les fiches', 'The sheets') : L('Résultats', 'Results');
  const miss = stMissing();
  const done = { 1: !miss, 2: state.pages.length > 0 || mine.length > 0, 3: false };
  document.querySelectorAll('#steps-bar [data-step]').forEach((b) => {
    const i = Number(b.dataset.step);
    b.classList.toggle('now', i === steps.step);
    b.classList.toggle('done', i !== steps.step && done[i] && i < 3);
    b.classList.toggle('locked', i === 3 && !mine.length && !state.running);
    b.querySelector('.c').textContent = i !== steps.step && done[i] && i < 3 ? '✓' : String(i);
  });
  document.querySelectorAll('#steps-bar .ln').forEach((l, k) => l.classList.toggle('done', steps.step > k + 1));
  const prog = $('progress-count').textContent;
  $('st-live').textContent = state.running && prog ? ` · ${prog}` : '';
  const btn = (text, cls, onclick, disabled = false) => h('button', { type: 'button', class: `btn ${cls}`, textContent: text, disabled, onclick });
  const more = btn(steps.more ? L('Moins d’options ▴', 'Fewer options ▴') : L('Plus d’options ▾', 'More options ▾'), 'ghost small st-more', () => { steps.more = !steps.more; setUiMode(true); });
  stEls.nav1.replaceChildren(more, btn(L(`Suivant : ${t2.toLowerCase()}`, `Next: ${t2.toLowerCase()}`), 'primary', () => stGo(2), !!miss),
    miss ? h('p', { class: 'st-why', textContent: miss }) : '');
  stEls.nav2.replaceChildren(btn(L('Retour', 'Back'), 'ghost', () => stGo(1)), more.cloneNode(true));
  stEls.nav2.lastChild.onclick = more.onclick;
  const checked = mine.filter((r) => r.checked).length;
  stEls.res.replaceChildren(h('span', { class: 'st-count', textContent: mine.length ? L(`${checked} / ${mine.length} vérifiée${mine.length > 1 ? 's' : ''}`, `${checked} / ${mine.length} checked`) : '' }),
    btn(fv ? L('Ajouter des fiches', 'Add sheets') : state.kind === 'lang' ? L('Ajouter des textes', 'Add texts') : L('Ajouter des copies', 'Add papers'), 'small', () => stGo(2), state.running));
}
// Résultats en deux colonnes (ordinateur) : la liste à gauche, la copie choisie à droite.
function stSplit() {
  const pane = $('st-pane'), app = $('app');
  const on = stepsOn() && steps.step === 3 && matchMedia('(min-width: 1100px)').matches;
  const cards = on ? [...$('cards').querySelectorAll(':scope > .card')] : [];
  app.classList.toggle('st-split', on && cards.length > 0); // « split » est déjà le bouton ✂ entre deux pages
  if (!on || !cards.length) { pane.hidden = true; pane.replaceChildren(); return; }
  let sel = cards.find((c) => state.open.has(c.dataset.id));
  if (!sel) { sel = cards[0]; state.open = new Set([sel.dataset.id]); }
  cards.forEach((c) => c.classList.toggle('sel', c === sel));
  const body = sel.querySelector(':scope > .card-body');
  if (body) { body.hidden = false; pane.replaceChildren(body); }
  pane.hidden = false;
}
// « Marquer comme vérifiée » : la copie suivante non vérifiée s'ouvre.
function stCheck(r) {
  r.checked = !r.checked;
  if (r.checked) {
    const list = shownResults(), i = list.indexOf(r);
    const next = list.slice(i + 1).find((x) => !x.checked) || list.find((x) => !x.checked && x !== r);
    if (next) state.open = new Set([next.id]);
  }
  renderResults();
}
// Niveau pas encore choisi (première visite) : avertissement, et la barre des niveaux est mise en évidence.
function levelWarn() {
  $('lvl-warn').hidden = !state.noLevel;
  document.querySelector('.levelbar')?.classList.toggle('need', !!state.noLevel);
}
document.querySelectorAll('#steps-bar [data-step]').forEach((b) => b.addEventListener('click', () => stGo(Number(b.dataset.step))));
$('pres-toggle').addEventListener('click', () => {
  steps.classic = !steps.classic;
  try { localStorage.setItem('ce.pres', steps.classic ? 'classique' : 'etapes'); } catch { /* ignoré */ }
  let sub = null;
  try { sub = localStorage.getItem('ce.ui'); } catch { /* ignoré */ }
  setUiMode(steps.classic ? sub === 'adv' : true);
  window.scrollTo({ top: 0 });
});
addEventListener('resize', () => { if (stepsOn() && steps.step === 3) renderResults(); });

function advControls() { return [...document.querySelectorAll('.adv input, .adv select')].filter((el) => !['pda-year', 'pda-step', 'exam'].includes(el.id) && !el.closest('#pda-list')); } // notions : leur défaut dépend de l'année
function isDefault(el) { return (el.id === 'out-lang' ? el.value === lang
  : el.type === 'checkbox' ? el.checked === el.defaultChecked
  : el.tagName === 'SELECT' ? el.value === ([...el.options].find((o) => o.defaultSelected) || el.options[0])?.value
  : el.value === el.defaultValue); }
function setUiMode(adv) {
  adv = uiFor(adv);
  $('app').classList.toggle('ui-simple', !adv);
  $('app').dataset.kind = state.kind;
  const simple = !adv && state.kind === 'content';
  $('step2-no').textContent = simple ? '1' : '2';
  $('step3-no').textContent = simple ? '2' : '3';
  $('step1-title').textContent = tr(state.kind === 'lang' ? (adv ? 'Paramètres de la correction de la langue' : 'Vos élèves') : 'Paramètres de l’évaluation');
  $('step2-title').textContent = tr(simple ? 'Copies, corrigé ou grille' : state.kind === 'lang' ? 'Les copies' : 'Insérer les copies');
  orthoTitles(); // orthopédagogie : un tableau de bord plutôt que trois étapes, des titres selon la tâche
  $('ui-simple').setAttribute('aria-pressed', String(!adv));
  $('ui-adv').setAttribute('aria-pressed', String(adv));
  $('adv-note').hidden = adv || advControls().every(isDefault);
  if (!guide.on && steps.classic) { try { localStorage.setItem('ce.ui', adv ? 'adv' : 'simple'); } catch { /* ignoré */ } }
  baseGrouping();
  renderPages(); // le mode simple cache les pages et la section 1 de la correction des copies
  gBuild();
  stBuild();
}
function uiAdv() { return !$('app').classList.contains('ui-simple'); } // déclarée (hissée) : appelée avant cette ligne au démarrage
$('ui-simple').addEventListener('click', () => setUiMode(false));
$('ui-adv').addEventListener('click', () => setUiMode(true));
$('adv-show').addEventListener('click', (e) => { e.preventDefault(); toAdvanced(); });
// Téléphone : Guide, achat, changement de clé et langue dans un menu ; le solde reste visible (et mène à l'achat).
$('top-menu').addEventListener('click', () => { const open = document.querySelector('.top-actions').classList.toggle('open'); $('top-menu').setAttribute('aria-expanded', String(open)); });
$('balance').addEventListener('click', () => { if (!$('buy-open').hidden) $('buy-open').click(); });
$('lang-to-adv').addEventListener('click', (e) => { e.preventDefault(); toAdvanced(); $('lang-settings').scrollIntoView({ behavior: 'smooth', block: 'start' }); });
$('to-adv').addEventListener('click', (e) => { e.preventDefault(); toAdvanced(); $('app').querySelector('.s1').scrollIntoView({ behavior: 'smooth', block: 'start' }); });
advControls().forEach((el) => el.addEventListener('change', () => setUiMode(uiAdv())));
let savedUi = null;
try { savedUi = localStorage.getItem('ce.ui'); } catch { /* ignoré */ }
setUiMode(!guide.on && savedUi === 'adv'); // mode guidé : toujours l'affichage simple

// ---------- Démarrage ----------

applyMethod();
try { if (localStorage.getItem('ce.kind') === 'lang') setKind(ortho ? 'ortho' : fiche ? 'fiche' : 'lang'); } catch { /* ignoré */ }

// Niveau d'enseignement (« Vous enseignez au ») : choisi sur l'accueil (app.html?niveau=…) ou ici, retenu sur l'appareil.
// Il règle le niveau de la correction de la langue ; au primaire, l'appli s'ouvre sur la correction de la langue.
function setNiveau(n, fromChoice) {
  if (!['primaire', 'secondaire', 'cegep'].includes(n)) return;
  state.noLevel = false;
  try { localStorage.setItem('ce.niveau', n); } catch { /* ignoré */ }
  levelWarn();
  document.querySelectorAll('.lvl-seg button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.niveau === n)));
  $('lang-level').value = n;
  if (ortho && !orthoAvailable()) setKind('lang'); // pas d'orthopédagogie au cégep (la Progression ne s'y applique pas)
  if (fiche && !ficheAvailable()) setKind('lang'); // la fiche d'autocorrection est un outil du cégep
  if (fromChoice && n === 'primaire' && state.kind === 'content' && !isGuided()) setKind('lang');
  renderOrtho();
  savePrefs(); renderPda(); renderSummary();
  if (isGuided() && guide.step === 'tache') gBuild();
}
document.querySelectorAll('.lvl-seg button').forEach((b) => b.addEventListener('click', () => setNiveau(b.dataset.niveau, true)));
try { $('ortho-focus').value = localStorage.getItem('ce.orthoFocus') || ''; } catch { /* ignoré */ }
// Conditions de rédaction de la séance : cochées d'avance sur chaque texte analysé, modifiables élève par élève.
{
  const btns = [...document.querySelectorAll('#ortho-conds [data-cond]')];
  let saved = [];
  try { saved = JSON.parse(localStorage.getItem('ce.orthoConds') || '[]'); } catch { /* ignoré */ }
  const paint = (on) => btns.forEach((b) => b.setAttribute('aria-pressed', String(on.includes(b.dataset.cond))));
  paint(saved);
  btns.forEach((b) => b.addEventListener('click', () => {
    let on = orthoConditions();
    const c = b.dataset.cond;
    on = on.includes(c) ? on.filter((x) => x !== c) : c === 'Sans aide' ? ['Sans aide'] : [...on.filter((x) => x !== 'Sans aide'), c];
    paint(on);
    try { localStorage.setItem('ce.orthoConds', JSON.stringify(on)); } catch { /* ignoré */ }
  }));
}
$('ortho-focus').addEventListener('input', () => { try { localStorage.setItem('ce.orthoFocus', $('ortho-focus').value); } catch { /* ignoré */ } });
{
  const asked = new URLSearchParams(location.search).get('niveau');
  let known = null;
  try { known = localStorage.getItem('ce.niveau'); } catch { /* ignoré */ }
  // Arrivée depuis l'accueil avec un niveau (?niveau=…) : réglages de ce niveau, même si l'accueil l'a déjà mémorisé.
  // Lien de l'orthopédagogie (/orthopedagogie → app.html?niveau=ortho) : l'onglet Orthopédagogie, au niveau déjà connu.
  if (asked === 'ortho') { setNiveau(['primaire', 'secondaire'].includes(known) ? known : 'secondaire', false); guide.task = 'ortho'; guide.step = 'libre'; setKind('ortho'); } // en mode guidé aussi : la tâche est déjà choisie
  else if (asked) setNiveau(asked, true);
  else if (known) setNiveau(known, false);
  else { state.noLevel = true; levelWarn(); renderOrtho(); renderPda(); renderSummary(); } // première visite : aucun niveau choisi d'avance
  gAskLevel = !asked && !known; // nouvel utilisateur arrivé sans passer par l'accueil : le niveau est demandé
  if (asked) { const q = new URLSearchParams(location.search); q.delete('niveau'); history.replaceState(null, '', location.pathname + (q.size ? `?${q}` : '') + location.hash); } // la clé (?key=) reste
}
['pda-a', 'pda-b', 'pda-c', 'pda-d'].forEach((id) => $(id).addEventListener('change', applyCoteSettings));
$('pda-cote-mode').addEventListener('change', applyCoteSettings);
document.querySelectorAll('#pda-cotes .cote-unit').forEach((u) => { u.textContent = $('pda-cote-mode').value === 'count' ? L('fautes', 'errors') : '%'; });
startI18n();
const saved = new URLSearchParams(location.search).get('key') || store.get();
if (new URLSearchParams(location.search).has('key')) history.replaceState(null, '', location.pathname);
if (saved) useKey(saved).then(maybeWelcome).catch((err) => { if (err.status === 401) store.del(); showGate(err.message); });
else showGate();
renderPages();
renderResults();

// Lien « J'ai une clé » de l'accueil : le curseur est déjà dans le champ de la clé.
if (location.hash === '#cle' && !$('gate').hidden) $('key-input').focus();
// Arrivée depuis les tarifs de l'accueil (app.html#acheter-session) : la fenêtre d'achat s'ouvre et part vers le paiement.
{ const m = location.hash.match(/^#acheter(?:-(decouverte|session|annee))?$/); if (m) { $('buy').hidden = false; history.replaceState(null, '', location.pathname + location.search); if (m[1]) buy(m[1]); } }
