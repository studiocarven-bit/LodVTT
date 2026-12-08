'use strict';
// Readers for books written in the 2024 rules' layout (SRD 5.2, Player's Handbook 2024, Monster Manual 2024,
// and books built on them). Each takes the book as lines (see text.js) and returns plain records.

const { joinText, titleCase, isUpper } = require('./text');

const ABIL = { strength: 'STR', dexterity: 'DEX', constitution: 'CON', intelligence: 'INT', wisdom: 'WIS', charisma: 'CHA' };
const SCHOOLS = ['Abjuration', 'Conjuration', 'Divination', 'Enchantment', 'Evocation', 'Illusion', 'Necromancy', 'Transmutation'];
const CLASS_NAMES = ['Barbarian', 'Bard', 'Cleric', 'Druid', 'Fighter', 'Monk', 'Paladin', 'Ranger', 'Rogue', 'Sorcerer', 'Warlock', 'Wizard'];
const keyOf = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// A misread school name ("Necrnmancy") to the real one, by its letters.
function schoolOf(s) {
  const k = keyOf(s);
  let best = '', score = 0;
  for (const sc of SCHOOLS) {
    const t = sc.toLowerCase();
    let same = 0;
    for (let i = 0; i < Math.min(k.length, t.length); i++) if (k[i] === t[i]) same++;
    if (same > score) { score = same; best = sc; }
  }
  return score >= 4 ? best : '';
}
// The clean word list (set by the caller for scanned books), for headings the scan broke apart.
let DICT = null;
const setDict = d => { DICT = d; };
// "ELEMENTALATTUNEMENT" or "I M Pl Eme Nts" back into words, when every piece is a real word.
function segment(s) {
  const t = s.toLowerCase().replace(/[^a-z']/g, '');
  if (!t || t.length > 60) return '';
  const best = new Array(t.length + 1).fill(null);
  best[0] = [];
  for (let i = 1; i <= t.length; i++) {
    for (let j = Math.max(0, i - 20); j < i; j++) {
      if (!best[j]) continue;
      const w = t.slice(j, i);
      if (!DICT.has(w) || (w.length === 1 && w !== 'a')) continue;
      const cand = [...best[j], w];
      if (!best[i] || cand.length < best[i].length) best[i] = cand;
    }
  }
  return best[t.length] ? best[t.length].join(' ') : '';
}
// A heading as it should read: scans print them in capitals, sometimes in pieces.
// Names a scan breaks beyond what the word list can mend (names only).
let FIXES = [];
const setFixes = list => { FIXES = list || []; };
const SHORT_OK = new Set(['a', 'of', 'to', 'in', 'on', 'or', 'an', 'at', 'by', 'up']);
const cleanName = s => {
  let t = s.replace(/\s+/g, ' ').replace(/(\w)\s*['1]\s*([sS])\b/g, "$1's").replace(/[^A-Za-z0-9'():,\- ]/g, '').trim();
  if (DICT && /[A-Za-z]/.test(t) && !/[()0-9]/.test(t)) {
    const words = t.split(/[ \-]/).filter(Boolean);
    // Broken apart ("I M Pl Eme Nts") or run together ("ELEMENTALATTUNEMENT"): put the words back.
    const broken = words.some(w => w.length <= 3 && !SHORT_OK.has(w.toLowerCase()) && !DICT.has(w.toLowerCase().replace(/'s$/, '')))
      || words.some(w => w.length > 12 && !DICT.has(w.toLowerCase()));
    if (broken) {
      const poss = /'s\b/i.test(t);
      const seg = segment(t.replace(/'s\b/gi, ''));
      if (seg && !poss) t = seg.toUpperCase();
    }
  }
  // Mostly capitals (scans mix them: "TRICKSTER's TRANSPOSITION", "TwINKLING") reads as a title.
  const letters = t.replace(/'s\b/g, '').replace(/[^A-Za-z]/g, '');
  const caps = letters.replace(/[^A-Z]/g, '').length;
  if (letters.length >= 4 && caps / letters.length >= 0.6) t = titleCase(t);
  if (DICT && FIXES.length) { const k2 = closest(t, FIXES, 0.75); if (k2) t = k2; }
  return t;
};
// The closest of a list of known names (letters compared), when it's close enough.
function closest(name, known, min = 0.8) {
  const a = keyOf(name);
  let best = '', score = 0;
  for (const k of known) {
    const b = keyOf(k);
    const d = editDistance(a, b);
    const s = 1 - d / Math.max(a.length, b.length, 1);
    if (s > score) { score = s; best = k; }
  }
  return score >= min ? best : '';
}
function editDistance(a, b) {
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}
// A plausible heading line: short, no full stop at the end, starts with a capital.
// (a scan may print a capital heading's first letters small: "foUNT OF MOONLIGHT")
const looksLikeName = l => !!l && l.length <= 48 && (/^[A-Z]/.test(l) || /^[a-z]{1,2}[A-Z]{2}/.test(l)) && !/[.;,:]$/.test(l) && l.split(' ').length <= 7;
const prevName = (lines, i) => {
  for (let j = i - 1; j >= Math.max(0, i - 3); j--) {
    if (!lines[j]) continue;
    return looksLikeName(lines[j]) ? j : -1;
  }
  return -1;
};

// ---------------- spells ----------------
const SPELL_HEAD = /^(.*?)\s*(?:\bLevel\s*(\d)\s*([A-Za-z]+(?:\s[a-z]+)?)|\b([A-Za-z]+(?:\s[a-z]+)?)\s+Cantrip)\s*\(([^)]*)\)\s*(.*)$/;
const DURATION = /Duration\s*:\s*((?:Concentration\s*,?\s*)?(?:up\s*to\s*)?(?:Instantaneous|Until dispelled(?: or triggered)?|Special|Permanent|\d+\s*(?:rounds?|minutes?|hours?|days?)))\s*/i;

// known: for scans, the names a spell may have (others are dropped); skip: names already read cleanly elsewhere.
function parseSpells(lines, { source, dict, known, skip }) {
  const heads = [];
  for (let i = 0; i < lines.length; i++) {
    const m = SPELL_HEAD.exec(lines[i]);
    if (!m) continue;
    const school = schoolOf(m[3] || m[4]);
    if (!school) continue;
    // The name: on this line before the level (scans), or the line above.
    const pre = m[1].trim();
    let ni = -1, name = '';
    if (pre && pre.length <= 48 && (isUpper(pre.replace(/[^A-Za-z]/g, '')) || /^[A-Z][a-z]/.test(pre)) && !/[.,;]$/.test(pre)) { ni = i; name = pre; }
    else if (!pre) { ni = prevName(lines, i); if (ni >= 0) name = lines[ni]; }
    if (ni < 0) continue;
    // A real spell says how long it takes to cast within a few lines.
    // (a scan's columns can push it a few lines further down)
    if (!/casting\s*ti\s*me/i.test(lines.slice(i, i + (dict ? 8 : 4)).join(' '))) continue;
    heads.push({ i, ni, name, level: m[2] ? Number(m[2]) : 0, school, classes: m[5], rest: m[6] });
  }
  const out = [];
  for (let h = 0; h < heads.length; h++) {
    const { i, ni, name, level, school, classes, rest } = heads[h];
    let end = h + 1 < heads.length ? heads[h + 1].ni : Math.min(lines.length, i + 60);
    if (end <= i) end = Math.min(lines.length, i + 60);
    let body = [rest, ...lines.slice(i + 1, end)].join('\n').replace(/casting\s*ti\s*me\s*:/i, 'Casting Time:')
      .replace(/\bComponents?\s*:/, 'Components:').replace(/\b(?:to\s*)?[lI]\s+(minute|hour|round|day)\b/gi, m => m.replace(/[lI](\s+)/, '1$1'));
    const field = (label, next) => {
      const m = new RegExp(`${label}\\s*:\\s*([\\s\\S]*?)\\s*(?=${next}\\s*:)`, 'i').exec(body);
      return m ? m[1].replace(/\s+/g, ' ').trim() : '';
    };
    let time = field('Casting Time', 'Range');
    const range = field('Range', 'Components');
    const components = field('Components', 'Duration');
    const dm = DURATION.exec(body);
    if (!time || !dm) continue;
    const duration = dm[1].replace(/\s+/g, ' ').replace(/\s+,/, ',').replace(/^Concentration (?=up)/, 'Concentration, ').replace(/up\s*to\s*(\d)/i, 'up to $1').replace(/(\d)([a-z])/, '$1 $2').trim();
    body = body.slice(dm.index + dm[0].length);
    const ritual = /\bor Ritual\b/i.test(time);
    time = time.replace(/\s*or Ritual\b/i, '');
    const desc = joinText(body.split('\n'), dict).slice(0, 6000);
    if (desc.length < 40) continue; // the scan lost its text: better left out than empty
    const sv = /(Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma) saving throw/i.exec(desc);
    const notes = [];
    const cls = classes.split(',').map(c => {
      const mm = /^\s*([A-Za-z]+)\s*(?:\[([^\]]+)\])?/.exec(c);
      if (!mm) return '';
      if (mm[2]) notes.push(mm[2].trim());
      return titleCase(mm[1]);
    }).filter(c => CLASS_NAMES.includes(c));
    let nm = cleanName(name);
    if (known) {
      // The same spell under its SRD name ("Melf's Acid Arrow" is the SRD's "Acid Arrow"): the clean copy wins.
      const plain = nm.replace(/^[A-Z][a-z]+'s\s+/, '');
      if (skip && (closest(nm, skip, 0.8) || closest(plain, skip, 0.85))) continue;
      nm = closest(nm, known, 0.7);
      if (!nm) continue;
    }
    out.push({
      name: nm, level, school, time, range, components, duration,
      concentration: /Concentration/i.test(duration), ritual,
      attack: /melee spell attack/i.test(desc) ? 'melee' : /ranged spell attack/i.test(desc) ? 'ranged' : '',
      save: sv ? ABIL[sv[1].toLowerCase()] : '',
      classes: [...new Set(cls)], only: notes[0] || '', desc, source,
    });
  }
  return dedupe(out);
}

// ---------------- feats ----------------
const FEAT_HEAD = /^(.*?)\s*\b(Origin|General|Fighting Style|Epic Boon|ORIGIN|GENERAL|FIGHTING STYLE|EPIC BOON)\s+(?:Feat|FEAT)\b\s*(?:\(\s*Prerequisite:?\s*([^)]*)\))?\s*(.*)$/;
function parseFeats(lines, { source, dict, known }) {
  const heads = [];
  for (let i = 0; i < lines.length; i++) {
    const m = FEAT_HEAD.exec(lines[i]);
    if (!m) continue;
    const pre = m[1].replace(/^[^A-Za-z]+$/, '').trim();
    // "You gain an Origin feat of your choice" is a sentence, not a feat's heading.
    if (/^(You|Your|An?|The|Choose|Gain)\b/i.test(pre)) continue;
    let ni = -1, name = '';
    if (pre && pre.length <= 40 && !/[.,;:]$/.test(pre) && /^[A-Z]/.test(pre)) { ni = i; name = pre; }
    else if (!pre) { ni = prevName(lines, i); if (ni >= 0) name = lines[ni]; }
    if (ni < 0) continue;
    let fixed = false;
    if (known) { name = closest(cleanName(name), known, 0.6); if (!name) continue; fixed = true; }
    heads.push({ i, ni, name, fixed, category: titleCase(m[2]), prereq: (m[3] || '').replace(/\s+/g, ' ').trim(), rest: m[4] });
  }
  const out = [];
  for (let h = 0; h < heads.length; h++) {
    const { i, name, fixed, category, prereq, rest } = heads[h];
    let end = h + 1 < heads.length ? heads[h + 1].ni : Math.min(lines.length, i + 25);
    if (end <= i) end = Math.min(lines.length, i + 25);
    const body = cutAtHeading([rest, ...lines.slice(i + 1, end)]);
    const text = joinText(body, dict);
    if (text.length < 20) continue;
    out.push({ name: fixed ? name : cleanName(name), category, prereq, text: text.slice(0, 6000), repeatable: /\bRepeatable\./.test(text), source });
  }
  return dedupe(out);
}
// Stops a block at the next big heading of the book (all-caps lines in scans, "General Feats" and the like).
function cutAtHeading(lines) {
  const out = [];
  for (const l of lines) {
    if (/^(Origin|General|Fighting Style|Epic Boon) Feats$/i.test(l) || /^(Chapter \d+|Feat Descriptions|Equipment)$/i.test(l)) break;
    out.push(l);
  }
  return out;
}

// ---------------- backgrounds ----------------
// bySkills: names known by their two skills, for scans whose headings are pictures.
function parseBackgrounds(lines, { source, dict, bySkills }) {
  const heads = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^Ability Scores:\s*[A-Z][a-z]+\s*,/i.test(lines[i])) continue;
    const ni = bySkills ? i : prevName(lines, i);
    if (ni < 0) continue;
    heads.push({ i, ni });
  }
  const out = [];
  for (let h = 0; h < heads.length; h++) {
    const { i, ni } = heads[h];
    let end = h + 1 < heads.length ? heads[h + 1].ni : Math.min(lines.length, i + 8);
    end = Math.min(end, i + 6);
    const body = lines.slice(i, end).join(' ').replace(/\s+/g, ' ');
    const get = (label, next) => { const m = new RegExp(`${label}:\\s*(.*?)\\s*(?=(?:${next}):|$)`, 'i').exec(body); return m ? m[1].trim() : ''; };
    const abilities = get('Ability Scores', 'Feat').split(/,|\band\b/).map(s => ABIL[s.replace(/\s+/g, '').toLowerCase()]).filter(Boolean);
    const feat = get('Feat', 'Skill Proficiencies').replace(/\s*\(see[^)]*\)/i, '').trim();
    const skills = get('Skill Proficiencies', 'Tool Proficiency|Equipment').split(/,|\band\b/).map(s => s.trim()).filter(Boolean);
    let name = cleanName(lines[ni]);
    if (bySkills) { name = bySkills[[...skills].map(keyOf).sort().join('|')] || ''; if (!name) continue; }
    const tools = get('Tool Proficiency', 'Equipment');
    let equipment = get('Equipment', 'XXX');
    // The equipment line runs into the next background's story text: stop at the gold or the "(B) 50 GP".
    const em = /^(.*?\(B\)\s*\d+\s*GP)/i.exec(equipment);
    if (em) equipment = em[1];
    if (abilities.length !== 3 || !feat) continue;
    out.push({ name, abilities, feat, skills, tools, equipment, source, text: joinText([`Ability Scores: ${abilities.join(', ')}`, `Feat: ${feat}`, `Skill Proficiencies: ${skills.join(' and ')}`, `Tool Proficiency: ${tools}`, `Equipment: ${equipment}`], dict) });
  }
  return dedupe(out);
}

// ---------------- species ----------------
// Splits "As a Dwarf, you have these special traits. Darkvision. You have ... Dwarven Toughness. Your ..."
function splitTraits(text) {
  const re = /(?:^|(?<=[.!?:)]\s))((?:[A-Z][A-Za-z'-]+)(?:\s(?:[A-Z][A-Za-z'-]+|of|the|and|to|in|with|from|for|at|by|into|over|on|a)){0,4})\.\s+(?=[A-Z])/g;
  const marks = [];
  let m;
  while ((m = re.exec(text))) {
    const name = m[1];
    if (/^(As|You|Your|If|When|While|The|This|Each|On|In|At|For|Choose|Once|Whenever|Until|It|They|Using|Beginning)\b/.test(name)) continue;
    marks.push({ at: m.index, end: m.index + m[0].length, name });
  }
  const traits = [];
  for (let k = 0; k < marks.length; k++) {
    const d = text.slice(marks[k].end, k + 1 < marks.length ? marks[k + 1].at : text.length).trim();
    if (d) traits.push({ n: marks[k].name, d });
  }
  return traits;
}
function parseSpecies(lines, { source, dict, nameOf }) {
  const heads = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /Creature Type:\s*([A-Za-z]+)/.exec(lines[i]);
    if (!m) continue;
    // The name: "<Name> Traits" on this line or just above, or the line above (SRD).
    let name = '';
    const before = lines[i].slice(0, m.index).trim();
    const tm = /^(.+?)\s+TRAITS$/i.exec(before);
    if (tm) name = tm[1];
    let ni = i;
    if (!name) {
      const j = prevName(lines, i);
      if (j >= 0) { ni = j; name = lines[j].replace(/\s+Traits$/i, ''); }
    }
    if (nameOf) name = nameOf(name, i) || name;
    if (!name) continue;
    heads.push({ i, ni, name: cleanName(name), type: m[1] });
  }
  const out = [];
  for (let h = 0; h < heads.length; h++) {
    const { i, ni, name, type } = heads[h];
    let end = h + 1 < heads.length ? heads[h + 1].ni : Math.min(lines.length, i + 40);
    // Stop where the next section of the book starts.
    for (let j = i + 1; j < end; j++) if (/^(Origin Feats|Feat Descriptions|Chapter \d+|Character Backgrounds|Background Descriptions)$/i.test(lines[j])) { end = j; break; }
    const body = joinText(lines.slice(i, end), dict).replace(/\n/g, ' ');
    const size = (/Size:\s*(.*?)\s*(?=Speed:)/.exec(body) || [])[1] || '';
    const speed = Number((/Speed:\s*(\d+)\s*feet/.exec(body) || [])[1] || 30);
    const after = body.replace(/^.*?Speed:\s*\d+\s*feet\s*/, '');
    const traits = splitTraits(after.replace(/^.*?special traits\.\s*/, ''));
    if (!traits.length) continue;
    out.push({ name, type, size: size.replace(/\s+/g, ' '), speed, traits, source });
  }
  return dedupe(out);
}

// ---------------- monsters ----------------
const SIZES = 'Tiny|Small|Medium|Large|Huge|Gargantuan';
const TYPE_LINE = new RegExp(`^((?:${SIZES})(?:\\s+or\\s+(?:${SIZES}))?)\\s+([A-Za-z]+(?:\\s*\\([^)]*\\))?)\\s*,\\s*(.+)$`);
const CR_XP = { 0: 10, '1/8': 25, '1/4': 50, '1/2': 100, 1: 200, 2: 450, 3: 700, 4: 1100, 5: 1800, 6: 2300, 7: 2900, 8: 3900, 9: 5000, 10: 5900,
  11: 7200, 12: 8400, 13: 10000, 14: 11500, 15: 13000, 16: 15000, 17: 18000, 18: 20000, 19: 22000, 20: 25000, 21: 33000, 22: 41000,
  23: 50000, 24: 62000, 25: 75000, 26: 90000, 27: 105000, 28: 120000, 29: 135000, 30: 155000 };
const crNum = cr => (String(cr).includes('/') ? 1 / Number(String(cr).split('/')[1]) : Number(cr));
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const TYPE_HEAD = new RegExp(`^((?:${SIZES})(?:\\s+[oO]r\\s+(?:${SIZES}))?)\\s+([A-Za-z]+(?:\\s*\\([^)]*\\))?)\\s*,\\s*(.+?)(?=\\s+AC\\b|$)(.*)$`);
const FORM_HEAD = new RegExp(`^(${SIZES});\\s*(Your Creature Type.*)$`);
const SECTION_WORDS =['Traits', 'Actions', 'Bonus Actions', 'Reactions', 'Legendary Actions'];
const NOT_ENTRY = /^(The|If|When|While|Each|On|It|A|An|In|This|These|Some|Many|Most|Hit|Failure|Success|Trigger|Response|Melee|Ranged|Its|They|As|At|For|Once|Until|Then)\b/;

// A section's text cut into its entries: "Multiattack. The ... Rend. Melee Attack Roll: ..."
function entriesOf(text) {
  const re = /(?:^|(?<=[.!?)"]\s))([A-Z][A-Za-z'\-]*(?:\s+(?:[A-Z][A-Za-z'\-]*|of|the|and|to|in|with|from|a|an|on|or)){0,6}(?:\s*\([^)]{1,60}\))?)\.\s+/g;
  const marks = [];
  let m;
  while ((m = re.exec(text))) {
    if (NOT_ENTRY.test(m[1]) || SECTION_WORDS.includes(m[1])) continue;
    marks.push({ at: m.index, end: m.index + m[0].length, n: m[1].trim() });
  }
  const out = [];
  const pre = (marks.length ? text.slice(0, marks[0].at) : text).trim();
  if (pre.length > 3) out.push({ n: /^Legendary Action Uses/.test(pre) ? 'Legendary Actions' : 'Note', d: pre });
  marks.forEach((k, j) => out.push({ n: k.n, d: text.slice(k.end, j + 1 < marks.length ? marks[j + 1].at : text.length).trim() }));
  return out.filter(e => e.d).map(e => ({ n: e.n, d: e.d.slice(0, 2000) }));
}

function parseMonsters(lines, { source, dict }) {
  const heads = [];
  for (let i = 0; i < lines.length; i++) {
    let m = TYPE_HEAD.exec(lines[i]);
    // A druid's form ("Large; Your Creature Type And Alignment Don't Change. ... AC 15 + your Wisdom modifier")
    const fm = !m && FORM_HEAD.exec(lines[i]);
    if (fm) m = [fm[0], fm[1], 'beast', '', fm[2]];
    if (!m) continue;
    // A stat block's next few lines (or the rest of this one) give AC and HP.
    const near = [m[4], ...lines.slice(i + 1, i + 9)].join(' ');
    if (!/\bAC\s*'?\d+/.test(near) || !/\bHP\s*\d+/.test(near)) continue;
    const ni = prevName(lines, i);
    if (ni < 0) continue;
    heads.push({ i, ni, size: m[1].split(' ')[0], type: m[2], align: m[3], rest: m[4], form: !!fm });
  }
  const out = [];
  for (let h = 0; h < heads.length; h++) {
    const { i, ni, size, type, align, rest, form } = heads[h];
    const end = h + 1 < heads.length ? heads[h + 1].ni : Math.min(lines.length, i + 80);
    let block = [rest, ...lines.slice(i + 1, end)];
    // The book's own text after the block (the next creature's story) is cut off: a heading-like line
    // followed by a paragraph that isn't an entry, once the challenge rating has been seen.
    const crAt = block.findIndex(l => /\bCR\s*(\d|None|-)/.test(l));
    if (crAt >= 0) {
      for (let j = crAt + 1; j < block.length; j++) {
        const l = block[j];
        if (!l || SECTION_WORDS.includes(l.trim()) || !looksLikeName(l)) continue;
        let nx = '';
        for (let q = j + 1; q < block.length; q++) if (block[q]) { nx = block[q]; break; }
        if (nx.length > 80 && !/^[A-Z][^.]{1,60}\.\s/.test(nx) && !SECTION_WORDS.some(w => nx.startsWith(w + ' '))) { block = block.slice(0, j); break; }
      }
    }
    const flat = joinText(block, dict).replace(/\s+/g, ' ');
    const ac = /\bAC\s*'?(\d+)/.exec(flat);
    const hp = /\bHP\s*(\d+)\s*(?:\(([^)]*)\))?/.exec(flat);
    const speed = /Speed\s+(.*?)\s*(?=MOD|\bMod\b|\bStr\b|\bInitiative\b|$)/.exec(flat);
    const AB = ['Str', 'Dex', 'Con', 'Int', 'Wis', 'Cha'];
    const abil = AB.map(a => { const m = new RegExp(`\\b${a}\\s+(\\d{1,2})\\b`).exec(flat); return m ? Number(m[1]) : null; });
    let cr = /\bCR\s+(\d+\/\d+|\d+)/.exec(flat);
    // Numbers that depend on who summons it or on the spell's level ("AC 12 + the spell's level",
    // "HP 50 (Demon only) or 40 (Devil only) ...", "Temp HP 3 times your Druid level"): worked out at the table.
    const acText = (/\bAC\s+(.*?)\s*(?=\bInitiative\b|\b(?:Temp\s+)?HP\b)/.exec(flat) || [])[1] || '';
    const hpText = (/\b(?:Temp\s+)?HP\s+(.*?)\s*(?=\bSpeed\b)/.exec(flat) || [])[1] || '';
    const scales = /spell|your|level|only\)/i.test(`${acText} ${hpText}`);
    if (scales && !cr) {
      const at = flat.search(/\bCR\s*(None|-)/);
      cr = Object.assign(['CR 0', '0'], { index: at >= 0 ? at : Math.max(0, flat.search(/\b(Traits|Actions)\b/)) });
    }
    if (form) for (let k = 0; k < 6; k++) if (abil[k] == null) abil[k] = 10;
    if (!ac || !hp || !cr || abil.some(v => v == null) || !(cr[1] in CR_XP)) continue;
    // Saving throws: where a save differs from the modifier, the creature is proficient.
    const saves = [];
    const inline = AB.map(a => new RegExp(`\\b${a}\\s+\\d{1,2}\\s+([+-]\\d+)\\s+([+-]\\d+)`).exec(flat));
    if (inline.every(Boolean)) inline.forEach((m, k) => { if (m[1] !== m[2]) saves.push(`${AB[k]} ${m[2]}`); });
    else {
      // Rows of three: "Str Dex Con / Mod / Save", then "Int Wis Cha / Mod / Save".
      const mods = [...flat.matchAll(/\bMod\s+([+-]\d+)\s+([+-]\d+)\s+([+-]\d+)/g)];
      const svs = [...flat.matchAll(/\bSave\s+([+-]\d+)\s+([+-]\d+)\s+([+-]\d+)/g)];
      if (mods.length === 2 && svs.length === 2) {
        const order = flat.indexOf('Int ') < flat.indexOf('Str ') ? [3, 4, 5, 0, 1, 2] : [0, 1, 2, 3, 4, 5];
        order.forEach((ab, k) => { const r = Math.floor(k / 3), c = (k % 3) + 1; if (mods[r][c] !== svs[r][c]) saves.push(`${AB[ab]} ${svs[r][c]}`); });
      }
    }
    const grab = label => { const m = new RegExp(`\\b${label}\\s+(.*?)\\s*(?=\\b(?:Skills|Resistances|Vulnerabilities|Immunities|Gear|Senses|Languages|CR)\\b|$)`).exec(flat); return m ? m[1].trim() : ''; };
    const immun = grab('Immunities');
    // Immunities list damage types, then conditions after a semicolon.
    const CONDS = /^(Blinded|Charmed|Deafened|Exhaustion|Frightened|Grappled|Incapacitated|Invisible|Paralyzed|Petrified|Poisoned|Prone|Restrained|Stunned|Unconscious)$/;
    let [dmgImm, condImm] = immun.includes(';') ? immun.split(';').map(s => s.trim()) : [immun, ''];
    // Only conditions listed ("Charmed, Frightened"): they're condition immunities.
    if (!condImm && dmgImm && dmgImm.split(/,\s*/).every(x => CONDS.test(x))) { condImm = dmgImm; dmgImm = ''; }
    // Sections: their headings are words in the text, each followed by an entry ("Actions Multiattack. ...").
    const afterCr = flat.slice(cr.index);
    const secRe = /\b(Legendary Actions|Bonus Actions|Reactions|Actions|Traits)\b(?=\s+(?:[A-Z][^.]{0,70}\.\s|Legendary Action Uses))/g;
    const cuts = [];
    let sm;
    while ((sm = secRe.exec(afterCr))) cuts.push({ at: sm.index, end: sm.index + sm[0].length, k: sm[1] });
    const sec = { Traits: [], Actions: [], 'Bonus Actions': [], Reactions: [], 'Legendary Actions': [] };
    cuts.forEach((c, j) => sec[c.k].push(...entriesOf(afterCr.slice(c.end, j + 1 < cuts.length ? cuts[j + 1].at : afterCr.length).trim())));
    const name = cleanName(lines[ni]);
    out.push({
      id: slug(name), name, size, type: type.toLowerCase(), align: align.toLowerCase(),
      ac: Number(ac[1]), acNote: '', hp: Number(hp[1]), hd: (hp[2] || '').replace(/\s+/g, ''),
      speed: speed ? speed[1].trim() : '30 ft.', abil,
      saves: saves.join(', '), skills: grab('Skills'), vuln: grab('Vulnerabilities'), resist: grab('Resistances'), immune: dmgImm, condImmune: condImm,
      senses: grab('Senses'), languages: grab('Languages') || '--',
      cr: cr[1], crNum: crNum(cr[1]), xp: CR_XP[cr[1]], pb: Math.floor((Math.max(1, crNum(cr[1])) - 1) / 4) + 2,
      traits: sec.Traits,
      actions: [...sec.Actions, ...sec['Bonus Actions'].map(e => ({ n: `${e.n} (Bonus Action)`, d: e.d }))],
      reactions: sec.Reactions, legendary: sec['Legendary Actions'], source,
      ...(scales ? { scale: {
        ac: acText, hp: hpText,
        base: Number((/above (\d+)/.exec(`${hpText} ${acText}`) || [])[1]) || (/spell/i.test(acText + hpText) ? 1 : 0),
        variants: [...new Set([...flat.matchAll(/\((\w+) [Oo]nly\)/g)].map(x => x[1][0].toUpperCase() + x[1].slice(1).toLowerCase()))],
        form: !!form,
        // "Your Strength and Dexterity scores are equal to your Wisdom score"
        abilFrom: form && /Strength and Dexterity scores are equal to your Wisdom/.test(flat) ? { STR: 'WIS', DEX: 'WIS' } : null,
      } } : {}),
    });
  }
  return dedupe(out);
}


// ---------------- class features ----------------
// "Level 3: Frenzy" headings in a stretch of the book, and the text under each.
const LEVEL_HEAD = /^LEVEL\s*(\d{1,2})\s*:\s*(.+)$/i;
function featuresIn(lines, dict) {
  const out = [];
  let cur = null;
  const flush = () => {
    if (!cur) return;
    cur.d = joinText(dropTables(cur.lines), dict).slice(0, 14000); // (lists like the Battle Master's maneuvers are long)
    // "Oath of Devotion Spells": keep the table itself, so its spells can be given at the right levels.
    if (/Spells$/i.test(cur.n)) cur.t = cur.lines.filter(Boolean).join('\n').slice(0, 2500);
    delete cur.lines;
    out.push(cur);
  };
  for (const l of lines) {
    const m = LEVEL_HEAD.exec(l);
    if (m) {
      flush();
      // Some scans run the first sentence onto the heading line: split it off where a sentence starts.
      let name = m[2].trim();
      let first = '';
      const up = /^((?:[A-Z][A-Z'\-]+\s+)*[A-Z][A-Z'\-]+)\s+([A-Z][a-z].{20,})$/.exec(name);
      const sm = /^(.+?)\s+((?:You|Your|When|Whenever|As|If|At|The|Each|While|Immediately|Once|In|On|Instead|Starting|This|Divine|Choose|During)\b.*)$/.exec(name);
      if (up) { name = up[1]; first = up[2]; }
      else if (sm && sm[1].split(' ').length <= 7 && /[A-Z]{2}/.test(sm[1])) { name = sm[1]; first = sm[2]; }
      cur = { level: Number(m[1]), n: cleanName(name), lines: first ? [first] : [] };
      continue;
    }
    if (cur) cur.lines.push(l);
  }
  flush();
  return out;
}
// Tables come out of a PDF as runs of short lines: drop them.
function dropTables(lines) {
  const out = [];
  let run = [];
  const flushRun = () => { if (run.length < 4) out.push(...run); run = []; };
  for (const l of lines) {
    const t = l.trim();
    if (t && t.length < 45 && !/[.:]$/.test(t)) run.push(l);
    else if (!t && run.length) continue;
    else { flushRun(); out.push(l); }
  }
  flushRun();
  return out;
}

function dedupe(list) {
  const seen = new Map();
  for (const x of list) {
    const k = keyOf(x.name);
    const old = seen.get(k);
    // keep the fuller one
    if (!old || JSON.stringify(x).length > JSON.stringify(old).length) seen.set(k, x);
  }
  return [...seen.values()];
}

module.exports = { setFixes, parseSpells, parseFeats, parseBackgrounds, parseSpecies, parseMonsters, featuresIn, dropTables, splitTraits, cleanName, closest, setDict, keyOf, CLASS_NAMES, ABIL, LEVEL_HEAD, slug, crNum, CR_XP };
