'use strict';
// The 2024 equipment from the SRD 5.2: weapons (with their mastery), adventuring gear and tools (with what
// each does), and the magic items. Armour, mounts and vehicles are unchanged from 2014 and come from that file.

const fs = require('fs');
const path = require('path');
const { joinText, titleCase } = require('./text');

const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const MASTERY = ['Cleave', 'Graze', 'Nick', 'Push', 'Sap', 'Slow', 'Topple', 'Vex'];
const GROUPS = ['Simple Melee', 'Simple Ranged', 'Martial Melee', 'Martial Ranged'];
const RARITY = { common: 'Common', uncommon: 'Uncommon', rare: 'Rare', 'very rare': 'Very Rare', legendary: 'Legendary', artifact: 'Artifact' };
const old = () => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'public', 'srd', 'items.json'), 'utf8')); } catch { return []; } };
const SOURCE = 'SRD 5.2 (free 2024 rules)';

// The weapons table, read from the page laid out as it prints (columns drift, but each column keeps its order).
function weaponsFrom(layoutText, lines) {
  const start = layoutText.search(/Name\s+Damage\s+Properties\s+Mastery\s+Weight\s+Cost/);
  if (start < 0) return [];
  const rows = layoutText.slice(start).split('\n').slice(1, 140);
  const named = [], cols = [];
  let group = '';
  for (const raw of rows) {
    const g = GROUPS.find(x => raw.trim().startsWith(`${x} Weapons`));
    if (g) group = g;
    const nm = /^\s{0,8}([A-Z][A-Za-z' ]+?)\s+(\d+d\d+|\d+)\s+(Bludgeoning|Piercing|Slashing)\b/.exec(raw);
    if (nm) named.push({ name: nm[1].trim(), dice: nm[2], dmgType: nm[3], group });
    else if (g && !GROUPS.some(x => raw.trim() === `${x} Weapons`)) { /* group heading followed by a column */ }
    const ms = new RegExp(`(${MASTERY.join('|')})\\s+([\\d/]+ lb\\.|--)\\s+(\\d+ [CSEGP]P)\\s*$`).exec(raw);
    // Properties: the text between the damage (or the line's start) and the mastery.
    const from = nm ? nm.index + nm[0].length : raw.search(/\S/);
    const to = ms ? ms.index : raw.length;
    let props = raw.slice(Math.max(0, from), to).replace(/^.*?(Simple|Martial) (Melee|Ranged) Weapons/, '').trim();
    if (ms) cols.push({ props, mastery: ms[1], weight: ms[2], cost: ms[3] });
    else if (props && cols.length && !nm && /^[A-Z][a-z-]+/.test(props) && !/Weapons$/.test(props)) cols[cols.length - 1].props += ' ' + props;
    if (named.length >= 38 && cols.length >= 38 && /^\s*$/.test(raw)) break;
  }
  if (named.length !== cols.length || named.length < 30) return [];
  // What each mastery property does.
  const what = {};
  for (const m of MASTERY) {
    const i = lines.findIndex((l, k) => l === m && k > 0 && lines.slice(Math.max(0, k - 40), k).some(x => x === 'Mastery Properties'));
    if (i >= 0) what[m] = lines[i + 1];
  }
  const prev = old();
  return named.map((w, i) => {
    const c = cols[i];
    const props = c.props.replace(/\s+/g, ' ').replace(/,\s*$/, '').split(/,\s*(?![^()]*\))/).map(s => s.trim()).filter(p => p && p !== '--');
    const vers = props.map(p => /^Versatile \((\d+d\d+)\)/.exec(p)).find(Boolean);
    const rng = props.map(p => /Range (\d+\/\d+)/.exec(p)).find(Boolean);
    const p2014 = prev.find(x => x.name === w.name && x.kind === 'Weapon') || {};
    return {
      id: `s24-${slug(w.name)}`, name: w.name, kind: 'Weapon', group: w.group, magic: false,
      cost: c.cost.replace(/ ([CSEGP])P$/, (m, a) => ` ${a.toLowerCase()}p`), weight: c.weight === '--' ? 0 : (c.weight.includes('/') ? 0.25 : parseFloat(c.weight)),
      source: SOURCE, dice: w.dice === '1' ? '1' : w.dice, dmgType: w.dmgType, ranged: /Ranged/.test(w.group),
      props: props.map(p => p.replace(/\s*\(.*\)$/, '')), versatile: vers ? vers[1] : p2014.versatile || '',
      range: rng ? `${rng[1]} ft.` : '5 ft.', mastery: c.mastery,
      desc: `Properties: ${props.join(', ') || 'none'}.\nMastery: ${c.mastery}. ${what[c.mastery] || ''}`.trim(),
    };
  });
}

// The gear table's weights (pounds), since its columns come out of the PDF jumbled. Names and numbers only.
const GEAR_LB = {
  'Acid': 1, "Alchemist's Fire": 1, 'Antitoxin': 0, 'Backpack': 5, 'Ball Bearings': 2, 'Barrel': 70, 'Basket': 2, 'Bedroll': 7, 'Bell': 0,
  'Blanket': 3, 'Block and Tackle': 5, 'Book': 5, 'Bottle, Glass': 2, 'Bucket': 2, "Burglar's Pack": 42, 'Caltrops': 2, 'Candle': 0,
  'Case, Crossbow Bolt': 1, 'Case, Map or Scroll': 1, 'Chain': 10, 'Chest': 25, "Climber's Kit": 12, 'Clothes, Fine': 6,
  "Clothes, Traveler's": 4, 'Component Pouch': 2, 'Costume': 4, 'Crowbar': 5, "Diplomat's Pack": 39, "Dungeoneer's Pack": 55,
  "Entertainer's Pack": 58.5, "Explorer's Pack": 55, 'Flask': 1, 'Grappling Hook': 4, "Healer's Kit": 3, 'Holy Water': 1,
  'Hunting Trap': 25, 'Ink': 0, 'Ink Pen': 0, 'Jug': 4, 'Ladder': 25, 'Lamp': 1, 'Lantern, Bullseye': 2, 'Lantern, Hooded': 2, 'Lock': 1,
  'Magnifying Glass': 0, 'Manacles': 6, 'Map': 0, 'Mirror': 0.5, 'Net': 3, 'Oil': 1, 'Paper': 0, 'Parchment': 0, 'Perfume': 0,
  'Poison, Basic': 0, 'Pole': 7, 'Pot, Iron': 10, 'Potion of Healing': 0.5, 'Pouch': 1, "Priest's Pack": 29, 'Quiver': 1,
  'Ram, Portable': 35, 'Rations': 2, 'Robe': 4, 'Rope': 5, 'Sack': 0.5, "Scholar's Pack": 22, 'Shovel': 5, 'Signal Whistle': 0,
  'Spikes, Iron': 5, 'Spyglass': 1, 'String': 0, 'Tent': 20, 'Tinderbox': 1, 'Torch': 1, 'Vial': 0, 'Waterskin': 5,
};

// "Acid (25 GP)" and the description under it: adventuring gear and tools.
function gearFrom(lines) {
  const a = lines.findIndex(l => l === 'Adventuring Gear');
  const tools = lines.findIndex(l => l === "Artisan's Tools");
  const end = lines.findIndex((l, k) => k > a && l === 'Mounts and Vehicles');
  if (a < 0) return [];
  const prev = old();
  const out = [];
  const scan = (from, to, kind, group) => {
    let cur = null;
    for (let k = from; k < to; k++) {
      const l = lines[k];
      const m = /^([A-Z][A-Za-z' ,()-]+?) \((\d[\d,]* [CSEGP]P|Varies)\)$/.exec(l);
      if (m) {
        if (cur) out.push(cur);
        cur = { name: m[1], cost: m[2], kind, group, lines: [] };
        continue;
      }
      // Tables and headings end the description.
      if (cur && (/^(Item|Focus|Type|Weight|Cost|Amount|Storage|Ammunition|Arcane Focuses|Druidic Focuses|Holy Symbols|Equipment Packs|Other Tools|Spellcasting Focuses)\b/.test(l) && !/^Weight:/.test(l))) { out.push(cur); cur = null; continue; }
      if (cur) cur.lines.push(l);
    }
    if (cur) out.push(cur);
  };
  if (tools > 0 && tools < a) { scan(tools, a, 'Tool', "Tools"); scan(a, end > 0 ? end : a + 400, 'Gear', 'Adventuring Gear'); }
  else scan(a, end > 0 ? end : a + 400, 'Gear', 'Adventuring Gear');
  return out.map(g => {
    const text = joinText(g.lines);
    const wm = /Weight:\s*([\d.\/]+) lb\./.exec(text);
    const p = prev.find(x => x.name.toLowerCase() === g.name.toLowerCase()) || {};
    return {
      id: `s24-${slug(g.name)}`, name: g.name, kind: g.kind, group: g.group, magic: false,
      cost: g.cost.replace(/ ([CSEGP])P$/, (m, x) => ` ${x.toLowerCase()}p`), weight: wm ? (wm[1].includes('/') ? 0.5 : Number(wm[1])) : g.name in GEAR_LB ? GEAR_LB[g.name] : p.weight || 0,
      source: SOURCE, desc: text.slice(0, 4000),
    };
  }).filter(g => g.desc.length > 10);
}

// "Bag of Holding / Wondrous Item, Uncommon / text": the magic items A-Z.
const TYPE = /^(Wondrous Item|Armor|Weapon|Potion|Ring|Rod|Staff|Wand|Scroll|Ammunition)(?:\s*\(([^)]*)\))?,\s*((?:Common|Uncommon|Rare|Very Rare|Legendary|Artifact|Rarity Varies)\b.*)$/;
const KIND = { 'Wondrous Item': 'Wondrous item', Armor: 'Armor', Weapon: 'Weapon', Potion: 'Potion', Ring: 'Ring', Rod: 'Rod', Staff: 'Staff', Wand: 'Wand', Scroll: 'Scroll', Ammunition: 'Ammunition' };
function magicFrom(lines, source = SOURCE, idPrefix = 's24-m-') {
  const a = lines.findIndex(l => /^Magic Items A-?Z$/.test(l));
  const from = a < 0 ? 0 : a;
  const heads = [];
  for (let k = from; k < lines.length; k++) {
    const m = TYPE.exec(lines[k]);
    if (!m) continue;
    let ni = k - 1;
    while (ni > from && !lines[ni]) ni--;
    const name = lines[ni];
    if (!name || name.length > 60 || /[.:]$/.test(name)) continue;
    heads.push({ k, ni, name, type: m[1], sub: m[2] || '', rest: m[3] });
    if (a >= 0 && /^Monsters$/.test(lines[k])) break;
  }
  return heads.map((h, j) => {
    const end = j + 1 < heads.length ? heads[j + 1].ni : Math.min(lines.length, h.k + 40);
    const text = joinText(lines.slice(h.k + 1, end));
    const rar = /^(Common|Uncommon|Rare|Very Rare|Legendary|Artifact)\b/.exec(h.rest);
    const multi = /,\s*or\s|Rarity Varies|\(\+\d\)/.test(h.rest);
    const bonus = /^[^,]*,\s*\+(\d)$/.exec(h.name);
    const kind = h.type === 'Weapon' && /Ammunition/.test(h.sub) ? 'Ammunition' : KIND[h.type];
    const name = /^[A-Z0-9 ,'\-]+$/.test(h.name) ? titleCase(h.name) : h.name;
    return {
      id: idPrefix + slug(name), name, kind, group: `${h.type}${h.sub ? ` (${h.sub})` : ''}, ${h.rest.replace(/\s*\(Requires Attunement[^)]*\)/i, '').toLowerCase()}`,
      magic: true, rarity: multi || !rar ? 'Varies' : RARITY[rar[1].toLowerCase()],
      attune: /Requires Attunement/i.test(h.rest) ? (/\(Requires Attunement([^)]*)\)/i.exec(h.rest) || [])[0].replace(/[()]/g, '').toLowerCase() : '',
      bonus: bonus ? Number(bonus[1]) : 0, source, desc: text.slice(0, 6000),
    };
  }).filter(x => x.desc.length > 20);
}

module.exports = { weaponsFrom, gearFrom, magicFrom };
