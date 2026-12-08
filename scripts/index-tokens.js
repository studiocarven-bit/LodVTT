'use strict';
// Lists your own token art so the table can offer it. Usage: node scripts/index-tokens.js
//
// Put .webp images in public/tokens/<kind>/ (for example public/tokens/beast/Wolf.webp), and hero
// portraits in public/tokens/heroes/. Folder names use lowercase letters; file names use letters,
// numbers, - and _. An image named like an SRD monster ("Goblin.webp", "RedDragonAdult.webp") is
// used for that monster automatically. Only use art you have the right to use.

const fs = require('fs');
const path = require('path');

const PUBLIC = path.join(__dirname, '..', 'public');
const ROOT = path.join(PUBLIC, 'tokens');
const norm = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');

const index = { creatures: {}, heroes: [] };
const byNorm = new Map();
let count = 0;
for (const kind of fs.readdirSync(ROOT)) {
  const dir = path.join(ROOT, kind);
  if (!/^[a-z]+$/.test(kind) || !fs.statSync(dir).isDirectory()) continue;
  for (const f of fs.readdirSync(dir)) {
    if (!/^[A-Za-z0-9_-]+\.webp$/.test(f)) continue;
    const url = `/tokens/${kind}/${f}`;
    const name = f.replace(/\.webp$/, '').replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2');
    count++;
    if (kind === 'heroes') index.heroes.push({ name, url });
    else {
      (index.creatures[kind] = index.creatures[kind] || []).push({ name, url });
      byNorm.set(norm(name), url);
    }
  }
}
fs.writeFileSync(path.join(ROOT, 'index.json'), JSON.stringify(index));

// Match SRD monsters to art by name ("Adult Red Dragon" also matches RedDragonAdult).
const monsters = JSON.parse(fs.readFileSync(path.join(PUBLIC, 'srd', 'monsters.json'), 'utf8'));
const map = {};
for (const m of monsters) {
  const base = m.name.replace(/\s*\(.*\)$/, '').replace(/,.*$/, '');
  const tries = [norm(base)];
  const dragon = base.match(/^(Young|Adult|Ancient)?\s*(\w+) Dragon( Wyrmling)?$/);
  if (dragon) {
    const [, age, colour, wyrm] = dragon;
    tries.push(norm(`${colour}Dragon${wyrm ? 'Wyrmling' : age || ''}`));
  }
  const hit = tries.find(t => byNorm.has(t));
  if (hit) map[m.id] = byNorm.get(hit);
}
fs.writeFileSync(path.join(PUBLIC, 'srd', 'token-map.json'), JSON.stringify(map));

console.log(`${count} token images listed (${index.heroes.length} heroes). ${Object.keys(map).length} of ${monsters.length} SRD monsters have art.`);
