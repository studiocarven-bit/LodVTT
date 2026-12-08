'use strict';
// Turns a D&D Beyond character (the JSON behind https://character-service.dndbeyond.com/character/v5/character/<id>)
// into a compact sheet for the table. D&D Beyond does the rules; this reads its stored choices and
// recomputes the derived numbers (modifiers, AC, saves, skills, slots). Odd builds may be slightly off,
// so the table lets players fix AC and HP on their token.

const ABILITY_NAMES = ['strength', 'dexterity', 'constitution', 'intelligence', 'wisdom', 'charisma'];
const ABILITY_SHORT = ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'];
const SKILLS = [
  ['acrobatics', 'Acrobatics', 1], ['animal-handling', 'Animal Handling', 4], ['arcana', 'Arcana', 3],
  ['athletics', 'Athletics', 0], ['deception', 'Deception', 5], ['history', 'History', 3],
  ['insight', 'Insight', 4], ['intimidation', 'Intimidation', 5], ['investigation', 'Investigation', 3],
  ['medicine', 'Medicine', 4], ['nature', 'Nature', 3], ['perception', 'Perception', 4],
  ['performance', 'Performance', 5], ['persuasion', 'Persuasion', 5], ['religion', 'Religion', 3],
  ['sleight-of-hand', 'Sleight of Hand', 1], ['stealth', 'Stealth', 1], ['survival', 'Survival', 4],
];
// Spell slots for a multiclass caster level (PHB p.165), index = caster level.
const FULL_CASTER = [[], [2], [3], [4, 2], [4, 3], [4, 3, 2], [4, 3, 3], [4, 3, 3, 1], [4, 3, 3, 2], [4, 3, 3, 3, 1],
  [4, 3, 3, 3, 2], [4, 3, 3, 3, 2, 1], [4, 3, 3, 3, 2, 1], [4, 3, 3, 3, 2, 1, 1], [4, 3, 3, 3, 2, 1, 1],
  [4, 3, 3, 3, 2, 1, 1, 1], [4, 3, 3, 3, 2, 1, 1, 1], [4, 3, 3, 3, 2, 1, 1, 1, 1], [4, 3, 3, 3, 3, 1, 1, 1, 1],
  [4, 3, 3, 3, 3, 2, 1, 1, 1], [4, 3, 3, 3, 3, 2, 2, 1, 1]];
const ALIGNMENTS = [null, 'Lawful Good', 'Neutral Good', 'Chaotic Good', 'Lawful Neutral', 'Neutral', 'Chaotic Neutral', 'Lawful Evil', 'Neutral Evil', 'Chaotic Evil'];
const ACTIVATION = { 1: 'Action', 2: 'No Action', 3: 'Bonus Action', 4: 'Reaction', 5: 'Special', 6: 'Minute', 7: 'Hour', 8: 'Special' };
const SKIP_RACE_TRAITS = new Set(['Age', 'Alignment', 'Size', 'Speed', 'Languages', 'Ability Score Increase', 'Ability Score Increases', 'Subrace', 'Creature Type', 'Darkvision']);
const SKIP_CLASS_FEATURES = new Set(['Hit Points', 'Proficiencies', 'Equipment', 'Ability Score Improvement', 'Starting Equipment', 'Multiclassing']);

const abilityMod = s => Math.floor((s - 10) / 2);
const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const cut = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

function stripHtml(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|li|h\d|tr|div)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;|&ldquo;|&rdquo;/g, '"').replace(/&#39;|&rsquo;|&lsquo;/g, "'")
    .replace(/&mdash;/g, '—').replace(/&ndash;/g, '–').replace(/&hellip;/g, '…').replace(/&#?\w+;/g, '')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
const text = (html, n) => cut(stripHtml(html), n);

function parseCharacter(d) {
  if (!d || typeof d !== 'object' || !Array.isArray(d.stats) || !Array.isArray(d.classes)) {
    throw new Error("That doesn't look like a D&D Beyond character.");
  }
  const inventory = Array.isArray(d.inventory) ? d.inventory.filter(i => i && i.definition) : [];
  const invById = new Map(inventory.map(i => [i.definition.id, i]));
  const itemActive = i => !!i && i.equipped && (!i.definition.canAttune || i.isAttuned);

  // Every modifier that applies right now. Item modifiers only count while the item is equipped (and attuned, if it needs it).
  const mods = [];
  for (const [group, list] of Object.entries(d.modifiers || {})) {
    if (!Array.isArray(list)) continue;
    for (const m of list) {
      if (!m) continue;
      if (group === 'item' && !itemActive(invById.get(m.componentId))) continue;
      mods.push(m);
    }
  }
  const val = m => num(m.value ?? m.fixedValue);
  const sum = (type, sub) => mods.filter(m => m.type === type && m.subType === sub).reduce((a, m) => a + val(m), 0);
  const has = (type, sub) => mods.some(m => m.type === type && m.subType === sub);
  const maxSet = sub => mods.filter(m => (m.type === 'set' || m.type === 'set-base') && m.subType === sub).reduce((a, m) => Math.max(a, val(m)), 0);

  // ----- level & proficiency -----
  const classes = d.classes.filter(c => c && c.definition);
  const level = Math.max(1, classes.reduce((a, c) => a + num(c.level), 0));
  const pb = Math.floor((level - 1) / 4) + 2;

  // ----- ability scores -----
  const pick = (arr, id) => { const x = (arr || []).find(s => s && s.id === id); return x && x.value != null ? num(x.value) : null; };
  const scores = ABILITY_NAMES.map((name, i) => {
    const override = pick(d.overrideStats, i + 1);
    if (override) return override;
    let v = (pick(d.stats, i + 1) || 10) + (pick(d.bonusStats, i + 1) || 0) + sum('bonus', `${name}-score`);
    v = Math.max(v, maxSet(`${name}-score`));
    return Math.min(30, Math.max(1, v));
  });
  const m = scores.map(abilityMod);
  const halfProf = has('half-proficiency', 'ability-checks');

  // ----- saves & skills -----
  const saves = ABILITY_NAMES.map((name, i) => {
    const prof = has('proficiency', `${name}-saving-throws`);
    return { ability: ABILITY_SHORT[i], prof, mod: m[i] + (prof ? pb : 0) + sum('bonus', 'saving-throws') + sum('bonus', `${name}-saving-throws`) };
  });
  const skills = SKILLS.map(([id, name, ab]) => {
    const expert = has('expertise', id);
    const prof = expert || has('proficiency', id);
    const half = !prof && (halfProf || has('half-proficiency', id));
    const bonus = expert ? pb * 2 : prof ? pb : half ? Math.floor(pb / 2) : 0;
    return { id, name, ability: ABILITY_SHORT[ab], prof: expert ? 2 : prof ? 1 : half ? 0.5 : 0, mod: m[ab] + bonus + sum('bonus', id) + sum('bonus', 'ability-checks') };
  });
  const perception = skills.find(s => s.id === 'perception').mod;
  const initiative = m[1] + sum('bonus', 'initiative') + (halfProf || has('half-proficiency', 'initiative') ? Math.floor(pb / 2) : 0);

  // ----- hit points -----
  const maxHp = num(d.overrideHitPoints) || Math.max(1, num(d.baseHitPoints) + num(d.bonusHitPoints) + (m[2] + sum('bonus', 'hit-points-per-level')) * level);
  const hp = { max: maxHp, cur: Math.max(0, maxHp - num(d.removedHitPoints)), temp: num(d.temporaryHitPoints) };

  // ----- armour class -----
  const equipped = inventory.filter(i => i.equipped);
  const armor = equipped.find(i => [1, 2, 3].includes(i.definition.armorTypeId));
  const shield = equipped.find(i => i.definition.armorTypeId === 4);
  let ac;
  if (armor) {
    const t = armor.definition.armorTypeId;
    const dex = t === 1 ? m[1] : t === 2 ? Math.min(m[1], 2) : 0;
    ac = num(armor.definition.armorClass) + dex + sum('bonus', 'armored-armor-class');
  } else {
    ac = 10 + m[1];
    for (const u of mods.filter(x => x.type === 'set' && x.subType === 'unarmored-armor-class')) {
      ac += (u.statId ? m[u.statId - 1] : 0) + val(u);
    }
    ac += sum('bonus', 'unarmored-armor-class');
  }
  if (shield) ac += num(shield.definition.armorClass) || 2;
  ac += sum('bonus', 'armor-class');
  const acOverride = (d.characterValues || []).find(v => v && v.typeId === 1 && v.value != null);
  if (acOverride && num(acOverride.value)) ac = num(acOverride.value);

  // ----- speed & senses -----
  const base = (d.race && d.race.weightSpeeds && d.race.weightSpeeds.normal) || {};
  const walk = Math.max(num(base.walk) || 30, maxSet('innate-speed-walking')) + sum('bonus', 'speed') + sum('bonus', 'speed-walking');
  const speeds = [`${walk} ft.`];
  for (const [kind, label] of [['flying', 'fly'], ['swimming', 'swim'], ['climbing', 'climb'], ['burrowing', 'burrow']]) {
    const short = label === 'fly' ? 'fly' : label;
    const v = Math.max(num(base[short === 'fly' ? 'fly' : short]), maxSet(`speed-${kind}`), maxSet(`innate-speed-${kind}`));
    if (v) speeds.push(`${label} ${v} ft.`);
  }
  const senses = ['darkvision', 'blindsight', 'tremorsense', 'truesight']
    .map(s => [s, maxSet(s)]).filter(([, v]) => v).map(([s, v]) => `${s} ${v} ft.`);

  // ----- proficiencies & languages -----
  const friendly = type => [...new Set(mods.filter(x => x.type === type && x.friendlySubtypeName).map(x => x.friendlySubtypeName))];
  const skillIds = new Set(SKILLS.map(s => s[0]));
  const profs = [...new Set(mods.filter(x => x.type === 'proficiency' && x.friendlySubtypeName && !skillIds.has(x.subType) && !/saving-throws$/.test(x.subType)).map(x => x.friendlySubtypeName))];

  // ----- attacks (equipped weapons) -----
  const attacks = equipped.filter(i => i.definition.filterType === 'Weapon' && i.definition.damage && i.definition.damage.diceString).map(i => {
    const def = i.definition;
    const props = (def.properties || []).map(p => p && p.name).filter(Boolean);
    const ranged = def.attackType === 2;
    const abilIndex = props.includes('Finesse') ? (m[0] >= m[1] ? 0 : 1) : ranged ? 1 : 0;
    const abil = m[abilIndex];
    const magic = itemActive(i) ? (def.grantedModifiers || []).filter(g => g.type === 'bonus' && g.subType === 'magic').reduce((a, g) => a + val(g), 0) : 0;
    const dmgBonus = abil + magic;
    return {
      name: str(def.name, 60),
      ability: abilIndex,
      magic,
      dice: def.damage.diceString,
      hit: abil + pb + magic,
      damage: def.damage.diceString + (dmgBonus ? (dmgBonus > 0 ? '+' : '') + dmgBonus : ''),
      type: str(def.damageType, 20),
      range: ranged ? `${num(def.range)}/${num(def.longRange)} ft.` : `${num(def.range) || 5} ft.`,
      props: props.join(', '),
    };
  });

  // ----- spellcasting -----
  const spellcasting = [];
  let slots = [];
  let pact = null;
  let casterLevel = 0;
  const casterClasses = [];
  for (const c of classes) {
    const sub = c.subclassDefinition;
    const def = c.definition.canCastSpells ? c.definition : sub && sub.canCastSpells ? sub : null;
    if (!def) continue;
    const abil = (def.spellCastingAbilityId || c.definition.spellCastingAbilityId || 0) - 1;
    if (abil >= 0) {
      spellcasting.push({
        className: str(c.definition.name, 40),
        ability: ABILITY_SHORT[abil],
        dc: 8 + pb + m[abil] + sum('bonus', 'spell-save-dc'),
        attack: pb + m[abil] + sum('bonus', 'spell-attacks'),
      });
    }
    const rules = def.spellRules || {};
    const table = Array.isArray(rules.levelSpellSlots) ? rules.levelSpellSlots : [];
    if (c.definition.name === 'Warlock') {
      const row = table[c.level] || [];
      const slotLevel = row.reduce((best, n, i) => (n ? i + 1 : best), 0);
      if (slotLevel) pact = { level: slotLevel, max: num(row[slotLevel - 1]), used: 0 };
      continue;
    }
    casterClasses.push({ table, level: c.level });
    casterLevel += Math.floor(num(c.level) / (num(rules.multiClassSpellSlotDivisor) || 1));
  }
  const row = casterClasses.length === 1 ? casterClasses[0].table[casterClasses[0].level] || [] : FULL_CASTER[Math.min(20, casterLevel)] || [];
  const usedAt = lvl => num(((d.spellSlots || []).find(s => s && s.level === lvl) || {}).used);
  slots = row.map((n, i) => ({ level: i + 1, max: num(n), used: Math.min(num(n), usedAt(i + 1)) })).filter(s => s.max > 0);
  if (pact) pact.used = Math.min(pact.max, num(((d.pactMagic || []).find(s => s && s.level === pact.level) || {}).used));

  const classById = new Map(classes.map(c => [c.id, c.definition.name]));
  const rawSpells = [];
  for (const cs of d.classSpells || []) for (const s of cs.spells || []) rawSpells.push([s, classById.get(cs.characterClassId) || 'Class']);
  for (const [src, list] of Object.entries(d.spells || {})) for (const s of list || []) rawSpells.push([s, src === 'race' ? 'Species' : src === 'feat' ? 'Feat' : src === 'item' ? 'Item' : src === 'background' ? 'Background' : 'Class']);
  const seen = new Set();
  const spells = [];
  for (const [s, source] of rawSpells) {
    const def = s && s.definition;
    if (!def || !def.name) continue;
    const key = def.name + '|' + source;
    if (seen.has(key)) continue;
    seen.add(key);
    const act = def.activation || {};
    const range = def.range || {};
    const dur = def.duration || {};
    spells.push({
      name: str(def.name, 60),
      level: num(def.level),
      school: str(def.school, 20),
      source,
      prepared: !!(s.prepared || s.alwaysPrepared || num(def.level) === 0),
      always: !!s.alwaysPrepared,
      ritual: !!def.ritual,
      concentration: !!def.concentration,
      time: act.activationType ? `${num(act.activationTime) || 1} ${ACTIVATION[act.activationType] || ''}`.replace(/^1 (Action|Bonus Action|Reaction)$/, '1 $1') : '',
      range: range.origin === 'Ranged' ? `${num(range.rangeValue)} ft.` : str(range.origin, 20) + (range.aoeType ? ` (${num(range.aoeValue)} ft. ${str(range.aoeType, 15).toLowerCase()})` : ''),
      components: (def.components || []).map(c => ({ 1: 'V', 2: 'S', 3: 'M' }[c])).filter(Boolean).join(', ') + (def.componentsDescription ? ` (${str(def.componentsDescription, 120)})` : ''),
      duration: dur.durationType === 'Time' || dur.durationType === 'Concentration'
        ? `${dur.durationType === 'Concentration' ? 'Concentration, up to ' : ''}${num(dur.durationInterval)} ${str(dur.durationUnit, 12).toLowerCase()}${num(dur.durationInterval) > 1 ? 's' : ''}`
        : str(dur.durationType, 30),
      save: def.saveDcAbilityId ? ABILITY_SHORT[def.saveDcAbilityId - 1] : '',
      attack: def.attackType === 1 ? 'melee' : def.attackType === 2 ? 'ranged' : '',
      desc: text(def.description, 2500),
    });
  }
  spells.sort((a, b) => a.level - b.level || a.name.localeCompare(b.name));

  // ----- features -----
  const features = [];
  const addFeature = (name, source, desc) => {
    name = str(name, 80);
    if (!name || features.some(f => f.name === name && f.source === source)) return;
    features.push({ name, source, text: text(desc, 1800) });
  };
  for (const c of classes) {
    for (const f of c.classFeatures || []) {
      const def = f && f.definition;
      if (!def || num(def.requiredLevel) > c.level || SKIP_CLASS_FEATURES.has(def.name)) continue;
      addFeature(def.name, c.definition.name, def.description || def.snippet);
    }
  }
  for (const t of (d.race && d.race.racialTraits) || []) {
    const def = t && t.definition;
    if (def && !SKIP_RACE_TRAITS.has(def.name)) addFeature(def.name, 'Species', def.description || def.snippet);
  }
  for (const f of d.feats || []) if (f && f.definition) addFeature(f.definition.name, 'Feat', f.definition.description || f.definition.snippet);
  const bg = d.background && d.background.definition;
  if (bg && bg.featureName) addFeature(bg.featureName, 'Background', bg.featureDescription);

  // ----- limited-use features and item charges -----
  // D&D Beyond reset types: 1 short rest, 2 long rest, 3 dawn, 4 other.
  const RESET = { 1: 'short', 2: 'long', 3: 'long', 4: 'other' };
  const resources = [];
  const addResource = (name, lu, source) => {
    if (!lu || !name) return;
    let max = num(lu.maxUses);
    if (lu.useProficiencyBonus) max = lu.proficiencyBonusOperator === 2 ? max * pb : max + pb;
    if (lu.statModifierUsesId) max += m[lu.statModifierUsesId - 1];
    if (max < 1 || resources.some(r => r.name === name)) return;
    if (source !== 'Item' && max > 30) return; // D&D Beyond sometimes stores odd internal counters here
    resources.push({ name: str(name, 60), source, max, used: Math.min(max, num(lu.numberUsed)), reset: RESET[lu.resetType] || 'other' });
  };
  for (const [group, list] of Object.entries(d.actions || {})) {
    for (const a of list || []) addResource(a && a.name, a && a.limitedUse, group === 'class' ? 'Class' : group === 'race' ? 'Species' : group === 'feat' ? 'Feat' : 'Other');
  }
  for (const i of inventory) {
    if (i.limitedUse && (i.equipped || i.isAttuned)) addResource(i.definition.name, i.limitedUse, 'Item');
  }

  const coins = d.currencies || {};
  const avatar = d.decorations && typeof d.decorations.avatarUrl === 'string' ? d.decorations.avatarUrl : '';

  return {
    ddbId: num(d.id),
    name: str(d.name, 60) || 'Unnamed hero',
    race: str(d.race && d.race.fullName, 60),
    classes: classes.map(c => ({ name: str(c.definition.name, 40), level: num(c.level), sub: str(c.subclassDefinition && c.subclassDefinition.name, 60) })),
    level,
    background: str(bg && bg.name, 60),
    alignment: ALIGNMENTS[d.alignmentId] || '',
    avatarUrl: avatar,
    readonlyUrl: str(d.readonlyUrl, 200),
    inspiration: !!d.inspiration,
    pb,
    abilities: ABILITY_SHORT.map((a, i) => ({ ability: a, score: scores[i], mod: m[i] })),
    saves,
    skills,
    passivePerception: 10 + perception,
    initiative,
    hp,
    ac,
    speed: speeds.join(', '),
    senses: senses.join(', '),
    languages: friendly('language').join(', '),
    proficiencies: profs.join(', '),
    attacks,
    spellcasting,
    slots,
    pact,
    spells,
    features,
    resources,
    inventory: inventory.map(i => ({ name: str(i.definition.name, 80), qty: num(i.quantity) || 1, equipped: !!i.equipped, weight: Math.round(num(i.definition.weight) / (num(i.definition.bundleSize) || 1) * 100) / 100 })),
    coins: { pp: num(coins.pp), gp: num(coins.gp), ep: num(coins.ep), sp: num(coins.sp), cp: num(coins.cp) },
  };
}

// Pulls the character id out of a D&D Beyond link (or a bare number).
function characterIdFrom(input) {
  const s = String(input || '').trim();
  const mm = s.match(/characters?\/(\d{3,12})/) || s.match(/^(\d{3,12})$/);
  return mm ? mm[1] : null;
}

module.exports = { parseCharacter, characterIdFrom };
