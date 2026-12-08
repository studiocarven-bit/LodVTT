'use strict';
// LodVTT: a small self-hosted virtual tabletop.
// Serves the web page, keeps the campaign state, and syncs everyone live over WebSockets.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { roll } = require('./dice');
const { parseCharacter, characterIdFrom } = require('./ddb');
const SheetCalc = require('./public/sheet-calc.js');
const zlib = require('zlib');
const { createRules, subclassOf, BOOK_KINDS } = require('./rules');
const bookReader = require('./bookparse');
const Origins = require('./public/origins.js');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
// TABLE_DATA_DIR lets tests run against a scratch folder instead of your campaign.
const DATA_DIR = process.env.TABLE_DATA_DIR ? path.resolve(process.env.TABLE_DATA_DIR) : path.join(__dirname, 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const CAMPAIGN_FILE = path.join(DATA_DIR, 'campaign.json'); // the first campaign; others live beside it as campaign-<id>.json
const CAMPAIGNS_FILE = path.join(DATA_DIR, 'campaigns.json'); // which campaigns exist, and which one is open
const PROFILES_FILE = path.join(DATA_DIR, 'profiles.json'); // the players: made once, used in every campaign
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const LIBRARY_FILE = path.join(DATA_DIR, 'library.json'); // the GM's homebrew: never sent to players
// Rulebooks: the GM's PDFs in the books folder, read into the data folder (never shipped with the program).
const BOOKS_DIR = process.env.TABLE_BOOKS_DIR ? path.resolve(process.env.TABLE_BOOKS_DIR) : path.join(__dirname, 'books');
const BOOKS_OUT = path.join(DATA_DIR, 'books');
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const MAX_LOG = 300;

const UPLOAD_TYPES = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' };
// Music for the table (GM only). Bigger files are allowed than for images.
const AUDIO_TYPES = { 'audio/mpeg': '.mp3', 'audio/mp3': '.mp3', 'audio/ogg': '.ogg', 'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/wave': '.wav', 'audio/mp4': '.m4a', 'audio/x-m4a': '.m4a', 'audio/aac': '.m4a', 'audio/webm': '.weba' };
const MAX_AUDIO_BYTES = 80 * 1024 * 1024;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.weba': 'audio/webm',
};

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// ---------- persistence ----------

function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJSON(file, data) {
  const text = JSON.stringify(data, null, 2);
  const tmp = file + '.tmp';
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
  } catch {
    fs.writeFileSync(file, text); // e.g. antivirus briefly locking the file on Windows
  }
}

const config = readJSON(CONFIG_FILE, {});
if (typeof config.gmKey !== 'string' || config.gmKey.length < 16) {
  config.gmKey = crypto.randomBytes(12).toString('hex');
  writeJSON(CONFIG_FILE, config);
}

function defaultState() {
  return {
    name: 'My Campaign',
    map: { image: null, width: 2100, height: 1400, gridSize: 70, offsetX: 0, offsetY: 0, showGrid: true, gridColor: 'dark' },
    tokens: {},
    initiative: { entries: [], turn: 0, round: 1 },
    fog: { enabled: false, revealed: [] },
    // GM switches: paused freezes the players; playersEndTurn lets a player end their own turn.
    // (Line of sight used to be here; it belongs to each map now, in `lighting`.)
    options: { paused: false, playersEndTurn: false, shareChoices: false, encumbrance: false },
    // Which rules this campaign plays by: 2014 (the SRD shipped with the program) or 2024 (SRD 5.2 plus the books switched on).
    rules: { edition: '2014', books: {} },
    // Walls block movement-free sight lines: [{ id, x0, y0, x1, y1, door?, open? }] in map pixels.
    walls: [],
    // Dynamic lighting: off, or on with an ambient level (bright = daylight, dim = dusk, dark = a dungeon at night) and the
    // lights placed on the map: [{ id, x, y, bright, dim, color, name }] with radii in feet (dim is the outer edge).
    // los: players see only what their heroes can see; losShared: the whole party shares what any hero sees. Both per map.
    lighting: { enabled: false, ambient: 'dark', los: false, losShared: true },
    lights: [],
    // Spell templates anyone can place: [{ id, kind: circle|cone|cube|line, x, y, angle, size, width, name, owner, color, by }]; size and width in feet.
    templates: [],
    // Maps (scenes): the one on the table is the live map, tokens, walls, fog and templates above; the others wait
    // in `scenes` (by id) with the same five parts. sceneList is their order and names.
    sceneId: null, sceneList: [], scenes: {},
    // Saved groups of monsters the GM can drop on any map: [{ id, name, members: [{ name, color, size, image, hp, ac, monster, initMod, hidden, count, dx, dy }] }]
    encounters: [],
    // Music: the GM's playlist and what's playing. startedAt is server time; offset is seconds into the track.
    music: { tracks: [], current: null, repeat: 'all', volume: 0.6 },
    characters: {},
    players: {},
    log: [],
  };
}

// ---- campaigns: several can exist, one is open for the whole table at a time ----
let campaigns = readJSON(CAMPAIGNS_FILE, null);
if (!campaigns || !Array.isArray(campaigns.list) || !campaigns.list.length) campaigns = { active: 'main', list: [{ id: 'main', file: path.basename(CAMPAIGN_FILE), name: '' }] };
if (!campaigns.list.some(x => x.id === campaigns.active)) campaigns.active = campaigns.list[0].id;
const activeCamp = () => campaigns.list.find(x => x.id === campaigns.active);
const campFile = x => path.join(DATA_DIR, path.basename(x.file));
const saveCampaigns = () => writeJSON(CAMPAIGNS_FILE, campaigns);

// ---- profiles: a player is made once and picked at the door, so their name follows them everywhere ----
let profiles = readJSON(PROFILES_FILE, null);
if (!profiles || !Array.isArray(profiles.list)) {
  // First run with profiles: everyone who ever joined the open campaign becomes one, ids kept so their heroes stay theirs.
  const old = readJSON(campFile(activeCamp()), {}).players || {};
  profiles = { list: Object.values(old).filter(q => q && typeof q.id === 'string' && q.name).map(q => ({ id: q.id, name: String(q.name).slice(0, 40), color: q.color || '#c0392b' })) };
  writeJSON(PROFILES_FILE, profiles);
}
const saveProfiles = () => writeJSON(PROFILES_FILE, profiles);
const profileOf = id => profiles.list.find(q => q.id === id);
const playersObject = () => Object.fromEntries(profiles.list.map(q => [q.id, { id: q.id, name: q.name, color: q.color }]));

// Fog of war: the set of revealed grid cells ("x,y"). Kept as a Set in memory, an array on disk.
const fogSet = new Set();
const state = {};
// Fill `state` (in place, so everything pointing at it keeps working) from a saved campaign.
function applyCampaign(loaded) {
  const base = defaultState();
  const next = {
    ...base,
    ...loaded,
    map: { ...base.map, ...(loaded.map || {}) },
    initiative: { ...base.initiative, ...(loaded.initiative || {}) },
    options: { ...base.options, ...(loaded.options || {}) },
    rules: { ...base.rules, ...(loaded.rules && typeof loaded.rules === 'object' ? loaded.rules : {}) },
    walls: Array.isArray(loaded.walls) ? loaded.walls : [],
    lighting: { ...base.lighting, ...(loaded.lighting && typeof loaded.lighting === 'object' ? loaded.lighting : {}) },
    lights: Array.isArray(loaded.lights) ? loaded.lights : [],
    templates: Array.isArray(loaded.templates) ? loaded.templates : [],
    music: { ...base.music, ...(loaded.music || {}) },
  };
  // A restart picks the music up paused where it was, so nobody gets blasted on reconnect.
  if (next.music.current && next.music.current.playing) {
    const cur = next.music.current;
    next.music.current = { ...cur, playing: false, offset: cur.offset + Math.max(0, (Date.now() - cur.startedAt) / 1000) };
  }
  const loadedFog = loaded.fog && typeof loaded.fog === 'object' ? loaded.fog : {};
  fogSet.clear();
  for (const k of (Array.isArray(loadedFog.revealed) ? loadedFog.revealed : [])) if (typeof k === 'string' && /^-?\d+,-?\d+$/.test(k)) fogSet.add(k);
  // On top of the revealed squares, the GM paints circles and brush strokes, applied in order.
  next.fog = { enabled: !!loadedFog.enabled, shapes: Array.isArray(loadedFog.shapes) ? loadedFog.shapes : [], explore: !!loadedFog.explore, sight: Number(loadedFog.sight) >= 0 ? Number(loadedFog.sight) : 60 };
  // Maps: a campaign saved before maps existed has just the one, which becomes "Map 1".
  const sceneName = s => (typeof s.name === 'string' ? s.name.trim().slice(0, 40) : '') || 'Map';
  const list = (Array.isArray(loaded.sceneList) ? loaded.sceneList : []).filter(s => s && typeof s.id === 'string' && /^[a-f0-9]{4,24}$/.test(s.id)).slice(0, 40).map(s => ({ id: s.id, name: sceneName(s) }));
  if (!list.length) list.push({ id: crypto.randomBytes(6).toString('hex'), name: 'Map 1' });
  next.sceneList = list;
  next.sceneId = list.some(s => s.id === loaded.sceneId) ? loaded.sceneId : list[0].id;
  next.scenes = {};
  for (const s of list) {
    const got = loaded.scenes && loaded.scenes[s.id];
    if (s.id !== next.sceneId) next.scenes[s.id] = got && typeof got === 'object' ? got : null; // null: filled in below, once the blank scene is defined
  }
  // Line of sight was one switch for the whole campaign; it is per map now. Every map starts with what it was.
  if (loaded.options && Object.prototype.hasOwnProperty.call(loaded.options, 'los')) { // (`has` isn't defined yet here)
    const was = { los: !!loaded.options.los, losShared: loaded.options.losShared !== false };
    Object.assign(next.lighting, was);
    for (const id of Object.keys(next.scenes)) {
      const s = next.scenes[id];
      if (s) s.lighting = { enabled: false, ambient: 'dark', ...(s.lighting && typeof s.lighting === 'object' ? s.lighting : {}), ...was };
    }
    delete next.options.los;
    delete next.options.losShared;
  }
  next.encounters = (Array.isArray(loaded.encounters) ? loaded.encounters : []).filter(e => e && typeof e.id === 'string' && Array.isArray(e.members)).slice(0, 60);
  for (const k of Object.keys(state)) delete state[k];
  Object.assign(state, next);
  for (const id of Object.keys(state.scenes)) if (!state.scenes[id]) state.scenes[id] = blankScene();
  if (!state.name || typeof state.name !== 'string') state.name = activeCamp().name || 'My Campaign';
  state.players = playersObject();
}
applyCampaign(readJSON(campFile(activeCamp()), {}));

const loadedLibrary = readJSON(LIBRARY_FILE, {});
const library = {
  monsters: loadedLibrary.monsters && typeof loadedLibrary.monsters === 'object' ? loadedLibrary.monsters : {},
  entries: loadedLibrary.entries && typeof loadedLibrary.entries === 'object' ? loadedLibrary.entries : {},
};
let libraryTimer = null;
function saveLibrarySoon() {
  clearTimeout(libraryTimer);
  libraryTimer = setTimeout(saveLibraryNow, 300);
}
function saveLibraryNow() {
  clearTimeout(libraryTimer);
  libraryTimer = null;
  try { writeJSON(LIBRARY_FILE, library); } catch (e) { console.error('Could not save library:', e.message); }
}

let saveTimer = null;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 500);
}
function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  try {
    writeJSON(campFile(activeCamp()), { ...state, fog: { enabled: state.fog.enabled, revealed: [...fogSet], shapes: state.fog.shapes, explore: !!state.fog.explore, sight: state.fog.sight } });
    if (activeCamp().name !== state.name) { activeCamp().name = state.name; saveCampaigns(); }
  } catch (e) { console.error('Could not save campaign:', e.message); }
}

// ---------- maps (scenes) ----------
function blankScene() {
  return { map: { ...defaultState().map }, tokens: {}, walls: [], lighting: { ...defaultState().lighting }, lights: [], templates: [], fog: { enabled: false, revealed: [], shapes: [], explore: false, sight: 60 } };
}
// What the live map is made of, copied out so it can wait in state.scenes.
function snapshotScene() {
  return JSON.parse(JSON.stringify({
    map: state.map, tokens: state.tokens, walls: state.walls, lighting: state.lighting, lights: state.lights, templates: state.templates,
    fog: { enabled: state.fog.enabled, revealed: [...fogSet], shapes: state.fog.shapes, explore: !!state.fog.explore, sight: state.fog.sight },
  }));
}
// Makes a saved scene the live one (in place: the rest of the server reads state.map, state.tokens... directly).
function loadScene(s) {
  const f = s.fog && typeof s.fog === 'object' ? s.fog : {};
  state.map = { ...defaultState().map, ...(s.map || {}) };
  state.tokens = s.tokens && typeof s.tokens === 'object' ? s.tokens : {};
  state.walls = Array.isArray(s.walls) ? s.walls : [];
  state.lighting = { ...defaultState().lighting, ...(s.lighting && typeof s.lighting === 'object' ? s.lighting : {}) };
  state.lights = Array.isArray(s.lights) ? s.lights : [];
  state.templates = Array.isArray(s.templates) ? s.templates : [];
  fogSet.clear();
  for (const k of (Array.isArray(f.revealed) ? f.revealed : [])) if (typeof k === 'string' && /^-?\d+,-?\d+$/.test(k)) fogSet.add(k);
  state.fog = { enabled: !!f.enabled, shapes: Array.isArray(f.shapes) ? f.shapes : [], explore: !!f.explore, sight: Number(f.sight) >= 0 ? Number(f.sight) : 60 };
  exploredFrom.clear();
}
// Heroes, and the creatures they summoned: the tokens that travel with the party.
function partyTokens() {
  const chars = Object.values(state.characters);
  return Object.values(state.tokens).filter(t => chars.some(ch => ch.tokenId === t.id || ch.id === t.summonedBy));
}
// Puts the table on another map. With `bring`, the party's tokens go with it and line up in the middle of the new map.
function switchScene(id, bring) {
  if (id === state.sceneId || !state.scenes[id]) return;
  const party = bring ? partyTokens() : [];
  for (const t of party) delete state.tokens[t.id];
  state.scenes[state.sceneId] = snapshotScene();
  const dest = state.scenes[id];
  delete state.scenes[id];
  state.sceneId = id;
  loadScene(dest);
  const { g, ox, oy } = gridOrigin();
  let x = ox + Math.floor(state.map.width / 2 / g) * g - Math.floor(party.length / 2) * g;
  const y = oy + Math.floor(state.map.height / 2 / g) * g;
  for (const t of party) {
    t.x = x; t.y = y;
    x += Math.max(1, t.size) * g;
    state.tokens[t.id] = t;
  }
  // Combatants left behind on the other map stay in the order, just without a token to point at.
  for (const e of state.initiative.entries) if (e.tokenId && !state.tokens[e.tokenId]) e.tokenId = null;
  if (state.fog.explore) for (const t of party) exploreFrom(t);
}

// ---------- validation helpers ----------

const newId = () => crypto.randomBytes(6).toString('hex');
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
function num(v, min, max, fallback) {
  if (v === '' || v === null || v === undefined) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}
const hexColor = (v, fallback) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : fallback);
// Token and portrait pictures: uploads, or token art you put in public/tokens.
const imageUrl = v => {
  if (typeof v !== 'string') return null;
  if (/^\/uploads\/[a-f0-9]+\.(png|jpg|webp|gif)$/.test(v)) return v;
  // Bundled token art must really exist, so a typo never leaves a broken picture on the map.
  if (/^\/tokens\/[a-z]+\/[A-Za-z0-9_-]+\.webp$/.test(v) && fs.existsSync(path.join(PUBLIC_DIR, v))) return v;
  return null;
};
const validOwner = v => (typeof v === 'string' && state.players[v] ? v : null);
const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const int = (v, min, max) => { const x = Number(v); return Number.isInteger(x) && x >= min && x <= max ? x : null; };

// 5e (2014) conditions, plus concentration because everyone forgets it.
const CONDITIONS = ['blinded', 'charmed', 'deafened', 'frightened', 'grappled', 'incapacitated', 'invisible', 'paralyzed',
  'petrified', 'poisoned', 'prone', 'restrained', 'stunned', 'unconscious', 'concentrating'];

function cleanHp(v) {
  if (!v || typeof v !== 'object') return null;
  const max = Math.round(num(v.max, 0, 9999, 0));
  if (!max) return null;
  return { cur: Math.round(num(v.cur, 0, max, max)), max, temp: Math.round(num(v.temp, 0, 999, 0)) };
}

// What players may know about a creature they don't control.
function hpState(hp) {
  if (!hp || !hp.max) return null;
  if (hp.cur <= 0) return 'down';
  if (hp.cur <= hp.max / 2) return 'bloodied';
  if (hp.cur < hp.max) return 'hurt';
  return 'healthy';
}

// ----- grid cells (must match snap() / cellAt() in public/app.js) -----
function gridOrigin() {
  const g = state.map.gridSize;
  return { g, ox: ((state.map.offsetX % g) + g) % g, oy: ((state.map.offsetY % g) + g) % g };
}
function tokenCell(t) {
  const { g, ox, oy } = gridOrigin();
  const half = (t.size * g) / 2;
  return `${Math.floor((t.x + half - ox) / g)},${Math.floor((t.y + half - oy) / g)}`;
}
const tokenCenter = t => {
  const half = (t.size * state.map.gridSize) / 2;
  return { x: t.x + half, y: t.y + half };
};

// ---------- geometry: fog shapes, walls and sight ----------
// Same rules as the client (public/app.js): squares first, then each painted shape in order.
function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const len = dx * dx + dy * dy;
  const k = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
  return Math.hypot(px - (ax + k * dx), py - (ay + k * dy));
}
function inFogShape(s, x, y) {
  if (s.kind === 'circle') return Math.hypot(x - s.x, y - s.y) <= s.r;
  if (s.kind === 'rect') return x >= s.x0 && x < s.x1 && y >= s.y0 && y < s.y1;
  if (s.kind === 'line') {
    for (let i = 0; i < s.pts.length; i++) {
      const a = s.pts[i], b = s.pts[Math.min(i + 1, s.pts.length - 1)];
      if (distToSegment(x, y, a[0], a[1], b[0], b[1]) <= s.w / 2) return true;
    }
    return false;
  }
  if (s.kind === 'poly') {
    let inside = false;
    for (let i = 0, j = s.pts.length - 1; i < s.pts.length; j = i++) {
      const [xi, yi] = s.pts[i], [xj, yj] = s.pts[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  return false;
}
// What a token at (cx, cy) can see out to r pixels, as a polygon: rays all round, plus rays just either side
// of each nearby wall's ends so corners come out sharp. Walls and closed doors stop them.
function sightPolygon(cx, cy, r, walls) {
  const near = walls.filter(w => distToSegment(cx, cy, w.x0, w.y0, w.x1, w.y1) <= r).slice(0, 300);
  const angles = [];
  for (let i = 0; i < 64; i++) angles.push((i * Math.PI * 2) / 64);
  for (const w of near) for (const [x, y] of [[w.x0, w.y0], [w.x1, w.y1]]) {
    if (Math.hypot(x - cx, y - cy) > r) continue;
    const a = Math.atan2(y - cy, x - cx);
    angles.push(a - 1e-4, a, a + 1e-4);
  }
  const TAU = Math.PI * 2;
  const sorted = angles.map(a => ((a % TAU) + TAU) % TAU).sort((a, b) => a - b);
  return sorted.map(a => {
    const dx = Math.cos(a), dy = Math.sin(a);
    let best = r;
    for (const w of near) {
      const ex = w.x1 - w.x0, ey = w.y1 - w.y0;
      const d = dx * ey - dy * ex;
      if (Math.abs(d) < 1e-9) continue;
      const t = ((w.x0 - cx) * ey - (w.y0 - cy) * ex) / d;
      const u = ((w.x0 - cx) * dy - (w.y0 - cy) * dx) / d;
      if (t > 0 && u >= 0 && u <= 1 && t < best) best = t;
    }
    return [Math.round(cx + dx * best), Math.round(cy + dy * best)];
  });
}
// Exploring: a player's token lifts the fog from what it can see (once it has moved half a square or more).
const exploredFrom = new Map();
function exploreFrom(t) {
  if (!state.fog.enabled || !state.fog.explore || !t || !t.owner || t.hidden) return false;
  if (state.fog.shapes.length >= MAX_FOG_SHAPES - 50) return false;
  const g = state.map.gridSize;
  const ctr = tokenCenter(t);
  const last = exploredFrom.get(t.id);
  if (last && Math.hypot(last.x - ctr.x, last.y - ctr.y) < g * 0.9) return false;
  exploredFrom.set(t.id, ctr);
  const ft = Number(state.fog.sight);
  const r = ft > 0 ? (ft / 5) * g + (t.size * g) / 2 : Math.hypot(state.map.width, state.map.height);
  if (lightingOn()) return exploreLit(t, ctr, r);
  state.fog.shapes.push({ op: 'reveal', kind: 'poly', pts: sightPolygon(ctr.x, ctr.y, r, blocking()), auto: true });
  return true;
}
const MAX_FOG_SHAPES = 4000;
function addFogShape(c, shape) {
  if (state.fog.shapes.length >= MAX_FOG_SHAPES) return fail(c, 'The fog has too many painted shapes. Use Reveal all or Cover all to start fresh.');
  state.fog.shapes.push(shape);
  fogChanged();
}
function isRevealedAt(x, y) {
  const { g, ox, oy } = gridOrigin();
  let open = fogSet.has(`${Math.floor((x - ox) / g)},${Math.floor((y - oy) / g)}`);
  for (const s of state.fog.shapes) if (inFogShape(s, x, y)) open = s.op === 'reveal';
  return open;
}
// Do segments p1-p2 and p3-p4 cross? (Touching at the very ends doesn't count, so walls meeting at a corner don't leak.)
function segmentsCross(x1, y1, x2, y2, x3, y3, x4, y4) {
  const d = (x2 - x1) * (y4 - y3) - (y2 - y1) * (x4 - x3);
  if (Math.abs(d) < 1e-9) return false;
  const t = ((x3 - x1) * (y4 - y3) - (y3 - y1) * (x4 - x3)) / d;
  const u = ((x3 - x1) * (y2 - y1) - (y3 - y1) * (x2 - x1)) / d;
  return t > 1e-6 && t < 1 - 1e-6 && u >= -1e-6 && u <= 1 + 1e-6;
}
const blocking = () => state.walls.filter(w => !(w.door && w.open));
function lineBlocked(ax, ay, bx, by, walls = blocking()) {
  for (const w of walls) if (segmentsCross(ax, ay, bx, by, w.x0, w.y0, w.x1, w.y1)) return true;
  return false;
}
// Can any of this player's tokens see token t? Looks at its centre and four points just inside its edges.
function seenBy(viewers, t, walls, lights) {
  const c = tokenCenter(t);
  const inset = (t.size * state.map.gridSize) * 0.4;
  const targets = [c, { x: c.x - inset, y: c.y - inset }, { x: c.x + inset, y: c.y - inset }, { x: c.x - inset, y: c.y + inset }, { x: c.x + inset, y: c.y + inset }];
  for (const v of viewers) for (const p of targets) if (canSeePoint(v, p.x, p.y, walls, lights)) return true;
  return false;
}

// ---------- dynamic lighting ----------
// With lighting on, a viewer sees a point when nothing blocks the way AND the point is lit (bright or dim light), or
// it is within the viewer's darkvision (which sees darkness as dim light). Light is stopped by walls and closed doors.
// spell: the level of the spell that makes it, for the rule that Darkness and Daylight dispel each other's weaker spells.
const LIGHT_PRESETS = {
  candle: { name: 'Candle', bright: 5, dim: 10 },
  lamp: { name: 'Lamp', bright: 15, dim: 45 },
  torch: { name: 'Torch', bright: 20, dim: 40 },
  lantern: { name: 'Hooded lantern', bright: 30, dim: 60 },
  lantern_bullseye: { name: 'Bullseye lantern', bright: 60, dim: 120 },
  spell: { name: 'Light spell', bright: 20, dim: 40, spell: 0 },
  dancing: { name: 'Dancing light', bright: 0, dim: 10, spell: 0 },
  continual: { name: 'Continual flame', bright: 20, dim: 40, spell: 2 },
  daylight: { name: 'Daylight spell', bright: 60, dim: 120, spell: 3 },
  // Magical darkness: a sphere nothing lights and darkvision can't see into (the Darkness spell).
  darkness: { name: 'Darkness', bright: 15, dim: 15, kind: 'darkness', spell: 2 },
};
// What a player may light (or cast) on their own hero.
const SELF_LIGHTS = ['candle', 'torch', 'lantern', 'spell', 'continual', 'darkness'];
// A light as a creature carries it.
const carriedLight = p => ({ bright: p.bright, dim: p.dim, name: p.name, ...(p.kind ? { kind: p.kind } : {}), ...(p.spell != null ? { spell: p.spell } : {}) });
// The spells undo each other (2014 and 2024 alike): Darkness dispels the light of a spell of 2nd level or lower that its
// area touches, and Daylight dispels the Darkness of a spell of 3rd level or lower. Walls between them keep them apart.
// at: { x, y, r } in map pixels (r the new spell's whole radius). Returns the names of what was dispelled.
function dispelTouched(kind, level, at, skipTokenId) {
  const k = ftToPx();
  const darkWins = kind === 'darkness';
  // Lights placed before spell levels were kept are known by their preset's name.
  const lvl = L => L.spell != null ? L.spell : (Object.values(LIGHT_PRESETS).find(p => p.name === L.name) || {}).spell;
  const loses = L => { if (!L) return false; const s = lvl(L); return s != null && (darkWins ? L.kind !== 'darkness' && s <= 2 : L.kind === 'darkness' && s <= level); };
  const touches = (x, y, r) => Math.hypot(x - at.x, y - at.y) < r + at.r && !lineBlocked(at.x, at.y, x, y);
  const gone = [];
  state.lights = state.lights.filter(L => {
    if (!loses(L) || !touches(L.x, L.y, L.dim * k)) return true;
    gone.push(L.name);
    return false;
  });
  for (const t of Object.values(state.tokens)) {
    if (t.id === skipTokenId || !loses(t.light) || t.lightOff || t.hidden) continue;
    const c = tokenCenter(t);
    if (!touches(c.x, c.y, t.light.dim * k)) continue;
    gone.push(`${t.light.name} on ${t.name}`);
    delete t.light;
    delete t.lightOff;
  }
  return gone;
}
const dispelNote = (c, by, gone) => { if (gone.length) send(c, { type: 'notice', message: `${by} dispels ${gone.join(', ')}.` }); };
const AMBIENT_LEVEL = { bright: 2, dim: 1, dark: 0 };
const lightingOn = () => !!(state.lighting && state.lighting.enabled);
const ftToPx = () => state.map.gridSize / 5;
// Every light that shines now: the ones placed on the map and the ones creatures carry (a hidden creature's light stays off).
function lightSources() {
  const k = ftToPx();
  const out = state.lights.map(l => l.kind === 'darkness'
    ? { x: l.x, y: l.y, bright: l.dim * k, dim: l.dim * k, dark: true }
    : { x: l.x, y: l.y, bright: l.bright * k, dim: l.dim * k });
  for (const t of Object.values(state.tokens)) {
    if (!t.light || t.hidden || t.lightOff) continue;
    const c = tokenCenter(t);
    out.push(t.light.kind === 'darkness'
      ? { x: c.x, y: c.y, bright: t.light.dim * k, dim: t.light.dim * k, dark: true }
      : { x: c.x, y: c.y, bright: t.light.bright * k, dim: t.light.dim * k });
  }
  return out;
}
// 0 dark, 1 dim light, 2 bright light.
// Is this point inside a sphere of magical darkness (that its walls let reach)? Nothing lights it, darkvision included.
function inDarkness(x, y, lights, walls) {
  for (const L of lights) if (L.dark && Math.hypot(x - L.x, y - L.y) <= L.dim && !lineBlocked(L.x, L.y, x, y, walls)) return true;
  return false;
}
function lightLevelAt(x, y, lights, walls) {
  if (inDarkness(x, y, lights, walls)) return 0;
  let lvl = AMBIENT_LEVEL[state.lighting.ambient] == null ? 0 : AMBIENT_LEVEL[state.lighting.ambient];
  for (const L of lights) {
    if (L.dark) continue;
    const d = Math.hypot(x - L.x, y - L.y);
    if (d > L.dim) continue;
    const here = d <= L.bright ? 2 : 1;
    if (here <= lvl) continue;
    if (!lineBlocked(L.x, L.y, x, y, walls)) lvl = here;
    if (lvl === 2) break;
  }
  return lvl;
}
// What a creature sees with, in feet:
//   dv: darkvision. Within it, darkness looks like dim light and dim light like bright; magical darkness stays dark.
//   clear: blindsight, truesight or Devil's Sight (the longest). Within it, nothing is dark to it, magical darkness included.
// Each comes from what the GM set on the token, else the hero's sheet (its Senses line, and features such as Darkvision,
// Superior Darkvision, Devil's Sight or Blind Fighting), the creature's stat block, and a Wild Shape form. The best wins.
const SENSE_FT = (text, word) => { const m = new RegExp(word + '\\D{0,12}?(\\d{1,3})', 'i').exec(text || ''); return m ? Number(m[1]) : 0; };
function sensesFromText(text, out) {
  out.dv = Math.max(out.dv, SENSE_FT(text, 'darkvision'));
  out.clear = Math.max(out.clear, SENSE_FT(text, 'blindsight'), SENSE_FT(text, 'truesight'));
}
function sensesOf(t) {
  const out = { dv: 0, clear: 0 };
  const ch = Object.values(state.characters).find(x => x.tokenId === t.id);
  if (ch) {
    sensesFromText(ch.custom && ch.custom.senses != null ? ch.custom.senses : ch.senses, out);
    for (const f of [...(ch.features || []), ...((ch.custom && ch.custom.features) || [])]) {
      const name = String(f.name || '');
      const ft = (fallback) => { const m = /(\d{2,3})\s*(?:feet|foot|ft)/i.exec(f.text || f.desc || ''); return m ? Number(m[1]) : fallback; };
      if (/darkvision/i.test(name)) out.dv = Math.max(out.dv, ft(/superior/i.test(name) ? 120 : 60));
      else if (/devil.?s sight/i.test(name)) out.clear = Math.max(out.clear, 120);
      else if (/blind.?fighting/i.test(name)) out.clear = Math.max(out.clear, 10);
      else if (/^(blindsight|truesight)$/i.test(name.trim())) out.clear = Math.max(out.clear, ft(30));
    }
  }
  sensesFromText(t.senses, out);
  if (t.shape) sensesFromText(t.shape.senses, out);
  if (Number.isFinite(t.darkvision)) out.dv = t.darkvision;
  if (Number.isFinite(t.clearSight)) out.clear = t.clearSight;
  return out;
}
const darkvisionFt = t => sensesOf(t).dv;
// A token as a viewer: where it stands and how far its senses reach, in map pixels.
function viewerOf(t) {
  const s = sensesOf(t);
  const k = state.map.gridSize / 5;
  return { ...tokenCenter(t), dv: s.dv * k, clear: s.clear * k };
}
// Does the sight line a-b pass through a sphere of magical darkness? Darkvision can't see through one, so it hides what
// is behind it, and whoever stands inside sees nothing. Blindsight, truesight and Devil's Sight see through a sphere
// they reach. (Walls stop the sphere: the part of the line that counts is the part the sphere really fills.)
function throughDarkness(v, x, y, lights, walls) {
  const dx = x - v.x, dy = y - v.y, len2 = dx * dx + dy * dy;
  for (const L of lights) {
    if (!L.dark || (v.clear > 0 && Math.hypot(L.x - v.x, L.y - v.y) <= v.clear + L.dim)) continue;
    const u = len2 ? Math.max(0, Math.min(1, ((L.x - v.x) * dx + (L.y - v.y) * dy) / len2)) : 0;
    const px = v.x + u * dx, py = v.y + u * dy;
    if (Math.hypot(px - L.x, py - L.y) < L.dim && !lineBlocked(L.x, L.y, px, py, walls)) return true;
  }
  return false;
}
// v is { x, y, dv, clear } (in pixels). lights is null when lighting is off, so only walls matter.
function canSeePoint(v, x, y, walls, lights) {
  if (lineBlocked(v.x, v.y, x, y, walls)) return false;
  if (!lights) return true;
  if (throughDarkness(v, x, y, lights, walls)) return false;
  const d = Math.hypot(x - v.x, y - v.y);
  if (v.clear > 0 && d <= v.clear) return true;
  if (lightLevelAt(x, y, lights, walls) >= 1) return true;
  return v.dv > 0 && d <= v.dv && !inDarkness(x, y, lights, walls);
}
// Lighting on: a hero lifts the fog square by square from what it can really see (lit, or in its darkvision).
function exploreLit(t, ctr, r) {
  const { g, ox, oy } = gridOrigin();
  const walls = blocking();
  const lights = lightSources();
  const v = viewerOf(t);
  const reach = Math.min(24, Math.ceil(r / g));
  const cx0 = Math.floor((ctr.x - ox) / g), cy0 = Math.floor((ctr.y - oy) / g);
  const rows = new Map();
  for (let cy = cy0 - reach; cy <= cy0 + reach; cy++) {
    for (let cx = cx0 - reach; cx <= cx0 + reach; cx++) {
      const px = ox + (cx + 0.5) * g, py = oy + (cy + 0.5) * g;
      if (px < 0 || py < 0 || px > state.map.width || py > state.map.height || Math.hypot(px - ctr.x, py - ctr.y) > r) continue;
      if (isRevealedAt(px, py) || !canSeePoint(v, px, py, walls, lights)) continue;
      if (!rows.has(cy)) rows.set(cy, []);
      rows.get(cy).push(cx);
    }
  }
  let added = 0;
  for (const [cy, xs] of rows) {
    xs.sort((a, b) => a - b);
    for (let i = 0; i < xs.length;) {
      let j = i;
      while (j + 1 < xs.length && xs[j + 1] === xs[j] + 1) j++;
      if (state.fog.shapes.length >= MAX_FOG_SHAPES - 5) return added > 0;
      state.fog.shapes.push({ op: 'reveal', kind: 'rect', x0: ox + xs[i] * g, y0: oy + cy * g, x1: ox + (xs[j] + 1) * g, y1: oy + (cy + 1) * g, auto: true });
      added++;
      i = j + 1;
    }
  }
  return added > 0;
}
// Every player can see where walls and doors are (their screen needs them to draw what they can see).
// With fog on, though, a player only gets the walls and doors of places already revealed (a wall counts when its ends,
// its middle or either side of it is revealed), so the dungeon's layout isn't on their screen before they've seen it.
function wallsFor(c) {
  if (!c || c.isGM || !state.fog.enabled) return state.walls;
  const k = state.map.gridSize * 0.6;
  return state.walls.filter(w => {
    const mx = (w.x0 + w.x1) / 2, my = (w.y0 + w.y1) / 2;
    const len = Math.hypot(w.x1 - w.x0, w.y1 - w.y0) || 1;
    const nx = (-(w.y1 - w.y0) / len) * k, ny = ((w.x1 - w.x0) / len) * k;
    return [[w.x0, w.y0], [w.x1, w.y1], [mx, my], [mx + nx, my + ny], [mx - nx, my - ny], [w.x0 + nx, w.y0 + ny], [w.x0 - nx, w.y0 - ny], [w.x1 + nx, w.y1 + ny], [w.x1 - nx, w.y1 - ny]].some(([x, y]) => isRevealedAt(x, y));
  });
}

// ---------- HTTP ----------

// ---------- the door: who can come in, and which campaign is open ----------
const ipHits = new Map();
function tooFast(req, key, max, ms) {
  const ip = String(req.headers['cf-connecting-ip'] || req.socket.remoteAddress || '?');
  const k = key + ip;
  const now = Date.now();
  const list = (ipHits.get(k) || []).filter(t => now - t < ms);
  list.push(now);
  ipHits.set(k, list);
  if (ipHits.size > 500) for (const [kk, v] of ipHits) if (!v.some(t => now - t < ms)) ipHits.delete(kk);
  return list.length > max;
}
function jsonBody(req, res, fn) {
  let n = 0;
  const chunks = [];
  req.on('data', d => { n += d.length; if (n > 4096) { req.destroy(); } else chunks.push(d); });
  req.on('end', () => {
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { /* empty */ }
    const reply = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
    fn(body && typeof body === 'object' ? body : {}, reply);
  });
}
const onlineIds = () => new Set([...clients].filter(c => c.id).map(c => c.id));
function handleLogin(req, res) {
  const on = onlineIds();
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ campaign: state.name, profiles: profiles.list.filter(q => !q.gm).map(q => ({ id: q.id, name: q.name, color: q.color, online: on.has(q.id) })) }));
}
function handleNewProfile(req, res) {
  jsonBody(req, res, (b, reply) => {
    if (tooFast(req, 'profile', 6, 60000)) return reply(429, { error: 'Too many new players too quickly. Wait a minute.' });
    const name = str(b.name, 40);
    if (!name) return reply(400, { error: 'Type a name.' });
    if (profiles.list.some(q => q.name.toLowerCase() === name.toLowerCase())) return reply(409, { error: 'There is already a player with that name. Pick them from the list.' });
    if (profiles.list.length >= 80) return reply(400, { error: 'The table is full of players. Ask the GM to remove some.' });
    const q = { id: newId() + newId(), name, color: hexColor(b.color, '#c0392b') };
    profiles.list.push(q);
    saveProfiles();
    state.players = playersObject();
    changed();
    reply(200, q);
  });
}
function handleGmCheck(req, res) {
  jsonBody(req, res, (b, reply) => {
    if (tooFast(req, 'gm', 10, 60000)) return reply(429, { error: 'Too many tries. Wait a minute.' });
    reply(200, { ok: typeof b.key === 'string' && b.key === config.gmKey });
  });
}

// ---------- the rules this campaign plays by ----------
const Rules = createRules(BOOKS_OUT);
const rulesNow = () => Rules.rulesFor(state.rules);
const RULE_KINDS = ['classes', 'spells', 'feats', 'species', 'backgrounds', 'monsters', 'items', 'entries', 'perks'];
// /rules/<kind>.json?who=<player id>. The 2014 SRD is free for anyone; what's read from the GM's books
// is only for the people at this table (a player made at the door), and the books' GM chapters for the GM.
function handleRules(req, res, kind) {
  const who = new URL(req.url, 'http://localhost').searchParams.get('who') || '';
  const seat = [...clients].find(c => c.id && c.id === who);
  const known = !!seat || profiles.list.some(q => q.id === who && !q.gm);
  const deny = () => { res.writeHead(403, { 'Content-Type': 'text/plain' }); res.end('Join the table first.'); };
  if (!RULE_KINDS.includes(kind)) { res.writeHead(404); return res.end(); }
  const r = rulesNow();
  if (r.edition === '2024' && !known) return deny();
  if (kind === 'entries' && !(seat && seat.isGM)) return deny();
  const body = Buffer.from(JSON.stringify(r[kind] || []));
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  if (/\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    zlib.gzip(body, (err, gz) => {
      if (err) { res.writeHead(200, headers); return res.end(body); }
      res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip' });
      res.end(gz);
    });
  } else { res.writeHead(200, headers); res.end(body); }
}

const server = http.createServer((req, res) => {
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); }
  catch { res.writeHead(400); return res.end(); }

  if (req.method === 'GET' && pathname === '/api/login') return handleLogin(req, res);
  if (req.method === 'POST' && pathname === '/api/profile') return handleNewProfile(req, res);
  if (req.method === 'POST' && pathname === '/api/gm-check') return handleGmCheck(req, res);
  if (req.method === 'POST' && pathname === '/upload') return handleUpload(req, res);
  if (req.method === 'POST' && pathname === '/character-json') return handleCharacterJson(req, res);
  if (req.method === 'POST' && pathname === '/library-import') return handleLibraryImport(req, res);
  if (req.method === 'GET' && /^\/rules\/[a-z]+\.json$/.test(pathname)) return handleRules(req, res, pathname.slice(7, -5));
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  if (pathname.startsWith('/uploads/')) return serveFile(res, UPLOAD_DIR, pathname.slice('/uploads/'.length), true, req);
  if (pathname === '/') pathname = '/index.html';
  // The token art lists exist only once scripts/index-tokens.js has run: until then, they're empty.
  if (TOKEN_LISTS[pathname] && !fs.existsSync(path.join(PUBLIC_DIR, pathname))) {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end(TOKEN_LISTS[pathname]);
  }
  serveFile(res, PUBLIC_DIR, pathname.slice(1), false, req);
});

const TOKEN_LISTS = { '/srd/token-map.json': '{}', '/tokens/index.json': '{"creatures":{},"heroes":[]}' };

function serveFile(res, baseDir, rel, immutable, req) {
  const file = path.resolve(baseDir, rel);
  if (!file.startsWith(baseDir + path.sep)) { res.writeHead(404); return res.end('Not found'); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    const headers = {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      'Accept-Ranges': 'bytes',
    };
    // Byte ranges let music start part-way through (everyone hears the same moment of the track).
    const range = req && /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
    if (range && (range[1] || range[2])) {
      let start = range[1] ? Number(range[1]) : Math.max(0, st.size - Number(range[2]));
      let end = range[1] && range[2] ? Number(range[2]) : st.size - 1;
      end = Math.min(end, st.size - 1);
      if (start > end || start >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
      if (req.method === 'HEAD') return res.end();
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...headers, 'Content-Length': st.size });
    if (req && req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

function handleUpload(req, res) {
  const reply = (code, body) => {
    if (res.headersSent) return;
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const token = req.headers['x-upload-token'];
  const allowed = token && [...clients].some(c => c.id && c.uploadToken === token);
  if (!allowed) return reply(403, { error: 'Join the table before uploading.' });

  const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const isGM = [...clients].some(c => c.id && c.uploadToken === token && c.isGM);
  const audio = AUDIO_TYPES[type];
  if (audio && !isGM) return reply(403, { error: 'Only the GM can add music.' });
  const ext = UPLOAD_TYPES[type] || audio;
  if (!ext) return reply(415, { error: 'Only PNG, JPG, WEBP or GIF images (or MP3, OGG, WAV or M4A music) can be uploaded.' });
  const limit = audio ? MAX_AUDIO_BYTES : MAX_UPLOAD_BYTES;

  const chunks = [];
  let size = 0;
  let tooBig = false;
  req.on('data', chunk => {
    if (tooBig) return;
    size += chunk.length;
    if (size > limit) {
      tooBig = true;
      reply(413, { error: audio ? 'That music file is too large (max 80 MB).' : 'That image is too large (max 25 MB).' });
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });
  req.on('end', () => {
    if (tooBig) return;
    const buf = Buffer.concat(chunks);
    if (!buf.length) return reply(400, { error: 'The file was empty.' });
    const name = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 24) + ext;
    fs.writeFile(path.join(UPLOAD_DIR, name), buf, err => {
      if (err) return reply(500, { error: 'Could not save the image.' });
      reply(200, { url: '/uploads/' + name });
    });
  });
}

// Fallback when D&D Beyond refuses the server: the player pastes the character JSON themselves.
function handleCharacterJson(req, res) {
  const reply = (code, body) => {
    if (res.headersSent) return;
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const token = req.headers['x-upload-token'];
  const client = token && [...clients].find(c => c.id && c.uploadToken === token);
  if (!client) return reply(403, { error: 'Join the table first.' });
  if (!client.isGM) return reply(403, { error: 'Only the GM can bring heroes to the table.' });
  const chunks = [];
  let size = 0;
  let tooBig = false;
  req.on('data', chunk => {
    if (tooBig) return;
    size += chunk.length;
    if (size > 12 * 1024 * 1024) { tooBig = true; reply(413, { error: 'That is too much text for one character.' }); req.destroy(); return; }
    chunks.push(chunk);
  });
  req.on('end', () => {
    if (tooBig) return;
    let json;
    try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return reply(400, { error: "That isn't valid JSON. Copy the whole page, from the first { to the last }." }); }
    const q = new URL(req.url, 'http://localhost').searchParams;
    importCharacter(client, json && json.data ? json.data : json, { x: q.get('x'), y: q.get('y') })
      .then(ch => reply(200, { id: ch.id, name: ch.name }))
      .catch(e => reply(400, { error: e.message }));
  });
}

// ---------- D&D Beyond ----------

async function fetchLimited(url, { limit, accept, timeout = 20000 }) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0 (self-hosted tabletop)', Accept: accept },
    });
    const chunks = [];
    let total = 0;
    for await (const chunk of res.body) {
      total += chunk.length;
      if (total > limit) throw new Error('The response was too large.');
      chunks.push(chunk);
    }
    return { status: res.status, type: res.headers.get('content-type') || '', body: Buffer.concat(chunks) };
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('D&D Beyond took too long to answer. Try again in a moment.');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchDdbCharacter(id) {
  let r;
  try {
    r = await fetchLimited(`https://character-service.dndbeyond.com/character/v5/character/${id}`, { limit: 12 * 1024 * 1024, accept: 'application/json' });
  } catch (e) {
    throw new Error(e.message.startsWith('D&D Beyond') ? e.message : "Couldn't reach D&D Beyond. Check the internet connection, or paste the character JSON instead.");
  }
  let json = null;
  try { json = JSON.parse(r.body.toString('utf8')); } catch { /* not json */ }
  if (r.status === 403 || r.status === 401) {
    throw new Error('That character is private. In D&D Beyond open the character, then Manage → Character Settings → Character Privacy → Public, and try again.');
  }
  if (r.status === 404 || (json && json.success === false)) throw new Error("D&D Beyond couldn't find that character. Check the link.");
  if (r.status !== 200 || !json || !json.data) throw new Error(`D&D Beyond answered with an error (${r.status}). Try again, or paste the character JSON instead.`);
  return json.data;
}

// Saves the character's portrait into uploads so it works as a token picture.
async function fetchAvatar(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'https:' || !(u.hostname === 'dndbeyond.com' || u.hostname.endsWith('.dndbeyond.com'))) return null;
  u.search = '?width=256&height=256&fit=crop&quality=95';
  const r = await fetchLimited(u.toString(), { limit: 5 * 1024 * 1024, accept: 'image/png,image/jpeg,image/webp' });
  const ext = UPLOAD_TYPES[r.type.split(';')[0].trim().toLowerCase()];
  if (r.status !== 200 || !ext || !r.body.length) return null;
  const name = crypto.createHash('sha256').update(r.body).digest('hex').slice(0, 24) + ext;
  await fs.promises.writeFile(path.join(UPLOAD_DIR, name), r.body);
  return '/uploads/' + name;
}

const canEditCharacter = (c, ch) => c.isGM || (!!ch.owner && ch.owner === c.id);

async function importCharacter(c, data, opts = {}) {
  const sheet = parseCharacter(data);
  let ch = sheet.ddbId ? Object.values(state.characters).find(x => x.ddbId === sheet.ddbId) : null;
  if (ch && !canEditCharacter(c, ch)) throw new Error('Someone else already brought this character to the table.');
  const image = await fetchAvatar(sheet.avatarUrl).catch(() => null);
  const isNew = !ch;
  if (isNew) {
    ch = { id: newId(), owner: c.isGM ? validOwner(opts.owner) : c.id, tokenId: null };
    state.characters[ch.id] = ch;
  }
  // Edits and bonuses made at the table survive a refresh.
  const custom = ch.custom || {};
  if (Array.isArray(custom.classes) && custom.classes.length) {
    const tableLevel = custom.classes.reduce((s, k) => s + (Number(k.level) || 0), 0);
    if (sheet.level >= tableLevel) { delete custom.classes; delete custom.hpMax; } // D&D Beyond has caught up
  }
  const slotUsed = ch.slotUsed || Object.fromEntries([
    ...sheet.slots.map(s => [s.level, s.used || 0]),
    ...(sheet.pact ? [['pact', sheet.pact.used || 0]] : []),
  ]);
  const resourceUsed = ch.resourceUsed || Object.fromEntries((sheet.resources || []).filter(r => r.used).map(r => [`ddb:${r.name}`, r.used]));
  const keep = { id: ch.id, owner: ch.owner, tokenId: ch.tokenId, image: image || ch.image || null, importedAt: Date.now(), custom, slotUsed, resourceUsed };
  for (const k of Object.keys(ch)) delete ch[k];
  Object.assign(ch, sheet, keep);

  placeOrSyncToken(ch, opts);
  systemLog(isNew ? `${ch.name} joins the party.` : `${ch.name} was refreshed from D&D Beyond.`);
  broadcastCharacters();
  changed();
  return ch;
}

// The token carries hit points during play: keep the damage it has taken when the maximum changes.
function placeOrSyncToken(ch, opts = {}) {
  const eff = SheetCalc.calc(ch);
  const name = (ch.custom && ch.custom.name) || ch.name;
  // D&D Beyond may report damage already taken; a hero made here starts at full health.
  const startHp = !ch.native && ch.hp && ch.hp.max ? Math.min(eff.hpMax, ch.hp.cur) : eff.hpMax;
  const startTemp = (!ch.native && ch.hp && ch.hp.temp) || 0;
  let t = ch.tokenId && state.tokens[ch.tokenId];
  if (t) {
    const old = t.hp;
    // In a druid's form, the token shows the form ("Mira (Bear Form)") and its AC.
    t.name = t.shape ? `${name} (${t.shape.name})` : name;
    t.ac = t.shape ? t.shape.ac : eff.ac;
    if (ch.image) t.image = ch.image;
    t.owner = ch.owner;
    t.hp = old && old.max
      ? { max: eff.hpMax, cur: old.cur >= old.max ? eff.hpMax : Math.min(old.cur, eff.hpMax), temp: old.temp || 0 }
      : { max: eff.hpMax, cur: startHp, temp: startTemp };
  } else if (opts.place !== false) {
    t = {
      id: newId(), name, color: hexColor(opts.color, '#2e5e8a'), size: 1, image: ch.image || null,
      x: num(opts.x, -100000, 100000, 0), y: num(opts.y, -100000, 100000, 0),
      owner: ch.owner, hidden: false,
      hp: { max: eff.hpMax, cur: startHp, temp: startTemp },
      ac: eff.ac, conditions: [], exhaustion: 0, monster: null,
    };
    state.tokens[t.id] = t;
    ch.tokenId = t.id;
  }
}

// ---------- spells for heroes ----------
// Spells of the rules this campaign plays by (2014 SRD, or the 2024 books).
const srdSpell = name => rulesNow().spells.find(s => s.name.toLowerCase() === String(name || '').toLowerCase());
// Spells arrive as { srd: 'Fireball' }, { entry: '<library id>' } or { custom: { name, level, ... } }.
function spellFromRef(ref, allowLibrary) {
  if (!ref || typeof ref !== 'object') return null;
  if (typeof ref.srd === 'string') {
    const s = srdSpell(ref.srd);
    return s && cleanItem('spells', { ...s, source: s.source || 'SRD' });
  }
  if (typeof ref.entry === 'string') {
    if (!allowLibrary) return null;
    const e = library.entries[ref.entry];
    if (!e || e.kind !== 'spell') return null;
    return cleanItem('spells', { ...(e.meta || {}), name: e.name, source: e.source || 'Library', desc: e.text });
  }
  if (ref.custom && typeof ref.custom === 'object' && str(ref.custom.name, 60)) return cleanItem('spells', ref.custom);
  return null;
}
function learnSpells(custom, refs, source, allowLibrary) {
  const out = [];
  custom.spells = custom.spells || [];
  for (const ref of (Array.isArray(refs) ? refs : []).slice(0, 20)) {
    const sp = spellFromRef(ref, allowLibrary);
    if (!sp) continue;
    if (custom.spells.length >= 150) break;
    if (custom.spells.some(x => x.name.toLowerCase() === sp.name.toLowerCase())) continue; // already known
    const item = { id: 'c-' + newId(), ...sp, prepared: true, learnedAt: source || '' };
    custom.spells.push(item);
    out.push(item);
  }
  return out;
}
// key: a spell added here (its id) or one from D&D Beyond ("ddb:Name"). Returns what to put back on undo.
function forgetSpell(custom, ch, key) {
  if (typeof key !== 'string') return null;
  if (key.startsWith('ddb:')) {
    const name = key.slice(4);
    if (!(ch.spells || []).some(s => s.name === name)) return null;
    custom.hiddenSpells = [...new Set([...(custom.hiddenSpells || []), name])];
    return { hidden: name, name };
  }
  const s = (custom.spells || []).find(x => x.id === key);
  if (!s) return null;
  custom.spells = custom.spells.filter(x => x.id !== key);
  return { spell: s, name: s.name };
}
function restoreSpell(custom, gone) {
  if (gone.hidden) custom.hiddenSpells = (custom.hiddenSpells || []).filter(n => n !== gone.hidden);
  else if (gone.spell) (custom.spells = custom.spells || []).push(gone.spell);
}

// ---------- features that ask for a choice ----------
// fe: an SRD feature { n, d, choice? }. Adds the right feature cards for the picks (or the plain feature when
// nothing was picked) and returns the new feature ids. undo collects skill proficiencies to put back.
function applyChoiceFeature(custom, fe, rawPicks, source, undo) {
  custom.features = custom.features || [];
  const ids = [];
  const add = (name, text) => {
    const id = 'c-' + newId();
    custom.features.push({ id, name: str(name, 80), source, text: str(text, 6000) });
    ids.push(id);
  };
  const c = fe.choice;
  const picks = c ? [...new Set((Array.isArray(rawPicks) ? rawPicks : []).map(p => str(p, 80)))].filter(p => c.options.some(o => o.n === p)).slice(0, c.choose) : [];
  if (!c || !picks.length) { add(fe.n, fe.d); return ids; }
  if (c.kind === 'feature') { for (const p of picks) add(p, c.options.find(o => o.n === p).d); return ids; }
  if (c.kind === 'expertise') {
    // Expertise doubles the proficiency bonus: skill proficiency 2.
    custom.skillProf = custom.skillProf || {};
    for (const p of picks) {
      const sk = SheetCalc.SKILLS.find(s => s[1] === p);
      if (!sk) continue;
      if (undo && !(sk[0] in undo)) undo[sk[0]] = custom.skillProf[sk[0]] != null ? custom.skillProf[sk[0]] : null;
      custom.skillProf[sk[0]] = 2;
    }
    add(fe.n, `${fe.d}\n\nYour expertise: ${picks.join(', ')}.`);
    return ids;
  }
  add(fe.n, `${fe.d}\n\nYour choice: ${picks.join(', ')}.`);
  return ids;
}
const pickedFor = (choices, name) => {
  const entry = (Array.isArray(choices) ? choices : []).find(x => x && x.feature === name);
  return entry && Array.isArray(entry.picks) ? entry.picks : [];
};
// How many Eldritch Invocations a warlock of this level knows, and the ones a hero has.
const invocationsKnown = (srd, lv) => (srd && srd.progression && srd.progression[lv] ? srd.progression[lv].invocations || 0 : 0);
const heroInvocations = custom => (custom.features || []).filter(f => /^Eldritch Invocation: /.test(f.name));

// A hero's player also owns its token and its place in the turn order.
function syncOwnerEverywhere(ch) {
  const t = ch.tokenId && state.tokens[ch.tokenId];
  if (t) t.owner = ch.owner;
  for (const e of state.initiative.entries) if (t && e.tokenId === t.id) e.owner = ch.owner;
}

// ---------- characters made at the table ----------

const srdClass = name => rulesNow().classes.find(k => k.name.toLowerCase() === String(name || '').toLowerCase());
// The features a class's subclass gives at a level (none when the subclass isn't in these rules).
const subFeatures = (srd, sub, lv) => { const s = subclassOf(srd, sub); return s ? s.levels[lv] || [] : []; };
// 2024 origins on a new hero: the species' traits, and the background's feat, skills and ability increases
// (+2 and +1, or +1 to all three of the background's abilities, never above 20).
const sameName = (a, b) => String(a || '').toLowerCase().replace(/[^a-z0-9]/g, '') === String(b || '').toLowerCase().replace(/[^a-z0-9]/g, '');
// Level 1: class (with its level 1 features and the choices made), scores, species, background, skills,
// equipment and the first spells. Used by hero creation and by the character builder.
function buildHero(ch, m) {
  const scores = {};
  if (m.scores && typeof m.scores === 'object') for (const a of ABILS) scores[a] = Math.round(num(m.scores[a], 1, 30, 10));
  const srd = srdClass(m.className);
  const klass = srd
    ? { name: srd.name, level: 1, hitDie: srd.hitDie, caster: srd.caster, ability: srd.castAbility, sub: '' }
    : { name: str(m.className, 40) || 'Adventurer', level: 1, hitDie: [6, 8, 10, 12].includes(Number(m.hitDie)) ? Number(m.hitDie) : 8, caster: CASTERS.includes(m.caster) ? m.caster : 'none', ability: ABILS.includes(m.ability) ? m.ability : '', sub: '' };
  // Clerics, Sorcerers and Warlocks (2014) choose their subclass at level 1.
  if (srd && srd.subclassLevel === 1 && str(m.sub, 60)) klass.sub = str(m.sub, 60);
  ch.custom = {
    classes: [klass], scores, race: str(m.race, 60), background: str(m.background, 60),
    hpMax: 1, ac: 10,
    saveProf: Object.fromEntries((srd ? srd.saves : []).map(a => [a, 1])),
    features: [],
    adjustments: [], attacks: [], spells: [], inventory: [],
  };
  // Level-1 features, with the choices made (Fighting Style, Expertise, Weapon Mastery…).
  if (srd) {
    const feats = [...(srd.levels[1] || [])];
    feats.push(...subFeatures(srd, klass.sub, 1));
    for (const fe of feats) applyChoiceFeature(ch.custom, fe, pickedFor(m.choices, fe.n), `${srd.name} 1`, null);
  }
  const origin = applyOrigin(ch, m, srd) || {};
  // The first spells (cantrips and level 1 spells picked in the builder).
  if (Array.isArray(m.spells) && m.spells.length) {
    const got = learnSpells(ch.custom, m.spells, srd ? `${srd.name} 1` : 'Level 1', false);
    // A wizard's spellbook holds six, but only some are prepared at once (the first ones picked).
    const prepN = srd && srd.prep === 'spellbook' && srd.progression && srd.progression[1] ? srd.progression[1].prepared : 0;
    if (prepN) got.filter(s => Number(s.level) > 0).forEach((s, i) => { if (i >= prepN) s.prepared = false; });
  }
  // The background may have raised CON or DEX: hit points and AC follow (armour from the starting gear wins).
  ch.custom.hpMax = Math.max(1, klass.hitDie + SheetCalc.abilityMod(ch.custom.scores.CON || 10));
  if (!origin.armored) ch.custom.ac = 10 + SheetCalc.abilityMod(ch.custom.scores.DEX || 10);
}
function applyOrigin(ch, m, srd) {
  const custom = ch.custom;
  const R = rulesNow();
  if (R.edition !== '2024') return;
  const picks = m.picks && typeof m.picks === 'object' ? m.picks : {};
  const pick = key => str(picks[key], 80);
  const card = (name, source, text) => custom.features.push({ id: 'c-' + newId(), name: str(name, 80), source: str(source, 40), text: str(text, 6000) });
  const prof = name => { const sk = SheetCalc.SKILLS.find(x => sameName(x[1], name)); if (sk) { custom.skillProf = custom.skillProf || {}; custom.skillProf[sk[0]] = Math.max(1, Number(custom.skillProf[sk[0]]) || 0); } };
  // The Skilled feat: three skills of your choice.
  const skilled = list => { for (const n of [...new Set((Array.isArray(list) ? list : []).map(x => str(x, 40)))].slice(0, 3)) prof(n); };

  // Species: its traits, with the options chosen for the ones that ask (Draconic Ancestry, Elven Lineage...).
  const sp = R.species.find(s => sameName(s.name, m.race));
  if (sp) {
    custom.race = sp.name;
    const specs = Origins.SPECIES_PICKS[sp.name] || [];
    const siblingNames = new Set(specs.filter(x => x.siblings).flatMap(x => x.options));
    for (const t of sp.traits || []) {
      if (siblingNames.has(t.n)) continue; // the lineage traits not chosen stay off the sheet
      const spec = specs.find(x => x.trait === t.n);
      const chosen = spec && pick(spec.trait);
      if (spec && spec.skill) {
        const sk = SheetCalc.SKILLS.find(x => sameName(x[1], chosen));
        if (sk) { custom.skillProf = custom.skillProf || {}; custom.skillProf[sk[0]] = Math.max(1, Number(custom.skillProf[sk[0]]) || 0); }
        card(sk ? `${t.n}: ${sk[1]}` : t.n, sp.name, t.d);
      } else if (spec && spec.feat) {
        const ft = R.feats.find(f => f.category === spec.feat && sameName(f.name, chosen));
        card(t.n, sp.name, t.d);
        if (ft) { card(ft.name, 'Feat', ft.text); learnFeatSpells(custom, ft.name, picks.versatileList, m.versatileSpells); if (ft.name === 'Skilled') skilled(m.versatileSkilled); }
      } else if (spec && chosen && spec.options.includes(chosen)) {
        let text = t.d;
        if (spec.siblings) { const own = sp.traits.find(x => x.n === chosen); if (own) text = `${own.d}\n\n${t.d}`; }
        if (spec.named) { const m2 = new RegExp(`${chosen.replace(/[^A-Za-z]+/g, '[^A-Za-z]*')}\\.\\s*([^]*?)(?=\\s[A-Z][a-z]+'s [A-Z][a-z]+\\.|$)`).exec(t.d); if (m2) text = m2[1].trim(); }
        card(`${t.n}: ${chosen}`, sp.name, text);
        // The lineage's spells (level 1 now, levels 3 and 5 when the hero gets there).
        if (Origins.LINEAGE_SPELLS[chosen]) { custom.lineage = chosen; lineageSpells(custom, chosen, 1); }
      } else {
        card(t.n, sp.name, t.d);
        // "You know the Thaumaturgy cantrip" (Otherworldly Presence, Light Bearer...).
        const kn = /You know the ([A-Z][A-Za-z' ]+?) cantrip/.exec(t.d);
        if (kn && !specs.length) learnSpells(custom, [{ srd: kn[1] }], sp.name, false);
        else if (kn && !specs.some(x => x.trait === t.n)) learnSpells(custom, [{ srd: kn[1] }], sp.name, false);
      }
    }
    if (sp.speed && sp.speed !== 30) custom.speed = `${sp.speed} ft.`;
    if (/\bor Small\b/i.test(sp.size || '') && pick('Size') === 'Small') card('Size: Small', sp.name, `You chose to be Small (${sp.size}).`);
  }
  // The class's level 1 skills ("choose 2 of ...").
  if (srd && srd.skills) {
    const wanted = [...new Set((Array.isArray(m.classSkills) ? m.classSkills : []).map(x => str(x, 40)))].filter(x => srd.skills.options.includes(x)).slice(0, srd.skills.choose);
    for (const n of wanted) prof(n);
  }
  // Armour, weapon and tool training on the sheet's proficiencies.
  const tools = [];
  if (srd && srd.training) {
    const tr = srd.training;
    if (tr.tool) tools.push(tr.tool);
    if (tr.tools) { const ok = Origins.toolOptions(tr.tools.of) || []; tools.push(...[...new Set((Array.isArray(m.toolPicks) ? m.toolPicks : []).map(x => str(x, 40)))].filter(x => ok.includes(x)).slice(0, tr.tools.n)); }
    custom.proficiencies = [tr.armor && `Armor: ${tr.armor}`, tr.weapons && `Weapons: ${tr.weapons}`].filter(Boolean).join('. ');
  }

  // Background: its feat (with the feat's spells), skills, ability increases and equipment.
  const bg = R.backgrounds.find(b => sameName(b.name, m.background));
  if (bg) {
    custom.background = bg.name;
    card(`Background: ${bg.name}`, 'Background', bg.text);
    custom.skillProf = custom.skillProf || {};
    for (const s of bg.skills || []) { const sk = SheetCalc.SKILLS.find(x => sameName(x[1], s)); if (sk) custom.skillProf[sk[0]] = Math.max(1, Number(custom.skillProf[sk[0]]) || 0); }
    // The background's Origin feat ("Magic Initiate (Cleric)" is the Magic Initiate feat, Cleric list).
    const parts = Origins.featParts(bg.feat);
    const ft = R.feats.find(f => sameName(f.name, parts.feat));
    if (ft) { card(bg.feat, 'Feat', ft.text); learnFeatSpells(custom, ft.name, parts.list, m.featSpells); if (ft.name === 'Skilled') skilled(m.skilledPicks); }
    // The background's tool: named, or picked ("one kind of Gaming Set").
    const bgOpts = Origins.toolOptions(bg.tools);
    if (bgOpts) { const t2 = str(m.bgTool, 40); if (bgOpts.includes(t2)) tools.push(t2); } else if (bg.tools) tools.push(bg.tools);
    const inc = m.bgInc && typeof m.bgInc === 'object' ? m.bgInc : {};
    const ups = Object.entries(inc).map(([ab, v]) => [ab, Math.round(Number(v) || 0)]).filter(([ab, v]) => (bg.abilities || []).includes(ab) && v > 0);
    const total = ups.reduce((s, [, v]) => s + v, 0);
    if (total === 3 && ups.every(([, v]) => v <= 2) && (ups.length === 3 || ups.length === 2)) {
      custom.scores = custom.scores || {};
      for (const [ab, v] of ups) custom.scores[ab] = Math.min(20, (Number(custom.scores[ab]) || 10) + v);
    }
  }

  // Starting equipment: the class's and the background's option A (gear) or B (gold).
  const eq = m.equipment && typeof m.equipment === 'object' ? m.equipment : null;
  // A background from an older book (not one of the 2024 ones): +2 to one score and +1 to another, or +1 to
  // three (none above 20), and an Origin feat of your choice, since such backgrounds give neither.
  if (!bg && str(m.background, 60)) {
    custom.background = str(m.background, 60);
    const inc = m.bgInc && typeof m.bgInc === 'object' ? m.bgInc : {};
    const ups = Object.entries(inc).map(([ab, v]) => [ab, Math.round(Number(v) || 0)]).filter(([ab, v]) => ABILS.includes(ab) && v > 0);
    const total = ups.reduce((s, [, v]) => s + v, 0);
    if (total === 3 && ups.every(([, v]) => v <= 2) && (ups.length === 3 || ups.length === 2)) {
      custom.scores = custom.scores || {};
      for (const [ab, v] of ups) custom.scores[ab] = Math.min(20, (Number(custom.scores[ab]) || 10) + v);
    }
    const parts = Origins.featParts(str(m.originFeat, 80));
    const ft = parts.feat && R.feats.find(f => f.category === 'Origin' && sameName(f.name, parts.feat));
    if (ft) {
      card(str(m.originFeat, 80), 'Feat', ft.text);
      learnFeatSpells(custom, ft.name, parts.list || str(m.originFeatList, 20), m.featSpells);
      if (ft.name === 'Skilled') skilled(m.skilledPicks);
    }
  }
  if (tools.length) custom.proficiencies = [custom.proficiencies, `Tools: ${[...new Set(tools)].join(', ')}`].filter(Boolean).join('. ');
  let armored = false;
  if (eq) {
    if (srd && srd.equipment) armored = giveStartingGear(ch, srd.equipment, eq.class, srd.name, m.gearPicks) || armored;
    if (bg && bg.equipment) armored = giveStartingGear(ch, bg.equipment, eq.background, bg.name, m.gearPicks) || armored;
  }
  return { armored };
}
// The spells a feat grants (Magic Initiate's two cantrips and level 1 spell from one list).
// A lineage's spells for a character level (1, 3 or 5): always prepared, from the species. A spell that
// isn't in the rules read so far goes on by name, to look up.
function lineageSpells(custom, lineage, level) {
  const names = ((Origins.LINEAGE_SPELLS[lineage] || {})[level]) || [];
  if (!names.length) return [];
  const R = rulesNow();
  const known = names.filter(n => R.spells.some(s => sameName(s.name, n)));
  const got = learnSpells(custom, known.map(n => ({ srd: n })), lineage, false);
  for (const n of names.filter(x => !known.includes(x))) {
    if ((custom.spells || []).some(s => sameName(s.name, n))) continue;
    const item = { id: 'c-' + newId(), ...cleanItem('spells', { name: n, level: level === 1 ? 0 : level === 3 ? 1 : 2, source: lineage, desc: `From your ${lineage} lineage. It isn't in your books: look it up and add its details.` }), prepared: true, learnedAt: lineage };
    (custom.spells = custom.spells || []).push(item);
    got.push(item);
  }
  for (const s of got) s.always = true;
  return got;
}
function learnFeatSpells(custom, featName, list, wanted) {
  const spec = Origins.FEAT_SPELLS[featName];
  if (!spec) return [];
  const R = rulesNow();
  const listOk = spec.lists ? (spec.lists.includes(list) ? list : '') : '';
  if (spec.lists && !listOk) return [];
  const picked = (Array.isArray(wanted) ? wanted : []).map(n => R.spells.find(s => sameName(s.name, n))).filter(Boolean);
  const ok = Origins.featSpellsOk(featName, listOk, picked);
  const names = [...(spec.fixed || []), ...ok.map(s => s.name)];
  const got = learnSpells(custom, names.map(n => ({ srd: n })), `Feat: ${featName}`, false);
  for (const s of got) s.feat = featName;
  return got;
}
// "(A) Greataxe, 4 Handaxes, Explorer's Pack, and 15 GP": into the pack, weapons as attacks, armour worn.
function giveStartingGear(ch, text, which, from, gearPicks) {
  const opts = Origins.equipmentOptions(text);
  const list = opts[which] || null;
  if (!list) return;
  const R = rulesNow();
  const custom = ch.custom;
  const findItem = name => {
    const n = String(name).toLowerCase();
    const tries = [n, n.replace(/ies$/, 'y'), n.replace(/es$/, ''), n.replace(/s$/, ''), n.replace(/\s*\(.*\)$/, '')];
    for (const t of tries) { const it = R.items.find(i => i.name.toLowerCase() === t); if (it) return it; }
    return null;
  };
  ch.coins = ch.coins || { pp: 0, gp: 0, ep: 0, sp: 0, cp: 0 };
  let armor = null, shield = false;
  for (const x of list) {
    if (x.coin) { ch.coins[x.coin] = (Number(ch.coins[x.coin]) || 0) + x.qty; continue; }
    // "Musical Instrument of your choice", "Artisan's Tools": the one picked on the form.
    const choices = Origins.toolOptions(x.name);
    if (choices && (/of your choice|\bor\b/i.test(x.name) || !findItem(x.name))) {
      const p = gearPicks && typeof gearPicks === 'object' ? str(gearPicks[x.name], 40) : '';
      if (choices.includes(p)) x.name = p;
    }
    const it = findItem(x.name);
    // A pack goes in as what it holds.
    const inside = it && /Pack$/i.test(it.name) ? Origins.packContents(it.desc) : null;
    if (inside) {
      for (const y of inside) custom.inventory.push({ id: 'c-' + newId(), ...cleanItem('inventory', { name: y.name, qty: y.qty * (x.qty || 1), detail: '', source: it.name }) });
      continue;
    }
    const isWeapon = it && it.kind === 'Weapon' && it.dice;
    const isArmor = it && it.kind === 'Armor' && it.ac;
    custom.inventory.push({ id: 'c-' + newId(), ...cleanItem('inventory', { name: x.name, qty: x.qty, equipped: !!(isWeapon || isArmor), detail: it ? [it.dice && `${it.dice} ${String(it.dmgType || '').toLowerCase()}`, (it.props || []).join(', '), it.mastery && `Mastery: ${it.mastery}`, it.ac && `AC ${it.ac.base}`].filter(Boolean).join(' · ') : '', source: `${from} (starting)` }) });
    if (isWeapon && !custom.attacks.some(a => a.name === it.name)) {
      const props = it.props || [];
      custom.attacks.push({ id: 'c-' + newId(), ...cleanItem('attacks', {
        name: it.name, dice: it.dice === '1' ? '1d1' : it.dice, type: it.dmgType || '', prof: true, magic: 0,
        ability: props.includes('Finesse') ? 'best' : it.ranged ? 'DEX' : 'STR',
        range: it.range || '', props: [...props.map(p => (p === 'Versatile' && it.versatile ? `Versatile (${it.versatile})` : p)), ...(it.mastery ? [`Mastery: ${it.mastery}`] : [])].join(', '),
      }) });
    }
    if (isArmor) { if (/shield/i.test(it.name)) shield = true; else armor = it; }
  }
  // Armour class from what's worn: base, plus DEX (capped for medium armour), plus a shield.
  const dex = SheetCalc.abilityMod(Number(custom.scores.DEX) || 10);
  if (armor) custom.ac = armor.ac.base + (armor.ac.dex ? (armor.ac.max != null ? Math.min(dex, armor.ac.max) : dex) : 0);
  if (shield) custom.ac = (armor ? custom.ac : 10 + dex) + 2;
  return !!(armor || shield);
}
// "This feature replaces the Lay On Hands feature": the old card goes (and comes back on undo).
function replaceOld(custom, fe, className, logEntry) {
  if (!fe.replaces) return;
  const want = new Set([fe.replaces, fe.replaces.replace(new RegExp(`^${className}'s\\s+`, 'i'), '')].map(s => s.toLowerCase()));
  const gone = (custom.features || []).filter(f => want.has(String(f.name).toLowerCase()) && new RegExp(`^${className} \\d+$`).test(f.source || ''));
  if (!gone.length) return;
  custom.features = custom.features.filter(f => !gone.includes(f));
  if (logEntry) (logEntry.forgotFeatures = logEntry.forgotFeatures || []).push(...gone);
}
const ABILS = SheetCalc.ABILITIES;
const SKILL_IDS = SheetCalc.SKILLS.map(s => s[0]);
const TARGET_IDS = new Set(SheetCalc.TARGETS.map(t => t[0]));
const CASTERS = ['none', 'full', 'half', 'half24', 'third', 'pact'];

function blankSheet(name) {
  return {
    ddbId: 0, native: true, name, race: '', classes: [], level: 1, background: '', alignment: '',
    avatarUrl: '', readonlyUrl: '', inspiration: false, pb: 2,
    abilities: ABILS.map(a => ({ ability: a, score: 10, mod: 0 })),
    saves: ABILS.map(a => ({ ability: a, prof: false, mod: 0 })),
    skills: SheetCalc.SKILLS.map(([id, nm, i]) => ({ id, name: nm, ability: ABILS[i], prof: 0, mod: 0 })),
    passivePerception: 10, initiative: 0, hp: { max: 1, cur: 1, temp: 0 }, ac: 10, speed: '30 ft.',
    senses: '', languages: '', proficiencies: '', attacks: [], spellcasting: [], slots: [], pact: null,
    spells: [], features: [], inventory: [], coins: { pp: 0, gp: 0, ep: 0, sp: 0, cp: 0 },
  };
}

function cleanClasses(list) {
  if (list === null) return null;
  if (!Array.isArray(list)) return undefined;
  const out = list.slice(0, 6).map(k => ({
    name: str(k && k.name, 40) || 'Adventurer',
    level: Math.round(num(k && k.level, 1, 20, 1)),
    hitDie: [6, 8, 10, 12].includes(Number(k && k.hitDie)) ? Number(k.hitDie) : 8,
    caster: CASTERS.includes(k && k.caster) ? k.caster : 'none',
    ability: ABILS.includes(k && k.ability) ? k.ability : '',
    sub: str(k && k.sub, 60),
  }));
  let total = 0;
  for (const k of out) { k.level = Math.min(k.level, 20 - total); total += k.level; }
  return out.filter(k => k.level > 0);
}

// The classes as the table sees them, with hit die and casting filled in.
function tableClasses(ch) {
  const custom = ch.custom || {};
  if (Array.isArray(custom.classes) && custom.classes.length) return custom.classes.map(k => ({ ...k }));
  return (ch.classes || []).map(k => {
    const srd = srdClass(k.name);
    const sc = (ch.spellcasting || []).find(s => s.className === k.name);
    return {
      name: k.name, level: k.level, sub: k.sub || '',
      hitDie: srd ? srd.hitDie : 8,
      caster: srd ? srd.caster : sc ? 'full' : 'none',
      ability: sc ? sc.ability : srd ? srd.castAbility : '',
    };
  });
}

// Quick-action keys: "init:", "skill:stealth", "attack:Longsword", "spell:Fire Bolt", "res:cls:Fighter:Second Wind".
const QUICK_KEY = /^(init:|(check|save|skill|attack|spell|res|feat):.+)$/;
const EDIT_TEXT = { name: 60, race: 60, background: 60, alignment: 30, languages: 300, proficiencies: 600, senses: 200, notes: 10000, speed: 80 };

function cleanItem(list, it) {
  if (!it || typeof it !== 'object') return null;
  if (list === 'features') return { name: str(it.name, 80) || 'Feature', source: str(it.source, 40), text: str(it.text, 6000) };
  if (list === 'attacks') {
    const dice = String(it.dice || '').replace(/\s+/g, '');
    return {
      name: str(it.name, 60) || 'Attack',
      ability: ABILS.includes(it.ability) || it.ability === 'best' ? it.ability : 'STR',
      prof: it.prof !== false,
      magic: Math.round(num(it.magic, -10, 10, 0)),
      dmgBonus: Math.round(num(it.dmgBonus, -20, 20, 0)),
      dice: /^\d{1,2}d\d{1,3}([+-]\d{1,2}d\d{1,3})*$/.test(dice) ? dice : '1d4',
      type: str(it.type, 20), range: str(it.range, 40), props: str(it.props, 120),
    };
  }
  if (list === 'spells') {
    return {
      name: str(it.name, 60) || 'Spell', level: Math.round(num(it.level, 0, 9, 0)), school: str(it.school, 20), source: str(it.source, 40) || 'Homebrew',
      prepared: it.prepared !== false || !!it.always, always: !!it.always, ritual: !!it.ritual, concentration: !!it.concentration,
      time: str(it.time, 40), range: str(it.range, 60), components: str(it.components, 160), duration: str(it.duration, 60),
      save: ABILS.includes(it.save) ? it.save : '', attack: ['melee', 'ranged'].includes(it.attack) ? it.attack : '', desc: str(it.desc, 6000),
    };
  }
  if (list === 'resources') {
    return { name: str(it.name, 60) || 'Resource', max: Math.round(num(it.max, 1, 999, 1)), reset: ['short', 'long', 'other'].includes(it.reset) ? it.reset : 'long' };
  }
  if (list === 'inventory') {
    return {
      name: str(it.name, 80) || 'Item', qty: Math.round(num(it.qty, 1, 9999, 1)), equipped: !!it.equipped,
      detail: str(it.detail, 400), source: str(it.source, 60),
      // pounds for one of them (left out: looked up in the item list by name)
      ...(it.weight != null && it.weight !== '' && Number.isFinite(Number(it.weight)) ? { weight: num(it.weight, 0, 10000, 0) } : {}),
    };
  }
  return null;
}

function characterChanged(ch) {
  placeOrSyncToken(ch, { place: false });
  broadcastCharacters();
  changed();
}

// Older book readings named some invocations after their prerequisite line ("Prerequisite: Level 5 Warlock"),
// so several shared one name. Heroes who took one get its real name back, matched by its text.
function fixMisnamedInvocations() {
  const k = srdClass('Warlock');
  if (!k || !Array.isArray(k.invocations)) return false;
  let fixed = false;
  for (const ch of Object.values(state.characters)) {
    for (const f of (ch.custom && ch.custom.features) || []) {
      if (!/^Eldritch Invocation: Prerequisite:/.test(f.name)) continue;
      const body = String(f.text || '').replace(/^Prerequisite:[^\n]*\n/, '').trim().slice(0, 60);
      const inv = body && k.invocations.find(i => i.d.includes(body));
      if (inv) { f.name = `Eldritch Invocation: ${inv.n}`; f.text = inv.d; fixed = true; }
    }
  }
  return fixed;
}

// The GM sees every sheet; a player only ever receives the heroes assigned to them.
function charactersFor(c) {
  return Object.values(state.characters).filter(ch => c.isGM || (!!ch.owner && ch.owner === c.id));
}
function broadcastCharacters() {
  for (const c of clients) if (c.id) send(c, { type: 'characters', characters: charactersFor(c) });
}

// ---------- homebrew library (GM only) ----------

const SIZES = ['Tiny', 'Small', 'Medium', 'Large', 'Huge', 'Gargantuan'];
const CR_XP = { 0: 10, '1/8': 25, '1/4': 50, '1/2': 100, 1: 200, 2: 450, 3: 700, 4: 1100, 5: 1800, 6: 2300, 7: 2900, 8: 3900, 9: 5000, 10: 5900,
  11: 7200, 12: 8400, 13: 10000, 14: 11500, 15: 13000, 16: 15000, 17: 18000, 18: 20000, 19: 22000, 20: 25000, 21: 33000, 22: 41000,
  23: 50000, 24: 62000, 25: 75000, 26: 90000, 27: 105000, 28: 120000, 29: 135000, 30: 155000 };
const ENTRY_KINDS = ['spell', 'item', 'feat', 'rule', 'note', 'handout'];
const crValue = cr => (String(cr).includes('/') ? 1 / Number(String(cr).split('/')[1]) : Number(cr));

function cleanEntries(list) {
  return (Array.isArray(list) ? list : []).slice(0, 40)
    .map(a => ({ n: str(a && a.n, 80), d: str(a && a.d, 4000) }))
    .filter(a => a.n);
}

function cleanMonster(m, id) {
  const cr = has(CR_XP, String(m.cr)) ? String(m.cr) : '1';
  const hd = String(m.hd || '').replace(/\s+/g, '');
  return {
    id, homebrew: true,
    token: imageUrl(m.token),
    name: str(m.name, 60) || 'Unnamed creature',
    source: str(m.source, 60),
    size: SIZES.includes(m.size) ? m.size : 'Medium',
    type: str(m.type, 60) || 'monstrosity',
    align: str(m.align, 60),
    ac: Math.round(num(m.ac, 0, 50, 10)),
    acNote: str(m.acNote, 80),
    hp: Math.round(num(m.hp, 1, 9999, 10)),
    hd: /^\d{1,3}d\d{1,3}([+-]\d{1,4})?$/.test(hd) ? hd : '',
    speed: str(m.speed, 120) || '30 ft.',
    abil: Array.from({ length: 6 }, (_, i) => Math.round(num(Array.isArray(m.abil) ? m.abil[i] : 10, 1, 30, 10))),
    saves: str(m.saves, 200), skills: str(m.skills, 300),
    vuln: str(m.vuln, 300), resist: str(m.resist, 300), immune: str(m.immune, 300), condImmune: str(m.condImmune, 300),
    senses: str(m.senses, 300), languages: str(m.languages, 300) || '—',
    cr, crNum: crValue(cr), xp: CR_XP[cr], pb: Math.floor((Math.max(1, crValue(cr)) - 1) / 4) + 2,
    traits: cleanEntries(m.traits), actions: cleanEntries(m.actions),
    reactions: cleanEntries(m.reactions), legendary: cleanEntries(m.legendary),
  };
}

const RARITIES = ['Common', 'Uncommon', 'Rare', 'Very Rare', 'Legendary', 'Artifact', 'Varies'];
// Structured details for spells, items and feats, so they can be given to heroes and shown properly.
function cleanMeta(kind, m) {
  if (!m || typeof m !== 'object') return undefined;
  if (kind === 'spell') {
    return {
      level: Math.round(num(m.level, 0, 9, 0)), school: str(m.school, 20), time: str(m.time, 40), range: str(m.range, 60),
      components: str(m.components, 160), duration: str(m.duration, 60), concentration: !!m.concentration, ritual: !!m.ritual,
      attack: ['melee', 'ranged'].includes(m.attack) ? m.attack : '', save: ABILS.includes(m.save) ? m.save : '',
    };
  }
  if (kind === 'item') return { rarity: RARITIES.includes(m.rarity) ? m.rarity : '', attune: str(m.attune, 60), itemType: str(m.itemType, 60) };
  if (kind === 'feat') return { prereq: str(m.prereq, 120) };
  return undefined;
}

function cleanEntry(e, id) {
  const kind = ENTRY_KINDS.includes(e.kind) ? e.kind : 'note';
  const out = {
    id,
    kind,
    name: str(e.name, 80) || 'Untitled',
    source: str(e.source, 60),
    text: str(e.text, 8000),
  };
  const meta = cleanMeta(kind, e.meta);
  if (meta) out.meta = meta;
  return out;
}

// Bulk import from Codex → Import. GM only; arrives over HTTP because a big import outgrows a chat message.
// mode: 'replace' overwrites an entry with the same name (and kind), 'skip' leaves it, 'add' keeps both.
function handleLibraryImport(req, res) {
  const reply = (code, body) => {
    if (res.headersSent) return;
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const token = req.headers['x-upload-token'];
  const client = token && [...clients].find(c => c.id && c.uploadToken === token);
  if (!client || !client.isGM) return reply(403, { error: 'Only the GM can import into the library.' });
  const chunks = [];
  let size = 0;
  let tooBig = false;
  req.on('data', chunk => {
    if (tooBig) return;
    size += chunk.length;
    if (size > 20 * 1024 * 1024) { tooBig = true; reply(413, { error: 'That import is too big for one go. Split it into a few files.' }); req.destroy(); return; }
    chunks.push(chunk);
  });
  req.on('end', () => {
    if (tooBig) return;
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return reply(400, { error: 'The import could not be read.' }); }
    const mode = ['replace', 'skip', 'add'].includes(body.mode) ? body.mode : 'replace';
    const monsters = Array.isArray(body.monsters) ? body.monsters.slice(0, 2000) : [];
    const entries = Array.isArray(body.entries) ? body.entries.slice(0, 5000) : [];
    const result = { added: 0, replaced: 0, skipped: 0 };
    const key = s => String(s || '').trim().toLowerCase();
    for (const m of monsters) {
      if (!m || typeof m !== 'object') continue;
      const existing = Object.values(library.monsters).find(x => key(x.name) === key(m.name));
      if (existing && mode === 'skip') { result.skipped++; continue; }
      const id = existing && mode === 'replace' ? existing.id : 'hb-' + newId();
      library.monsters[id] = cleanMonster(m, id);
      result[existing && mode === 'replace' ? 'replaced' : 'added']++;
    }
    for (const e of entries) {
      if (!e || typeof e !== 'object') continue;
      const kind = ENTRY_KINDS.includes(e.kind) ? e.kind : 'note';
      const existing = Object.values(library.entries).find(x => x.kind === kind && key(x.name) === key(e.name));
      if (existing && mode === 'skip') { result.skipped++; continue; }
      const id = existing && mode === 'replace' ? existing.id : 'e-' + newId();
      library.entries[id] = cleanEntry(e, id);
      result[existing && mode === 'replace' ? 'replaced' : 'added']++;
    }
    saveLibrarySoon();
    broadcastLibrary();
    reply(200, result);
  });
}

// Rules and notes read from the books folder sit in the GM's library too, read-only.
const bookEntries = () => {
  const r = rulesNow();
  return r.edition === '2024' ? (r.entries || []).map((e, i) => ({ id: `book-${i}`, kind: e.kind, name: e.name, source: e.source, text: e.text, meta: e.meta, book: true })) : [];
};
const libEntry = id => library.entries[id] || (typeof id === 'string' && id.startsWith('book-') ? bookEntries().find(e => e.id === id) || null : null);
function libraryMessage() {
  return { type: 'library', monsters: Object.values(library.monsters), entries: [...Object.values(library.entries), ...bookEntries()] };
}
function broadcastLibrary() {
  const msg = libraryMessage();
  for (const c of clients) if (c.id && c.isGM) send(c, msg);
  broadcastChoices();
}
// When the GM allows it, players may pick the library's spells and feats while leveling up
// (like reading the GM's book at the table). Nothing else from the library is ever sent to them.
function choicesMessage() {
  const on = !!state.options.shareChoices;
  const pick = kind => (on ? Object.values(library.entries).filter(e => e.kind === kind).map(e => ({ id: e.id, name: e.name, source: e.source || '', text: e.text, meta: e.meta || {} })) : []);
  return { type: 'choices', spells: pick('spell'), feats: pick('feat') };
}
function broadcastChoices() {
  const msg = choicesMessage();
  for (const c of clients) if (c.id && !c.isGM) send(c, msg);
}

// ---------- WebSocket sync ----------

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 256 * 1024 });
const clients = new Set();

wss.on('connection', ws => {
  const client = { ws, id: null, isGM: false, name: '', color: '#888888', alive: true, lastPing: 0,
    uploadToken: crypto.randomBytes(16).toString('hex') };
  clients.add(client);
  ws.on('pong', () => { client.alive = true; });
  ws.on('message', data => {
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    if (!msg || typeof msg.type !== 'string' || !has(handlers, msg.type)) return;
    if (!client.id && msg.type !== 'hello') return;
    // While the GM has paused the game, players can talk but not move or act.
    if (state.options.paused && !client.isGM && PAUSE_BLOCKS.test(msg.type)) {
      if (msg.type === 'token:move') send(client, { type: 'state', state: viewFor(client) }); // put the token back on their screen
      return fail(client, 'The GM has paused the game.');
    }
    try { handlers[msg.type](client, msg); } catch (e) { console.error('Error handling', msg.type, e); }
  });
  ws.on('close', () => {
    clients.delete(client);
    if (client.id) broadcastPresence();
  });
});

// Drop connections that silently died (closed laptop, lost wifi).
setInterval(() => {
  for (const c of clients) {
    if (!c.alive) { c.ws.terminate(); continue; }
    c.alive = false;
    try { c.ws.ping(); } catch { /* closing */ }
  }
}, 30000);

function send(c, msg) {
  if (c.ws.readyState === 1) c.ws.send(JSON.stringify(msg));
}

function playerToken(t) {
  // Party members (tokens a player controls) show their numbers to everyone.
  // Monsters and NPCs only show how hurt they look, and never which stat block they use.
  if (t.owner) { const s = sensesOf(t); return { ...t, monster: null, senses: undefined, dv: s.dv, clear: s.clear }; } // what this hero really sees with (feet)
  return { ...t, monster: null, senses: undefined, hp: null, ac: null, hpState: hpState(t.hp) };
}

// Players hear what's playing; only the GM sees the whole playlist.
function musicFor(c) {
  const mu = state.music;
  const cur = mu.current && mu.tracks.find(t => t.id === mu.current.id);
  const current = cur ? { ...mu.current, url: cur.url, name: cur.name } : null;
  return c.isGM ? { ...mu, current } : { current, volume: mu.volume };
}

// Whose eyes a player looks through when line of sight is on: their own tokens, or every hero's.
function viewersFor(c) {
  const shared = state.lighting.losShared !== false;
  return Object.values(state.tokens)
    .filter(t => !t.hidden && t.owner && (shared ? !!state.players[t.owner] || t.owner === c.id : t.owner === c.id))
    .map(viewerOf);
}
// The lights a player's screen needs to work out what is lit: all of them if nothing is secret, else only those their
// heroes have seen, can see, or stand near.
function lightsFor(c, viewers) {
  if (c.isGM) return state.lights;
  if (!state.fog.enabled) return state.lights;
  const k = ftToPx();
  return state.lights.filter(l => isRevealedAt(l.x, l.y) || viewers.some(v => Math.hypot(v.x - l.x, v.y - l.y) <= l.dim * k || !lineBlocked(v.x, v.y, l.x, l.y)));
}

function viewFor(c) {
  const tokens = {};
  const los = !c.isGM && (!!state.lighting.los || lightingOn());
  const viewers = los ? viewersFor(c) : null;
  const walls = los ? blocking() : null;
  const lights = los && lightingOn() ? lightSources() : null;
  // The light a creature out of sight carries still shines where the heroes can see (a torch round the corner), so its
  // glow is sent without the creature: a light with no name, where the creature stands.
  const glow = [];
  const unseen = t => {
    if (!lights || !t.light || t.lightOff) return;
    const ctr = tokenCenter(t), k = ftToPx();
    if (!viewers.some(v => Math.hypot(v.x - ctr.x, v.y - ctr.y) <= t.light.dim * k || !lineBlocked(v.x, v.y, ctr.x, ctr.y))) return;
    glow.push({ id: 'glow-' + glow.length, x: Math.round(ctr.x), y: Math.round(ctr.y), bright: t.light.bright, dim: t.light.dim, name: '', ...(t.light.kind ? { kind: t.light.kind } : {}) });
  };
  for (const t of Object.values(state.tokens)) {
    if (c.isGM) { tokens[t.id] = t.owner ? { ...t, ...(s => ({ dv: s.dv, clear: s.clear }))(sensesOf(t)) } : t; continue; }
    if (t.hidden) continue;
    const mine = t.owner === c.id;
    if (!mine) {
      const ctr = tokenCenter(t);
      if (state.fog.enabled && !isRevealedAt(ctr.x, ctr.y)) { unseen(t); continue; } // under the fog
      if (los && !seenBy(viewers, t, walls, lights)) { unseen(t); continue; } // behind a wall, or in the dark
    }
    tokens[t.id] = playerToken(t);
  }
  const all = state.initiative.entries;
  const cur = all[state.initiative.turn];
  return {
    name: state.name,
    map: state.map,
    tokens,
    initiative: {
      entries: all.filter(e => c.isGM || !e.hidden),
      currentId: cur && (c.isGM || !cur.hidden) ? cur.id : null,
      round: state.initiative.round,
      pending: state.initiative.pending || [], // heroes asked to roll their own initiative
    },
    players: state.players,
    // Line of sight lives with the map; the client still reads it from options.
    options: { ...state.options, los: !!state.lighting.los, losShared: state.lighting.losShared !== false },
    rules: state.rules,
    walls: wallsFor(c),
    lighting: state.lighting,
    lights: c.isGM ? state.lights : lightsFor(c, viewers || viewersFor(c)).concat(glow),
    templates: state.templates,
    // Players only learn which map they're on (a new id refits their view); the GM gets the list and the saved encounters.
    scene: { id: state.sceneId, name: c.isGM ? (state.sceneList.find(s => s.id === state.sceneId) || {}).name || '' : '' },
    scenes: c.isGM ? state.sceneList.map(s => ({ ...s, tokens: s.id === state.sceneId ? Object.keys(state.tokens).length : Object.keys((state.scenes[s.id] || {}).tokens || {}).length })) : undefined,
    encounters: c.isGM ? state.encounters : undefined,
    music: musicFor(c),
    now: Date.now(),
    publicUrl: c.isGM ? publicUrl : null,
  };
}

function broadcastState() {
  for (const c of clients) if (c.id) send(c, { type: 'state', state: viewFor(c) });
}

function fogMessage() {
  return { type: 'fog', enabled: state.fog.enabled, revealed: [...fogSet], shapes: state.fog.shapes, explore: !!state.fog.explore, sight: state.fog.sight == null ? 60 : state.fog.sight };
}
function broadcastFog() {
  const msg = fogMessage();
  for (const c of clients) if (c.id) send(c, msg);
}
// A door opened, closed or locked: heroes look again from where they stand, so what the open door lets them see is revealed at once.
function doorChanged() { lookAgain(); }
// Heroes look again from where they stand: after a door, a light or the lighting itself changed.
function lookAgain() {
  exploredFrom.clear();
  let fogMoved = false;
  if (state.fog.enabled && state.fog.explore) for (const t of Object.values(state.tokens)) if (exploreFrom(t)) fogMoved = true;
  if (fogMoved) fogChanged(); else changed();
}
// The table moved to another map: everyone gets its fog and its view.
function sceneChanged() {
  broadcastFog();
  changed();
}
// How many of a creature an encounter places: a whole number up to 20, or dice like 2d4+1.
function cleanCount(v) {
  const s = String(v == null ? '' : v).replace(/\s+/g, '').toLowerCase();
  if (/^\d{1,2}$/.test(s)) return Math.min(20, Number(s));
  if (/^\d{1,2}d\d{1,3}([+-]\d{1,2})?$/.test(s)) return s;
  return 1;
}
function rollCount(v) {
  if (typeof v === 'number') return Math.min(20, Math.max(0, Math.round(v)));
  try { return Math.min(20, Math.max(0, Math.round(roll(String(v)).total))); } catch { return 1; }
}
function fogChanged() {
  broadcastFog();
  broadcastState(); // tokens may have moved in or out of sight
  scheduleSave();
}

function broadcastPresence() {
  const seen = new Map();
  for (const c of clients) {
    if (!c.id) continue;
    const prev = seen.get(c.id);
    seen.set(c.id, { id: c.id, name: c.name, color: c.color, isGM: c.isGM || (prev && prev.isGM) || false });
  }
  const online = [...seen.values()];
  for (const c of clients) if (c.id) send(c, { type: 'presence', online });
}

function changed() {
  broadcastState();
  scheduleSave();
}

// A spell or feature a player shares in chat: only the plain fields below get through.
function cleanLinks(raw) {
  const out = [];
  for (const l of (Array.isArray(raw) ? raw : []).slice(0, 3)) {
    if (!l || (l.k !== 'spell' && l.k !== 'feature')) continue;
    const name = str(l.name, 80);
    if (!name) continue;
    out.push({
      k: l.k, name, level: num(l.level, 0, 9, 0), school: str(l.school, 30), time: str(l.time, 80), range: str(l.range, 80),
      components: str(l.components, 200), duration: str(l.duration, 80), source: str(l.source, 80),
      conc: !!l.conc, ritual: !!l.ritual, save: str(l.save, 10), attack: str(l.attack, 30), text: str(l.text, 6000),
    });
  }
  return out;
}

const canSeeLog = (c, e) => !e.private || c.isGM || e.fromId === c.id;
// What one person sees of a log line: the GM gets gmText (numbers for monsters), and a monster's armour class never
// reaches a player (they still see whether the attack hit).
function logFor(c, e) {
  if (c.isGM) return e.gmText ? { ...e, text: e.gmText, gmText: undefined } : e;
  let out = e.gmText !== undefined ? { ...e, gmText: undefined } : e;
  if (Array.isArray(e.targets)) out = { ...out, targets: e.targets.map(t => (t.party ? t : { ...t, ac: undefined })) };
  return out;
}

function addLog(entry) {
  entry.id = newId();
  entry.ts = Date.now();
  state.log.push(entry);
  if (state.log.length > MAX_LOG) state.log.splice(0, state.log.length - MAX_LOG);
  for (const c of clients) if (c.id && canSeeLog(c, entry)) send(c, { type: 'log:add', entry: logFor(c, entry) });
  scheduleSave();
}

// gmText: what the GM reads instead (with a monster's hit points); private: only the GM sees it at all.
function systemLog(text, gmText, priv) {
  addLog({ type: 'system', fromId: null, from: 'Table', color: '#9aa0a6', text, ...(gmText ? { gmText } : {}), ...(priv ? { private: true } : {}) });
}

const fail = (c, message) => send(c, { type: 'error', message });
const PAUSE_BLOCKS = /^(token:|wall:door$|roll$|init:|hp:apply$|character:(slot|resource|rest|hitDie|cast|inspiration|adjust|unadjust|item|removeItem|levelup|levelundo|spells|hide|choose|edit)$)/;

// Per-person limits (kept by player id, so reconnecting doesn't reset them). The GM gets more room.
const RATE = { roll: { n: 20, gm: 60, burst: 5 }, chat: { n: 30, gm: 90, burst: 6 } };
const rateLog = new Map();
function allowRate(c, kind) {
  const now = Date.now();
  const key = `${kind}:${c.id}`;
  const list = (rateLog.get(key) || []).filter(t => now - t < 60000);
  const lim = RATE[kind];
  const recent = list.filter(t => now - t < 3000).length;
  if (list.length >= (c.isGM ? lim.gm : lim.n) || (!c.isGM && recent >= lim.burst)) { rateLog.set(key, list); return false; }
  list.push(now);
  rateLog.set(key, list);
  return true;
}
const canControlToken = (c, t) => c.isGM || (!!t.owner && t.owner === c.id);
const canEditInit = (c, e) => c.isGM || (!!e.owner && e.owner === c.id);

// A creature's turn starts: its reaction comes back and its legendary actions refresh.
function startTurn(e) {
  if (!e) return;
  delete e.reaction;
  delete e.legUsed;
}

function clampTurn() {
  const ini = state.initiative;
  if (ini.turn >= ini.entries.length) ini.turn = Math.max(0, ini.entries.length - 1);
  if (ini.turn < 0) ini.turn = 0;
}

// Adds a combatant; rolls d20 + mod when no total is given. GM-hidden rolls stay secret.
// A hero rolls with the bonus on their sheet (always for a player; for the GM unless a bonus is given). A token that is
// already in the order isn't added twice. The order keeps itself sorted: a newcomer goes in at its place.
function addInitiative(c, { name, mod, value, token, hidden }) {
  const ini = state.initiative;
  if (token && ini.entries.some(e => e.tokenId === token.id)) return null;
  name = str(name, 40) || (token && token.name) || 'Combatant';
  const givenMod = !(mod === undefined || mod === null || mod === '');
  mod = Math.round(num(mod, -20, 20, 0));
  value = num(value, -50, 100, null);
  let extra = '';
  if (!c.isGM) value = null; // players never pick their own number
  const ch = token && Object.values(state.characters).find(x => x.tokenId === token.id);
  if (ch && (!c.isGM || !givenMod)) {
    const sheet = SheetCalc.calc(ch).initiative;
    mod = Math.round(num(sheet.mod, -20, 20, 0));
    if (/^([+-]\d{1,2}d\d{1,3})+$/.test(String(sheet.dice || '').replace(/\s+/g, ''))) extra = String(sheet.dice).replace(/\s+/g, '');
  } else if (token && !givenMod && token.initMod != null) mod = Math.round(num(token.initMod, -20, 20, 0));
  if (value === null) {
    const r = roll('1d20' + (mod ? (mod > 0 ? '+' : '') + mod : '') + extra);
    value = r.total;
    addLog({ type: 'roll', fromId: c.id, from: c.name, color: c.color, label: `Initiative: ${name}`, private: !!hidden, ...r });
  }
  const entry = {
    id: newId(),
    name,
    value: Math.round(value),
    mod,
    tokenId: token ? token.id : null,
    owner: c.isGM ? (token ? token.owner : null) : c.id,
    hidden: !!hidden,
  };
  // Its place: after everyone higher (ties by bonus, then whoever was there first).
  let at = ini.entries.findIndex(e => e.value < entry.value || (e.value === entry.value && e.mod < entry.mod));
  if (at < 0) at = ini.entries.length;
  ini.entries.splice(at, 0, entry);
  // Before the first Next, the top of the order is up; after that, whoever was up stays up.
  if (!ini.moved) ini.turn = 0;
  else if (at <= ini.turn && ini.entries.length > 1) ini.turn++;
  if (token && Array.isArray(ini.pending)) ini.pending = ini.pending.filter(p => p.tokenId !== token.id);
  return entry;
}

const heroName = ch => (ch.custom && ch.custom.name) || ch.name;
// A rest for one hero. Short: short-rest features and pact slots. Long: those, long-rest features, every slot, full hit
// points, half their hit dice back (at least one), one level of exhaustion gone, and no death saves.
// Returns what came back that the sheet doesn't show by itself ("2 hit dice"), or ''.
function restHero(ch, long) {
  const eff = SheetCalc.calc(ch);
  for (const r of eff.resources) {
    if (r.reset === 'short' || (long && r.reset === 'long')) delete (ch.resourceUsed || {})[r.key];
  }
  ch.slotUsed = long ? {} : { ...(ch.slotUsed || {}), pact: 0 };
  if (!long) return '';
  const t = ch.tokenId && state.tokens[ch.tokenId];
  if (t && t.hp) {
    t.hp.cur = t.hp.max; t.hp.temp = 0;
    delete t.death;
    if (t.autoDown) { dropCond(t, 'unconscious'); delete t.autoDown; }
  }
  if (t && t.exhaustion) t.exhaustion = Math.max(0, t.exhaustion - 1);
  // Hit dice: half the total back, the biggest dice first.
  const total = eff.hitDice.reduce((a, h) => a + h.max, 0);
  let back = Math.max(1, Math.floor(total / 2));
  let got = 0;
  const used = { ...(ch.hdUsed || {}) };
  for (const h of eff.hitDice.slice().sort((a, b) => b.die - a.die)) {
    const n = Math.min(back, h.used);
    if (n) { used[h.die] = h.used - n; back -= n; got += n; }
  }
  ch.hdUsed = used;
  return got ? `${got} hit ${got === 1 ? 'die' : 'dice'} back` : '';
}

// ---------- hit points: dropping to 0, death saves, concentration ----------
// A hero (a token with a sheet, or one a player controls that isn't a summoned creature) falls unconscious at 0 and
// makes death saves; anything else is simply dead at 0.
const heroOf = t => Object.values(state.characters).find(ch => ch.tokenId === t.id) || null;
const isHeroToken = t => !!heroOf(t) || (!!t.owner && !t.summonedBy);
const isDeadMonster = t => !!(t && !isHeroToken(t) && t.hp && t.hp.max > 0 && t.hp.cur <= 0);
const addCond = (t, k) => { if (!(t.conditions || []).includes(k)) t.conditions = CONDITIONS.filter(x => x === k || (t.conditions || []).includes(x)); };
const dropCond = (t, k) => { t.conditions = (t.conditions || []).filter(x => x !== k); };
function endConcentration(t, why) {
  if (!(t.conditions || []).includes('concentrating') && !t.conc) return;
  const spell = t.conc;
  dropCond(t, 'concentrating');
  delete t.conc;
  if (why) systemLog(`${t.name} ${why}${spell ? ` (${spell})` : ''}.`, null, !!t.hidden);
}

// Damage, healing or temporary hit points on a token, with everything that follows from them. Returns a short note
// for the log ("drops to 0", "is dead") or ''.
function changeHp(t, { damage = 0, heal = 0, crit = false }) {
  const hp = t.hp ? { ...t.hp } : { cur: 0, max: 0, temp: 0 };
  if (!hp.max) return '';
  const wasCur = hp.cur;
  let lost = 0;
  if (damage > 0) {
    const soaked = Math.min(hp.temp || 0, damage);
    hp.temp = (hp.temp || 0) - soaked;
    lost = damage - soaked;
    hp.cur = Math.max(0, hp.cur - lost);
  }
  if (heal > 0) hp.cur = Math.min(hp.max, hp.cur + heal);
  t.hp = hp;
  return hpFollowUp(t, wasCur, { lost, damage, heal, crit });
}

// Concentration saves wait here until the damage line is in the log, so they read in order.
const concQueue = [];
function flushConc() { while (concQueue.length) addLog(concQueue.shift()); }

// What a change of hit points sets off. wasCur: before; lost: damage that got past temporary hit points.
function hpFollowUp(t, wasCur, { lost = 0, damage = 0, heal = 0, crit = false }) {
  const hp = t.hp;
  if (!hp || !hp.max) return '';
  const hero = isHeroToken(t);
  let note = '';
  // Concentration: any damage asks for a Constitution save (DC 10 or half the damage); dropping to 0 ends it.
  if (damage > 0 && (t.conditions || []).includes('concentrating') && hp.cur > 0) {
    concQueue.push({ type: 'conc', fromId: null, from: 'Table', color: '#9aa0a6', tokenId: t.id, name: t.name, spell: t.conc || '', dc: Math.max(10, Math.floor(damage / 2)), private: !!t.hidden });
  }
  if (hero) {
    if (wasCur > 0 && hp.cur <= 0) {
      // Down. Damage beyond 0 that reaches the hit point maximum kills outright.
      const over = lost - wasCur;
      t.death = { s: 0, f: over >= hp.max ? 3 : 0 };
      addCond(t, 'unconscious');
      t.autoDown = true;
      endConcentration(t, '');
      note = t.death.f >= 3 ? 'is killed outright' : 'drops to 0 hit points';
    } else if (wasCur <= 0 && hp.cur <= 0 && lost > 0) {
      // Hit while down: a failed death save (two on a critical hit), or death if it's as much as the maximum.
      const d = t.death || { s: 0, f: 0 };
      d.f = lost >= hp.max ? 3 : Math.min(3, d.f + (crit ? 2 : 1));
      d.stable = false;
      t.death = d;
      note = d.f >= 3 ? 'dies' : `fails a death save (${d.f} of 3)`;
    } else if (wasCur <= 0 && hp.cur > 0) {
      // Back up: the death saves are wiped and, if the table knocked them out, they wake.
      delete t.death;
      if (t.autoDown) { dropCond(t, 'unconscious'); delete t.autoDown; }
      note = 'is conscious again';
    }
  } else if (wasCur > 0 && hp.cur <= 0) {
    endConcentration(t, '');
    note = 'falls';
  } else if (wasCur <= 0 && hp.cur > 0) note = 'is up again';
  if (hp.cur > 0 && !hero && t.death) delete t.death;
  return note;
}

// One log line for some hit point changes. Party numbers are for everyone; a monster's are the GM's.
function hpLog(items, label) {
  const pub = [];
  const gm = [];
  let allHidden = true;
  for (const { t, kind, amount, note } of items) {
    const verb = kind === 'heal' ? `regains ${amount} hit point${amount === 1 ? '' : 's'}` : `takes ${amount} damage`;
    const nums = t.hp && t.hp.max ? ` (${t.hp.cur}/${t.hp.max}${t.hp.temp ? ` +${t.hp.temp}` : ''})` : '';
    const party = !!t.owner;
    const tail = note ? `, ${note}` : '';
    gm.push(`${t.name} ${verb}${nums}${tail}`);
    if (t.hidden) continue;
    allHidden = false;
    if (party) pub.push(`${t.name} ${verb}${nums}${tail}`);
    else {
      const look = { hurt: 'looks hurt', bloodied: 'is bloodied', down: '' }[hpState(t.hp)] || '';
      pub.push(`${t.name} ${kind === 'heal' ? 'is healed' : 'is hit'}${note ? `, ${note}` : look ? `, ${look}` : ''}`);
    }
  }
  if (!gm.length) return;
  // "Mira: Scimitar (slashing) · critical" reads as "Mira's Scimitar: …".
  const what = String(label || '').replace(/\s*·\s*(critical|advantage|disadvantage)$/i, '').replace(/\s*\([a-z ]+\)$/i, '').replace(/^([^:]{1,40}): /, "$1's ");
  const head = what ? `${what}: ` : '';
  const gmText = head + gm.join('; ') + '.';
  if (allHidden) systemLog(gmText, null, true);
  else systemLog(head + pub.join('; ') + '.', gmText === head + pub.join('; ') + '.' ? null : gmText);
}

// The books read so far (for the GM's Campaigns menu) and where to put the PDFs.
let booksBusy = false;
const booksMessage = () => ({ type: 'books:list', folder: BOOKS_DIR, books: Rules.available(), busy: booksBusy });
function cleanRulesSetting(r) {
  if (!r || typeof r !== 'object') return null;
  const edition = r.edition === '2024' ? '2024' : '2014';
  const books = {};
  for (const k of BOOK_KINDS) if (k !== 'srd52' && r.books && r.books[k]) books[k] = true;
  return { edition, books };
}
const campaignsMessage = () => ({ type: 'campaigns', active: campaigns.active, list: campaigns.list.map(x => ({ id: x.id, name: x.name || '(unnamed)' })) });
function switchCampaign(id) {
  saveNow();
  campaigns.active = id;
  saveCampaigns();
  applyCampaign(readJSON(campFile(activeCamp()), {}));
  if (!activeCamp().name) activeCamp().name = state.name;
  saveNow();
  for (const other of clients) if (other.id && other.isGM) send(other, campaignsMessage());
  // Everyone starts over from the new campaign: their page reloads and joins again.
  for (const other of clients) if (other.id) send(other, { type: 'reload' });
}

const handlers = {
  hello(c, m) {
    const pid = typeof m.playerId === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(m.playerId) ? m.playerId : newId() + newId();
    c.id = pid;
    c.isGM = typeof m.gmKey === 'string' && m.gmKey === config.gmKey;
    // The name and colour belong to the profile: a player keeps them from table to table.
    let prof = profileOf(pid);
    if (prof && prof.gm && !c.isGM) { c.id = newId() + newId(); prof = null; } // that seat belongs to the GM
    if (!prof) {
      prof = { id: c.id, name: str(m.name, 40) || (c.isGM ? 'GM' : 'Adventurer'), color: hexColor(m.color, '#c0392b') };
      profiles.list.push(prof);
    }
    if (c.isGM) {
      if (!prof.gm || (str(m.name, 40) && str(m.name, 40) !== prof.name)) { prof.gm = true; prof.name = str(m.name, 40) || prof.name; prof.color = hexColor(m.color, prof.color); }
    }
    saveProfiles();
    c.name = prof.name;
    c.color = prof.color;
    state.players = playersObject();
    send(c, { type: 'welcome', you: { id: c.id, name: c.name, color: c.color, isGM: c.isGM }, uploadToken: c.uploadToken });
    if (c.isGM) { send(c, campaignsMessage()); send(c, booksMessage()); }
    send(c, { type: 'log:init', entries: state.log.filter(e => canSeeLog(c, e)).map(e => logFor(c, e)) });
    send(c, fogMessage());
    if (fixMisnamedInvocations()) broadcastCharacters();
    send(c, { type: 'characters', characters: charactersFor(c) });
    if (c.isGM) send(c, libraryMessage());
    else send(c, choicesMessage());
    changed();
    broadcastPresence();
  },

  // --- characters (D&D Beyond) ---
  'character:import'(c, m) {
    if (!c.isGM) return fail(c, 'Only the GM can bring heroes to the table.');
    const id = characterIdFrom(m.url);
    if (!id) return fail(c, 'Paste the link to a D&D Beyond character, like https://www.dndbeyond.com/characters/12345678');
    const now = Date.now();
    if (now - (c.lastImport || 0) < 4000) return fail(c, 'Still fetching the last character. One moment.');
    c.lastImport = now;
    send(c, { type: 'notice', message: 'Fetching from D&D Beyond…' });
    fetchDdbCharacter(id)
      .then(data => importCharacter(c, data, m))
      .then(ch => send(c, { type: 'imported', id: ch.id, name: ch.name }))
      .catch(e => fail(c, e.message));
  },

  'character:refresh'(c, m) {
    const ch = state.characters[m.id];
    if (!ch || !canEditCharacter(c, ch)) return fail(c, "You can't refresh that character.");
    if (!ch.ddbId) return fail(c, 'This character has no D&D Beyond link.');
    const now = Date.now();
    if (now - (c.lastImport || 0) < 4000) return fail(c, 'Still fetching. One moment.');
    c.lastImport = now;
    send(c, { type: 'notice', message: `Refreshing ${ch.name}…` });
    fetchDdbCharacter(ch.ddbId)
      .then(data => importCharacter(c, data, {}))
      .then(fresh => send(c, { type: 'imported', id: fresh.id, name: fresh.name }))
      .catch(e => fail(c, e.message));
  },

  'character:delete'(c, m) {
    const ch = state.characters[m.id];
    if (!ch || !c.isGM) return fail(c, 'Only the GM can remove a hero.');
    delete state.characters[ch.id];
    broadcastCharacters();
    scheduleSave();
  },

  // The GM hands a hero to a player (or takes it back): sheet, token and turn order follow.
  'character:owner'(c, m) {
    const ch = state.characters[m.id];
    if (!ch || !c.isGM) return fail(c, 'Only the GM can choose who plays a hero.');
    ch.owner = validOwner(m.owner);
    syncOwnerEverywhere(ch);
    broadcastCharacters();
    changed();
  },

  // The GM puts a hero on the map (or brings its token back if it was removed).
  'character:place'(c, m) {
    const ch = state.characters[m.id];
    if (!ch || !c.isGM) return fail(c, 'Only the GM can place heroes on the map.');
    if (ch.tokenId && state.tokens[ch.tokenId]) return fail(c, `${(ch.custom && ch.custom.name) || ch.name} is already on the map.`);
    ch.tokenId = null;
    placeOrSyncToken(ch, { x: m.x, y: m.y });
    broadcastCharacters();
    changed();
  },

  'character:slot'(c, m) {
    const ch = state.characters[m.id];
    if (!ch || !canEditCharacter(c, ch)) return;
    const eff = SheetCalc.calc(ch);
    const slot = m.level === 'pact' ? eff.pact : eff.slots.find(s => s.level === Number(m.level));
    if (!slot) return;
    ch.slotUsed = ch.slotUsed || {};
    ch.slotUsed[m.level === 'pact' ? 'pact' : slot.level] = Math.round(num(m.used, 0, slot.max, 0));
    broadcastCharacters();
    scheduleSave();
  },

  // Casting a spell from the sheet: spends the slot picked, starts concentration if the spell needs it (ending the old
  // one), and tells the table, with the save DC and the damage (bigger for a higher slot) on the card.
  'character:cast'(c, m) {
    const ch = state.characters[m.id];
    if (!ch || !canEditCharacter(c, ch)) return fail(c, "You can't cast for that hero.");
    const eff = SheetCalc.calc(ch);
    const sp = eff.spells.find(s => s.key === m.key) || eff.spells.find(s => s.name === m.key);
    if (!sp) return fail(c, 'That spell is no longer on the sheet.');
    const base = Math.round(num(sp.level, 0, 9, 0));
    let castAt = base;
    if (base > 0) {
      const slot = m.slot === 'pact' ? eff.pact : eff.slots.find(s => s.level === Number(m.slot));
      const lvl = m.slot === 'pact' ? (eff.pact && eff.pact.level) : Number(m.slot);
      if (!slot || lvl < base) return fail(c, 'That slot is too low for this spell.');
      if (slot.used >= slot.max) return fail(c, `No ${m.slot === 'pact' ? 'pact' : 'level ' + lvl} slots left.`);
      ch.slotUsed = ch.slotUsed || {};
      ch.slotUsed[m.slot === 'pact' ? 'pact' : slot.level] = slot.used + 1;
      castAt = lvl;
    }
    const t = ch.tokenId && state.tokens[ch.tokenId];
    if (sp.concentration && t) {
      if (t.conc && t.conc !== sp.name) systemLog(`${t.name} stops concentrating on ${t.conc}.`);
      addCond(t, 'concentrating');
      t.conc = str(sp.name, 60);
    }
    const sc = eff.spellcasting[0];
    const desc = String(sp.desc || '');
    let dmg = (desc.match(/\b\d+d\d+(?:\s*[+-]\s*\d+)?\b/) || [''])[0].replace(/\s+/g, '');
    // "increases by 1d6 for each slot level above 3rd": add it for a higher slot.
    const up = desc.match(/increases by (\d+)d(\d+) for each (?:spell )?(?:slot )?level above/i);
    if (dmg && up && castAt > base) {
      const extra = Number(up[1]) * (castAt - base);
      const same = dmg.match(/^(\d+)d(\d+)(.*)$/);
      dmg = same && same[2] === up[2] ? `${Number(same[1]) + extra}d${same[2]}${same[3]}` : `${dmg}+${extra}d${up[2]}`;
    }
    // Healing: hit points regained and no damage type (Vampiric Touch deals necrotic damage, so it is damage).
    const typeM = desc.match(/\b(acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder) damage/i);
    const heal = !typeM && /\bregains?\b[^.]*\bhit points\b/i.test(desc);
    addLog({
      type: 'cast', fromId: c.id, from: c.name, color: c.color, charId: ch.id, tokenId: t ? t.id : null,
      caster: heroName(ch), spell: str(sp.name, 60), level: castAt, base,
      save: sc && sp.save ? `${String(sp.save).slice(0, 3).toUpperCase()} save DC ${sc.dc}` : '',
      attack: sc && sp.attack ? Math.round(sc.attack) : null, attackDice: sc && sp.attack ? str(sc.attackDice, 30) : '',
      dmg: /^[0-9d+\-]{1,40}$/i.test(dmg) ? dmg : '', dmgKind: heal ? 'heal' : 'damage', dmgType: typeM ? typeM[1].toLowerCase() : '',
      conc: !!sp.concentration, private: !!(t && t.hidden),
    });
    broadcastCharacters();
    changed();
  },

  'character:resource'(c, m) {
    const ch = state.characters[m.id];
    if (!ch || !canEditCharacter(c, ch)) return;
    const r = SheetCalc.calc(ch).resources.find(x => x.key === m.key);
    if (!r) return;
    ch.resourceUsed = ch.resourceUsed || {};
    ch.resourceUsed[r.key] = Math.round(num(m.used, 0, r.max, 0));
    broadcastCharacters();
    scheduleSave();
  },

  'character:rest'(c, m) {
    const ch = state.characters[m.id];
    if (!ch || !canEditCharacter(c, ch)) return;
    const long = m.kind === 'long';
    const back = restHero(ch, long);
    systemLog(`${heroName(ch)} takes a ${long ? 'long' : 'short'} rest${back ? ` (${back})` : ''}.`);
    broadcastCharacters();
    changed();
  },
  // A short rest's hit die: roll it, add Constitution, and heal that much.
  'character:hitDie'(c, m) {
    const ch = state.characters[m.id];
    if (!ch || !canEditCharacter(c, ch)) return fail(c, "You can't change that hero.");
    if (!allowRate(c, 'roll')) return fail(c, `Slow down: at most ${RATE.roll.n} rolls a minute.`);
    const eff = SheetCalc.calc(ch);
    const pool = eff.hitDice.find(h => h.die === Number(m.die)) || eff.hitDice.find(h => h.used < h.max);
    if (!pool || pool.used >= pool.max) return fail(c, `${heroName(ch)} has no hit dice left.`);
    const con = eff.abilities[2].mod;
    const r = roll(`1d${pool.die}${con ? (con > 0 ? '+' : '') + con : ''}`);
    const amount = Math.max(0, r.total);
    ch.hdUsed = { ...(ch.hdUsed || {}), [pool.die]: pool.used + 1 };
    const t = ch.tokenId && state.tokens[ch.tokenId];
    let note = `${pool.max - pool.used - 1} d${pool.die} left`;
    if (t && t.hp && t.hp.max) {
      changeHp(t, { heal: amount });
      note = `regains ${amount} hit point${amount === 1 ? '' : 's'} (${t.hp.cur}/${t.hp.max}) · ${note}`;
    } else note = `${amount} hit points: no token on the map to heal · ${note}`;
    addLog({ type: 'roll', fromId: c.id, from: c.name, color: c.color, label: `${heroName(ch)}: hit die`, note, ...r });
    broadcastCharacters();
    changed();
  },
  // The GM rests the whole party (or the heroes ticked). On a short rest each player is asked to spend hit dice.
  'party:rest'(c, m) {
    if (!c.isGM) return;
    const long = m.kind === 'long';
    const ids = Array.isArray(m.ids) ? m.ids.filter(id => typeof id === 'string') : Object.keys(state.characters);
    const heroes = ids.map(id => state.characters[id]).filter(ch => ch && !(ch.custom && ch.custom.unbuilt));
    if (!heroes.length) return fail(c, 'No heroes to rest.');
    for (const ch of heroes) restHero(ch, long);
    systemLog(`The party takes a ${long ? 'long' : 'short'} rest: ${heroes.map(heroName).join(', ')}.`);
    if (!long) {
      // Each player gets the hit-dice window for their heroes; heroes nobody is here to play go to the GM.
      const asked = new Map();
      for (const ch of heroes) {
        // Only heroes who could use it: hurt, with hit dice left.
        const t = ch.tokenId && state.tokens[ch.tokenId];
        if (!t || !t.hp || t.hp.cur >= t.hp.max) continue;
        if (!SheetCalc.calc(ch).hitDice.some(h => h.used < h.max)) continue;
        const owner = ch.owner && [...clients].some(x => x.id === ch.owner && !x.isGM) ? ch.owner : null;
        const key = owner || 'gm';
        asked.set(key, [...(asked.get(key) || []), ch.id]);
      }
      for (const x of clients) {
        if (!x.id) continue;
        const list = x.isGM ? asked.get('gm') : asked.get(x.id);
        if (list && list.length) send(x, { type: 'rest:prompt', ids: list });
      }
    }
    broadcastCharacters();
    changed();
  },

  // A hero made at the table, without D&D Beyond.
  // A hero made at the table. With blank: a level 0 hero for a player (or the GM), built later on their
  // sheet with the character builder. Otherwise built straight away from what's sent.
  'character:create'(c, m) {
    if (!c.isGM) return fail(c, 'Only the GM can create heroes.');
    const name = str(m.name, 60) || 'New hero';
    const ch = { id: newId(), owner: c.isGM ? validOwner(m.owner) : c.id, tokenId: null, image: imageUrl(m.image), importedAt: Date.now(), slotUsed: {}, ...blankSheet(name) };
    if (m.blank) {
      ch.custom = { unbuilt: true, classes: [], scores: {}, features: [], adjustments: [], attacks: [], spells: [], inventory: [], hpMax: 1 };
    } else buildHero(ch, m);
    state.characters[ch.id] = ch;
    placeOrSyncToken(ch, m);
    systemLog(m.blank ? `${name} is waiting to be built.` : `${name} joins the party.`);
    broadcastCharacters();
    changed();
    send(c, { type: 'imported', id: ch.id, name });
  },
  // The character builder: a level 0 hero becomes a level 1 one (its player or the GM).
  'character:build'(c, m) {
    const ch = state.characters[m.id];
    if (!ch || !canEditCharacter(c, ch)) return fail(c, "You can't build that character.");
    if (!ch.custom || !ch.custom.unbuilt) return fail(c, 'That hero is already built.');
    const keep = { name: ch.custom.name };
    buildHero(ch, m);
    if (keep.name) ch.custom.name = keep.name;
    const t = ch.tokenId && state.tokens[ch.tokenId];
    if (t) t.hp = null; // filled in again from the new sheet
    placeOrSyncToken(ch, { place: false });
    systemLog(`${(ch.custom && ch.custom.name) || ch.name} joins the party: ${[ch.custom.race, ch.custom.background, ch.custom.classes.map(k => `${k.name} 1`).join('')].filter(Boolean).join(', ')}.`);
    characterChanged(ch);
  },

  'character:edit'(c, m) {
    const ch = state.characters[m.id];
    if (!ch || !canEditCharacter(c, ch)) return fail(c, "You can't edit that character.");
    const custom = (ch.custom = ch.custom || {});
    const f = m.field;
    if (has(EDIT_TEXT, f)) {
      custom[f] = m.value === null ? null : str(m.value, EDIT_TEXT[f]);
      if (custom[f] === null || (custom[f] === '' && f !== 'notes')) delete custom[f];
    } else if (f === 'scores' || f === 'saveProf' || f === 'skillProf') {
      const allowed = f === 'skillProf' ? SKILL_IDS : ABILS;
      const map = (custom[f] = custom[f] || {});
      for (const [k, v] of Object.entries(m.value || {})) {
        if (!allowed.includes(k)) continue;
        if (v === null || v === '') { delete map[k]; continue; }
        if (f === 'scores') map[k] = Math.round(num(v, 1, 30, 10));
        else if (f === 'saveProf') map[k] = Number(v) ? 1 : 0;
        else map[k] = [0, 0.5, 1, 2].includes(Number(v)) ? Number(v) : 0;
      }
    } else if (f === 'hpMax' || f === 'ac') {
      if (m.value === null || m.value === '') delete custom[f];
      else custom[f] = Math.round(num(m.value, f === 'ac' ? 0 : 1, f === 'ac' ? 50 : 9999, 10));
    } else if (f === 'classes') {
      const list = cleanClasses(m.value);
      if (list === undefined) return;
      if (list === null || !list.length) delete custom.classes; else custom.classes = list;
    } else if (f === 'favorites') {
      // Quick actions pinned to the hotbar: keys like "skill:stealth", "attack:Longsword", "spell:Fire Bolt".
      custom.favorites = (Array.isArray(m.value) ? m.value : []).slice(0, 24)
        .map(v => str(v, 90)).filter(v => QUICK_KEY.test(v));
    } else if (f === 'hotbar') {
      // A player's ten numbered hotbar slots (keys 1-9, 0). Empty slots are "".
      const v = Array.isArray(m.value) ? m.value : [];
      if (m.value === null) delete custom.hotbar; // back to "filled from starred actions"
      else custom.hotbar =Array.from({ length: 10 }, (_, i) => { const k = str(v[i] || '', 90); return QUICK_KEY.test(k) ? k : ''; });
    } else if (f === 'hiddenAttacks') {
      custom.hiddenAttacks = (Array.isArray(m.value) ? m.value : []).slice(0, 40).map(v => str(v, 60)).filter(Boolean);
    } else if (f === 'image') {
      const img = m.value === null ? null : imageUrl(m.value);
      ch.image = img;
      const t = ch.tokenId && state.tokens[ch.tokenId];
      if (t && img) t.image = img;
    } else {
      return;
    }
    characterChanged(ch);
  },

  // Bonuses and penalties: "+2", "-1", "1d4". GM-locked ones can only be changed by the GM.
  'character:adjust'(c, m) {
    const ch = state.characters[m.id];
    if (!ch || !canEditCharacter(c, ch)) return fail(c, "You can't change that character.");
    const a = m.adjustment || {};
    const target = String(a.target || '');
    if (!TARGET_IDS.has(target) && !/^(attack|damage):.{1,60}$/.test(target)) return fail(c, 'Pick what the bonus applies to.');
    const value = str(a.value, 20);
    const parsed = SheetCalc.parseValue(value);
    if (!parsed.num && !parsed.dice) return fail(c, 'Enter a bonus like +2, -1 or 1d4.');
    const custom = (ch.custom = ch.custom || {});
    const list = (custom.adjustments = custom.adjustments || []);
    const existing = typeof a.id === 'string' ? list.find(x => x.id === a.id) : null;
    if (existing && existing.locked && !c.isGM) return fail(c, 'The GM set that one. Ask them to change it.');
    if (!existing && list.length >= 40) return fail(c, 'That is a lot of bonuses. Remove some first.');
    const next = {
      id: existing ? existing.id : 'a-' + newId(),
      target, value, note: str(a.note, 60), active: a.active !== false,
      locked: c.isGM ? !!a.locked : existing ? existing.locked : false,
      by: existing ? existing.by : c.isGM ? 'GM' : c.name,
    };
    if (existing) Object.assign(existing, next); else list.push(next);
    characterChanged(ch);
  },

  'character:unadjust'(c, m) {
    const ch = state.characters[m.id];
    if (!ch || !canEditCharacter(c, ch) || !ch.custom) return;
    const list = ch.custom.adjustments || [];
    const a = list.find(x => x.id === m.adjId);
    if (!a) return;
    if (a.locked && !c.isGM) return fail(c, 'The GM set that one. Ask them to remove it.');
    ch.custom.adjustments = list.filter(x => x !== a);
    characterChanged(ch);
  },

  // Homebrew additions: features, attacks, spells, inventory.
  'character:item'(c, m) {
    const ch = state.characters[m.id];
    if (!ch || !canEditCharacter(c, ch)) return fail(c, "You can't change that character.");
    if (!['features', 'attacks', 'spells', 'inventory', 'resources'].includes(m.list)) return;
    const item = cleanItem(m.list, m.item);
    if (!item) return;
    const custom = (ch.custom = ch.custom || {});
    const list = (custom[m.list] = custom[m.list] || []);
    const existing = m.item && typeof m.item.id === 'string' ? list.find(x => x.id === m.item.id) : null;
    if (existing) Object.assign(existing, item);
    else if (list.length >= 150) return fail(c, 'That list is full.');
    else list.push({ id: 'c-' + newId(), ...item });
    characterChanged(ch);
  },

  // The GM hands an item from the item database to a hero: inventory, optionally an attack and worn-armour AC.
  // The GM teaches a hero a spell, feat or rule from the library.
  'character:learn'(c, m) {
    if (!c.isGM) return fail(c, 'Only the GM can hand out library entries.');
    const ch = state.characters[m.id];
    const e = libEntry(m.entryId);
    if (!ch || !e) return fail(c, 'That hero or entry is gone.');
    const custom = (ch.custom = ch.custom || {});
    if (e.kind === 'spell') {
      const meta = e.meta || {};
      const sp = cleanItem('spells', { ...meta, name: e.name, source: e.source || 'Library', desc: e.text, prepared: true });
      custom.spells = (custom.spells || []).filter(x => x.name.toLowerCase() !== sp.name.toLowerCase());
      custom.spells.push({ id: 'c-' + newId(), ...sp });
    } else if (e.kind === 'feat' || e.kind === 'rule') {
      const text = e.meta && e.meta.prereq ? `Prerequisite: ${e.meta.prereq}\n\n${e.text}` : e.text;
      const fe = cleanItem('features', { name: e.name, source: e.source || (e.kind === 'feat' ? 'Feat' : 'Rule'), text });
      custom.features = (custom.features || []).filter(x => x.name.toLowerCase() !== fe.name.toLowerCase());
      custom.features.push({ id: 'c-' + newId(), ...fe });
    } else return fail(c, 'Only spells, feats and rules can be given this way. Give items from Codex → Items.');
    if (m.announce) systemLog(`${custom.name || ch.name} learns ${e.name}.`);
    characterChanged(ch);
    send(c, { type: 'notice', message: `${e.name} added to ${custom.name || ch.name}.` });
  },

  'character:give'(c, m) {
    if (!c.isGM) return fail(c, 'Only the GM can hand out items.');
    const ch = state.characters[m.id];
    if (!ch) return fail(c, 'That hero is no longer at the table.');
    const item = cleanItem('inventory', m.item);
    if (!item) return;
    const custom = (ch.custom = ch.custom || {});
    custom.inventory = custom.inventory || [];
    if (custom.inventory.length >= 150) return fail(c, "That hero's pack is full.");
    custom.inventory.push({ id: 'c-' + newId(), ...item });
    if (m.attack) {
      const atk = cleanItem('attacks', m.attack);
      if (atk) (custom.attacks = custom.attacks || []).push({ id: 'c-' + newId(), ...atk });
    }
    if (m.ac !== undefined && m.ac !== null && m.ac !== '') custom.ac = Math.round(num(m.ac, 0, 50, 10));
    if (m.announce) systemLog(`${custom.name || ch.name} receives ${item.qty > 1 ? item.qty + ' × ' : ''}${item.name}.`);
    characterChanged(ch);
    send(c, { type: 'notice', message: `${item.name} given to ${custom.name || ch.name}.` });
  },

  // Inventory: equip or unequip, change how many, or drop an item. Items added here or at creation change
  // directly; D&D Beyond's items keep an override by name (their list comes back on every import).
  'character:equip'(c, m) {
    const ch = state.characters[m.id];
    if (!ch || !canEditCharacter(c, ch)) return fail(c, "You can't change that character.");
    const custom = (ch.custom = ch.custom || {});
    const own = typeof m.itemId === 'string' && (custom.inventory || []).find(x => x.id === m.itemId);
    const ddb = !own && typeof m.name === 'string' && (ch.inventory || []).find(x => x.name === m.name);
    if (!own && !ddb) return fail(c, 'That item is gone.');
    const target = own || ((custom.itemOverrides = custom.itemOverrides || {})[ddb.name] = custom.itemOverrides[ddb.name] || {});
    if (typeof m.equipped === 'boolean') target.equipped = m.equipped;
    if (m.qty != null) target.qty = Math.round(num(m.qty, 0, 9999, 1));
    // weight of one, in pounds (null: back to the item list's weight)
    if (m.weight === null) delete target.weight;
    else if (m.weight != null && Number.isFinite(Number(m.weight))) target.weight = Math.round(num(m.weight, 0, 10000, 0) * 100) / 100;
    if (m.drop) {
      if (own) custom.inventory = custom.inventory.filter(x => x !== own);
      else target.hidden = true;
    } else if (own && target.qty === 0) custom.inventory = custom.inventory.filter(x => x !== own);
    // Putting armour or a shield on or off: the armour class follows (for heroes made here).
    const R = rulesNow();
    const armorOf = it => { const r = (R.items || []).find(i => i.kind === 'Armor' && i.ac && i.name.toLowerCase() === String(it.name).toLowerCase()); return r || null; };
    if (own && armorOf(own) && !(ch.inventory || []).length) {
      const worn = (custom.inventory || []).filter(x => x.equipped).map(armorOf).filter(Boolean);
      const body = worn.find(a => !/shield/i.test(a.name));
      const shield = worn.some(a => /shield/i.test(a.name));
      const mod = ab => SheetCalc.abilityMod(Number((custom.scores || {})[ab]) || 10);
      const dex = mod('DEX');
      const has = n => (custom.features || []).some(f => f.name === 'Unarmored Defense' && new RegExp(`^${n}`).test(f.source || ''));
      let ac = body ? body.ac.base + (body.ac.dex ? (body.ac.max != null ? Math.min(dex, body.ac.max) : dex) : 0)
        : has('Barbarian') ? 10 + dex + mod('CON') : has('Monk') && !shield ? 10 + dex + mod('WIS') : 10 + dex;
      if (shield) ac += 2;
      custom.ac = ac;
    }
    characterChanged(ch);
  },
  'character:removeItem'(c, m) {
    const ch = state.characters[m.id];
    if (!ch || !canEditCharacter(c, ch) || !ch.custom || !Array.isArray(ch.custom[m.list])) return;
    ch.custom[m.list] = ch.custom[m.list].filter(x => x.id !== m.itemId);
    characterChanged(ch);
  },

  // Learn or forget spells outside of leveling (retraining, a scroll copied into a spellbook, the GM's say-so).
  'character:spells'(c, m) {
    const ch = state.characters[m.id];
    if (!ch || !canEditCharacter(c, ch)) return fail(c, "You can't change that character's spells.");
    const custom = (ch.custom = ch.custom || {});
    const removed = (Array.isArray(m.remove) ? m.remove : []).slice(0, 20).map(key => forgetSpell(custom, ch, key)).filter(Boolean);
    const added = learnSpells(custom, m.add, typeof m.source === 'string' ? str(m.source, 40) : 'Learned', c.isGM || state.options.shareChoices).map(s => s.name);
    if (!added.length && !removed.length) return;
    if (m.announce) systemLog(`${custom.name || ch.name} ${removed.length ? `swaps ${removed.map(s => s.name).join(', ')} for ` : 'learns '}${added.join(', ') || 'nothing'}.`);
    characterChanged(ch);
  },

  // Make a choice later: a "Fighting Style" (or Metamagic, Expertise…) card that never got its pick,
  // or Eldritch Invocations a warlock still has room for.
  'character:choose'(c, m) {
    const ch = state.characters[m.id];
    if (!ch || !canEditCharacter(c, ch)) return fail(c, "You can't change that character.");
    const custom = (ch.custom = ch.custom || {});
    const f = (custom.features || []).find(x => x.id === m.featureId);
    if (!f) return fail(c, 'That feature is gone.');
    const sm = String(f.source || '').match(/^(.+?)\s+(\d+)$/);
    const srd = sm && srdClass(sm[1]);
    if (!srd) return fail(c, "That feature isn't from an SRD class.");
    const lv = Number(sm[2]);
    const k = tableClasses(ch).find(x => x.name === srd.name);
    // The log entry that added this card, so undoing that level removes what replaces it.
    const logEntry = (custom.levelLog || []).find(e => (e.features || []).includes(f.id));
    let ids = [];
    if (f.name === 'Eldritch Invocations' && Array.isArray(srd.invocations)) {
      const room = invocationsKnown(srd, k ? k.level : lv) - heroInvocations(custom).length;
      const known = new Set(heroInvocations(custom).map(x => x.name));
      for (const n2 of [...new Set((Array.isArray(m.picks) ? m.picks : []).map(n => str(n, 80)))].slice(0, Math.max(0, room))) {
        const inv = srd.invocations.find(i => i.n === n2);
        if (!inv || known.has(`Eldritch Invocation: ${inv.n}`)) continue;
        const id = 'c-' + newId();
        custom.features.push({ id, name: `Eldritch Invocation: ${inv.n}`, source: f.source, text: inv.d });
        ids.push(id);
      }
    } else {
      const all = [...(srd.levels[lv] || []), ...subFeatures(srd, k && k.sub, lv)];
      const fe = all.find(x => x.n === f.name && x.choice);
      if (!fe) return fail(c, "That feature doesn't have a choice to make.");
      const picks = (Array.isArray(m.picks) ? m.picks : []).filter(p => fe.choice.options.some(o => o.n === p));
      if (!picks.length) return fail(c, 'Pick at least one option.');
      custom.features = custom.features.filter(x => x.id !== f.id); // the plain card is replaced by the picks
      ids = applyChoiceFeature(custom, fe, picks, f.source, logEntry ? (logEntry.prevSkillProf = logEntry.prevSkillProf || {}) : null);
    }
    if (!ids.length) return fail(c, 'Nothing new to add.');
    if (logEntry) logEntry.features.push(...ids);
    systemLog(`${custom.name || ch.name} chooses ${ids.map(id => custom.features.find(x => x.id === id).name).join(', ')}.`);
    characterChanged(ch);
  },

  // Hide (or bring back) a spell or feature that came from D&D Beyond.
  'character:hide'(c, m) {
    const ch = state.characters[m.id];
    if (!ch || !canEditCharacter(c, ch)) return;
    const list = m.kind === 'features' ? 'hiddenFeatures' : m.kind === 'spells' ? 'hiddenSpells' : null;
    const name = str(m.name, 80);
    if (!list || !name) return;
    const custom = (ch.custom = ch.custom || {});
    const set = new Set(custom[list] || []);
    if (m.hidden === false) set.delete(name); else set.add(name);
    custom[list] = [...set].slice(0, 300);
    characterChanged(ch);
  },

  // Undo the most recent level-up made at the table, so it can be taken again with different choices.
  'character:levelundo'(c, m) {
    const ch = state.characters[m.id];
    if (!ch || !canEditCharacter(c, ch)) return fail(c, "You can't change that character.");
    const custom = (ch.custom = ch.custom || {});
    const log = Array.isArray(custom.levelLog) ? custom.levelLog : [];
    const entry = log.pop();
    if (!entry) return fail(c, 'There is no level-up made at the table to undo.');
    const before = SheetCalc.calc(ch);
    const classes = tableClasses(ch);
    const k = classes.find(x => x.name === entry.className);
    if (k) {
      k.level -= 1;
      if (entry.prevSub !== undefined) k.sub = entry.prevSub;
    }
    custom.classes = cleanClasses(classes.filter(x => x.level > 0));
    if (custom.hpMax != null) custom.hpMax = Math.max(1, Number(custom.hpMax) - (entry.hp || 0));
    custom.scores = custom.scores || {};
    for (const [ab, prev] of Object.entries(entry.prevScores || {})) { if (prev === null) delete custom.scores[ab]; else custom.scores[ab] = prev; }
    if (entry.prevSkillProf) {
      custom.skillProf = custom.skillProf || {};
      for (const [sk, prev] of Object.entries(entry.prevSkillProf)) { if (prev === null) delete custom.skillProf[sk]; else custom.skillProf[sk] = prev; }
    }
    const featureIds = new Set(entry.features || []);
    custom.features = (custom.features || []).filter(f => !featureIds.has(f.id));
    const spellIds = new Set(entry.spells || []);
    custom.spells = (custom.spells || []).filter(s => !spellIds.has(s.id));
    for (const s of entry.forgot || []) restoreSpell(custom, s);
    for (const f of entry.forgotFeatures || []) custom.features.push(f);
    custom.levelLog = log;
    const t = ch.tokenId && state.tokens[ch.tokenId];
    const after = SheetCalc.calc(ch);
    if (t && t.hp) t.hp = { ...t.hp, max: after.hpMax, cur: Math.min(t.hp.cur, after.hpMax) };
    systemLog(`${custom.name || ch.name} undoes level ${before.level} (${entry.className} ${entry.classLevel}).`);
    characterChanged(ch);
  },

  // Level up: one more level in a class (existing or new), hit points by average or roll, the subclass,
  // SRD class features, an Ability Score Improvement or a feat, and new spells (with an optional swap).
  'character:levelup'(c, m) {
    const ch = state.characters[m.id];
    if (!ch || !canEditCharacter(c, ch)) return fail(c, "You can't level up that character.");
    const custom = (ch.custom = ch.custom || {});
    const before = SheetCalc.calc(ch);
    if (before.level >= 20) return fail(c, 'Already level 20.');
    const classes = tableClasses(ch);
    const wanted = str(m.className, 40);
    let k = classes.find(x => x.name.toLowerCase() === wanted.toLowerCase());
    if (!k) {
      const srd = srdClass(wanted);
      k = srd
        ? { name: srd.name, level: 0, hitDie: srd.hitDie, caster: srd.caster, ability: srd.castAbility, sub: '' }
        : { name: wanted || 'Adventurer', level: 0, hitDie: [6, 8, 10, 12].includes(Number(m.hitDie)) ? Number(m.hitDie) : 8, caster: CASTERS.includes(m.caster) ? m.caster : 'none', ability: ABILS.includes(m.ability) ? m.ability : '', sub: '' };
      classes.push(k);
    }
    k.level += 1;
    const logEntry = { at: Date.now(), className: k.name, classLevel: k.level, hp: 0, features: [], spells: [], prevScores: {}, forgot: [] };
    if (typeof m.sub === 'string' && m.sub.trim() && m.sub.trim() !== k.sub) { logEntry.prevSub = k.sub || ''; k.sub = str(m.sub, 60); }

    // Ability Score Improvement (+2 to one score or +1 to two, never above 20) or a feat (optionally with +1).
    const srd = srdClass(k.name);
    const asiHere = !srd || !!(srd.progression && srd.progression[k.level] && srd.progression[k.level].asi);
    const asi = m.asi && typeof m.asi === 'object' ? m.asi : null;
    const bumps = {};
    // Scores without temporary adjustments (a Belt of Giant Strength-style bonus stays on top).
    const scoreAdj = ab => (custom.adjustments || []).filter(a => a.active !== false && a.target === `score:${ab}`).reduce((s, a) => s + SheetCalc.parseValue(a.value).num, 0);
    const scoreNow = ab => before.abilities[ABILS.indexOf(ab)].score - scoreAdj(ab);
    const applyBumps = (inc, budget) => {
      let spent = 0;
      for (const [ab, v] of Object.entries(inc && typeof inc === 'object' ? inc : {})) {
        const n = Math.round(num(v, 0, 2, 0));
        if (!ABILS.includes(ab) || !n || spent + n > budget) continue;
        const cur = scoreNow(ab);
        const next = Math.min(20, cur + n);
        if (next === cur) continue;
        custom.scores = custom.scores || {};
        if (!(ab in logEntry.prevScores)) logEntry.prevScores[ab] = custom.scores[ab] != null && custom.scores[ab] !== '' ? custom.scores[ab] : null;
        custom.scores[ab] = next;
        bumps[ab] = (bumps[ab] || 0) + (next - cur);
        spent += n;
      }
    };
    let featName = '';
    if (asi && asiHere) {
      if (asi.mode === 'feat' && asi.feat && typeof asi.feat === 'object') {
        let fe = null;
        if (typeof asi.feat.entryId === 'string' && (c.isGM || state.options.shareChoices) && library.entries[asi.feat.entryId] && library.entries[asi.feat.entryId].kind === 'feat') {
          const e = library.entries[asi.feat.entryId];
          fe = cleanItem('features', { name: e.name, source: 'Feat', text: e.meta && e.meta.prereq ? `Prerequisite: ${e.meta.prereq}\n\n${e.text}` : e.text });
        } else if (str(asi.feat.name, 80)) {
          fe = cleanItem('features', { name: asi.feat.name, source: 'Feat', text: asi.feat.text });
        }
        if (fe) {
          const id = 'c-' + newId();
          (custom.features = custom.features || []).push({ id, ...fe });
          logEntry.features.push(id);
          featName = fe.name;
          // The spells the feat grants (Magic Initiate, Fey Touched...), with the ones the player picked.
          const parts = Origins.featParts(fe.name);
          for (const s of learnFeatSpells(custom, parts.feat, str(asi.featList, 20) || parts.list, asi.featSpells)) logEntry.spells.push(s.id);
        }
        applyBumps(asi.inc, 1); // half-feats give +1 to one score
      } else applyBumps(asi.inc, 2);
    }

    // Hit points: the hit die (rolled or average) plus CON (after any increase this level), at least 1.
    const conMod = SheetCalc.abilityMod(SheetCalc.calc(ch).abilities[2].score);
    let die;
    if (m.hp === 'roll') {
      const r = roll(`1d${k.hitDie}`);
      die = r.total;
      addLog({ type: 'roll', fromId: c.id, from: c.name, color: c.color, label: `${(custom.name || ch.name)}: hit points for ${k.name} ${k.level}`, private: false, ...r });
    } else {
      die = k.hitDie / 2 + 1;
    }
    // CON going up raises hit points for every earlier level too (5e: retroactive).
    const conRise = conMod - before.abilities[2].mod;
    const gain = Math.max(1, die + conMod) + conRise * before.level;
    const hpAdj = (custom.adjustments || []).filter(a => a.active !== false && a.target === 'hp-max').reduce((s, a) => s + SheetCalc.parseValue(a.value).num, 0);
    custom.hpMax = before.hpMax - hpAdj + gain;
    logEntry.hp = gain;
    custom.classes = cleanClasses(classes);

    // Class features from the SRD, when the class (and subclass) are SRD ones.
    const added = [];
    if (srd && m.features !== false) {
      const feats = [...(srd.levels[k.level] || []), ...subFeatures(srd, k.sub, k.level)];
      // A subclass chosen now that has features below this level (a subclass picked late
      // start at level 3 with level 1 and 2 subclass features): those come now too.
      if (logEntry.prevSub !== undefined) for (let lv = 1; lv < k.level; lv++) feats.push(...subFeatures(srd, k.sub, lv));
      logEntry.prevSkillProf = logEntry.prevSkillProf || {};
      const source = `${k.name} ${k.level}`;
      const track = ids => { logEntry.features.push(...ids); };
      for (const fe of feats) {
        // An ASI (or level 19's Epic Boon) taken above replaces the generic text.
        if (/^(Ability Score Improvement|Epic Boon)$/i.test(fe.n) && asi && asiHere) continue;
        // Features that ask for a choice (Fighting Style, Metamagic, Expertise, Favored Enemy…).
        const ids = applyChoiceFeature(custom, fe, pickedFor(m.choices, fe.n), source, logEntry.prevSkillProf);
        replaceOld(custom, fe, k.name, logEntry);
        track(ids);
        added.push(...ids.map(id => custom.features.find(f => f.id === id).name));
      }
      if (Array.isArray(srd.invocations)) {
        // Swap one invocation you know for another (allowed at every warlock level-up).
        const sw = m.swapInvocation && typeof m.swapInvocation === 'object' ? m.swapInvocation : null;
        if (sw) {
          const old = heroInvocations(custom).find(f => f.id === sw.out);
          const inv = srd.invocations.find(i => i.n === str(sw.in, 80));
          if (old && inv && !heroInvocations(custom).some(f => f.name === `Eldritch Invocation: ${inv.n}`)) {
            custom.features = custom.features.filter(f => f.id !== old.id);
            (logEntry.forgotFeatures = logEntry.forgotFeatures || []).push(old);
            const id = 'c-' + newId();
            custom.features.push({ id, name: `Eldritch Invocation: ${inv.n}`, source, text: inv.d });
            logEntry.features.push(id);
            added.push(`Eldritch Invocation: ${inv.n} (in place of ${old.name.replace(/^Eldritch Invocation: /, '')})`);
          }
        }
        // New invocations: up to what the warlock table allows at this level.
        const room = invocationsKnown(srd, k.level) - heroInvocations(custom).length;
        const known = new Set(heroInvocations(custom).map(f => f.name));
        const wanted2 = [...new Set((Array.isArray(m.invocations) ? m.invocations : []).map(n => str(n, 80)))];
        for (const n2 of wanted2.slice(0, Math.max(0, room))) {
          const inv = srd.invocations.find(i => i.n === n2);
          if (!inv || known.has(`Eldritch Invocation: ${inv.n}`)) continue;
          const id = 'c-' + newId();
          custom.features.push({ id, name: `Eldritch Invocation: ${inv.n}`, source, text: inv.d });
          logEntry.features.push(id);
          added.push(`Eldritch Invocation: ${inv.n}`);
        }
      }
    }
    // Subclass spells that are always prepared (Oath of Devotion Spells and so on): everything up to this level.
    const subSpells = (subclassOf(srd, k.sub) || {}).spells || [];
    if (subSpells.length) {
      const due = subSpells.filter(x => x.lv <= k.level).map(x => ({ srd: x.name }));
      const got = learnSpells(custom, due, `${k.sub}`, false);
      for (const s of got) { s.always = true; logEntry.spells.push(s.id); }
      if (got.length) added.push(`always prepared: ${got.map(s => s.name).join(', ')}`);
    }
    // A lineage's spell at character levels 3 and 5 (Drow: Faerie Fire, then Darkness).
    if (custom.lineage) {
      const got = lineageSpells(custom, custom.lineage, before.level + 1);
      for (const s of got) logEntry.spells.push(s.id);
      if (got.length) added.push(`from the ${custom.lineage} lineage: ${got.map(s => s.name).join(', ')}`);
    }
    // Homebrew features typed in during the level-up.
    for (const fe of (Array.isArray(m.extraFeatures) ? m.extraFeatures : []).slice(0, 10)) {
      const item = cleanItem('features', { ...fe, source: fe && fe.source ? fe.source : `${k.name} ${k.level}` });
      if (!item || !str(fe && fe.name, 80)) continue;
      const id = 'c-' + newId();
      (custom.features = custom.features || []).push({ id, ...item });
      logEntry.features.push(id);
      added.push(item.name);
    }

    // Spells: swap one out (bards, rangers, sorcerers and warlocks may, each level), then learn the new ones.
    if (m.swapOut) {
      const gone = forgetSpell(custom, ch, m.swapOut);
      if (gone) logEntry.forgot.push(gone);
    }
    const learned = learnSpells(custom, m.spells, `${k.name} ${k.level}`, c.isGM || state.options.shareChoices);
    for (const s of learned) logEntry.spells.push(s.id);

    custom.levelLog = [...(Array.isArray(custom.levelLog) ? custom.levelLog : []), logEntry].slice(-20);
    // Keep the extra hit points on the token too.
    const t = ch.tokenId && state.tokens[ch.tokenId];
    if (t && t.hp) t.hp = { ...t.hp, max: before.hpMax + gain, cur: Math.min(t.hp.cur + gain, before.hpMax + gain) };
    const bits = [`${gain} hit points`];
    if (Object.keys(bumps).length) bits.push(Object.entries(bumps).map(([ab, v]) => `+${v} ${ab}`).join(' and '));
    if (featName) bits.push(`the ${featName} feat`);
    if (added.length) bits.push(added.join(', '));
    if (learned.length) bits.push(`the spell${learned.length > 1 ? 's' : ''} ${learned.map(s => s.name).join(', ')}`);
    systemLog(`${custom.name || ch.name} reaches level ${before.level + 1} (${k.name} ${k.level}${k.sub && logEntry.prevSub !== undefined ? `, ${k.sub}` : ''}), gaining ${bits.join('; ')}.`);
    characterChanged(ch);
  },

  // Change a pick the rules let you change on a rest: a mastered weapon, Hunter's Prey, Defensive Tactics.
  'character:swapPick'(c, m) {
    const ch = state.characters[m.id];
    if (!ch || !canEditCharacter(c, ch)) return fail(c, "You can't change that character.");
    const custom = (ch.custom = ch.custom || {});
    const f = (custom.features || []).find(x => x.id === m.featureId);
    if (!f || !/^(Weapon Mastery|Hunter's Prey|Defensive Tactics): /.test(f.name)) return fail(c, "That can't be changed.");
    const to = str(m.to, 80);
    // Only the hero's own classes' lists (a rogue's weapons, not a fighter's).
    const mine = new Set(tableClasses(ch).map(k => k.name));
    let opts = null;
    for (const k of rulesNow().classes.filter(x => mine.has(x.name))) for (const levels of [k.levels, ...(k.subclasses || []).map(s => s.levels)]) for (const fe of Object.values(levels || {}).flat()) if (!opts && fe.choice && fe.choice.options.some(o => o.n === f.name)) opts = fe.choice.options;
    const pick = opts && opts.find(o => o.n === to);
    if (!pick) return fail(c, 'That option is not on the list.');
    if (custom.features.some(x => x.name === to)) return fail(c, 'You already have that.');
    const was = f.name;
    f.name = str(pick.n, 80);
    f.text = str(pick.d, 6000);
    systemLog(`${custom.name || ch.name} changes ${was.replace(/:.*/, '')}: ${was.replace(/^[^:]+:\s*/, '')} → ${f.name.replace(/^[^:]+:\s*/, '')}.`);
    characterChanged(ch);
  },

  'character:inspiration'(c, m) {
    const ch = state.characters[m.id];
    if (!ch || !canEditCharacter(c, ch)) return;
    ch.inspiration = !!m.value;
    broadcastCharacters();
    scheduleSave();
  },

  // --- homebrew library (GM only) ---
  'library:saveMonster'(c, m) {
    if (!c.isGM || !m.monster || typeof m.monster !== 'object') return;
    const id = typeof m.monster.id === 'string' && library.monsters[m.monster.id] ? m.monster.id : 'hb-' + newId();
    library.monsters[id] = cleanMonster(m.monster, id);
    saveLibrarySoon();
    broadcastLibrary();
    send(c, { type: 'library:saved', kind: 'monster', id });
  },

  'library:deleteMonster'(c, m) {
    if (!c.isGM || !library.monsters[m.id]) return;
    delete library.monsters[m.id];
    saveLibrarySoon();
    broadcastLibrary();
  },

  'library:saveEntry'(c, m) {
    if (!c.isGM || !m.entry || typeof m.entry !== 'object') return;
    const id = typeof m.entry.id === 'string' && library.entries[m.entry.id] ? m.entry.id : 'e-' + newId();
    library.entries[id] = cleanEntry(m.entry, id);
    saveLibrarySoon();
    broadcastLibrary();
    send(c, { type: 'library:saved', kind: 'entry', id });
  },

  'library:deleteEntry'(c, m) {
    if (!c.isGM || !library.entries[m.id]) return;
    delete library.entries[m.id];
    saveLibrarySoon();
    broadcastLibrary();
  },

  'library:share'(c, m) {
    if (!c.isGM) return;
    const e = libEntry(m.id);
    if (!e) return;
    addLog({ type: 'card', fromId: c.id, from: c.name, color: c.color, title: e.name, kind: e.kind, source: e.source, text: e.text });
  },

  // --- campaigns (GM): the whole table moves to the one you open ---
  'campaign:new'(c, m) {
    if (!c.isGM) return;
    if (campaigns.list.length >= 30) return fail(c, 'That is plenty of campaigns. Delete one first.');
    const name = str(m.name, 60) || 'New campaign';
    const id = 'c' + newId();
    const entry = { id, file: `campaign-${id}.json`, name };
    saveNow();
    const rules = cleanRulesSetting(m.rules) || defaultState().rules;
    writeJSON(campFile(entry), { ...defaultState(), name, players: {}, rules });
    campaigns.list.push(entry);
    switchCampaign(id);
  },
  'campaign:load'(c, m) {
    if (!c.isGM) return;
    if (!campaigns.list.some(x => x.id === m.id)) return fail(c, 'No such campaign.');
    if (m.id === campaigns.active) return;
    switchCampaign(m.id);
  },
  'campaign:delete'(c, m) {
    if (!c.isGM) return;
    const x = campaigns.list.find(y => y.id === m.id);
    if (!x) return;
    if (x.id === campaigns.active) return fail(c, 'Open another campaign first, then delete this one.');
    try { fs.renameSync(campFile(x), campFile(x) + '.deleted'); } catch { /* already gone */ }
    campaigns.list = campaigns.list.filter(y => y !== x);
    saveCampaigns();
    for (const other of clients) if (other.id && other.isGM) send(other, campaignsMessage());
  },
  // The rules this campaign plays by. Everyone's page reloads so sheets, level-ups and the Codex match.
  'rules:set'(c, m) {
    if (!c.isGM) return;
    const next = cleanRulesSetting(m.rules);
    if (!next) return;
    if (next.edition === '2024' && !Rules.book('srd52')) return fail(c, 'Read the books folder first: the 2024 rules come from the free SRD 5.2 there.');
    if (JSON.stringify(next) === JSON.stringify(state.rules)) return;
    const was = state.rules.edition;
    state.rules = next;
    if (was !== next.edition) systemLog(`This campaign now plays by the ${next.edition} rules.`);
    saveNow();
    for (const other of clients) if (other.id) send(other, { type: 'reload' });
  },
  // Read the PDFs in the books folder (only ones that changed). Takes a while: progress goes to the GM.
  async 'books:read'(c) {
    if (!c.isGM) return;
    if (booksBusy) return fail(c, 'Already reading the books.');
    booksBusy = true;
    const tell = msg => { for (const o of clients) if (o.id && o.isGM) send(o, { type: 'books', msg }); };
    try {
      const results = await bookReader.readBooks(BOOKS_DIR, BOOKS_OUT, tell);
      for (const o of clients) if (o.id && o.isGM) send(o, { type: 'books', done: true, results: results.map(r => ({ file: path.basename(r.file), kind: r.kind || '', title: r.title || '', error: r.error || '', counts: r.counts || null })) });
      for (const o of clients) if (o.id && o.isGM) send(o, booksMessage());
    } catch (e) {
      tell(`Couldn't read the books: ${e.message}`);
      for (const o of clients) if (o.id && o.isGM) send(o, { type: 'books', done: true, error: e.message, results: [] });
    } finally { booksBusy = false; }
    // A 2024 campaign picks up what was just read on everyone's next page load.
    if (state.rules.edition === '2024') for (const o of clients) if (o.id) send(o, { type: 'reload' });
  },
  'profile:delete'(c, m) {
    if (!c.isGM) return;
    const q = profileOf(m.id);
    if (!q || q.id === c.id) return;
    profiles.list = profiles.list.filter(y => y !== q);
    saveProfiles();
    // Their heroes stay, unclaimed, ready to give to someone else.
    for (const ch of Object.values(state.characters)) if (ch.owner === q.id) { ch.owner = null; syncOwnerEverywhere(ch); }
    for (const t of Object.values(state.tokens)) if (t.owner === q.id) t.owner = null;
    state.players = playersObject();
    broadcastCharacters();
    changed();
    broadcastPresence();
  },

  profile(c, m) {
    c.name = str(m.name, 40) || c.name;
    c.color = hexColor(m.color, c.color);
    const prof = profileOf(c.id);
    if (prof) { prof.name = c.name; prof.color = c.color; saveProfiles(); }
    state.players = playersObject();
    for (const other of clients) if (other.id === c.id) { other.name = c.name; other.color = c.color; }
    changed();
    broadcastPresence();
  },

  // --- map ---
  'map:update'(c, m) {
    if (!c.isGM) return fail(c, 'Only the GM can change the map.');
    const map = state.map;
    if (has(m, 'campaignName')) state.name = str(m.campaignName, 60) || state.name;
    if (has(m, 'image')) map.image = m.image === null ? null : imageUrl(m.image) || map.image;
    if (has(m, 'width')) map.width = Math.round(num(m.width, 100, 20000, map.width));
    if (has(m, 'height')) map.height = Math.round(num(m.height, 100, 20000, map.height));
    if (has(m, 'gridSize')) map.gridSize = num(m.gridSize, 10, 400, map.gridSize);
    if (has(m, 'offsetX')) map.offsetX = num(m.offsetX, -400, 400, map.offsetX);
    if (has(m, 'offsetY')) map.offsetY = num(m.offsetY, -400, 400, map.offsetY);
    if (has(m, 'showGrid')) map.showGrid = !!m.showGrid;
    if (has(m, 'gridColor')) map.gridColor = m.gridColor === 'light' ? 'light' : 'dark';
    changed();
  },

  // --- maps (scenes), GM only: each has its own picture, grid, tokens, walls and fog ---
  'scene:add'(c, m) {
    if (!c.isGM) return fail(c, 'Only the GM can add maps.');
    if (state.sceneList.length >= 40) return fail(c, 'That is plenty of maps (40). Delete one you no longer need.');
    const id = newId();
    state.sceneList.push({ id, name: str(m.name, 40) || `Map ${state.sceneList.length + 1}` });
    state.scenes[id] = blankScene();
    switchScene(id, m.bring !== false);
    sceneChanged();
  },
  // A copy of this map's picture, grid and walls (no tokens, fog or templates), ready to be a second floor or a variant.
  'scene:copy'(c, m) {
    if (!c.isGM) return fail(c, 'Only the GM can add maps.');
    if (state.sceneList.length >= 40) return fail(c, 'That is plenty of maps (40). Delete one you no longer need.');
    const id = newId();
    const here = state.sceneList.find(s => s.id === state.sceneId);
    state.sceneList.push({ id, name: str(m.name, 40) || `${here ? here.name : 'Map'} copy` });
    const s = blankScene();
    s.map = JSON.parse(JSON.stringify(state.map));
    s.walls = JSON.parse(JSON.stringify(state.walls)).map(w => ({ ...w, id: newId() }));
    s.fog.enabled = state.fog.enabled; s.fog.explore = !!state.fog.explore; s.fog.sight = state.fog.sight;
    s.lighting = { ...state.lighting };
    s.lights = JSON.parse(JSON.stringify(state.lights)).map(l => ({ ...l, id: newId() }));
    state.scenes[id] = s;
    switchScene(id, m.bring !== false);
    sceneChanged();
  },
  'scene:switch'(c, m) {
    if (!c.isGM) return fail(c, 'Only the GM can change the map.');
    if (typeof m.id !== 'string' || !state.scenes[m.id]) return;
    switchScene(m.id, m.bring !== false);
    sceneChanged();
  },
  'scene:rename'(c, m) {
    if (!c.isGM) return;
    const s = state.sceneList.find(x => x.id === m.id);
    if (!s) return;
    s.name = str(m.name, 40) || s.name;
    changed();
  },
  'scene:delete'(c, m) {
    if (!c.isGM) return;
    if (m.id === state.sceneId) return fail(c, "Switch to another map first. You can't remove the one the table is on.");
    if (!state.scenes[m.id]) return;
    delete state.scenes[m.id];
    state.sceneList = state.sceneList.filter(s => s.id !== m.id);
    changed();
  },
  'scene:move'(c, m) {
    if (!c.isGM) return;
    const i = state.sceneList.findIndex(s => s.id === m.id);
    const j = i + (m.dir === 'up' ? -1 : 1);
    if (i < 0 || j < 0 || j >= state.sceneList.length) return;
    [state.sceneList[i], state.sceneList[j]] = [state.sceneList[j], state.sceneList[i]];
    changed();
  },

  // --- saved encounters, GM only ---
  // Saves the monsters on this map (or just the tokens named in m.ids) as a group that keeps its formation.
  'encounter:save'(c, m) {
    if (!c.isGM) return fail(c, 'Only the GM can save encounters.');
    if (state.encounters.length >= 60) return fail(c, 'That is plenty of encounters (60). Delete one you no longer need.');
    const party = new Set(partyTokens().map(t => t.id));
    const pick = Array.isArray(m.ids) ? m.ids.filter(id => typeof id === 'string' && state.tokens[id]).map(id => state.tokens[id]) : Object.values(state.tokens);
    const toks = pick.filter(t => !party.has(t.id) && !t.owner).slice(0, 40);
    if (!toks.length) return fail(c, 'There are no monsters on this map to save. Place some from the Bestiary first.');
    const g = state.map.gridSize || 70;
    const x0 = Math.min(...toks.map(t => t.x)), y0 = Math.min(...toks.map(t => t.y));
    const members = toks.map(t => ({
      name: t.name.replace(/ \d+$/, '') || t.name, color: t.color, size: t.size, image: t.image || null,
      hp: t.hp ? t.hp.max : 0, ac: t.ac == null ? null : t.ac, monster: t.monster || null,
      initMod: Number.isFinite(t.initMod) ? t.initMod : 0, hidden: !!t.hidden, count: 1,
      dx: Math.round(((t.x - x0) / g) * 100) / 100, dy: Math.round(((t.y - y0) / g) * 100) / 100,
    }));
    state.encounters.push({ id: newId(), name: str(m.name, 60) || `Encounter ${state.encounters.length + 1}`, members });
    changed();
  },
  // Rename it, change how many of each (a number, or dice like 2d4), or drop a member.
  'encounter:update'(c, m) {
    if (!c.isGM) return;
    const e = state.encounters.find(x => x.id === m.id);
    if (!e) return;
    if (has(m, 'name')) e.name = str(m.name, 60) || e.name;
    if (Array.isArray(m.members)) {
      e.members = e.members.map((mem, i) => {
        const upd = m.members[i];
        if (!upd || typeof upd !== 'object') return mem;
        if (upd.remove) return null;
        return has(upd, 'count') ? { ...mem, count: cleanCount(upd.count) } : mem;
      }).filter(Boolean);
      if (!e.members.length) state.encounters = state.encounters.filter(x => x !== e);
    }
    changed();
  },
  'encounter:delete'(c, m) {
    if (!c.isGM) return;
    state.encounters = state.encounters.filter(x => x.id !== m.id);
    changed();
  },
  // Drops the group on the map around (x, y), keeping its formation. Counts like 2d4 are rolled now.
  'encounter:spawn'(c, m) {
    if (!c.isGM) return fail(c, 'Only the GM can place encounters.');
    const e = state.encounters.find(x => x.id === m.id);
    if (!e) return;
    const { g, ox, oy } = gridOrigin();
    const w = Math.max(...e.members.map(x => x.dx + Math.max(1, x.size))), h = Math.max(...e.members.map(x => x.dy + Math.max(1, x.size)));
    const px = num(m.x, -100000, 100000, state.map.width / 2) - (w * g) / 2, py = num(m.y, -100000, 100000, state.map.height / 2) - (h * g) / 2;
    const taken = Object.values(state.tokens).map(t => ({ x: t.x, y: t.y, a: t.size * g }));
    const free = (x, y, b) => !taken.some(t => x < t.x + t.a - 1 && t.x < x + b - 1 && y < t.y + t.a - 1 && t.y < y + b - 1);
    let placed = 0;
    // Roll every count first, so two members with the same name (two goblins saved apart) are numbered as one group.
    const rolled = e.members.map(mem => rollCount(mem.count));
    const sameName = mem => e.members.reduce((sum, x, i) => sum + (x.name === mem.name ? rolled[i] : 0), 0);
    for (const [mi, mem] of e.members.entries()) {
      const n = rolled[mi];
      const baseName = mem.name;
      const crowd = sameName(mem);
      let already = Object.values(state.tokens).filter(t => t.name === baseName || t.name.startsWith(baseName + ' ')).length;
      const step = mem.size < 1 ? g / 2 : g, size = mem.size;
      const sx = ox + Math.round((px + mem.dx * g - ox) / step) * step, sy = oy + Math.round((py + mem.dy * g - oy) / step) * step;
      for (let i = 0; i < n && placed < 60; i++) {
        let spot = null;
        const stride = Math.max(1, size) * g;
        search: for (let ring = 0; ring < 8; ring++) {
          for (let ddx = -ring; ddx <= ring; ddx++) for (let ddy = -ring; ddy <= ring; ddy++) {
            if (Math.max(Math.abs(ddx), Math.abs(ddy)) !== ring) continue;
            const x = sx + ddx * stride, y = sy + ddy * stride;
            if (free(x, y, size * g)) { spot = { x, y }; break search; }
          }
        }
        if (!spot) spot = { x: sx, y: sy };
        taken.push({ x: spot.x, y: spot.y, a: size * g });
        already++;
        const hp = mem.hp > 0 ? { cur: mem.hp, max: mem.hp, temp: 0 } : null;
        const t = {
          id: newId(), name: crowd > 1 || already > 1 ? `${baseName} ${already}` : baseName, color: hexColor(mem.color, '#7b2a1f'), size,
          image: imageUrl(mem.image), x: Math.round(spot.x), y: Math.round(spot.y), owner: null, hidden: !!mem.hidden || !!m.hidden,
          hp, ac: mem.ac == null ? null : mem.ac, conditions: [], exhaustion: 0, monster: mem.monster || null, initMod: mem.initMod || 0,
        };
        state.tokens[t.id] = t;
        if (m.initiative) addInitiative(c, { name: t.name, mod: mem.initMod, token: t, hidden: t.hidden });
        placed++;
      }
    }
    if (!placed) return fail(c, 'That encounter has no creatures to place (its counts rolled zero).');
    changed();
  },

  // --- tokens ---
  'token:add'(c, m) {
    if (!c.isGM) return fail(c, 'Only the GM can place tokens.');
    const t = {
      id: newId(),
      name: str(m.name, 40) || 'Token',
      color: hexColor(m.color, '#888888'),
      size: num(m.size, 0.5, 6, 1),
      image: imageUrl(m.image),
      x: num(m.x, -100000, 100000, 0),
      y: num(m.y, -100000, 100000, 0),
      owner: c.isGM ? validOwner(m.owner) : c.id,
      hidden: c.isGM ? !!m.hidden : false,
      hp: cleanHp(m.hp),
      ac: m.ac === '' || m.ac == null ? null : Math.round(num(m.ac, 0, 50, 10)),
      conditions: [],
      exhaustion: 0,
      monster: c.isGM && typeof m.monster === 'string' && /^[a-z0-9-]{1,60}$/.test(m.monster) ? m.monster : null,
      ...(c.isGM && m.senses ? { senses: str(m.senses, 200) } : {}), // the stat block's senses (darkvision 60 ft....)
      ...(c.isGM && has(m, 'initMod') ? { initMod: Math.round(num(m.initMod, -20, 20, 0)) } : {}), // kept so a saved encounter can roll initiative later
    };
    state.tokens[t.id] = t;
    if (m.initiative) addInitiative(c, { name: t.name, mod: m.initMod, token: t, hidden: t.hidden });
    changed();
  },

  // A creature a hero summons (Summon Fiend's spirit...): its player may place it, owned by them, near the hero.
  'token:summon'(c, m) {
    const ch = state.characters[m.charId];
    if (!ch || !canEditCharacter(c, ch)) return fail(c, "You can't summon for that hero.");
    const owner = c.isGM ? ch.owner || null : c.id;
    const theirs = Object.values(state.tokens).filter(t => t.summonedBy === ch.id);
    if (theirs.length >= 8) return fail(c, 'That hero already has eight summoned creatures on the map.');
    const near = ch.tokenId && state.tokens[ch.tokenId];
    const grid = state.map.gridSize || 70;
    const t = {
      id: newId(), name: str(m.name, 60) || 'Summoned creature', color: hexColor(m.color, '#6b4fa0'),
      size: num(m.size, 0.5, 6, 1), image: imageUrl(m.image),
      x: near ? near.x + grid : num(m.x, -100000, 100000, 0), y: near ? near.y : num(m.y, -100000, 100000, 0),
      owner, hidden: false, hp: cleanHp({ cur: m.hp, max: m.hp }), ac: Math.round(num(m.ac, 0, 50, 10)),
      conditions: [], exhaustion: 0, monster: typeof m.monster === 'string' && /^[a-z0-9-]{1,60}$/.test(m.monster) ? m.monster : null, summonedBy: ch.id,
      ...(m.senses ? { senses: str(m.senses, 200) } : {}),
    };
    state.tokens[t.id] = t;
    systemLog(`${(ch.custom && ch.custom.name) || ch.name} summons ${t.name}.`);
    changed();
  },
  // A druid takes a form (Bear Form): the token shows it and its AC, and the druid gains its temporary hit points.
  'token:shape'(c, m) {
    const ch = state.characters[m.charId];
    if (!ch || !canEditCharacter(c, ch)) return fail(c, "You can't change that hero.");
    const t = ch.tokenId && state.tokens[ch.tokenId];
    if (!t) return fail(c, 'Put the hero on the map first.');
    if (m.revert) { delete t.shape; systemLog(`${(ch.custom && ch.custom.name) || ch.name} returns to their true form.`); }
    else {
      const form = m.form && typeof m.form === 'object' ? m.form : {};
      t.shape = { name: str(form.name, 40) || 'Wild Shape', ac: Math.round(num(form.ac, 0, 50, 10)), ...(form.senses ? { senses: str(form.senses, 200) } : {}) };
      const temp = Math.round(num(form.temp, 0, 999, 0));
      if (t.hp) t.hp.temp = Math.max(t.hp.temp || 0, temp);
      systemLog(`${(ch.custom && ch.custom.name) || ch.name} takes ${t.shape.name}${temp ? ` (${temp} temporary hit points)` : ''}.`);
    }
    placeOrSyncToken(ch, { place: false });
    changed();
  },

  'token:hp'(c, m) {
    const t = state.tokens[m.id];
    if (!t || !canControlToken(c, t)) return fail(c, "You can't change that token's hit points.");
    const hp = t.hp ? { ...t.hp } : { cur: 0, max: 0, temp: 0 };
    const wasCur = hp.cur;
    if (has(m, 'max')) {
      const wasFull = hp.cur >= hp.max;
      hp.max = Math.round(num(m.max, 0, 9999, hp.max));
      hp.cur = wasFull ? hp.max : Math.min(hp.cur, hp.max); // a full creature stays full when its max changes
    }
    if (has(m, 'cur')) hp.cur = Math.round(num(m.cur, 0, 9999, hp.cur));
    if (has(m, 'temp')) hp.temp = Math.round(num(m.temp, 0, 999, hp.temp));
    hp.cur = Math.min(Math.max(0, hp.cur), hp.max);
    t.hp = hp.max > 0 ? hp : null;
    const damage = Math.round(num(m.damage, 0, 9999, 0));
    const heal = Math.round(num(m.heal, 0, 9999, 0));
    if (t.hp && (damage || heal)) {
      const note = changeHp(t, { damage, heal, crit: !!m.crit });
      hpLog([{ t, kind: damage ? 'damage' : 'heal', amount: damage || heal, note }]);
      flushConc();
    } else if (t.hp && wasCur !== t.hp.cur) {
      // Typed straight into the box: still falls unconscious at 0, or wakes up above it.
      const note = hpFollowUp(t, wasCur, {});
      if (note) systemLog(`${t.name} ${note}.`, null, !!t.hidden);
    }
    changed();
  },

  // Damage or healing from a roll in the chat, on one or more tokens at once: [{ id, amount, kind: damage|heal }].
  'hp:apply'(c, m) {
    const done = [];
    for (const it of (Array.isArray(m.items) ? m.items : []).slice(0, 40)) {
      const t = it && typeof it.id === 'string' ? state.tokens[it.id] : null;
      if (!t || !t.hp || !t.hp.max || !canControlToken(c, t)) continue;
      const amount = Math.round(num(it.amount, 0, 9999, 0));
      if (!amount) continue;
      const kind = it.kind === 'heal' ? 'heal' : 'damage';
      const note = changeHp(t, kind === 'heal' ? { heal: amount } : { damage: amount, crit: !!m.crit });
      done.push({ t, kind, amount, note });
    }
    if (!done.length) return fail(c, 'None of those tokens are yours to change, or they have no hit points set.');
    hpLog(done, str(m.label, 60));
    flushConc();
    changed();
  },

  // Death saves: the table rolls them (10 or more is a success; a 20 brings them back with 1 hit point; a 1 counts twice).
  'token:deathSave'(c, m) {
    const t = state.tokens[m.id];
    if (!t || !canControlToken(c, t)) return fail(c, "You can't roll for that token.");
    if (!t.hp || t.hp.cur > 0) return fail(c, `${t.name} isn't at 0 hit points.`);
    const d = t.death || { s: 0, f: 0 };
    if (d.f >= 3) return fail(c, `${t.name} is dead.`);
    if (d.stable) return fail(c, `${t.name} is stable.`);
    if (!allowRate(c, 'roll')) return fail(c, `Slow down: at most ${RATE.roll.n} rolls a minute.`);
    const r = roll('1d20');
    const n = r.total;
    let result;
    if (n === 20) {
      t.hp = { ...t.hp, cur: 1 };
      delete t.death;
      if (t.autoDown) { dropCond(t, 'unconscious'); delete t.autoDown; }
      result = 'Natural 20: back up with 1 hit point!';
    } else {
      if (n === 1) d.f = Math.min(3, d.f + 2);
      else if (n >= 10) d.s += 1;
      else d.f += 1;
      if (d.f >= 3) result = 'Third failure: dead.';
      else if (d.s >= 3) { d.stable = true; result = 'Third success: stable.'; }
      else result = `${n >= 10 ? 'Success' : 'Failure'}: ${d.s} success${d.s === 1 ? '' : 'es'}, ${d.f} failure${d.f === 1 ? '' : 's'}.`;
      t.death = d;
    }
    addLog({ type: 'roll', fromId: c.id, from: c.name, color: c.color, label: `${t.name}: death save`, private: !!t.hidden, note: result, ...r });
    changed();
  },
  // The GM (or the hero's player) setting the boxes by hand.
  'token:death'(c, m) {
    const t = state.tokens[m.id];
    if (!t || !canControlToken(c, t)) return;
    if (m.clear) delete t.death;
    else {
      t.death = { s: Math.round(num(m.s, 0, 3, 0)), f: Math.round(num(m.f, 0, 3, 0)) };
      if (t.death.s >= 3) t.death.stable = true;
    }
    changed();
  },

  'token:conditions'(c, m) {
    const t = state.tokens[m.id];
    if (!t || !canControlToken(c, t)) return fail(c, "You can't change that token's conditions.");
    if (Array.isArray(m.conditions)) t.conditions = CONDITIONS.filter(k => m.conditions.includes(k));
    if (!t.conditions.includes('concentrating')) delete t.conc;
    if (!t.conditions.includes('unconscious')) delete t.autoDown;
    if (has(m, 'exhaustion')) t.exhaustion = Math.round(num(m.exhaustion, 0, 6, 0));
    changed();
  },

  'token:move'(c, m) {
    const t = state.tokens[m.id];
    if (!t || !canControlToken(c, t)) return;
    const nx = num(m.x, -100000, 100000, t.x);
    const ny = num(m.y, -100000, 100000, t.y);
    // Players can't walk through closed walls or doors (the GM can put tokens anywhere).
    if (!c.isGM && state.walls.length) {
      const a = tokenCenter(t);
      const half = (t.size * state.map.gridSize) / 2;
      if (lineBlocked(a.x, a.y, nx + half, ny + half)) {
        send(c, { type: 'state', state: viewFor(c) });
        return fail(c, 'A wall is in the way.');
      }
    }
    t.x = nx;
    t.y = ny;
    if (exploreFrom(t)) fogChanged();
    changed();
  },

  'token:update'(c, m) {
    const t = state.tokens[m.id];
    if (!t || !canControlToken(c, t)) return fail(c, "You can't edit that token.");
    if (has(m, 'name')) t.name = str(m.name, 40) || t.name;
    if (has(m, 'color')) t.color = hexColor(m.color, t.color);
    if (has(m, 'size')) t.size = num(m.size, 0.5, 6, t.size);
    if (has(m, 'image')) t.image = m.image === null ? null : imageUrl(m.image) || t.image;
    if (has(m, 'ac')) t.ac = m.ac === '' || m.ac == null ? null : Math.round(num(m.ac, 0, 50, t.ac || 10));
    if (c.isGM && has(m, 'owner')) {
      t.owner = validOwner(m.owner);
      // Handing a hero's token to a player hands them the hero sheet too.
      const ch = Object.values(state.characters).find(x => x.tokenId === t.id);
      if (ch && ch.owner !== t.owner) { ch.owner = t.owner; syncOwnerEverywhere(ch); scheduleSave(); broadcastCharacters(); }
    }
    if (c.isGM && has(m, 'hidden')) t.hidden = !!m.hidden;
    // What a creature carries or sees by: a light (a preset, radii in feet, or none) and darkvision (feet, or the sheet's own).
    let looks = false;
    if (c.isGM && has(m, 'light')) {
      const p = typeof m.light === 'string' ? LIGHT_PRESETS[m.light] : null;
      if (p) { t.light = carriedLight(p); if (p.spell != null && !t.hidden) { const c0 = tokenCenter(t); dispelNote(c, p.name, dispelTouched(p.kind, p.spell, { ...c0, r: p.dim * ftToPx() }, t.id)); } }
      else if (m.light && typeof m.light === 'object') { const b = Math.round(num(m.light.bright, 0, 500, 20)); t.light = { bright: b, dim: Math.max(b, Math.round(num(m.light.dim, 0, 1000, b * 2))), name: 'Light' }; }
      else delete t.light;
      delete t.lightOff;
      looks = true;
    }
    if (c.isGM && has(m, 'darkvision')) {
      if (m.darkvision === null || m.darkvision === '') delete t.darkvision; else t.darkvision = Math.round(num(m.darkvision, 0, 500, 0));
      looks = true;
    }
    // Blindsight, truesight or Devil's Sight: how far it sees through any darkness (blank = the sheet or stat block's own).
    if (c.isGM && has(m, 'clearSight')) {
      if (m.clearSight === null || m.clearSight === '') delete t.clearSight; else t.clearSight = Math.round(num(m.clearSight, 0, 500, 0));
      looks = true;
    }
    if (looks) return lookAgain();
    changed();
  },

  'token:delete'(c, m) {
    const t = state.tokens[m.id];
    if (!t || !c.isGM) return;
    delete state.tokens[t.id];
    for (const e of state.initiative.entries) if (e.tokenId === t.id) e.tokenId = null;
    changed();
  },

  // --- fog of war (GM only) ---
  'fog:toggle'(c, m) {
    if (!c.isGM) return;
    state.fog.enabled = !!m.enabled;
    fogChanged();
  },
  // Heroes clear the fog as they explore (and how far they see).
  'fog:explore'(c, m) {
    if (!c.isGM) return;
    if (has(m, 'enabled')) state.fog.explore = !!m.enabled;
    if (has(m, 'sight')) state.fog.sight = [0, 30, 60, 120].includes(Number(m.sight)) ? Number(m.sight) : 60;
    exploredFrom.clear();
    // Turning it on: each hero's token sees from where it stands now.
    if (state.fog.explore) for (const t of Object.values(state.tokens)) exploreFrom(t);
    fogChanged();
    scheduleSave();
  },
  // The Scene tab's Vision: four ready-made ways to see this map, set in one go.
  //   open: no fog · fog: the GM paints it · explore: heroes clear it, and see creatures, by line of sight · lit: explore plus lighting.
  'vision:mode'(c, m) {
    if (!c.isGM) return;
    const modes = { open: [false, false, false, false], fog: [true, false, false, false], explore: [true, true, true, false], lit: [true, true, true, true] };
    const v = modes[m.mode];
    if (!v) return;
    const wasLit = lightingOn();
    [state.fog.enabled, state.fog.explore, state.lighting.los, state.lighting.enabled] = v;
    // With lighting, light and darkvision decide how far a hero sees; without it, explore needs a distance again.
    if (m.mode === 'lit') state.fog.sight = 0;
    else if (m.mode === 'explore' && wasLit && !state.fog.sight) state.fog.sight = 60;
    exploredFrom.clear();
    if (state.fog.enabled && state.fog.explore) for (const t of Object.values(state.tokens)) exploreFrom(t);
    fogChanged();
  },

  'fog:rect'(c, m) {
    if (!c.isGM) return;
    const x0 = int(m.x0, -1000, 1000), x1 = int(m.x1, -1000, 1000);
    const y0 = int(m.y0, -1000, 1000), y1 = int(m.y1, -1000, 1000);
    if ([x0, x1, y0, y1].includes(null)) return;
    const [ax, bx] = x0 <= x1 ? [x0, x1] : [x1, x0];
    const [ay, by] = y0 <= y1 ? [y0, y1] : [y1, y0];
    // Squares are painted as one rectangle shape, so they stack in order with circles and brush strokes.
    const { g, ox, oy } = gridOrigin();
    addFogShape(c, { op: m.reveal ? 'reveal' : 'hide', kind: 'rect', x0: ox + ax * g, y0: oy + ay * g, x1: ox + (bx + 1) * g, y1: oy + (by + 1) * g });
  },

  // A circle or brush stroke of fog revealed or covered.
  'fog:shape'(c, m) {
    if (!c.isGM) return;
    const op = m.op === 'hide' ? 'hide' : 'reveal';
    const coord = v => num(v, -100000, 100000, null);
    if (m.kind === 'circle') {
      const x = coord(m.x), y = coord(m.y), r = num(m.r, 1, 20000, null);
      if ([x, y, r].includes(null)) return;
      addFogShape(c, { op, kind: 'circle', x: Math.round(x), y: Math.round(y), r: Math.round(r) });
    } else if (m.kind === 'line') {
      const pts = (Array.isArray(m.pts) ? m.pts : []).slice(0, 400)
        .map(p => (Array.isArray(p) ? [coord(p[0]), coord(p[1])] : [null, null]))
        .filter(p => p[0] !== null && p[1] !== null).map(p => [Math.round(p[0]), Math.round(p[1])]);
      const w = num(m.w, 4, 5000, null);
      if (!pts.length || w === null) return;
      addFogShape(c, { op, kind: 'line', pts, w: Math.round(w) });
    }
  },

  // --- walls and doors (GM only) ---
  'wall:add'(c, m) {
    if (!c.isGM) return;
    const list = (Array.isArray(m.segments) ? m.segments : []).slice(0, 200);
    let added = 0;
    for (const s of list) {
      if (!Array.isArray(s) || s.length !== 4) continue;
      const v = s.map(n => num(n, -100000, 100000, null));
      if (v.includes(null) || (v[0] === v[2] && v[1] === v[3])) continue;
      if (state.walls.length >= 3000) { fail(c, 'This map already has 3000 walls.'); break; }
      state.walls.push({ id: newId(), x0: Math.round(v[0]), y0: Math.round(v[1]), x1: Math.round(v[2]), y1: Math.round(v[3]), door: !!m.door, open: false });
      added++;
    }
    if (added) changed();
  },
  // Move wall ends (the GM drags a corner): items are [{ id, x0, y0, x1, y1 }].
  'wall:update'(c, m) {
    if (!c.isGM) return;
    let moved = false;
    for (const it of (Array.isArray(m.items) ? m.items : []).slice(0, 200)) {
      const w = it && state.walls.find(x => x.id === it.id);
      if (!w) continue;
      const v = ['x0', 'y0', 'x1', 'y1'].map(k => num(it[k], -100000, 100000, null));
      if (v.includes(null) || (v[0] === v[2] && v[1] === v[3])) continue;
      [w.x0, w.y0, w.x1, w.y1] = v.map(Math.round);
      moved = true;
    }
    if (moved) doorChanged();
  },
  'wall:delete'(c, m) {
    if (!c.isGM) return;
    const ids = new Set(Array.isArray(m.ids) ? m.ids : [m.id]);
    const before = state.walls.length;
    state.walls = state.walls.filter(w => !ids.has(w.id));
    if (state.walls.length !== before) changed();
  },
  // The GM makes a wall a door (or not), opens, closes and locks it. A player may open or close an unlocked door
  // when one of their heroes stands close to it. A locked door is shut for them; only the GM unlocks it.
  'wall:door'(c, m) {
    const w = state.walls.find(x => x.id === m.id);
    if (!w) return;
    if (!c.isGM) {
      if (!w.door || !has(m, 'open')) return;
      if (w.locked) return fail(c, 'The door is locked.');
      const mine = Object.values(state.tokens).filter(t => t.owner === c.id && !t.hidden);
      const reach = t => (t.size * state.map.gridSize) / 2 + state.map.gridSize * 1.25;
      const near = mine.some(t => { const p = tokenCenter(t); return distToSegment(p.x, p.y, w.x0, w.y0, w.x1, w.y1) <= reach(t); });
      if (!near) return fail(c, 'You are too far from the door.');
      w.open = !!m.open;
      return doorChanged();
    }
    if (has(m, 'door')) { w.door = !!m.door; if (!w.door) { w.open = false; w.locked = false; } }
    if (has(m, 'locked') && w.door) { w.locked = !!m.locked; if (w.locked) w.open = false; }
    if (has(m, 'open') && w.door && !(w.locked && m.open)) w.open = !!m.open; // not even the GM opens a locked door: unlock it first
    doorChanged();
  },
  'wall:clear'(c) {
    if (!c.isGM) return;
    state.walls = [];
    changed();
  },

  // --- dynamic lighting (GM only) ---
  'lighting:set'(c, m) {
    if (!c.isGM) return;
    if (has(m, 'enabled')) state.lighting.enabled = !!m.enabled;
    if (has(m, 'ambient') && AMBIENT_LEVEL[m.ambient] != null) state.lighting.ambient = m.ambient;
    lookAgain();
  },
  // A light on the map: a preset (torch, lantern...) or its own radii in feet. x and y are map pixels.
  'light:add'(c, m) {
    if (!c.isGM) return fail(c, 'Only the GM can place lights.');
    if (state.lights.length >= 200) return fail(c, 'That is plenty of lights (200).');
    const p = LIGHT_PRESETS[m.preset] || null;
    const bright = Math.round(num(m.bright, 0, 500, p ? p.bright : 20));
    const dim = Math.max(bright, Math.round(num(m.dim, 0, 1000, p ? p.dim : bright * 2)));
    const light = { id: newId(), x: Math.round(num(m.x, -100000, 100000, 0)), y: Math.round(num(m.y, -100000, 100000, 0)), bright, dim, name: str(m.name, 30) || (p ? p.name : 'Light') };
    if ((p && p.kind === 'darkness') || m.kind === 'darkness') { light.kind = 'darkness'; light.bright = light.dim; if (!p && !m.name) light.name = 'Darkness'; }
    if (p && p.spell != null) {
      light.spell = p.spell;
      dispelNote(c, light.name, dispelTouched(light.kind, p.spell, { x: light.x, y: light.y, r: light.dim * ftToPx() }));
    }
    state.lights.push(light);
    lookAgain();
  },
  // A hero's own light: a player lights a candle, torch, lantern or Light spell on their hero, or puts it out and relights it.
  'token:light'(c, m) {
    const t = state.tokens[m.id];
    if (!t || !canControlToken(c, t)) return;
    if (m.preset === 'off') { if (!t.light) return; t.lightOff = true; }
    else if (m.preset === 'on') { if (!t.light) return; delete t.lightOff; }
    else {
      const p = (c.isGM || SELF_LIGHTS.includes(m.preset)) && LIGHT_PRESETS[m.preset];
      if (!p) return;
      t.light = carriedLight(p);
      delete t.lightOff;
      if (p.spell != null && !t.hidden) dispelNote(c, p.name, dispelTouched(p.kind, p.spell, { ...tokenCenter(t), r: p.dim * ftToPx() }, t.id));
    }
    lookAgain();
  },
  'light:delete'(c, m) {
    if (!c.isGM) return;
    const before = state.lights.length;
    state.lights = state.lights.filter(l => l.id !== m.id);
    if (state.lights.length !== before) lookAgain();
  },
  'light:clear'(c) {
    if (!c.isGM) return;
    state.lights = [];
    lookAgain();
  },

  'fog:all'(c, m) {
    if (!c.isGM) return;
    fogSet.clear();
    state.fog.shapes = [];
    if (m.reveal) {
      const { g, ox, oy } = gridOrigin();
      const cols = Math.ceil((state.map.width - ox) / g);
      const rows = Math.ceil((state.map.height - oy) / g);
      if ((cols + 2) * (rows + 2) > 40000) return fail(c, 'This map has too many squares to reveal at once.');
      for (let x = -1; x <= cols; x++) for (let y = -1; y <= rows; y++) fogSet.add(`${x},${y}`);
    }
    fogChanged();
  },

  // --- dice & chat ---
  roll(c, m) {
    if (!allowRate(c, 'roll')) return fail(c, `Slow down: at most ${RATE.roll.n} rolls a minute.`);
    let r;
    try { r = roll(m.expr); } catch (e) { return fail(c, e.message); }
    const entry = { type: 'roll', fromId: c.id, from: c.name, color: c.color, label: str(m.label, 60), private: !!m.private, ...r };
    // What kind of roll: an attack (checked against its targets' AC), damage or healing (with Apply buttons), or anything else.
    const kind = ['attack', 'damage', 'heal'].includes(m.kind) ? m.kind : '';
    if (kind) entry.kind = kind;
    if (kind === 'damage' && m.crit) entry.crit2 = true; // critical-hit damage: a hero hit while down fails two death saves
    // Targets: the tokens the roller marked (ones they can see). An attack shows Hit or Miss against each one.
    if (kind && Array.isArray(m.targets)) {
      const seen = c.isGM ? null : viewFor(c).tokens;
      const targets = [];
      for (const id of m.targets.slice(0, 12)) {
        const t = typeof id === 'string' && state.tokens[id];
        if (!t || (seen && !seen[id])) continue;
        const one = { id: t.id, name: t.name, party: !!t.owner };
        if (kind === 'attack' && t.ac != null) {
          one.ac = t.ac;
          one.hit = r.crit === 'nat20' ? true : r.crit === 'nat1' ? false : r.total >= t.ac;
        }
        targets.push(one);
      }
      if (targets.length) entry.targets = targets;
    }
    // The damage that goes with an attack, so the card can offer it (doubled on a natural 20).
    if (kind === 'attack' && typeof m.dmg === 'string' && /^[0-9d+\-]{1,40}$/i.test(m.dmg.replace(/\s+/g, ''))) {
      entry.dmg = m.dmg.replace(/\s+/g, '');
      entry.dmgLabel = str(m.dmgLabel, 60);
    }
    // A concentration save: fail it and the spell ends.
    if (typeof m.conc === 'string' && state.tokens[m.conc] && canControlToken(c, state.tokens[m.conc])) {
      const t = state.tokens[m.conc];
      const dc = Math.round(num(m.dc, 1, 40, 10));
      if (!(t.conditions || []).includes('concentrating')) entry.note = `${t.name} isn't concentrating any more.`;
      else {
        entry.note = r.total >= dc ? `Keeps concentrating (DC ${dc}).` : `Fails (DC ${dc}): concentration ends.`;
        if (r.total < dc) endConcentration(t, '');
      }
    }
    addLog(entry);
    if (entry.note && m.conc) changed();
  },

  chat(c, m) {
    const text = str(m.text, 500);
    const links = cleanLinks(m.links);
    if (!text && !links.length) return;
    if (!allowRate(c, 'chat')) return fail(c, `Slow down: at most ${RATE.chat.n} messages a minute.`);
    addLog({ type: 'chat', fromId: c.id, from: c.name, color: c.color, text, ...(links.length ? { links } : {}) });
  },

  // --- spell templates (anyone may place them; they stay until removed) ---
  'template:add'(c, m) {
    const kind = ['circle', 'cone', 'cube', 'line'].includes(m.kind) ? m.kind : null;
    const x = num(m.x, -100000, 100000, null), y = num(m.y, -100000, 100000, null);
    const size = num(m.size, 1, 1000, null);
    if (!kind || x === null || y === null || size === null) return;
    const mine = state.templates.filter(t => t.owner === c.id);
    while (mine.length >= 8) { const old = mine.shift(); state.templates = state.templates.filter(t => t !== old); }
    if (state.templates.length >= 80) return fail(c, 'There are too many templates on the map. Clear some first.');
    state.templates.push({
      id: newId(), kind, x: Math.round(x), y: Math.round(y), angle: Math.round(num(m.angle, -360, 360, 0)),
      size: Math.round(size), width: Math.round(num(m.width, 1, 200, 5)), name: str(m.name, 40),
      owner: c.id, color: c.color, by: c.name,
    });
    changed();
  },
  'template:delete'(c, m) {
    const before = state.templates.length;
    state.templates = state.templates.filter(t => t.id !== m.id || !(c.isGM || t.owner === c.id));
    if (state.templates.length !== before) changed();
  },
  'template:clear'(c, m) {
    const before = state.templates.length;
    state.templates = state.templates.filter(t => !(c.isGM && m.all) && t.owner !== c.id);
    if (state.templates.length !== before) changed();
  },

  'log:clear'(c) {
    if (!c.isGM) return;
    state.log = [];
    for (const other of clients) if (other.id) send(other, { type: 'log:init', entries: [] });
    scheduleSave();
  },

  // A ruler someone is dragging; shown live to everyone else, never stored.
  ruler(c, m) {
    const now = Date.now();
    if (!m.clear && now - (c.lastRuler || 0) < 50) return;
    c.lastRuler = now;
    const msg = { type: 'ruler', from: c.id, name: c.name, color: c.color };
    if (m.clear) msg.clear = true;
    else {
      for (const k of ['x0', 'y0', 'x1', 'y1']) {
        const v = num(m[k], -100000, 100000, null);
        if (v === null) return;
        msg[k] = v;
      }
    }
    for (const other of clients) if (other.id && other !== c) send(other, msg);
  },

  ping(c, m) {
    const now = Date.now();
    if (now - c.lastPing < 300) return;
    c.lastPing = now;
    const x = num(m.x, -100000, 100000, null);
    const y = num(m.y, -100000, 100000, null);
    if (x === null || y === null) return;
    for (const other of clients) if (other.id) send(other, { type: 'ping', x, y, color: c.color, name: c.name });
  },

  // --- initiative ---
  'init:add'(c, m) {
    const token = typeof m.tokenId === 'string' ? state.tokens[m.tokenId] : null;
    if (token && !canControlToken(c, token)) return fail(c, "You can't add that token to initiative.");
    // Players roll initiative for their own hero's token; free-form combatants are the GM's.
    if (!c.isGM && !token) return fail(c, 'Roll initiative from your token (right-click it).');
    if (token && state.initiative.entries.some(e => e.tokenId === token.id)) return fail(c, `${token.name} is already in the turn order.`);
    const hidden = c.isGM ? (has(m, 'hidden') ? !!m.hidden : !!(token && token.hidden)) : false;
    addInitiative(c, { name: m.name, mod: m.mod, value: m.value, token, hidden });
    changed();
  },

  // Start combat: everyone the GM ticked rolls at once. Monsters roll with the bonus the GM's screen sends (from their
  // stat block); heroes with their sheet. A hero whose player is at the table is asked to roll it themselves.
  'init:start'(c, m) {
    if (!c.isGM) return;
    const ini = state.initiative;
    if (!ini.entries.length) { ini.round = 1; ini.turn = 0; ini.moved = false; ini.pending = []; }
    const online = new Set([...clients].filter(x => x.id && !x.isGM).map(x => x.id));
    const pending = Array.isArray(ini.pending) ? ini.pending : [];
    let rolled = 0;
    for (const it of (Array.isArray(m.list) ? m.list : []).slice(0, 80)) {
      const token = it && typeof it.tokenId === 'string' ? state.tokens[it.tokenId] : null;
      if (!token || ini.entries.some(e => e.tokenId === token.id) || pending.some(p => p.tokenId === token.id)) continue;
      const ch = heroOf(token);
      if (ch && token.owner && online.has(token.owner) && m.playersRoll !== false) {
        pending.push({ tokenId: token.id, name: token.name, owner: token.owner });
        continue;
      }
      addInitiative(c, { name: token.name, mod: ch ? undefined : (it.mod ?? token.initMod), token, hidden: !!token.hidden });
      rolled++;
    }
    ini.pending = pending;
    if (rolled || pending.length) systemLog(pending.length ? `Roll for initiative! Waiting for ${pending.map(p => p.name).join(', ')}.` : 'Roll for initiative!');
    changed();
  },
  // The GM rolls for the heroes still waiting (their player stepped away).
  'init:rollPending'(c) {
    if (!c.isGM) return;
    const ini = state.initiative;
    for (const p of (ini.pending || []).slice()) {
      const token = state.tokens[p.tokenId];
      if (token) addInitiative(c, { name: token.name, token, hidden: !!token.hidden });
    }
    ini.pending = [];
    changed();
  },

  // Only the GM changes the order once it's set.
  'init:update'(c, m) {
    const e = state.initiative.entries.find(x => x.id === m.id);
    if (!e || !c.isGM) return;
    if (has(m, 'value')) {
      e.value = Math.round(num(m.value, -50, 100, e.value));
      // A changed total moves it to its new place; whoever is up stays up.
      const ini = state.initiative;
      const cur = ini.entries[ini.turn];
      ini.entries.splice(ini.entries.indexOf(e), 1);
      let at = ini.entries.findIndex(x => x.value < e.value || (x.value === e.value && x.mod < e.mod));
      if (at < 0) at = ini.entries.length;
      ini.entries.splice(at, 0, e);
      ini.turn = ini.moved ? Math.max(0, ini.entries.indexOf(cur)) : 0;
    }
    if (has(m, 'name')) e.name = str(m.name, 40) || e.name;
    if (c.isGM && has(m, 'hidden')) e.hidden = !!m.hidden;
    if (has(m, 'reaction')) e.reaction = !!m.reaction; // used its reaction this round
    if (has(m, 'legUsed')) e.legUsed = Math.round(num(m.legUsed, 0, 9, 0));
    changed();
  },

  'init:remove'(c, m) {
    const ini = state.initiative;
    const i = ini.entries.findIndex(x => x.id === m.id);
    if (i < 0 || !c.isGM) return;
    ini.entries.splice(i, 1);
    if (i < ini.turn) ini.turn--;
    clampTurn();
    changed();
  },

  'init:sort'(c) {
    if (!c.isGM) return;
    const ini = state.initiative;
    const cur = ini.entries[ini.turn];
    ini.entries.sort((a, b) => b.value - a.value || b.mod - a.mod);
    // In round 1 the sort usually means "combat starts now", so the top of the order goes first.
    ini.turn = ini.round === 1 || !cur ? 0 : ini.entries.indexOf(cur);
    changed();
  },

  'init:move'(c, m) {
    if (!c.isGM) return;
    const ini = state.initiative;
    const i = ini.entries.findIndex(x => x.id === m.id);
    const j = i + (m.dir < 0 ? -1 : 1);
    if (i < 0 || j < 0 || j >= ini.entries.length) return;
    const cur = ini.entries[ini.turn];
    [ini.entries[i], ini.entries[j]] = [ini.entries[j], ini.entries[i]];
    ini.turn = ini.entries.indexOf(cur);
    changed();
  },

  'init:next'(c) {
    const ini = state.initiative;
    if (!ini.entries.length) return;
    // Players may end their own turn only if the GM allows it; everything else about the order is the GM's.
    const cur = ini.entries[ini.turn];
    if (!c.isGM && !(state.options.playersEndTurn && cur && canEditInit(c, cur))) return;
    ini.moved = true;
    // Step on, past monsters at 0 hit points (they're out of the fight; the GM can still pick one with ▶).
    for (let step = 0; step < ini.entries.length; step++) {
      ini.turn++;
      if (ini.turn >= ini.entries.length) {
        ini.turn = 0;
        ini.round++;
        systemLog(`Round ${ini.round} begins.`);
      }
      const e = ini.entries[ini.turn];
      if (!(e.tokenId && isDeadMonster(state.tokens[e.tokenId]))) break;
    }
    startTurn(ini.entries[ini.turn]);
    changed();
  },

  'init:prev'(c) {
    if (!c.isGM) return;
    const ini = state.initiative;
    if (!ini.entries.length) return;
    ini.moved = true;
    ini.turn--;
    if (ini.turn < 0) {
      if (ini.round > 1) { ini.round--; ini.turn = ini.entries.length - 1; } else ini.turn = 0;
    }
    changed();
  },

  'init:setTurn'(c, m) {
    if (!c.isGM) return;
    const i = state.initiative.entries.findIndex(x => x.id === m.id);
    if (i >= 0) { state.initiative.turn = i; state.initiative.moved = true; startTurn(state.initiative.entries[i]); changed(); }
  },

  // --- music (GM only) ---
  'music:add'(c, m) {
    if (!c.isGM) return;
    const url = typeof m.url === 'string' && /^\/uploads\/[a-f0-9]+\.(mp3|ogg|wav|m4a|weba)$/.test(m.url) && fs.existsSync(path.join(UPLOAD_DIR, m.url.slice(9))) ? m.url : null;
    if (!url) return fail(c, "That music file isn't on the table.");
    if (state.music.tracks.length >= 200) return fail(c, 'The playlist is full (200 tracks).');
    state.music.tracks.push({ id: newId(), name: str(m.name, 80) || 'Track', url });
    changed();
  },
  'music:remove'(c, m) {
    if (!c.isGM) return;
    const mu = state.music;
    mu.tracks = mu.tracks.filter(t => t.id !== m.id);
    if (mu.current && mu.current.id === m.id) mu.current = null;
    changed();
  },
  'music:rename'(c, m) {
    if (!c.isGM) return;
    const t = state.music.tracks.find(x => x.id === m.id);
    if (t) { t.name = str(m.name, 80) || t.name; changed(); }
  },
  'music:move'(c, m) {
    if (!c.isGM) return;
    const list = state.music.tracks;
    const i = list.findIndex(t => t.id === m.id);
    const j = i + (m.dir < 0 ? -1 : 1);
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    changed();
  },
  'music:play'(c, m) {
    if (!c.isGM) return;
    const mu = state.music;
    const t = mu.tracks.find(x => x.id === m.id);
    if (!t) return;
    mu.current = { id: t.id, startedAt: Date.now(), offset: 0, playing: true };
    changed();
  },
  'music:pause'(c) {
    const cur = state.music.current;
    if (!c.isGM || !cur || !cur.playing) return;
    state.music.current = { ...cur, playing: false, offset: cur.offset + (Date.now() - cur.startedAt) / 1000 };
    changed();
  },
  'music:resume'(c) {
    const cur = state.music.current;
    if (!c.isGM || !cur || cur.playing) return;
    state.music.current = { ...cur, playing: true, startedAt: Date.now() };
    changed();
  },
  'music:stop'(c) {
    if (!c.isGM) return;
    state.music.current = null;
    changed();
  },
  // The GM's browser says the track finished: play the next one, or stop.
  'music:ended'(c, m) {
    const mu = state.music;
    if (!c.isGM || !mu.current || mu.current.id !== m.id || !mu.current.playing) return;
    if (mu.repeat === 'one') mu.current = { id: m.id, startedAt: Date.now(), offset: 0, playing: true };
    else if (mu.repeat === 'all' && mu.tracks.length) {
      const i = mu.tracks.findIndex(t => t.id === m.id);
      const next = mu.tracks[(i + 1) % mu.tracks.length];
      mu.current = { id: next.id, startedAt: Date.now(), offset: 0, playing: true };
    } else mu.current = null;
    changed();
  },
  'music:settings'(c, m) {
    if (!c.isGM) return;
    if (['one', 'all', 'off'].includes(m.repeat)) state.music.repeat = m.repeat;
    if (has(m, 'volume')) state.music.volume = num(m.volume, 0, 1, state.music.volume);
    changed();
  },

  // GM switches.
  'options:set'(c, m) {
    if (!c.isGM) return;
    let note = null;
    if (has(m, 'playersEndTurn')) state.options.playersEndTurn = !!m.playersEndTurn;
    if (has(m, 'los')) state.lighting.los = !!m.los; // per map
    if (has(m, 'losShared')) state.lighting.losShared = !!m.losShared;
    if (has(m, 'encumbrance')) state.options.encumbrance = !!m.encumbrance;
    if (has(m, 'shareChoices') && !!m.shareChoices !== !!state.options.shareChoices) {
      state.options.shareChoices = !!m.shareChoices;
      broadcastChoices();
    }
    if (has(m, 'paused') && !!m.paused !== state.options.paused) {
      state.options.paused = !!m.paused;
      note = state.options.paused ? 'The GM paused the game.' : 'The game continues.';
    }
    if (note) systemLog(note);
    changed();
  },

  'init:clear'(c) {
    if (!c.isGM) return;
    const ini = state.initiative;
    if (ini.entries.length) systemLog(ini.moved ? `Combat ends after ${ini.round} round${ini.round === 1 ? '' : 's'}.` : 'Combat ends.');
    state.initiative = { entries: [], turn: 0, round: 1, pending: [] };
    changed();
  },
};

// ---------- start ----------

server.on('error', err => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\nPort ${PORT} is already in use. Is the table already running in another window?\n`);
  } else {
    console.error(err);
  }
  process.exit(1);
});

const ONLINE = process.argv.includes('--online');
let publicUrl = null;
let tunnel = null;

function startTunnel() {
  const { spawn } = require('child_process');
  console.log('  Opening an internet link with Cloudflare Tunnel...\n');
  tunnel = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://localhost:${PORT}`], { windowsHide: true });
  const onOutput = buf => {
    const match = String(buf).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (match && !publicUrl) {
      publicUrl = match[0] + '/';
      const line = '='.repeat(64);
      console.log(`\n${line}`);
      console.log('  Send this link to your players:\n');
      console.log(`      ${publicUrl}`);
      console.log('\n  It changes every time you start the table.');
      console.log(`${line}\n`);
      broadcastState();
    }
  };
  tunnel.stdout.on('data', onOutput);
  tunnel.stderr.on('data', onOutput);
  tunnel.on('error', err => {
    tunnel = null;
    if (err.code === 'ENOENT') {
      console.log('  Cloudflare Tunnel (cloudflared) is not installed, so friends can only join from your home network.');
      console.log('  Install it once by running this in PowerShell, then start the table again:\n');
      console.log('      winget install --id Cloudflare.cloudflared\n');
    } else {
      console.error('  Could not start Cloudflare Tunnel:', err.message);
    }
  });
  tunnel.on('exit', code => {
    if (tunnel) console.log(`  Cloudflare Tunnel stopped (code ${code}). Players outside your network are disconnected.`);
    tunnel = null;
    publicUrl = null;
    broadcastState();
  });
}

server.listen(PORT, () => {
  const line = '-'.repeat(64);
  console.log(`\n${line}`);
  console.log('  LodVTT is running!\n');
  console.log(`  Your GM link (keep this private):  http://localhost:${PORT}/?gm=${config.gmKey}`);
  if (!ONLINE) {
    console.log(`  Player link (this PC only):        http://localhost:${PORT}/`);
    console.log('\n  To let friends join over the internet, use start-online.bat instead.');
  }
  console.log('  Close this window or press Ctrl+C to stop the table.');
  console.log(`${line}\n`);
  if (ONLINE) startTunnel();
});

function shutdown() {
  saveNow();
  if (libraryTimer) saveLibraryNow();
  if (tunnel) { const t = tunnel; tunnel = null; t.kill(); }
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
