'use strict';
// Builds public/srd/spells.json: the 319 SRD 5.1 spells, with the classes that can learn each one.
// Usage: node scripts/build-srd-spells.js <folder with Spells.json (or 5e-SRD-Spells.json)>
// Source data: https://github.com/5e-bits/5e-database (src/2014/en). Content: SRD 5.1 by Wizards of the Coast LLC, CC-BY-4.0.

const fs = require('fs');
const path = require('path');

const dir = process.argv[2];
if (!dir) { console.error('Usage: node scripts/build-srd-spells.js <folder>'); process.exit(1); }
const load = name => {
  for (const f of [`5e-SRD-${name}.json`, `${name}.json`]) {
    const p = path.join(dir, f);
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8'));
  }
  throw new Error(`Missing ${name}.json in ${dir}`);
};
const spells = load('Spells');

const out = spells.map(s => {
  const comps = (s.components || []).join(', ') + (s.material ? ` (${s.material.replace(/\.$/, '')})` : '');
  const higher = (s.higher_level || []).join('\n\n');
  const save = s.dc && s.dc.dc_type ? String(s.dc.dc_type.index || s.dc.dc_type.name).slice(0, 3).toUpperCase() : '';
  return {
    name: s.name,
    level: s.level,
    school: s.school ? s.school.name : '',
    time: s.casting_time || '',
    range: s.range || '',
    components: comps,
    duration: (s.concentration ? 'Concentration, ' : '') + (s.duration || '').replace(/^Concentration,\s*/i, ''),
    concentration: !!s.concentration,
    ritual: !!s.ritual,
    attack: s.attack_type === 'melee' || s.attack_type === 'ranged' ? s.attack_type : '',
    save,
    classes: (s.classes || []).map(c => c.name),
    desc: (s.desc || []).join('\n\n') + (higher ? `\n\nAt Higher Levels. ${higher}` : ''),
  };
}).sort((a, b) => a.level - b.level || a.name.localeCompare(b.name));

const dest = path.join(__dirname, '..', 'public', 'srd', 'spells.json');
fs.writeFileSync(dest, JSON.stringify(out));
console.log(`Wrote ${out.length} spells to ${dest} (${Math.round(fs.statSync(dest).size / 1024)} KB)`);
