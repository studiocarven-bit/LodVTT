'use strict';
// Builds public/srd/monsters.json from the 5e-database (5e-bits) SRD monster file.
// Usage: node scripts/build-srd.js path/to/5e-SRD-Monsters.json
// Source data: https://github.com/5e-bits/5e-database (src/2014/en/5e-SRD-Monsters.json)
// Content: System Reference Document 5.1 by Wizards of the Coast LLC, CC-BY-4.0.

const fs = require('fs');
const path = require('path');

const input = process.argv[2];
if (!input) { console.error('Usage: node scripts/build-srd.js <5e-SRD-Monsters.json>'); process.exit(1); }
const raw = JSON.parse(fs.readFileSync(input, 'utf8'));
if (!Array.isArray(raw)) throw new Error('Expected an array of monsters');

const s = v => (typeof v === 'string' ? v : '');
const n = v => (Number.isFinite(v) ? v : 0);
const cap = t => t.charAt(0).toUpperCase() + t.slice(1);
const join = arr => (Array.isArray(arr) ? arr.map(x => (typeof x === 'string' ? x : s(x && x.name))).filter(Boolean).join(', ') : '');

function cr(v) {
  if (v === 0.125) return '1/8';
  if (v === 0.25) return '1/4';
  if (v === 0.5) return '1/2';
  return String(n(v));
}

function armor(list) {
  const a = Array.isArray(list) && list[0];
  if (!a) return { ac: 10, note: '' };
  let note = '';
  if (a.type === 'natural') note = 'natural armor';
  else if (a.type === 'armor' && Array.isArray(a.armor)) note = a.armor.map(x => s(x.name).toLowerCase()).join(', ');
  else if (a.type === 'spell' && a.spell) note = 'with ' + s(a.spell.name).toLowerCase();
  else if (a.type === 'condition' && a.condition) note = 'while ' + s(a.condition.name).toLowerCase();
  const extra = list.slice(1).map(x => `${n(x.value)}${x.type === 'condition' && x.condition ? ' while ' + s(x.condition.name).toLowerCase() : ''}`);
  return { ac: n(a.value), note: [note, ...extra].filter(Boolean).join('; ') };
}

function speed(sp) {
  if (!sp || typeof sp !== 'object') return '';
  return Object.entries(sp).map(([k, v]) => {
    if (k === 'hover') return v ? '(hover)' : '';
    return k === 'walk' ? s(v) : `${k} ${s(v)}`;
  }).filter(Boolean).join(', ');
}

function profs(list, prefix) {
  return (Array.isArray(list) ? list : [])
    .filter(p => p.proficiency && s(p.proficiency.name).startsWith(prefix))
    .map(p => {
      let name = s(p.proficiency.name).slice(prefix.length).trim();
      if (prefix.startsWith('Saving')) name = cap(name.toLowerCase());
      return `${name} ${p.value >= 0 ? '+' : ''}${n(p.value)}`;
    }).join(', ');
}

function senses(se) {
  if (!se || typeof se !== 'object') return '';
  return Object.entries(se).map(([k, v]) => (k === 'passive_perception' ? `passive Perception ${v}` : `${k} ${s(String(v))}`)).join(', ');
}

function usage(u) {
  if (!u) return '';
  if (u.type === 'per day') return ` (${n(u.times)}/Day)`;
  if (u.type === 'recharge on roll') return n(u.min_value) >= 6 ? ' (Recharge 6)' : ` (Recharge ${n(u.min_value)}–6)`;
  if (u.type === 'recharge after rest') return ` (Recharges after a ${(u.rest_types || []).join(' or ')} Rest)`;
  return '';
}

const entries = list => (Array.isArray(list) ? list : []).map(a => ({ n: s(a.name) + usage(a.usage), d: s(a.desc) })).filter(a => a.n);

const out = raw.map(m => {
  const { ac, note } = armor(m.armor_class);
  return {
    id: s(m.index),
    name: s(m.name),
    size: s(m.size),
    type: s(m.type) + (m.subtype ? ` (${s(m.subtype)})` : ''),
    align: s(m.alignment),
    ac,
    acNote: note,
    hp: n(m.hit_points),
    hd: s(m.hit_points_roll) || s(m.hit_dice),
    speed: speed(m.speed),
    abil: [m.strength, m.dexterity, m.constitution, m.intelligence, m.wisdom, m.charisma].map(n),
    saves: profs(m.proficiencies, 'Saving Throw:'),
    skills: profs(m.proficiencies, 'Skill:'),
    vuln: join(m.damage_vulnerabilities),
    resist: join(m.damage_resistances),
    immune: join(m.damage_immunities),
    condImmune: join(m.condition_immunities),
    senses: senses(m.senses),
    languages: s(m.languages) || '—',
    cr: cr(m.challenge_rating),
    crNum: n(m.challenge_rating),
    xp: n(m.xp),
    pb: n(m.proficiency_bonus),
    traits: entries(m.special_abilities),
    actions: entries(m.actions),
    reactions: entries(m.reactions),
    legendary: entries(m.legendary_actions),
  };
}).filter(m => m.id && m.name).sort((a, b) => a.name.localeCompare(b.name));

const dest = path.join(__dirname, '..', 'public', 'srd', 'monsters.json');
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.writeFileSync(dest, JSON.stringify(out));
console.log(`Wrote ${out.length} monsters to ${dest} (${Math.round(fs.statSync(dest).size / 1024)} KB)`);
