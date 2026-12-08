'use strict';
// Reads the free SRD 5.2 PDF in the books folder (and your typed additions) into the table's data folder
// (data/books/<book>.json).

const fs = require('fs');
const path = require('path');
const { pdfText, bookLines, normalize } = require('./text');
const d24 = require('./d2024');
const { parseSrdClasses } = require('./classes2024');
const crypto = require('crypto');
const items24 = require('./items2024');

const VERSION = 14; // bump when the readers change, so books are read again

const KINDS = {
  srd52: { title: 'SRD 5.2 (free 2024 rules)', test: t => /System Reference Document 5\.2/.test(t.slice(0, 4000)) },
  extra: { title: 'Your additions', test: t => /^\s*Your additions/.test(t) },
};
const kindOf = text => Object.keys(KINDS).find(k => KINDS[k].test(text)) || '';

// Every PDF in the folder (and one level of subfolders).
function listPdfs(dir) {
  const out = [];
  const walk = (d, depth) => {
    let items = [];
    try { items = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      const p = path.join(d, it.name);
      if (it.isDirectory() && depth < 1) walk(p, depth + 1);
      // (and additions.txt: spells, feats and stat blocks typed in by hand, in the books' layout)
      else if (it.isFile() && (/\.pdf$/i.test(it.name) || (depth === 0 && /^additions.*\.txt$/i.test(it.name)))) out.push(p);
    }
  };
  walk(dir, 0);
  return out;
}

// Reads one book.
function readBook(kind, raw, ctx = {}) {
  const title = KINDS[kind].title;
  const lines = bookLines(raw, null);
  d24.setDict(null);
  d24.setFixes([]);
  const opts = { source: title };
  const data = { classes: [], subclasses: [], spells: [], feats: [], backgrounds: [], species: [], monsters: [], entries: [], items: [] };
  if (kind === 'srd52') {
    data.classes = parseSrdClasses(lines, null, title);
    data.spells = d24.parseSpells(lines, opts);
    data.feats = d24.parseFeats(lines, opts);
    data.backgrounds = d24.parseBackgrounds(lines, opts);
    data.species = d24.parseSpecies(lines, opts);
    data.monsters = d24.parseMonsters(lines, opts);
    data.items = [...items24.weaponsFrom(ctx.layout || '', lines), ...items24.gearFrom(lines), ...items24.magicFrom(lines)];
  } else if (kind === 'extra') {
    data.spells = d24.parseSpells(lines, opts);
    data.feats = d24.parseFeats(lines, opts);
    data.monsters = d24.parseMonsters(lines, opts);
  }
  return { kind, title, data };
}

// Reads every book in booksDir that changed since last time into outDir. progress(msg) reports along the way.
async function readBooks(booksDir, outDir, progress = () => {}) {
  fs.mkdirSync(outDir, { recursive: true });
  const files = listPdfs(booksDir);
  const results = [];
  // First pass: what each file is (cached by size and date, so unchanged books aren't read again).
  const found = [];
  for (const file of files) {
    const st = fs.statSync(file);
    const stamp = `${st.size}:${Math.round(st.mtimeMs)}:${VERSION}`;
    const cachePath = path.join(outDir, crypto.createHash('sha1').update(path.basename(file)).digest('hex').slice(0, 24) + '.meta.json');
    let meta = null;
    try { meta = JSON.parse(fs.readFileSync(cachePath, 'utf8')); } catch { /* new */ }
    found.push({ file, stamp, cachePath, meta });
  }
  const texts = new Map();
  const textOf = async f => {
    if (!texts.has(f.file)) {
      progress(`Reading ${path.basename(f.file)}…`);
      // Typed or pasted text: web links become their words, and squeezed stat lines ("Str13+1+1") get their spaces back.
      const raw = /\.txt$/i.test(f.file)
        ? fs.readFileSync(f.file, 'utf8').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/(?<![A-Za-z])(Str|Dex|Con|Int|Wis|Cha)(\d+)([+-]\d+)([+-]\d+)/g, '$1 $2 $3 $4 ')
        : await pdfText(f.file);
      texts.set(f.file, normalize(raw));
    }
    return texts.get(f.file);
  };
  for (const f of found) {
    if (f.meta && f.meta.stamp === f.stamp && fs.existsSync(path.join(outDir, `${f.meta.kind}.json`))) { results.push({ file: f.file, kind: f.meta.kind, title: f.meta.title, cached: true, counts: f.meta.counts }); continue; }
    let text;
    try { text = await textOf(f); } catch (e) { results.push({ file: f.file, error: e.message }); continue; }
    const kind = kindOf(text);
    if (!kind) { results.push({ file: f.file, error: "Not a book this table knows how to read." }); fs.writeFileSync(f.cachePath, JSON.stringify({ stamp: f.stamp, kind: '' })); continue; }
    f.kind = kind;
    f.text = text;
  }
  // The SRD first: typed additions come after it.
  const ORDER = ['srd52', 'extra'];
  const todo = found.filter(f => f.kind).sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  const ctx = {};
  for (const f of todo) {
    progress(`Sorting out ${KINDS[f.kind].title}…`);
    if (f.kind === 'srd52') ctx.layout = normalize(await pdfText(f.file, true));
    const book = readBook(f.kind, f.text, ctx);
    const counts = Object.fromEntries(Object.entries(book.data).map(([k, v]) => [k, v.length]));
    fs.writeFileSync(path.join(outDir, `${f.kind}.json`), JSON.stringify({ kind: f.kind, title: book.title, file: path.basename(f.file), readAt: Date.now(), version: VERSION, ...book.data }));
    fs.writeFileSync(f.cachePath, JSON.stringify({ stamp: f.stamp, kind: f.kind, title: book.title, counts }));
    results.push({ file: f.file, kind: f.kind, title: book.title, counts });
  }
  return results;
}

module.exports = { readBooks, readBook, kindOf, KINDS, listPdfs, VERSION };

// node bookparse <books folder> <out folder>
if (require.main === module) {
  readBooks(process.argv[2], process.argv[3], m => console.log(m)).then(r => console.log(JSON.stringify(r, null, 1))).catch(e => { console.error(e); process.exit(1); });
}
