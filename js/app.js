// app.js — AR-Bouw: projecten, 3D-voorbeeld op pc, AR op Meta Quest 3 (WebXR)
import * as THREE from 'three';
import { stukVan, geoVanStuk } from './ifc.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { XRControllerModelFactory } from 'three/addons/webxr/XRControllerModelFactory.js';
import { XRHandModelFactory } from 'three/addons/webxr/XRHandModelFactory.js';
const PROFIELEN = 'https://cdn.jsdelivr.net/npm/@webxr-input-profiles/assets@1.0.20/dist/profiles';
import { generate, defaults, LAGEN, FASEN, VLOERTYPES } from './generator.js';
import { Panel } from './xrui.js';
import { makeLabel, distToPolyline, V3, polyCentroid, pointInPoly } from './geo.js';
import { startScan } from './qr.js';
import { maakFiche, volledigheid, dataUrlNaarBlob } from './fiche.js';

export const VERSIE = 'v1.0';
const $ = (id) => document.getElementById(id);

// ---------------- opslag ----------------
const LS = {
  get(k, d = null) { try { const v = localStorage.getItem('arb:' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('arb:' + k, JSON.stringify(v)); } catch { /* vol of geblokkeerd */ } },
  del(k) { try { localStorage.removeItem('arb:' + k); } catch { /* */ } },
};
const IDB = {
  db: null,
  async open() {
    if (this.db) return this.db;
    this.db = await new Promise((res, rej) => { const r = indexedDB.open('arbouw', 1); r.onupgradeneeded = () => r.result.createObjectStore('ifc'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    return this.db;
  },
  async put(k, v) { try { const db = await this.open(); await new Promise((res, rej) => { const t = db.transaction('ifc', 'readwrite'); t.objectStore('ifc').put(v, k); t.oncomplete = res; t.onerror = rej; }); } catch { /* */ } },
  async get(k) { try { const db = await this.open(); return await new Promise((res) => { const r = db.transaction('ifc').objectStore('ifc').get(k); r.onsuccess = () => res(r.result); r.onerror = () => res(null); }); } catch { return null; } },
  async keys() { try { const db = await this.open(); return await new Promise((res) => { const r = db.transaction('ifc').objectStore('ifc').getAllKeys(); r.onsuccess = () => res(r.result); r.onerror = () => res([]); }); } catch { return []; } },
};

// ---------------- toestand ----------------
const S = {
  projecten: [], entry: null, data: null, model: null,
  lagen: Object.fromEntries(Object.keys(LAGEN).map(k => [k, true])), fase: 0, labels: true,
  mode: 'verkennen', sub: null, markers: [], notities: [], pendingMarker: null, markerId: 'M1',
  punten: [], extraWand: [], plaatsType: 'stopcontact', notitieType: 'Opmerking', snede: null, snedeVast: false,
  meet: { a: null }, highlight: null, anchor: null, floorY: 0, panelVrij: false,
  bijstellen: false, kalGrof: false,   // joysticks aan/uit en de stapgrootte (kalibreren stap 2 en Niveau)
  niveau: null,                        // gekozen verdieping: die vloer ligt dan op je voeten
};
LAGEN.notities = { naam: 'Notities', kleur: 0xffffff };
LAGEN.plan = { naam: 'Plan op de vloer', kleur: 0xe6edf5 };
S.lagen.notities = true; S.lagen.afwerking = false;

// ---------------- scène ----------------
const midden = $('midden');
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.xr.enabled = true;
renderer.localClippingEnabled = true;
midden.prepend(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, 1, 0.02, 200);
camera.position.set(6, 5, 7);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(2.4, 1, 1.6); controls.enableDamping = true;
scene.add(new THREE.HemisphereLight(0xffffff, 0x334455, 1.2));
{ const zon = new THREE.DirectionalLight(0xffffff, 1.2); zon.position.set(1, 3, 2); scene.add(zon); }
// geen hulpraster op de vloer: het leek te veel op wapening en maakte het model moeilijk leesbaar
const root = new THREE.Group(); root.name = 'project'; root.matrixAutoUpdate = false; scene.add(root);
const notesGroup = new THREE.Group(); root.add(notesGroup);
const helpers = new THREE.Group(); scene.add(helpers); // reticle, meetlijnen (wereldcoördinaten)

function resize() {
  const r = midden.getBoundingClientRect();
  if (renderer.xr.isPresenting) return;
  renderer.setSize(r.width, r.height, false); camera.aspect = r.width / Math.max(1, r.height); camera.updateProjectionMatrix();
}
addEventListener('resize', resize);

// ---------------- projecten ----------------
async function laadLijst() {
  const lijst = [];
  try {
    const idx = await (await fetch('projecten/index.json', { cache: 'no-cache' })).json();
    for (const f of idx.projecten) {
      try { const d = await (await fetch('projecten/' + f, { cache: 'no-cache' })).json(); lijst.push(d.ifc ? { id: d.id, naam: d.naam, soort: 'ifc', bron: 'vast', url: 'projecten/' + d.ifc, basis: d } : { id: d.id, naam: d.naam, soort: 'ruimte', bron: 'vast', basis: d }); } catch (e) { console.warn('project', f, e); }
    }
  } catch (e) { console.warn('geen projecten/index.json', e); }
  if (window.AR_CFG?.artifact) {
    try {
      const db = await window.claude?.use?.('db');
      if (db) { const snap = await db.collection('lokalen').get(); for (const doc of snap.docs || []) { const d = doc.data ? doc.data() : doc; if (d?.id && d.ruimte && !lijst.find(p => p.id === d.id)) lijst.push({ id: d.id, naam: d.naam, soort: 'ruimte', bron: 'vast', basis: d, uitDb: true }); } }
    } catch (e) { console.warn('lokalen uit db', e); }
  }
  for (const id of LS.get('lokaal', [])) { const d = LS.get('proj:' + id); if (d && !lijst.find(p => p.id === id)) lijst.push({ id, naam: d.naam, soort: 'ruimte', bron: 'lokaal', basis: d }); }
  // IFC: GitHub-repo + eerder geopende bestanden
  try {
    const { githubModellen } = await import('./ifc.js');
    for (const m of await githubModellen()) lijst.push({ id: 'ifc:' + m.naam, naam: m.naam, soort: 'ifc', bron: 'github', url: m.url });
  } catch (e) { console.warn(e); }
  for (const k of (await IDB.keys()).filter(k => /\.ifc$/i.test(k))) if (!lijst.find(p => p.id === 'ifc:' + k)) lijst.push({ id: 'ifc:' + k, naam: k, soort: 'ifc', bron: 'lokaal' });
  try { const m = await fetch('modellen/modellen.json', { cache: 'no-cache' }); if (m.ok) for (const n of (await m.json()).modellen || []) if (!lijst.find(p => p.id === 'ifc:' + n)) lijst.push({ id: 'ifc:' + n, naam: n, soort: 'ifc', bron: 'site', url: 'modellen/' + n }); } catch { /* */ }
  S.projecten = lijst;
  tekenLijst();
}
// hulp bij het testen: ?debug in de url legt de toestand bloot
if (location.search.includes('debug')) { window.S = S; window.THREE = THREE; window.__root = root; window.__act = onAction; }
const tabVan = p => p.bron === 'vast' ? 'db' : p.soort === 'ifc' ? 'ifc' : p.bron === 'lokaal' ? 'scan' : 'db';
function kiesTab(t, bewaar = true) {
  for (const k of ['db', 'scan', 'ifc']) { $('tab-' + k).hidden = k !== t; $('tabbtn-' + k).setAttribute('aria-selected', String(k === t)); }
  if (bewaar) LS.set('tab', t);
}
document.querySelectorAll('.tab').forEach(b => { b.onclick = () => kiesTab(b.dataset.tab); });
// ---------- laadscherm ----------
// Vroeger bleef het startscherm gewoon staan terwijl een model inlaadde; dat zag eruit alsof de app
// terugsprong naar het begin. Nu komt er een scherm met de naam van het model en de voortgang.
function toonLaad(naam, tekst) {
  const el = $('laadScherm'); if (!el) return;
  if (naam === false) { el.hidden = true; return; }
  $('laadNaam').textContent = naam || 'Model laden…';
  if (tekst !== undefined) $('laadTekst').textContent = tekst;
  el.hidden = false;
}
// ---------- hoofdmenu (startscherm) ----------
function toonStart(aan) {
  $('startScherm').hidden = !aan;
  if (aan) {
    toonLaad(false);   // terug naar het menu: geen laadscherm meer over het startscherm
    const tel = t => S.projecten.filter(p => tabVan(p) === t).length;
    $('telDb').textContent = `${tel('db')} lokalen`; $('telScan').textContent = `${tel('scan')} eigen project(en)`; $('telIfc').textContent = `${tel('ifc')} IFC-model(len)`;
    setTimeout(() => document.querySelector('.tegel')?.focus(), 0);
  } else resize();
}
document.querySelectorAll('.tegel').forEach(b => { b.onclick = () => {
  const t = b.dataset.start; kiesTab(t); toonStart(false);
  if (!S.entry || tabVan(S.entry) !== t || S.entry.achtergrond) { const p = (S.entry && tabVan(S.entry) === t) ? S.entry : S.projecten.find(x => tabVan(x) === t); if (p) { delete p.achtergrond; openProject(p); } }
  if (t === 'scan') setTimeout(() => $('nwNaam')?.focus(), 50);
}; });
$('btnMenu').onclick = () => toonStart(true);
function tekenLijst() {
  const lijsten = { db: $('lijstDb'), scan: $('lijstScan'), ifc: $('lijstIfc') };
  for (const el of Object.values(lijsten)) el.innerHTML = '';
  for (const p of S.projecten) {
    const d = document.createElement('div');
    d.className = 'kaart' + (S.entry?.id === p.id ? ' actief' : '');
    d.tabIndex = 0;
    const gewijzigd = p.soort === 'ruimte' && LS.get('proj:' + p.id) && p.bron === 'vast';
    const st = p.basis?.status === 'ingemeten' || LS.get('proj:' + p.id)?.status === 'ingemeten';
    d.innerHTML = `<b>${esc(p.naam)}</b>${p.soort === 'ifc' ? `<span class="badge ifc">${p.bron === 'vast' ? 'gebouwmodel' : 'IFC'}</span>` : st ? '<span class="badge lok">ingemeten</span>' : '<span class="badge">nog in te meten</span>'}${gewijzigd ? '<span class="badge lok">lokaal aangepast</span>' : ''}<small>${esc(p.basis?.beschrijving || (p.soort === 'ifc' ? 'Revit-model (IFC) ' + (p.bron === 'github' ? 'uit je GitHub-repo' : p.bron === 'site' ? 'op de site' : 'geüpload op dit toestel') : ''))}</small>`;
    if (tabVan(p) === 'db') {
      const r = document.createElement('div'); r.className = 'rij';
      const q = document.createElement('button'); q.type = 'button'; q.className = 'klein'; q.textContent = 'QR-codes';
      q.onclick = (e) => { e.stopPropagation(); toonQR(p); };
      r.appendChild(q); d.appendChild(r);
    }
    const kies = () => { toonStart(false); openProject(p); };
    d.onclick = kies;
    d.onkeydown = (e) => { if (e.key === 'Enter') kies(); };
    lijsten[tabVan(p)].appendChild(d);
  }
  for (const [k, el] of Object.entries(lijsten)) if (!el.children.length) el.innerHTML = `<div class="leeg">${{ db: 'Nog geen vaste lokalen.', scan: 'Nog geen eigen projecten. Maak er hierboven een aan.', ifc: 'Nog geen IFC-modellen. Upload er een.' }[k]}</div>`;
}

// ---------- QR-codes per lokaal ----------
let qrState = null;
async function toonQR(p) {
  if (!window.qrcode) { try { await new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js'; sc.onload = res; sc.onerror = rej; document.head.appendChild(sc); }); } catch { melding('QR-bibliotheek kon niet laden.'); return; } }
  qrState = { p, m: 1 }; tekenQR(); $('qrToon').hidden = false;
}
function tekenQR() {
  const { p, m } = qrState; const mid = 'M' + m;
  const opWeb = /^https?:/.test(location.href) && !window.AR_CFG?.artifact && !window.AR_CFG?.demo;
  const url = opWeb ? new URL(`index.html?p=${encodeURIComponent(p.id)}&m=${mid}`, location.href).toString() : `arbouw:p=${p.id}&m=${mid}`;
  const qr = window.qrcode(0, 'M'); qr.addData(url); qr.make();
  $('qrTitel').textContent = `${p.naam} · blad ${mid}`;
  $('qrBeeld').innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  $('qrBlad').textContent = mid;
  $('qrTekst').textContent = opWeb ? 'Print via "QR-bladen printen" (met de kruisjes L en R), of scan deze code met de app.' : 'Code voor de app (scannen werkt in de online versie). Printbare bladen met kruisjes maak je in de online versie via "QR-bladen printen".';
}
$('qrVorige').onclick = () => { qrState.m = Math.max(1, qrState.m - 1); tekenQR(); };
$('qrVolgende').onclick = () => { qrState.m = Math.min(8, qrState.m + 1); tekenQR(); };
$('qrSluit').onclick = () => { $('qrToon').hidden = true; };
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function openProject(p, { stil = false, achtergrond = false } = {}) {
  const tok = S.openTok = (S.openTok || 0) + 1;
  const verouderd = () => tok !== S.openTok;   // er werd intussen een ander project gekozen
  if (achtergrond) p.achtergrond = true;
  // het startscherm is al weg: laat zien dat er geladen wordt, anders lijkt het alsof de app terugspringt
  if (!achtergrond) toonLaad(p.naam, 'Model voorbereiden…');
  const klaar = () => { if (!verouderd()) toonLaad(false); };   // enkel de laatste keuze mag het scherm sluiten
  S.entry = p; if (!achtergrond) LS.set('laatste', p.id);
  if (!stil) kiesTab(tabVan(p));
  S.highlight = null; S.anchor = null;
  root.clear(); root.add(notesGroup);
  if (p.soort === 'ruimte') {
    S.data = defaults(structuredClone(LS.get('proj:' + p.id) || p.basis));
    bouwModel();
    if (S.data.ifcBron?.lokaal) await laadLokaalIFC(S.data.ifcBron, verouderd);
  } else {
    melding('IFC laden…');
    toonLaad(p.naam, 'Bestand ophalen…');
    try {
      let buf = p.bron === 'vast' ? null : await IDB.get(p.naam);
      if (!buf && p.url) {
        // sommige hostings serveren geen .ifc; dan staat er een kopie met .txt erachter
        let r = await fetch(p.url);
        if (!r.ok) r = await fetch(p.url + '.txt');
        if (!r.ok) throw new Error('model niet gevonden: ' + p.url);
        buf = await r.arrayBuffer();
      }
      if (verouderd()) return;
      if (!buf) throw new Error('bestand niet gevonden');
      toonLaad(p.naam, 'Model inlezen…');
      const { loadIFC } = await import('./ifc.js');
      S.data = { id: p.id, naam: p.naam, soort: 'ifc', markers: p.basis?.markers || [], beschrijving: p.basis?.beschrijving, bron: p.basis?.bron };
      const model = await loadIFC(buf, p.naam, n => { if (!verouderd()) { melding(`IFC laden… ${n} elementen`); toonLaad(p.naam, `${n} elementen ingelezen…`); } });
      if (verouderd()) return;
      S.model = model;
      const b = S.model.box; S.model.voetBasis = -b.min.y + (p.basis?.laagstePeil || 0); S.niveau = null; S.model.group.position.set(-(b.min.x + b.max.x) / 2 + 0, -b.min.y + (p.basis?.laagstePeil || 0) - (p.basis?.voetpeil || 0), -(b.min.z + b.max.z) / 2); // vast gebouwmodel: gelijkvloers op je voeten
      root.add(S.model.group);
      if (p.basis?.soort !== 'gebouw' && ($('ifcWap').checked || $('ifcTech').checked)) { // volledig gebouw: enkel het model (licht genoeg voor de Quest)
        melding('Wapening en technieken genereren…');
        toonLaad(p.naam, 'Wapening en technieken berekenen…');
        await new Promise(r => setTimeout(r, 30));
        const { genereerUitIFC } = await import('./ifcgen.js');
        const gen = genereerUitIFC(S.model.elementen, { wapening: $('ifcWap').checked, technieken: $('ifcTech').checked, onbekendIsBeton: $('ifcBeton').checked, vloerverwarming: $('ifcVV').checked });
        S.model.group.add(gen.group);
        S.model.picks.push(...gen.picks);
        const off = S.model.group.position;
        S.model.leidingen = gen.leidingen.map(l => ({ ...l, pts: l.pts.map(q => q.clone().add(off)) }));
        S.model.rapport.push(...gen.rapport);
      }
      melding(`${p.naam}: ${S.model.elementen.length} IFC-elementen geladen`, 3000);
    } catch (e) { if (!verouderd()) melding('IFC kon niet laden: ' + e.message, 6000); console.error(e); klaar(); toonStart(true); return; }
    if (verouderd()) return;
  }
  klaar();
  S.markers = [...(S.data.markers || []).map(m => markerUitJson(m)).filter(Boolean), ...LS.get('markers:' + p.id, [])];
  S.notities = LS.get('notes:' + p.id, []);
  tekenNotities();
  root.matrix.identity(); root.matrixWorldNeedsUpdate = true;
  if (S.data.soort === 'ruimte') { const [cx, cz] = polyCentroid(S.data.ruimte.vloer); controls.target.set(cx, 1, cz); camera.position.set(cx + 5, 5, cz + 6); }
  else { const b = S.model.box, r = Math.max(b.max.x - b.min.x, b.max.z - b.min.z, 8); controls.target.set(0, (b.max.y - b.min.y) / 3, 0); camera.position.set(r * 0.55, r * 0.55, r * 0.75); camera.far = Math.max(camera.far, r * 6); camera.updateProjectionMatrix(); }
  updateZichtbaarheid(); tekenLijst(); tekenRechts();
  planMesh?.parent?.remove(planMesh); planMesh = null; tekenPlan();
  $('btnAR').disabled = false; $('btnAR').classList.toggle('uit', !S.xrOK);
  $('btnVR').disabled = false; $('btnVR').classList.toggle('uit', !S.vrOK);
  if (panel && !session) panelUpdate();
  if (!stil) document.title = 'AR-Bouw · ' + p.naam;
}
function bouwModel() {
  if (S.model?.group && S.model.group.parent) root.remove(S.model.group);
  S.model = generate(S.data);
  root.add(S.model.group);
  if (planMesh && planMesh.parent !== root) root.add(planMesh);
  updateZichtbaarheid();
  if (S.snede) zetSnede(true);
  tekenRechts();
}
function bewaarData() {
  LS.set('proj:' + S.entry.id, S.data);
  if (S.entry.bron === 'lokaal') { const l = LS.get('lokaal', []); if (!l.includes(S.entry.id)) LS.set('lokaal', [...l, S.entry.id]); }
}

/** Lokaal met een eigen IFC-uitsnede uit het gebouwmodel: dat tonen in plaats van de
 *  opgebouwde structuur. De technieken blijven wel uit de generator komen, want die staan
 *  niet in de plannen. Het model wordt op de IfcSpace uitgelijnd, niet op een vaste maat. */
async function laadLokaalIFC(bron, verouderd = () => false) {
  S.lokaalModel = null; S.ifcVervangt = false;
  try {
    melding('Lokaalmodel uit de plannen laden…');
    let r = await fetch('projecten/' + bron.lokaal, { cache: 'no-cache' });
    if (!r.ok) r = await fetch('projecten/' + bron.lokaal + '.txt', { cache: 'no-cache' });
    if (!r.ok) throw new Error('bestand niet gevonden');
    const buf = await r.arrayBuffer();
    if (verouderd()) return;
    const { loadIFC } = await import('./ifc.js');
    const model = await loadIFC(buf, bron.lokaal, n => { if (!verouderd()) melding(`Lokaalmodel… ${n} elementen`); });
    if (verouderd()) return;
    // uitlijnen op de ruimte zelf: app-x = ifc-x, app-z loopt tegengesteld aan ifc-y
    const ruimte = model.elementen.find(e => /SPACE/.test(e.type || ''));
    const vl = S.data.ruimte?.vloer || [];
    if (ruimte?.geo && vl.length) {
      ruimte.geo.computeBoundingBox();
      const rb = ruimte.geo.boundingBox;
      const xs = vl.map(q => q[0]), zs = vl.map(q => q[1]);
      model.group.position.set(Math.min(...xs) - rb.min.x, -rb.min.y, Math.max(...zs) - rb.max.z);
    }
    for (const o of model.group.children) if (o.userData) o.userData.uitIFC = true;
    S.lokaalModel = model; S.ifcVervangt = true;
    // het echte IFC-lokaal verving de opgebouwde structuur, maar stond niet in de aanwijslijst:
    // daardoor gaf "Verkennen" altijd "niets geraakt" in een lokaal met eigen IFC-uitsnede
    if (S.model?.picks) S.model.picks.push(...model.picks);
    root.add(model.group);
    updateZichtbaarheid();
    melding(`Lokaalmodel uit de plannen: ${model.elementen.length} elementen.`);
  } catch (e) {
    S.ifcVervangt = false;
    console.warn('lokaal-IFC', e);
    melding('Lokaalmodel kon niet laden (' + e.message + ') — het opgebouwde model blijft staan.');
  }
}

// ---------------- zichtbaarheid ----------------
function updateZichtbaarheid() {
  if (!S.model) return;
  const pres = S.mode === 'presentatie';
  root.traverse(o => {
    const u = o.userData; if (!u || !u.laag) return;
    let v = S.lagen[u.laag] !== false && (S.fase === 0 || (u.fase || 1) <= S.fase);
    // staat het echte IFC-lokaal erbij, dan de opgebouwde structuur en wapening verbergen
    if (v && S.ifcVervangt && !u.uitIFC && (u.laag === 'structuur' || u.laag === 'wapening')) v = false;
    if (u.isLabel) { v = v && S.labels && (u.kern || pres || S.mode === 'fasen'); u.baseScale ||= o.scale.clone(); o.scale.copy(u.baseScale).multiplyScalar(pres ? 1.8 : 1); }
    o.visible = v;
  });
}
function zetSnede(aan) {
  root.traverse(o => { if (o.material && !Array.isArray(o.material)) { const want = aan ? [snedeVlak] : null; if (o.material.clippingPlanes !== want) { o.material.clippingPlanes = want; o.material.needsUpdate = true; } } });
  if (S.highlight?.object?.userData.origMat) { S.highlight.object.userData.origMat.clippingPlanes = aan ? [snedeVlak] : null; }
}

// ---------------- 2D-zijpaneel ----------------
function tekenRechts() {
  const d = S.data; if (!d) return;
  $('projInfo').innerHTML = d.soort === 'ifc' ? `<b>${esc(d.naam)}</b><br>${esc(d.beschrijving || 'Eigen IFC-model')}${d.bron ? `<br><span class="zacht">Bron: ${esc(d.bron)}</span>` : ''}` :
    `<b>${esc(d.naam)}</b><br>${esc(d.beschrijving || '')}<br><span class="waarsch">Status: ${d.status === 'ingemeten' ? 'ingemeten (vorm), technieken = aanname' : 'aanname — nog niet ingemeten'}</span>`;
  $('lagen').innerHTML = '';
  for (const [k, l] of Object.entries(LAGEN)) {
    const lab = document.createElement('label'); lab.className = 'laag';
    lab.innerHTML = `<input type="checkbox" ${S.lagen[k] !== false ? 'checked' : ''}><i style="background:#${l.kleur.toString(16).padStart(6, '0')}"></i>${l.naam}`;
    lab.querySelector('input').onchange = (e) => { S.lagen[k] = e.target.checked; updateZichtbaarheid(); };
    $('lagen').appendChild(lab);
  }
  fiche.teken();
  $('rapport').textContent = (S.model?.rapport || []).join('\n');
}
// ---------- plan op de vloer ----------
let planMesh = null, planTex = null, planVoor = null;
async function tekenPlan() {
  const d = S.data;
  if (!d?.plan || d.soort !== 'ruimte') { if (planMesh) { planMesh.parent?.remove(planMesh); planMesh = null; } return; }
  const id = S.entry.id;
  if (planVoor !== id || !planTex) {
    const url = await IDB.get('plan:' + id); if (!url) return;
    planTex?.dispose(); planTex = await new THREE.TextureLoader().loadAsync(url); planTex.colorSpace = THREE.SRGBColorSpace; planVoor = id;
  }
  const p = d.plan, w = p.b * p.schaal, h = p.h * p.schaal;
  if (!planMesh) { planMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide })); planMesh.rotation.order = 'YXZ'; planMesh.renderOrder = 2; }
  planMesh.material.map = planTex; planMesh.material.opacity = p.op; planMesh.material.needsUpdate = true;
  planMesh.scale.set(w, h, 1); planMesh.rotation.set(-Math.PI / 2, -p.rot * Math.PI / 180, 0);
  planMesh.position.set(p.x, 0.004, p.z);
  planMesh.userData = { laag: 'plan', fase: 0, pickable: false };
  if (planMesh.parent !== root) root.add(planMesh);
  planMesh.visible = S.lagen.plan !== false;
}
const fiche = maakFiche({ S, IDB, $, bewaarData: () => bewaarData(), bouwModel: () => bouwModel(), melding: (t, ms) => melding(t, ms), tekenPlan: () => tekenPlan(), midden: () => polyCentroid(S.data.ruimte.vloer) });
$('fase').oninput = (e) => { S.fase = +e.target.value; $('faseNaam').textContent = FASEN[S.fase]; updateZichtbaarheid(); };

let meldT = 0;
function melding(t, ms = 2500) { const m = $('melding'); m.textContent = t; m.style.display = 'block'; clearTimeout(meldT); meldT = setTimeout(() => (m.style.display = 'none'), ms); if (panel) { S.panelMelding = t; panelUpdate(); } }

// klikken in pc-voorbeeld
const ray = new THREE.Raycaster();
renderer.domElement.addEventListener('click', (e) => {
  if (renderer.xr.isPresenting || !S.model) return;
  const r = renderer.domElement.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
  const h = pickVisible(ray);
  setHighlight(h);
  $('info').textContent = h ? pickTekst(h) : 'Niets geraakt.';
  if (panel && !session) { S.hoverInfo = h ? pickTekst(h) : null; panelUpdate(); }
});
function pickVisible(rc) {
  const vis = (S.model?.picks || []).filter(m => isVisible(m));
  const hits = rc.intersectObjects(vis, false);
  // voorkeur voor leidingen/kleine elementen boven grote transparante vlakken
  hits.sort((a, b) => (a.object.material.opacity < 0.3) - (b.object.material.opacity < 0.3) || a.distance - b.distance);
  const h = hits[0];
  if (!h) return null;
  // een samengevoegde laag is één mesh: zoek op via de geraakte driehoek welk element het is
  h.stuk = h.object.userData.samengevoegd ? stukVan(h.object, h.faceIndex) : null;
  return h;
}
/** De naam en info van wat je aanwijst, of het nu een los element is of een stuk van een laag. */
function pickTekst(h) {
  const u = h.stuk || h.object.userData;
  return (u.naam || '') + '\n' + (u.info || '');
}
/** Vergelijkt twee aanwijzingen: hetzelfde element of niet. */
function zelfdePick(a, b) {
  if (!a || !b) return a === b;
  return a.object === b.object && (a.stuk || null) === (b.stuk || null);
}
function isVisible(o) { while (o) { if (!o.visible) return false; o = o.parent; } return true; }
const hlMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthTest: false });
let hlMesh = null;   // tijdelijk kopietje van het aangewezen element binnen een samengevoegde laag
function setHighlight(h) {
  if (zelfdePick(S.highlight, h)) return;
  if (S.highlight?.object?.userData.origMat) { S.highlight.object.material = S.highlight.object.userData.origMat; delete S.highlight.object.userData.origMat; }
  if (hlMesh) { hlMesh.parent?.remove(hlMesh); hlMesh.geometry.dispose(); hlMesh = null; }
  S.highlight = h || null;
  if (!h) return;
  if (h.stuk) {
    // alleen dit ene element oplichten, niet de hele laag
    hlMesh = new THREE.Mesh(geoVanStuk(h.object, h.stuk), hlMat);
    hlMesh.renderOrder = 997; hlMesh.userData = { laag: h.object.userData.laag, fase: h.object.userData.fase, pickable: false };
    h.object.parent.add(hlMesh);
  } else {
    h.object.userData.origMat = h.object.material; h.object.material = hlMat;
  }
}

// ---------------- notities ----------------
function tekenNotities() {
  notesGroup.clear();
  for (const n of S.notities) {
    const p = V3(...n.p);
    const s = new THREE.Mesh(new THREE.SphereGeometry(0.02, 12, 8), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    s.position.copy(p); s.userData = { laag: 'notities', fase: 0, info: `Notitie: ${n.t}\n${n.d}`, naam: 'Notitie', pickable: true };
    const l = makeLabel(`📌 ${n.t}`, { size: 0.04, border: '#ffffff' }); l.position.copy(p).add(V3(0, 0.07, 0)); l.userData = { laag: 'notities', fase: 0, isLabel: true, kern: true };
    notesGroup.add(s, l);
  }
}

// ---------------- markers (QR-bladen) ----------------
const KRUIS = 0.12; // kruisjes op ±120 mm van het midden van het A4-blad (liggend)
function markerUitJson(m) {
  if (m.L && m.R) return m;
  if (S.data?.soort !== 'ruimte' || m.x == null) return null;
  const poly = S.data.ruimte.vloer;
  let best = null;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length]; let dx = b[0] - a[0], dz = b[1] - a[1]; const L = Math.hypot(dx, dz); dx /= L; dz /= L;
    let u = Math.max(0, Math.min(L, (m.x - a[0]) * dx + (m.z - a[1]) * dz)); const px = a[0] + dx * u, pz = a[1] + dz * u, d = Math.hypot(m.x - px, m.z - pz);
    if (!best || d < best.d) { let nx = -dz, nz = dx; if (!pointInPoly(px + nx * 0.01, pz + nz * 0.01, poly)) { nx = -nx; nz = -nz; } best = { d, px, pz, nx, nz }; }
  }
  const rx = best.nz, rz = -best.nx, y = m.hoogte ?? 1.5;
  return { id: m.id, L: [best.px - rx * KRUIS, y, best.pz - rz * KRUIS], R: [best.px + rx * KRUIS, y, best.pz + rz * KRUIS] };
}

// ---------------- kalibratie-wiskunde ----------------
const ang = (dx, dz) => Math.atan2(-dz, dx);
/** P: projectpunten, W: wereldpunten (gelijke volgorde). extra: wereldpunten op dezelfde wandlijn als P0-P1 */
function losKalibratie(P, W, extra = []) {
  let dWx = W[1].x - W[0].x, dWz = W[1].z - W[0].z;
  if (extra.length) {
    // lijn door alle wandpunten (PCA in xz), georiënteerd zoals W0->W1
    const pts = [W[0], W[1], ...extra]; const mx = pts.reduce((s, p) => s + p.x, 0) / pts.length, mz = pts.reduce((s, p) => s + p.z, 0) / pts.length;
    let sxx = 0, sxz = 0, szz = 0; for (const p of pts) { const x = p.x - mx, z = p.z - mz; sxx += x * x; sxz += x * z; szz += z * z; }
    const th = 0.5 * Math.atan2(2 * sxz, sxx - szz); let ex = Math.cos(th), ez = Math.sin(th);
    if (ex * dWx + ez * dWz < 0) { ex = -ex; ez = -ez; } dWx = ex; dWz = ez;
  }
  const theta = ang(dWx, dWz) - ang(P[1].x - P[0].x, P[1].z - P[0].z);
  const R = new THREE.Matrix4().makeRotationY(theta);
  const pm = P[0].clone().add(P[1]).multiplyScalar(0.5).applyMatrix4(R);
  const wm = W[0].clone().add(W[1]).multiplyScalar(0.5);
  const t = wm.sub(pm);
  return new THREE.Matrix4().makeTranslation(t.x, t.y, t.z).multiply(R);
}
function zetKalibratie(M, bron) {
  S.kalMatrix = M.clone(); S.verplaatst = false;
  root.matrix.copy(M); root.matrixWorldNeedsUpdate = true; S.anchor = null; S.kalBron = bron;
  S.bijstellen = true;                 // stap 2 staat meteen klaar: fijn bijsturen met de joysticks
  melding('Uitgelijnd via ' + bron + ' — bijstellen met de joysticks staat aan');
}
const rootInv = () => root.matrix.clone().invert();
/** getal met komma als decimaalteken, eventueel met een plusteken */
const nl = (v, d = 1, plus = false) => (plus && v >= 0 ? '+' : '') + v.toFixed(d).replace('.', ',');

/** Hoeveel is het model met de joysticks verschoven t.o.v. de uitlijning van stap 1? */
function kalAfwijking() {
  if (!S.kalMatrix) return null;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), qa = new THREE.Quaternion(), qb = new THREE.Quaternion(), s = new THREE.Vector3();
  S.kalMatrix.decompose(a, qa, s); root.matrix.decompose(b, qb, s);
  const d = b.clone().sub(a);
  const ea = new THREE.Euler().setFromQuaternion(qa, 'YXZ'), eb = new THREE.Euler().setFromQuaternion(qb, 'YXZ');
  let dr = (eb.y - ea.y) * 180 / Math.PI; while (dr > 180) dr -= 360; while (dr < -180) dr += 360;
  const vlak = Math.hypot(d.x, d.z);
  return { vlak, hoogte: d.y, draai: dr, iets: vlak > 0.002 || Math.abs(d.y) > 0.002 || Math.abs(dr) > 0.05 };
}

// ---------------- XR ----------------
let panel = null, session = null, refSpace = null;
const ctrls = [];
const RONDGANG = [
  { id: 'scan', titel: 'Ruimte scannen', tekst: 'De app gebruikt je Ruimteconfiguratie van de Quest. Druk "Uitlijnen" en daarna "Maten overnemen". Ligt de deur aan de verkeerde kant? Druk "Deur aanwijzen".' },
  { id: 'deur', type: 'deur', titel: 'Deuren', tekst: 'Wijs het midden van elke deur aan (op ± 1 m hoogte) en druk de trekker.' },
  { id: 'raam', type: 'raam', titel: 'Ramen', tekst: 'Wijs het midden van elk raam aan.' },
  { id: 'stopcontact', type: 'stopcontact', titel: 'Stopcontacten', tekst: 'Wijs elk stopcontact aan, op de juiste hoogte.' },
  { id: 'schakelaar', type: 'schakelaar', titel: 'Schakelaars', tekst: 'Wijs elke schakelaar aan.' },
  { id: 'lichtpunt', type: 'lichtpunt', titel: 'Lichtpunten', tekst: 'Wijs elk lichtpunt op het plafond aan.' },
  { id: 'radiator', type: 'radiator', titel: 'Verwarming', tekst: 'Wijs elke radiator aan. Vloerverwarming of niets? Druk Volgende (zet het in de projectfiche).' },
  { id: 'lavabo', type: 'lavabo', titel: 'Water', tekst: 'Wijs de lavabo of kraan aan. Geen water? Druk Volgende.' },
  { id: 'schacht', type: 'schacht', titel: 'Schacht / koker', tekst: 'Tik twee tegenoverliggende hoeken van de schacht of koker op de vloer. Geen? Druk Volgende.' },
  { id: 'ventiel', type: 'ventiel', titel: 'Ventilatie', tekst: 'Wijs ventielen en roosters aan.' },
  { id: 'rookmelder', type: 'rookmelder', titel: 'Rookmelder', tekst: 'Wijs de rookmelder op het plafond aan.' },
  { id: 'kolom', type: 'kolom', titel: 'Kolommen', tekst: 'Wijs zichtbare kolommen aan (op de vloer, aan hun voet).' },
  { id: 'naad', type: 'naad', titel: 'Plafondnaden', tekst: 'Zie je rechte naden in het plafond? Wijs het begin en het einde van één naad aan. Zo weet de app in welke richting de vloer overspant.' },
];
const MODES = [
  { id: 'menu', label: '☰ Menu' }, { id: 'rondgang', label: 'Rondgang' }, { id: 'verkennen', label: 'Verkennen' }, { id: 'kalibreren', label: 'Kalibreren' }, { id: 'inmeten', label: 'Inmeten' },
  { id: 'plaatsen', label: 'Plaatsen' }, { id: 'snede', label: 'Snede' }, { id: 'meten', label: 'Meten' },
  { id: 'notities', label: 'Notities' }, { id: 'fasen', label: 'Bouwfasen' }, { id: 'niveau', label: 'Niveau' }, { id: 'presentatie', label: 'Presentatie' },
];
const reticle = new THREE.Mesh(new THREE.RingGeometry(0.03, 0.045, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x4da3ff, depthTest: false, transparent: true }));
reticle.renderOrder = 998; reticle.visible = false; helpers.add(reticle);
const meetLijn = new THREE.Line(new THREE.BufferGeometry().setFromPoints([V3(), V3()]), new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false }));
meetLijn.renderOrder = 998; meetLijn.visible = false; helpers.add(meetLijn);
let meetLabel = null;
function zetMeetLabel(t, pos, kleur = '#ffffff') {
  if (meetLabel) { helpers.remove(meetLabel); meetLabel.material.map.dispose(); }
  meetLabel = makeLabel(t, { size: 0.04, border: kleur }); meetLabel.position.copy(pos); helpers.add(meetLabel);
}
const puntenGroep = new THREE.Group(); helpers.add(puntenGroep);
function toonPunt(p, kleur = 0x4da3ff) { const m = new THREE.Mesh(new THREE.SphereGeometry(0.012, 12, 8), new THREE.MeshBasicMaterial({ color: kleur, depthTest: false })); m.position.copy(p); m.renderOrder = 998; puntenGroep.add(m); }

function setupControllers() {
  for (let i = 0; i < 2; i++) {
    const c = renderer.xr.getController(i), grip = renderer.xr.getControllerGrip(i), hand = renderer.xr.getHand(i);
    const lijn = new THREE.Line(new THREE.BufferGeometry().setFromPoints([V3(0, 0, 0), V3(0, 0, -1)]), new THREE.LineBasicMaterial({ color: 0x8cc4ff, transparent: true, opacity: 0.8 }));
    lijn.scale.z = 3; c.add(lijn);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.006, 12, 8), new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false })); tip.position.set(0, 0, -0.03); tip.renderOrder = 999; c.add(tip);
    const st = { i, c, grip, hand, lijn, tip, source: null, grab: null, lastTip: [] };
    c.addEventListener('connected', (e) => { st.source = e.data; lijn.visible = !e.data.hand; tip.visible = !e.data.hand; });
    c.addEventListener('disconnected', () => { st.source = null; });
    c.addEventListener('select', () => onSelect(st));
    c.addEventListener('squeezestart', () => startGrab(st));
    c.addEventListener('squeezeend', () => { st.grab = null; });
    // zichtbare controllers en handen (altijd zichtbaar, ook als het model ervoor ligt)
    try {
      const cmf = new XRControllerModelFactory(); cmf.path = PROFIELEN;
      grip.add(cmf.createControllerModel(grip));
      const hmf = new XRHandModelFactory(); hmf.setPath?.(PROFIELEN + '/generic-hand/');
      hand.add(hmf.createHandModel(hand, 'mesh'));
    } catch (e) { console.warn('controllermodel', e); }
    grip.add(maakReserveController());
    st.reserve = grip.children[grip.children.length - 1];
    scene.add(c, grip, hand);
    ctrls.push(st);
  }
}
/** Eenvoudige controller (als het echte model niet kan laden, bv. offline of binnen Claude). */
function maakReserveController() {
  const g = new THREE.Group(); g.name = 'reserve';
  const m = new THREE.MeshStandardMaterial({ color: 0x2b3440, roughness: 0.5, metalness: 0.1 });
  const greep = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.021, 0.11, 16), m); greep.rotation.x = -0.35; greep.position.set(0, -0.02, 0.045);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.038, 0.007, 10, 28), new THREE.MeshStandardMaterial({ color: 0xdfe8f5, roughness: 0.4 }));
  ring.rotation.x = Math.PI / 2 - 0.35; ring.position.set(0, 0.01, -0.01);
  g.add(greep, ring);
  g.traverse(o => { if (o.isMesh) { o.material.depthTest = false; o.renderOrder = 1001; } });
  return g;
}
/** Controller- en handmodellen bovenop alles tekenen, zodat je ze ziet als je in een muur of vloer grijpt. */
function controllersBovenop(st) {
  if (st.bovenopKlaar) return;
  let meshes = 0, echt = false;
  for (const ch of [...st.grip.children, ...(st.hand?.children || [])]) ch.traverse(o => { if (o.isMesh) { meshes++; if (!o.parent || o.parent.name !== 'reserve') if (ch.name !== 'reserve') echt = true; } });
  if (st.reserve) st.reserve.visible = !echt;
  if (!echt) return;
  for (const ch of [...st.grip.children, ...(st.hand?.children || [])]) ch.traverse(o => { if (o.isMesh && o.material) { o.material.depthTest = false; o.renderOrder = 1001; } });
  st.bovenopKlaar = true;
  void meshes;
}
function tipWorld(st, ago = 0) {
  if (st.source?.hand) {
    const j = st.hand.joints?.['index-finger-tip'];
    if (ago && st.lastTip.length) return st.lastTip[0].clone();
    return j ? j.getWorldPosition(V3()) : st.c.getWorldPosition(V3());
  }
  return st.tip.getWorldPosition(V3());
}
function rayFrom(st) {
  const rc = new THREE.Raycaster();
  const m = st.c.matrixWorld; rc.ray.origin.setFromMatrixPosition(m); rc.ray.direction.set(0, 0, -1).transformDirection(m);
  return rc;
}
const rechts = () => ctrls.find(s => s.source?.handedness === 'right') || ctrls.find(s => s.source);
const links = () => ctrls.find(s => s.source?.handedness === 'left');

// ---------------- VR: besturing en comfort ----------------
// Overgenomen uit de VR-kern van de VR-viewer starter (3.3.0): dezelfde voorinstellingen, teleport
// met een boog, draaien in stappen met een korte fade, tunnelzicht tijdens het bewegen en op de
// vloer blijven. Zo voelt de bediening in beide programma's hetzelfde aan.
const VR_PRESETS = {
  comfortabel: { beweeg: 'teleport', draai: '30', snelheid: 'rustig', vignet: 'sterk', zweef: 'uit' },
  gemiddeld: { beweeg: 'joystick', draai: '30', snelheid: 'normaal', vignet: 'licht', zweef: 'uit' },
  ervaren: { beweeg: 'joystick', draai: 'vloeiend', snelheid: 'snel', vignet: 'uit', zweef: 'aan' },
};
const VR_SNELHEID = { rustig: 1.1, normaal: 1.8, snel: 3.0 };
const VR_KEY = 'ponte-comfort';           // dezelfde sleutel als de VR-viewer: één keuze per bril
function vrComfortLees() {
  try { const o = JSON.parse(localStorage.getItem(VR_KEY) || 'null'); if (o?.beweeg) return o; } catch {}
  return { preset: 'comfortabel', ...VR_PRESETS.comfortabel };
}
function vrComfortZet(w) {
  S.comfort = { ...S.comfort, ...w };
  try { localStorage.setItem(VR_KEY, JSON.stringify(S.comfort)); } catch {}
}
/** Welke as de stick gebruikt verschilt per controller: neem de twee met de grootste uitslag. */
function vrStick(gp) {
  const a = gp?.axes || [], x2 = a[2] || 0, y2 = a[3] || 0, x0 = a[0] || 0, y0 = a[1] || 0;
  return (Math.abs(x2) + Math.abs(y2) >= Math.abs(x0) + Math.abs(y0)) ? [x2, y2] : [x0, y0];
}
const vrDz = (v) => (Math.abs(v) < 0.15 ? 0 : v);

let vrVignet = null, vrBoog = null, vrRing = null, vrFade = null;
function vrHelpers() {
  if (vrVignet) return;
  // tunnelzicht: een ring vlak voor de ogen die dichtknijpt terwijl je beweegt
  vrVignet = new THREE.Mesh(new THREE.RingGeometry(0.25, 2.0, 48), new THREE.MeshBasicMaterial({
    color: 0x000000, transparent: true, opacity: 0, depthTest: false, side: THREE.DoubleSide }));
  vrVignet.position.z = -0.35; vrVignet.renderOrder = 10000; vrVignet.frustumCulled = false;
  cam.add(vrVignet);
  vrFade = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), new THREE.MeshBasicMaterial({
    color: 0x000000, transparent: true, opacity: 0, depthTest: false }));
  vrFade.position.z = -0.3; vrFade.renderOrder = 10001; vrFade.frustumCulled = false; vrFade.visible = false;
  cam.add(vrFade);
  vrBoog = new THREE.Line(new THREE.BufferGeometry().setFromPoints(Array.from({ length: 24 }, () => V3())),
    new THREE.LineBasicMaterial({ color: 0x3ddc84 }));
  vrBoog.frustumCulled = false; vrBoog.visible = false; helpers.add(vrBoog);
  vrRing = new THREE.Mesh(new THREE.RingGeometry(0.22, 0.3, 32).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x3ddc84, transparent: true, opacity: 0.9 }));
  vrRing.visible = false; helpers.add(vrRing);
}
/** Korte zwartfade om een sprong of een draaistap te verbergen. */
function vrSprong(doen) {
  if (!vrFade) { doen(); return; }
  S.fade = { t: 0, doen };
  vrFade.visible = true;
}
function vrFadeStap(dt) {
  if (!S.fade || !vrFade) return;
  S.fade.t += dt / 0.12;
  if (S.fade.t < 1) vrFade.material.opacity = Math.min(1, S.fade.t * 2);
  else if (S.fade.t < 2) {
    if (S.fade.doen) { S.fade.doen(); S.fade.doen = null; }
    vrFade.material.opacity = Math.max(0, 2 - S.fade.t);
  } else { vrFade.material.opacity = 0; vrFade.visible = false; S.fade = null; }
}
/** Waar de boog van de teleport neerkomt: eerste treffer op het model of op de VR-vloer. */
function vrMik(ctrl) {
  const o = V3(), d = V3(0, 0, -1), q = new THREE.Quaternion();
  ctrl.getWorldPosition(o); ctrl.getWorldQuaternion(q); d.applyQuaternion(q);
  const pts = []; const p = o.clone(), v = d.clone().multiplyScalar(6); let doel = null;
  const mikbaar = [root, ...(vrVloer ? [vrVloer] : [])];
  for (let i = 0; i < 24; i++) {
    const vorige = p.clone();
    p.addScaledVector(v, 0.06); v.y -= 9.81 * 0.06;
    pts.push(p.clone());
    if (!doel) {
      const seg = p.clone().sub(vorige); const len = seg.length();
      const rc = new THREE.Raycaster(vorige, seg.normalize(), 0, len);
      const hit = rc.intersectObjects(mikbaar, true).find(h => h.object.visible);
      if (hit) { doel = hit.point.clone(); for (let j = pts.length; j < 24; j++) pts.push(doel.clone()); break; }
    }
  }
  vrBoog.geometry.setFromPoints(pts);
  vrBoog.visible = true; vrRing.visible = !!doel;
  if (doel) vrRing.position.copy(doel).add(V3(0, 0.02, 0));
  return doel;
}
function vrBoogWeg() { if (vrBoog) { vrBoog.visible = false; vrRing.visible = false; } S.tpDoel = null; }
/** Verzet de speler naar een absolute positie in de wereld. */
function vrNaar(p) {
  const h = V3().setFromMatrixPosition(cam.matrixWorld);
  S.vrPos.x += p.x - h.x; S.vrPos.z += p.z - h.z; S.vrPos.y = p.y;
  vrPasToe(); S.zweeft = false;
}
function vrPasToe() {
  if (!S.basisRef) return;
  const q = new THREE.Quaternion().setFromAxisAngle(V3(0, 1, 0), -S.vrPos.draai);
  const p = V3(-S.vrPos.x, -S.vrPos.y, -S.vrPos.z).applyQuaternion(q);
  try {
    renderer.xr.setReferenceSpace(S.basisRef.getOffsetReferenceSpace(
      new XRRigidTransform({ x: p.x, y: p.y, z: p.z }, { x: q.x, y: q.y, z: q.z, w: q.w })));
  } catch (e) { /* niet elke browser laat dit toe */ }
}
/** Draaien om je hoofd, niet om de oorsprong: anders zwiep je door de ruimte. */
function vrDraai(hoek) {
  const h = V3().setFromMatrixPosition(cam.matrixWorld);
  const c = Math.cos(hoek), s = Math.sin(hoek);
  const dx = S.vrPos.x - h.x, dz = S.vrPos.z - h.z;
  S.vrPos.x = h.x + dx * c - dz * s; S.vrPos.z = h.z + dx * s + dz * c;
  S.vrPos.draai += hoek; vrPasToe();
}

/** De vloer en de achtergrond die je in VR ziet: in AR kijk je door de bril naar de echte kamer,
 *  in VR is er niets, en dan zweeft het model in het zwart. */
let vrVloer = null;
function vrDecor(aan) {
  if (aan && !vrVloer) {
    vrVloer = new THREE.Mesh(new THREE.CircleGeometry(120, 64).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0x20262e, roughness: 1 }));
    vrVloer.name = 'VR-vloer'; vrVloer.renderOrder = -1; scene.add(vrVloer);
  }
  if (vrVloer) vrVloer.visible = aan;
  if (aan) {
    const b = new THREE.Box3().setFromObject(root);
    if (vrVloer && isFinite(b.min.y)) vrVloer.position.y = Math.min(0, b.min.y) - 0.02;
    scene.background = new THREE.Color(0x0b1016);
  } else scene.background = null;
}

async function startAR(modus = 'ar') {
  if (!S.data) return;
  const vr = modus === 'vr';
  try {
    session = vr
      ? await navigator.xr.requestSession('immersive-vr', { requiredFeatures: ['local-floor'], optionalFeatures: ['hand-tracking', 'bounded-floor'] })
      : await navigator.xr.requestSession('immersive-ar', { requiredFeatures: ['local-floor'], optionalFeatures: ['hand-tracking', 'plane-detection', 'anchors', 'hit-test'] });
  } catch (e) {
    const inClaude = !!(window.AR_CFG?.artifact || window.AR_CFG?.demo);
    const M = vr ? 'VR' : 'AR';
    melding(!navigator.xr ? 'Dit toestel heeft geen WebXR. Open de app in de browser van de Meta Quest 3.'
      : inClaude ? M + ' kon niet starten binnen deze Claude-pagina (' + e.message + '). Open de app via je GitHub-site in de Quest-browser.'
      : M + ' kon niet starten: ' + e.message, 9000);
    return;
  }
  S.vr = vr;
  renderer.xr.setReferenceSpaceType('local-floor');
  await renderer.xr.setSession(session);
  refSpace = renderer.xr.getReferenceSpace();
  S.basisRef = refSpace; S.vrPos = { x: 0, y: 0, z: 0, draai: 0 };
  S.comfort = vrComfortLees(); S.mikt = false; S.tpDoel = null; S.zweeft = false; S.draaiKlaar = true; S.fade = null;
  S.kalBron = null; S.autoGeprobeerd = false; S.autoTeller = 0; S.floorScan = false; S.diagStart = performance.now(); S.diagGemeld = false;
  vrDecor(vr);
  if (!panel) { panel = new Panel(); scene.add(panel.mesh); }
  if (!ctrls.length) setupControllers();
  S.panelVrij = false; panel.mesh.visible = true;
  session.addEventListener('end', () => { scanGroep.clear(); session = null; S.vr = false; vrDecor(false); zetSnede(false); S.snede = null; resize(); S.anchor = null; melding((vr ? 'VR' : 'AR') + ' gestopt. Wijzigingen zijn bewaard op dit toestel.'); });
  // startpositie
  const uuid = LS.get('anchor:' + S.entry.id);
  if (vr) {
    zetStart();
    S.panelMelding = 'VR: je staat midden in het model. Linkerstick = lopen, rechterstick = draaien, '
      + 'voor/achter op de rechterstick = omhoog en omlaag. Uitlijnen hoeft niet.';
  } else if (S.pendingMarker) { S.mode = 'kalibreren'; startSub('qr'); }
  else if (uuid && session.restorePersistentAnchor) {
    try { S.anchor = await session.restorePersistentAnchor(uuid); S.panelMelding = 'Positie hersteld van vorige keer (anchor). Controleer en verfijn indien nodig.'; } catch { S.panelMelding = 'Bewaarde positie niet gevonden — kalibreer via QR of 2 hoeken.'; zetStart(); }
  } else { zetStart(); S.panelMelding = 'Model voorlopig rond jou geplaatst. Kies Kalibreren om uit te lijnen.'; }
  panelUpdate();
}
function zetStart() {
  // projectmidden onder de gebruiker
  let cx = 0, cz = 0;
  if (S.data.soort === 'ruimte') [cx, cz] = polyCentroid(S.data.ruimte.vloer);
  root.matrix.makeTranslation(-cx, 0, -cz); root.matrixWorldNeedsUpdate = true;
}

// ---------- paneelinhoud ----------
function panelUpdate() {
  if (!panel) return;
  const acts = [];
  let info = S.panelMelding ? S.panelMelding + '\n' : '';
  const ruimte = S.data?.soort === 'ruimte';
  const m = S.mode;
  if (m === 'menu') {
    const cats = { db: 'Database', scan: 'Eigen project', ifc: 'Revit' };
    if (S.vr && S.menuCat === 'comfort') {
      const C = S.comfort;
      acts.push({ id: 'cf:preset:comfortabel', label: 'Comfortabel', active: C.preset === 'comfortabel', kleur: '#3ddc84' },
        { id: 'cf:preset:gemiddeld', label: 'Gemiddeld', active: C.preset === 'gemiddeld', kleur: '#3ddc84' },
        { id: 'cf:preset:ervaren', label: 'Ervaren', active: C.preset === 'ervaren', kleur: '#3ddc84' },
        { id: 'cf:beweeg', label: C.beweeg === 'teleport' ? 'Bewegen: teleport' : 'Bewegen: joystick' },
        { id: 'cf:draai', label: 'Draaien: ' + (C.draai === 'vloeiend' ? 'vloeiend' : C.draai + '°') },
        { id: 'cf:snelheid', label: 'Snelheid: ' + C.snelheid },
        { id: 'cf:vignet', label: 'Tunnelzicht: ' + C.vignet },
        { id: 'cf:zweef', label: 'Zweven: ' + C.zweef },
        { id: 'cf:reset', label: 'Terug naar het begin', kleur: '#4da3ff' },
        { id: 'menu:terug', label: '◀ Terug' });
      info += 'Comfort in VR. Word je misselijk, kies dan Comfortabel: je springt met de teleport in '
        + 'plaats van te wandelen, draait in stappen van 30° en krijgt tunnelzicht tijdens het bewegen.\n'
        + 'Teleport: duw de linkerstick naar voren, mik met de boog en laat los. De keuze wordt bewaard en '
        + 'geldt ook in de VR-viewer op je computer.';
    } else if (!S.menuCat) {
      for (const [k, l] of Object.entries(cats)) acts.push({ id: 'menu:cat:' + k, label: l, kleur: '#4da3ff' });
      if (S.vr) acts.push({ id: 'menu:cat:comfort', label: 'Comfort', kleur: '#c08cff' });
      acts.push({ id: 'stop', label: S.vr ? 'Stop VR' : 'Stop AR', kleur: '#ff5b5b' });
      info += `Hoofdmenu. Nu open: ${S.data?.naam || '—'}.\n` + (S.vr
        ? `VR · ${S.comfort.beweeg === 'teleport' ? 'linkerstick vooruit = mikken en loslaten om te springen' : 'linkerstick = wandelen'}, `
          + `rechterstick = draaien${S.comfort.draai === 'vloeiend' ? '' : ' in stappen van ' + S.comfort.draai + '°'}`
          + `${S.comfort.zweef === 'aan' ? ', voor/achter = omhoog en omlaag' : ''}. Linkertrekker = sneller. Zie Comfort.`
        : 'Database = vaste lokalen · Eigen project = ingemeten met de bril · Revit = je IFC-modellen.');
    } else {
      const lijst = S.projecten.filter(p => tabVan(p) === S.menuCat).slice(0, 11);
      lijst.forEach(p => acts.push({ id: 'menu:proj:' + S.projecten.indexOf(p), label: p.naam, active: S.entry?.id === p.id }));
      acts.push({ id: 'menu:terug', label: '◀ Terug' });
      info += `${cats[S.menuCat]}: kies een project.` + (!lijst.length ? '\nNog geen projecten in deze categorie.' : '') + (S.menuCat === 'scan' ? '\nEen nieuw project maak je op het startscherm (buiten AR).' : '') + (S.menuCat === 'ifc' ? '\nEen IFC uploaden doe je op het startscherm (buiten AR).' : '');
    }
  } else if (m === 'verkennen') {
    for (const [k, l] of Object.entries(LAGEN)) if (k !== 'ifc' || !ruimte) acts.push({ id: 'laag:' + k, label: l.naam, active: S.lagen[k] !== false, kleur: '#' + l.kleur.toString(16).padStart(6, '0') });
    acts.push({ id: 'labels', label: 'Labels', active: S.labels }, { id: 'v:terug', label: 'Terug op zijn plaats', disabled: !S.verplaatst || !S.kalMatrix }, { id: 'stop', label: S.vr ? 'Stop VR' : 'Stop AR', kleur: '#ff5b5b' });
    info += S.hoverInfo || ('Wijs met de straal naar een leiding of element voor info.\n'
      + 'Met de lagen hierboven zet je structuur, wapening en technieken los aan en uit.'
      + (S.vr ? '' : '\nWandelen zonder te stappen: linker joystick = verplaatsen, rechter joystick = draaien.'));
  } else if (m === 'rondgang') {
    S.rg ||= 0; const st = RONDGANG[S.rg];
    if (!ruimte) info += 'De rondgang is er voor ruimte-projecten (database of eigen project).';
    else {
      if (st.id === 'scan') acts.push({ id: 'rg:auto', label: 'Uitlijnen', kleur: '#4da3ff' }, { id: 'rg:deur', label: 'Deur aanwijzen', active: S.sub === 'deurkies' }, { id: 'rg:maten', label: 'Maten overnemen', kleur: '#4da3ff' }, { id: 'rg:capture', label: 'Scan opnieuw' }, { id: 'rg:toon', label: scanGroep.children.length ? 'Scan verbergen' : 'Scan tonen' });
      acts.push({ id: 'rg:-', label: '◀ Vorige', disabled: S.rg === 0 }, { id: 'rg:+', label: S.rg === RONDGANG.length - 1 ? 'Klaar ✓' : 'Volgende ▶', kleur: '#3ddc84' }, { id: 'rg:ongedaan', label: 'Laatste wissen', disabled: !st.type });
      const n = st.type ? [...S.data.ruimte.objecten, ...S.data.ruimte.openingen].filter(o => o.type === st.type && o.bevestigd).length : 0;
      const v = volledigheid({ ...S.data, fotosAantal: S.data.fotosAantal });
      if (S.scanInfo && st.id === 'scan') info += S.scanInfo + '\n';
      info += `Stap ${S.rg + 1}/${RONDGANG.length} — ${st.titel}${st.type && st.type !== 'naad' ? ` (${n} aangeduid)` : ''}\n${st.tekst}\nVolledigheid project: ${v ? v.pct : 0}%`;
    }
  } else if (m === 'kalibreren') {
    // stap 1 — uitlijnen op de ruimte
    acts.push({ id: 'k:auto', label: '1 · Scan uitlijnen', disabled: !ruimte, kleur: '#4da3ff' },
      { id: 'k:hoeken', label: '1 · 2 hoeken', active: S.sub === 'hoeken', disabled: !ruimte },
      { id: 'k:qr', label: '1 · QR-kruisjes', active: S.sub === 'qr' },
      { id: 'k:deur', label: '1 · Deur aanwijzen', active: S.sub === 'deurkies', disabled: !ruimte });
    // stap 2 — met de joysticks bijstellen
    acts.push({ id: 'k:bijstel', label: S.bijstellen ? '2 · Bijstellen AAN' : '2 · Bijstellen uit', active: S.bijstellen, kleur: '#3ddc84' },
      { id: 'k:stap', label: 'Stap: ' + (S.kalGrof ? 'grof' : 'fijn'), disabled: !S.bijstellen },
      { id: 'k:terug', label: 'Terug naar stap 1', disabled: !S.kalMatrix || !kalAfwijking()?.iets },
      { id: 'k:anchor', label: 'Vastleggen ✓', kleur: '#3ddc84' });
    // hulpmiddelen
    acts.push({ id: 'k:scan', label: scanGroep.children.length ? 'Scan verbergen' : 'Scan tonen' },
      { id: 'k:reg', label: 'QR registreren', active: S.sub === 'reg' }, { id: 'k:blad', label: 'Blad: ' + S.markerId },
      { id: 'k:midden', label: 'Midden hier' }, { id: 'k:draai', label: 'Draai 90°' },
      { id: 'k:klaar', label: 'Klaar', kleur: '#3ddc84' });
    info += (S.scanInfo ? S.scanInfo + '\n' : '') + kalibratieTekst();
  } else if (m === 'inmeten') {
    acts.push({ id: 'i:scan', label: 'Uit ruimte-scan', disabled: !ruimte }, { id: 'i:capture', label: 'Scan opnieuw' }, { id: 'i:hoeken', label: 'Hoeken tikken', active: S.sub === 'ihoeken', disabled: !ruimte },
      { id: 'i:sluit', label: 'Sluit vorm', disabled: S.sub !== 'ihoeken' || S.punten.length < 3 }, { id: 'i:plafond', label: 'Plafond wijzen', active: S.sub === 'plafond', disabled: !ruimte },
      { id: 'i:h+', label: 'Hoogte +5 cm', disabled: !ruimte }, { id: 'i:h-', label: 'Hoogte −5 cm', disabled: !ruimte },
      { id: 'i:vloer', label: 'Vloer: ' + (VLOERTYPES[S.data?.gebouw?.vloer] || '—'), disabled: !ruimte }, { id: 'i:verw', label: 'Verw.: ' + (S.data?.gebouw?.verwarming || '—'), disabled: !ruimte },
      { id: 'i:ongedaan', label: 'Wis punten' }, { id: 'i:draai', label: 'Inrichting 180°', disabled: !ruimte }, { id: 'i:spiegel', label: 'Inrichting spiegelen', disabled: !ruimte });
    info += ruimte ? `Ruimte: ${S.data.ruimte.vloer.length} hoeken, hoogte ${S.data.ruimte.hoogte.toFixed(2)} m.\n` + (S.sub === 'ihoeken' ? `Wijs de vloerhoeken één voor één aan en druk de trekker (${S.punten.length} gezet). Daarna "Sluit vorm".` : S.sub === 'plafond' ? 'Wijs de hoek plafond–wand aan boven een vloerhoek en druk de trekker.' : 'Eerst kalibreren (zodat deur/schacht/lavabo goed liggen), dan inmeten.\n"Uit ruimte-scan" gebruikt de muren uit de Ruimte-instelling van de Quest.') : 'Inmeten werkt voor ruimte-projecten (niet voor IFC).';
  } else if (m === 'plaatsen') {
    for (const t of ['deur', 'raam', 'lavabo', 'radiator', 'stopcontact', 'schakelaar', 'lichtpunt', 'schacht', 'ventiel', 'rookmelder', 'kolom', 'naad']) acts.push({ id: 'p:' + t, label: t[0].toUpperCase() + t.slice(1), active: S.plaatsType === t, disabled: !ruimte });
    acts.push({ id: 'p:wis', label: 'Verwijder', active: S.plaatsType === 'wis', disabled: !ruimte });
    info += ruimte ? `Gekozen: ${S.plaatsType}. Wijs naar de echte plek in de kamer (muur, plafond of vloer) en druk de trekker.\nWat je plaatst geldt als BEVESTIGD; de app trekt de leidingen ernaartoe volgens het AREI.${S.plaatsType === 'schacht' ? '\nSchacht: tik twee tegenoverliggende hoeken op de vloer.' : ''}` : 'Plaatsen werkt voor ruimte-projecten.';
  } else if (m === 'snede') {
    acts.push({ id: 's:v', label: 'Verticaal', active: S.snede === 'v' }, { id: 's:h', label: 'Horizontaal', active: S.snede === 'h' }, { id: 's:vast', label: S.snedeVast ? 'Losmaken' : 'Vastzetten' }, { id: 's:uit', label: 'Uit' });
    info += 'Het snijvlak volgt je rechterhand. Trekker = vastzetten/losmaken.';
  } else if (m === 'meten') {
    acts.push({ id: 'm:wis', label: 'Wis meting' });
    info += 'Boorcheck: houd de witte punt tegen de muur — je ziet de afstand tot de dichtstbijzijnde leiding.\nTrekker = meetlint (2 punten).\n' + (S.meetInfo || '');
  } else if (m === 'notities') {
    for (const t of ['Opmerking', 'Scheur', 'Vochtvlek', 'Vraag', 'Foto nodig', 'OK']) acts.push({ id: 'n:' + t, label: t, active: S.notitieType === t });
    acts.push({ id: 'n:wis', label: 'Wis laatste' });
    info += `Trekker = pin "${S.notitieType}" op de witte punt. ${S.notities.length} notitie(s). Bewaard op dit toestel en mee geëxporteerd.`;
  } else if (m === 'fasen') {
    acts.push({ id: 'f:-', label: '◀ Vorige' }, { id: 'f:+', label: 'Volgende ▶' }, { id: 'f:0', label: 'Alles' });
    info += 'Fase: ' + FASEN[S.fase];
  } else if (m === 'niveau') {
    const nv = S.model?.niveaus || [];
    if (!nv.length) info += 'Dit project heeft geen verdiepingen in het model. De Niveau-knop werkt bij de gebouwmodellen (Ufo, Labo Magnel).';
    else {
      nv.forEach((n, i) => acts.push({ id: 'nv:' + i, label: kortNiveau(n), active: S.niveau === i, kleur: '#4da3ff' }));
      acts.push({ id: 'nv:begin', label: 'Beginhoogte', active: S.niveau === null });
    }
    acts.push({ id: 'nv:verplaats', label: S.bijstellen ? 'Verplaatsen AAN' : 'Verplaatsen uit', active: S.bijstellen, kleur: '#3ddc84' },
      { id: 'nv:stap', label: 'Stap: ' + (S.kalGrof ? 'grof' : 'fijn'), disabled: !S.bijstellen });
    const hier = S.niveau !== null && nv[S.niveau] ? nv[S.niveau] : null;
    info += (hier ? `Je staat op ${hier.naam} (peil ${nl(hier.peil, 2)} m). Alles eronder zit onder je voeten, alles erboven boven je hoofd.\n`
      : `Beginhoogte: ${S.data?.naam || 'het model'} staat zoals het project het zet.\n`)
      + (S.bijstellen
        ? `Verplaatsen AAN (${S.kalGrof ? 'grof' : 'fijn'}) — linker joystick: schuiven · rechter joystick: draaien en hoogte.`
          + (S.vr ? '\nZolang dit aan staat, loop je niet: de joysticks sturen het model.' : '')
        : 'Kies een verdieping om erop te gaan staan. Zet "Verplaatsen" aan om het model met de joysticks te schuiven, te draaien en in hoogte te regelen.');
  } else if (m === 'presentatie') {
    acts.push({ id: 'pr:verberg', label: 'Menu verbergen' }, { id: 'labels', label: 'Labels', active: S.labels });
    info += 'Grote labels. Menu terug: knop Y (links) of B (rechts).';
  }
  const af = m === 'kalibreren' ? kalAfwijking() : null;
  const statusTekst = S.vr
    ? `VR \u00b7 hoogte ${nl(S.vrPos?.y || 0, 1, true)} m t.o.v. de startvloer`
    : af && af.iets
      ? `\u0394 ${(af.vlak * 100).toFixed(0)} cm \u00b7 ${nl(af.draai, 1, true)}\u00b0 \u00b7 ${nl(af.hoogte * 100, 0, true)} cm`
      : (S.kalBron ? 'uitgelijnd: ' + S.kalBron : 'niet uitgelijnd');
  panel.set({ acols: m === 'menu' && S.menuCat ? 2 : 4, title: S.data?.naam || 'AR-Bouw', status: statusTekst, statusKleur: S.vr ? '#c08cff' : af && af.iets ? '#8cc4ff' : S.kalBron ? '#5be38f' : '#ffb340', modes: MODES, activeMode: m, actions: acts, info, plan: m === 'kalibreren' && S.sub === 'hoeken' && ruimte ? { poly: S.data.ruimte.vloer, hl: S.punten.length } : null });
}
/** "110 - Niveau +1 (aula), +28,31" wordt "Niveau +1" — anders past het niet op de knop. */
/** Zet de vloer van verdieping i op je voeten. null = terug naar de hoogte uit het project. */
function zetNiveau(i) {
  const m = S.model, nv = m?.niveaus || [];
  if (!m?.group || m.voetBasis === undefined) { S.panelMelding = 'Dit project heeft geen verdiepingen om op te staan.'; return; }
  const peil = i === null ? (S.entry?.basis?.voetpeil || 0) : nv[i]?.peil;
  if (peil === undefined) return;
  m.group.position.y = m.voetBasis - peil;
  S.niveau = i;
  S.panelMelding = i === null ? 'Terug op de beginhoogte van het project.'
    : `Je staat nu op ${nv[i].naam} (peil ${nl(peil, 2)} m).`;
  melding(S.panelMelding, 3000);
}
function kortNiveau(n) {
  let t = String(n.naam || '').replace(/^\s*\d+\s*[-\u2013]\s*/, '').split('(')[0].split(',')[0].trim();
  if (t.length > 18) t = t.slice(0, 17).trim() + '\u2026';
  return t || (nl(n.peil, 2) + ' m');
}
function kalibratieTekst() {
  const t = {
    deurkies: 'Staat de deur aan de verkeerde kant? Wijs met de straal de ONDERKANT van je echte deur (de drempel) aan en druk de trekker. De app draait het model dan zelf de juiste kant op.',
    hoeken: `Wijs vloerhoek ${S.punten.length + 1} van 2 aan (zie plannetje: oranje punt) en druk de trekker.`,
    qr: `Blad ${S.markerId}: raak met de witte punt het LINKER kruisje aan en druk de trekker, daarna het RECHTER. ${S.punten.length}/2.` + (S.punten.length >= 2 ? '\nOptioneel: tik nog punten op DEZELFDE muur, zo ver mogelijk van het blad (betere hoek). Dan "Klaar".' : ''),
    reg: `Registreren van blad ${S.markerId}: lijn het model eerst goed uit. Raak dan het LINKER en RECHTER kruisje aan. ${S.punten.length}/2.`,
  }[S.sub];
  const a = kalAfwijking();
  const basis = t || [
    '1 · Lijn uit met de scan, met 2 hoeken of met een QR-blad.',
    S.bijstellen
      ? `2 · Bijstellen AAN (${S.kalGrof ? 'grof' : 'fijn'}) \u2014 links: schuiven \u00b7 rechts: draaien + hoogte.`
      : '2 · Bijstellen staat uit \u2014 druk de groene knop om met de joysticks bij te sturen.',
    a && a.iets
      ? `Bijgesteld: ${(a.vlak * 100).toFixed(0)} cm \u00b7 ${nl(a.draai, 1, true)}\u00b0 \u00b7 hoogte ${nl(a.hoogte * 100, 0, true)} cm. "Vastleggen" bewaart deze stand.`
      : (S.kalMatrix ? 'Staat exact zoals stap 1 het zette. "Vastleggen" bewaart deze stand.' : 'Nog niet uitgelijnd.'),
  ].join('\n');
  return basis + (S.markers.length ? `\nBekende bladen: ${S.markers.map(m => m.id).join(', ')}` : '');
}
function startSub(sub) { S.sub = sub; S.punten = []; S.extraWand = []; puntenGroep.clear(); panelUpdate(); }

function onAction(id) {
  const [k, v] = id.split(':');
  S.panelMelding = '';
  if (k === 'cf') {
    const C = S.comfort, w = id.split(':')[2];
    const volgende = (lijst, nu) => lijst[(lijst.indexOf(nu) + 1) % lijst.length];
    if (v === 'preset') vrComfortZet({ preset: w, ...VR_PRESETS[w] });
    else if (v === 'beweeg') vrComfortZet({ beweeg: C.beweeg === 'teleport' ? 'joystick' : 'teleport', preset: 'eigen' });
    else if (v === 'draai') vrComfortZet({ draai: volgende(['30', '45', 'vloeiend'], C.draai), preset: 'eigen' });
    else if (v === 'snelheid') vrComfortZet({ snelheid: volgende(['rustig', 'normaal', 'snel'], C.snelheid), preset: 'eigen' });
    else if (v === 'vignet') vrComfortZet({ vignet: volgende(['uit', 'licht', 'sterk'], C.vignet), preset: 'eigen' });
    else if (v === 'zweef') vrComfortZet({ zweef: C.zweef === 'aan' ? 'uit' : 'aan', preset: 'eigen' });
    else if (v === 'reset') { S.vrPos = { x: 0, y: 0, z: 0, draai: 0 }; S.zweeft = false; vrPasToe(); S.panelMelding = 'Terug op het startpunt.'; }
    if (v !== 'reset') { S.mikt = false; vrBoogWeg(); }
    panelUpdate(); return;
  }
  if (k === 'menu') {
    const w = id.split(':')[2];
    if (v === 'cat') S.menuCat = w;
    else if (v === 'terug') S.menuCat = null;
    else if (v === 'proj') {
      const p = S.projecten[+w];
      if (p) openProject(p).then(() => {
        S.kalBron = null; S.autoGeprobeerd = false; S.autoTeller = 0; S.anchor = null;
        if (session) { zetStart(); S.mode = 'verkennen'; S.panelMelding = `${p.naam} geopend. ${p.soort === 'ruimte' ? 'De app lijnt automatisch uit op je ruimte-scan.' : 'Lijn uit met grijpen of een QR-blad (Kalibreren).'}`; }
        S.menuCat = null; panelUpdate();
      });
    }
    panelUpdate(); return;
  }
  if (k === 'mode') { S.mode = v; S.sub = null; S.punten = []; puntenGroep.clear(); if (v !== 'snede') { zetSnede(false); S.snede = null; } if (v === 'meten') S.meet.a = null; meetLijn.visible = false; if (meetLabel) meetLabel.visible = false; updateZichtbaarheid(); }
  else if (k === 'laag') { S.lagen[v] = !S.lagen[v]; updateZichtbaarheid(); }
  else if (id === 'labels') { S.labels = !S.labels; updateZichtbaarheid(); }
  else if (id === 'stop') { session?.end(); }
  else if (id === 'v:terug') { if (S.kalMatrix) { root.matrix.copy(S.kalMatrix); root.matrixWorldNeedsUpdate = true; S.verplaatst = false; S.panelMelding = 'Model terug op de uitgelijnde plaats.'; } }
  else if (k === 'k') {
    if (v === 'auto') pending.push((fr) => autoUitlijnen(fr, false));
    else if (v === 'deur') startSub('deurkies');
    else if (v === 'scan') { if (scanGroep.children.length) { scanGroep.clear(); S.scanInfo = null; } else pending.push((fr) => { toonScan(fr); panelUpdate(); }); }
    else if (v === 'hoeken' || v === 'qr' || v === 'reg') {
      if (v === 'qr' && !S.markers.find(m => m.id === S.markerId)) { S.panelMelding = `Blad ${S.markerId} is nog niet geregistreerd voor dit project. Lijn eerst uit (2 hoeken of grijpen) en kies "QR registreren".`; }
      else startSub(v);
    } else if (v === 'blad') { const n = (parseInt(S.markerId.slice(1)) % 8) + 1; S.markerId = 'M' + n; }
    else if (v === 'bijstel') { S.bijstellen = !S.bijstellen; S.panelMelding = S.bijstellen ? 'Bijstellen aan: linker joystick verschuift, rechter draait en regelt de hoogte.' : 'Bijstellen uit.'; }
    else if (v === 'stap') { S.kalGrof = !S.kalGrof; }
    else if (v === 'terug') { if (S.kalMatrix) { root.matrix.copy(S.kalMatrix); root.matrixWorldNeedsUpdate = true; S.anchor = null; S.kalBron = S.kalBron?.replace(' + handmatig', '') || S.kalBron; S.panelMelding = 'Terug naar de uitlijning van stap 1.'; } }
    else if (v === 'anchor') pending.push(bewaarAnchor);
    else if (v === 'midden') pending.push(middenHier);
    else if (v === 'draai') { const c = projMidden(); const T = new THREE.Matrix4().makeTranslation(c.x, 0, c.z).multiply(new THREE.Matrix4().makeRotationY(Math.PI / 2)).multiply(new THREE.Matrix4().makeTranslation(-c.x, 0, -c.z)); root.matrix.premultiply(T); root.matrixWorldNeedsUpdate = true; S.anchor = null; }
    else if (v === 'klaar') { if (S.sub === 'qr' && S.punten.length >= 2) rondQRaf(); S.sub = null; S.punten = []; puntenGroep.clear(); }
  } else if (k === 'i') {
    if (v === 'scan') pending.push(inmetenUitScan);
    else if (v === 'capture') { if (session?.initiateRoomCapture) session.initiateRoomCapture().catch(() => {}); else S.panelMelding = 'Ruimte-scan starten wordt door deze browser niet ondersteund. Doe het via Quest-instellingen › Fysieke ruimte › Ruimte-instelling.'; }
    else if (v === 'hoeken') startSub('ihoeken');
    else if (v === 'sluit') sluitVorm();
    else if (v === 'plafond') startSub('plafond');
    else if (v === 'h+' || v === 'h-') { S.data.ruimte.hoogte = +(S.data.ruimte.hoogte + (v === 'h+' ? 0.05 : -0.05)).toFixed(3); bewaarData(); bouwModel(); }
    else if (v === 'vloer') { const ks = Object.keys(VLOERTYPES); S.data.gebouw.vloer = ks[(ks.indexOf(S.data.gebouw.vloer) + 1) % ks.length]; bewaarData(); bouwModel(); }
    else if (v === 'verw') { const ks = ['vloer', 'radiator', 'geen']; S.data.gebouw.verwarming = ks[(ks.indexOf(S.data.gebouw.verwarming) + 1) % ks.length]; bewaarData(); bouwModel(); }
    else if (v === 'ongedaan') startSub(S.sub);
    else if (v === 'draai' || v === 'spiegel') { transformeerInrichting(v); }
  } else if (k === 'rg') {
    const st = RONDGANG[S.rg || 0];
    if (v === 'auto') pending.push((fr) => autoUitlijnen(fr, false));
    else if (v === 'deur') { S.sub = 'deurkies'; }
    else if (v === 'maten') pending.push(inmetenUitScan);
    else if (v === 'capture') { if (session?.initiateRoomCapture) session.initiateRoomCapture().catch(() => {}); }
    else if (v === 'toon') { if (scanGroep.children.length) { scanGroep.clear(); S.scanInfo = null; } else pending.push((fr) => { toonScan(fr); panelUpdate(); }); }
    else if (v === '+' || v === '-') {
      if (v === '+' && S.rg === RONDGANG.length - 1) { S.mode = 'verkennen'; S.panelMelding = 'Rondgang klaar ✓ Druk Stop AR en daarna "Stuur naar Claude" of "Exporteer project".'; }
      else { S.rg = Math.max(0, Math.min(RONDGANG.length - 1, (S.rg || 0) + (v === '+' ? 1 : -1))); }
      S.sub = null; S.punten = []; puntenGroep.clear(); S.plaatsType = RONDGANG[S.rg].type || 'stopcontact';
    } else if (v === 'ongedaan' && st.type) {
      const R = S.data.ruimte;
      for (const lijst of ['objecten', 'openingen']) { const i = R[lijst].map(o => o.type === st.type && o.bevestigd).lastIndexOf(true); if (i >= 0) { R[lijst].splice(i, 1); break; } }
      bewaarData(); bouwModel(); S.panelMelding = 'Laatste ' + st.titel.toLowerCase() + ' gewist.';
    }
  } else if (k === 'p') { if (v === 'wis') S.plaatsType = 'wis'; else S.plaatsType = v; S.punten = []; puntenGroep.clear(); }
  else if (k === 's') {
    if (v === 'uit') { S.snede = null; zetSnede(false); }
    else if (v === 'vast') S.snedeVast = !S.snedeVast;
    else { S.snede = v; S.snedeVast = false; zetSnede(true); }
  } else if (k === 'm') { S.meet.a = null; meetLijn.visible = false; puntenGroep.clear(); }
  else if (k === 'n') { if (v === 'wis') { S.notities.pop(); LS.set('notes:' + S.entry.id, S.notities); tekenNotities(); updateZichtbaarheid(); } else S.notitieType = v; }
  else if (k === 'f') { S.fase = v === '0' ? 0 : Math.max(0, Math.min(5, S.fase + (v === '+' ? 1 : -1))); $('fase').value = S.fase; $('faseNaam').textContent = FASEN[S.fase]; updateZichtbaarheid(); }
  else if (k === 'nv') {
    if (v === 'verplaats') { S.bijstellen = !S.bijstellen; S.panelMelding = S.bijstellen ? 'Verplaatsen aan: linker joystick schuift, rechter draait en regelt de hoogte.' : 'Verplaatsen uit.'; }
    else if (v === 'stap') { S.kalGrof = !S.kalGrof; }
    else if (v === 'begin') { zetNiveau(null); }
    else { zetNiveau(+v); }
  }
  else if (k === 'pr') { panel.mesh.visible = false; }
  panelUpdate();
}
const snedeVlak = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);
const pending = []; // acties die een XRFrame nodig hebben

function projMidden() {
  let c = V3();
  if (S.data?.soort === 'ruimte') { const [cx, cz] = polyCentroid(S.data.ruimte.vloer); c.set(cx, 0, cz); }
  return c.applyMatrix4(root.matrix);
}
function middenHier() {
  const cam = renderer.xr.getCamera(); const p = V3().setFromMatrixPosition(cam.matrixWorld);
  const d = V3(0, 0, -1).transformDirection(cam.matrixWorld); const yaw = Math.atan2(-d.z, d.x) - Math.PI / 2;
  let cx = 0, cz = 0; if (S.data.soort === 'ruimte') [cx, cz] = polyCentroid(S.data.ruimte.vloer);
  const M = new THREE.Matrix4().makeTranslation(p.x, S.floorY, p.z).multiply(new THREE.Matrix4().makeRotationY(yaw)).multiply(new THREE.Matrix4().makeTranslation(-cx, 0, -cz));
  zetKalibratie(M, 'midden hier (ruw)');
}
async function bewaarAnchor(frame) {
  if (!frame.createAnchor) { S.panelMelding = 'Anchors worden niet ondersteund in deze browser.'; panelUpdate(); return; }
  try {
    const p = V3(), q = new THREE.Quaternion(), s = V3(); root.matrix.decompose(p, q, s);
    const anchor = await frame.createAnchor(new XRRigidTransform({ x: p.x, y: p.y, z: p.z }, { x: q.x, y: q.y, z: q.z, w: q.w }), refSpace);
    if (anchor.requestPersistentHandle) {
      const oud = LS.get('anchor:' + S.entry.id);
      if (oud && session.deletePersistentAnchor) { try { await session.deletePersistentAnchor(oud); } catch { /* */ } }
      const uuid = await anchor.requestPersistentHandle(); LS.set('anchor:' + S.entry.id, uuid);
      S.panelMelding = 'Positie bewaard. Volgende keer laadt het model meteen op de juiste plek.';
    } else S.panelMelding = 'Positie bewaard voor deze sessie (blijvend bewaren niet ondersteund).';
    S.anchor = anchor;
    // de bijgestelde stand wordt de nieuwe referentie: de uitlezing begint weer op nul
    S.kalMatrix = root.matrix.clone(); S.verplaatst = false;
    if (!S.kalBron) S.kalBron = 'handmatig';
  } catch (e) { S.panelMelding = 'Bewaren mislukt: ' + e.message; }
  panelUpdate();
}

// ---------- selecteren ----------
function onSelect(st) {
  if (!session) return;
  const rc = rayFrom(st);
  if (panel?.mesh.visible) { const h = panel.pick(rc); if (h.hit) { if (h.id) onAction(h.id); return; } }
  const tip = tipWorld(st, st.source?.hand ? 1 : 0);
  const M = S.mode;
  if (M === 'rondgang') {
    const st = RONDGANG[S.rg || 0];
    if (S.sub === 'deurkies') { const w = vloerHit(rc); if (w) { kiesViaDeur(w); S.sub = null; } }
    else if (st.type) { S.plaatsType = st.type; plaats(rc); }
    panelUpdate(); return;
  }
  if (M === 'kalibreren') {
    if (S.sub === 'deurkies') { const w = vloerHit(rc); if (w) { kiesViaDeur(w); startSub(null); } }
    else if (S.sub === 'hoeken') {
      const w = vloerHit(rc); if (!w) return; S.punten.push(w); toonPunt(w, 0xffb340);
      if (S.punten.length === 2) {
        const poly = S.data.ruimte.vloer, P = [V3(poly[0][0], 0, poly[0][1]), V3(poly[1][0], 0, poly[1][1])];
        const W = S.punten.map(p => V3(p.x, S.floorY, p.z));
        zetKalibratie(losKalibratie(P, W), '2 hoeken'); startSub(null);
      }
    } else if (S.sub === 'qr' || S.sub === 'reg') {
      if (S.punten.length < 2) { S.punten.push(tip); toonPunt(tip, S.punten.length === 1 ? 0x3ddc84 : 0xff3b30); }
      else { S.extraWand.push(tip); toonPunt(tip, 0xffffff); }
      if (S.sub === 'reg' && S.punten.length === 2) {
        const inv = rootInv(); const L = S.punten[0].clone().applyMatrix4(inv), R = S.punten[1].clone().applyMatrix4(inv);
        const m = { id: S.markerId, L: L.toArray(), R: R.toArray(), datum: new Date().toISOString() };
        S.markers = S.markers.filter(x => x.id !== m.id).concat(m);
        LS.set('markers:' + S.entry.id, S.markers.filter(x => x.datum));
        S.panelMelding = `Blad ${m.id} geregistreerd. Volgende keer: QR scannen → 2 kruisjes aantikken.`; startSub(null);
      } else if (S.sub === 'qr' && S.punten.length === 2 && !S.extraWand.length) rondQRaf(true);
      else if (S.sub === 'qr' && S.extraWand.length) rondQRaf(true);
    }
  } else if (M === 'inmeten') {
    if (S.sub === 'ihoeken') { const w = vloerHit(rc); if (w) { S.punten.push(w); toonPunt(w, 0xffb340); } }
    else if (S.sub === 'plafond') {
      // dichtste punt van de straal tot de verticale lijn boven de dichtste vloerhoek
      const inv = rootInv(); const poly = S.data.ruimte.vloer;
      let best = null; for (const [x, z] of poly) { const w = V3(x, 0, z).applyMatrix4(root.matrix); const d = rc.ray.distanceSqToPoint(V3(w.x, 1.5, w.z)); if (!best || d < best.d) best = { d, w }; }
      const line = new THREE.Ray(V3(best.w.x, 0, best.w.z), V3(0, 1, 0)); const pa = V3(), pb = V3();
      rc.ray.distanceSqToSegment(line.origin, V3(best.w.x, 5, best.w.z), pa, pb);
      const h = pb.clone().applyMatrix4(inv).y; if (h > 1.8 && h < 6) { S.data.ruimte.hoogte = +h.toFixed(3); bewaarData(); bouwModel(); S.panelMelding = `Plafondhoogte ${h.toFixed(2)} m`; }
      startSub(null);
    }
  } else if (M === 'plaatsen') plaats(rc);
  else if (M === 'snede') S.snedeVast = !S.snedeVast;
  else if (M === 'meten') {
    if (!S.meet.a) { S.meet.a = tip; puntenGroep.clear(); toonPunt(tip, 0xffffff); }
    else { const d = S.meet.a.distanceTo(tip); toonPunt(tip, 0xffffff); meetLijn.geometry.setFromPoints([S.meet.a, tip]); meetLijn.visible = true; S.meetInfo = `Meetlint: ${(d * 100).toFixed(1)} cm`; zetMeetLabel(`${(d * 100).toFixed(1)} cm`, S.meet.a.clone().add(tip).multiplyScalar(0.5)); S.meet.a = null; }
  } else if (M === 'notities') {
    const p = tip.clone().applyMatrix4(rootInv());
    S.notities.push({ p: p.toArray().map(v => +v.toFixed(3)), t: S.notitieType, d: new Date().toLocaleString('nl-BE') });
    LS.set('notes:' + S.entry.id, S.notities); tekenNotities(); updateZichtbaarheid();
  } else if (M === 'verkennen' && S.highlight) { S.hoverInfo = pickTekst(S.highlight); }
  panelUpdate();
}
function rondQRaf(auto) {
  const mk = S.markers.find(m => m.id === S.markerId); if (!mk) return;
  const P = [V3(...mk.L), V3(...mk.R)];
  zetKalibratie(losKalibratie(P, S.punten.slice(0, 2), S.extraWand), `QR ${mk.id}` + (S.extraWand.length ? ` + ${S.extraWand.length} wandpunt(en)` : ''));
  S.pendingMarker = null;
  if (auto) S.panelMelding = 'Uitgelijnd. Tik eventueel nog punten op dezelfde muur (ver van het blad) voor een nauwkeurigere hoek, of kies Klaar.';
}
function vloerHit(rc) {
  const pl = new THREE.Plane(V3(0, 1, 0), -S.floorY); const p = V3();
  return rc.ray.intersectPlane(pl, p) ? p : null;
}
/** Deur, ramen en toestellen 180° draaien of spiegelen binnen de (ingemeten) kamer. */
function transformeerInrichting(soort) {
  if (soort === 'draai' && S.data.status !== 'ingemeten') { onAction('k:draai'); onAction('k:draai'); S.panelMelding = 'Model 180° gedraaid.'; return; }
  const R = S.data.ruimte, xs = R.vloer.map(p => p[0]), zs = R.vloer.map(p => p[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cz = (Math.min(...zs) + Math.max(...zs)) / 2;
  // spiegelen over de lange as van de kamer (links ↔ rechts als je door de deur kijkt)
  const langX = Math.max(...xs) - Math.min(...xs) >= Math.max(...zs) - Math.min(...zs);
  const f = soort === 'draai' ? (x, z) => [2 * cx - x, 2 * cz - z] : langX ? (x, z) => [x, 2 * cz - z] : (x, z) => [2 * cx - x, z];
  const r3 = v => +v.toFixed(3);
  for (const o of [...R.openingen, ...R.objecten]) {
    if (o.x0 != null) { const [a, b] = f(o.x0, o.z0), [c, d] = f(o.x1, o.z1); Object.assign(o, { x0: r3(a), z0: r3(b), x1: r3(c), z1: r3(d) }); }
    if (o.x != null) { const [a, b] = f(o.x, o.z); o.x = r3(a); o.z = r3(b); }
  }
  if (S.data.status !== 'ingemeten') {
    const n = R.vloer.length;
    R.vloer = R.vloer.map(([x, z]) => f(x, z).map(r3)).reverse();
    if (R.wanden) { const oud = R.wanden, nieuw = {}; for (let j = 0; j < n; j++) { const i = ((n - 2 - j) % n + n) % n; if (oud[i]) nieuw[j] = oud[i]; } R.wanden = nieuw; }
  }
  bewaarData(); bouwModel();
  S.panelMelding = soort === 'draai' ? 'Deur, raam en toestellen 180° gedraaid.' : 'Deur, raam en toestellen gespiegeld (links ↔ rechts).';
}
function sluitVorm() {
  if (S.punten.length < 3) return;
  const inv = rootInv();
  const poly = S.punten.map(p => { const q = V3(p.x, S.floorY, p.z).applyMatrix4(inv); return [+q.x.toFixed(3), +q.z.toFixed(3)]; });
  S.data.ruimte.vloer = poly; S.data.status = 'ingemeten'; delete S.data.ruimte.wanden;
  bewaarData(); bouwModel(); startSub(null); S.kalBron ||= 'inmeting';
  S.panelMelding = `Vorm bewaard (${poly.length} hoeken). Controleer deur/raam/schacht in "Plaatsen".`;
}

// ---------- inmeten uit de ruimte-scan van de Quest ----------
// ---------- automatisch uitlijnen op de ruimte-scan van de Quest ----------
/** Zoek rotatie + verschuiving die de modelvloer (projectkader) het best op de gescande vloer (wereld, xz) legt. */
export function pasVloerAan(model, scan, modelDeur = null, scanDeuren = []) {
  const cen = (P) => polyCentroid(P);
  const [mx, mz] = cen(model), [sx, sz] = cen(scan);
  const rand = (P) => P.map((p, i) => [p, P[(i + 1) % P.length]]);
  const dRand = (x, z, P) => { let d = Infinity; for (const [a, b] of rand(P)) { const dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz; let t = L2 ? ((x - a[0]) * dx + (z - a[1]) * dz) / L2 : 0; t = Math.max(0, Math.min(1, t)); d = Math.min(d, Math.hypot(x - a[0] - dx * t, z - a[1] - dz * t)); } return d; };
  const randen = rand(model).map(([a, b]) => ({ L: Math.hypot(b[0] - a[0], b[1] - a[1]), th: ang(b[0] - a[0], b[1] - a[1]) })).sort((p, q) => q.L - p.L);
  const thM = randen[0].th;
  const kand = new Set();
  for (const [a, b] of rand(scan)) { const th = ang(b[0] - a[0], b[1] - a[1]); for (const k of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) kand.add(+(th - thM + k).toFixed(4)); }
  // robuuste score: gemiddelde van de beste 70 % afstanden (een schachtkast die niet in de scan zit telt dan niet mee)
  const score = (M, ox = 0, oz = 0) => {
    const d = [];
    for (const [x, z] of M) d.push(dRand(x + ox, z + oz, scan));
    const Mo = M.map(([x, z]) => [x + ox, z + oz]);
    for (const [x, z] of scan) d.push(dRand(x, z, Mo));
    d.sort((p, q) => p - q); const k = Math.max(3, Math.ceil(d.length * 0.7));
    return d.slice(0, k).reduce((p, q) => p + q, 0) / k;
  };
  const lijst = [];
  for (const th of kand) {
    const c = Math.cos(th), sn = Math.sin(th);
    // rotatie rond Y (three.js): x' = x c + z s, z' = -x s + z c
    const tf = ([x, z]) => { const X = x - mx, Z = z - mz; return [X * c + Z * sn + sx, -X * sn + Z * c + sz]; };
    const M = model.map(tf);
    const sc0 = score(M);
    let sc = sc0;
    if (modelDeur && scanDeuren.length) { const [dx, dz] = tf(modelDeur); sc += 0.5 * Math.min(...scanDeuren.map(([x, z]) => Math.hypot(x - dx, z - dz))); }
    lijst.push({ sc, vorm: sc0, th, M });
  }
  // per kandidaat de verschuiving verfijnen (grof → fijn)
  const kandidaten = lijst.map(k => {
    let ox = 0, oz = 0, v0 = score(k.M);
    for (const stap of [0.2, 0.05, 0.01]) {
      let verbeterd = true;
      while (verbeterd) {
        verbeterd = false;
        for (const [dx, dz] of [[stap, 0], [-stap, 0], [0, stap], [0, -stap]]) { const v = score(k.M, ox + dx, oz + dz); if (v < v0 - 1e-6) { v0 = v; ox += dx; oz += dz; verbeterd = true; } }
      }
    }
    const M = new THREE.Matrix4().makeTranslation(sx + ox, 0, sz + oz).multiply(new THREE.Matrix4().makeRotationY(k.th)).multiply(new THREE.Matrix4().makeTranslation(-mx, 0, -mz));
    return { M, fout: v0, sc: k.sc - k.vorm + v0, theta: k.th };
  }).sort((a, b) => a.sc - b.sc);
  // dubbele hoeken weg
  const uniek = []; for (const k of kandidaten) if (!uniek.some(u => Math.abs(Math.atan2(Math.sin(u.theta - k.theta), Math.cos(u.theta - k.theta))) < 0.05)) uniek.push(k);
  return { ...uniek[0], kandidaten: uniek };
}
function scanUitFrame(frame) {
  const planes = frame.detectedPlanes; if (!planes || !planes.size) return null;
  let vloer = null; const deuren = [];
  for (const pl of planes) {
    const pose = frame.getPose(pl.planeSpace, refSpace); if (!pose) continue;
    const Mx = new THREE.Matrix4().fromArray(pose.transform.matrix);
    const pts = pl.polygon.map(p => V3(p.x, p.y, p.z).applyMatrix4(Mx));
    const lab = (pl.semanticLabel || '').toLowerCase();
    if (lab === 'floor' || (!lab && pl.orientation === 'horizontal' && (!vloer || pts[0].y < vloer.y))) {
      const area = Math.abs(polyAreaXZ(pts)); if (!vloer || lab === 'floor' || area > vloer.area) vloer = { pts, y: pts[0].y, area };
    } else if (lab.includes('door')) { const c = pts.reduce((a, p) => a.add(p), V3()).multiplyScalar(1 / pts.length); deuren.push([c.x, c.z]); }
  }
  return vloer ? { poly: vereenvoudig(vloer.pts.map(p => [p.x, p.z])), y: vloer.y, deuren } : null;
}
function autoUitlijnen(frame, stil) {
  if (S.data?.soort !== 'ruimte') return false;
  const sc = scanUitFrame(frame);
  if (!sc) { if (!stil) { S.panelMelding = 'Geen ruimte-scan gevonden. Stel eerst je ruimte in (Omgevingsinstellingen › Ruimteconfiguratie) en geef de site toegang tot je ruimtegegevens.'; panelUpdate(); } return false; }
  const deur = (S.data.ruimte.openingen || []).find(o => o.type === 'deur');
  const r = pasVloerAan(S.data.ruimte.vloer, sc.poly, deur ? [deur.x, deur.z] : null, sc.deuren);
  const opVloer = new THREE.Matrix4().makeTranslation(0, sc.y, 0);
  for (const k of r.kandidaten) k.M.premultiply(opVloer);
  S.floorY = sc.y;
  zetKalibratie(r.kandidaten[0].M, 'automatisch (ruimte-scan)');
  // even goede passingen (bv. een rechthoekige kamer 180° gedraaid) → laat de gebruiker de deur aanwijzen
  S.autoKand = r.kandidaten.filter(k => k.fout < r.kandidaten[0].fout + 0.12).slice(0, 4);
  const twijfel = S.autoKand.length > 1 && !sc.deuren.length;
  S.panelMelding = `Automatisch uitgelijnd op je ruimte-scan (afwijking ${(r.fout * 100).toFixed(0)} cm).`;
  if (twijfel) { if (S.mode !== 'rondgang') S.mode = 'kalibreren'; S.sub = 'deurkies'; S.punten = []; }
  else S.panelMelding += ' Enkel positie en richting aangepast; het model zelf blijft ongewijzigd.';
  toonScan(frame);
  panelUpdate();
  return true;
}
/** Kies de juiste richting door de echte deur aan te wijzen. */
function kiesViaDeur(p) {
  const deur = (S.data.ruimte.openingen || []).find(o => o.type === 'deur');
  if (!deur) { S.panelMelding = 'Er staat geen deur in het model.'; return; }
  let kand = S.autoKand;
  if (!kand || kand.length < 2) {
    // geen auto-kandidaten: huidige stand 0/90/180/270° draaien rond het kamermidden
    const [cx, cz] = polyCentroid(S.data.ruimte.vloer); const c = V3(cx, 0, cz).applyMatrix4(root.matrix);
    kand = [0, 1, 2, 3].map(i => ({ M: new THREE.Matrix4().makeTranslation(c.x, 0, c.z).multiply(new THREE.Matrix4().makeRotationY(i * Math.PI / 2)).multiply(new THREE.Matrix4().makeTranslation(-c.x, 0, -c.z)).multiply(root.matrix) }));
  }
  let best = null;
  for (const k of kand) { const d = V3(deur.x, 0, deur.z).applyMatrix4(k.M); const afst = Math.hypot(d.x - p.x, d.z - p.z); if (!best || afst < best.afst) best = { k, afst }; }
  zetKalibratie(best.k.M, 'automatisch + deur');

  S.autoKand = null;
  S.panelMelding = `Richting gekozen met de deur (deur ligt nu ${(best.afst * 100).toFixed(0)} cm van je aanwijspunt). Het model zelf blijft ongewijzigd.`;
}

// ---------- scan zichtbaar maken (controle) ----------
const scanGroep = new THREE.Group(); scanGroep.name = 'scan'; helpers.add(scanGroep);
const SCANKLEUR = { floor: 0x3ddc84, ceiling: 0x8cc4ff, wall: 0x00e5ff, 'door frame': 0xff2d55, 'window frame': 0xffd400 };
function toonScan(frame) {
  scanGroep.clear();
  const planes = frame?.detectedPlanes; S.scanInfo = null;
  if (!planes || !planes.size) { S.scanInfo = 'Scan: geen vlakken ontvangen (geef de site toegang tot je ruimtegegevens).'; return; }
  const tel = {};
  for (const pl of planes) {
    const pose = frame.getPose(pl.planeSpace, refSpace); if (!pose) continue;
    const Mx = new THREE.Matrix4().fromArray(pose.transform.matrix);
    const lab = (pl.semanticLabel || pl.orientation || '?').toLowerCase(); tel[lab] = (tel[lab] || 0) + 1;
    const pts = pl.polygon.map(p => V3(p.x, p.y, p.z).applyMatrix4(Mx)); if (pts.length < 2) continue;
    pts.push(pts[0].clone());
    const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: SCANKLEUR[lab] ?? 0xffffff, depthTest: false, transparent: true, opacity: 0.9 }));
    l.renderOrder = 997; scanGroep.add(l);
  }
  S.scanInfo = 'Scan: ' + Object.entries(tel).map(([k, v]) => `${v} ${k}`).join(', ') + ' (groen = vloer, cyaan = muren, rood = deur, geel = raam)';
}
function inmetenUitScan(frame) {
  const planes = frame.detectedPlanes;
  if (!planes || !planes.size) { S.panelMelding = 'Geen ruimte-scan gevonden. Kies "Scan opnieuw" of stel je ruimte in via de Quest-instellingen (Fysieke ruimte › Ruimte-instelling).'; panelUpdate(); return; }
  const wereld = (pl) => { const pose = frame.getPose(pl.planeSpace, refSpace); if (!pose) return null; const M = new THREE.Matrix4().fromArray(pose.transform.matrix); return { M, pts: pl.polygon.map(p => V3(p.x, p.y, p.z).applyMatrix4(M)) }; };
  let vloer = null, plafond = null; const deuren = [], ramen = [];
  for (const pl of planes) {
    const lab = (pl.semanticLabel || '').toLowerCase(); const w = wereld(pl); if (!w) continue;
    const area = Math.abs(polyAreaXZ(w.pts));
    if (pl.orientation === 'horizontal' || lab === 'floor' || lab === 'ceiling') {
      const y = w.pts[0].y;
      if (lab === 'floor' || (!lab && (!vloer || y < vloer.y))) { if (!vloer || lab === 'floor' || area > vloer.area) vloer = { ...w, y, area }; }
      if (lab === 'ceiling' || (!lab && (!plafond || y > plafond.y))) plafond = { ...w, y };
    } else if (lab.includes('door')) deuren.push(w); else if (lab.includes('window')) ramen.push(w);
  }
  if (!vloer) { S.panelMelding = 'Geen vloervlak in de scan gevonden.'; panelUpdate(); return; }
  S.floorY = vloer.y;
  // projectkader: als er nog geen kalibratie is, zet project op de vloer met wand 0 langs de eerste rand
  if (!S.kalBron) {
    const a = vloer.pts[0], b = vloer.pts[1]; const th = ang(b.x - a.x, b.z - a.z);
    root.matrix.makeTranslation(a.x, vloer.y, a.z).multiply(new THREE.Matrix4().makeRotationY(th)); root.matrixWorldNeedsUpdate = true; S.kalBron = 'ruimte-scan';
  } else { const t = V3().setFromMatrixPosition(root.matrix); root.matrix.setPosition(t.x, vloer.y, t.z); root.matrixWorldNeedsUpdate = true; }
  const inv = rootInv();
  let poly = vloer.pts.map(p => { const q = p.clone().applyMatrix4(inv); return [q.x, q.z]; });
  poly = vereenvoudig(poly);
  // rechttrekken: langste muur evenwijdig met de assen van het model, hoeken haaks (binnen 12°)
  const rt = rechtTrekken(poly);
  if (rt) {
    const c = V3(rt.cx, 0, rt.cz);
    // wereld ongewijzigd laten: root' = root · R(δ rond c)
    root.matrix.multiply(new THREE.Matrix4().makeTranslation(c.x, 0, c.z).multiply(new THREE.Matrix4().makeRotationY(rt.delta)).multiply(new THREE.Matrix4().makeTranslation(-c.x, 0, -c.z)));
    root.matrixWorldNeedsUpdate = true; S.kalMatrix = root.matrix.clone();
    poly = rt.poly; inv.copy(rootInv());
  }
  poly = poly.map(([x, z]) => [+x.toFixed(3), +z.toFixed(3)]);
  const R = S.data.ruimte; R.vloer = poly; delete R.wanden; // wandindices horen bij de oude vorm
  // volledige ruimteconfiguratie meebewaren (alle vlakken in projectcoördinaten) voor analyse/export
  const ruw = [];
  for (const pl of planes) { const w = wereld(pl); if (!w) continue; ruw.push({ label: pl.semanticLabel || '', orientatie: pl.orientation, punten: w.pts.map(p => p.clone().applyMatrix4(inv).toArray().map(v => +v.toFixed(3))) }); }
  S.data.ruimteconfiguratie = { datum: new Date().toISOString(), bron: 'Quest ruimte-instelling (WebXR plane-detection)', vlakken: ruw };
  if (plafond) R.hoogte = +(plafond.y - vloer.y).toFixed(3);
  const naarOpening = (w, type) => {
    const xs = w.pts.map(p => p.clone().applyMatrix4(inv)); const c = xs.reduce((s, p) => s.add(p), V3()).multiplyScalar(1 / xs.length);
    const ys = xs.map(p => p.y), h = Math.max(...ys) - Math.min(...ys);
    let br = 0; for (const p of xs) for (const q of xs) br = Math.max(br, Math.hypot(p.x - q.x, p.z - q.z));
    return { type, x: +c.x.toFixed(3), z: +c.z.toFixed(3), breedte: +br.toFixed(3), hoogte: +h.toFixed(3), borstwering: +Math.max(0, Math.min(...ys)).toFixed(3), bevestigd: true };
  };
  if (deuren.length || ramen.length) R.openingen = [...deuren.map(w => naarOpening(w, 'deur')), ...ramen.map(w => naarOpening(w, 'raam'))];
  S.data.status = 'ingemeten'; bewaarData(); bouwModel();
  if (window.AR_CFG?.artifact) stuurNaarClaude(true).then(ok => { if (ok) { S.panelMelding += '\n✔ Automatisch doorgestuurd naar Claude.'; panelUpdate(); } });
  S.panelMelding = `Ruimte-scan gebruikt: ${poly.length} hoeken, hoogte ${R.hoogte.toFixed(2)} m, ${deuren.length} deur(en), ${ramen.length} ra(a)m(en). Controleer schacht/lavabo in "Plaatsen".`;
  panelUpdate();
}
/** Draait een (bijna) rechthoekige vloer recht op de modelassen en maakt de hoeken haaks. */
function rechtTrekken(poly) {
  if (poly.length < 4) return null;
  let best = null;
  for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (!best || L > best.L) best = { L, th: ang(b[0] - a[0], b[1] - a[1]) }; }
  const q = Math.PI / 2, delta = best.th - Math.round(best.th / q) * q;
  const [cx, cz] = polyCentroid(poly);
  const c = Math.cos(-delta), s = Math.sin(-delta);
  // draai -δ rond het midden (zelfde conventie als makeRotationY)
  const rot = poly.map(([x, z]) => { const X = x - cx, Z = z - cz; return [X * c + Z * s + cx, -X * s + Z * c + cz]; });
  // elke rand: horizontaal (langs x) of verticaal (langs z)?
  const randen = rot.map((a, i) => { const b = rot[(i + 1) % rot.length], dx = b[0] - a[0], dz = b[1] - a[1]; const hoek = Math.abs(Math.atan2(dz, dx)) % Math.PI; const h = Math.min(hoek, Math.PI - hoek) < 0.21, v = Math.abs(hoek - Math.PI / 2) < 0.21; return { a, b, h, v }; });
  if (randen.some(r => !r.h && !r.v)) return { poly: rot, delta, cx, cz }; // niet rechthoekig: enkel draaien
  // opeenvolgende randen met dezelfde richting samenvoegen
  const lijn = []; for (const r of randen) { const vorig = lijn[lijn.length - 1]; if (vorig && vorig.h === r.h) { vorig.b = r.b; vorig.pts.push(r.b); } else lijn.push({ ...r, pts: [r.a, r.b] }); }
  if (lijn.length > 1 && lijn[0].h === lijn[lijn.length - 1].h) { const l = lijn.pop(); lijn[0].pts.unshift(...l.pts); }
  for (const l of lijn) l.w = l.pts.reduce((t, p) => t + (l.h ? p[1] : p[0]), 0) / l.pts.length;
  const uit = lijn.map((l, i) => { const vorige = lijn[(i - 1 + lijn.length) % lijn.length]; return l.h ? [vorige.w, l.w] : [l.w, vorige.w]; });
  return uit.length >= 4 ? { poly: uit, delta, cx, cz } : { poly: rot, delta, cx, cz };
}
function polyAreaXZ(pts) { let a = 0; for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; a += p.x * q.z - q.x * p.z; } return a / 2; }
function vereenvoudig(poly) {
  // verwijder (bijna) collineaire punten en zeer korte randen
  let out = poly.slice();
  for (let it = 0; it < 3; it++) {
    const r = [];
    for (let i = 0; i < out.length; i++) {
      const a = out[(i - 1 + out.length) % out.length], b = out[i], c = out[(i + 1) % out.length];
      const ab = Math.hypot(b[0] - a[0], b[1] - a[1]), bc = Math.hypot(c[0] - b[0], c[1] - b[1]);
      const cross = Math.abs((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])) / Math.max(1e-6, ab * bc);
      if (ab < 0.08 || cross < 0.05) continue; r.push(b);
    }
    if (r.length >= 3) out = r;
  }
  return out;
}

// ---------- plaatsen van elementen ----------
function wandVlakken() {
  // onzichtbare vlakken (projectkader) voor wand/plafond/vloer-hits
  const g = new THREE.Group(); const R = S.data.ruimte, poly = R.vloer, H = R.hoogte;
  const mat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length]; const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(L, H), mat); m.position.set((a[0] + b[0]) / 2, H / 2, (a[1] + b[1]) / 2); m.rotation.y = Math.atan2(-(b[1] - a[1]), b[0] - a[0]); m.userData.soort = 'wand'; g.add(m);
  }
  const shape = new THREE.Shape(poly.map(([x, z]) => new THREE.Vector2(x, -z)));
  const pf = new THREE.Mesh(new THREE.ShapeGeometry(shape), mat); pf.rotation.x = -Math.PI / 2; pf.position.y = H; pf.userData.soort = 'plafond'; g.add(pf);
  const vl = new THREE.Mesh(new THREE.ShapeGeometry(shape), mat); vl.rotation.x = -Math.PI / 2; vl.userData.soort = 'vloer'; g.add(vl);
  g.visible = true; g.traverse(o => { o.visible = true; }); mat.visible = false;
  root.add(g); g.updateMatrixWorld(true);
  return g;
}
function plaats(rc) {
  if (S.data?.soort !== 'ruimte') return;
  const g = wandVlakken(); root.updateMatrixWorld(true);
  const hits = rc.intersectObjects(g.children, false); root.remove(g);
  const h = hits[0]; if (!h) return;
  const p = h.point.clone().applyMatrix4(rootInv()); const soort = h.object.userData.soort;
  const R = S.data.ruimte, t = S.plaatsType, r3 = v => +v.toFixed(3);
  if (t === 'wis') {
    let best = null; const all = [...R.openingen.map(o => ['o', o]), ...R.objecten.map(o => ['b', o])];
    for (const [k, o] of all) { const ox = o.x ?? (o.x0 + o.x1) / 2, oz = o.z ?? (o.z0 + o.z1) / 2; const d = Math.hypot(ox - p.x, oz - p.z) + Math.abs((o.y ?? p.y) - p.y) * 0.5; if (!best || d < best.d) best = { d, k, o }; }
    if (best && best.d < 0.8) { if (best.k === 'o') R.openingen = R.openingen.filter(o => o !== best.o); else R.objecten = R.objecten.filter(o => o !== best.o); S.panelMelding = 'Verwijderd: ' + best.o.type; }
  } else if (t === 'deur' || t === 'raam') {
    if (soort !== 'wand') { S.panelMelding = 'Wijs naar een muur.'; return; }
    R.openingen.push(t === 'deur' ? { type: 'deur', x: r3(p.x), z: r3(p.z), breedte: 0.93, hoogte: 2.11, bevestigd: true } : { type: 'raam', x: r3(p.x), z: r3(p.z), breedte: 1.2, hoogte: 1.3, borstwering: r3(Math.max(0, p.y - 0.65)), bevestigd: true });
  } else if (t === 'schacht') {
    if (soort !== 'vloer') { S.panelMelding = 'Tik twee hoeken van de schacht op de vloer.'; return; }
    S.punten.push(p); toonPunt(h.point, 0xffb340);
    if (S.punten.length < 2) { S.panelMelding = 'Nu de tegenoverliggende hoek.'; return; }
    const [a, b] = S.punten; R.objecten = R.objecten.filter(o => o.type !== 'schacht');
    R.objecten.push({ type: 'schacht', x0: r3(a.x), z0: r3(a.z), x1: r3(b.x), z1: r3(b.z), bevestigd: true }); S.punten = []; puntenGroep.clear();
  } else if (t === 'ventiel') {
    if (soort !== 'wand' && soort !== 'plafond') { S.panelMelding = 'Wijs naar een ventiel of rooster op de muur of het plafond.'; return; }
    R.objecten.push({ type: 'ventiel', x: r3(p.x), z: r3(p.z), y: r3(Math.min(p.y, R.hoogte - 0.05)), bevestigd: true });
  } else if (t === 'rookmelder') {
    if (soort !== 'plafond') { S.panelMelding = 'Wijs naar de rookmelder op het plafond.'; return; }
    R.objecten = R.objecten.filter(o => o.type !== 'rookmelder');
    R.objecten.push({ type: 'rookmelder', x: r3(p.x), z: r3(p.z), bevestigd: true });
  } else if (t === 'kolom') {
    if (soort !== 'vloer') { S.panelMelding = 'Wijs de voet van de kolom op de vloer aan.'; return; }
    R.objecten.push({ type: 'kolom', x: r3(p.x), z: r3(p.z), breedte: 0.2, bevestigd: true });
  } else if (t === 'naad') {
    if (soort !== 'plafond') { S.panelMelding = 'Wijs een punt op een plafondnaad aan.'; return; }
    S.punten.push(p); toonPunt(h.point, 0xffb340);
    if (S.punten.length < 2) { S.panelMelding = 'Nu het andere uiteinde van dezelfde naad.'; return; }
    const [a, b] = S.punten; S.punten = []; puntenGroep.clear();
    let dx = b.x - a.x, dz = b.z - a.z; const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
    const poly = R.vloer; let lw = null;
    for (let i = 0; i < poly.length; i++) { const q = poly[i], w = poly[(i + 1) % poly.length], len = Math.hypot(w[0] - q[0], w[1] - q[1]); if (!lw || len > lw.len) lw = { len, x: (w[0] - q[0]) / len, z: (w[1] - q[1]) / len }; }
    const lang = Math.abs(dx * lw.x + dz * lw.z) > 0.7;
    S.data.gebouw.draagrichting = lang ? 'lang' : 'kort';
    if (!S.data.gebouw.vloer || S.data.gebouw.vloer === 'onbekend') S.data.gebouw.vloer = 'welfsels';
    S.panelMelding = `Naad loopt in de ${lang ? 'lengte' : 'breedte'} van de kamer → de vloer overspant ${lang ? 'de lange' : 'de korte'} richting.`;
  } else if (t === 'lichtpunt') {
    R.objecten = R.objecten.filter(o => !(o.type === 'lichtpunt' && Math.hypot(o.x - p.x, o.z - p.z) < 0.3));
    R.objecten.push({ type: 'lichtpunt', x: r3(p.x), z: r3(p.z), bevestigd: true });
  } else {
    if (soort !== 'wand') { S.panelMelding = 'Wijs naar een muur.'; return; }
    const o = { type: t, x: r3(p.x), z: r3(p.z), bevestigd: true };
    if (t === 'stopcontact' || t === 'schakelaar') o.y = r3(p.y);
    if (t === 'lavabo') R.objecten = R.objecten.filter(x => x.type !== 'lavabo');
    R.objecten.push(o);
  }
  bewaarData(); bouwModel();
  S.panelMelding = (S.panelMelding || `${t} geplaatst`) + ' — model herberekend.';
}

// ---------- grijpen ----------
function startGrab(st) {
  if (!session) return;
  const m = st.c.matrixWorld; const p = V3().setFromMatrixPosition(m); const d = V3(0, 0, -1).transformDirection(m);
  st.grab = { p0: p, yaw0: Math.atan2(-d.z, d.x), M0: root.matrix.clone() };
  S.anchor = null;
}
function updateGrab(st) {
  const m = st.c.matrixWorld; const p = V3().setFromMatrixPosition(m); const d = V3(0, 0, -1).transformDirection(m);
  const dyaw = Math.atan2(-d.z, d.x) - st.grab.yaw0;
  const T = new THREE.Matrix4().makeTranslation(p.x, 0, p.z).multiply(new THREE.Matrix4().makeRotationY(dyaw)).multiply(new THREE.Matrix4().makeTranslation(-st.grab.p0.x, 0, -st.grab.p0.z));
  root.matrix.copy(T.multiply(st.grab.M0)); root.matrixWorldNeedsUpdate = true; S.kalBron = 'handmatig';
}

// ---------------- render-lus ----------------
const clock = new THREE.Clock();
let lastHover = null, knopVorig = {};
function loop(t, frame) {
  const dt = Math.min(0.05, clock.getDelta());
  if (renderer.xr.isPresenting && frame) xrUpdate(frame, dt);
  else controls.update();
  renderer.render(scene, camera);
}
function xrUpdate(frame, dt) {
  while (pending.length) { const f = pending.shift(); try { f(frame); } catch (e) { console.error(e); } }
  // anchor volgen
  if (S.anchor) { const pose = frame.getPose(S.anchor.anchorSpace, refSpace); if (pose) { root.matrix.fromArray(pose.transform.matrix); root.matrixWorldNeedsUpdate = true; S.kalBron ||= 'bewaarde positie'; } }
  // automatisch uitlijnen zodra de ruimte-scan binnen is (één keer per sessie, als er nog geen positie is)
  // automatisch uitlijnen op de ruimte-scan (één keer, zodra de vlakken binnen zijn) + echte maten overnemen
  if (!S.kalBron && !S.anchor && !S.autoGeprobeerd && S.data?.soort === 'ruimte' && frame.detectedPlanes?.size) {
    S.autoTeller = (S.autoTeller || 0) + 1;
    if (S.autoTeller > 30) { S.autoGeprobeerd = true; autoUitlijnen(frame, true); }
  }
  // diagnose: na ±3 s melden of de ruimte-scan wel binnenkomt
  if (!S.diagGemeld && S.diagStart && performance.now() - S.diagStart > 4000 && !S.kalBron) {
    S.diagGemeld = true;
    const n = frame.detectedPlanes?.size || 0;
    S.panelMelding = n ? `Ruimte-scan ontvangen (${n} vlakken), maar nog niet uitgelijnd: kies Kalibreren › Automatisch.`
      : 'GEEN ruimte-scan ontvangen. De site heeft geen toegang tot je ruimtegegevens, of de Ruimteconfiguratie ontbreekt. Oplossing: Stop AR, tik in de browser op het slotje naast het adres › Machtigingen › "Ruimtelijke gegevens" toestaan, en start AR opnieuw. Tot dan: Kalibreren › 2 hoeken of grijpen.';
    panelUpdate();
  }
  // vloerhoogte uit scan
  if (frame.detectedPlanes && !S.floorScan) { for (const pl of frame.detectedPlanes) if ((pl.semanticLabel || '') === 'floor') { const pose = frame.getPose(pl.planeSpace, refSpace); if (pose) { S.floorY = pose.transform.position.y; S.floorScan = true; } } }
  const cam = renderer.xr.getCamera(); const camPos = V3().setFromMatrixPosition(cam.matrixWorld);
  const L = links(), R = rechts();
  // paneel
  if (panel && !S.panelVrij) {
    if (L && L.source && !L.source.hand) { const p = V3().setFromMatrixPosition(L.grip.matrixWorld); panel.mesh.position.copy(p).add(V3(0, 0.17, 0)).lerp(camPos, 0.12); panel.mesh.lookAt(camPos); }
    else if (L && L.source?.hand) { const w = L.hand.joints?.wrist; if (w) { const p = w.getWorldPosition(V3()); panel.mesh.position.copy(p).add(V3(0, 0.2, 0)).lerp(camPos, 0.15); panel.mesh.lookAt(camPos); } }
    else if (!panel.placed) { const d = V3(0, 0, -1).transformDirection(cam.matrixWorld).setY(0).normalize(); panel.mesh.position.copy(camPos).addScaledVector(d, 0.6).add(V3(0, -0.15, 0)); panel.mesh.lookAt(camPos); panel.placed = true; }
  }
  // knoppen (Y/B = menu tonen/verbergen)
  for (const st of ctrls) {
    const gp = st.source?.gamepad; if (!gp) continue;
    const b5 = gp.buttons[5]?.pressed; const k = st.i + ':5';
    if (b5 && !knopVorig[k] && panel) { panel.mesh.visible = !panel.mesh.visible || S.mode === 'presentatie' ? true : false; if (st !== L) { panel.placed = false; S.panelVrij = !L; } }
    knopVorig[k] = b5;
    if (st.grab) updateGrab(st);
  }
  // wandelen met de joysticks (het model schuift onder je door): links = verplaatsen, rechts = 30° draaien
  if (['verkennen', 'presentatie', 'fasen', 'meten', 'snede', 'notities'].includes(S.mode)) {
    const gl = L?.source?.gamepad, gr = R?.source?.gamepad;
    const ax = (gp, i) => { const v = gp?.axes?.[i] || 0; return Math.abs(v) < 0.2 ? 0 : v; };
    const lx = ax(gl, 2), ly = ax(gl, 3), rx = ax(gr, 2);
    if (lx || ly) {
      const fwd = V3(0, 0, -1).transformDirection(cam.matrixWorld).setY(0).normalize(), rgt = V3().crossVectors(fwd, V3(0, 1, 0));
      const mv = V3().addScaledVector(rgt, -lx).addScaledVector(fwd, ly).multiplyScalar(1.2 * dt);
      root.matrix.premultiply(new THREE.Matrix4().makeTranslation(mv.x, 0, mv.z)); root.matrixWorldNeedsUpdate = true; S.anchor = null; if (!S.verplaatst) { S.verplaatst = true; panelUpdate(); }
    }
    if (Math.abs(rx) > 0.6 && !S.draaiVast) {
      S.draaiVast = true;
      const a = (rx > 0 ? -1 : 1) * Math.PI / 6;
      const T = new THREE.Matrix4().makeTranslation(camPos.x, 0, camPos.z).multiply(new THREE.Matrix4().makeRotationY(a)).multiply(new THREE.Matrix4().makeTranslation(-camPos.x, 0, -camPos.z));
      root.matrix.premultiply(T); root.matrixWorldNeedsUpdate = true; S.anchor = null; if (!S.verplaatst) { S.verplaatst = true; panelUpdate(); }
    } else if (Math.abs(rx) < 0.3) S.draaiVast = false;
  }
  // stap 2 van de kalibratie: met de joysticks bijstellen (alleen als het aan staat)
  // in VR verplaatsen de sticks jou door het gebouw, behalve als je het model aan het bijstellen bent
  if (S.vr && !(S.bijstellen && (S.mode === 'kalibreren' || S.mode === 'niveau')) && S.basisRef) {
    vrHelpers();
    const C = S.comfort, gl = L?.source?.gamepad, gr = R?.source?.gamepad;
    const snel = (VR_SNELHEID[C.snelheid] || 1.8) * (gl?.buttons?.[0]?.pressed ? 2.5 : 1);
    let bewoog = false, draaide = false;
    if (gl) {
      const [sx, sy] = vrStick(gl), ax = vrDz(sx), ay = vrDz(sy);
      if (C.beweeg === 'teleport') {
        if (sy < -0.6) { S.mikt = true; S.tpDoel = vrMik(L.c); }               // stick vooruit = mikken
        else if (S.mikt && Math.hypot(sx, sy) < 0.3) {                          // loslaten = springen
          const d = S.tpDoel; S.mikt = false; vrBoogWeg();
          if (d) vrSprong(() => vrNaar(d));
        } else if (S.mikt) S.tpDoel = vrMik(L.c);
      } else if (ax || ay) {
        if (S.mikt) { S.mikt = false; vrBoogWeg(); }
        const kop = new THREE.Euler().setFromQuaternion(cam.quaternion, 'YXZ').y + S.vrPos.draai;
        S.vrPos.x += (Math.cos(kop) * ax - Math.sin(kop) * ay) * snel * dt;
        S.vrPos.z += (Math.sin(kop) * ax + Math.cos(kop) * ay) * snel * dt;
        bewoog = true;
      }
    }
    if (gr) {
      const [rx0, ry0] = vrStick(gr), rx = rx0, ry = vrDz(ry0);
      if (C.draai === 'vloeiend') { if (Math.abs(rx) > 0.15) { vrDraai(rx * 1.5 * dt); draaide = true; } }
      else if (Math.abs(rx) > 0.7 && S.draaiKlaar !== false) {                  // stap draaien met een fade
        S.draaiKlaar = false;
        const stap = Math.sign(rx) * THREE.MathUtils.degToRad(+C.draai || 30);
        vrSprong(() => vrDraai(stap));
      } else if (Math.abs(rx) < 0.3) S.draaiKlaar = true;
      if (ry && C.zweef === 'aan') { S.vrPos.y -= ry * 1.5 * snel * dt; S.zweeft = true; bewoog = true; }
    }
    if (bewoog) vrPasToe();
    // op de vloer blijven: recht naar beneden kijken en de hoogte er zacht naartoe trekken
    if (bewoog && !S.zweeft) {
      const h = V3().setFromMatrixPosition(cam.matrixWorld);
      const rc = new THREE.Raycaster(V3(h.x, S.vrPos.y + 1.2, h.z), V3(0, -1, 0), 0, 40);
      const hit = rc.intersectObjects([root, ...(vrVloer ? [vrVloer] : [])], true).find(x => x.object.visible);
      if (hit) { S.vrPos.y += (hit.point.y - S.vrPos.y) * Math.min(1, dt * 12); vrPasToe(); }
    }
    // tunnelzicht knijpt dicht zolang je beweegt
    if (vrVignet) {
      const doel = (bewoog || draaide) && C.vignet !== 'uit' ? (C.vignet === 'sterk' ? 0.85 : 0.5) : 0;
      vrVignet.material.opacity += (doel - vrVignet.material.opacity) * Math.min(1, dt * 6);
      vrVignet.scale.setScalar(C.vignet === 'sterk' ? 0.8 : 1.1);
      vrVignet.visible = vrVignet.material.opacity > 0.01;
    }
    vrFadeStap(dt);
    if (bewoog || draaide) {
      S.vrTik = (S.vrTik || 0) + dt;
      if (S.vrTik > 0.33) { S.vrTik = 0; panelUpdate(); }
    }
  }
  if (S.bijstellen && (S.mode === 'kalibreren' || S.mode === 'niveau')) {
    const fwd = V3(0, 0, -1).transformDirection(cam.matrixWorld).setY(0).normalize(), rgt = V3().crossVectors(fwd, V3(0, 1, 0));
    const gl = L?.source?.gamepad, gr = R?.source?.gamepad;
    const ax = (gp, i) => { const v = gp?.axes?.[i] || 0; return Math.abs(v) < 0.15 ? 0 : Math.sign(v) * v * v; };
    const f = S.kalGrof ? 4 : 1;                       // grof = vier keer sneller
    const mv = V3().addScaledVector(rgt, ax(gl, 2)).addScaledVector(fwd, -ax(gl, 3)).multiplyScalar(0.15 * f * dt);
    const rot = -ax(gr, 2) * 0.35 * f * dt, up = -ax(gr, 3) * 0.1 * f * dt;
    if (mv.lengthSq() || rot || up) {
      const c = projMidden();
      const T = new THREE.Matrix4().makeTranslation(mv.x, up, mv.z).multiply(new THREE.Matrix4().makeTranslation(c.x, 0, c.z)).multiply(new THREE.Matrix4().makeRotationY(rot)).multiply(new THREE.Matrix4().makeTranslation(-c.x, 0, -c.z));
      root.matrix.premultiply(T); root.matrixWorldNeedsUpdate = true; S.anchor = null;
      if (S.mode === 'kalibreren') {
        if (S.kalMatrix && !/handmatig/.test(S.kalBron || '')) S.kalBron = (S.kalBron || 'handmatig') + ' + handmatig';
        else if (!S.kalMatrix) S.kalBron = 'handmatig';
      }
      S.kalTik = (S.kalTik || 0) + dt;
      if (S.kalTik > 0.25) { S.kalTik = 0; panelUpdate(); }   // de uitlezing vier keer per seconde verversen
    }
  }
  for (const st of ctrls) controllersBovenop(st);
  // tip-geschiedenis (handen: positie vóór de knijpbeweging)
  for (const st of ctrls) if (st.source?.hand) { st.lastTip.push(tipWorld(st)); if (st.lastTip.length > 12) st.lastTip.shift(); }
  if (!R) return;
  const rc = rayFrom(R);
  let opPaneel = false;
  if (panel?.mesh.visible) { const h = panel.pick(rc); opPaneel = h.hit; R.lijn.scale.z = h.hit ? rc.ray.origin.distanceTo(h.point) : 3; }
  reticle.visible = false;
  const M = S.mode;
  if (!opPaneel && ((M === 'kalibreren' && (S.sub === 'hoeken' || S.sub === 'deurkies')) || (M === 'rondgang' && (S.sub === 'deurkies' || ['schacht', 'kolom'].includes(RONDGANG[S.rg || 0].type))) || (M === 'inmeten' && S.sub === 'ihoeken') || (M === 'plaatsen' && S.plaatsType === 'schacht'))) {
    const p = vloerHit(rc); if (p) { reticle.position.copy(p); reticle.visible = true; }
  }
  if (M === 'verkennen' && !opPaneel) {
    root.updateMatrixWorld(true);
    const h = pickVisible(rc);
    if (!zelfdePick(h, lastHover)) { lastHover = h; setHighlight(h); S.hoverInfo = h ? pickTekst(h) : null; panelUpdate(); }
  } else if (lastHover) { lastHover = null; setHighlight(null); }
  if (M === 'snede' && S.snede && !S.snedeVast) {
    const p = tipWorld(R), d = V3(0, 0, -1).transformDirection(R.c.matrixWorld);
    if (S.snede === 'h') snedeVlak.setFromNormalAndCoplanarPoint(V3(0, -1, 0), p);
    else snedeVlak.setFromNormalAndCoplanarPoint(d.setY(0).normalize(), p);
  }
  if (M === 'meten' && S.model?.leidingen?.length) {
    const tip = tipWorld(R); const tp = tip.clone().applyMatrix4(rootInv());
    let best = null; for (const l of S.model.leidingen) { if (S.lagen[l.laag] === false) continue; const r = distToPolyline(tp, l.pts); if (!best || r.d < best.d) best = { ...r, l }; }
    if (best) {
      const q = best.q.clone().applyMatrix4(root.matrix);
      if (!S.meet.a) { meetLijn.geometry.setFromPoints([tip, q]); meetLijn.visible = true; }
      const cm = best.d * 100, kl = cm < 5 ? '#ff3b30' : cm < 15 ? '#ffb340' : '#3ddc84';
      meetLijn.material.color.set(kl);
      zetMeetLabel(`${best.l.naam}: ${cm.toFixed(0)} cm${cm < 5 ? ' — NIET BOREN' : ''}`, tip.clone().add(V3(0, 0.06, 0)), kl);
    }
  }
}

// ---------------- 2D-knoppen ----------------
$('btnAR').onclick = () => {
  if (!S.data) { melding('Kies eerst een project.'); return; }
  startAR('ar'); // altijd proberen: in een ingesloten pagina meldt de browser soms ten onrechte "niet ondersteund"
};
$('btnVR').onclick = () => {
  if (!S.data) { melding('Kies eerst een project.'); return; }
  startAR('vr');
};
$('btnQR').onclick = async () => {
  $('qrModal').style.display = 'flex'; $('qrMsg').textContent = '';
  const stop = await startScan($('qrVideo'), async ({ p, m }) => {
    $('qrModal').style.display = 'none';
    await kiesViaQR(p, m);
  }, (msg) => { $('qrMsg').textContent = msg; });
  $('qrStop').onclick = () => { stop(); $('qrModal').style.display = 'none'; };
};
async function kiesViaQR(p, m) {
  const e = S.projecten.find(x => x.id === p);
  if (!e) { melding(`Project "${p}" niet gevonden op deze site.`, 5000); return; }
  await openProject(e);
  if (m) { S.pendingMarker = m; S.markerId = m; melding(`QR herkend: ${e.naam}, blad ${m}. Druk Start AR en tik de twee kruisjes aan.`, 8000); }
}
$('btnBladen').onclick = () => { if (!S.entry) return melding('Kies eerst een project.'); open(`qr.html?p=${encodeURIComponent(S.entry.id)}&naam=${encodeURIComponent(S.data?.naam || S.entry.id)}`, '_blank'); };
async function stuurNaarClaude(stil = false) {
  if (!S.data) return false;
  const out = JSON.parse(JSON.stringify({ ...S.data, markers: S.markers, notities: S.notities, export: { app: 'AR-Bouw ' + VERSIE, datum: new Date().toISOString(), toestel: navigator.userAgent.slice(0, 120) } }));
  try {
    const db = await window.claude?.use?.('db');
    if (!db) { if (!stil) melding('Doorsturen niet beschikbaar in deze weergave (meld je aan op claude.ai).', 6000); return false; }
    const sid = S.entry.id.replace(/[^\w-]/g, '_');
    await db.doc('scans/' + sid).set(out);
    const plan = await IDB.get('plan:' + S.entry.id), fotos = (await IDB.get('fotos:' + S.entry.id)) || [];
    let nm = 0;
    if (plan) { try { await db.doc('media/' + sid + '-plan').set({ project: sid, soort: 'plan', data: plan }); nm++; } catch (e) { console.warn('plan te groot', e); } }
    for (let i = 0; i < fotos.length; i++) { try { await db.doc('media/' + sid + '-foto-' + (i + 1)).set({ project: sid, soort: 'foto', nr: i + 1, data: fotos[i] }); nm++; } catch (e) { console.warn('foto te groot', e); } }
    if (nm) out.export.media = nm;
    melding('Doorgestuurd naar Claude ✓ — zeg in het gesprek dat de scan klaar is.', 7000);
    return true;
  } catch (e) { if (!stil) melding('Doorsturen mislukt: ' + (e.message || e.code || e), 7000); return false; }
}
$('btnExport').onclick = () => {
  if (!S.data) return;
  if (window.AR_CFG?.artifact) { stuurNaarClaude(); return; }
  const out = { ...S.data, markers: S.markers, notities: S.notities, export: { app: 'AR-Bouw ' + VERSIE, datum: new Date().toISOString() } };
  const blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = (S.entry.id.replace(/[^\w-]/g, '_')) + '.json'; a.click();
  melding('Bestand gedownload. Stuur het door of zet het in de map projecten/ op GitHub.', 5000);
};
$('btnReset').onclick = () => {
  if (!S.entry) return;
  for (const k of ['proj:', 'markers:', 'notes:', 'anchor:']) LS.del(k + S.entry.id);
  melding('Lokale wijzigingen gewist.'); openProject(S.entry);
};
$('frmNieuw').onsubmit = (ev) => {
  ev.preventDefault();
  const naam = $('nwNaam').value.trim(); if (!naam) return;
  $('nwNaam').value = '';
  const id = 'lok-' + naam.toLowerCase().replace(/[^\w]+/g, '-').slice(0, 30) + '-' + Date.now().toString(36).slice(-4);
  const d = { id, naam, soort: 'ruimte', status: 'aanname', beschrijving: 'Eigen project — vul de projectfiche in en doe de rondgang met de bril (Start AR › Rondgang).', info: { functie: $('nwFunctie').value }, gebouw: { vloer: 'onbekend', verwarming: 'radiator', ventilatie: 'C' }, ruimte: { vloer: [[0, 0], [4, 0], [4, 3], [0, 3]], hoogte: 2.6, openingen: [{ type: 'deur', x: 0, z: 0.8 }], objecten: [] }, markers: [] };
  LS.set('proj:' + id, d); LS.set('lokaal', [...LS.get('lokaal', []), id]);
  const e = { id, naam, soort: 'ruimte', bron: 'lokaal', basis: d }; S.projecten.push(e); openProject(e);
  melding('Project aangemaakt. Vul rechts de projectfiche in, voeg een plan/foto\'s toe en doe daarna de Rondgang met de bril.', 8000);
};
for (const id of ['ifcWap', 'ifcTech', 'ifcBeton', 'ifcVV']) $(id).onchange = () => { if (S.entry?.soort === 'ifc') openProject(S.entry); };
$('fileIfc').onchange = async (ev) => {
  const f = ev.target.files[0]; if (!f) return;
  const buf = await f.arrayBuffer(); await IDB.put(f.name, buf);
  let e = S.projecten.find(p => p.id === 'ifc:' + f.name); if (!e) { e = { id: 'ifc:' + f.name, naam: f.name, soort: 'ifc', bron: 'lokaal' }; S.projecten.push(e); }
  openProject(e);
};
$('fileJson').onchange = async (ev) => {
  const f = ev.target.files[0]; if (!f) return;
  try {
    const d = JSON.parse(await f.text()); if (!d.id || !d.ruimte) throw new Error('geen AR-Bouw-project');
    LS.set('proj:' + d.id, d); if (d.markers) LS.set('markers:' + d.id, d.markers.filter(m => m.L)); if (d.notities) LS.set('notes:' + d.id, d.notities);
    let e = S.projecten.find(p => p.id === d.id);
    if (!e) { e = { id: d.id, naam: d.naam, soort: 'ruimte', bron: 'lokaal', basis: d }; S.projecten.push(e); LS.set('lokaal', [...LS.get('lokaal', []), d.id]); }
    openProject(e);
  } catch (e) { melding('Import mislukt: ' + e.message, 5000); }
};

// ---------------- demo (voorbeeld zonder bril) ----------------
function demoModus() {
  S.xrOK = false;
  for (const id of ['btnQR', 'btnBladen', 'btnExport']) $(id).hidden = true;
  $('xrStatus').textContent = 'Demo: in de bril ligt dit model over je echte kamer';
  const balk = $('balk');
  const mk = (t, f) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = t; b.onclick = f; balk.appendChild(b); return b; };
  const zicht = (binnen) => {
    if (S.data?.soort !== 'ruimte') return;
    const P = S.data.ruimte.vloer, xs = P.map(p => p[0]), zs = P.map(p => p[1]);
    const [cx, cz] = polyCentroid(P), x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
    if (binnen) { camera.position.set(x1 - 0.5, 1.6, cz + (z1 - z0) * 0.3); controls.target.set(x0, 1.1, cz); }
    else { camera.position.set(cx + 5, 5, cz + 6); controls.target.set(cx, 1, cz); }
    controls.update();
  };
  mk('Zicht in de kamer', () => zicht(true));
  mk('Overzicht', () => zicht(false));
  const wrap = document.createElement('div'); wrap.id = 'demoMenu';
  wrap.innerHTML = '<div class="demoKop">Menu in de bril <span class="zacht">(klik de knoppen)</span></div>';
  panel = new Panel(); wrap.appendChild(panel.canvas); $('midden').appendChild(wrap);
  const knop = mk('Bril-menu verbergen', () => { wrap.hidden = !wrap.hidden; knop.textContent = wrap.hidden ? 'Bril-menu tonen' : 'Bril-menu verbergen'; });
  panel.canvas.addEventListener('click', (e) => {
    const r = panel.canvas.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width * panel.canvas.width, py = (e.clientY - r.top) / r.height * panel.canvas.height;
    const b = panel.buttons.find(b => px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h && !b.disabled);
    if (b) { onAction(b.id); tekenRechts(); $('fase').value = S.fase; $('faseNaam').textContent = FASEN[S.fase]; }
  });
  S.panelMelding = 'Demo op pc. In de bril wijs je met de rechtercontroller naar deze knoppen.';
  panelUpdate();
}

// ---------------- start ----------------
(async function init() {
  resize();
  renderer.setAnimationLoop(loop);
  S.xrOK = !!(navigator.xr && await navigator.xr.isSessionSupported('immersive-ar').catch(() => false));
  S.vrOK = !!(navigator.xr && await navigator.xr.isSessionSupported('immersive-vr').catch(() => false));
  $('xrStatus').textContent = S.xrOK && S.vrOK ? 'AR en VR beschikbaar ✓'
    : S.xrOK ? 'AR beschikbaar ✓ (geen VR op dit toestel)'
    : S.vrOK ? 'VR beschikbaar ✓ (geen AR op dit toestel)'
    : 'Geen AR of VR op dit toestel — 3D-voorbeeld';
  if (window.AR_CFG?.demo) demoModus();
  if (window.AR_CFG?.artifact) {
    for (const id of ['btnQR', 'btnBladen']) $(id).hidden = true;
    $('btnExport').textContent = 'Stuur naar Claude';
    if (!S.xrOK) $('xrStatus').textContent = navigator.xr ? 'AR wordt in deze Claude-pagina geblokkeerd — gebruik de GitHub-versie' : 'AR niet beschikbaar op dit toestel — 3D-voorbeeld';
  }
  await laadLijst();
  const q = new URLSearchParams(location.search);
  kiesTab(LS.get('tab', 'db'), false);
  if (q.get('p')) { toonStart(false); await kiesViaQR(q.get('p'), q.get('m')); }
  else {
    toonStart(true);
    // laatst gebruikte project vooraf laden, maar enkel als het licht is (geen IFC) en de gebruiker nog niets koos
    const last = S.projecten.find(p => p.id === LS.get('laatste') && p.soort === 'ruimte') || S.projecten.find(p => p.soort === 'ruimte');
    if (last && !S.entry) await openProject(last, { stil: true, achtergrond: true });
  }
  window.__arbouw = { pasVloerAan, autoUitlijnen: (f, s) => autoUitlijnen(f, s), inmeten: (f) => inmetenUitScan(f), S, root, scene, renderer, camera, controls, generate, onAction, losKalibratie, panelUpdate, get panel() { return panel; } };
})();
