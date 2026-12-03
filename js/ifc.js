// ifc.js — eigen Revit-modellen (IFC) laden met web-ifc en indelen in lagen
import * as THREE from 'three';

const CFG = window.AR_CFG || {};
const WASM = CFG.ifcWasm || 'https://cdn.jsdelivr.net/npm/web-ifc@0.0.78/';
let apiP = null;

/** Haalt de wasm van bij de app zelf. Sommige hostings staan geen fetch naar een andere
 *  herkomst toe (de CDN) of serveren geen .wasm; daarom eerst lokaal, en .txt als reserve. */
async function wasmLokaal() {
  for (const p of ['webifc/web-ifc.wasm', 'webifc/web-ifc.wasm.txt']) {
    try {
      const r = await fetch(p);
      if (!r.ok) continue;
      const b = await r.arrayBuffer();
      if (b.byteLength > 1000 && new DataView(b).getUint32(0, true) === 0x6d736100) {   // \0asm
        return URL.createObjectURL(new Blob([b], { type: 'application/wasm' }));
      }
    } catch { /* volgende proberen */ }
  }
  return null;
}

async function api() {
  if (!apiP) apiP = (async () => {
    const WebIFC = await import('web-ifc');
    const a = new WebIFC.IfcAPI();
    const lokaal = await wasmLokaal();
    if (lokaal) {
      await a.Init((f) => (f.endsWith('.wasm') ? lokaal : WASM + f), true);
    } else {
      a.SetWasmPath(WASM, true);
      await a.Init(undefined, true);
    }
    return { a, WebIFC };
  })();
  return apiP;
}

/** IFC-klassen -> laag */
function laagVoor(W, type) {
  const T = (n) => W[n];
  const map = [
    [['IFCREINFORCINGBAR', 'IFCREINFORCINGMESH', 'IFCTENDON', 'IFCREINFORCINGELEMENT'], 'wapening'],
    [['IFCCABLESEGMENT', 'IFCCABLECARRIERSEGMENT', 'IFCCABLEFITTING', 'IFCCABLECARRIERFITTING', 'IFCOUTLET', 'IFCSWITCHINGDEVICE', 'IFCLIGHTFIXTURE', 'IFCLAMP', 'IFCELECTRICAPPLIANCE', 'IFCELECTRICDISTRIBUTIONBOARD', 'IFCJUNCTIONBOX', 'IFCPROTECTIVEDEVICE'], 'elektriciteit'],
    [['IFCSANITARYTERMINAL', 'IFCWASTETERMINAL'], 'afvoer'],
    [['IFCDUCTSEGMENT', 'IFCDUCTFITTING', 'IFCAIRTERMINAL', 'IFCFAN', 'IFCDAMPER'], 'ventilatie'],
    [['IFCPIPESEGMENT', 'IFCPIPEFITTING', 'IFCVALVE', 'IFCPUMP', 'IFCTANK'], 'water'],
    [['IFCSPACEHEATER', 'IFCBOILER', 'IFCHEATEXCHANGER'], 'verwarming'],
    [['IFCFIRESUPPRESSIONTERMINAL', 'IFCALARM', 'IFCSENSOR'], 'brand'],
    [['IFCWALL', 'IFCWALLSTANDARDCASE', 'IFCSLAB', 'IFCCOLUMN', 'IFCBEAM', 'IFCFOOTING', 'IFCROOF', 'IFCSTAIR', 'IFCSTAIRFLIGHT', 'IFCRAMP', 'IFCMEMBER', 'IFCPLATE', 'IFCPILE', 'IFCCOVERING', 'IFCCURTAINWALL', 'IFCRAILING'], 'structuur'],
  ];
  for (const [names, laag] of map) if (names.some(n => T(n) === type)) return laag;
  return 'ifc';
}

/** Laadt een IFC (ArrayBuffer) -> { group, picks, leidingen, rapport } */
export async function loadIFC(buffer, naam = 'model.ifc', onProgress = () => {}) {
  const { a, WebIFC } = await api();
  // CIRCLE_SEGMENTS: hoeveel vlakjes rond een ronde vorm. Standaard 12; 8 scheelt een derde
  // van de driehoeken bij wapeningsstaven en buizen en is op armlengte niet te zien.
  const id = a.OpenModel(new Uint8Array(buffer), { COORDINATE_TO_ORIGIN: true, CIRCLE_SEGMENTS: 8 });
  const group = new THREE.Group(); group.name = 'ifc';
  // Eén mesh per laag+fase in plaats van één per element. Een gebouwmodel heeft duizenden
  // elementen en evenveel tekenopdrachten per beeld; dat haalt de Quest niet. Samengevoegd
  // blijven er een tiental over. Welke driehoeken bij welk element horen, staat in `stukken`,
  // zodat je met de straal nog altijd één kolom of leiding kunt aanwijzen.
  const perLaag = new Map(); // 'laag|fase' -> { laag, fase, geos:[], stukken:[], kleuren:[] }
  const picks = [];
  const tmpM = new THREE.Matrix4();
  const typeNaam = {};
  const elementen = [];
  let n = 0;
  const materialen = leesMaterialen(a, WebIFC, id);
  const gezien = new Set();
  const verwerk = (mesh) => {
    if (gezien.has(mesh.expressID)) return; gezien.add(mesh.expressID);
    const type = a.GetLineType(id, mesh.expressID);
    if (type === WebIFC.IFCOPENINGELEMENT) return;
    const isRuimte = type === WebIFC.IFCSPACE;
    let laag = isRuimte ? 'ruimte' : laagVoor(WebIFC, type);
    const geos = [];
    let kleur = null;
    for (let i = 0; i < mesh.geometries.size(); i++) {
      const pg = mesh.geometries.get(i);
      const geom = a.GetGeometry(id, pg.geometryExpressID);
      const v = a.GetVertexArray(geom.GetVertexData(), geom.GetVertexDataSize());
      const idx = a.GetIndexArray(geom.GetIndexData(), geom.GetIndexDataSize());
      const pos = new Float32Array(v.length / 2), nor = new Float32Array(v.length / 2);
      for (let k = 0, j = 0; k < v.length; k += 6, j += 3) { pos[j] = v[k]; pos[j + 1] = v[k + 1]; pos[j + 2] = v[k + 2]; nor[j] = v[k + 3]; nor[j + 1] = v[k + 4]; nor[j + 2] = v[k + 5]; }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      g.setIndex(new THREE.BufferAttribute(new Uint32Array(idx), 1));
      tmpM.fromArray(pg.flatTransformation); g.applyMatrix4(tmpM);
      geos.push(g); kleur ??= pg.color;
      geom.delete?.();
    }
    if (!geos.length) return;
    let info = '';
    try {
      const line = a.GetLine(id, mesh.expressID);
      typeNaam[type] ||= a.GetNameFromTypeCode ? a.GetNameFromTypeCode(type) : String(type);
      info = `${typeNaam[type]}\n${line?.Name?.value || ''}${line?.ObjectType?.value ? '\n' + line.ObjectType.value : ''}${materialen.get(mesh.expressID) ? '\nMateriaal: ' + materialen.get(mesh.expressID) : ''}\n✔ Uit IFC-model`;
    } catch { info = 'IFC-element\n✔ Uit IFC-model'; }
    const { mergeGeometries } = THREE.BufferGeometryUtils || {};
    void mergeGeometries;
    const g = geos.length === 1 ? geos[0] : mergeSimple(geos);
    let lnaam = '', ltype = '';
    try { const line = a.GetLine(id, mesh.expressID); lnaam = line?.Name?.value || ''; ltype = line?.ObjectType?.value || ''; } catch { /* */ }
    // IFC2x3 / Revit: generieke MEP-klassen (IfcFlowSegment, -Terminal, proxy…) indelen op naam
    const tekst = `${lnaam} ${ltype} ${materialen.get(mesh.expressID) || ''}`;
    let laagF = laag;
    if (!isRuimte && (laag === 'ifc' || /FLOW|DISTRIBUTION|PROXY/.test(typeNaam[type] || ''))) laagF = laagOpNaam(tekst) || laag;
    elementen.push({ type: (typeNaam[type] || '').toUpperCase(), laag: laagF, naam: lnaam, objType: ltype, materiaal: materialen.get(mesh.expressID) || '', geo: g, expressID: mesh.expressID });
    if (isRuimte) return;
    laag = laagF;
    const fase = laag === 'structuur' || laag === 'wapening' ? 1 : laag === 'ifc' ? 5 : 3;
    const sleutel = laag + '|' + fase;
    let bak = perLaag.get(sleutel);
    if (!bak) { bak = { laag, fase, geos: [], stukken: [], kleuren: [], randen: [] }; perLaag.set(sleutel, bak); }
    bak.geos.push(g);
    bak.stukken.push({ info, naam: typeNaam[type], expressID: mesh.expressID, driehoeken: g.index.count / 3 });
    if (laag === 'ifc') bak.kleuren.push(new THREE.Color(kleur.x, kleur.y, kleur.z));
    if (laag === 'structuur' && g.attributes.position.count < 20000) {
      bak.randen.push(new THREE.EdgesGeometry(g, 30));
    }
    if (++n % 50 === 0) onProgress(n);
  };
  a.StreamAllMeshes(id, verwerk);
  try { a.StreamAllMeshesWithTypes(id, [WebIFC.IFCSPACE], verwerk); } catch (e) { console.warn('geen ruimtes', e); }
  const niveaus = leesNiveaus(a, WebIFC, id);
  a.CloseModel(id);

  // ---------- samenvoegen per laag ----------
  let aantal = 0;
  for (const bak of perLaag.values()) {
    if (!bak.geos.length) continue;
    const { laag, fase } = bak;
    const g = bak.geos.length === 1 ? bak.geos[0] : mergeSimple(bak.geos);
    // tabel driehoek -> element: elk stuk krijgt zijn bereik, op volgorde van samenvoegen
    let start = 0;
    for (const st of bak.stukken) { st.start = start; start += st.driehoeken; }
    if (laag === 'ifc') zetKleuren(g, bak.geos, bak.kleuren);
    const op = laag === 'structuur' ? 0.16 : laag === 'ifc' ? 0.12 : 0.9;
    const mat = new THREE.MeshBasicMaterial({
      color: laag === 'ifc' ? 0xffffff : (laag === 'structuur' ? 0x4da3ff : LAAGKLEUR[laag] ?? 0xd0d6de),
      vertexColors: laag === 'ifc', transparent: op < 1, opacity: op, depthWrite: op >= 1, side: THREE.DoubleSide,
    });
    const m = new THREE.Mesh(g, mat);
    m.userData = { laag, fase, aanname: false, pickable: true, samengevoegd: true, stukken: bak.stukken, naam: bak.stukken[0]?.naam || laag, info: '' };
    group.add(m); picks.push(m);
    aantal += bak.stukken.length;
    if (bak.randen.length) {
      const lg = bak.randen.length === 1 ? bak.randen[0] : mergeLijnen(bak.randen);
      const e = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x8cc4ff, transparent: true, opacity: 0.5 }));
      e.userData = { laag, fase, pickable: false }; group.add(e);
    }
    bak.geos.length = 0; bak.randen.length = 0;
  }

  // model op de vloer zetten (laagste punt = 0 niet forceren: Revit-niveau 0 blijft 0)
  const box = new THREE.Box3().setFromObject(group);
  return { group, picks, elementen, niveaus, leidingen: [], rapport: [`IFC-model ${naam}: ${aantal} elementen in ${picks.length} tekenlagen`, `Afmetingen: ${fmtv(box.getSize(new THREE.Vector3()))} m`], box };
}
const LAAGKLEUR = { wapening: 0xff3b30, elektriciteit: 0xffd400, afvoer: 0xff8c1a, ventilatie: 0x7fe3d0, water: 0x29b6f6, verwarming: 0xc86bff, brand: 0xff2d55 };
const fmtv = v => `${v.x.toFixed(2)} × ${v.z.toFixed(2)} × ${v.y.toFixed(2)}`;

/** De IFC-kleur van elk element als hoekpuntkleur, zodat één mesh toch veelkleurig blijft. */
function zetKleuren(g, geos, kleuren) {
  const n = g.attributes.position.count;
  const kl = new Float32Array(n * 3);
  let o = 0;
  for (let i = 0; i < geos.length; i++) {
    const c = kleuren[i] || new THREE.Color(0xd0d6de);
    const tel = geos[i].attributes.position.count;
    for (let k = 0; k < tel; k++) { kl[(o + k) * 3] = c.r; kl[(o + k) * 3 + 1] = c.g; kl[(o + k) * 3 + 2] = c.b; }
    o += tel;
  }
  g.setAttribute('color', new THREE.BufferAttribute(kl, 3));
}

/** Randlijnen van meerdere elementen in één LineSegments. */
function mergeLijnen(geos) {
  let n = 0; for (const g of geos) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3);
  let o = 0;
  for (const g of geos) { pos.set(g.attributes.position.array, o * 3); o += g.attributes.position.count; }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  return g;
}

/** Het element waartoe driehoek nr. `face` van een samengevoegde mesh behoort. */
export function stukVan(mesh, face) {
  const st = mesh.userData?.stukken;
  if (!st || face == null) return null;
  let lo = 0, hi = st.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1, s = st[mid];
    if (face < s.start) hi = mid - 1;
    else if (face >= s.start + s.driehoeken) lo = mid + 1;
    else return s;
  }
  return null;
}

/** Losse geometrie van één element uit een samengevoegde mesh (om het te laten oplichten). */
export function geoVanStuk(mesh, stuk) {
  const g = mesh.geometry, idx = g.index.array, pos = g.attributes.position.array;
  const van = stuk.start * 3, tot = van + stuk.driehoeken * 3;
  const p = new Float32Array(stuk.driehoeken * 9);
  for (let k = van, j = 0; k < tot; k++, j += 3) {
    const v = idx[k] * 3;
    p[j] = pos[v]; p[j + 1] = pos[v + 1]; p[j + 2] = pos[v + 2];
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(p, 3));
  out.computeVertexNormals();
  return out;
}

function mergeSimple(geos) {
  let nPos = 0, nIdx = 0; for (const g of geos) { nPos += g.attributes.position.count; nIdx += g.index.count; }
  const pos = new Float32Array(nPos * 3), nor = new Float32Array(nPos * 3), idx = new Uint32Array(nIdx);
  let po = 0, io = 0;
  for (const g of geos) {
    pos.set(g.attributes.position.array, po * 3); nor.set(g.attributes.normal.array, po * 3);
    const gi = g.index.array; for (let k = 0; k < gi.length; k++) idx[io + k] = gi[k] + po;
    po += g.attributes.position.count; io += gi.length;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); g.setIndex(new THREE.BufferAttribute(idx, 1));
  return g;
}

/** Op GitHub Pages: lijst .ifc-bestanden in de repo (map modellen/ en ar/modellen/). */
export async function githubModellen() {
  const h = location.hostname;
  if (!h.endsWith('github.io')) return [];
  const user = h.split('.')[0];
  const parts = location.pathname.split('/').filter(Boolean);
  const repo = h === `${user}.github.io` && parts.length && !parts[0].includes('.') ? parts[0] : null;
  const repos = repo ? [repo] : [`${user}.github.io`];
  const out = [];
  for (const r of repos) for (const dir of ['modellen', 'ar/modellen']) {
    try {
      const res = await fetch(`https://api.github.com/repos/${user}/${r}/contents/${dir}`);
      if (!res.ok) continue;
      for (const f of await res.json()) if (/\.ifc$/i.test(f.name)) out.push({ naam: f.name, url: f.download_url, pad: dir });
    } catch { /* offline */ }
  }
  return out;
}

/** expressID -> materiaalnamen (uit IfcRelAssociatesMaterial, ook via lagen/types) */
/** Hoeveel meter is één lengte-eenheid van dit bestand? Een Revit-export staat vaak in
 *  centimeters of millimeters, terwijl de geometrie die web-ifc teruggeeft in meter staat.
 *  Zonder deze factor komt een verdieping op +527 in plaats van +5,27 te liggen. */
function lengteFactor(a, W, id) {
  const PREFIX = { EXA: 1e18, PETA: 1e15, TERA: 1e12, GIGA: 1e9, MEGA: 1e6, KILO: 1e3, HECTO: 100, DECA: 10, DECI: 0.1, CENTI: 0.01, MILLI: 1e-3, MICRO: 1e-6, NANO: 1e-9 };
  try {
    const ids = a.GetLineIDsWithType(id, W.IFCSIUNIT);
    for (let i = 0; i < ids.size(); i++) {
      const u = a.GetLine(id, ids.get(i));
      if ((u?.UnitType?.value || u?.UnitType) !== 'LENGTHUNIT') continue;
      const p = u?.Prefix?.value || u?.Prefix;
      return p && PREFIX[p] ? PREFIX[p] : 1;
    }
  } catch (e) { console.warn('lengte-eenheid niet gevonden', e); }
  try {   // inch, foot: IfcConversionBasedUnit met een factor naar de SI-eenheid
    const ids = a.GetLineIDsWithType(id, W.IFCCONVERSIONBASEDUNIT);
    for (let i = 0; i < ids.size(); i++) {
      const u = a.GetLine(id, ids.get(i));
      if ((u?.UnitType?.value || u?.UnitType) !== 'LENGTHUNIT') continue;
      const v = Number(u?.ConversionFactor?.ValueComponent?.value);
      if (Number.isFinite(v) && v > 0) return v;
    }
  } catch { /* dan maar meter */ }
  return 1;
}

/** De verdiepingen van het gebouw, op hoogte gesorteerd: naam en peil in meter. */
function leesNiveaus(a, W, id) {
  const uit = [];
  const f = lengteFactor(a, W, id);
  try {
    const ids = a.GetLineIDsWithType(id, W.IFCBUILDINGSTOREY);
    for (let i = 0; i < ids.size(); i++) {
      const st = a.GetLine(id, ids.get(i));
      const ruw = Number(st?.Elevation?.value ?? st?.Elevation ?? NaN);
      if (!Number.isFinite(ruw)) continue;
      const peil = ruw * f;
      uit.push({ naam: st?.Name?.value || st?.LongName?.value || ('peil ' + peil.toFixed(2)), peil });
    }
  } catch (e) { console.warn('geen verdiepingen gevonden', e); }
  uit.sort((x, y) => x.peil - y.peil);
  // twee verdiepingen op (bijna) dezelfde hoogte zijn er in de bril maar één
  return uit.filter((n, i) => i === 0 || n.peil - uit[i - 1].peil > 0.3);
}

function leesMaterialen(a, W, id) {
  const map = new Map();
  const namen = (o, diepte = 0, uit = new Set()) => {
    if (!o || diepte > 6) return uit;
    if (Array.isArray(o)) { for (const x of o) namen(x, diepte + 1, uit); return uit; }
    if (typeof o !== 'object') return uit;
    if (o.Name?.value && typeof o.Name.value === 'string') uit.add(o.Name.value);
    if (o.Category?.value) uit.add(o.Category.value);
    for (const k of ['Material', 'Materials', 'ForLayerSet', 'MaterialLayers', 'MaterialConstituents', 'MaterialProfiles', 'ForProfileSet', 'MaterialProfileSet']) if (o[k]) namen(o[k], diepte + 1, uit);
    return uit;
  };
  try {
    const ids = a.GetLineIDsWithType(id, W.IFCRELASSOCIATESMATERIAL);
    for (let i = 0; i < ids.size(); i++) {
      const rel = a.GetLine(id, ids.get(i), true);
      const txt = [...namen(rel.RelatingMaterial)].join(', ');
      if (!txt) continue;
      for (const ob of rel.RelatedObjects || []) {
        const eid = ob?.expressID ?? ob?.value; if (eid == null) continue;
        map.set(eid, map.has(eid) ? map.get(eid) + ', ' + txt : txt);
      }
    }
    // materiaal op type-niveau doorgeven aan de instanties
    const tids = a.GetLineIDsWithType(id, W.IFCRELDEFINESBYTYPE);
    for (let i = 0; i < tids.size(); i++) {
      const rel = a.GetLine(id, tids.get(i), false);
      const t = rel.RelatingType?.value; if (t == null || !map.has(t)) continue;
      for (const ob of rel.RelatedObjects || []) { const eid = ob?.value; if (eid != null && !map.has(eid)) map.set(eid, map.get(t)); }
    }
  } catch (e) { console.warn('materialen', e); }
  return map;
}

/** laag afleiden uit naam/type/materiaal (voor generieke IFC-klassen) */
export function laagOpNaam(t) {
  if (/kabel|cable|elektr|electr|conduit|kabelgoot|cable ?tray|stopcontact|socket|outlet|contactdoos|schakelaar|switch|lamp|light|armatuur|verlicht|luminaire|verdeelbord|panel board|domotica|data|utp/i.test(t)) return 'elektriciteit';
  if (/afvoer|riolering|riool|drain|waste|sewer|soil|vuilwater|regenwater|rwa|dwa|pvc ?[0-9]|wc|toilet|urinoir/i.test(t)) return 'afvoer';
  if (/duct|kanaal|luchtkanaal|ventil|air ?terminal|rooster|grille|diffuser|toevoer|extract|lucht/i.test(t)) return 'ventilatie';
  if (/verwarm|heating|radiator|convector|cv[- ]|vloerverwarm|heat/i.test(t)) return 'verwarming';
  if (/sprinkler|rookmelder|smoke|detector|brand|fire|blusser|haspel/i.test(t)) return 'brand';
  if (/pipe|leiding|water|koud|warm|kw\b|ww\b|sanitair|plumbing|lavabo|wastafel|sink|basin|douche|shower|kraan|tap/i.test(t)) return 'water';
  return null;
}
