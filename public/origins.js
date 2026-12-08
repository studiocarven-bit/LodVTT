// Choices made when a 2024 hero is created or takes a feat: the options each species asks for, the spells
// some feats grant, and reading starting equipment. Names and numbers from the SRD 5.2 (CC BY 4.0).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Origins = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Species options picked once, when the hero is made. siblings: each option is its own trait in the book
  // (only the chosen one goes on the sheet); named: the options are paragraphs inside the trait.
  const SPECIES_PICKS = {
    Dragonborn: [{ trait: 'Draconic Ancestry', options: ['Black (Acid)', 'Blue (Lightning)', 'Brass (Fire)', 'Bronze (Lightning)', 'Copper (Acid)', 'Gold (Fire)', 'Green (Poison)', 'Red (Fire)', 'Silver (Cold)', 'White (Cold)'] }],
    Elf: [{ trait: 'Elven Lineage', options: ['Drow', 'High Elf', 'Wood Elf'] }],
    Gnome: [{ trait: 'Gnomish Lineage', options: ['Forest Gnome', 'Rock Gnome'], siblings: true }],
    Goliath: [{ trait: 'Giant Ancestry', options: ["Cloud's Jaunt", "Fire's Burn", "Frost's Chill", "Hill's Tumble", "Stone's Endurance", "Storm's Thunder"], named: true }],
    Tiefling: [{ trait: 'Fiendish Legacy', options: ['Abyssal', 'Chthonic', 'Infernal'] }],
    Human: [{ trait: 'Skillful', skill: true }, { trait: 'Versatile', feat: 'Origin' }],
  };

  // Spells a lineage gives at character levels 1, 3 and 5 (the Elven Lineages, Fiendish Legacies and
  // Gnomish Lineage).
  const LINEAGE_SPELLS = {
    Drow: { 1: ['Dancing Lights'], 3: ['Faerie Fire'], 5: ['Darkness'] },
    'High Elf': { 1: ['Prestidigitation'], 3: ['Detect Magic'], 5: ['Misty Step'] },
    'Wood Elf': { 1: ['Druidcraft'], 3: ['Longstrider'], 5: ['Pass without Trace'] },
    Abyssal: { 1: ['Poison Spray'], 3: ['Ray of Sickness'], 5: ['Hold Person'] },
    Chthonic: { 1: ['Chill Touch'], 3: ['False Life'], 5: ['Ray of Enfeeblement'] },
    Infernal: { 1: ['Fire Bolt'], 3: ['Hellish Rebuke'], 5: ['Darkness'] },
    'Forest Gnome': { 1: ['Minor Illusion', 'Speak with Animals'] },
    'Rock Gnome': { 1: ['Mending', 'Prestidigitation'] },
  };
  // Tools to choose from when the book says "of your choice".
  const ARTISAN = ["Alchemist's Supplies", "Brewer's Supplies", "Calligrapher's Supplies", "Carpenter's Tools", "Cartographer's Tools", "Cobbler's Tools",
    "Cook's Utensils", "Glassblower's Tools", "Jeweler's Tools", "Leatherworker's Tools", "Mason's Tools", "Painter's Supplies", "Potter's Tools",
    "Smith's Tools", "Tinker's Tools", "Weaver's Tools", "Woodcarver's Tools"];
  const INSTRUMENTS = ['Bagpipes', 'Drum', 'Dulcimer', 'Flute', 'Horn', 'Lute', 'Lyre', 'Pan Flute', 'Shawm', 'Viol'];
  const GAMING = ['Dice Set', 'Dragonchess Set', 'Playing Cards', 'Three-Dragon Ante Set'];
  // The tools that text lets you pick from ("Artisan's Tools or Musical Instrument", "one kind of Gaming Set"), or null.
  function toolOptions(text) {
    const t = String(text || '');
    const out = [];
    if (/Artisan'?s Tools/i.test(t)) out.push(...ARTISAN);
    if (/Musical Instrument/i.test(t)) out.push(...INSTRUMENTS);
    if (/Gaming Set/i.test(t)) out.push(...GAMING);
    return out.length ? out : null;
  }
  // "10 days of Rations, Rope, Tinderbox, and Waterskin": a pack's contents (from the pack's description).
  function packContents(desc) {
    const m = /contains the following items:\s*([^]*?)\.?\s*$/.exec(String(desc || '').split('\n')[0]);
    if (!m) return null;
    return m[1].split(/,\s*(?:and\s+)?|\s+and\s+/).map(s => s.trim()).filter(Boolean).map(s => {
      const q = /^(\d+)\s+(.+)$/.exec(s);
      const name = (q ? q[2] : s).replace(/^(?:flasks?|days?|pieces?|sheets?) of /i, (w) => '').replace(/^\w/, c => c.toUpperCase());
      return { name: q && /of /.test(s) ? `${name} (${s.replace(/^\d+\s+/, '').split(' of ')[0]})` : name, qty: q ? Number(q[1]) : 1 };
    });
  }

  // Spells some feats grant. list: which class list (from "Magic Initiate (Cleric)", or picked);
  // fixed: always learned; pick: { level, n, schools? } chosen by the player.
  const FEAT_SPELLS = {
    'Magic Initiate': { lists: ['Cleric', 'Druid', 'Wizard'], cantrips: 2, pick: { level: 1, n: 1 } },
  };
  // "Magic Initiate (Cleric)" -> { feat: 'Magic Initiate', list: 'Cleric' }
  const featParts = name => { const m = /^(.*?)\s*\((\w+)\)$/.exec(String(name || '')); return m ? { feat: m[1], list: m[2] } : { feat: String(name || ''), list: '' }; };
  // Is this set of spell picks allowed for that feat? spells: [{ name, level, school, classes }].
  function featSpellsOk(featName, list, picked) {
    const spec = FEAT_SPELLS[featName];
    if (!spec) return [];
    const ok = [];
    const cantrips = picked.filter(s => s.level === 0 && (!spec.lists || (s.classes || []).includes(list)));
    ok.push(...cantrips.slice(0, spec.cantrips || 0));
    if (spec.pick) {
      const fit = picked.filter(s => s.level === spec.pick.level && (!spec.lists || (s.classes || []).includes(list)) && (!spec.pick.schools || spec.pick.schools.includes(s.school)));
      ok.push(...fit.slice(0, spec.pick.n));
    }
    return ok;
  }

  // Starting equipment: "Choose A or B: (A) Greataxe, 4 Handaxes, Explorer's Pack, and 15 GP; or (B) 75 GP"
  // -> { A: [{ name: 'Greataxe', qty: 1 }, { name: 'Handaxe', qty: 4 }, ...], B: [...] } with coins as { coin: 'gp', qty }.
  function equipmentOptions(text) {
    const out = {};
    const s = String(text || '').replace(/\s+/g, ' ');
    const re = /\(([A-C])\)\s*(.*?)(?=;?\s*(?:or\s*)?\([A-C]\)|$)/g;
    let m;
    while ((m = re.exec(s))) {
      const items = [];
      for (let part of m[2].replace(/;\s*$/, '').split(/,\s*(?:and\s+)?|\s+and\s+(?=\d|[A-Z])/)) {
        part = part.trim().replace(/^and\s+/, '').replace(/\.$/, '');
        if (!part) continue;
        const coin = /^(\d[\d,]*)\s*(GP|SP|CP|EP|PP)$/i.exec(part);
        if (coin) { items.push({ coin: coin[2].toLowerCase(), qty: Number(coin[1].replace(/,/g, '')) }); continue; }
        const q = /^(\d+)\s+(.+)$/.exec(part);
        items.push(q ? { name: q[2], qty: Number(q[1]) } : { name: part, qty: 1 });
      }
      out[m[1]] = items;
    }
    return out;
  }

  return { LINEAGE_SPELLS, ARTISAN, INSTRUMENTS, GAMING, toolOptions, packContents, SPECIES_PICKS, FEAT_SPELLS, featParts, featSpellsOk, equipmentOptions };
});
