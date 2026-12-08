// Bulk import for the GM's Codex: turns pasted text, CSV spreadsheets and JSON into homebrew monsters and
// library entries (spells, items, feats, rules, handouts, notes). Shared by the browser (window.Importer)
// and Node (require) so it can be tested.
//
// Text: paste one or more entries separated by a line of --- (or ***). Optional header lines:
//   Kind: spell | item | feat | rule | handout | note | monster
//   Source: Xanathar's Guide p.152
// Without "Kind:", the kind is guessed: a stat block (Armor Class + Hit Points) is a monster, a
// "3rd-level evocation" line is a spell, "Wondrous item, rare" is an item, "Prerequisite:" is a feat.
// CSV: columns kind, name, source, text (text may hold a whole stat block or spell). Extra columns are ignored.
// JSON: { "monsters": [...], "entries": [...] }, a plain array of entries with "kind", or a library.json.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Importer = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const KINDS = ['monster', 'spell', 'item', 'feat', 'rule', 'handout', 'note'];
  const SIZES = ['Tiny', 'Small', 'Medium', 'Large', 'Huge', 'Gargantuan'];
  const RARITIES = ['Common', 'Uncommon', 'Rare', 'Very Rare', 'Legendary', 'Artifact', 'Varies'];
  const ABIL = ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'];

  const clean = s => String(s == null ? '' : s).replace(/\r\n?/g, '\n').replace(/[‒–—−]/g, m => (m === '−' ? '-' : m)).replace(/ /g, ' ');
  const trimLines = s => clean(s).split('\n').map(l => l.replace(/\s+$/, '')).join('\n').trim();
  const titleCase = s => s.replace(/\b\w/g, c => c.toUpperCase());

  function normalizeKind(k) {
    const s = String(k || '').trim().toLowerCase();
    if (!s) return '';
    if (/^(monster|creature|npc|stat ?block|beast)s?$/.test(s)) return 'monster';
    if (/^(spell|cantrip)s?$/.test(s)) return 'spell';
    if (/^(item|magic item|equipment|weapon|armou?r|gear|loot|treasure)s?$/.test(s)) return 'item';
    if (/^(feat|feature|trait|class feature|ability)s?$/.test(s)) return 'feat';
    if (/^(rule|rules|optional rule|variant)s?$/.test(s)) return 'rule';
    if (/^(handout|letter|map note|clue)s?$/.test(s)) return 'handout';
    if (/^(note|notes|lore)$/.test(s)) return 'note';
    return KINDS.includes(s) ? s : '';
  }

  // ---------- guessing what a block of text is ----------
  const SPELL_HEAD = /^(?:(\d)(?:st|nd|rd|th)[- ]level\s+([a-z]+)|([a-z]+)\s+cantrip|level\s+(\d)\s+([a-z]+))(\s*\(ritual\))?/i;
  const ITEM_HEAD = /^(wondrous item|weapon|armou?r|ring|rod|staff|wand|potion|scroll|ammunition|shield)\b[^\n]*?(common|uncommon|very rare|rare|legendary|artifact|rarity varies)/i;
  function guessKind(text) {
    const t = clean(text);
    if (/\bArmor Class\b/i.test(t) && /\bHit Points\b/i.test(t)) return 'monster';
    const lines = t.split('\n').map(l => l.trim()).filter(Boolean).slice(0, 4);
    if (lines.some(l => SPELL_HEAD.test(l)) && /Casting Time/i.test(t)) return 'spell';
    // D&D Beyond's spell pages list "Level: 1st", "Casting Time: 1 Action", "School: Evocation".
    if (/^\s*Casting Time\s*:/im.test(t) && /^\s*(Level|School)\s*:/im.test(t)) return 'spell';
    if (lines.some(l => ITEM_HEAD.test(l))) return 'item';
    if (/^\s*Prerequisite/im.test(t)) return 'feat';
    // Class and subclass features from a book page: "3rd-level Lantern Knight feature".
    if (lines.some(l => /^\d+(st|nd|rd|th)[- ]level\b.*\bfeature$/i.test(l))) return 'feat';
    return '';
  }

  // ---------- monster stat blocks ----------
  const NUM = s => Number(String(s).replace(/,/g, ''));
  const SECTION = /^(actions|bonus actions|reactions|legendary actions|mythic actions|lair actions)\s*$/i;
  const PROPS = ['Armor Class', 'Hit Points', 'Speed', 'Saving Throws', 'Skills', 'Damage Vulnerabilities', 'Damage Resistances',
    'Damage Immunities', 'Condition Immunities', 'Senses', 'Languages', 'Challenge', 'Proficiency Bonus', 'Initiative'];

  function parseStatBlock(text, warn) {
    const raw = trimLines(text);
    let lines = raw.split('\n');
    const m = { size: 'Medium', type: 'humanoid', align: '', ac: 10, acNote: '', hp: 1, hd: '', speed: '30 ft.', abil: [10, 10, 10, 10, 10, 10],
      saves: '', skills: '', vuln: '', resist: '', immune: '', condImmune: '', senses: '', languages: '', cr: '', traits: [], actions: [], reactions: [], legendary: [] };

    // Name: the first line that isn't a header line ("Kind:", "Source:").
    m.name = (lines.find(l => l.trim() && !/^(kind|source|token)\s*:/i.test(l)) || 'Unnamed creature').trim().replace(/\s*\(.*\)$/, '');
    // "Large monstrosity, unaligned" / "Medium Humanoid (Any Race), Any Alignment"
    const sizeLine = lines.find(l => new RegExp(`^(${SIZES.join('|')})\\b`, 'i').test(l.trim()));
    if (sizeLine) {
      const mm = sizeLine.trim().match(new RegExp(`^(${SIZES.join('|')})(?:\\s+or\\s+\\w+)?\\s+([^,]+?)(?:,\\s*(.+))?$`, 'i'));
      if (mm) { m.size = titleCase(mm[1].toLowerCase()); m.type = mm[2].trim().toLowerCase(); m.align = (mm[3] || '').trim().toLowerCase(); }
    } else warn('No size and type line ("Medium humanoid, neutral").');

    // Join the property lines (some copies split "Armor Class" and "15" over two lines).
    const prop = name => {
      const idx = lines.findIndex(l => new RegExp(`^${name}\\b`, 'i').test(l.trim()));
      if (idx < 0) return '';
      let v = lines[idx].trim().slice(name.length).trim();
      if (!v && lines[idx + 1] && !PROPS.some(p => new RegExp(`^${p}\\b`, 'i').test(lines[idx + 1].trim()))) v = lines[idx + 1].trim();
      return v;
    };
    const ac = prop('Armor Class');
    if (ac) { const mm = ac.match(/^(\d+)\s*(?:\((.*)\))?/); if (mm) { m.ac = NUM(mm[1]); m.acNote = (mm[2] || '').toLowerCase(); } }
    else warn('No Armor Class found.');
    const hp = prop('Hit Points');
    if (hp) { const mm = hp.match(/^([\d,]+)\s*(?:\(([^)]*)\))?/); if (mm) { m.hp = NUM(mm[1]); m.hd = (mm[2] || '').replace(/\s+/g, ''); } }
    else warn('No Hit Points found.');
    m.speed = prop('Speed') || m.speed;

    // Ability scores: "18 (+4)" six times after STR, on one line or spread out.
    const strAt = raw.search(/\bSTR\b/);
    if (strAt >= 0) {
      const scores = [...raw.slice(strAt).matchAll(/(\d{1,2})\s*\(\s*[+-]?\s*\d+\s*\)/g)].slice(0, 6).map(x => Number(x[1]));
      if (scores.length === 6) m.abil = scores; else warn('Could not read all six ability scores.');
    } else warn('No ability scores (STR DEX CON…) found.');

    m.saves = prop('Saving Throws');
    m.skills = prop('Skills');
    m.vuln = prop('Damage Vulnerabilities');
    m.resist = prop('Damage Resistances');
    m.immune = prop('Damage Immunities');
    m.condImmune = prop('Condition Immunities');
    m.senses = prop('Senses');
    m.languages = prop('Languages') || '—';
    const ch = prop('Challenge') || prop('CR');
    const crm = ch.match(/^(\d+\/\d+|\d+)/);
    if (crm) m.cr = crm[1]; else warn('No Challenge rating found; using 1.');

    // Everything after the last property line (or the ability block) is traits, then the sections.
    let start = 0;
    lines.forEach((l, i) => { if (PROPS.some(p => new RegExp(`^${p}\\b`, 'i').test(l.trim()))) start = Math.max(start, i + 1); });
    // A property value that wrapped onto the next line ("Challenge\n5 (1,800 XP)").
    if (lines[start] && /^\d+(\/\d+)?\s*\([\d,]+ XP\)/i.test(lines[start].trim())) start++;
    if (lines[start] && /^\+\d+$/.test(lines[start].trim())) start++;
    let section = 'traits';
    let current = null;
    const push = (n, d) => {
      const target = section === 'actions' || section === 'bonus' ? m.actions : section === 'reactions' ? m.reactions : section === 'legendary' ? m.legendary : m.traits;
      current = { n: section === 'bonus' ? `${n} (Bonus Action)` : n, d };
      target.push(current);
    };
    for (const l0 of lines.slice(start)) {
      const l = l0.trim();
      if (!l) { current = current && current.d ? current : current; continue; }
      const sec = l.match(SECTION);
      if (sec) {
        const s = sec[1].toLowerCase();
        section = s === 'actions' ? 'actions' : s === 'bonus actions' ? 'bonus' : s === 'reactions' ? 'reactions' : 'legendary';
        current = null;
        continue;
      }
      // "Multiattack. The dragon makes three attacks." / "Bite. Melee Weapon Attack: …"
      const entry = l.match(/^([A-Z][^.!?]{0,78}?(?:\([^)]{0,40}\))?)\.\s+(.+)$/);
      if (entry && !/^(Melee|Ranged|Hit|Each|The|If|On|When|As|At|A|An)\b/.test(entry[1])) push(entry[1].trim(), entry[2].trim());
      else if (current) current.d += (current.d ? '\n' : '') + l;
      else if (section === 'legendary') push('Legendary Actions', l);
      else if (section !== 'traits') push(titleCase(section), l);
      // Text before the first trait that isn't one (flavour) is dropped.
    }
    if (!m.actions.length) warn('No actions found.');
    return m;
  }

  // ---------- spells ----------
  function parseSpell(text, warn) {
    const lines = trimLines(text).split('\n').map(l => l.trim());
    const body = [];
    const meta = { level: 0, school: '', time: '', range: '', components: '', duration: '', concentration: false, ritual: false, attack: '', save: '' };
    let name = '';
    for (const l of lines) {
      if (!l || /^(kind|source)\s*:/i.test(l)) { if (!l && body.length) body.push(''); continue; }
      if (!name) { name = l; continue; }
      const head = l.match(SPELL_HEAD);
      if (head && !meta.school) {
        meta.level = Number(head[1] || head[4] || 0);
        meta.school = titleCase(String(head[2] || head[3] || head[5] || '').toLowerCase());
        meta.ritual = !!head[6];
        continue;
      }
      const kv = l.match(/^(Casting Time|Range|Range\/Area|Components|Duration)\s*:\s*(.*)$/i);
      if (kv) {
        const key = { 'casting time': 'time', range: 'range', 'range/area': 'range', components: 'components', duration: 'duration' }[kv[1].toLowerCase()];
        meta[key] = kv[2].trim();
        continue;
      }
      // D&D Beyond spell-page fields.
      const lv = l.match(/^Level\s*:\s*(cantrip|(\d)(?:st|nd|rd|th)?)/i);
      if (lv) { meta.level = lv[2] ? Number(lv[2]) : 0; continue; }
      const sc = l.match(/^School\s*:\s*([a-z]+)/i);
      if (sc) { meta.school = titleCase(sc[1].toLowerCase()); continue; }
      const as = l.match(/^Attack\/Save\s*:\s*(.*)$/i);
      if (as) {
        const v = as[1].trim();
        const s = v.match(/\b(STR|DEX|CON|INT|WIS|CHA)\b/i);
        if (s) meta.save = s[1].toUpperCase();
        else if (/melee/i.test(v)) meta.attack = 'melee';
        else if (/ranged/i.test(v)) meta.attack = 'ranged';
        continue;
      }
      if (/^Damage\/Effect\s*:/i.test(l)) continue;
      body.push(l);
    }
    if (/^concentration/i.test(meta.duration)) meta.concentration = true;
    if (/\britual\b/i.test(meta.time)) meta.ritual = true;
    const desc = body.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (/\bmelee spell attack\b/i.test(desc)) meta.attack = 'melee';
    else if (/\branged spell attack\b/i.test(desc)) meta.attack = 'ranged';
    const sv = desc.match(/\b(Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma) saving throw/i);
    if (sv && !meta.save) meta.save = sv[1].slice(0, 3).toUpperCase();
    if (!meta.school) warn('No "3rd-level evocation" line; level and school left blank.');
    return { name, meta, text: desc };
  }

  // ---------- items and feats ----------
  function parseItem(text) {
    const lines = trimLines(text).split('\n').map(l => l.trim());
    const meta = { rarity: '', attune: '', itemType: '' };
    let name = '';
    const body = [];
    for (const l of lines) {
      if (!l || /^(kind|source)\s*:/i.test(l)) { if (!l && body.length) body.push(''); continue; }
      if (!name) { name = l; continue; }
      if (!meta.itemType && ITEM_HEAD.test(l)) {
        const r = l.match(/(very rare|uncommon|common|rare|legendary|artifact|rarity varies)/i);
        meta.rarity = r ? (r[1].toLowerCase() === 'rarity varies' ? 'Varies' : titleCase(r[1].toLowerCase())) : '';
        const at = l.match(/\(requires attunement([^)]*)\)/i);
        meta.attune = at ? `requires attunement${at[1]}`.trim() : '';
        meta.itemType = l.split(',')[0].trim();
        continue;
      }
      body.push(l);
    }
    return { name, meta, text: body.join('\n').replace(/\n{3,}/g, '\n\n').trim() };
  }
  function parseFeat(text) {
    const lines = trimLines(text).split('\n').map(l => l.trim()).filter(l => !/^(kind|source)\s*:/i.test(l));
    const name = lines.find(Boolean) || 'Feat';
    const rest = lines.slice(lines.indexOf(name) + 1);
    const pre = rest.find(l => /^prerequisite/i.test(l));
    return { name, meta: { prereq: pre ? pre.replace(/^prerequisites?\s*:?\s*/i, '') : '' }, text: rest.filter(l => l !== pre).join('\n').trim() };
  }

  // ---------- one block of text → a record ----------
  function fromText(block, defaults = {}) {
    const warnings = [];
    const warn = w => warnings.push(w);
    const t = trimLines(block);
    const kindLine = t.match(/^\s*kind\s*:\s*(.+)$/im);
    const sourceLine = t.match(/^\s*source\s*:\s*(.+)$/im);
    const tokenLine = t.match(/^\s*token\s*:\s*(\S+)$/im);
    const kind = normalizeKind(kindLine && kindLine[1]) || guessKind(t) || normalizeKind(defaults.kind) || 'note';
    const source = (sourceLine && sourceLine[1].trim()) || defaults.source || '';
    const body = t.replace(/^\s*(kind|source|token)\s*:.*$/gim, '').trim();
    if (kind === 'monster') {
      const m = parseStatBlock(body, warn);
      m.source = source;
      if (tokenLine) m.token = tokenLine[1];
      return { kind, name: m.name, source, monster: m, warnings };
    }
    if (kind === 'spell') { const s = parseSpell(body, warn); return { kind, name: s.name, source, text: s.text, meta: s.meta, warnings }; }
    if (kind === 'item') { const s = parseItem(body); return { kind, name: s.name, source, text: s.text, meta: s.meta, warnings }; }
    if (kind === 'feat') { const s = parseFeat(body); return { kind, name: s.name, source, text: s.text, meta: s.meta, warnings }; }
    const lines = body.split('\n');
    const name = (lines.find(l => l.trim()) || 'Untitled').trim().replace(/^#+\s*/, '');
    return { kind, name, source, text: lines.slice(lines.findIndex(l => l.trim()) + 1).join('\n').trim(), warnings };
  }

  // Several entries pasted together: split on --- / *** lines, or on "## Heading" lines.
  // splitLevel (1-6) splits a whole book page at headings of that depth or shallower; deeper headings stay inside their entry.
  const SEPARATOR = /^\s*(?:-{3,}|\*{3,}|={3,})\s*$/m;
  function splitText(text, splitLevel) {
    const t = clean(text);
    let blocks = t.split(SEPARATOR);
    if (blocks.length === 1 && splitLevel) blocks = t.split(new RegExp(`^(?=#{1,${splitLevel}}\\s+\\S)`, 'm'));
    else if (blocks.length === 1 && (t.match(/^#{1,3}\s+\S/gm) || []).length > 1) blocks = t.split(/^(?=#{1,3}\s+\S)/m);
    return blocks.map(b => b.replace(/^#{1,6}\s+/gm, '').trim()).filter(Boolean);
  }
  const parseText = (text, defaults, splitLevel) => splitText(text, splitLevel).map(b => fromText(b, defaults));

  // Book names for D&D Beyond compendium links (dndbeyond.com/sources/dnd/xgte/...).
  const SOURCE_NAMES = {
    phb: "Player's Handbook", dmg: "Dungeon Master's Guide", mm: 'Monster Manual', xgte: "Xanathar's Guide to Everything",
    tcoe: "Tasha's Cauldron of Everything", vgtm: "Volo's Guide to Monsters", mtof: "Mordenkainen's Tome of Foes",
    mpmm: 'Mordenkainen Presents: Monsters of the Multiverse', scag: "Sword Coast Adventurer's Guide", egtw: 'Explorer\'s Guide to Wildemount',
    ftod: "Fizban's Treasury of Dragons", ggtr: "Guildmasters' Guide to Ravnica", mot: 'Mythic Odysseys of Theros',
    vrgr: "Van Richten's Guide to Ravenloft", erlw: 'Eberron: Rising from the Last War', bmt: 'The Book of Many Things',
  };
  function sourceFromUrl(url) {
    const m = String(url || '').match(/dndbeyond\.com\/sources\/(?:dnd\/)?([a-z0-9-]+)/i);
    return m ? SOURCE_NAMES[m[1].toLowerCase()] || '' : '';
  }

  // The heading depths in a page sent from D&D Beyond (or any Markdown), with a few example names each.
  function headingLevels(text) {
    const t = clean(text);
    if (SEPARATOR.test(t)) return [];
    const out = [];
    for (let lvl = 1; lvl <= 6; lvl++) {
      const names = (t.match(new RegExp(`^#{${lvl}}\\s+\\S.*$`, 'gm')) || []).map(l => l.replace(/^#+\s+/, '').trim());
      if (names.length) out.push({ level: lvl, count: names.length, examples: names.slice(0, 3) });
    }
    return out;
  }

  // ---------- CSV ----------
  function parseCsvRows(text) {
    const rows = [];
    let row = [];
    let field = '';
    let q = false;
    const s = clean(text);
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) {
        if (c === '"') { if (s[i + 1] === '"') { field += '"'; i++; } else q = false; }
        else field += c;
      } else if (c === '"') q = true;
      else if (c === ',' || c === ';' || c === '\t') {
        // Excel in some regions saves with ; and some sheets export tabs; accept whichever the header uses.
        if (c === (parseCsvRows.sep || ',')) { row.push(field); field = ''; } else field += c;
      } else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
      else field += c;
    }
    if (field || row.length) { row.push(field); rows.push(row); }
    return rows.filter(r => r.some(f => f.trim()));
  }
  function parseCsv(text, defaults = {}) {
    const first = clean(text).split('\n')[0] || '';
    parseCsvRows.sep = (first.match(/\t/g) || []).length > (first.match(/,/g) || []).length ? '\t' : (first.match(/;/g) || []).length > (first.match(/,/g) || []).length ? ';' : ',';
    const rows = parseCsvRows(text);
    if (!rows.length) return [];
    const head = rows[0].map(h => h.trim().toLowerCase());
    const col = name => head.findIndex(h => h === name || h.replace(/[^a-z]/g, '') === name);
    const ci = { kind: col('kind'), name: col('name'), source: col('source'), text: [col('text'), col('description'), col('desc')].find(i => i >= 0) ?? -1, token: col('token') };
    if (ci.name < 0 && ci.text < 0) throw new Error('The CSV needs at least a "name" or a "text" column.');
    return rows.slice(1).map(r => {
      const get = i => (i >= 0 ? (r[i] || '').trim() : '');
      const name = get(ci.name);
      const textCell = get(ci.text);
      const kind = normalizeKind(get(ci.kind));
      const lines = [kind ? `Kind: ${kind}` : '', get(ci.source) ? `Source: ${get(ci.source)}` : '', get(ci.token) ? `Token: ${get(ci.token)}` : ''].filter(Boolean);
      // If the text already starts with the name (a pasted stat block or spell), don't repeat it.
      const body = textCell && name && textCell.split('\n')[0].trim().toLowerCase() === name.toLowerCase() ? textCell : [name, textCell].filter(Boolean).join('\n');
      return fromText([...lines, body].join('\n'), defaults);
    });
  }

  // ---------- JSON ----------
  function entriesOf(x) {
    if (Array.isArray(x)) return x;
    if (x && typeof x === 'object') return Object.values(x);
    return [];
  }
  function fromObject(o, defaults = {}) {
    const warnings = [];
    const kind = normalizeKind(o.kind || o.type_of_entry || (o.abil || o.ac != null || o.hp != null || o.actions ? 'monster' : '')) || normalizeKind(defaults.kind) || 'note';
    const source = o.source || defaults.source || '';
    if (kind === 'monster') {
      if (o.text && !o.actions && !o.ac) return fromText(`Kind: monster\n${source ? `Source: ${source}\n` : ''}${o.text}`, defaults);
      const toEntries = list => (Array.isArray(list) ? list : typeof list === 'string' ? list.split(/\n\s*\n/) : []).map(a => {
        if (typeof a === 'string') { const mm = a.match(/^(.{1,80}?)\.\s+([\s\S]*)$/); return mm ? { n: mm[1], d: mm[2] } : { n: a.slice(0, 80), d: '' }; }
        return { n: a.n || a.name || '', d: a.d || a.desc || a.description || a.text || '' };
      });
      const abil = Array.isArray(o.abil) ? o.abil : ABIL.map(a => o[a.toLowerCase()] ?? o[a] ?? o[{ STR: 'strength', DEX: 'dexterity', CON: 'constitution', INT: 'intelligence', WIS: 'wisdom', CHA: 'charisma' }[a]] ?? 10);
      const m = { ...o, source, abil: abil.map(Number), traits: toEntries(o.traits || o.special_abilities), actions: toEntries(o.actions),
        reactions: toEntries(o.reactions), legendary: toEntries(o.legendary || o.legendary_actions), cr: String(o.cr ?? o.challenge ?? '1') };
      delete m.id; delete m.kind;
      if (!m.actions.length) warnings.push('No actions found.');
      return { kind, name: o.name || 'Unnamed creature', source, monster: m, warnings };
    }
    if (o.text && !o.meta && (kind === 'spell' || kind === 'item' || kind === 'feat')) {
      const r = fromText(`Kind: ${kind}\n${source ? `Source: ${source}\n` : ''}${o.name && !String(o.text).startsWith(o.name) ? o.name + '\n' : ''}${o.text}`, defaults);
      return r;
    }
    return { kind, name: o.name || 'Untitled', source, text: o.text || o.desc || o.description || '', meta: o.meta, warnings };
  }
  function parseJson(text, defaults) {
    let data;
    try { data = JSON.parse(text); } catch (e) { throw new Error(`That file isn't valid JSON (${e.message}).`); }
    const out = [];
    if (Array.isArray(data)) for (const o of data) out.push(fromObject(o, defaults));
    else if (data && typeof data === 'object') {
      for (const m of entriesOf(data.monsters)) out.push(fromObject({ ...m, kind: 'monster' }, defaults));
      for (const e of entriesOf(data.entries)) out.push(fromObject(e, defaults));
      for (const k of ['spells', 'items', 'feats', 'rules', 'handouts', 'notes']) for (const e of entriesOf(data[k])) out.push(fromObject({ ...e, kind: e.kind || k.slice(0, -1) }, defaults));
      if (!out.length && (data.name || data.text)) out.push(fromObject(data, defaults));
    }
    return out;
  }

  // ---------- the entry point ----------
  // format: 'auto' | 'json' | 'csv' | 'text'. Returns [{ kind, name, source, monster? | text, meta?, warnings }].
  function parse(content, { format = 'auto', fileName = '', kind = '', source = '', splitLevel = 0 } = {}) {
    const defaults = { kind, source };
    const t = String(content || '');
    const ext = (fileName.match(/\.([a-z0-9]+)$/i) || [])[1] || '';
    let fmt = format;
    if (fmt === 'auto') fmt = /^json$/i.test(ext) || /^\s*[[{]/.test(t) ? 'json' : /^(csv|tsv)$/i.test(ext) ? 'csv' : 'text';
    const records = fmt === 'json' ? parseJson(t, defaults) : fmt === 'csv' ? parseCsv(t, defaults) : parseText(t, defaults, splitLevel);
    return records.filter(r => r && r.name);
  }

  // ---------- templates people can download and fill in ----------
  const TEMPLATE_TEXT = [
    'Kind: monster',
    'Source: My homebrew',
    'Ash Wraith',
    'Medium undead, neutral evil',
    'Armor Class 13',
    'Hit Points 45 (10d8)',
    'Speed 0 ft., fly 40 ft. (hover)',
    'STR DEX CON INT WIS CHA',
    '6 (-2) 16 (+3) 10 (+0) 10 (+0) 12 (+1) 14 (+2)',
    'Damage Resistances fire',
    'Senses darkvision 60 ft., passive Perception 11',
    'Languages the languages it knew in life',
    'Challenge 3 (700 XP)',
    'Smouldering. The wraith sheds dim light in a 10-foot radius.',
    'Actions',
    'Searing Touch. Melee Spell Attack: +5 to hit, reach 5 ft., one target. Hit: 13 (3d6 + 3) fire damage.',
    '---',
    'Kind: spell',
    'Source: My homebrew',
    'Ember Lash',
    '1st-level evocation',
    'Casting Time: 1 action',
    'Range: 30 feet',
    'Components: V, S',
    'Duration: Instantaneous',
    'A whip of embers strikes one creature. Make a ranged spell attack. On a hit, the target takes 2d8 fire damage.',
    '---',
    'Kind: item',
    'Source: My homebrew',
    'Lantern of Quiet Paths',
    'Wondrous item, uncommon (requires attunement)',
    'While you hold this lantern, its light cannot be seen beyond 30 feet.',
    '---',
    'Kind: feat',
    'Source: My homebrew',
    'Hearthkeeper',
    'Prerequisite: Wisdom 13 or higher',
    'When you finish a short rest, you and up to five allies regain 1d6 extra hit points.',
    '---',
    'Kind: rule',
    'Source: House rules',
    'Critical Fumbles',
    'On a natural 1, roll 1d6: on a 1 the attacker drops their weapon.',
    '',
  ].join('\n');

  const TEMPLATE_CSV = [
    'kind,name,source,text',
    'spell,Ember Lash,My homebrew,"1st-level evocation',
    'Casting Time: 1 action',
    'Range: 30 feet',
    'Components: V, S',
    'Duration: Instantaneous',
    'A whip of embers strikes one creature. Make a ranged spell attack. On a hit, the target takes 2d8 fire damage."',
    'item,Lantern of Quiet Paths,My homebrew,"Wondrous item, uncommon (requires attunement)',
    'While you hold this lantern, its light cannot be seen beyond 30 feet."',
    'rule,Critical Fumbles,House rules,"On a natural 1, roll 1d6: on a 1 the attacker drops their weapon."',
    'note,The Drowned Bell,Campaign,"A bell rings under the lake every new moon."',
    '',
  ].join('\n');

  const TEMPLATE_JSON = JSON.stringify({
    monsters: [{
      name: 'Ash Wraith', source: 'My homebrew', size: 'Medium', type: 'undead', align: 'neutral evil', ac: 13, hp: 45, hd: '10d8',
      speed: '0 ft., fly 40 ft. (hover)', abil: [6, 16, 10, 10, 12, 14], resist: 'fire', senses: 'darkvision 60 ft., passive Perception 11',
      languages: 'the languages it knew in life', cr: '3',
      traits: [{ name: 'Smouldering', desc: 'The wraith sheds dim light in a 10-foot radius.' }],
      actions: [{ name: 'Searing Touch', desc: 'Melee Spell Attack: +5 to hit, reach 5 ft., one target. Hit: 13 (3d6 + 3) fire damage.' }],
    }],
    entries: [
      { kind: 'spell', name: 'Ember Lash', source: 'My homebrew', text: '1st-level evocation\nCasting Time: 1 action\nRange: 30 feet\nComponents: V, S\nDuration: Instantaneous\nA whip of embers strikes one creature. Make a ranged spell attack. On a hit, the target takes 2d8 fire damage.' },
      { kind: 'item', name: 'Lantern of Quiet Paths', source: 'My homebrew', text: 'Wondrous item, uncommon (requires attunement)\nWhile you hold this lantern, its light cannot be seen beyond 30 feet.' },
      { kind: 'feat', name: 'Hearthkeeper', source: 'My homebrew', text: 'Prerequisite: Wisdom 13 or higher\nWhen you finish a short rest, you and up to five allies regain 1d6 extra hit points.' },
      { kind: 'rule', name: 'Critical Fumbles', source: 'House rules', text: 'On a natural 1, roll 1d6: on a 1 the attacker drops their weapon.' },
    ],
  }, null, 2);

  return { KINDS, RARITIES, parse, parseText, headingLevels, sourceFromUrl, SOURCE_NAMES, parseCsv, parseJson, parseStatBlock, parseSpell, parseItem, guessKind, normalizeKind, TEMPLATE_TEXT, TEMPLATE_CSV, TEMPLATE_JSON };
});
