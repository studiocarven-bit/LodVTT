'use strict';
// The twelve classes as the 2024 rules have them: features read from the SRD 5.2 text, the numbers that
// level up uses (cantrips, prepared spells, highest spell level, invocations, feat levels) kept here.

const path = require('path');
const fs = require('fs');
const { joinText, titleCase } = require('./text');
const { featuresIn, dropTables, splitTraits, cleanName, CLASS_NAMES } = require('./d2024');

// Per level 1..20.
const range = (...runs) => { const out = []; for (const [n, v] of runs) for (let i = 0; i < n; i++) out.push(v); return out; };
const FULL_MAX = range([2, 1], [2, 2], [2, 3], [2, 4], [2, 5], [2, 6], [2, 7], [2, 8], [4, 9]);
const HALF_MAX = range([4, 1], [4, 2], [4, 3], [4, 4], [4, 5]);
const PACT_MAX = range([2, 1], [2, 2], [2, 3], [2, 4], [12, 5]);
const NONE = range([20, 0]);
const CASTING = {
  Bard: { caster: 'full', ability: 'CHA', prep: 'known', cantrips: range([3, 2], [6, 3], [11, 4]), prepared: [4, 5, 6, 7, 9, 10, 11, 12, 14, 15, 16, 16, 17, 17, 18, 18, 19, 20, 21, 22], max: FULL_MAX },
  Cleric: { caster: 'full', ability: 'WIS', prep: 'prepared', cantrips: range([3, 3], [6, 4], [11, 5]), prepared: [4, 5, 6, 7, 9, 10, 11, 12, 14, 15, 16, 16, 17, 17, 18, 18, 19, 20, 21, 22], max: FULL_MAX },
  Druid: { caster: 'full', ability: 'WIS', prep: 'prepared', cantrips: range([3, 2], [6, 3], [11, 4]), prepared: [4, 5, 6, 7, 9, 10, 11, 12, 14, 15, 16, 16, 17, 17, 18, 18, 19, 20, 21, 22], max: FULL_MAX },
  Paladin: { caster: 'half24', ability: 'CHA', prep: 'prepared', cantrips: NONE, prepared: [2, 3, 4, 5, 6, 6, 7, 7, 9, 9, 10, 10, 11, 11, 12, 12, 14, 14, 15, 15], max: HALF_MAX },
  Ranger: { caster: 'half24', ability: 'WIS', prep: 'known', cantrips: NONE, prepared: [2, 3, 4, 5, 6, 6, 7, 7, 9, 9, 10, 10, 11, 11, 12, 12, 14, 14, 15, 15], max: HALF_MAX },
  Sorcerer: { caster: 'full', ability: 'CHA', prep: 'known', cantrips: range([3, 4], [6, 5], [11, 6]), prepared: [2, 4, 6, 7, 9, 10, 11, 12, 14, 15, 16, 16, 17, 17, 18, 18, 19, 20, 21, 22], max: FULL_MAX },
  Warlock: { caster: 'pact', ability: 'CHA', prep: 'known', cantrips: range([3, 2], [6, 3], [11, 4]), prepared: [2, 3, 4, 5, 6, 7, 8, 9, 10, 10, 11, 11, 12, 12, 13, 13, 14, 14, 15, 15], max: PACT_MAX },
  Wizard: { caster: 'full', ability: 'INT', prep: 'spellbook', cantrips: range([3, 3], [6, 4], [11, 5]), prepared: [4, 5, 6, 7, 9, 10, 11, 12, 14, 15, 16, 16, 17, 18, 19, 21, 22, 23, 24, 25], max: FULL_MAX },
};
const INVOCATIONS = range([1, 1], [3, 3], [2, 5], [2, 6], [3, 7], [3, 8], [3, 9], [3, 10]);
// Ability Score Improvement (now a General feat) levels, and level 19's Epic Boon.
const FEAT_LEVELS = { Fighter: [4, 6, 8, 12, 14, 16, 19], Rogue: [4, 8, 10, 12, 16, 19] };
// Multiclassing in 2024: 13 in the class's primary ability.
const PRIMARY = { Barbarian: [{ STR: 13 }], Bard: [{ CHA: 13 }], Cleric: [{ WIS: 13 }], Druid: [{ WIS: 13 }], Fighter: [{ STR: 13 }, { DEX: 13 }], Monk: [{ DEX: 13, WIS: 13 }], Paladin: [{ STR: 13, CHA: 13 }], Ranger: [{ DEX: 13, WIS: 13 }], Rogue: [{ DEX: 13 }], Sorcerer: [{ CHA: 13 }], Warlock: [{ CHA: 13 }], Wizard: [{ INT: 13 }] };

// The 2014 file keeps hit dice and saving throws (unchanged in 2024).
function oldClasses() {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'public', 'srd', 'classes.json'), 'utf8')); } catch { return []; }
}

function progression(name) {
  const c = CASTING[name];
  const featLv = FEAT_LEVELS[name] || [4, 8, 12, 16, 19];
  const out = {};
  for (let lv = 1; lv <= 20; lv++) {
    out[lv] = {
      asi: featLv.includes(lv), boon: lv === 19,
      cantrips: c ? c.cantrips[lv - 1] : 0,
      known: c && c.prep === 'known' ? c.prepared[lv - 1] : 0,
      prepared: c ? c.prepared[lv - 1] : 0,
      maxSpell: c ? c.max[lv - 1] : 0,
      invocations: name === 'Warlock' ? INVOCATIONS[lv - 1] : 0,
    };
  }
  return out;
}

const byLevel = feats => {
  const out = {};
  for (const f of feats) (out[f.level] = out[f.level] || []).push({ n: f.n, d: f.d, ...(f.replaces ? { replaces: f.replaces } : {}), ...(f.t ? { t: f.t } : {}) });
  return out;
};

// Options listed under a heading: "Agonizing Blast / Prerequisite: ... / text", "Careful Spell / Cost: ... / text".
function optionsIn(lines, dict) {
  const out = [];
  let cur = null;
  const nextText = i => { for (let j = i + 1; j < lines.length; j++) if (lines[j]) return lines[j]; return ''; };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l) continue;
    const nx = nextText(i);
    if (l.length <= 40 && /^[A-Z]/.test(l) && !/[.,;:]$/.test(l) && !/^(Prerequisite|Cost):/.test(l) && (/^(Prerequisite|Cost):/.test(nx) || (nx.length > 40 && /^[A-Z]/.test(nx)))) {
      if (cur) out.push(cur);
      cur = { n: cleanName(l), lines: [] };
      continue;
    }
    if (cur) cur.lines.push(l);
  }
  if (cur) out.push(cur);
  return out.map(o => {
    const pre = {};
    const first = o.lines[0] || '';
    const pm = /^Prerequisite:\s*(.*)$/.exec(first);
    if (pm) {
      pre.text = pm[1];
      const lv = /Level (\d+)\+/.exec(pm[1]);
      if (lv) pre.level = Number(lv[1]);
      const ft = /([A-Z][A-Za-z ]+?) Invocation/.exec(pm[1]);
      if (ft) pre.feature = `Eldritch Invocation: ${ft[1].trim()}`;
    }
    const body = pm ? o.lines.slice(1) : o.lines;
    return { n: o.n, d: joinText((pm ? [`Prerequisite: ${pm[1]}`] : []).concat(body), dict), pre };
  }).filter(o => o.d.length > 20);
}

// "You gain one of the following options of your choice. Protector. ... Thaumaturge. ..." as a choice.
function choiceFromText(fe) {
  if (/^Expertise$/i.test(fe.n)) return { kind: 'expertise', choose: 2, options: [] };
  // ("feature options of 7 your choice": a scan's stray marks are allowed in between)
  const m = /(?:dedicated yourself to one of the following|You gain one of the following (?:\w+ )?options? of (?:\S{1,3} )?your choice|Choose one of the following)[^.]*\.\s*/.exec(fe.d);
  if (!m) return null;
  const sentence = fe.d.slice(Math.max(0, fe.d.lastIndexOf('.', m.index) + 1), m.index);
  if (/\b(Whenever|When)\b/.test(sentence)) return null;
  const opts = splitTraits(fe.d.slice(m.index + m[0].length).replace(/\n/g, ' '));
  if (opts.length < 2 || opts.length > 8) return null;
  return { kind: 'feature', choose: 1, options: opts.map(o => ({ n: `${fe.n}: ${o.n}`, d: o.d })) };
}

// The SRD's classes: everything between "<Class>" + "Core <Class> Traits" and the next class.
function parseSrdClasses(lines, dict, source) {
  const starts = [];
  for (const name of CLASS_NAMES) {
    const i = lines.findIndex((l, k) => l === name && lines.slice(k + 1, k + 4).some(x => x === `Core ${name} Traits`));
    if (i >= 0) starts.push({ name, i });
  }
  starts.sort((a, b) => a.i - b.i);
  const endAll = lines.findIndex((l, k) => k > (starts[starts.length - 1] || {}).i && /^Character Origins$/.test(l));
  const old = oldClasses();
  const out = [];
  starts.forEach((s, k) => {
    const region = lines.slice(s.i, k + 1 < starts.length ? starts[k + 1].i : endAll > 0 ? endAll : s.i + 1500);
    // Split off the option lists and spell lists, and the subclass.
    let invo = [], meta = [], base = [], sub = [], subName = '';
    let mode = 'base';
    for (const l of region) {
      const sm = new RegExp(`^${s.name} Subclass:\\s*(.+)$`).exec(l);
      if (sm) { mode = 'sub'; subName = cleanName(sm[1]); continue; }
      if (/^Eldritch Invocation Options$/.test(l)) { mode = 'invo'; continue; }
      if (/^Metamagic Options$/.test(l)) { mode = 'meta'; continue; }
      if (new RegExp(`^${s.name} Spell List$`).test(l)) { mode = mode === 'sub' ? 'subskip' : 'skip'; continue; }
      if (mode === 'skip' && /^LEVEL\s*\d+:/i.test(l)) mode = 'base';
      if (mode === 'base') base.push(l);
      else if (mode === 'sub') sub.push(l);
      else if (mode === 'invo') invo.push(l);
      else if (mode === 'meta') meta.push(l);
    }
    const o = old.find(x => x.name === s.name) || {};
    const c = CASTING[s.name];
    // "Starting Equipment / Choose A or B: (A) ... ; or (B) 75 GP" (it can run over a few lines).
    // (columns can put other text before it, so it's found by its shape)
    const flatRegion = region.slice(0, 120).filter(l => l && !/^§/.test(l)).join(' ').replace(/(\w)- (\w)/g, '$1$2');
    const em = /Choose A(?:, B,)? or [BC]:\s*\(A\)[\s\S]*?\([BC]\)\s*[\d,]+\s*GP/.exec(flatRegion);
    const equipment = em ? em[0] : '';
    // "Choose 2: Animal Handling, Athletics, ..." or "Choose any 3 skills": the class's level 1 skills.
    const sk = /Choose (any )?(\d)(?: skills?)?[^:]*:?\s*(.*?)(?=\s+(?:Weapon Proficiencies|Tool Proficiencies|Armor Training|Starting Equipment|Becoming|Simple|Choose A))/.exec(flatRegion);
    const skillsText = sk ? { how: sk[1] || '', n: Number(sk[2]), list: sk[3] } : null;
    const feats = featuresIn(base, dict);
    for (const f of feats) { const ch = choiceFromText(f); if (ch) f.choice = ch; }
    const levels = {};
    for (const f of feats) (levels[f.level] = levels[f.level] || []).push(f.choice ? { n: f.n, d: f.d, choice: f.choice } : { n: f.n, d: f.d });
    const subFeats = featuresIn(sub, dict);
    const klass = {
      id: s.name.toLowerCase(), name: s.name, edition: '2024', source,
      hitDie: o.hitDie || 8, saves: o.saves || [],
      caster: c ? c.caster : 'none', castAbility: c ? c.ability : '', prep: c ? c.prep : '',
      subclassLevel: 3, multiclass: PRIMARY[s.name] || [], equipment, skillsText,
      progression: progression(s.name), levels,
      subclasses: subName && subFeats.length ? [{ id: subName.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name: subName, source, levels: byLevel(subFeats) }] : [],
    };
    if (s.name === 'Warlock') klass.invocations = optionsIn(invo, dict);
    if (s.name === 'Sorcerer') {
      const opts = optionsIn(meta, dict);
      const mm = (levels[2] || []).find(f => f.n === 'Metamagic');
      if (mm && opts.length) mm.choice = { kind: 'feature', choose: 2, options: opts.map(x => ({ n: `Metamagic: ${x.n}`, d: x.d })) };
    }
    out.push(klass);
  });
  return out;
}

module.exports = { parseSrdClasses, optionsIn, byLevel, choiceFromText, dropTables, CASTING };
