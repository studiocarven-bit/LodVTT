'use strict';
// Builds public/srd/classes.json (the 12 SRD classes, each with its one SRD subclass) for leveling up at the table.
// Usage: node scripts/build-srd-classes.js <folder with 5e-SRD-Classes.json, -Levels.json, -Features.json, -Subclasses.json>
// Source data: https://github.com/5e-bits/5e-database (src/2014/en). Content: SRD 5.1 by Wizards of the Coast LLC, CC-BY-4.0.

const fs = require('fs');
const path = require('path');

const dir = process.argv[2];
if (!dir) { console.error('Usage: node scripts/build-srd-classes.js <folder>'); process.exit(1); }
const load = name => JSON.parse(fs.readFileSync(path.join(dir, `5e-SRD-${name}.json`), 'utf8'));
let classes, levels, features, subclasses;
try {
  classes = load('Classes'); levels = load('Levels'); features = load('Features'); subclasses = load('Subclasses');
} catch {
  // also accept the short names used when downloading
  const short = name => JSON.parse(fs.readFileSync(path.join(dir, `${name}.json`), 'utf8'));
  classes = short('Classes'); levels = short('Levels'); features = short('Features'); subclasses = short('Subclasses');
}

const CASTER = { bard: 'full', cleric: 'full', druid: 'full', sorcerer: 'full', wizard: 'full', paladin: 'half', ranger: 'half', warlock: 'pact' };
const featureText = new Map(features.map(f => [f.index, (f.desc || []).join('\n\n')]));
const featureByIndex = new Map(features.map(f => [f.index, f]));
const titleCase = s => s.replace(/\b\w/g, c => c.toUpperCase());

// Options a feature asks you to pick: a Fighting Style, Metamagic, Expertise, a favoured enemy…
//   kind 'feature':   each pick becomes its own feature card (Fighting Style: Defense)
//   kind 'expertise': skills (or thieves' tools) whose proficiency bonus doubles
//   kind 'text':      a word added to the feature (Favored Enemy: undead)
function choiceFor(index) {
  const f = featureByIndex.get(index);
  const fs = f && f.feature_specific;
  if (!fs) return null;
  if (fs.subfeature_options) {
    const o = fs.subfeature_options;
    const options = (o.from.options || []).filter(x => x.item).map(x => ({ n: x.item.name, d: featureText.get(x.item.index) || '' }));
    return options.length ? { kind: 'feature', choose: o.choose || 1, options } : null;
  }
  if (fs.expertise_options) {
    // Flatten nested choices (a rogue picks two skills, or one skill and thieves' tools): two picks from all of them.
    const names = new Set();
    const walk = list => { for (const x of list || []) { if (x.item) names.add(x.item.name.replace(/^Skill:\s*/, '')); if (x.choice) walk(x.choice.from.options); } };
    walk(fs.expertise_options.from.options);
    if (/^rogue-/.test(index)) names.add("Thieves' Tools");
    return { kind: 'expertise', choose: 2, options: [...names].map(n => ({ n })) };
  }
  for (const key of ['enemy_type_options', 'terrain_type_options']) {
    if (fs[key]) return { kind: 'text', choose: fs[key].choose || 1, options: fs[key].from.options.map(s => ({ n: titleCase(String(s)) })) };
  }
  return null;
}
// Eldritch Invocations, with what each needs: a warlock level, a pact boon, or the eldritch blast cantrip.
function invocationsFor(classIndex) {
  return features.filter(f => f.parent && f.parent.index === 'eldritch-invocations' && f.class.index === classIndex).map(f => {
    const pre = {};
    for (const p of f.prerequisites || []) {
      if (p.type === 'level') pre.level = p.level;
      if (p.type === 'spell') pre.spell = 'Eldritch Blast';
      if (p.type === 'feature') pre.feature = (featureByIndex.get(p.feature.split('/').pop()) || {}).name || '';
    }
    return { n: f.name.replace(/^Eldritch Invocation:\s*/, ''), d: (f.desc || []).join('\n\n'), pre };
  }).sort((a, b) => a.n.localeCompare(b.n));
}

function byLevel(list) {
  const out = {};
  for (const l of list) {
    const feats = (l.features || []).map(f => {
      const c = choiceFor(f.index);
      return c ? { n: f.name, d: featureText.get(f.index) || '', choice: c } : { n: f.name, d: featureText.get(f.index) || '' };
    }).filter(f => f.n);
    if (feats.length) out[l.level] = feats;
  }
  return out;
}

// How each caster gets new spells when leveling (5e 2014):
// known: learns a fixed number (and may swap one per level); prepared: picks from the whole list each day;
// spellbook: the wizard adds two spells to the book each level and prepares from the book.
const PREP = { bard: 'known', ranger: 'known', sorcerer: 'known', warlock: 'known', cleric: 'prepared', druid: 'prepared', paladin: 'prepared', wizard: 'spellbook' };

// Per level: whether it grants an Ability Score Improvement, cantrips known, spells known, highest spell level from this class alone.
function progression(list) {
  const out = {};
  let prevAsi = 0;
  for (const l of list.slice().sort((a, b) => a.level - b.level)) {
    const sc = l.spellcasting || {};
    let maxSpell = 0;
    for (let i = 1; i <= 9; i++) if ((sc[`spell_slots_level_${i}`] || 0) > 0) maxSpell = i;
    const cs = l.class_specific || {};
    out[l.level] = {
      asi: (l.ability_score_bonuses || 0) > prevAsi,
      cantrips: sc.cantrips_known || 0,
      known: sc.spells_known || 0,
      maxSpell: cs.slot_level || maxSpell, // warlocks' pact slot level
      invocations: cs.invocations_known || 0,
    };
    prevAsi = l.ability_score_bonuses || 0;
  }
  return out;
}
// Multiclassing prerequisites, e.g. [{ STR: 13 }] or [{ STR: 13 }, { DEX: 13 }] when either will do.
function prereqs(c) {
  const mc = c.multi_classing || {};
  if (Array.isArray(mc.prerequisites)) return [Object.fromEntries(mc.prerequisites.map(p => [p.ability_score.index.toUpperCase(), p.minimum_score]))];
  if (mc.prerequisite_options && Array.isArray(mc.prerequisite_options.from && mc.prerequisite_options.from.options)) {
    return mc.prerequisite_options.from.options.map(o => ({ [o.ability_score.index.toUpperCase()]: o.minimum_score }));
  }
  return [];
}

const out = classes.map(c => {
  const sub = subclasses.find(s => s.class && s.class.index === c.index);
  const own = levels.filter(l => l.class && l.class.index === c.index && !l.subclass);
  const subLevels = sub ? levels.filter(l => l.subclass && l.subclass.index === sub.index).map(l => l.level) : [];
  return {
    id: c.index,
    name: c.name,
    hitDie: c.hit_die,
    saves: (c.saving_throws || []).map(s => s.index.toUpperCase()),
    caster: CASTER[c.index] || 'none',
    castAbility: c.spellcasting ? c.spellcasting.spellcasting_ability.index.toUpperCase() : '',
    prep: PREP[c.index] || '',
    subclassLevel: subLevels.length ? Math.min(...subLevels) : 3,
    multiclass: prereqs(c),
    progression: progression(own),
    invocations: c.index === 'warlock' ? invocationsFor('warlock') : undefined,
    levels: byLevel(own),
    subclass: sub ? {
      id: sub.index,
      name: sub.name,
      levels: byLevel(levels.filter(l => l.subclass && l.subclass.index === sub.index)),
    } : null,
  };
});

const dest = path.join(__dirname, '..', 'public', 'srd', 'classes.json');
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.writeFileSync(dest, JSON.stringify(out));
console.log(`Wrote ${out.length} classes to ${dest} (${Math.round(fs.statSync(dest).size / 1024)} KB)`);
