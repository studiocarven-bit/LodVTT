'use strict';
// The rules a campaign plays by: the 2014 SRD files shipped with the program, or the 2024 rules
// put together from the books folder (the free SRD 5.2, plus the GM's own typed additions).

const fs = require('fs');
const path = require('path');
const { choiceFromText } = require('./bookparse/classes2024');

const PUBLIC_SRD = path.join(__dirname, 'public', 'srd');
const BOOK_KINDS = ['srd52', 'extra'];
const keyOf = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const SKILLS = ['Acrobatics', 'Animal Handling', 'Arcana', 'Athletics', 'Deception', 'History', 'Insight', 'Intimidation', 'Investigation',
  'Medicine', 'Nature', 'Perception', 'Performance', 'Persuasion', 'Religion', 'Sleight of Hand', 'Stealth', 'Survival'];

const titleWord = s => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
const readJSON = (p, fb) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fb; } };

// The 2014 files, read once.
let old = null;
function rules2014() {
  if (!old) {
    old = {
      classes: readJSON(path.join(PUBLIC_SRD, 'classes.json'), []),
      spells: readJSON(path.join(PUBLIC_SRD, 'spells.json'), []),
      feats: readJSON(path.join(PUBLIC_SRD, 'feats.json'), []),
      monsters: readJSON(path.join(PUBLIC_SRD, 'monsters.json'), []),
      items: readJSON(path.join(PUBLIC_SRD, 'items.json'), []),
      species: [], backgrounds: [], entries: [],
    };
  }
  return old;
}

function createRules(booksOut) {
  const bookCache = new Map(); // kind -> { mtime, data }
  function book(kind) {
    const p = path.join(booksOut, `${kind}.json`);
    let st;
    try { st = fs.statSync(p); } catch { bookCache.delete(kind); return null; }
    const hit = bookCache.get(kind);
    if (hit && hit.mtime === st.mtimeMs) return hit.data;
    const data = readJSON(p, null);
    bookCache.set(kind, { mtime: st.mtimeMs, data });
    return data;
  }
  // What has been read: [{ kind, title, file, counts }].
  function available() {
    return BOOK_KINDS.map(book).filter(Boolean).map(b => ({
      kind: b.kind, title: b.title, file: b.file, readAt: b.readAt,
      counts: Object.fromEntries(['subclasses', 'spells', 'feats', 'backgrounds', 'species', 'monsters', 'entries'].map(k => [k, (b[k] || []).length]).concat([['classes', (b.classes || []).length]])),
    }));
  }

  const merged = new Map(); // signature -> rules
  // setting: { edition: '2014'|'2024', books: {} }
  function rulesFor(setting) {
    if (!setting || setting.edition !== '2024') return rules2014();
    const on = BOOK_KINDS.filter(k => k === 'srd52' || k === 'extra' || (setting.books && setting.books[k]));
    const books = on.map(k => ({ k, b: book(k) })).filter(x => x.b);
    const sig = books.map(x => `${x.k}:${bookCache.get(x.k).mtime}`).join('|');
    if (merged.has(sig)) return merged.get(sig);
    const r = merge(books.map(x => x.b));
    merged.clear();
    merged.set(sig, r);
    return r;
  }
  return { rulesFor, available, book };
}

// First one of a name wins (books are merged SRD first, so its clean text is kept).
function addAll(list, items, key = x => keyOf(x.name)) {
  const seen = new Set(list.map(key));
  for (const x of items || []) { const k = key(x); if (seen.has(k)) continue; seen.add(k); list.push(x); }
}

function merge(books) {
  books = JSON.parse(JSON.stringify(books)); // the cached books stay as read
  const srd = books.find(b => b.kind === 'srd52');
  if (!srd) return { ...rules2014(), edition: '2014', missing: true };
  const r = { edition: '2024', classes: JSON.parse(JSON.stringify(srd.classes || [])), spells: [], feats: [], species: [], backgrounds: [], monsters: [], items: rules2014().items, entries: [], perks: [] };
  // Your additions come first, so a clean copy you paste in replaces one a scan garbled.
  const extra = books.find(b => b.kind === 'extra');
  for (const b of extra ? [extra, ...books.filter(x => x !== extra)] : books) {
    addAll(r.spells, b.spells);
    addAll(r.feats, b.feats);
    addAll(r.backgrounds, b.backgrounds);
    addAll(r.monsters, b.monsters, m => keyOf(m.name));
    for (const e of b.entries || []) r.entries.push(e);
    r.perks.push(...(b.perks || []));
  }
  addAll(r.species, books.flatMap(b => b.species || []));
  // Subclasses onto their classes.
  for (const k of r.classes) k.subclasses = k.subclasses || [];
  for (const b of books) {
    for (const s of b.subclasses || []) {
      const k = r.classes.find(x => x.name === s.className);
      if (!k) continue;
      const same = k.subclasses.find(x => keyOf(x.name) === keyOf(s.name));
      // Already there (the SRD's copy): keep this book's tables in case the SRD's can't be read.
      if (same) { (same.alt = same.alt || []).push(s.levels); continue; }
      k.subclasses.push({ id: s.id, name: s.name, source: s.source, levels: s.levels });
    }
  }
  for (const k of r.classes) k.subclasses.sort((a, b) => a.name.localeCompare(b.name));
  // Choices the 2024 classes ask for, filled from what's on hand.
  const styles = r.feats.filter(f => f.category === 'Fighting Style');
  for (const k of r.classes) {
    for (const list of [k.levels, ...k.subclasses.map(s => s.levels)]) {
      for (const fs2 of Object.values(list)) {
        for (const f of fs2) {
          if (/^Fighting Style$/i.test(f.n) && styles.length) f.choice = { kind: 'feature', choose: 1, options: styles.map(s => ({ n: `Fighting Style: ${s.name}`, d: s.text })) };
          if (f.choice && f.choice.kind === 'expertise' && !f.choice.options.length) f.choice.options = [...SKILLS, ...(k.name === 'Rogue' ? ["Thieves' Tools"] : [])].map(n => ({ n }));
        }
      }
    }
  }
  // Items: the SRD 5.2's weapons (with mastery), gear, tools and magic items, items you typed in yourself,
  // then whatever the 2014 list has that 2024 doesn't (armour, mounts, vehicles, packs).
  const items = [...(srd.items || [])];
  for (const b of books) {
    for (const e of b.entries || []) {
      if (e.kind !== 'item') continue;
      const t = (e.meta && e.meta.itemType) || '';
      const kind = /^Wondrous/i.test(t) ? 'Wondrous item' : (/^(Armor|Weapon|Potion|Ring|Rod|Staff|Wand|Scroll|Shield)/i.exec(t) || [])[1] || 'Wondrous item';
      items.push({ id: `book-${keyOf(e.name)}`, name: e.name, kind: kind === 'Shield' ? 'Armor' : titleWord(kind), group: [t, e.meta && e.meta.rarity && e.meta.rarity.toLowerCase()].filter(Boolean).join(', '),
        magic: true, rarity: (e.meta && e.meta.rarity) || '', attune: e.meta && e.meta.attune ? 'requires attunement' : '', bonus: 0, source: e.source, desc: e.text });
    }
  }
  addAll(r.items = [], items);
  addAll(r.items, rules2014().items.filter(i => !i.magic && (['Armor', 'Mount or vehicle'].includes(i.kind) || ['Equipment Packs', 'Ammunition'].includes(i.group))));
  r.items.sort((a, b) => a.name.localeCompare(b.name));
  addPicks(r);
  // Subclass spells that are always prepared, by class level, from each "... Spells" feature's table.
  const names = r.spells.map(s => s.name).sort((a, b) => b.length - a.length);
  for (const k of r.classes) for (const sc of k.subclasses) {
    const list = [];
    for (const levels of [sc.levels, ...(sc.alt || [])]) {
      if (list.length) break;
      for (const fs2 of Object.values(levels)) for (const f of fs2) if (f.t) list.push(...tableSpells(f.t, names));
    }
    delete sc.alt;
    const seen = new Set();
    sc.spells = list.filter(x => !seen.has(x.name) && seen.add(x.name)).sort((a, b) => a.lv - b.lv);
  }
  r.spells.sort((a, b) => a.level - b.level || a.name.localeCompare(b.name));
  r.feats.sort((a, b) => a.name.localeCompare(b.name));
  r.species.sort((a, b) => a.name.localeCompare(b.name));
  r.backgrounds.sort((a, b) => a.name.localeCompare(b.name));
  r.monsters.sort((a, b) => a.name.localeCompare(b.name));
  return r;
}

// Choices the 2024 classes make that the books only describe: which weapons a hero has mastered, and
// "you gain one of the following options" features (Hunter's Prey and the like).
// How many kinds of weapon each class masters, from which level (the class tables' Weapon Mastery column).
const MASTERY_COUNT = {
  Barbarian: { 1: 2, 4: 3, 10: 4 }, Fighter: { 1: 3, 4: 4, 10: 5, 16: 6 }, Paladin: { 1: 2 }, Ranger: { 1: 2 }, Rogue: { 1: 2 },
};
const MASTERY_OK = {
  Barbarian: w => /Melee/.test(w.group), // Simple or Martial melee weapons
  Rogue: w => (w.props || []).some(p => p === 'Finesse' || p === 'Light'),
};
// Each class's armour, weapon and tool training (the class tables' Core Traits); tools: a pick when it's "n of".
const CLASS_TRAINING = {
  Barbarian: { armor: 'Light and Medium armor, Shields', weapons: 'Simple and Martial weapons' },
  Bard: { armor: 'Light armor', weapons: 'Simple weapons', tools: { n: 3, of: 'Musical Instrument' } },
  Cleric: { armor: 'Light and Medium armor, Shields', weapons: 'Simple weapons' },
  Druid: { armor: 'Light armor, Shields', weapons: 'Simple weapons', tool: 'Herbalism Kit' },
  Fighter: { armor: 'Light, Medium and Heavy armor, Shields', weapons: 'Simple and Martial weapons' },
  Monk: { armor: '', weapons: 'Simple weapons, Martial weapons with the Light property', tools: { n: 1, of: "Artisan's Tools or Musical Instrument" } },
  Paladin: { armor: 'Light, Medium and Heavy armor, Shields', weapons: 'Simple and Martial weapons' },
  Ranger: { armor: 'Light and Medium armor, Shields', weapons: 'Simple and Martial weapons' },
  Rogue: { armor: 'Light armor', weapons: 'Simple weapons, Martial weapons with the Finesse or Light property', tool: "Thieves' Tools" },
  Sorcerer: { armor: '', weapons: 'Simple weapons' },
  Warlock: { armor: 'Light armor', weapons: 'Simple weapons' },
  Wizard: { armor: '', weapons: 'Simple weapons' },
};
function addPicks(r) {
  const weapons = r.items.filter(i => i.kind === 'Weapon' && !i.magic && i.mastery);
  for (const k of r.classes) {
    // Weapon Mastery: pick the weapons at level 1, and one more each time the count goes up.
    const counts = MASTERY_COUNT[k.name];
    const wm = counts && (k.levels[1] || []).find(f => /^Weapon Mastery$/i.test(f.n));
    if (wm && weapons.length) {
      const ok = MASTERY_OK[k.name] || (() => true);
      const options = weapons.filter(ok).map(w => ({ n: `Weapon Mastery: ${w.name}`, d: `${w.name}: ${(/Mastery: [\s\S]*/.exec(w.desc || '') || [`Mastery: ${w.mastery}.`])[0]}` }));
      wm.choice = { kind: 'feature', choose: counts[1], options };
      let prev = counts[1];
      for (const [lv, n] of Object.entries(counts)) {
        if (Number(lv) === 1) continue;
        (k.levels[lv] = k.levels[lv] || []).push({ n: 'Weapon Mastery', d: `You master ${n - prev === 1 ? 'one more kind' : `${n - prev} more kinds`} of weapon (${n} in all). You can also change one kind each time you finish a Long Rest.`, choice: { kind: 'feature', choose: n - prev, options } });
        prev = n;
      }
    }
    // Expertise the class tables give without a heading of their own (Rogue 6, Bard 9), the Wizard's
    // Scholar and the Ranger's Deft Explorer: picks of skills.
    const expertise = (lv, n, note) => {
      const fs2 = (k.levels[lv] = k.levels[lv] || []);
      if (!fs2.some(f => /^Expertise$/i.test(f.n))) fs2.push({ n: 'Expertise', d: note, choice: { kind: 'expertise', choose: n, options: SKILLS.map(x => ({ n: x })) } });
    };
    if (k.name === 'Rogue') expertise(6, 2, 'Expertise in two more of your skill proficiencies (Rogue level 6).');
    if (k.name === 'Bard') expertise(9, 2, 'Expertise in two more of your skill proficiencies (Bard level 9).');
    for (const f of Object.values(k.levels).flat()) {
      if (k.name === 'Wizard' && /^Scholar$/i.test(f.n)) f.choice = { kind: 'expertise', choose: 1, options: ['Arcana', 'History', 'Investigation', 'Medicine', 'Nature', 'Religion'].map(x => ({ n: x })) };
      if (k.name === 'Ranger' && /^Deft Explorer$/i.test(f.n)) f.choice = { kind: 'expertise', choose: 1, options: SKILLS.map(x => ({ n: x })) };
    }
    // Skills at level 1 ("Choose 2: Animal Handling, Athletics, ...", or any 3), and armour, weapon and tool training.
    if (k.skillsText) {
      const any = /^any/i.test(k.skillsText.how || '');
      const opts = [];
      if (any) opts.push(...SKILLS);
      else for (const part of k.skillsText.list.split(/,\s*(?:or\s+)?|\s+or\s+/)) { const hit = SKILLS.find(x => part.trim().startsWith(x)); if (!hit) break; opts.push(hit); if (part.trim() !== hit) break; }
      if (opts.length) k.skills = { choose: k.skillsText.n, options: opts };
    }
    delete k.skillsText;
    if (CLASS_TRAINING[k.name]) k.training = CLASS_TRAINING[k.name];
    for (const sc of k.subclasses) {
      for (const [lv, fs2] of Object.entries(sc.levels)) {
        for (const f of fs2) {
          if (f.choice) continue;
          const ch = choiceFromText(f);
          if (ch && ch.kind === 'feature') f.choice = ch;
          void lv;
        }
      }
    }
  }
}

// The spells in a subclass spell table, with the class level each comes at. Tables come as rows
// ("3 / Protection from Evil and Good, Shield of Faith / 5 / Aid, ...") or as columns
// ("Paladin Level 3 5 9 13 17 / Spells ..."). Tables that depend on a
// choice (Circle of the Land's land types) are left to the player.
const squash = s => String(s).toLowerCase().replace(/[^a-z]/g, '');
function tableSpells(t, names) {
  if (/\bArid\b/.test(t) || /\bPolar\b/.test(t) || /land type/i.test(t)) return [];
  const find = text => {
    // Every known spell name in this text, in order (names longest first, so "Mass Cure Wounds" beats
    // "Cure Wounds"). Short names ("Aid", "Hex") only as whole words with their capital.
    let s = squash(text);
    const hits = [];
    for (const n of names) {
      const q = squash(n);
      if (q.length <= 4) {
        const re = new RegExp(`\\b${n.replace(/[^A-Za-z]/g, '')}\\b`, 'g');
        let m;
        while ((m = re.exec(text))) {
          const at = squash(text.slice(0, m.index)).length;
          if (s.slice(at, at + q.length) === q) { hits.push({ at, name: n }); s = s.slice(0, at) + '#'.repeat(q.length) + s.slice(at + q.length); }
        }
        continue;
      }
      let at = s.indexOf(q);
      while (at >= 0) { hits.push({ at, name: n }); s = s.slice(0, at) + '#'.repeat(q.length) + s.slice(at + q.length); at = s.indexOf(q); }
    }
    return hits.sort((a, b) => a.at - b.at).map(h => h.name);
  };
  // Only the table: from its "<Class> Level" heading to the first line of running text after it.
  const start = t.search(/\b(?:Barbarian|Bard|Cleric|Druid|Fighter|Monk|Paladin|Ranger|Rogue|Sorcerer|Warlock|Wizard) Level\b/i);
  if (start < 0) return [];
  const rows = [];
  for (const line of t.slice(start).split('\n')) {
    if (rows.length > 1 && line.length > 90 && /[a-z]{3,}.*\.\s*$|^You |^[A-Z][a-z]+ [a-z]+ [a-z]+ [a-z]+/.test(line) && !/,/.test(line.slice(0, 40))) break;
    rows.push(line);
  }
  const table = rows.join('\n');
  const head = /Level\s+((?:§?\d{1,2}\s+){2,}§?\d{1,2})\b/.exec(table);
  if (head) {
    // Columns: the levels across, then the spells in the same order (the "(All)" row when there are several).
    const lv = head[1].replace(/§/g, '').trim().split(/\s+/).map(Number);
    let rest = table.slice(head.index + head[0].length);
    const all = /Spells \(All\)([\s\S]*?)(?=Spells \(|$)/.exec(rest);
    if (all) rest = all[1];
    const got = find(rest);
    if (got.length < lv.length) return [];
    // Usually the same number at each level; clerics and druids get extra at their first (2024: four at level 3).
    const per = got.length % lv.length === 0 ? got.length / lv.length : 2;
    const first = got.length - per * (lv.length - 1);
    return got.map((name, i) => ({ lv: i < first ? lv[0] : lv[1 + Math.floor((i - first) / per)], name }));
  }
  // Rows: a level on its own line, then that level's spells.
  // (a level's spells read as one block: names can break across lines, "Summon / Construct")
  const out = [];
  let lv = 0, block = '';
  const flush = () => { if (lv && block) for (const name of find(block)) out.push({ lv, name }); block = ''; };
  for (const line of rows) {
    const m = /^\s*§?(\d{1,2})\s*$/.exec(line) || /^\s*(\d{1,2})\s+(?=[A-Z])/.exec(line);
    if (m && Number(m[1]) <= 20) { flush(); lv = Number(m[1]); }
    if (!lv) continue;
    block += ' ' + (m ? line.slice(m[0].length) : line);
  }
  flush();
  return out;
}

// A class's subclasses, whichever rules it comes from.
const subclassesOf = k => (k ? k.subclasses || (k.subclass ? [k.subclass] : []) : []);
const subclassOf = (k, name) => (name ? subclassesOf(k).find(s => keyOf(s.name) === keyOf(name)) || null : null);

module.exports = { createRules, rules2014, subclassesOf, subclassOf, keyOf, BOOK_KINDS };
