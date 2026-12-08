// Character sheet maths, shared by the browser (window.SheetCalc) and the server (require).
// A character is its base sheet (imported from D&D Beyond, or blank for a hero made at the table)
// plus `custom`: edits and bonuses made at the table. calc() works out every number from both.
// Imported numbers keep whatever D&D Beyond added (items, feats): we only shift them by what changed.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SheetCalc = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const ABILITIES = ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'];
  const SKILLS = [
    ['acrobatics', 'Acrobatics', 1], ['animal-handling', 'Animal Handling', 4], ['arcana', 'Arcana', 3],
    ['athletics', 'Athletics', 0], ['deception', 'Deception', 5], ['history', 'History', 3],
    ['insight', 'Insight', 4], ['intimidation', 'Intimidation', 5], ['investigation', 'Investigation', 3],
    ['medicine', 'Medicine', 4], ['nature', 'Nature', 3], ['perception', 'Perception', 4],
    ['performance', 'Performance', 5], ['persuasion', 'Persuasion', 5], ['religion', 'Religion', 3],
    ['sleight-of-hand', 'Sleight of Hand', 1], ['stealth', 'Stealth', 1], ['survival', 'Survival', 4],
  ];
  // Spell slots by caster level (PHB multiclass table).
  const SLOTS = [[], [2], [3], [4, 2], [4, 3], [4, 3, 2], [4, 3, 3], [4, 3, 3, 1], [4, 3, 3, 2], [4, 3, 3, 3, 1],
    [4, 3, 3, 3, 2], [4, 3, 3, 3, 2, 1], [4, 3, 3, 3, 2, 1], [4, 3, 3, 3, 2, 1, 1], [4, 3, 3, 3, 2, 1, 1],
    [4, 3, 3, 3, 2, 1, 1, 1], [4, 3, 3, 3, 2, 1, 1, 1], [4, 3, 3, 3, 2, 1, 1, 1, 1], [4, 3, 3, 3, 3, 1, 1, 1, 1],
    [4, 3, 3, 3, 3, 2, 1, 1, 1], [4, 3, 3, 3, 3, 2, 2, 1, 1]];

  // Where a bonus or penalty can go.
  const TARGETS = [
    ['all-attacks', 'All attack rolls'], ['all-damage', 'All damage rolls'],
    ['all-saves', 'All saving throws'], ['all-checks', 'All ability checks & skills'],
    ['ac', 'Armour Class'], ['initiative', 'Initiative'], ['hp-max', 'Hit point maximum'], ['speed', 'Speed (ft.)'],
    ['spell-attack', 'Spell attacks'], ['spell-dc', 'Spell save DC'],
    ...ABILITIES.map(a => [`score:${a}`, `${a} score`]),
    ...ABILITIES.map(a => [`save:${a}`, `${a} saving throw`]),
    ...ABILITIES.map(a => [`check:${a}`, `${a} checks (and its skills)`]),
    ...SKILLS.map(([id, name]) => [`skill:${id}`, name]),
  ];

  // Limited-use class features for the SRD classes, by class level. mods = { STR: +3, ... }.
  // A class's hit die when the sheet doesn't say (D&D Beyond imports). Anything else is a d8.
  const HIT_DIE = { Barbarian: 12, Fighter: 10, Paladin: 10, Ranger: 10, 'Death Knight': 10, 'Demon Hunter': 10, Sorcerer: 6, Wizard: 6 };
  const CLASS_RESOURCES = {
    Barbarian: [{ name: 'Rage', reset: 'long', max: l => (l >= 17 ? 6 : l >= 12 ? 5 : l >= 6 ? 4 : l >= 3 ? 3 : 2) }],
    Bard: [{ name: 'Bardic Inspiration', reset: l => (l >= 5 ? 'short' : 'long'), max: (l, m) => Math.max(1, m.CHA) }],
    Cleric: [{ name: 'Channel Divinity', min: 2, reset: 'short', max: l => (l >= 18 ? 3 : l >= 6 ? 2 : 1) }],
    Druid: [{ name: 'Wild Shape', min: 2, reset: 'short', max: () => 2 }],
    Fighter: [
      { name: 'Second Wind', reset: 'short', max: () => 1 },
      { name: 'Action Surge', min: 2, reset: 'short', max: l => (l >= 17 ? 2 : 1) },
      { name: 'Indomitable', min: 9, reset: 'long', max: l => (l >= 17 ? 3 : l >= 13 ? 2 : 1) },
    ],
    Monk: [{ name: 'Ki Points', min: 2, reset: 'short', max: l => l }],
    Paladin: [
      { name: 'Lay on Hands', reset: 'long', max: l => 5 * l },
      { name: 'Divine Sense', reset: 'long', max: (l, m) => 1 + Math.max(0, m.CHA) },
      { name: 'Channel Divinity', min: 3, reset: 'short', max: () => 1 },
    ],
    Sorcerer: [{ name: 'Sorcery Points', min: 2, reset: 'long', max: l => l }],
    Wizard: [{ name: 'Arcane Recovery', reset: 'long', max: () => 1 }],
  };

  const abilityMod = s => Math.floor((s - 10) / 2);
  const profBonus = level => Math.floor((Math.max(1, level) - 1) / 4) + 2;
  const profPart = (factor, pb) => (factor === 2 ? pb * 2 : factor === 1 ? pb : factor === 0.5 ? Math.floor(pb / 2) : 0);
  const n = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const signed = v => (v >= 0 ? '+' : '') + v;

  // "+2", "-1", "1d4", "-1d6+1" → { num, dice } where dice is a roll suffix like "+1d4".
  function parseValue(value) {
    const s = String(value == null ? '' : value).replace(/\s+/g, '');
    let num = 0;
    let dice = '';
    for (const part of s.match(/[+-]?[^+-]+/g) || []) {
      const sign = part[0] === '-' ? '-' : '+';
      const body = part.replace(/^[+-]/, '');
      if (/^\d+$/.test(body)) num += Number(body) * (sign === '-' ? -1 : 1);
      else if (/^\d*d\d+$/i.test(body)) dice += sign + body.toLowerCase();
    }
    return { num, dice };
  }

  // Sum of the active bonuses that apply to any of the given targets.
  function adjust(adjs, targets, names) {
    let num = 0;
    let dice = '';
    const notes = [];
    for (const a of adjs) {
      if (!a || a.active === false || !targets.includes(a.target)) continue;
      const v = parseValue(a.value);
      num += v.num;
      dice += v.dice;
      notes.push(`${a.note || 'Bonus'} ${a.value}`);
    }
    if (names) for (const nm of names) for (const a of adjs) if (a && a.active !== false && a.target === nm) notes.push(`${a.note || 'Bonus'} ${a.value}`);
    return { num, dice, notes };
  }

  function classSlots(classes) {
    // half24: the 2024 Paladin and Ranger, who cast from level 1 and round up when multiclassing.
    const casters = classes.filter(c => ['full', 'half', 'half24', 'third'].includes(c.caster) && n(c.level) > 0);
    let cl = 0;
    if (casters.length === 1) {
      const c = casters[0];
      const lv = n(c.level);
      cl = c.caster === 'full' ? lv : c.caster === 'half24' ? Math.ceil(lv / 2) : c.caster === 'half' ? (lv >= 2 ? Math.ceil(lv / 2) : 0) : lv >= 3 ? Math.ceil(lv / 3) : 0;
    } else {
      for (const c of casters) cl += c.caster === 'full' ? n(c.level) : c.caster === 'half24' ? Math.ceil(n(c.level) / 2) : c.caster === 'half' ? Math.floor(n(c.level) / 2) : Math.floor(n(c.level) / 3);
    }
    const row = SLOTS[Math.min(20, cl)] || [];
    const slots = row.map((max, i) => ({ level: i + 1, max }));
    const lock = classes.find(c => c.caster === 'pact' && n(c.level) > 0);
    let pact = null;
    if (lock) {
      const lv = n(lock.level);
      pact = { level: Math.min(5, Math.ceil(lv / 2)), max: lv >= 17 ? 4 : lv >= 11 ? 3 : lv >= 2 ? 2 : 1 };
    }
    return { slots, pact };
  }

  function calc(ch) {
    const custom = ch.custom || {};
    const adjs = Array.isArray(custom.adjustments) ? custom.adjustments : [];
    const baseAb = (ch.abilities || []).length === 6 ? ch.abilities : ABILITIES.map(a => ({ ability: a, score: 10, mod: 0 }));
    const baseMods = baseAb.map(a => n(a.mod));
    const basePb = n(ch.pb) || 2;

    // Classes, level, proficiency
    const classes = Array.isArray(custom.classes) && custom.classes.length ? custom.classes : (ch.classes || []);
    // A hero made at the table but not built yet (the character builder makes it level 1) is level 0.
    const level = custom.unbuilt ? 0 : Math.max(1, classes.reduce((s, c) => s + n(c.level), 0) || n(ch.level) || 1);
    const pb = profBonus(level);

    // Ability scores
    const scores = baseAb.map((a, i) => {
      const ab = ABILITIES[i];
      const set = custom.scores && custom.scores[ab] != null && custom.scores[ab] !== '' ? n(custom.scores[ab]) : n(a.score);
      return Math.max(1, Math.min(30, set + adjust(adjs, [`score:${ab}`]).num));
    });
    const mods = scores.map(abilityMod);
    const shift = i => mods[i] - baseMods[i];

    // Saving throws
    const saves = ABILITIES.map((ab, i) => {
      const base = (ch.saves || [])[i] || { prof: false, mod: baseMods[i] };
      const baseProf = base.prof ? 1 : 0;
      const prof = custom.saveProf && custom.saveProf[ab] != null ? n(custom.saveProf[ab]) : baseProf;
      const extra = n(base.mod) - (baseMods[i] + profPart(baseProf, basePb));
      const adj = adjust(adjs, ['all-saves', `save:${ab}`]);
      return { ability: ab, prof, mod: mods[i] + profPart(prof, pb) + extra + adj.num, dice: adj.dice, notes: adj.notes };
    });

    // Skills
    const skills = SKILLS.map(([id, name, i]) => {
      const base = (ch.skills || []).find(s => s.id === id) || { prof: 0, mod: baseMods[i] };
      const baseProf = n(base.prof);
      const prof = custom.skillProf && custom.skillProf[id] != null ? n(custom.skillProf[id]) : baseProf;
      const extra = n(base.mod) - (baseMods[i] + profPart(baseProf, basePb));
      const adj = adjust(adjs, ['all-checks', `check:${ABILITIES[i]}`, `skill:${id}`]);
      return { id, name, ability: ABILITIES[i], prof, mod: mods[i] + profPart(prof, pb) + extra + adj.num, dice: adj.dice, notes: adj.notes };
    });
    const checks = ABILITIES.map((ab, i) => {
      const adj = adjust(adjs, ['all-checks', `check:${ab}`]);
      return { ability: ab, mod: mods[i] + adj.num, dice: adj.dice, notes: adj.notes };
    });

    const initAdj = adjust(adjs, ['initiative']);
    const initiative = { mod: n(ch.initiative) + shift(1) + initAdj.num, dice: initAdj.dice, notes: initAdj.notes };
    const perception = skills.find(s => s.id === 'perception');

    // Hit points, AC, speed
    const hpAdj = adjust(adjs, ['hp-max']);
    const baseHp = custom.hpMax != null && custom.hpMax !== '' ? n(custom.hpMax) : n(ch.hp && ch.hp.max) + shift(2) * level;
    const hpMax = Math.max(1, baseHp + hpAdj.num);
    const acAdj = adjust(adjs, ['ac']);
    const ac = (custom.ac != null && custom.ac !== '' ? n(custom.ac) : n(ch.ac) || 10) + acAdj.num;
    const speedAdj = adjust(adjs, ['speed']);
    let speed = custom.speed || ch.speed || '30 ft.';
    if (speedAdj.num) speed = speed.replace(/^(\d+)/, m => String(Math.max(0, Number(m) + speedAdj.num)));

    // Attacks: imported weapons plus ones added at the table
    const atkAll = adjust(adjs, ['all-attacks']);
    const dmgAll = adjust(adjs, ['all-damage']);
    const attackFrom = (a, isCustom) => {
      let i = typeof a.ability === 'number' ? a.ability : ABILITIES.indexOf(a.ability);
      if (a.ability === 'best' || i < 0) i = mods[0] >= mods[1] ? 0 : 1;
      const magic = n(a.magic);
      const prof = a.prof !== false;
      const baseHit = isCustom ? 0 : n(a.hit) - (baseMods[i] + basePb + magic); // anything else D&D Beyond added
      const hitAdj = adjust(adjs, [`attack:${a.name}`]);
      const dmgAdj = adjust(adjs, [`damage:${a.name}`]);
      const hit = mods[i] + (prof ? pb : 0) + magic + baseHit + atkAll.num + hitAdj.num;
      const dmgBonus = mods[i] + magic + (isCustom ? n(a.dmgBonus) : 0) + dmgAll.num + dmgAdj.num;
      const dice = String(a.dice || '1d4').replace(/\s+/g, '');
      return {
        id: a.id || a.name, name: a.name, custom: isCustom, ability: ABILITIES[i],
        hit, hitDice: atkAll.dice + hitAdj.dice,
        damage: dice + (dmgBonus ? signed(dmgBonus) : '') + dmgAll.dice + dmgAdj.dice,
        type: a.type || '', range: a.range || '', props: a.props || '',
        notes: [...atkAll.notes, ...hitAdj.notes, ...dmgAll.notes, ...dmgAdj.notes],
      };
    };
    const attacks = [
      ...(ch.attacks || []).filter(a => !(custom.hiddenAttacks || []).includes(a.name)).map(a => attackFrom(a, false)),
      ...(custom.attacks || []).map(a => attackFrom(a, true)),
    ];

    // Spellcasting
    const saAdj = adjust(adjs, ['spell-attack']);
    const dcAdj = adjust(adjs, ['spell-dc']);
    let spellcasting;
    if (Array.isArray(custom.classes) && custom.classes.length) {
      spellcasting = custom.classes.filter(c => c.caster && c.caster !== 'none' && c.ability).map(c => {
        const i = ABILITIES.indexOf(c.ability);
        // keep item bonuses D&D Beyond had for this class (a +2 staff, say)
        const imp = (ch.spellcasting || []).find(sc => sc.className === c.name && sc.ability === c.ability);
        const extraDc = imp ? n(imp.dc) - (8 + basePb + baseMods[i]) : 0;
        const extraAtk = imp ? n(imp.attack) - (basePb + baseMods[i]) : 0;
        return { className: c.name, ability: c.ability, dc: 8 + pb + mods[i] + extraDc + dcAdj.num, attack: pb + mods[i] + extraAtk + saAdj.num, attackDice: saAdj.dice };
      });
    } else {
      spellcasting = (ch.spellcasting || []).map(sc => {
        const i = ABILITIES.indexOf(sc.ability);
        const extraDc = n(sc.dc) - (8 + basePb + baseMods[i]);
        const extraAtk = n(sc.attack) - (basePb + baseMods[i]);
        return { className: sc.className, ability: sc.ability, dc: 8 + pb + mods[i] + extraDc + dcAdj.num, attack: pb + mods[i] + extraAtk + saAdj.num, attackDice: saAdj.dice };
      });
    }

    // Spell slots
    let slots;
    let pact;
    if (Array.isArray(custom.classes) && custom.classes.length) ({ slots, pact } = classSlots(custom.classes));
    else { slots = (ch.slots || []).map(s => ({ level: s.level, max: n(s.max) })); pact = ch.pact ? { level: ch.pact.level, max: n(ch.pact.max) } : null; }
    const used = ch.slotUsed || {};
    slots = slots.filter(s => s.max > 0).map(s => ({ ...s, used: Math.min(s.max, n(used[s.level])) }));
    if (pact) pact.used = Math.min(pact.max, n(used.pact));

    // Limited-use resources: from the classes (heroes made or levelled here), from D&D Beyond, or added by hand.
    const modMap = Object.fromEntries(ABILITIES.map((a, i) => [a, mods[i]]));
    const resUsed = ch.resourceUsed || {};
    const resources = [];
    if (Array.isArray(custom.classes) && custom.classes.length) {
      for (const k of custom.classes) {
        for (const r of CLASS_RESOURCES[k.name] || []) {
          if (n(k.level) < (r.min || 1)) continue;
          const key = `cls:${k.name}:${r.name}`;
          resources.push({ key, name: r.name, source: k.name, max: Math.max(1, r.max(n(k.level), modMap)), reset: typeof r.reset === 'function' ? r.reset(n(k.level)) : r.reset });
        }
      }
    } else {
      for (const r of ch.resources || []) resources.push({ key: `ddb:${r.name}`, name: r.name, source: r.source || '', max: n(r.max), reset: r.reset || 'long' });
    }
    for (const r of custom.resources || []) resources.push({ key: r.id, name: r.name, source: 'Added here', max: Math.max(1, n(r.max)), reset: r.reset || 'long', custom: true });
    for (const r of resources) r.used = Math.min(r.max, n(resUsed[r.key]));

    // Hit dice: one per class level, grouped by size (d10 for a fighter...). hdUsed counts the ones spent.
    const hdUsed = ch.hdUsed || {};
    const hdMap = new Map();
    for (const k of classes) {
      const lv = n(k.level);
      if (lv <= 0) continue;
      const die = [6, 8, 10, 12].includes(n(k.hitDie)) ? n(k.hitDie) : HIT_DIE[k.name] || 8;
      hdMap.set(die, (hdMap.get(die) || 0) + lv);
    }
    if (!hdMap.size && level > 0) hdMap.set(8, level);
    const hitDice = [...hdMap].sort((a, b) => b[0] - a[0]).map(([die, max]) => ({ die, max, used: Math.min(max, Math.max(0, n(hdUsed[die]))) }));

    return {
      level, pb, classes, resources, hitDice,
      race: custom.race != null ? custom.race : ch.race || '',
      background: custom.background != null ? custom.background : ch.background || '',
      abilities: ABILITIES.map((ab, i) => ({ ability: ab, score: scores[i], mod: mods[i], check: checks[i] })),
      saves, skills, initiative,
      passivePerception: 10 + perception.mod,
      hpMax, ac, speed,
      attacks, spellcasting, slots, pact,
      // Imported spells and features can be hidden (swapped out, or retrained) without touching the import.
      spells: [
        ...(ch.spells || []).filter(s => !(custom.hiddenSpells || []).includes(s.name)).map(s => ({ ...s, key: `ddb:${s.name}` })),
        ...(custom.spells || []).map(s => ({ ...s, custom: true, key: s.id })),
      ].sort((a, b) => n(a.level) - n(b.level) || String(a.name).localeCompare(b.name)),
      features: [
        ...(ch.features || []).filter(f => !(custom.hiddenFeatures || []).includes(f.name)).map(f => ({ ...f, key: `ddb:${f.name}` })),
        ...(custom.features || []).map(f => ({ ...f, custom: true, key: f.id })),
      ],
      levelLog: Array.isArray(custom.levelLog) ? custom.levelLog : [],
      unbuilt: !!custom.unbuilt,
      adjustments: adjs,
    };
  }

  return { ABILITIES, SKILLS, TARGETS, CLASS_RESOURCES, HIT_DIE, abilityMod, profBonus, parseValue, classSlots, calc, signed };
});
