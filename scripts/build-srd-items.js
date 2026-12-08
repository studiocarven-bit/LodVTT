'use strict';
// Builds public/srd/items.json: SRD 5.1 equipment and magic items for the GM's item database.
// Usage: node scripts/build-srd-items.js <folder with 5e-SRD-Equipment.json and 5e-SRD-Magic-Items.json>
// (also accepts Equipment.json / Magic-Items.json)
// Source data: https://github.com/5e-bits/5e-database (src/2014/en). Content: SRD 5.1 by Wizards of the Coast LLC, CC-BY-4.0.

const fs = require('fs');
const path = require('path');

const dir = process.argv[2];
if (!dir) { console.error('Usage: node scripts/build-srd-items.js <folder>'); process.exit(1); }
const load = name => {
  for (const f of [`5e-SRD-${name}.json`, `${name}.json`]) {
    const p = path.join(dir, f);
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8'));
  }
  throw new Error(`Missing ${name} in ${dir}`);
};
const equipment = load('Equipment');
const magic = load('Magic-Items');

const s = v => (typeof v === 'string' ? v : '');
const join = d => (Array.isArray(d) ? d.join('\n\n') : s(d));
const cost = c => (c && c.quantity != null ? `${c.quantity.toLocaleString('en')} ${c.unit}` : '');

const KIND = {
  weapon: 'Weapon', armor: 'Armor', 'adventuring-gear': 'Gear', tools: 'Tool', 'mounts-and-vehicles': 'Mount or vehicle',
  ammunition: 'Ammunition', 'wondrous-items': 'Wondrous item', potion: 'Potion', ring: 'Ring', rod: 'Rod', scroll: 'Scroll', staff: 'Staff', wand: 'Wand',
};

const items = [];

for (const e of equipment) {
  const cat = e.equipment_category ? e.equipment_category.index : '';
  const it = {
    id: 'srd-' + e.index,
    name: s(e.name),
    kind: KIND[cat] || 'Gear',
    group: s(e.category_range) || s(e.armor_category) || (e.gear_category && e.gear_category.name) || s(e.tool_category) || s(e.vehicle_category) || '',
    magic: false,
    cost: cost(e.cost),
    weight: e.weight || 0,
    source: 'SRD 5.1',
  };
  if (e.damage) {
    it.dice = s(e.damage.damage_dice);
    it.dmgType = e.damage.damage_type ? e.damage.damage_type.name : '';
    it.ranged = e.weapon_range === 'Ranged';
    it.props = (e.properties || []).map(p => p.name);
    if (e.two_handed_damage) it.versatile = s(e.two_handed_damage.damage_dice);
    if (e.range) it.range = e.range.long ? `${e.range.normal}/${e.range.long} ft.` : `${e.range.normal} ft.`;
    if (e.throw_range) it.thrown = `${e.throw_range.normal}/${e.throw_range.long} ft.`;
  }
  if (e.armor_class) {
    it.ac = { base: e.armor_class.base, dex: !!e.armor_class.dex_bonus, max: e.armor_class.max_bonus ?? null };
    if (e.str_minimum) it.strMin = e.str_minimum;
    if (e.stealth_disadvantage) it.stealth = true;
  }
  const extra = [];
  if (Array.isArray(e.contents) && e.contents.length) extra.push('Contains: ' + e.contents.map(c => `${c.quantity > 1 ? c.quantity + ' ' : ''}${c.item.name}`).join(', ') + '.');
  if (e.speed) extra.push(`Speed ${e.speed.quantity} ${e.speed.unit}.`);
  if (e.capacity) extra.push(`Carrying capacity ${e.capacity}.`);
  it.desc = [join(e.desc), ...extra].filter(Boolean).join('\n\n');
  items.push(it);
}

for (const m of magic) {
  if (m.variants && m.variants.length) continue; // keep the specific versions ("Weapon, +1"), not the umbrella entry
  const desc = Array.isArray(m.desc) ? [...m.desc] : [];
  const typeLine = desc.length ? desc.shift() : '';
  const attune = (typeLine.match(/\(requires attunement([^)]*)\)/i) || [])[0] || '';
  const cat = m.equipment_category ? m.equipment_category.index : '';
  const bonus = Number((m.name.match(/\+(\d)\b/) || [])[1]) || 0;
  items.push({
    id: 'srd-m-' + m.index,
    name: s(m.name),
    kind: KIND[cat] || 'Wondrous item',
    group: typeLine.replace(/\s*\(requires attunement[^)]*\)/i, ''),
    magic: true,
    rarity: m.rarity ? m.rarity.name : '',
    attune: attune ? attune.replace(/^\(|\)$/g, '') : '',
    bonus,
    source: 'SRD 5.1',
    desc: desc.join('\n\n'),
  });
}

items.sort((a, b) => a.name.localeCompare(b.name));
const dest = path.join(__dirname, '..', 'public', 'srd', 'items.json');
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.writeFileSync(dest, JSON.stringify(items));
console.log(`Wrote ${items.length} items to ${dest} (${Math.round(fs.statSync(dest).size / 1024)} KB)`);
