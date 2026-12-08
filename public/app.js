'use strict';
(() => {
  const $ = sel => document.querySelector(sel);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  // ---------- identity ----------
  // "?player" opens a separate player identity in this tab (handy for the GM to preview the player view).
  const params = new URLSearchParams(location.search);
  const asPlayer = params.has('player');
  const local = asPlayer ? safeStorage(() => sessionStorage) : safeStorage(() => localStorage);
  const keyPrefix = asPlayer ? 'preview_' : '';

  function safeStorage(getStore) {
    return {
      get(k) { try { return getStore().getItem(keyPrefix + k); } catch { return null; } },
      set(k, v) { try { getStore().setItem(keyPrefix + k, v); } catch { /* storage blocked */ } },
    };
  }

  if (params.has('gm')) {
    const key = params.get('gm');
    try { localStorage.setItem('gmKey', key); } catch { /* ignore */ }
    params.delete('gm');
    const qs = params.toString();
    history.replaceState(null, '', location.pathname + (qs ? '?' + qs : ''));
    window.__gmKey = key;
  }
  function gmKey() {
    if (asPlayer) return null;
    if (window.__gmKey) return window.__gmKey;
    try { return localStorage.getItem('gmKey'); } catch { return null; }
  }
  function randomId() {
    const a = new Uint8Array(12);
    crypto.getRandomValues(a);
    return Array.from(a, b => b.toString(16).padStart(2, '0')).join('');
  }
  let playerId = local.get('playerId');
  if (!playerId) { playerId = randomId(); local.set('playerId', playerId); }

  // ---------- state ----------
  let me = null;
  let uploadToken = null;
  let state = null;
  let ws = null;
  let selectedId = null; // the token last picked (its hotbar, its menu)
  const selectedIds = new Set(); // every picked token: Shift-click or drag a box to pick several
  const targets = new Set(); // tokens this person marked as their targets: attacks show Hit or Miss, damage applies to them
  let fitted = false;
  let logInit = null; // the log as it came in before the first state (redrawn once the tokens are known)
  const fog = { enabled: false, revealed: new Set(), shapes: [] };
  let characters = [];
  let library = { monsters: [], entries: [] };
  // The rules this campaign plays by (2014 SRD, or 2024 from the GM's books), served per campaign.
  let rules = { edition: '2014', books: {} };
  const rulesUrl = kind => `/rules/${kind}.json?who=${encodeURIComponent((me && me.id) || playerId)}`;
  const is2024 = () => rules.edition === '2024';
  let bookList = null; // the GM's: { folder, books: [{ kind, title, counts }] }
  let bookProgress = '';
  let tipsOffered = false;
  let serverSkew = 0; // server clock minus ours, so music lines up for everyone
  let tool = 'select'; // map tool: select | ruler | ping | reveal | hide (the last two are the GM's fog brushes)
  const fogTool = () => tool === 'reveal' || tool === 'hide';
  // Spell templates: what the tool will place, and where the pointer has it right now.
  const tpl = { kind: 'circle', size: 20, width: 5, name: '', range: 0, self: false };
  let tplCur = null; // { x, y, angle } under the pointer
  let tplDown = false; // dragging to aim
  let tplLastAngle = 0;
  // Fog brushes: squares, a circle dragged out from its centre, or a free brush.
  let fogShape = local.get('fogShape') || 'rect';
  let brushCells = Number(local.get('fogBrush')) || 2; // brush width in squares
  const view = { x: 0, y: 0, scale: 1 };

  const viewport = $('#viewport');
  const board = $('#board');
  const mapImg = $('#map-img');
  const grid = $('#grid');
  const tokensLayer = $('#tokens');
  const pingsLayer = $('#pings');
  const logEl = $('#log');

  // ---------- connection ----------
  function connect() {
    setStatus('Connecting…');
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws.onopen = () => {
      setStatus('');
      ws.send(JSON.stringify({ type: 'hello', playerId, name: local.get('name'), color: local.get('color'), gmKey: gmKey() }));
    };
    ws.onmessage = ev => {
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      onMessage(m);
    };
    ws.onclose = () => {
      setStatus('Disconnected. Reconnecting…');
      setTimeout(connect, 2000);
    };
  }

  function send(type, data) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type, ...(data || {}) }));
    else toast('Not connected to the table right now.');
  }

  function setStatus(text) { $('#conn-status').textContent = text; }

  function onMessage(m) {
    switch (m.type) {
      case 'welcome':
        me = m.you;
        uploadToken = m.uploadToken;
        document.body.classList.toggle('is-gm', me.isGM);
        if (!me.isGM && $('#panel > .tab.active.gm-only')) showTab('party');
        if (!me.isGM) closeCodex();
        $('#table-menu').hidden = !me.isGM;
        renderMe();
        if (!tipsOffered) { tipsOffered = true; setTimeout(() => openTips(false), 700); }
        if (me.isGM) { renderInbox(); loadMonsters().then(() => { if (state) renderInit(); }); }
        fillCreateClasses();
        break;
      case 'state': {
        const first = !state;
        state = m.state;
        if (state.rules) { rules = state.rules; loadOrigins(); }
        renderAll();
        // The log came before the map: draw it again now that its Apply and Roll buttons know the tokens.
        if (first && logInit) { logEl.replaceChildren(); for (const entry of logInit) appendLog(entry); logEl.scrollTop = logEl.scrollHeight; }
        logInit = null;
        break;
      }
      case 'log:init':
        logEl.replaceChildren();
        for (const entry of m.entries) appendLog(entry);
        logEl.scrollTop = logEl.scrollHeight;
        if (!state) logInit = m.entries;
        break;
      case 'rest:prompt':
        for (const id of m.ids || []) { const ch = characters.find(c => c.id === id); if (ch) openRest(ch, 'short', true); }
        break;
      case 'log:add': {
        const nearBottom = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 80;
        // A roll's result shows once its 3D dice have landed: until then, a "rolling" line holds its place.
        const landed = dice3d.show(m.entry);
        if (m.entry.type === 'roll' && dice3d.on()) {
          const hold = el('div', 'log-entry rolling', `${m.entry.from || 'Someone'} rolls${m.entry.label ? ` ${m.entry.label}` : ''}…`);
          logEl.append(hold);
          landed.then(() => hold.replaceWith(logEntryEl(m.entry)));
        } else appendLog(m.entry);
        if (m.entry.fromId !== playerId && m.entry.type !== 'system') noteUnread();
        while (logEl.childElementCount > 300) logEl.firstChild.remove();
        if (nearBottom || m.entry.fromId === playerId) logEl.scrollTop = logEl.scrollHeight;
        break;
      }
      case 'presence':
        renderPresence(m.online);
        break;
      case 'ping':
        showPing(m);
        break;
      case 'ruler':
        if (!state) break;
        if (m.clear) fadeRuler(m.from, 1500);
        else { drawRuler(m.from, { x: m.x0, y: m.y0 }, { x: m.x1, y: m.y1 }, m.color, m.name); fadeRuler(m.from, 5000); }
        break;
      case 'fog':
        fog.enabled = !!m.enabled;
        fog.revealed = new Set(m.revealed);
        fog.shapes = Array.isArray(m.shapes) ? m.shapes : [];
        fog.explore = !!m.explore;
        if (me && me.isGM) { setField('#fog-explore', fog.explore); $('#fog-sight').value = String(m.sight == null ? 60 : m.sight); }
        renderFog();
        if (state && me && me.isGM) renderFoldStates();
        break;
      case 'characters':
        characters = m.characters || [];
        renderParty();
        break;
      case 'imported':
        toast(`${m.name} is at the table.`, true);
        $('#import-url').value = '';
        $('#import-json').value = '';
        showTab('party');
        openSheet(m.id);
        break;
      case 'notice':
        toast(m.message, true);
        break;
      case 'reload':
        location.reload();
        break;
      case 'books:list':
        bookList = m;
        if (tableMenuRender && document.querySelector('.table-menu-box')) tableMenuRender();
        break;
      case 'books':
        if (m.done) {
          bookProgress = '';
          const bad = (m.results || []).filter(r => r.error);
          const good = (m.results || []).filter(r => !r.error);
          toast(m.error ? `Couldn't read the books: ${m.error}` : `Books read: ${good.map(r => r.title).join(', ') || 'none'}${bad.length ? `. Not used: ${bad.map(r => r.file).join(', ')}` : ''}.`, true);
        } else bookProgress = m.msg || '';
        if (tableMenuRender && document.querySelector('.table-menu-box')) tableMenuRender();
        break;
      case 'campaigns':
        campaignList = m;
        if (tableMenuRender && document.querySelector('.table-menu-box')) tableMenuRender();
        break;
      case 'library':
        library = { monsters: m.monsters || [], entries: m.entries || [] };
        if (monsters && (codexWide() || !$('#bestiary-list-view').hidden)) renderBestiaryList();
        renderLibraryList();
        if (!$('#codex-items').hidden && (codexWide() || !$('#items-list-view').hidden)) renderItemList();
        break;
      case 'choices':
        choices = { spells: m.spells || [], feats: m.feats || [] };
        break;
      case 'library:saved':
        if (m.kind === 'monster') openMonster(m.id);
        else openEntry(m.id);
        break;
      case 'error':
        toast(m.message);
        break;
    }
  }

  // ---------- join / profile ----------
  // The door: pick your name from the table's players (made once, kept for every campaign), or log in as the GM.
  const joinOverlay = $('#join');
  const joinPanels = ['#join-pick', '#join-new', '#join-gm', '#join-edit'];
  function joinShow(sel) {
    for (const p of joinPanels) $(p).hidden = p !== sel;
    $('#join-msg').textContent = '';
    $('#join-title').textContent = sel === '#join-new' ? 'A new player' : sel === '#join-gm' ? 'Game Master' : sel === '#join-edit' ? 'Your seat' : 'Who is joining?';
  }
  const joinMsg = t => { $('#join-msg').textContent = t || ''; };
  async function openJoin() {
    joinOverlay.classList.remove('hidden');
    if (me) {
      $('#join-name').value = local.get('name') || me.name;
      $('#join-color').value = local.get('color') || me.color;
      joinShow('#join-edit');
      $('#join-name').focus();
      return;
    }
    joinShow('#join-pick');
    const grid = $('#join-profiles');
    grid.replaceChildren(el('p', 'muted small', 'Looking for the table…'));
    let data = null;
    try { data = await (await fetch('/api/login', { cache: 'no-store' })).json(); } catch { /* shown below */ }
    if (!data) { grid.replaceChildren(el('p', 'muted small', 'Could not reach the table. Check the link and try again.')); return; }
    $('#join-campaign').textContent = data.campaign ? `Tonight: ${data.campaign}` : 'A seat by the fire';
    const cards = [];
    if (gmKey()) {
      const g = el('button', 'profile-card gm', 'Continue as Game Master');
      g.type = 'button';
      g.addEventListener('click', () => { openGmForm(); });
      cards.push(g);
    }
    // The name this browser used last time comes first, marked, so a returning player finds themself at a glance.
    const lastId = local.get('lastPlayerId') || local.get('playerId');
    const profilesInOrder = [...data.profiles].sort((a, b) => (b.id === lastId) - (a.id === lastId));
    for (const q of profilesInOrder) {
      const b = el('button', 'profile-card' + (q.id === lastId ? ' last' : ''));
      b.type = 'button';
      const dot = el('span', 'dot');
      dot.style.background = q.color;
      b.append(dot, el('b', '', q.name));
      if (q.online) b.append(el('span', 'tiny', 'here now'));
      else if (q.id === lastId) b.append(el('span', 'tiny', 'you, last time'));
      b.addEventListener('click', () => pickProfile(q));
      cards.push(b);
    }
    const add = el('button', 'profile-card add', '＋ New player');
    add.type = 'button';
    add.addEventListener('click', () => { joinShow('#join-new'); $('#join-new-name').focus(); });
    cards.push(add);
    grid.replaceChildren(...cards);
    $('#join-gm-btn').hidden = !!gmKey();
  }
  function enterTable(id, name, color) {
    playerId = id;
    local.set('playerId', id);
    local.set('lastPlayerId', id); // kept through "Switch player", so the list can put it first
    local.set('name', name);
    local.set('color', color);
    joinOverlay.classList.add('hidden');
    if (ws) location.reload(); else connect();
  }
  function pickProfile(q) {
    // Anyone can be a player, but never the GM: a player's browser carries no GM key.
    try { localStorage.removeItem('gmKey'); } catch { /* ignore */ }
    window.__gmKey = null;
    enterTable(q.id, q.name, q.color);
  }
  function openGmForm() {
    joinShow('#join-gm');
    $('#join-key-wrap').hidden = !!gmKey();
    $('#join-key-help').hidden = !!gmKey();
    $('#join-gm-name').value = local.get('name') || 'GM';
    $('#join-gm-color').value = local.get('color') || '#7b2a1f';
    (gmKey() ? $('#join-gm-name') : $('#join-key')).focus();
  }
  $('#join-gm-btn').addEventListener('click', openGmForm);
  document.querySelectorAll('.join-back').forEach(b => b.addEventListener('click', () => openJoin()));
  $('#join-new').addEventListener('submit', async e => {
    e.preventDefault();
    const name = $('#join-new-name').value.trim();
    if (!name) return;
    let r;
    try { r = await fetch('/api/profile', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, color: $('#join-new-color').value }) }); } catch { return joinMsg('Could not reach the table.'); }
    const q = await r.json().catch(() => ({}));
    if (!r.ok) return joinMsg(q.error || 'Could not make that profile.');
    pickProfile(q);
  });
  $('#join-gm').addEventListener('submit', async e => {
    e.preventDefault();
    const name = $('#join-gm-name').value.trim() || 'GM';
    const key = gmKey() || $('#join-key').value.trim();
    let ok = false;
    try { ok = (await (await fetch('/api/gm-check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) })).json()).ok; } catch { return joinMsg('Could not reach the table.'); }
    if (!ok) return joinMsg("That GM key isn't right.");
    try { localStorage.setItem('gmKey', key); } catch { /* ignore */ }
    window.__gmKey = key;
    enterTable(playerId, name, $('#join-gm-color').value);
  });
  $('#join-edit').addEventListener('submit', e => {
    e.preventDefault();
    const name = $('#join-name').value.trim();
    if (!name) return;
    local.set('name', name);
    local.set('color', $('#join-color').value);
    joinOverlay.classList.add('hidden');
    send('profile', { name, color: $('#join-color').value });
  });
  $('#join-cancel').addEventListener('click', () => joinOverlay.classList.add('hidden'));
  $('#join-switch').addEventListener('click', () => {
    // Forget who this browser was (and any GM key), then show the list again.
    try { localStorage.removeItem('gmKey'); } catch { /* ignore */ }
    window.__gmKey = null;
    if (playerId) local.set('lastPlayerId', playerId);
    local.set('name', '');
    local.set('playerId', '');
    location.reload();
  });
  $('#me').addEventListener('click', openJoin);

  // ---------- the GM's campaigns and players ----------
  let campaignList = null; // { active, list: [{ id, name }] }
  $('#table-menu').addEventListener('click', openTableMenu);
  function openTableMenu() {
    const { box, close } = openModal('table-menu-box');
    const render = () => {
      box.replaceChildren();
      const head = el('div', 'sp-page-head');
      head.append(el('h2', '', 'Campaigns and players'));
      const x = el('button', 'win-btn sp-close', '×');
      x.type = 'button';
      x.addEventListener('click', close);
      head.append(x);
      box.append(head, el('h3', 'tm-h', 'Campaigns'), el('p', 'hint', 'Opening another one moves the whole table to it. Everyone\'s page reloads and they join again. Your players, library and uploads are shared by every campaign; heroes, maps and the log belong to one.'));
      const list = el('div', 'tm-list');
      for (const c of (campaignList && campaignList.list) || []) {
        const row = el('div', 'tm-row' + (campaignList.active === c.id ? ' active' : ''));
        row.append(el('b', '', c.name), campaignList.active === c.id ? el('span', 'tag', 'open now') : el('span'));
        if (campaignList.active !== c.id) {
          const open = el('button', 'tile small', 'Open');
          open.type = 'button';
          open.addEventListener('click', async () => { if (await askConfirm(`Open "${c.name}"? Everyone at the table moves to it.`)) { send('campaign:load', { id: c.id }); close(); } });
          const del = el('button', 'link danger', 'Delete');
          del.type = 'button';
          del.addEventListener('click', async () => { if (await askConfirm(`Delete "${c.name}"? Its file is kept beside the others with .deleted on the end, so it can be recovered by hand.`)) send('campaign:delete', { id: c.id }); });
          row.append(open, del);
        }
        list.append(row);
      }
      const nf = el('form', 'row');
      const ni = el('input');
      ni.placeholder = 'Name of a new campaign';
      ni.maxLength = 60;
      ni.setAttribute('aria-label', 'New campaign name');
      const nb = el('button', 'tile small', 'Create and open');
      nb.type = 'submit';
      nf.append(ni, nb);
      // A new campaign can start on the 2024 rules, with every book that was read.
      const ne = el('select');
      ne.setAttribute('aria-label', 'Rules for the new campaign');
      for (const [v, t] of [['2014', '2014 rules'], ['2024', '2024 rules']]) { const o = el('option', '', t); o.value = v; ne.append(o); }
      ne.value = rules.edition;
      nf.insertBefore(ne, nb);
      const usable = () => Object.fromEntries(((bookList && bookList.books) || []).filter(b => b.kind !== 'srd52' && bookUsable(b)).map(b => [b.kind, true]));
      nf.addEventListener('submit', async e => { e.preventDefault(); if (await askConfirm(`Create "${ni.value.trim() || 'New campaign'}" and move the table to it?`)) { send('campaign:new', { name: ni.value.trim(), rules: { edition: ne.value, books: ne.value === '2024' ? usable() : {} } }); close(); } });
      box.append(list, nf, ...rulesSection(close));
      box.append(el('h3', 'tm-h', 'Players'), el('p', 'hint', 'Everyone who has made a profile. Removing one frees their name; their heroes stay and can be given to someone else.'));
      const pl = el('div', 'tm-list');
      for (const q of Object.values((state && state.players) || {})) {
        if (me && q.id === me.id) continue;
        const row = el('div', 'tm-row');
        const dot = el('span', 'dot');
        dot.style.background = q.color;
        const rm = el('button', 'link danger', 'Remove');
        rm.type = 'button';
        rm.addEventListener('click', async () => { if (await askConfirm(`Remove ${q.name}? They can make a new profile any time.`)) send('profile:delete', { id: q.id }); });
        row.append(group('', dot, el('b', '', q.name)), rm);
        pl.append(row);
      }
      if (!pl.childElementCount) pl.append(el('p', 'hint', 'No other players yet.'));
      box.append(pl);
    };
    render();
    tableMenuRender = render;
  }
  let tableMenuRender = null;
  // A book is worth switching on when something could be read from it.
  const bookUsable = b => Object.values(b.counts || {}).some(n => n > 0);
  const bookSummary = b => {
    const c = b.counts || {};
    const bits = [['classes', 'classes'], ['subclasses', 'subclasses'], ['species', 'species'], ['backgrounds', 'backgrounds'], ['feats', 'feats'], ['spells', 'spells'], ['monsters', 'creatures'], ['entries', 'rules and notes']]
      .filter(([k]) => c[k]).map(([k, t]) => `${c[k]} ${t}`);
    return bits.length ? bits.join(', ') : 'nothing could be read (the scan is too damaged)';
  };
  let rulesPending = null;
  // The rules section of the Campaigns menu: 2014 or 2024 for this campaign, which books it uses, and reading the books folder.
  function rulesSection(close) {
    const pend = rulesPending || (rulesPending = { edition: rules.edition, books: { ...(rules.books || {}) } });
    const out = [el('h3', 'tm-h', 'Rules for this campaign')];
    const books = (bookList && bookList.books) || [];
    const srd = books.find(b => b.kind === 'srd52');
    out.push(el('p', 'hint', '2014: the SRD 5.1 rules that come with the table. 2024: the SRD 5.2 rules, plus anything in your additions file. Changing this reloads everyone\'s page; heroes keep what they have.'));
    const pick = el('div', 'lu-choices');
    for (const [v, t, d] of [['2014', '2014 rules', 'Classes, spells and monsters from the 2014 SRD'], ['2024', '2024 rules', srd ? 'SRD 5.2, plus your additions' : 'Read the books folder first']]) {
      const b = el('button', 'lu-choice' + (pend.edition === v ? ' on' : ''));
      b.type = 'button';
      b.append(el('b', '', t), el('span', '', d));
      if (v === '2024' && !srd) b.disabled = true;
      b.addEventListener('click', () => { pend.edition = v; tableMenuRender && tableMenuRender(); });
      pick.append(b);
    }
    out.push(pick);
    if (pend.edition === '2024') {
      const list = el('div', 'tm-list');
      for (const b of books) {
        const row = el('label', 'tm-row');
        const cb = el('input');
        cb.type = 'checkbox';
        // The free rules and your own additions are always used in a 2024 campaign.
        const always = b.kind === 'srd52' || b.kind === 'extra';
        cb.checked = always || !!pend.books[b.kind];
        cb.disabled = always || !bookUsable(b);
        cb.addEventListener('change', () => { pend.books[b.kind] = cb.checked; });
        row.append(cb, el('b', '', b.title), el('span', 'hint', bookSummary(b)));
        list.append(row);
      }
      out.push(list);
    }
    const changedRules = pend.edition !== rules.edition || JSON.stringify(Object.keys(pend.books).filter(k => pend.books[k]).sort()) !== JSON.stringify(Object.keys(rules.books || {}).filter(k => rules.books[k]).sort());
    const apply = el('button', 'plaque small', 'Use these rules');
    apply.type = 'button';
    apply.disabled = !changedRules;
    apply.addEventListener('click', async () => {
      if (!await askConfirm(`Play this campaign by the ${pend.edition} rules? Everyone's page reloads.`)) return;
      send('rules:set', { rules: pend });
      rulesPending = null;
      close();
    });
    const readBtn = el('button', 'tile small', bookProgress ? 'Reading…' : 'Read the books folder');
    readBtn.type = 'button';
    readBtn.disabled = !!bookProgress || !!(bookList && bookList.busy);
    readBtn.title = 'Reads the SRD 5.2 PDF and your additions file in the books folder (only new or changed ones).';
    readBtn.addEventListener('click', () => { bookProgress = 'Starting…'; send('books:read'); tableMenuRender && tableMenuRender(); });
    out.push(group('row', apply, readBtn));
    out.push(el('p', 'hint', bookProgress || `Books folder: ${(bookList && bookList.folder) || 'books, next to the table program'}.`));
    return out;
  }

  function renderMe() {
    if (!me) return;
    const btn = $('#me');
    const dot = el('span', 'dot');
    dot.style.background = me.color;
    btn.replaceChildren(dot, document.createTextNode(local.get('name') || me.name), el('span', 'pen', '✎'));
    const badge = $('#role-badge');
    badge.textContent = me.isGM ? 'GM' : asPlayer ? 'Player preview' : 'Player';
    badge.classList.toggle('gm', me.isGM);
  }

  let onlineIds = new Set(); // who is at the table right now
  function renderPresence(online) {
    onlineIds = new Set(online.filter(p => !p.isGM).map(p => p.id));
    const wrap = $('#presence');
    // Everyone else at the table; you are shown on the right.
    wrap.replaceChildren(...online.filter(p => !me || p.id !== me.id).map(p => {
      const chip = el('span', 'chip');
      const dot = el('span', 'dot');
      dot.style.background = p.color;
      chip.append(dot, document.createTextNode(p.name));
      if (p.isGM) chip.append(el('span', 'gm-mark', 'GM'));
      return chip;
    }));
    if (me) {
      const mine = online.find(p => p.id === me.id);
      if (mine) { me.name = mine.name; me.color = mine.color; renderMe(); }
    }
  }

  // ---------- rendering ----------
  function renderAll() {
    if (!state) return;
    $('#campaign-name').textContent = state.name;
    document.title = state.name + ' · LodVTT';
    serverSkew = typeof state.now === 'number' ? state.now - Date.now() : 0;
    renderBoard();
    renderTokens();
    trackAddedWalls();
    renderWalls();
    renderTemplates();
    renderTplPreview();
    renderSight();
    renderMusic();
    if (me && me.isGM) {
      setField('#opt-los', !!state.options.los);
      setField('#opt-los-shared', !!state.options.losShared);
      setField('#opt-encumbrance', !!state.options.encumbrance);
      setField('#opt-share-choices', !!state.options.shareChoices);
    }
    renderInit();
    renderTokenList();
    renderMapSettings();
    renderScenes();
    renderEncounters();
    refreshTokenMenu();
    renderParty(); // hit points live on the tokens
  }

  // ---------- rolling ----------
  // What a roll is, from its label: an attack ("… (attack)"), damage ("… (fire)", "… (damage)") or healing ("… (healing)").
  // Attacks are checked against the targets' AC; damage and healing get Apply buttons in the chat.
  function rollKindOf(expr, label) {
    const l = String(label || '');
    if (/^1d20/i.test(String(expr).replace(/\s+/g, ''))) return /\(attack\)$/i.test(l) ? 'attack' : '';
    const m = l.match(/\(([a-z]+)\)$/i);
    if (!m) return '';
    const w = m[1].toLowerCase();
    return w === 'healing' ? 'heal' : w === 'damage' || DAMAGE_TYPES.includes(w) ? 'damage' : '';
  }
  // A critical hit: every die doubled, the modifiers once ("1d8+3" → "2d8+3").
  const critExpr = expr => String(expr).replace(/\s+/g, '').replace(/(\d+)d(\d+)/gi, (m, n, d) => `${Number(n) * 2}d${d}`);

  // Sends a roll. r: { expr, label, secret?, secretFrom?, kind?, dmg?, dmgLabel?, targets?, crit?, conc?, dc? }.
  // Alt-click rolls a d20 with advantage, Ctrl-click with disadvantage (or pass adv: 'adv' | 'dis').
  function doRoll(r, ev, adv) {
    let expr = String(r.expr).replace(/\s+/g, '');
    let label = r.label || '';
    adv = adv || (ev && ev.altKey ? 'adv' : ev && (ev.ctrlKey || ev.metaKey) ? 'dis' : '');
    const kind = r.kind !== undefined ? r.kind : rollKindOf(r.expr, r.label);
    if (adv && /^1d20/i.test(expr)) {
      expr = expr.replace(/^1d20/i, adv === 'adv' ? '2d20kh1' : '2d20kl1');
      label = `${label} · ${adv === 'adv' ? 'advantage' : 'disadvantage'}`;
    }
    if (r.crit && kind !== 'attack') { expr = critExpr(expr); if (!/critical/i.test(label)) label = `${label} · critical`; }
    const secret = r.secret !== undefined ? r.secret : $(r.secretFrom || '#dice-private').checked;
    const msg = { expr, label: label.slice(0, 60), private: !!secret };
    if (kind) {
      msg.kind = kind;
      const ts = r.targets || [...targets].filter(id => state && state.tokens[id]);
      if (ts.length) msg.targets = ts;
    }
    if (kind === 'attack' && r.dmg) { msg.dmg = r.dmg; msg.dmgLabel = r.dmgLabel || ''; }
    if (r.crit && kind !== 'attack') msg.crit = true;
    if (r.conc) { msg.conc = r.conc; msg.dc = r.dc; }
    send('roll', msg);
  }

  // A button that rolls dice into the log. Secret when the tray's "Secret roll" box is ticked (or forced).
  // extra: more about the roll (kind, the damage that goes with an attack, secretFrom…), see doRoll.
  function rollButton(text, expr, label, secret, extra) {
    const b = el('button', 'rollable', text);
    b.type = 'button';
    b._roll = { expr, label, ...(secret === undefined ? {} : { secret }), ...(extra || {}) };
    const d20 = /^1d20/i.test(String(expr).replace(/\s+/g, ''));
    const kind = b._roll.kind !== undefined ? b._roll.kind : rollKindOf(expr, label);
    b.title = `Roll ${expr}` + (d20 ? '\nAlt-click: advantage · Ctrl-click: disadvantage · right-click for more' : kind === 'damage' ? '\nRight-click: roll it as a critical hit' : '');
    b.addEventListener('click', e => {
      e.stopPropagation();
      doRoll(b._roll, e);
    });
    return b;
  }
  // An attack button that knows its damage, so the chat can offer "Roll damage" (doubled on a natural 20).
  function withDamage(btn, dmg, dmgLabel) {
    if (btn && btn._roll && dmg) { btn._roll.dmg = String(dmg).replace(/\s+/g, ''); btn._roll.dmgLabel = dmgLabel; }
    return btn;
  }

  // Turns dice ("8d6", "1d10 + 4") and "+5 to hit" inside plain text into roll buttons.
  // The first damage after an attack is that attack's damage.
  function diceText(text, labelFor, secret) {
    const frag = document.createDocumentFragment();
    const rx = /([+-]\d+) to hit|(Attack Roll:\s*)([+-]\d+)|\b(\d+d\d+(?:\s*[+-]\s*\d+)?)\b/g;
    let last = 0;
    let mm;
    let atk = null;
    while ((mm = rx.exec(text))) {
      frag.append(text.slice(last, mm.index));
      if (mm[1]) { atk = rollButton(mm[0], `1d20${mm[1]}`, labelFor('attack'), secret); frag.append(atk); }
      else if (mm[3]) { atk = rollButton(mm[3], `1d20${mm[3]}`, labelFor('attack'), secret); frag.append(mm[2], atk); }
      else {
        frag.append(rollButton(mm[4], mm[4], labelFor('damage'), secret));
        if (atk && !atk._roll.dmg) withDamage(atk, mm[4], labelFor('damage'));
        atk = null;
      }
      last = rx.lastIndex;
    }
    frag.append(text.slice(last));
    return frag;
  }

  // Right-click a roll button: advantage, disadvantage, a critical hit's damage, and secret or not.
  const rollMenu = el('div', 'roll-menu card');
  rollMenu.hidden = true;
  document.body.append(rollMenu);
  document.addEventListener('contextmenu', e => {
    const b = e.target.closest && e.target.closest('.rollable');
    if (!b || !b._roll || b.disabled) return;
    e.preventDefault();
    e.stopPropagation();
    const r = b._roll;
    const d20 = /^1d20/i.test(String(r.expr).replace(/\s+/g, ''));
    const secretBox = el('label', 'check');
    const sec = el('input');
    sec.type = 'checkbox';
    sec.checked = r.secret !== undefined ? r.secret : $(r.secretFrom || '#dice-private').checked;
    secretBox.append(sec, ' Secret (only you and the GM)');
    const go = (adv, crit) => { rollMenu.hidden = true; doRoll({ ...r, secret: sec.checked, ...(crit ? { crit: true } : {}) }, null, adv); };
    const opt = (txt, fn) => { const o = el('button', 'roll-opt', txt); o.type = 'button'; o.addEventListener('click', fn); return o; };
    rollMenu.replaceChildren(el('div', 'sec-label', r.label || r.expr));
    const kind = r.kind !== undefined ? r.kind : rollKindOf(r.expr, r.label);
    if (d20) rollMenu.append(opt('Roll', () => go('')), opt('With advantage', () => go('adv')), opt('With disadvantage', () => go('dis')));
    else rollMenu.append(opt('Roll', () => go('')), ...(kind === 'damage' ? [opt('Critical hit (double the dice)', () => go('', true))] : []));
    rollMenu.append(secretBox);
    rollMenu.hidden = false;
    const w = rollMenu.offsetWidth, h = rollMenu.offsetHeight;
    rollMenu.style.left = clamp(e.clientX, 8, window.innerWidth - w - 8) + 'px';
    rollMenu.style.top = clamp(e.clientY, 8, window.innerHeight - h - 8) + 'px';
  }, true);
  document.addEventListener('pointerdown', e => { if (!rollMenu.hidden && !rollMenu.contains(e.target)) rollMenu.hidden = true; });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !rollMenu.hidden) { rollMenu.hidden = true; e.stopPropagation(); } }, true);

  // A map with no picture and nobody on it says what to do next, in place of a blank grid.
  function renderMapEmpty() {
    const box = $('#map-empty');
    const empty = !!(state && me && !state.map.image && !Object.keys(state.tokens).length);
    box.hidden = !empty;
    const role = me && me.isGM ? 'gm' : 'player';
    if (!empty || box.dataset.role === role) return;
    box.dataset.role = role;
    const card = el('div', 'card map-empty-card');
    if (role === 'gm') {
      card.append(el('h3', '', 'An empty map'), el('p', '', 'Give it a picture, or play on the plain grid. Heroes come from the Party tab and monsters from the Codex.'));
      const row = el('div', 'row');
      const up = el('button', 'plaque small', 'Upload a map…');
      up.addEventListener('click', () => $('#map-file').click());
      const party = el('button', 'tile', 'Party');
      party.addEventListener('click', () => { showTab('party'); setSidebar(true); });
      const codex = el('button', 'tile', 'Codex');
      codex.addEventListener('click', () => openCodex());
      for (const b of [up, party, codex]) b.type = 'button';
      row.append(up, party, codex);
      card.append(row);
    } else {
      card.append(el('h3', '', 'The GM is setting the scene'), el('p', '', 'The map appears here, and your hero on it, once the GM is ready. Meanwhile your sheet is in the Party tab (or press C).'));
    }
    box.replaceChildren(card);
  }
  $('#map-empty').addEventListener('pointerdown', e => { if (e.target.closest('.map-empty-card')) e.stopPropagation(); });

  function renderBoard() {
    renderMapEmpty();
    const m = state.map;
    board.style.width = m.width + 'px';
    board.style.height = m.height + 'px';
    if (m.image) {
      if (mapImg.getAttribute('src') !== m.image) mapImg.src = m.image;
      mapImg.hidden = false;
    } else {
      mapImg.removeAttribute('src');
      mapImg.hidden = true;
    }
    board.classList.toggle('no-image', !m.image);
    grid.hidden = !m.showGrid;
    const gc = m.gridColor === 'light' ? 'rgba(255,248,230,.55)' : 'rgba(43,33,23,.32)';
    // --gl keeps the lines about one screen pixel wide at any zoom (set in applyView).
    grid.style.backgroundImage = `linear-gradient(to right, ${gc} var(--gl), transparent var(--gl)), linear-gradient(to bottom, ${gc} var(--gl), transparent var(--gl))`;
    grid.style.backgroundSize = `${m.gridSize}px ${m.gridSize}px`;
    grid.style.backgroundPosition = `${m.offsetX}px ${m.offsetY}px`;
    // A new map (or new size) starts fitted again.
    const mapKey = `${state.scene ? state.scene.id : ''}|${m.image}|${m.width}|${m.height}`;
    if (mapKey !== lastMapKey) { lastMapKey = mapKey; fitted = false; viewTouched = false; }
    if (!fitted || !viewTouched) fitted = fitView();
    renderFog();
  }
  let lastMapKey = '';

  // ---------- fog of war ----------
  // Grid cells: must match tokenCell() in server.js.
  function gridOrigin() {
    const g = state.map.gridSize;
    return { g, ox: ((state.map.offsetX % g) + g) % g, oy: ((state.map.offsetY % g) + g) % g };
  }
  function cellAt(x, y) {
    const { g, ox, oy } = gridOrigin();
    return { cx: Math.floor((x - ox) / g), cy: Math.floor((y - oy) / g) };
  }

  let fogKey = '';
  function renderFog() {
    const canvas = $('#fog');
    const isGM = !!(me && me.isGM);
    $('#fog-tool-group').hidden = !(isGM && fog.enabled);
    if (!fog.enabled && fogTool()) setTool('select');
    if (isGM) setField('#fog-enabled', fog.enabled);
    if (isGM && state) renderFoldStates();
    if (!state || !fog.enabled) { canvas.hidden = true; fogKey = ''; return; }

    const { g, ox, oy } = gridOrigin();
    const m = state.map;
    const pad = 2; // reach past the map edge so the soft edge stays dark
    const cols = Math.ceil((m.width - ox) / g) + pad * 2 + 1;
    const rows = Math.ceil((m.height - oy) / g) + pad * 2 + 1;
    const last = fog.shapes[fog.shapes.length - 1];
    const key = [g, ox, oy, cols, rows, isGM, fog.revealed.size, [...fog.revealed].join(';'), fog.shapes.length, JSON.stringify(last || '')].join('|');
    canvas.hidden = false;
    if (key === fogKey) return;
    fogKey = key;

    const R = 16; // canvas pixels per square; CSS scales it up and the blur softens the edges
    canvas.width = cols * R;
    canvas.height = rows * R;
    Object.assign(canvas.style, {
      left: ox - pad * g + 'px', top: oy - pad * g + 'px',
      width: cols * g + 'px', height: rows * g + 'px',
      filter: `blur(${Math.round(g * 0.14)}px)`,
      opacity: isGM ? 0.55 : 1, // the GM sees through it as a veil
    });
    const ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = isGM ? '#1a120c' : '#1d140d';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (const k of fog.revealed) {
      const [x, y] = k.split(',').map(Number);
      ctx.clearRect((x + pad) * R, (y + pad) * R, R, R);
    }
    // Painted shapes, in order, in map pixels: must match isRevealedAt() in server.js.
    const k = R / g;
    ctx.setTransform(k, 0, 0, k, -(ox - pad * g) * k, -(oy - pad * g) * k);
    for (const s of fog.shapes) {
      ctx.globalCompositeOperation = s.op === 'reveal' ? 'destination-out' : 'source-over';
      ctx.fillStyle = ctx.strokeStyle = '#1d140d';
      if (s.kind === 'rect') ctx.fillRect(s.x0, s.y0, s.x1 - s.x0, s.y1 - s.y0);
      else if (s.kind === 'circle') { ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2); ctx.fill(); }
      else if (s.kind === 'line' && s.pts.length) {
        ctx.lineWidth = s.w;
        ctx.lineCap = ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(s.pts[0][0], s.pts[0][1]);
        for (const p of s.pts.slice(1)) ctx.lineTo(p[0], p[1]);
        if (s.pts.length === 1) ctx.lineTo(s.pts[0][0] + 0.01, s.pts[0][1]);
        ctx.stroke();
      } else if (s.kind === 'poly' && s.pts.length > 2) {
        // What a hero saw while exploring.
        ctx.beginPath();
        ctx.moveTo(s.pts[0][0], s.pts[0][1]);
        for (const p of s.pts.slice(1)) ctx.lineTo(p[0], p[1]);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  // ---------- line of sight (players) ----------
  // What your heroes can see right now; the rest of the map is dimmed. The server hides tokens out of sight.
  const sightCanvas = $('#sight');
  let sightKey = '';
  const blockingWalls = () => (state.walls || []).filter(w => !(w.door && w.open));
  function tokenCenterOf(t) { const h = (t.size * state.map.gridSize) / 2; return { x: t.x + h, y: t.y + h }; }
  function sightViewers() {
    if (!me) return [];
    const shared = state.options && state.options.losShared;
    return Object.values(state.tokens).filter(t => !t.hidden && t.owner && (shared || t.owner === me.id)).map(t => ({ ...tokenCenterOf(t), dv: ((t.dv || 0) * state.map.gridSize) / 5, clear: ((t.clear || 0) * state.map.gridSize) / 5 }));
  }
  const lightingOn = () => !!(state && state.lighting && state.lighting.enabled);
  // Every light that shines: the ones on the map and the ones carried by creatures you can see (radii in pixels).
  function shiningLights() {
    const k = state.map.gridSize / 5;
    const out = (state.lights || []).map(l => l.kind === 'darkness'
      ? { x: l.x, y: l.y, bright: l.dim * k, dim: l.dim * k, dark: true }
      : { x: l.x, y: l.y, bright: l.bright * k, dim: l.dim * k });
    for (const t of Object.values(state.tokens)) {
      if (!t.light || t.hidden || t.lightOff) continue;
      const c = tokenCenterOf(t);
      out.push(t.light.kind === 'darkness'
        ? { x: c.x, y: c.y, bright: t.light.dim * k, dim: t.light.dim * k, dark: true }
        : { x: c.x, y: c.y, bright: t.light.bright * k, dim: t.light.dim * k });
    }
    return out;
  }
  // How lit a point is: 2 bright, 1 dim, 0 darkness, 'magic' inside magical darkness. Light stops at walls and closed doors.
  function wallBetween(ax, ay, bx, by) {
    for (const w of blockingWalls()) {
      const d = (bx - ax) * (w.y1 - w.y0) - (by - ay) * (w.x1 - w.x0);
      if (Math.abs(d) < 1e-9) continue;
      const t = ((w.x0 - ax) * (w.y1 - w.y0) - (w.y0 - ay) * (w.x1 - w.x0)) / d;
      const u = ((w.x0 - ax) * (by - ay) - (w.y0 - ay) * (bx - ax)) / d;
      if (t > 1e-6 && t < 1 - 1e-6 && u >= -1e-6 && u <= 1 + 1e-6) return true;
    }
    return false;
  }
  function lightLevelAt(x, y) {
    const lights = shiningLights();
    if (lights.some(L => L.dark && Math.hypot(x - L.x, y - L.y) <= L.dim && !wallBetween(L.x, L.y, x, y))) return 'magic';
    let lvl = { bright: 2, dim: 1 }[state.lighting.ambient] || 0;
    for (const L of lights) {
      if (L.dark || lvl === 2) continue;
      const d = Math.hypot(x - L.x, y - L.y);
      const here = d <= L.bright ? 2 : d <= L.dim ? 1 : 0;
      if (here > lvl && !wallBetween(L.x, L.y, x, y)) lvl = here;
    }
    return lvl;
  }
  // The light a creature stands in, and what it means at the table.
  const LIGHT_HERE = {
    2: ['bright', 'Bright light', 'Seen normally.'],
    1: ['dim', 'Dim light', 'Lightly obscured: disadvantage on Wisdom (Perception) checks that rely on sight to spot it. It can try to hide.'],
    0: ['dark', 'Darkness', "Heavily obscured to anyone without darkvision: they can't see it, so their attacks against it have disadvantage and its attacks against them have advantage. It can hide."],
    magic: ['magic', 'Magical darkness', "Even darkvision can't see it; only blindsight, truesight or Devil's Sight can. Anyone inside is effectively blinded."],
  };

  // The visibility polygon from point p: cast rays at every wall end (and just either side of it).
  function visibilityPolygon(p, segs) {
    const angles = [];
    for (const s of segs) for (const [x, y] of [[s.x0, s.y0], [s.x1, s.y1]]) {
      const a = Math.atan2(y - p.y, x - p.x);
      angles.push(a - 0.0001, a, a + 0.0001);
    }
    const pts = [];
    for (const a of angles) {
      const dx = Math.cos(a), dy = Math.sin(a);
      let best = Infinity;
      for (const s of segs) {
        const sx = s.x1 - s.x0, sy = s.y1 - s.y0;
        const den = dx * sy - dy * sx;
        if (Math.abs(den) < 1e-12) continue;
        const t = ((s.x0 - p.x) * sy - (s.y0 - p.y) * sx) / den;
        const u = ((s.x0 - p.x) * dy - (s.y0 - p.y) * dx) / den;
        if (t > 0 && u >= 0 && u <= 1 && t < best) best = t;
      }
      if (best < Infinity) pts.push({ a, x: p.x + dx * best, y: p.y + dy * best });
    }
    pts.sort((m, n) => m.a - n.a);
    return pts;
  }
  function renderSight() {
    const lit = lightingOn();
    const on = !!(state && state.options && (state.options.los || lit) && me && !me.isGM);
    if (!on) { sightCanvas.hidden = true; sightKey = ''; return; }
    const m = state.map;
    const viewers = sightViewers();
    const walls = blockingWalls();
    const lights = lit ? shiningLights() : [];
    const key = JSON.stringify([m.width, m.height, viewers, walls.map(w => [w.x0, w.y0, w.x1, w.y1]), lit ? [state.lighting.ambient, lights] : 0]);
    sightCanvas.hidden = false;
    if (key === sightKey) return;
    sightKey = key;
    const pad = 200;
    const border = [[-pad, -pad, m.width + pad, -pad], [m.width + pad, -pad, m.width + pad, m.height + pad],
      [m.width + pad, m.height + pad, -pad, m.height + pad], [-pad, m.height + pad, -pad, -pad]]
      .map(([x0, y0, x1, y1]) => ({ x0, y0, x1, y1 }));
    const segs = walls.concat(border);
    const k = Math.min(1, 1600 / Math.max(m.width, m.height));
    sightCanvas.width = Math.ceil(m.width * k);
    sightCanvas.height = Math.ceil(m.height * k);
    Object.assign(sightCanvas.style, { left: 0, top: 0, width: m.width + 'px', height: m.height + 'px' });
    const ctx = sightCanvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, sightCanvas.width, sightCanvas.height);
    ctx.fillStyle = 'rgba(14, 10, 7, 0.82)';
    ctx.fillRect(0, 0, sightCanvas.width, sightCanvas.height);
    const trace = (c, poly) => { c.beginPath(); c.moveTo(poly[0].x, poly[0].y); for (const q of poly.slice(1)) c.lineTo(q.x, q.y); c.closePath(); };
    if (!lit) {
      ctx.setTransform(k, 0, 0, k, 0, 0);
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = '#000';
      for (const v of viewers) {
        const poly = visibilityPolygon(v, segs);
        if (poly.length < 3) continue;
        trace(ctx, poly);
        ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      return;
    }
    // Lighting: what a viewer sees is what is lit (ambient light, the lights that reach it past the walls, its
    // darkvision) AND in its line of sight. Bright light clears the dark fully, dim light leaves some of it.
    // Darkvision adds one step within its range (darkness looks dim, dim looks bright), but not in magical darkness;
    // blindsight, truesight and Devil's Sight see everything within theirs, magical darkness included.
    const mask = document.createElement('canvas');
    mask.width = sightCanvas.width; mask.height = sightCanvas.height;
    const mctx = mask.getContext('2d');
    const tmp = document.createElement('canvas');
    tmp.width = mask.width; tmp.height = mask.height;
    const tctx = tmp.getContext('2d');
    const amb = state.lighting.ambient;
    const lightPolys = lights.map(L => ({ L, poly: visibilityPolygon(L, segs) })); // the same for every viewer
    const shining = lightPolys.filter(x => !x.L.dark), darkZones = lightPolys.filter(x => x.L.dark);
    // Each sphere of magical darkness, as the walls shape it, is also a blind: darkvision can't see through it.
    const ray = (p, a) => {
      const dx = Math.cos(a), dy = Math.sin(a);
      let best = Infinity;
      for (const s of segs) {
        const sx = s.x1 - s.x0, sy = s.y1 - s.y0, den = dx * sy - dy * sx;
        if (Math.abs(den) < 1e-12) continue;
        const t = ((s.x0 - p.x) * sy - (s.y0 - p.y) * sx) / den, u = ((s.x0 - p.x) * dy - (s.y0 - p.y) * dx) / den;
        if (t > 0 && u >= 0 && u <= 1 && t < best) best = t;
      }
      return best;
    };
    const blinds = darkZones.map(({ L }) => {
      const pts = [];
      for (let i = 0; i < 32; i++) { const a = (i / 32) * Math.PI * 2, r = Math.min(L.dim, ray(L, a) - 0.5); pts.push({ x: L.x + Math.cos(a) * r, y: L.y + Math.sin(a) * r }); }
      return { L, segs: pts.map((p, i) => { const q = pts[(i + 1) % pts.length]; return { x0: p.x, y0: p.y, x1: q.x, y1: q.y }; }) };
    });
    const disc = (c, x, y, r, alpha) => { c.fillStyle = `rgba(0,0,0,${alpha})`; c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill(); };
    for (const v of viewers) {
      tctx.setTransform(1, 0, 0, 1, 0, 0);
      tctx.globalCompositeOperation = 'source-over';
      tctx.clearRect(0, 0, tmp.width, tmp.height);
      tctx.setTransform(k, 0, 0, k, 0, 0);
      if (amb === 'bright' || amb === 'dim') { tctx.fillStyle = `rgba(0,0,0,${amb === 'bright' ? 1 : 0.6})`; tctx.fillRect(0, 0, m.width, m.height); }
      for (const { L, poly } of shining) {
        if (poly.length < 3) continue;
        tctx.save();
        trace(tctx, poly);
        tctx.clip();
        disc(tctx, L.x, L.y, L.dim, 0.6);
        disc(tctx, L.x, L.y, L.bright, 1);
        tctx.restore();
      }
      if (v.dv > 0) { tctx.globalCompositeOperation = 'lighter'; disc(tctx, v.x, v.y, v.dv, 0.6); tctx.globalCompositeOperation = 'source-over'; }
      // Magical darkness: nothing in it is lit, not even by darkvision.
      tctx.globalCompositeOperation = 'destination-out';
      for (const { L, poly } of darkZones) {
        if (poly.length < 3) continue;
        tctx.save();
        trace(tctx, poly);
        tctx.clip();
        disc(tctx, L.x, L.y, L.dim, 1);
        tctx.restore();
      }
      tctx.globalCompositeOperation = 'source-over';
      if (v.clear > 0) disc(tctx, v.x, v.y, v.clear, 1);
      const blind = blinds.filter(b => !(v.clear > 0 && Math.hypot(b.L.x - v.x, b.L.y - v.y) <= v.clear + b.L.dim)).flatMap(b => b.segs);
      const sees = visibilityPolygon(v, blind.length ? segs.concat(blind) : segs);
      if (sees.length >= 3) {
        tctx.globalCompositeOperation = 'destination-in';
        tctx.fillStyle = '#000';
        trace(tctx, sees);
        tctx.fill();
      } else { tctx.globalCompositeOperation = 'destination-in'; tctx.fillStyle = 'rgba(0,0,0,0)'; tctx.fillRect(0, 0, m.width, m.height); }
      mctx.drawImage(tmp, 0, 0);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'destination-out';
    ctx.drawImage(mask, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
  }

  // ---------- walls and doors ----------
  const wallsSvg = $('#walls');
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const svgEl = (tag, attrs) => { const n = document.createElementNS(SVG_NS, tag); for (const [k, v] of Object.entries(attrs || {})) n.setAttribute(k, v); return n; };
  let wallDraft = null; // { pts: [{x,y}], hover: {x,y} } while the GM draws
  function renderWalls() {
    if (!state) return;
    const isGM = !!(me && me.isGM);
    const walls = state.walls || [];
    const w = Math.max(3, state.map.gridSize / 14);
    const out = [];
    for (const wl of walls) {
      // Players only see doors (so they know where one is); the GM sees everything.
      if (!isGM && !wl.door) continue;
      const cls = 'wall' + (wl.door ? ' door' : '') + (wl.open ? ' open' : '') + (wl.locked ? ' locked' : '');
      const g = svgEl('g', { class: cls, 'data-id': wl.id });
      if (isGM || wl.door) g.append(svgEl('line', { class: 'hit', x1: wl.x0, y1: wl.y0, x2: wl.x1, y2: wl.y1, 'stroke-width': Math.max(14, w * 4) }));
      g.append(svgEl('line', { class: 'line', x1: wl.x0, y1: wl.y0, x2: wl.x1, y2: wl.y1, 'stroke-width': wl.door ? w * 1.6 : w }));
      if (wl.door && wl.locked) {
        const lock = svgEl('text', { class: 'lock', x: (wl.x0 + wl.x1) / 2, y: (wl.y0 + wl.y1) / 2, 'font-size': Math.max(14, state.map.gridSize * 0.32), 'text-anchor': 'middle', 'dominant-baseline': 'central' });
        lock.textContent = '🔒';
        g.append(lock);
      }
      if (isGM) for (const [x, y] of [[wl.x0, wl.y0], [wl.x1, wl.y1]]) g.append(svgEl('circle', { class: 'end', cx: x, cy: y, r: w * 0.9 }));
      out.push(g);
    }
    // In the wall tools the GM can grab a corner and drag it (every wall that meets there moves with it).
    if (isGM && (tool === 'wall' || tool === 'door')) {
      const seen = new Set();
      for (const wl of walls) for (const [x, y] of [[wl.x0, wl.y0], [wl.x1, wl.y1]]) {
        const key = x + ',' + y;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(svgEl('circle', { class: 'grab', cx: x, cy: y, r: Math.max(w * 1.8, 7), 'data-x': x, 'data-y': y }));
      }
    }
    // Auto-detected walls waiting for the GM's OK.
    if (isGM && detectDraft) for (const s of detectDraft) out.push(svgEl('line', { class: 'detect-draft', x1: s[0], y1: s[1], x2: s[2], y2: s[3], 'stroke-width': w }));
    // Your own hero's light and darkvision, as rings around it.
    if (!isGM && me && lightingOn()) {
      const k = state.map.gridSize / 5;
      for (const t of Object.values(state.tokens)) {
        if (t.owner !== me.id || t.hidden) continue;
        const c = tokenCenterOf(t);
        if (t.light && !t.lightOff) {
          if (t.light.kind === 'darkness') out.push(svgEl('circle', { class: 'self-ring darkness', cx: c.x, cy: c.y, r: t.light.dim * k }));
          else out.push(svgEl('circle', { class: 'self-ring dim', cx: c.x, cy: c.y, r: t.light.dim * k }), svgEl('circle', { class: 'self-ring bright', cx: c.x, cy: c.y, r: t.light.bright * k }));
        }
        if (t.dv > 0) out.push(svgEl('circle', { class: 'self-ring dv', cx: c.x, cy: c.y, r: t.dv * k }));
        if (t.clear > 0) out.push(svgEl('circle', { class: 'self-ring clear', cx: c.x, cy: c.y, r: t.clear * k }));
      }
    }
    // The GM sees every placed light with its bright and dim rings (right-click one with the Place lights tool to remove it).
    if (isGM) {
      const k = state.map.gridSize / 5;
      for (const L of state.lights || []) {
        const g = svgEl('g', { class: 'light-mark' + (L.kind === 'darkness' ? ' darkness' : ''), 'data-light': L.id });
        g.append(svgEl('circle', { class: 'dim', cx: L.x, cy: L.y, r: L.dim * k }), svgEl('circle', { class: 'bright', cx: L.x, cy: L.y, r: (L.kind === 'darkness' ? 0 : L.bright) * k }),
          svgEl('circle', { class: 'core', cx: L.x, cy: L.y, r: Math.max(5, state.map.gridSize * 0.12) }), svgEl('circle', { class: 'hit', cx: L.x, cy: L.y, r: Math.max(14, state.map.gridSize * 0.3) }));
        const tip = svgEl('title', {}); tip.textContent = L.kind === 'darkness' ? `${L.name} (${L.dim} ft radius)` : `${L.name} (${L.bright}/${L.dim} ft)`; g.append(tip);
        out.push(g);
      }
    }
    wallsSvg.classList.toggle('lighting', isGM && tool === 'light');
    if (wallDraft && wallDraft.pts.length) {
      const pts = [...wallDraft.pts, wallDraft.hover || wallDraft.pts[wallDraft.pts.length - 1]];
      out.push(svgEl('polyline', { class: 'wall-draft' + (tool === 'door' ? ' door' : ''), points: pts.map(p => `${p.x},${p.y}`).join(' '), 'stroke-width': w }));
      for (const p of wallDraft.pts) out.push(svgEl('circle', { class: 'draft-end', cx: p.x, cy: p.y, r: w * 1.2 }));
    }
    wallsSvg.replaceChildren(...out);
    wallsSvg.classList.toggle('editing', isGM && (tool === 'wall' || tool === 'door'));
    wallsSvg.classList.toggle('gm', isGM);
    if (isGM) $('#walls-count').textContent = walls.length ? `${walls.length} wall${walls.length === 1 ? '' : 's'}` : '';
  }
  // Walls snap to grid corners and the middle of square edges; hold Alt to place freely.
  // Existing wall ends pull a new point onto them (so corners join); Shift keeps a line horizontal, vertical or 45 degrees.
  function wallPoint(e) {
    const p = toMap(e.clientX, e.clientY);
    const m = state.map, step = m.gridSize / 2;
    let out;
    const near = (e.altKey ? 8 : m.gridSize * 0.3) / (e.altKey ? view.scale : 1);
    let best = null, bd = near;
    for (const wl of state.walls || []) for (const [x, y] of [[wl.x0, wl.y0], [wl.x1, wl.y1]]) {
      const d = Math.hypot(x - p.x, y - p.y);
      if (d < bd) { bd = d; best = { x, y }; }
    }
    if (best) out = best;
    else if (e.altKey) out = { x: Math.round(p.x), y: Math.round(p.y) };
    else {
      const ox = ((m.offsetX % m.gridSize) + m.gridSize) % m.gridSize, oy = ((m.offsetY % m.gridSize) + m.gridSize) % m.gridSize;
      out = { x: ox + Math.round((p.x - ox) / step) * step, y: oy + Math.round((p.y - oy) / step) * step };
    }
    if (e.shiftKey && wallDraft && wallDraft.pts.length) {
      const a = wallDraft.pts[wallDraft.pts.length - 1], dx = out.x - a.x, dy = out.y - a.y;
      const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4), len = Math.hypot(dx, dy);
      out = { x: Math.round(a.x + Math.cos(ang) * len), y: Math.round(a.y + Math.sin(ang) * len) };
    }
    return out;
  }
  // ---- undo, corner dragging and detecting walls from the picture (GM) ----
  let wallUndo = [];       // batches of wall ids the GM added, newest last
  let pendingAdd = null;   // ids that existed when an add was sent
  let detectDraft = null;  // [[x0,y0,x1,y1]...] auto-detected, not yet added
  const addWalls = (segs, door) => {
    pendingAdd = new Set((state.walls || []).map(w => w.id));
    for (let i = 0; i < segs.length; i += 150) send('wall:add', { segments: segs.slice(i, i + 150), door: !!door });
  };
  let undoTimer = null;
  function trackAddedWalls() { // called with each new state: whatever is new since the last add is one undo step
    if (!pendingAdd) return;
    const known = pendingAdd;
    if (!(state.walls || []).some(w => !known.has(w.id))) return;
    clearTimeout(undoTimer); // big adds arrive in several pieces: close the step when they stop coming
    undoTimer = setTimeout(() => {
      const fresh = (state.walls || []).filter(w => !known.has(w.id)).map(w => w.id);
      if (pendingAdd === known) pendingAdd = null;
      if (fresh.length) { wallUndo.push(fresh); if (wallUndo.length > 30) wallUndo.shift(); }
    }, 700);
  }
  function undoWalls() {
    const ids = wallUndo.pop();
    if (!ids) { toast('Nothing to undo.', true); return; }
    send('wall:delete', { ids });
    toast(`Removed the last ${ids.length} wall${ids.length === 1 ? '' : 's'}.`, true);
  }
  let cornerDrag = null;
  wallsSvg.addEventListener('pointerdown', e => {
    const gr = e.target.closest && e.target.closest('circle.grab');
    if (!gr || !me || !me.isGM || e.button !== 0 || !(tool === 'wall' || tool === 'door') || wallDraft) return;
    e.stopPropagation(); e.preventDefault();
    const x = Number(gr.dataset.x), y = Number(gr.dataset.y);
    const ends = [];
    for (const w of state.walls) { if (w.x0 === x && w.y0 === y) ends.push([w, 0]); if (w.x1 === x && w.y1 === y) ends.push([w, 1]); }
    cornerDrag = { ends, x, y, orig: ends.map(([w]) => ({ id: w.id, x0: w.x0, y0: w.y0, x1: w.x1, y1: w.y1 })), moved: false };
    wallsSvg.setPointerCapture(e.pointerId);
  }, true);
  wallsSvg.addEventListener('pointermove', e => {
    if (!cornerDrag) return;
    const p = wallPoint(e);
    if (p.x === cornerDrag.x && p.y === cornerDrag.y) return;
    cornerDrag.moved = true; cornerDrag.x = p.x; cornerDrag.y = p.y;
    for (const [w, end] of cornerDrag.ends) { if (end) { w.x1 = p.x; w.y1 = p.y; } else { w.x0 = p.x; w.y0 = p.y; } }
    renderWalls();
  });
  const endCorner = e => {
    if (!cornerDrag) return;
    const d = cornerDrag; cornerDrag = null;
    if (!d.moved) return;
    const items = d.ends.map(([w]) => ({ id: w.id, x0: w.x0, y0: w.y0, x1: w.x1, y1: w.y1 })).filter(it => it.x0 !== it.x1 || it.y0 !== it.y1);
    send('wall:update', { items });
  };
  wallsSvg.addEventListener('pointerup', endCorner);
  wallsSvg.addEventListener('pointercancel', endCorner);

  // Detect walls from the map picture: squares that are dark (or light) enough count as solid rock, and a wall runs
  // along every edge where solid meets open floor. It works best on maps with a plain dark or light background.
  async function detectWalls() {
    const m = state.map;
    if (!m.image) { toast('Add a map picture first.', true); return; }
    const img = new Image();
    img.src = m.image;
    try { await img.decode(); } catch { toast('Could not read the map picture.', true); return; }
    const h = m.gridSize / 2;
    const ox = ((m.offsetX % h) + h) % h, oy = ((m.offsetY % h) + h) % h;
    const cols = Math.ceil((m.width - ox) / h), rows = Math.ceil((m.height - oy) / h);
    const cv = document.createElement('canvas');
    cv.width = cols; cv.height = rows;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    cx.imageSmoothingEnabled = true; cx.imageSmoothingQuality = 'high';
    cx.drawImage(img, ox * img.naturalWidth / m.width, oy * img.naturalHeight / m.height, (cols * h) * img.naturalWidth / m.width, (rows * h) * img.naturalHeight / m.height, 0, 0, cols, rows);
    const px = cx.getImageData(0, 0, cols, rows).data;
    const lum = new Float32Array(cols * rows);
    for (let i = 0; i < lum.length; i++) lum[i] = 0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2];
    let thr = Number($('#detect-thr').value);
    if (!thr) { // Otsu: the split that best separates dark from light
      const hist = new Array(256).fill(0); for (const v of lum) hist[Math.min(255, v | 0)]++;
      let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
      let wB = 0, sB = 0, mx = 0; thr = 128;
      for (let t = 0; t < 256; t++) { wB += hist[t]; if (!wB) continue; const wF = lum.length - wB; if (!wF) break; sB += t * hist[t]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) ** 2; if (v > mx) { mx = v; thr = t; } }
    }
    const solidDark = $('#detect-solid').value === 'dark';
    const solid = new Uint8Array(cols * rows);
    for (let i = 0; i < solid.length; i++) solid[i] = (solidDark ? lum[i] < thr : lum[i] >= thr) ? 1 : 0;
    // drop specks: solid blobs smaller than 6 squares are furniture and texture, not rock
    const seen = new Uint8Array(cols * rows);
    for (let s = 0; s < solid.length; s++) {
      if (!solid[s] || seen[s]) continue;
      const stack = [s], comp = []; seen[s] = 1;
      while (stack.length) {
        const i = stack.pop(); comp.push(i);
        const x = i % cols, y = (i / cols) | 0;
        for (const j of [x > 0 ? i - 1 : -1, x < cols - 1 ? i + 1 : -1, y > 0 ? i - cols : -1, y < rows - 1 ? i + cols : -1]) if (j >= 0 && solid[j] && !seen[j]) { seen[j] = 1; stack.push(j); }
      }
      if (comp.length < 6) for (const i of comp) solid[i] = 0;
    }
    const at = (x, y) => (x < 0 || y < 0 || x >= cols || y >= rows ? 0 : solid[y * cols + x]);
    const segs = [];
    for (let y = 0; y <= rows; y++) { // horizontal runs
      let start = -1;
      for (let x = 0; x <= cols; x++) {
        const edge = x < cols && at(x, y - 1) !== at(x, y) && y > 0 && y < rows;
        if (edge && start < 0) start = x;
        if (!edge && start >= 0) { segs.push([ox + start * h, oy + y * h, ox + x * h, oy + y * h]); start = -1; }
      }
    }
    for (let x = 0; x <= cols; x++) { // vertical runs
      let start = -1;
      for (let y = 0; y <= rows; y++) {
        const edge = y < rows && at(x - 1, y) !== at(x, y) && x > 0 && x < cols;
        if (edge && start < 0) start = y;
        if (!edge && start >= 0) { segs.push([ox + x * h, oy + start * h, ox + x * h, oy + y * h]); start = -1; }
      }
    }
    detectDraft = segs.map(s => s.map(Math.round));
    $('#detect-msg').textContent = detectDraft.length ? `Found ${detectDraft.length} wall pieces (threshold ${Math.round(thr)}). Look at them on the map, then add or cancel.` : 'Nothing found. Try the other setting (dark or light) or a different threshold.';
    $('#detect-add').hidden = $('#detect-cancel').hidden = !detectDraft.length;
    renderWalls();
  }
  $('#detect-run').addEventListener('click', detectWalls);
  $('#detect-add').addEventListener('click', () => {
    if (!detectDraft || !detectDraft.length) return;
    if ((state.walls || []).length + detectDraft.length > 3000) { toast('That would go past 3000 walls on this map.'); return; }
    addWalls(detectDraft, false);
    toast(`Added ${detectDraft.length} walls. Ctrl+Z in a wall tool undoes it.`, true);
    detectDraft = null; $('#detect-add').hidden = $('#detect-cancel').hidden = true; $('#detect-msg').textContent = '';
    renderWalls();
  });
  $('#detect-cancel').addEventListener('click', () => { detectDraft = null; $('#detect-add').hidden = $('#detect-cancel').hidden = true; $('#detect-msg').textContent = ''; renderWalls(); });
  function finishWall() {
    if (wallDraft && wallDraft.pts.length > 1) {
      const segs = [];
      for (let i = 1; i < wallDraft.pts.length; i++) {
        const a = wallDraft.pts[i - 1], b = wallDraft.pts[i];
        if (a.x !== b.x || a.y !== b.y) segs.push([a.x, a.y, b.x, b.y]);
      }
      if (segs.length) addWalls(segs, tool === 'door');
    }
    wallDraft = null;
    renderWalls();
  }
  wallsSvg.addEventListener('pointerdown', e => {
    const lm = e.target.closest('g.light-mark');
    if (lm && me && me.isGM && tool === 'light' && e.button === 2) { e.stopPropagation(); e.preventDefault(); send('light:delete', { id: lm.dataset.light }); return; }
    const g = e.target.closest('g.wall');
    if (!g || !me) return;
    const wl = (state.walls || []).find(x => x.id === g.dataset.id);
    if (!wl) return;
    // A click with Select opens or closes a door (players too, when their hero is close and it isn't locked).
    if (e.button === 0 && tool === 'select' && wl.door) {
      e.stopPropagation();
      if (paused() && !me.isGM) { toast('The GM has paused the game.'); return; }
      if (wl.locked && !me.isGM) { toast('The door is locked.'); return; }
      if (wl.locked) { toast('That door is locked. Right-click it to unlock.'); return; }
      send('wall:door', { id: wl.id, open: !wl.open });
      return;
    }
    if (!me.isGM) return;
    // GM: right-click removes a wall (in the wall tools), or locks and unlocks a door (with Select).
    if (e.button === 2 && (tool === 'wall' || tool === 'door')) { e.stopPropagation(); e.preventDefault(); send('wall:delete', { id: wl.id }); return; }
    if (e.button === 2 && tool === 'select' && wl.door) { e.stopPropagation(); e.preventDefault(); send('wall:door', { id: wl.id, locked: !wl.locked }); toast(wl.locked ? 'Door unlocked.' : 'Door locked.', true); }
  });
  wallsSvg.addEventListener('contextmenu', e => { if (e.target.closest('g.wall')) { e.preventDefault(); e.stopPropagation(); } });
  $('#walls-clear').addEventListener('click', async () => {
    const n = (state && state.walls || []).length;
    if (n && await askConfirm(`Remove all ${n} walls and doors from this map?`)) send('wall:clear');
  });
  $('#opt-los').addEventListener('change', e => send('options:set', { los: e.target.checked }));
  $('#opt-encumbrance').addEventListener('change', e => send('options:set', { encumbrance: e.target.checked }));
  $('#opt-los-shared').addEventListener('change', e => send('options:set', { losShared: e.target.checked }));
  $('#opt-share-choices').addEventListener('change', e => send('options:set', { shareChoices: e.target.checked }));

  // ---------- pause ----------
  const paused = () => !!(state && state.options && state.options.paused);
  function renderPause() {
    const p = paused();
    $('#paused-banner').hidden = !p;
    $('#paused-banner span').textContent = me && me.isGM ? 'Players can talk but not move, roll or act. Press Space or ❚❚ to carry on.' : 'The GM has paused the game.';
    const b = $('#pause-btn');
    b.classList.toggle('active', p);
    b.textContent = p ? '▶' : '❚❚';
    b.dataset.tip = p ? 'Carry on · Space' : 'Pause the game · Space';
    b.setAttribute('aria-label', p ? 'Carry on' : 'Pause the game');
  }

  // ---------- tool options bar ----------
  // While a wall, door, light or fog tool is on, its options sit in a strip over the map instead of only in the Scene tab.
  // The strip's controls drive the Scene tab's own ones, so both always agree.
  const toolBar = $('#tool-bar');
  let toolBarFor = null;
  let toolBarSync = [];
  function syncToolBar() { for (const f of toolBarSync) f(); }
  function tbWrap(label, control, tip) {
    const l = el('label', 'tb-field');
    if (label) l.append(el('span', '', label));
    l.append(control);
    if (tip) l.title = tip;
    return l;
  }
  function tbCheck(sel, label, tip) {
    const src = $(sel);
    const i = el('input');
    i.type = 'checkbox';
    i.addEventListener('change', () => { src.checked = i.checked; src.dispatchEvent(new Event('change', { bubbles: true })); });
    toolBarSync.push(() => { i.checked = src.checked; });
    const l = el('label', 'tb-check');
    l.append(i, el('span', '', label));
    if (tip) l.title = tip;
    return l;
  }
  function tbSelect(sel, label, tip) {
    const src = $(sel);
    const s = el('select');
    s.append(...[...src.options].map(o => { const x = el('option', '', o.textContent); x.value = o.value; return x; }));
    s.addEventListener('change', () => { src.value = s.value; src.dispatchEvent(new Event('change', { bubbles: true })); });
    toolBarSync.push(() => { s.value = src.value; });
    return tbWrap(label, s, tip);
  }
  function tbButton(sel, text, cls, tip) {
    const src = $(sel);
    const b = el('button', cls || 'tb-btn', text);
    b.type = 'button';
    if (tip) b.title = tip;
    b.addEventListener('click', () => { src.click(); setTimeout(syncToolBar, 60); });
    toolBarSync.push(() => { b.hidden = src.hidden; });
    return b;
  }
  function tbText(sel, cls, none) {
    const s = el('span', cls || 'tb-note');
    toolBarSync.push(() => { s.textContent = $(sel).textContent || none || ''; s.hidden = !s.textContent; });
    return s;
  }
  function buildToolBar() {
    const which = fogTool() ? 'fog' : (tool === 'wall' || tool === 'door') ? 'walls' : tool === 'light' ? 'light' : null;
    if (which === toolBarFor) { syncToolBar(); return; }
    toolBarFor = which;
    toolBarSync = [];
    toolBar.replaceChildren();
    toolBar.hidden = !which;
    if (!which) return;
    const title = text => el('span', 'tb-title', text);
    const sep = () => el('span', 'tb-sep');
    const hint = text => el('span', 'hint tb-hint', text);
    const done = el('button', 'tile small', 'Done');
    done.type = 'button';
    done.title = 'Back to Select · S';
    done.addEventListener('click', () => setTool('select'));
    if (which === 'walls') {
      const undo = el('button', 'tb-btn', '↶ Undo');
      undo.type = 'button';
      undo.title = 'Undo the last walls you added · Ctrl+Z';
      undo.addEventListener('click', () => undoWalls());
      toolBar.append(title('Walls & doors'), undo, tbText('#walls-count', 'tb-note', 'No walls yet: click the map to start one, or Detect walls'), tbButton('#walls-clear', 'Remove all', 'tb-btn danger', 'Remove every wall and door on this map'), sep(),
        tbCheck('#opt-los', 'Line of sight', 'Players only see what their heroes can see'),
        tbCheck('#opt-los-shared', 'Shared sight', 'Everyone sees what any hero sees'), sep(),
        tbSelect('#detect-solid', 'Detect', 'Which parts of the picture are rock'),
        tbButton('#detect-run', 'Detect walls', 'tb-btn', 'Find walls along the edges of the rock in the map picture'),
        tbButton('#detect-add', 'Add them', 'tb-btn primary'), tbButton('#detect-cancel', 'Cancel', 'tb-btn'), done,
        tbText('#detect-msg', 'hint tb-hint'),
        hint('Click each corner · double-click or Esc to finish · Shift keeps it straight · drag a corner to move it · right-click a wall to remove it'));
    } else if (which === 'light') {
      toolBar.append(title('Lights'), tbSelect('#light-preset', 'Place', 'The light each click puts down'), tbText('#lights-count', 'tb-note', 'No lights yet'),
        tbButton('#lights-clear', 'Remove all', 'tb-btn danger', 'Remove every placed light on this map'), sep(),
        tbCheck('#light-enabled', 'Lighting on', 'Dynamic lighting on this map'), tbSelect('#light-ambient', 'Ambient'), done,
        hint('Click the map to place a light · right-click a light to remove it · a token\'s own light is in its settings (double-click it)'));
    } else {
      const shapes = el('div', 'tb-seg');
      const brush = el('span', 'tb-brush');
      for (const [k, label, tip] of [['rect', '▭ Squares', 'Drag a box'], ['circle', '◯ Circle', 'Drag out from the centre'], ['brush', '✎ Brush', 'Paint freely · [ and ] change the size']]) {
        const b = el('button', '', label);
        b.type = 'button';
        b.title = tip;
        b.addEventListener('click', () => { fogShape = k; local.set('fogShape', fogShape); setTool(tool); });
        toolBarSync.push(() => b.classList.toggle('active', fogShape === k));
        shapes.append(b);
      }
      const step = d => { brushCells = clamp(brushCells + d, 1, 10); local.set('fogBrush', String(brushCells)); syncToolBar(); };
      const less = el('button', 'tb-btn step', '−');
      const more = el('button', 'tb-btn step', '+');
      less.setAttribute('aria-label', 'Smaller brush');
      more.setAttribute('aria-label', 'Bigger brush');
      less.addEventListener('click', () => step(-1));
      more.addEventListener('click', () => step(1));
      const size = el('b');
      brush.append(el('span', '', 'Size'), less, size, more);
      toolBarSync.push(() => { size.textContent = `${brushCells} sq`; brush.hidden = fogShape !== 'brush'; });
      const mode = el('div', 'tb-seg');
      for (const [k, label] of [['reveal', 'Reveal'], ['hide', 'Cover']]) {
        const b = el('button', '', label);
        b.type = 'button';
        b.addEventListener('click', () => setTool(k));
        toolBarSync.push(() => b.classList.toggle('active', tool === k));
        mode.append(b);
      }
      toolBar.append(title('Fog'), mode, shapes, brush, sep(), tbButton('#fog-reveal-all', 'Reveal all', 'tb-btn'), tbButton('#fog-cover-all', 'Cover all', 'tb-btn'), sep(),
        tbCheck('#fog-explore', 'Heroes clear it', 'As a hero moves, the fog lifts from what it can see'), tbSelect('#fog-sight', 'Sight'), done);
    }
    syncToolBar();
  }
  toolBar.addEventListener('pointerdown', e => e.stopPropagation());
  toolBar.addEventListener('dblclick', e => e.stopPropagation());
  toolBar.addEventListener('wheel', e => e.stopPropagation());
  // Counts, detect results and buttons that appear change under the strip: keep it current.
  {
    const watch = new MutationObserver(() => { if (!toolBar.hidden) syncToolBar(); });
    for (const s of ['#detect-msg', '#detect-add', '#detect-cancel', '#walls-count', '#lights-count']) watch.observe($(s), { attributes: true, childList: true, characterData: true, subtree: true });
  }

  // ---------- scene toolbar ----------
  function setTool(next) {
    if ((next === 'reveal' || next === 'hide') && !(me && me.isGM && fog.enabled)) next = 'select';
    if ((next === 'wall' || next === 'door' || next === 'light') && !(me && me.isGM)) next = 'select';
    if (wallDraft && next !== tool) { finishWall(); }
    if (tool === 'template' && next !== 'template') { Object.assign(tpl, { name: '', range: 0, self: false }); tplCur = null; tplDown = false; }
    tool = next;
    $('#fog-shapes').hidden = true; // the fog shapes are in the tool options bar now
    document.querySelectorAll('[data-fogshape]').forEach(b => b.classList.toggle('active', b.dataset.fogshape === fogShape));
    viewport.classList.toggle('wall-drawing', tool === 'wall' || tool === 'door' || tool === 'light');
    if (state) renderWalls();
    document.querySelectorAll('[data-tool]').forEach(b => {
      b.classList.toggle('active', b.dataset.tool === tool);
      b.setAttribute('aria-pressed', String(b.dataset.tool === tool));
    });
    viewport.dataset.tool = tool;
    viewport.classList.toggle('fog-painting', fogTool());
    buildToolBar();
    syncTplBar();
    renderTplPreview();
  }
  $('#scene-tools').addEventListener('pointerdown', e => e.stopPropagation());
  $('#scene-tools').addEventListener('dblclick', e => e.stopPropagation());
  $('#scene-tools').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.tool) setTool(b.dataset.tool);
    else sceneAction(b.dataset.act);
  });
  function sceneAction(act) {
    const r = viewport.getBoundingClientRect();
    if (act === 'zoom-in') { zoomAt(r.width / 2, r.height / 2, 1.25); viewTouched = true; }
    else if (act === 'zoom-out') { zoomAt(r.width / 2, r.height / 2, 0.8); viewTouched = true; }
    else if (act === 'zoom-reset') { zoomAt(r.width / 2, r.height / 2, 1 / view.scale); viewTouched = true; }
    else if (act === 'fit') { fitted = fitView(); viewTouched = false; }
    else if (act === 'hero') findMyHero();
    else if (act === 'help') openTips(true);
    else if (act === 'pause' && me && me.isGM) send('options:set', { paused: !paused() });
    else if (act === 'combat' && me && me.isGM) openStartCombat();
  }
  $('#fog-shapes').addEventListener('click', e => {
    const b = e.target.closest('[data-fogshape]');
    if (!b) return;
    fogShape = b.dataset.fogshape;
    local.set('fogShape', fogShape);
    setTool(tool);
  });
  const fogPreview = $('#fog-preview');
  function drawFogPreview(d) {
    if (!d) { fogPreview.replaceChildren(); return; }
    const cls = 'fp ' + (d.op === 'reveal' ? 'reveal' : 'hide');
    if (d.kind === 'circle') fogPreview.replaceChildren(svgEl('circle', { class: cls, cx: d.x, cy: d.y, r: Math.max(1, d.r) }));
    else fogPreview.replaceChildren(svgEl('polyline', { class: cls + ' brush', points: d.pts.map(p => p.join(',')).join(' '), 'stroke-width': d.w }));
  }
  // Centre on your hero (the GM: on the selected token).
  function findMyHero() {
    if (!state) return;
    let t = selectedId && state.tokens[selectedId];
    if (!t || (!me.isGM && !canControl(t))) {
      const hero = characters.find(c => c.tokenId && state.tokens[c.tokenId]);
      t = hero ? state.tokens[hero.tokenId] : Object.values(state.tokens).find(x => canControl(x) && !me.isGM);
    }
    if (!t) { toast(me.isGM ? 'Select a token first, then press H to jump to it.' : "You don't have a token on the map yet.", true); return; }
    const s = t.size * state.map.gridSize;
    if (view.scale < 0.6) { view.scale = 0.9; }
    centerOn(t.x + s / 2, t.y + s / 2);
    select(t.id);
    viewTouched = true;
  }
  $('#fog-enabled').addEventListener('change', e => send('fog:toggle', { enabled: e.target.checked }));
  $('#fog-explore').addEventListener('change', e => send('fog:explore', { enabled: e.target.checked }));
  $('#fog-sight').addEventListener('change', e => send('fog:explore', { sight: Number(e.target.value) }));
  $('#fog-reveal-all').addEventListener('click', () => send('fog:all', { reveal: true }));
  $('#fog-cover-all').addEventListener('click', async () => {
    if (await askConfirm('Cover the whole map in fog again?')) send('fog:all', { reveal: false });
  });

  let fogDrag = null;
  function fogSelectRect(a, b) {
    const { g, ox, oy } = gridOrigin();
    const sel = $('#fog-select');
    const x0 = Math.min(a.cx, b.cx), x1 = Math.max(a.cx, b.cx);
    const y0 = Math.min(a.cy, b.cy), y1 = Math.max(a.cy, b.cy);
    Object.assign(sel.style, { left: ox + x0 * g + 'px', top: oy + y0 * g + 'px', width: (x1 - x0 + 1) * g + 'px', height: (y1 - y0 + 1) * g + 'px' });
    sel.className = tool;
    sel.hidden = false;
    return { x0, x1, y0, y1 };
  }

  // Until someone pans or zooms by hand, the map keeps itself fitted as the layout changes
  // (docking the chat, opening a sheet, resizing the window).
  let viewTouched = false;

  function applyView() {
    // Never lose the map: keep at least 120 px of it on screen.
    if (state) {
      const r = viewport.getBoundingClientRect();
      const w = state.map.width * view.scale;
      const h = state.map.height * view.scale;
      const keep = 120;
      if (r.width > 0) view.x = clamp(view.x, keep - w, r.width - keep);
      if (r.height > 0) view.y = clamp(view.y, keep - h, r.height - keep);
    }
    board.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
    board.style.setProperty('--gl', Math.max(1, 1.1 / view.scale).toFixed(2) + 'px');
    board.style.setProperty('--inv', (1 / view.scale).toFixed(4));
    const z = $('#zoom-level');
    if (z) z.textContent = Math.round(view.scale * 100) + '%';
    boostTokens();
  }

  // The map area minus what floats over it: the toolbar on the left, the combat strip, the hotbar.
  function freeArea() {
    const r = viewport.getBoundingClientRect();
    const tools = $('#scene-tools').getBoundingClientRect();
    const strip = $('#combat-strip');
    const bar = $('#hotbar');
    const left = tools.width ? tools.right - r.left + 10 : 10;
    const top = !strip.hidden ? strip.getBoundingClientRect().bottom - r.top + 10 : 10;
    const bottom = !bar.hidden ? r.bottom - bar.getBoundingClientRect().top + 10 : 10;
    return { r, left, top, w: Math.max(80, r.width - left - 10), h: Math.max(80, r.height - top - bottom) };
  }

  function fitView() {
    if (!state) return false;
    const r = viewport.getBoundingClientRect();
    if (r.width < 60 || r.height < 60) return false; // not laid out yet; try again when it is
    const { width, height } = state.map;
    const a = freeArea();
    view.scale = clamp(Math.min(a.w / width, a.h / height) * 0.97, 0.1, 3);
    view.x = a.left + (a.w - width * view.scale) / 2;
    view.y = a.top + (a.h - height * view.scale) / 2;
    applyView();
    return true;
  }
  new ResizeObserver(() => { if (state && (!fitted || !viewTouched)) fitted = fitView(); }).observe(viewport);

  function centerOn(x, y) {
    const r = viewport.getBoundingClientRect();
    view.x = r.width / 2 - x * view.scale;
    view.y = r.height / 2 - y * view.scale;
    applyView();
  }

  function zoomAt(mx, my, factor) {
    const ns = clamp(view.scale * factor, 0.1, 4);
    const k = ns / view.scale;
    view.x = mx - (mx - view.x) * k;
    view.y = my - (my - view.y) * k;
    view.scale = ns;
    applyView();
  }

  function toMap(clientX, clientY) {
    const r = viewport.getBoundingClientRect();
    return { x: (clientX - r.left - view.x) / view.scale, y: (clientY - r.top - view.y) / view.scale };
  }

  function viewCenterOnMap() {
    const r = viewport.getBoundingClientRect();
    return toMap(r.left + r.width / 2, r.top + r.height / 2);
  }

  function snap(x, y, size) {
    const m = state.map;
    const step = size < 1 ? m.gridSize / 2 : m.gridSize;
    const ox = ((m.offsetX % m.gridSize) + m.gridSize) % m.gridSize;
    const oy = ((m.offsetY % m.gridSize) + m.gridSize) % m.gridSize;
    return { x: ox + Math.round((x - ox) / step) * step, y: oy + Math.round((y - oy) / step) * step };
  }

  const canControl = t => !!me && (me.isGM || t.owner === me.id);

  // 5e (2014) conditions. "short" is the badge on the token.
  const CONDITION_INFO = {
    blinded: { short: 'BLI', name: 'Blinded' },
    charmed: { short: 'CHA', name: 'Charmed' },
    deafened: { short: 'DEA', name: 'Deafened' },
    frightened: { short: 'FRI', name: 'Frightened' },
    grappled: { short: 'GRA', name: 'Grappled' },
    incapacitated: { short: 'INC', name: 'Incapacitated' },
    invisible: { short: 'INV', name: 'Invisible' },
    paralyzed: { short: 'PAR', name: 'Paralyzed' },
    petrified: { short: 'PET', name: 'Petrified' },
    poisoned: { short: 'POI', name: 'Poisoned' },
    prone: { short: 'PRO', name: 'Prone' },
    restrained: { short: 'RES', name: 'Restrained' },
    stunned: { short: 'STU', name: 'Stunned' },
    unconscious: { short: 'UNC', name: 'Unconscious' },
    concentrating: { short: 'CON', name: 'Concentrating' },
  };
  const condName = c => (CONDITION_INFO[c] ? CONDITION_INFO[c].name : c);

  // Icons (public/icons, credits in public/icons/CREDITS.txt) drawn in the current text colour.
  function icon(path, cls, label) {
    const i = el('i', 'ico' + (cls ? ' ' + cls : ''));
    i.style.setProperty('--ico', `url("/icons/svg/${path}.svg")`);
    if (label) { i.title = label; i.setAttribute('role', 'img'); i.setAttribute('aria-label', label); }
    else i.setAttribute('aria-hidden', 'true');
    return i;
  }
  const condIcon = (c, cls) => icon(`statuses/${c}`, cls, condName(c));
  const ABILITY_ICON = { STR: 'strength', DEX: 'dexterity', CON: 'constitution', INT: 'intelligence', WIS: 'wisdom', CHA: 'charisma' };
  const DAMAGE_TYPES = ['acid', 'bludgeoning', 'cold', 'fire', 'force', 'lightning', 'necrotic', 'piercing', 'poison', 'psychic', 'radiant', 'slashing', 'thunder'];
  const damageIcon = (type, cls) => {
    const t = String(type || '').toLowerCase();
    return DAMAGE_TYPES.includes(t) ? icon(`damage/${t}`, cls, `${type} damage`) : icon('action/attack', cls);
  };
  // A spell's damage type, if its description names one ("2d6 fire damage").
  const spellDamageType = desc => (String(desc || '').match(new RegExp(`\\b(${DAMAGE_TYPES.join('|')}) damage`, 'i')) || [])[1] || '';
  // A healing spell: it gives hit points back and deals no damage of any type (as the table's Cast decides it too).
  const spellHeals = desc => !spellDamageType(desc) && /\bregains?\b[^.]*\bhit points\b/i.test(String(desc || ''));
  // The label for a spell's dice roll: "Fireball (fire)", "Cure Wounds (healing)".
  const spellRollWhat = sp => `${sp.name} (${spellHeals(sp.desc) ? 'healing' : (spellDamageType(sp.desc) || 'damage').toLowerCase()})`;
  const HP_LOOK = { healthy: 'Unhurt', hurt: 'Hurt', bloodied: 'Bloodied', down: 'Down' };

  function hpText(t) {
    if (t.hp && t.hp.max) return `${t.hp.cur}/${t.hp.max}${t.hp.temp ? ` +${t.hp.temp}` : ''}`;
    return t.hpState ? HP_LOOK[t.hpState] : '';
  }
  const initials = name => name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';

  function currentTokenId() {
    const ini = state.initiative;
    const cur = ini.entries.find(e => e.id === ini.currentId);
    return cur ? cur.tokenId : null;
  }

  const tokenEls = new Map();
  function renderTokens() {
    renderMapEmpty();
    const g = state.map.gridSize;
    const curTok = currentTokenId();
    const seen = new Set();
    for (const t of Object.values(state.tokens)) {
      seen.add(t.id);
      let node = tokenEls.get(t.id);
      if (!node) {
        node = el('div', 'token');
        node.dataset.id = t.id;
        const hpBar = el('div', 'token-hp');
        hpBar.append(el('span', 'fill'), el('span', 'temp'));
        node.append(el('div', 'token-face'), hpBar, el('div', 'token-conds'), el('div', 'token-label'), el('div', 'token-measure'));
        tokensLayer.append(node);
        tokenEls.set(t.id, node);
      }
      const px = t.size * g;
      node.style.width = node.style.height = px + 'px';
      if (!drag || (drag.id !== t.id && !drag.group.some(g => g.t.id === t.id))) {
        node.style.left = t.x + 'px';
        node.style.top = t.y + 'px';
      }
      const face = node.querySelector('.token-face');
      face.style.borderColor = t.color;
      if (t.image) {
        face.style.backgroundImage = `url("${t.image}")`;
        face.style.backgroundColor = '#222';
        face.textContent = '';
      } else {
        face.style.backgroundImage = '';
        face.style.backgroundColor = t.color;
        face.textContent = initials(t.name);
      }
      face.style.fontSize = Math.max(10, px * 0.34) + 'px';
      node.querySelector('.token-label').textContent = t.name;

      // Hit points: a bar when we know the numbers, otherwise only how hurt it looks.
      const bar = node.querySelector('.token-hp');
      const hp = t.hp;
      bar.hidden = !(hp && hp.max);
      if (hp && hp.max) {
        const ratio = clamp(hp.cur / hp.max, 0, 1);
        bar.querySelector('.fill').style.width = ratio * 100 + '%';
        bar.querySelector('.temp').style.width = clamp((hp.temp || 0) / hp.max, 0, 1) * 100 + '%';
        bar.classList.toggle('low', ratio <= 0.5);
      }
      const look = hp && hp.max ? (hp.cur <= 0 ? 'down' : hp.cur <= hp.max / 2 ? 'bloodied' : '') : t.hpState || '';
      const conds = t.conditions || [];
      node.classList.toggle('bloodied', look === 'bloodied');
      node.classList.toggle('down', look === 'down' || conds.includes('unconscious'));
      // A monster at 0 is out of the fight (skull); a hero at 0 is dying, unless stable or dead.
      const hero = !!t.owner && !t.summonedBy;
      const dead = look === 'down' && (!hero || (t.death && t.death.f >= 3));
      node.classList.toggle('dead', dead);
      node.classList.toggle('dying', look === 'down' && !dead && hero && !(t.death && t.death.stable));
      node.classList.toggle('targeted', targets.has(t.id));
      if (targets.has(t.id) && me) node.style.setProperty('--target', me.color);

      const condBox = node.querySelector('.token-conds');
      const badges = conds.map(c => condIcon(c, 'cond-badge'));
      if (t.exhaustion) badges.push(icon(`statuses/exhaustion-${Math.min(6, t.exhaustion)}`, 'cond-badge', `Exhaustion ${t.exhaustion}`));
      condBox.replaceChildren(...badges.slice(0, 4));
      if (badges.length > 4) condBox.append(el('span', 'cond-more', '+' + (badges.length - 4)));
      node.title = [t.name, ...conds.map(condName), t.exhaustion ? `Exhaustion ${t.exhaustion}` : ''].filter(Boolean).join(' · ');

      node.classList.toggle('mine', canControl(t));
      node.classList.toggle('hidden-token', !!t.hidden);
      node.classList.toggle('current-turn', t.id === curTok);
      node.classList.toggle('selected', selectedIds.has(t.id));
    }
    for (const [id, node] of tokenEls) {
      if (!seen.has(id)) { node.remove(); tokenEls.delete(id); }
    }
    if (selectedId && !state.tokens[selectedId]) selectedId = null;
    for (const id of [...selectedIds]) if (!state.tokens[id]) selectedIds.delete(id);
    for (const id of [...targets]) if (!state.tokens[id]) targets.delete(id);
    renderTargetChip();
    renderSelBar();
    boostTokens();
  }

  // Zoomed far out, tokens never draw smaller than 24 px on screen, so they stay easy to see and grab.
  const TOKEN_MIN_PX = 24;
  function boostTokens() {
    if (!state) return;
    const g = state.map.gridSize;
    for (const [id, node] of tokenEls) {
      const t = state.tokens[id];
      if (!t) continue;
      const onScreen = t.size * g * view.scale;
      const k = onScreen > 0 && onScreen < TOKEN_MIN_PX ? TOKEN_MIN_PX / onScreen : 1;
      node.style.scale = k === 1 ? '' : k.toFixed(3);
    }
  }

  // Picks one token (or none). With add, Shift-click style: adds it to the picked ones, or takes it out again.
  function select(id, add) {
    const before = selectedId;
    if (add && id) {
      if (selectedIds.has(id) && selectedIds.size > 1) { selectedIds.delete(id); if (selectedId === id) selectedId = [...selectedIds].pop() || null; }
      else { selectedIds.add(id); selectedId = id; }
    } else {
      selectedIds.clear();
      if (id) selectedIds.add(id);
      selectedId = id;
    }
    for (const [tid, node] of tokenEls) node.classList.toggle('selected', selectedIds.has(tid));
    renderSelBar();
    if (before !== selectedId) renderHotbar();
  }
  function selectMany(ids) {
    selectedIds.clear();
    for (const id of ids) selectedIds.add(id);
    selectedId = ids.length ? ids[ids.length - 1] : null;
    for (const [tid, node] of tokenEls) node.classList.toggle('selected', selectedIds.has(tid));
    renderSelBar();
    renderHotbar();
  }

  // ---------- targets ----------
  function toggleTarget(id) {
    if (targets.has(id)) targets.delete(id); else targets.add(id);
    renderTokens();
  }
  function clearTargets() { targets.clear(); renderTokens(); }
  // A chip at the top of the map naming your targets, with × to clear them.
  function renderTargetChip() {
    const chip = $('#target-chip');
    if (!chip || !state) return;
    const list = [...targets].map(id => state.tokens[id]).filter(Boolean);
    chip.hidden = !list.length;
    if (!list.length) return;
    const x = el('button', 'win-btn', '×');
    x.type = 'button';
    x.title = 'Stop targeting';
    x.setAttribute('aria-label', 'Clear targets');
    x.addEventListener('click', clearTargets);
    chip.replaceChildren(el('span', 'tc-label', 'Target'), el('b', '', list.map(t => t.name).join(', ')), x);
    chip.title = 'Your attacks show Hit or Miss against these, and damage can be applied to them from the chat. Right-click a token to target it.';
  }

  // ---------- several tokens picked: one bar for all of them (GM) ----------
  function renderSelBar() {
    const bar = $('#sel-bar');
    if (!bar || !state) return;
    const list = [...selectedIds].map(id => state.tokens[id]).filter(Boolean);
    bar.hidden = !(me && me.isGM && list.length > 1);
    if (bar.hidden) return;
    const btn = (txt, title, fn, cls) => { const b = el('button', cls || 'tile small', txt); b.type = 'button'; b.title = title; b.addEventListener('click', fn); return b; };
    const amt = el('input');
    amt.type = 'number'; amt.min = 0; amt.placeholder = 'HP'; amt.setAttribute('aria-label', 'Amount of damage or healing');
    const hp = kind => {
      const n = Math.round(Number(amt.value));
      if (!(n > 0)) { amt.focus(); return; }
      send('hp:apply', { items: list.map(t => ({ id: t.id, amount: n, kind })) });
      amt.value = '';
    };
    amt.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); hp(e.shiftKey ? 'heal' : 'damage'); } });
    const hidden = list.filter(t => t.hidden).length;
    const notIn = list.filter(t => !state.initiative.entries.some(e => e.tokenId === t.id) && !(state.initiative.pending || []).some(p => p.tokenId === t.id));
    bar.replaceChildren(
      el('b', 'sel-count', `${list.length} picked`),
      ...(hidden < list.length ? [btn('Hide', 'Hide them all from the players', () => list.forEach(t => !t.hidden && send('token:update', { id: t.id, hidden: true })))] : []),
      ...(hidden ? [btn('Reveal', 'Show them all to the players', () => list.forEach(t => t.hidden && send('token:update', { id: t.id, hidden: false })))] : []),
      ...(notIn.length ? [btn('Add to combat', 'Roll initiative for the ones not in the turn order yet', () => startCombatFor(notIn))] : []),
      amt,
      btn('Damage', 'Damage every picked token (Enter)', () => hp('damage'), 'tile small dmg'),
      btn('Heal', 'Heal every picked token (Shift+Enter)', () => hp('heal'), 'tile small heal'),
      btn('×', 'Unpick them', () => select(null), 'win-btn'));
  }

  // ---------- map interaction ----------
  let drag = null;
  let pan = null;
  let boxSel = null; // { sx, sy, box } while Shift-dragging a box to pick tokens

  viewport.addEventListener('pointerdown', e => {
    if (!state || e.button === 2) return;
    closeMenu();
    if (e.button === 0 && tool === 'ping') {
      send('ping', toMap(e.clientX, e.clientY));
      return;
    }
    if (e.button === 0 && tool === 'template') {
      tplPointer(e, 'down');
      if (tplDown) viewport.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }
    if (e.button === 0 && tool === 'ruler') {
      const a = cellCenter(toMap(e.clientX, e.clientY));
      measuring = { a, b: a };
      drawRuler('me', a, a, me ? me.color : '#7b2a1f', '');
      viewport.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }
    if (me && me.isGM && (tool === 'wall' || tool === 'door') && e.button === 0) {
      const p = wallPoint(e);
      if (!wallDraft) wallDraft = { pts: [p], hover: p };
      else {
        const last = wallDraft.pts[wallDraft.pts.length - 1];
        if (last.x === p.x && last.y === p.y) finishWall(); // clicking the same point again finishes
        else wallDraft.pts.push(p);
      }
      renderWalls();
      e.preventDefault();
      return;
    }
    if (me && me.isGM && tool === 'light' && e.button === 0) {
      const p = wallPoint(e);
      send('light:add', { x: p.x, y: p.y, preset: $('#light-preset').value });
      if (!lightingOn()) toast('Lighting is off for this map. Tick "Dynamic lighting" in the Map tab to use your lights.', true);
      e.preventDefault();
      return;
    }
    if (me && me.isGM && fog.enabled && fogTool() && e.button === 0) {
      const p = toMap(e.clientX, e.clientY);
      const op = tool === 'reveal' ? 'reveal' : 'hide';
      if (fogShape === 'circle') fogDrag = { shape: { op, kind: 'circle', x: Math.round(p.x), y: Math.round(p.y), r: 0 } };
      else if (fogShape === 'brush') fogDrag = { shape: { op, kind: 'line', pts: [[Math.round(p.x), Math.round(p.y)]], w: Math.round(brushCells * state.map.gridSize) } };
      else {
        const start = cellAt(p.x, p.y);
        fogDrag = { start, rect: fogSelectRect(start, start) };
      }
      if (fogDrag.shape) drawFogPreview(fogDrag.shape);
      viewport.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }
    let tokenEl = e.target.closest('.token');
    // Your own token tucked under someone else's: grab yours, not theirs.
    if (tokenEl && e.button === 0 && !canControl(state.tokens[tokenEl.dataset.id] || {})) {
      const mine = document.elementsFromPoint(e.clientX, e.clientY).map(n => n.closest && n.closest('.token')).find(n => n && state.tokens[n.dataset.id] && canControl(state.tokens[n.dataset.id]));
      if (mine) tokenEl = mine;
    }
    if (tokenEl && e.button === 0) {
      const t = state.tokens[tokenEl.dataset.id];
      // Shift-click picks several (or takes one back out).
      if (t && e.shiftKey && tool === 'select') { select(t.id, true); e.preventDefault(); return; }
      if (t && canControl(t) && paused() && !me.isGM) { select(t.id); toast('The GM has paused the game.'); return; }
      if (t && canControl(t)) {
        // Dragging one of several picked tokens moves them all.
        const group = selectedIds.has(t.id) && selectedIds.size > 1
          ? [...selectedIds].filter(id => id !== t.id).map(id => state.tokens[id]).filter(x => x && canControl(x)).map(x => ({ t: x, el: tokenEls.get(x.id), ox: x.x, oy: x.y }))
          : [];
        drag = { id: t.id, el: tokenEl, sx: e.clientX, sy: e.clientY, ox: t.x, oy: t.y, moved: false, group };
        viewport.setPointerCapture(e.pointerId);
        e.preventDefault();
        return;
      }
      if (t) select(t.id);
    }
    // Shift-drag on empty map draws a box: every token inside it is picked.
    if (!tokenEl && e.button === 0 && e.shiftKey && tool === 'select') {
      const box = el('div', 'sel-box');
      viewport.append(box);
      boxSel = { sx: e.clientX, sy: e.clientY, box };
      viewport.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }
    pan = { sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y, moved: false, onToken: !!tokenEl };
    viewport.setPointerCapture(e.pointerId);
    viewport.classList.add('panning');
  });

  viewport.addEventListener('pointermove', e => {
    if (tool === 'template' && state) { tplPointer(e, 'move'); return; }
    if (measuring) {
      const b = cellCenter(toMap(e.clientX, e.clientY));
      if (b.x !== measuring.b.x || b.y !== measuring.b.y) {
        measuring.b = b;
        drawRuler('me', measuring.a, b, me ? me.color : '#7b2a1f', '');
        shareRuler(measuring.a, b);
      }
      return;
    }
    if (wallDraft && (tool === 'wall' || tool === 'door')) {
      const p = wallPoint(e);
      if (!wallDraft.hover || p.x !== wallDraft.hover.x || p.y !== wallDraft.hover.y) { wallDraft.hover = p; renderWalls(); }
    }
    if (fogDrag) {
      const p = toMap(e.clientX, e.clientY);
      if (fogDrag.shape && fogDrag.shape.kind === 'circle') fogDrag.shape.r = Math.round(Math.hypot(p.x - fogDrag.shape.x, p.y - fogDrag.shape.y));
      else if (fogDrag.shape) {
        const pts = fogDrag.shape.pts;
        const lastPt = pts[pts.length - 1];
        if (Math.hypot(p.x - lastPt[0], p.y - lastPt[1]) > state.map.gridSize / 4 && pts.length < 400) pts.push([Math.round(p.x), Math.round(p.y)]);
      } else fogDrag.rect = fogSelectRect(fogDrag.start, cellAt(p.x, p.y));
      if (fogDrag.shape) drawFogPreview(fogDrag.shape);
      return;
    }
    if (boxSel) {
      const r = viewport.getBoundingClientRect();
      const x0 = Math.min(boxSel.sx, e.clientX), y0 = Math.min(boxSel.sy, e.clientY);
      Object.assign(boxSel.box.style, { left: x0 - r.left + 'px', top: y0 - r.top + 'px', width: Math.abs(e.clientX - boxSel.sx) + 'px', height: Math.abs(e.clientY - boxSel.sy) + 'px' });
      boxSel.ex = e.clientX; boxSel.ey = e.clientY;
      return;
    }
    if (drag) {
      const dxs = e.clientX - drag.sx, dys = e.clientY - drag.sy;
      if (!drag.moved && Math.hypot(dxs, dys) < 4) return;
      drag.moved = true;
      drag.el.classList.add('dragging');
      const t = state.tokens[drag.id];
      const nx = drag.ox + dxs / view.scale, ny = drag.oy + dys / view.scale;
      drag.el.style.left = nx + 'px';
      drag.el.style.top = ny + 'px';
      for (const g of drag.group) if (g.el) { g.el.style.left = g.ox + dxs / view.scale + 'px'; g.el.style.top = g.oy + dys / view.scale + 'px'; }
      const p = snap(nx, ny, t ? t.size : 1);
      const squares = Math.round(Math.max(Math.abs(p.x - drag.ox), Math.abs(p.y - drag.oy)) / state.map.gridSize);
      drag.el.querySelector('.token-measure').textContent = `${squares * 5} ft`;
    } else if (pan) {
      const dx = e.clientX - pan.sx, dy = e.clientY - pan.sy;
      if (Math.hypot(dx, dy) > 3) { pan.moved = true; viewTouched = true; }
      view.x = pan.vx + dx;
      view.y = pan.vy + dy;
      applyView();
    }
  });

  function endPointer(e, cancelled) {
    if (tplDown) {
      tplDown = false;
      if (!cancelled) placeTemplate();
      renderTplPreview();
      return;
    }
    if (measuring) {
      measuring = null;
      send('ruler', { clear: true });
      fadeRuler('me', 2500);
      return;
    }
    if (fogDrag) {
      const d = fogDrag;
      fogDrag = null;
      $('#fog-select').hidden = true;
      drawFogPreview(null);
      if (cancelled) return;
      if (d.shape) {
        // A click without dragging makes a one-square circle (or a dab of the brush).
        if (d.shape.kind === 'circle' && d.shape.r < state.map.gridSize / 2) d.shape.r = Math.round(state.map.gridSize / 2);
        send('fog:shape', d.shape);
      } else send('fog:rect', { ...d.rect, reveal: tool === 'reveal' });
      return;
    }
    if (boxSel) {
      const b = boxSel;
      boxSel = null;
      b.box.remove();
      if (cancelled || b.ex === undefined) return;
      const x0 = Math.min(b.sx, b.ex), x1 = Math.max(b.sx, b.ex), y0 = Math.min(b.sy, b.ey), y1 = Math.max(b.sy, b.ey);
      const hits = [];
      for (const [id, node] of tokenEls) {
        const t = state.tokens[id];
        if (!t || (!me.isGM && !canControl(t))) continue;
        const r = node.getBoundingClientRect();
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        if (cx >= x0 && cx <= x1 && cy >= y0 && cy <= y1) hits.push(id);
      }
      selectMany([...new Set([...selectedIds, ...hits])]);
      return;
    }
    if (drag) {
      const d = drag;
      drag = null;
      d.el.classList.remove('dragging');
      const t = state.tokens[d.id];
      if (t && d.moved && !cancelled) {
        const p = snap(d.ox + (e.clientX - d.sx) / view.scale, d.oy + (e.clientY - d.sy) / view.scale, t.size);
        const h = (t.size * state.map.gridSize) / 2;
        if (!me.isGM && blockingWalls().some(w => crosses(d.ox + h, d.oy + h, p.x + h, p.y + h, w))) {
          toast('A wall is in the way.');
        } else {
          t.x = p.x;
          t.y = p.y;
          send('token:move', { id: t.id, x: p.x, y: p.y });
          // The rest of the group keeps its place around the one dragged.
          const dx = p.x - d.ox, dy = p.y - d.oy;
          for (const g of d.group) {
            const gt = state.tokens[g.t.id];
            if (!gt) continue;
            const gh = (gt.size * state.map.gridSize) / 2;
            if (!me.isGM && blockingWalls().some(w => crosses(g.ox + gh, g.oy + gh, g.ox + dx + gh, g.oy + dy + gh, w))) continue;
            gt.x = g.ox + dx; gt.y = g.oy + dy;
            send('token:move', { id: gt.id, x: gt.x, y: gt.y });
          }
          renderSight();
        }
      } else if (t && !d.moved) {
        select(t.id);
      }
      if (t) { d.el.style.left = t.x + 'px'; d.el.style.top = t.y + 'px'; }
      for (const g of d.group) { const gt = state.tokens[g.t.id]; if (gt && g.el) { g.el.style.left = gt.x + 'px'; g.el.style.top = gt.y + 'px'; } }
    }
    if (pan) {
      if (!pan.moved && !pan.onToken) select(null);
      pan = null;
      viewport.classList.remove('panning');
    }
  }
  viewport.addEventListener('pointerup', e => endPointer(e, false));
  viewport.addEventListener('pointercancel', e => endPointer(e, true));

  viewport.addEventListener('wheel', e => {
    e.preventDefault();
    if (e.target.closest('#hotbar, #combat-strip')) return;
    const r = viewport.getBoundingClientRect();
    zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0015));
    viewTouched = true;
  }, { passive: false });

  viewport.addEventListener('dblclick', e => {
    if (!state || e.target.closest('#scene-tools, #hotbar, #combat-strip, #tool-bar') || tool !== 'select') return;
    // Double-clicking a token you control opens its settings; anywhere else pings.
    const tokenEl = e.target.closest('.token');
    const t = tokenEl && state.tokens[tokenEl.dataset.id];
    if (t && canControl(t)) { select(t.id); openTokenMenu(t, e.clientX, e.clientY, 'settings'); return; }
    const p = toMap(e.clientX, e.clientY);
    send('ping', p);
  });

  // ---------- first-time tips ----------
  // Shown once per browser (per role) after joining; the ? tool opens them again.
  const TIPS = {
    player: [
      ['actors/character', 'Your hero', 'Your portrait, hit points and ten numbered action slots sit on the bar at the bottom of the map. Drag skills, attacks and spells onto it from your sheet, then press 1–0 to use them. Click the portrait to open your character sheet.'],
      ['action/move', 'Moving', 'Drag your token, or press the arrow keys to step one square at a time (WASD works too once your token is selected). The number above it shows how far you went (each square is 5 ft). Measure ahead with the ruler, M.'],
      ['mouse', 'Looking around', 'Drag empty space to pan and scroll to zoom. F fits the whole map and H jumps to your hero. \\ (or clicking the open tab on the right-hand rail) folds the side panel away for a bigger map.'],
      ['statuses/marked', 'Pointing things out', 'Double-click the map, or pick the ping tool (P) and click, to show everyone a spot.'],
      ['activity/cast', 'Spell areas', 'Open a spell and press Show on map to see its range around your token and place its circle, cone, cube or line. T opens the template tool for any shape. Share a spell or feature in chat from its page, or type its name in double brackets like [[Fireball]].'],
      ['action/ready', 'In combat', 'Right-click your token and choose Initiative: the table rolls it with your bonus. Double-click it for its settings, like your light. The turn order appears across the top of the map, and the GM moves it along.'],
      ['activity/check', 'Dice & chat', 'Press C to open your character sheet. Click any number on it to roll it. Star ☆ the ones you use most to pin them to your bar. Chat and the dice tray are in the Chat & Dice panel; Ctrl+↑ brings back what you typed before.'],
    ],
    gm: [
      ['size', 'Setting the scene', 'In the Scene tab (right-hand rail), upload a map image and line up the grid. Draw walls (L) and doors on the left toolbar: their options, line of sight and Detect walls appear over the map while the tool is on. Fog and lights work the same way. Space pauses the game.'],
      ['monster', 'Monsters', 'Codex (K) → Monsters: search the SRD (or your homebrew) and Place on map. They arrive hidden, with their art, HP and AC, and can roll initiative straight away.'],
      ['actors/group', 'Heroes', 'Party tab: create heroes here or import them from D&D Beyond, and choose who plays each one. Players only ever see their own sheet.'],
      ['action/ready', 'Running combat', 'Right-click tokens to add them to initiative. Next turn is on the strip across the top of the map. Only you change the order; tick "Players can end their own turn" in the Combat tab if you want them to.'],
      ['items/loot', 'Treasure', 'Codex → Items: give any SRD or library item to a hero. Weapons become attacks and armour sets their AC.'],
      ['mouse', 'Getting around', 'S select · M measure · P ping · T templates · C character sheet · F fit · H jump to the selected token · + and − zoom · \\ hide the side panel (or click the open tab on the right-hand rail) · K the Codex (GM) · Esc closes the top window. Right-click any token for its HP, conditions and quick actions; double-click it (or ⋯) for its settings and art.'],
    ],
  };
  const TIPS_FIRST = new Set(['Your hero', 'Moving', 'In combat', 'Setting the scene', 'Monsters', 'Heroes']);
  function openTips(force) {
    if (!me) return;
    const role = me.isGM ? 'gm' : 'player';
    const key = `tips:${role}`;
    if (!force && local.get(key) === 'seen') return;
    local.set(key, 'seen');
    // The first welcome is short: the three things to know. The ? button shows them all.
    const tips = force ? TIPS[role] : TIPS[role].filter(([, title]) => TIPS_FIRST.has(title));
    const overlay = el('div', 'overlay tips-overlay');
    const card = el('div', 'card tips-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'How to play');
    card.append(el('p', 'eyebrow', me.isGM ? 'Running the table' : 'At the table'), el('h2', '', me.isGM ? 'Welcome, Game Master' : `Welcome, ${me.name}`), el('div', 'rule'));
    const list = el('ul', 'tips');
    for (const [ic, title, text] of tips) {
      const li = el('li');
      li.append(icon(ic, 'tip-ico'));
      const body = el('div');
      body.append(el('b', '', title), el('p', '', text));
      li.append(body);
      list.append(li);
    }
    const ok = el('button', 'plaque', 'Got it');
    ok.type = 'button';
    card.append(list, el('p', 'hint', force ? 'Open these tips again any time with the ? button on the left of the map.' : 'That\'s enough to start. The ? button on the left of the map has the rest: spells, chat, treasure and every shortcut.'), ok);
    overlay.append(card);
    document.body.append(overlay);
    const close = () => overlay.remove();
    ok.addEventListener('click', close);
    overlay.addEventListener('pointerdown', e => { if (e.target === overlay) close(); });
    overlay.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
    ok.focus();
  }

  // ---------- measuring ----------
  // Rulers measure the 5e way: each square is 5 ft, diagonals count as one square. Others see yours live.
  let measuring = null;
  const rulers = new Map(); // id -> { g, line, label, timer }
  const SVGNS = 'http://www.w3.org/2000/svg';
  function cellCenter(p) {
    const { g, ox, oy } = gridOrigin();
    return { x: ox + (Math.floor((p.x - ox) / g) + 0.5) * g, y: oy + (Math.floor((p.y - oy) / g) + 0.5) * g };
  }
  function drawRuler(id, a, b, color, who) {
    let r = rulers.get(id);
    if (!r) {
      const gEl = document.createElementNS(SVGNS, 'g');
      const line = document.createElementNS(SVGNS, 'line');
      const dot = document.createElementNS(SVGNS, 'circle');
      const end = document.createElementNS(SVGNS, 'circle');
      const label = document.createElementNS(SVGNS, 'text');
      line.setAttribute('vector-effect', 'non-scaling-stroke');
      for (const c of [dot, end]) c.setAttribute('vector-effect', 'non-scaling-stroke');
      gEl.append(line, dot, end, label);
      $('#rulers').append(gEl);
      r = { g: gEl, line, dot, end, label, timer: null };
      rulers.set(id, r);
    }
    clearTimeout(r.timer);
    r.g.style.opacity = 1;
    r.g.style.setProperty('--ruler', color);
    const g = state.map.gridSize;
    const squares = Math.round(Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y)) / g);
    for (const [k, v] of [['x1', a.x], ['y1', a.y], ['x2', b.x], ['y2', b.y]]) r.line.setAttribute(k, v);
    const rad = g * 0.12;
    r.dot.setAttribute('cx', a.x); r.dot.setAttribute('cy', a.y); r.dot.setAttribute('r', rad);
    r.end.setAttribute('cx', b.x); r.end.setAttribute('cy', b.y); r.end.setAttribute('r', rad);
    const fs = 15 / view.scale;
    r.label.setAttribute('x', b.x + rad * 1.6);
    r.label.setAttribute('y', b.y - rad * 1.6);
    r.label.setAttribute('font-size', fs);
    r.label.textContent = `${squares * 5} ft${who ? ` · ${who}` : ''}`;
  }
  function fadeRuler(id, after) {
    const r = rulers.get(id);
    if (!r) return;
    clearTimeout(r.timer);
    r.timer = setTimeout(() => { r.g.remove(); rulers.delete(id); }, after);
  }
  let rulerSent = 0;
  function shareRuler(a, b) {
    const now = Date.now();
    if (now - rulerSent < 70) return;
    rulerSent = now;
    send('ruler', { x0: a.x, y0: a.y, x1: b.x, y1: b.y });
  }

  // ---------- spell templates ----------
  // Circles, cones, cubes and lines for spell areas. Anyone can place them; everyone sees them until they're removed.
  // Sizes are in feet. A cone is as wide at its far end as it is long, as in the 5e rules.
  const KIND_WORDS = { circle: 'circle', cone: 'cone', cube: 'cube', line: 'line' };
  const tplSvg = $('#templates');
  const tplPrev = $('#tpl-preview');
  const tplBar = $('#tpl-bar');
  const tplEl = (tag, attrs, cls) => {
    const n = document.createElementNS(SVGNS, tag);
    if (cls) n.setAttribute('class', cls);
    for (const k in attrs || {}) n.setAttribute(k, attrs[k]);
    return n;
  };
  function tplShape(t) {
    const u = state.map.gridSize / 5;
    const a = ((t.angle || 0) * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
    const L = t.size * u, W = (t.width || 5) * u;
    const rot = (px, py) => [t.x + px * cos - py * sin, t.y + px * sin + py * cos];
    if (t.kind === 'circle') return { circle: true, cx: t.x, cy: t.y, r: L };
    if (t.kind === 'cone') return { pts: [rot(0, 0), rot(L, -L / 2), rot(L, L / 2)] };
    if (t.kind === 'cube') return { pts: [rot(0, -L / 2), rot(L, -L / 2), rot(L, L / 2), rot(0, L / 2)] };
    return { pts: [rot(0, -W / 2), rot(L, -W / 2), rot(L, W / 2), rot(0, W / 2)] };
  }
  function inShape(sh, x, y) {
    if (sh.circle) return Math.hypot(x - sh.cx, y - sh.cy) <= sh.r;
    let inside = false;
    for (let i = 0, j = sh.pts.length - 1; i < sh.pts.length; j = i++) {
      const [xi, yi] = sh.pts[i], [xj, yj] = sh.pts[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  const tokenCtr = t => { const h = (t.size * state.map.gridSize) / 2; return { x: t.x + h, y: t.y + h }; };
  function tokensIn(sh) {
    return Object.values(state.tokens).filter(t => { const c = tokenCtr(t); return inShape(sh, c.x, c.y); });
  }
  const shapeNode = (sh, cls) => sh.circle
    ? tplEl('circle', { cx: sh.cx, cy: sh.cy, r: sh.r }, cls)
    : tplEl('polygon', { points: sh.pts.map(p => p.map(n => n.toFixed(1)).join(',')).join(' ') }, cls);
  const shapeCenter = sh => sh.circle ? { x: sh.cx, y: sh.cy }
    : { x: sh.pts.reduce((s, p) => s + p[0], 0) / sh.pts.length, y: sh.pts.reduce((s, p) => s + p[1], 0) / sh.pts.length };
  function tplLabel(t, hits) {
    const dims = t.kind === 'line' ? `${t.size} × ${t.width || 5} ft` : `${t.size} ft`;
    return `${t.name ? t.name + ' · ' : ''}${KIND_WORDS[t.kind]} ${dims}${hits ? ` · ${hits} in it` : ''}`;
  }
  function tplTag(label, tip, delId) {
    const tag = tplEl('g', {}, 'tpl-tag');
    const inner = tplEl('g', {}, 'tpl-inner');
    const w = label.length * 6.4 + (delId ? 38 : 20);
    inner.append(tplEl('rect', { x: -w / 2, y: -11, width: w, height: 22, rx: 11 }));
    const tx = tplEl('text', { x: -w / 2 + 10, y: 4 });
    tx.textContent = label;
    inner.append(tx);
    if (delId) {
      const x = tplEl('g', {}, 'tpl-x');
      x.dataset.id = delId;
      const hit = tplEl('circle', { cx: w / 2 - 14, cy: 0, r: 9 });
      const mark = tplEl('text', { x: w / 2 - 14, y: 4, 'text-anchor': 'middle' });
      mark.textContent = '×';
      x.append(hit, mark);
      const title = tplEl('title');
      title.textContent = 'Remove this template';
      x.append(title);
      inner.append(x);
    }
    if (tip) { const title = tplEl('title'); title.textContent = tip; tag.append(title); }
    tag.append(inner);
    return tag;
  }
  function renderTemplates() {
    if (!state) return;
    const out = [];
    for (const t of state.templates || []) {
      const sh = tplShape(t);
      const hits = tokensIn(sh);
      const g = tplEl('g', {}, 'tpl');
      g.style.setProperty('--tpl', t.color || '#7b2a1f');
      g.append(shapeNode(sh, 'tpl-shape'), tplEl('circle', { cx: t.x, cy: t.y, r: state.map.gridSize * 0.09 }, 'tpl-origin'));
      const ctr = shapeCenter(sh);
      const can = me && (me.isGM || t.owner === me.id);
      const tag = tplTag(tplLabel(t, hits.length), `${t.by || 'Someone'}${hits.length ? ' · ' + hits.map(h => h.name).join(', ') : ''}`, can ? t.id : null);
      tag.setAttribute('transform', `translate(${ctr.x.toFixed(1)} ${ctr.y.toFixed(1)})`);
      g.append(tag);
      out.push(g);
    }
    tplSvg.replaceChildren(...out);
  }
  tplSvg.addEventListener('pointerdown', e => { if (e.target.closest('.tpl-x')) e.stopPropagation(); });
  tplSvg.addEventListener('click', e => {
    const x = e.target.closest('.tpl-x');
    if (x) send('template:delete', { id: x.dataset.id });
  });

  // The hero casting: the token you've selected, or your own.
  function casterToken() {
    if (!state || !me) return null;
    const sel = selectedId && state.tokens[selectedId];
    if (sel && canControl(sel)) return sel;
    return Object.values(state.tokens).find(t => t.owner === me.id) || null;
  }
  const tplSnapPoint = p => {
    const { g, ox, oy } = gridOrigin();
    const s = g / 2;
    return { x: ox + Math.round((p.x - ox) / s) * s, y: oy + Math.round((p.y - oy) / s) * s };
  };
  const tplAngle = (a, b, free) => {
    let deg = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
    if (!free) deg = Math.round(deg / 15) * 15;
    return Math.round(deg);
  };
  function renderTplPreview() {
    tplPrev.replaceChildren();
    if (!state || tool !== 'template') return;
    const u = state.map.gridSize / 5;
    const caster = casterToken();
    const cc = caster && tokenCtr(caster);
    if (tpl.range && cc) {
      const ring = tplEl('g', {}, 'tpl-range');
      ring.append(tplEl('circle', { cx: cc.x, cy: cc.y, r: tpl.range * u }));
      const tag = tplTag(`Range ${tpl.range} ft`, '', null);
      tag.setAttribute('transform', `translate(${cc.x.toFixed(1)} ${(cc.y - tpl.range * u).toFixed(1)})`);
      ring.append(tag);
      tplPrev.append(ring);
    }
    if (!tplCur) return;
    const t = { kind: tpl.kind, size: tpl.size, width: tpl.width, name: tpl.name, x: tplCur.x, y: tplCur.y, angle: tplCur.angle };
    const sh = tplShape(t);
    const hits = tokensIn(sh).length;
    const far = tpl.range && cc && !tpl.self && Math.hypot(cc.x - t.x, cc.y - t.y) / u > tpl.range + 2.6;
    const g = tplEl('g', {}, 'tpl-ghost' + (far ? ' far' : ''));
    g.style.setProperty('--tpl', me ? me.color : '#7b2a1f');
    g.append(shapeNode(sh, 'tpl-shape'), tplEl('circle', { cx: t.x, cy: t.y, r: state.map.gridSize * 0.09 }, 'tpl-origin'));
    const ctr = shapeCenter(sh);
    const tag = tplTag(tplLabel(t, hits) + (far ? ' · out of range' : ''), '', null);
    tag.setAttribute('transform', `translate(${ctr.x.toFixed(1)} ${ctr.y.toFixed(1)})`);
    g.append(tag);
    tplPrev.append(g);
  }
  function syncTplBar() {
    tplBar.hidden = tool !== 'template';
    if (tool !== 'template') return;
    tplBar.querySelectorAll('[data-kind]').forEach(b => b.classList.toggle('active', b.dataset.kind === tpl.kind));
    $('#tpl-size').value = tpl.size;
    $('#tpl-width').value = tpl.width;
    $('#tpl-width-wrap').hidden = tpl.kind !== 'line';
    $('#tpl-name').textContent = tpl.name;
    $('#tpl-clear-all').hidden = !(me && me.isGM);
    $('#tpl-hint').textContent = (tpl.self ? 'Move to aim from your token, click to place.' : 'Click to place, drag to aim.') +
      ' Hold Shift for any angle.' + (tpl.range ? ` Range ${tpl.range} ft.` : '');
  }
  tplBar.addEventListener('pointerdown', e => e.stopPropagation());
  tplBar.addEventListener('dblclick', e => e.stopPropagation());
  tplBar.addEventListener('click', e => {
    const k = e.target.closest('[data-kind]');
    if (k) { tpl.kind = k.dataset.kind; tpl.self = tpl.self && !!casterToken(); syncTplBar(); renderTplPreview(); }
  });
  $('#tpl-size').addEventListener('input', e => { tpl.size = clamp(Math.round(Number(e.target.value)) || 5, 1, 500); renderTplPreview(); });
  $('#tpl-width').addEventListener('input', e => { tpl.width = clamp(Math.round(Number(e.target.value)) || 5, 1, 100); renderTplPreview(); });
  $('#tpl-done').addEventListener('click', () => setTool('select'));
  $('#tpl-clear').addEventListener('click', () => send('template:clear', {}));
  $('#tpl-clear-all').addEventListener('click', async () => {
    const n = (state && state.templates || []).length;
    if (n && await askConfirm(`Remove all ${n} template${n === 1 ? '' : 's'} from the map?`)) send('template:clear', { all: true });
  });
  function placeTemplate() {
    if (!tplCur) return;
    send('template:add', { kind: tpl.kind, size: tpl.size, width: tpl.width, name: tpl.name, x: tplCur.x, y: tplCur.y, angle: tplCur.angle });
  }
  // Pointer handling for the template tool (called from the map's pointer handlers).
  function tplPointer(e, phase) {
    const p = toMap(e.clientX, e.clientY);
    const caster = tpl.self ? casterToken() : null;
    if (caster) {
      const c = tokenCtr(caster);
      if (Math.hypot(p.x - c.x, p.y - c.y) > state.map.gridSize * 0.3) tplLastAngle = tplAngle(c, p, e.shiftKey);
      tplCur = { x: Math.round(c.x), y: Math.round(c.y), angle: tplLastAngle };
      if (phase === 'down') placeTemplate();
    } else if (phase === 'down') {
      const o = tplSnapPoint(p);
      tplCur = { x: o.x, y: o.y, angle: tplLastAngle };
      tplDown = true;
    } else if (tplDown && tplCur) {
      if (Math.hypot(p.x - tplCur.x, p.y - tplCur.y) > state.map.gridSize * 0.3) tplLastAngle = tplAngle(tplCur, p, e.shiftKey);
      tplCur.angle = tplLastAngle;
    } else {
      const o = tplSnapPoint(p);
      tplCur = { x: o.x, y: o.y, angle: tplLastAngle };
    }
    renderTplPreview();
  }
  viewport.addEventListener('pointerleave', () => { if (tool === 'template' && !tplDown && !tpl.self) { tplCur = null; renderTplPreview(); } });

  // What a spell covers, from its range and text: { range (ft), self, shape: { kind, size, width? } | null }.
  function spellArea(sp) {
    const rng = String(sp.range || '');
    const txt = `${rng}\n${sp.desc || ''}`;
    const self = /^self/i.test(rng);
    let range = 0;
    const mr = rng.match(/(\d[\d,]*)\s*(?:feet|foot|ft)/i);
    if (/^touch/i.test(rng)) range = 5;
    else if (!self && mr) range = parseInt(mr[1].replace(/,/g, ''), 10);
    const ft = '(\\d+)[- ]?(?:foot|feet|ft)[- ]?';
    let m;
    let shape = null;
    if ((m = txt.match(new RegExp(ft + '(?:long[, ]+)?cone', 'i')))) shape = { kind: 'cone', size: +m[1] };
    else if ((m = txt.match(new RegExp(ft + 'cube', 'i')))) shape = { kind: 'cube', size: +m[1] };
    else if ((m = txt.match(new RegExp(ft + '(?:long[, ]+)?line', 'i'))) || (m = txt.match(/\bline\s+(\d+)\s*(?:feet|foot)\s+long/i))) {
      shape = { kind: 'line', size: +m[1], width: 5 };
      const w = txt.match(/(\d+)[- ]?(?:foot|feet)[- ]?wide/i);
      if (w) shape.width = +w[1];
    } else if ((m = txt.match(new RegExp(ft + 'radius', 'i')))) shape = { kind: 'circle', size: +m[1] };
    else if ((m = txt.match(/within (\d+) feet of (?:a|that|the) point/i))) shape = { kind: 'circle', size: +m[1] };
    else if (self && (m = txt.match(/(?:within|distance of) (\d+) feet(?: of you)?/i))) shape = { kind: 'circle', size: +m[1] };
    return { range, self, shape };
  }
  // Open the template tool set up for a spell: its range around your token and its area ready to place.
  function showSpellOnMap(sp) {
    if (!state) return;
    const a = spellArea(sp);
    // Tuck the character sheet away so the map is clear.
    if (!sheetWin.hidden && !sheetWin.classList.contains('min')) sheetWin.querySelector('.win-min').click();
    setTool('template');
    tpl.name = sp.name;
    tpl.range = a.range;
    tpl.self = !!(a.shape && a.self && casterToken());
    if (a.shape) {
      tpl.kind = a.shape.kind;
      tpl.size = a.shape.size;
      if (a.shape.width) tpl.width = a.shape.width;
    }
    tplCur = null;
    syncTplBar();
    renderTplPreview();
    const bits = [a.range ? `range ${a.range} ft` : '', a.shape ? `${a.shape.size}-ft ${KIND_WORDS[a.shape.kind]}` : ''].filter(Boolean);
    toast(bits.length ? `${sp.name}: ${bits.join(', ')}. Place it on the map.` : `${sp.name} has no area I could read. Pick a shape and size above.`);
  }

  viewport.addEventListener('contextmenu', e => {
    e.preventDefault();
    if (!state) return;
    if (wallDraft) { finishWall(); return; } // right-click ends the wall you're drawing
    if (tool === 'wall' || tool === 'door' || tool === 'light') return;
    const tokenEl = e.target.closest('.token');
    const t = tokenEl && state.tokens[tokenEl.dataset.id];
    if (t && canControl(t)) { if (!selectedIds.has(t.id)) select(t.id); openTokenMenu(t, e.clientX, e.clientY, 'hud'); }
    else if (t) openTokenMenu(t, e.clientX, e.clientY, 'peek'); // someone else's: just its name, how it looks, and Target
  });

  // Dragging a hero card from the Party tab onto the map places them there.
  viewport.addEventListener('dragover', e => {
    if (me && me.isGM && e.dataTransfer.types.includes('text/x-hero')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }
  });
  viewport.addEventListener('drop', e => {
    const id = e.dataTransfer.getData('text/x-hero');
    if (!id || !state || !me || !me.isGM) return;
    e.preventDefault();
    const m = toMap(e.clientX, e.clientY);
    const p = snap(m.x - state.map.gridSize / 2, m.y - state.map.gridSize / 2, 1);
    send('character:place', { id, x: p.x, y: p.y });
  });

  // ---- moving tokens with the keyboard ----
  const MOVE_KEYS = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0], w: [0, -1], s: [0, 1], a: [-1, 0], d: [1, 0] };
  // The token the keys move: the selected one if it's yours, otherwise (for players) your hero.
  // Letters only move a token you've selected, so S, A and D keep their usual jobs otherwise.
  function keyMoveToken(arrow) {
    const sel = selectedId && state.tokens[selectedId];
    if (sel && canControl(sel)) return sel;
    if (!arrow || !me || me.isGM) return null;
    const hero = characters.find(c => c.tokenId && state.tokens[c.tokenId] && canControl(state.tokens[c.tokenId]));
    return hero ? state.tokens[hero.tokenId] : Object.values(state.tokens).find(t => t.owner === me.id) || null;
  }
  let lastStep = 0;
  function stepToken(t, [dx, dy]) {
    const now = Date.now();
    if (now - lastStep < 110) return; // holding a key doesn't flood the table
    lastStep = now;
    if (paused() && !me.isGM) { toast('The GM has paused the game.'); return; }
    const step = t.size < 1 ? state.map.gridSize / 2 : state.map.gridSize;
    const p = snap(t.x + dx * step, t.y + dy * step, t.size);
    if (!me.isGM) {
      // Same rule as the server: no walking through closed walls.
      const a = tokenCenterOf(t);
      const h = (t.size * state.map.gridSize) / 2;
      if (blockingWalls().some(w => crosses(a.x, a.y, p.x + h, p.y + h, w))) { toast('A wall is in the way.'); return; }
    }
    t.x = p.x;
    t.y = p.y;
    select(t.id);
    renderTokens();
    renderSight();
    send('token:move', { id: t.id, x: p.x, y: p.y });
  }
  function crosses(x1, y1, x2, y2, w) {
    const d = (x2 - x1) * (w.y1 - w.y0) - (y2 - y1) * (w.x1 - w.x0);
    if (Math.abs(d) < 1e-9) return false;
    const t = ((w.x0 - x1) * (w.y1 - w.y0) - (w.y0 - y1) * (w.x1 - w.x0)) / d;
    const u = ((w.x0 - x1) * (y2 - y1) - (w.y0 - y1) * (x2 - x1)) / d;
    return t > 1e-6 && t < 1 - 1e-6 && u >= -1e-6 && u <= 1 + 1e-6;
  }

  // C opens (or closes) a character sheet: the selected token's hero, or your own.
  function toggleMySheet() {
    if (!sheetWin.hidden && !sheetWin.classList.contains('min')) { closeSheet(); return; }
    const sel = selectedId && characters.find(c => c.tokenId === selectedId);
    const mine = characters.filter(c => me && c.owner === me.id);
    const ch = sel || (me && !me.isGM ? (mine.find(c => c.id === sheetId) || mine[0]) : null) || (lastSheetId && characters.find(c => c.id === lastSheetId));
    if (ch) openSheet(ch.id);
    else if (me && me.isGM) { showTab('party'); toast("Click a hero's token first, or pick one in the Party tab.", true); }
    else toast('You have no hero yet.', true);
  }

  // Keyboard shortcuts for the map (ignored while typing).
  const SHORTCUTS = { s: () => setTool('select'), m: () => setTool('ruler'), p: () => setTool('ping'), t: () => setTool('template'), v: () => setTool('reveal'), x: () => setTool('hide'), c: () => toggleMySheet(),
    k: () => { if (me && me.isGM) toggleCodex(); },
    f: () => sceneAction('fit'), h: () => sceneAction('hero'), '\\': () => setSidebar(document.body.classList.contains('sidebar-off')), '+': () => sceneAction('zoom-in'), '=': () => sceneAction('zoom-in'),
    '-': () => sceneAction('zoom-out'), '0': () => sceneAction('zoom-reset'), '?': () => sceneAction('help') };
  // The top floating window that Esc should close: the sheet closes, others minimise. Docked and minimised ones are left alone,
  // and the book pages close themselves.
  function topEscWindow() {
    return [...document.querySelectorAll('.float-win')]
      .filter(w => !w.hidden && w.isConnected && !w.classList.contains('docked') && !w.classList.contains('min') && !w.classList.contains('book-modal') && w.getClientRects().length > 0)
      .sort((a, b) => (Number(b.style.zIndex) || 0) - (Number(a.style.zIndex) || 0))[0] || null;
  }
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && e.target && e.target.closest && e.target.closest('.float-win input, .float-win textarea, .float-win select, #menu input, #menu select')) {
      e.target.blur(); // the next Esc closes the window
      return;
    }
    if (e.target && e.target.closest && e.target.closest('input, textarea, select, [contenteditable]')) return;
    if (document.querySelector('.ask-modal')) return; // a question is open: its own keys only
    if (e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey && !document.querySelector('.overlay:not(.hidden)')) {
      if (!menu.classList.contains('hidden')) { closeMenu(); return; }
      const top = topEscWindow();
      if (top && !wallDraft) {
        e.preventDefault();
        const btn = top.querySelector('.win-close') || top.querySelector('.win-min');
        if (btn) { btn.click(); return; }
      }
      // Nothing floating: a sheet docked in the side panel closes.
      if (!top && !wallDraft && !sheetWin.hidden && sheetWin.classList.contains('docked')) { e.preventDefault(); closeSheet(); return; }
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && me && me.isGM && (tool === 'wall' || tool === 'door')) { e.preventDefault(); undoWalls(); return; }
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey && !document.querySelector('.overlay:not(.hidden)');
    // Players: number keys fire hotbar slots 1-9 and 0.
    if (me && !me.isGM && /^[0-9]$/.test(e.key) && plain) {
      e.preventDefault();
      fireHotbarSlot(e.key === '0' ? 9 : Number(e.key) - 1);
      return;
    }
    // Arrow keys (and WASD) step your token one square.
    const dir = plain && state ? MOVE_KEYS[e.key.length === 1 ? e.key.toLowerCase() : e.key] : null;
    if (dir) {
      const t = keyMoveToken(e.key.startsWith('Arrow'));
      if (t) { e.preventDefault(); stepToken(t, dir); return; }
    }
    if (plain && me && me.isGM) {
      if (e.key === ' ') { e.preventDefault(); sceneAction('pause'); return; }
      if (e.key.toLowerCase() === 'l') { e.preventDefault(); setTool(tool === 'wall' ? 'select' : 'wall'); return; }
      if ((e.key === '[' || e.key === ']') && fogTool() && fogShape === 'brush') {
        brushCells = clamp(brushCells + (e.key === ']' ? 1 : -1), 1, 10);
        local.set('fogBrush', String(brushCells));
        toast(`Fog brush: ${brushCells} square${brushCells > 1 ? 's' : ''} wide.`, true);
        syncToolBar();
        return;
      }
    }
    if (e.key === 'Escape' && wallDraft) { finishWall(); return; }
    if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key && SHORTCUTS[e.key.toLowerCase()] && !document.querySelector('.overlay:not(.hidden)')) {
      e.preventDefault();
      SHORTCUTS[e.key.toLowerCase()]();
      return;
    }
    if (e.key === 'Escape') { closeMenu(); select(null); if (tool !== 'select') setTool('select'); }
    if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId && state) {
      const t = state.tokens[selectedId];
      if (t && me && me.isGM) askConfirm(`Remove "${t.name}" from the map?`, 'Remove').then(ok => { if (ok) send('token:delete', { id: t.id }); });
    }
  });

  window.addEventListener('resize', () => { if (!fitted || !viewTouched) fitted = fitView(); });

  function showPing(m) {
    const p = el('div', 'ping');
    p.style.left = m.x + 'px';
    p.style.top = m.y + 'px';
    p.style.setProperty('--ping', m.color);
    p.append(el('span', '', m.name));
    pingsLayer.append(p);
    setTimeout(() => p.remove(), 2200);
  }

  // ---------- token menu ----------
  const menu = $('#menu');
  let menuToken = null; // { id, x, y } while a token card is open, so it can refresh live
  function closeMenu() { menu.classList.add('hidden'); menu.replaceChildren(); menuToken = null; if (renaming && renaming.key.startsWith('tok:')) renaming = null; }

  function refreshTokenMenu() {
    if (!menuToken || menu.classList.contains('hidden')) return;
    const t = state.tokens[menuToken.id];
    if (!t) return closeMenu();
    const a = document.activeElement;
    if (a && menu.contains(a) && /^(INPUT|SELECT)$/.test(a.tagName)) return; // don't yank a field from under the cursor
    openTokenMenu(t, menuToken.x, menuToken.y);
  }

  function numInput(value, label, min, max) {
    const i = el('input');
    i.type = 'number';
    i.value = value;
    i.placeholder = label;
    i.title = label;
    i.setAttribute('aria-label', label);
    if (min != null) i.min = min;
    if (max != null) i.max = max;
    return i;
  }
  document.addEventListener('pointerdown', e => {
    if (!menu.classList.contains('hidden') && !menu.contains(e.target)) closeMenu();
  });

  function menuButton(label, fn, cls) {
    const b = el('button', cls || '', label);
    b.addEventListener('click', () => { closeMenu(); fn(); });
    return b;
  }

  // The token HUD (right-click): hit points, the usual conditions and quick actions, next to the token.
  // ⋯ (or double-clicking a token) turns it into Token settings: name, colour, size, light, art, owner, remove.
  // The lights a creature can carry (the server's presets): the GM can give any of them, a player their own hero's.
  const CARRIED_LIGHTS = [['candle', 'Candle (5/10 ft)'], ['torch', 'Torch (20/40 ft)'], ['lamp', 'Lamp (15/45 ft)'], ['lantern', 'Hooded lantern (30/60 ft)'],
    ['spell', 'Light spell (20/40 ft)'], ['continual', 'Continual flame (20/40 ft)'], ['darkness', 'Darkness spell (15 ft)']];
  const COMMON_CONDS = ['prone', 'poisoned', 'frightened', 'grappled', 'restrained', 'stunned', 'unconscious', 'concentrating'];
  // What a creature's conditions do to its own rolls, as a one-line reminder on its sheet. The table doesn't roll them
  // for you: Alt-click a roll for advantage, Ctrl-click for disadvantage.
  const COND_ROLLS = {
    blinded: 'disadvantage on attacks',
    frightened: 'disadvantage on attacks and ability checks',
    poisoned: 'disadvantage on attacks and ability checks',
    prone: 'disadvantage on attacks',
    restrained: 'disadvantage on attacks and Dexterity saves',
    invisible: 'advantage on attacks',
    paralyzed: 'fails Strength and Dexterity saves',
    stunned: 'fails Strength and Dexterity saves',
    unconscious: 'fails Strength and Dexterity saves',
    petrified: 'fails Strength and Dexterity saves',
  };
  function condNudge(t) {
    const bits = (t.conditions || []).filter(c => COND_ROLLS[c]).map(c => `${condName(c)}: ${COND_ROLLS[c]}`);
    const ex = t.exhaustion || 0;
    if (ex) bits.push(is2024() ? `Exhaustion ${ex}: −${2 * ex} to every d20 roll` : `Exhaustion ${ex}: disadvantage on ability checks${ex >= 3 ? ', attacks and saves' : ''}`);
    if (!bits.length) return '';
    return `${bits.join(' · ')}. Alt-click a roll for advantage, Ctrl-click for disadvantage.`;
  }
  function openTokenMenu(t, x, y, mode) {
    const prev = menuToken && menuToken.id === t.id ? menuToken : null;
    mode = mode || (prev ? prev.mode : 'hud');
    const allConds = !!(prev && prev.allConds && mode === prev.mode);
    menuToken = { id: t.id, x, y, mode, allConds };
    menu.replaceChildren();
    menu.classList.toggle('hud', mode === 'hud');
    menu.classList.toggle('settings', mode === 'settings');
    menu.classList.toggle('peek', mode === 'peek');
    if (mode === 'settings') tokenSettings(t); else if (mode === 'peek') tokenPeek(t); else tokenHud(t, allConds);
    menu.classList.remove('hidden');
    menu.style.left = '0px';
    menu.style.top = '0px';
    const r = menu.getBoundingClientRect();
    // Beside the token when it's on screen, so the map around it stays in view.
    // (A refresh of the same card stays where it is.)
    const node = document.querySelector(`#tokens .token[data-id="${t.id}"]`);
    const tr = node && node.getBoundingClientRect();
    const onScreen = tr && tr.width && tr.right > 0 && tr.left < window.innerWidth && tr.bottom > 0 && tr.top < window.innerHeight;
    if (onScreen && !(prev && prev.mode === mode)) {
      x = tr.right + 10;
      y = tr.top - 10;
      if (x + r.width > window.innerWidth - 8 && tr.left - r.width - 10 > 8) x = tr.left - r.width - 10;
    }
    menu.style.left = clamp(x, 8, window.innerWidth - r.width - 8) + 'px';
    menu.style.top = clamp(y, 8, window.innerHeight - r.height - 8) + 'px';
    menuToken.x = parseFloat(menu.style.left);
    menuToken.y = parseFloat(menu.style.top);
  }

  function tokenHud(t, allConds) {
    // Name and armour class
    const head = el('div', 'card-head');
    head.append(el('div', 'menu-title', t.name));
    const ac = el('label', 'ac-shield');
    ac.title = 'Armour Class';
    const acInput = numInput(t.ac ?? '', 'Armour Class', 0, 50);
    acInput.addEventListener('change', () => send('token:update', { id: t.id, ac: acInput.value === '' ? null : Number(acInput.value) }));
    ac.append(el('span', '', 'AC'), acInput);
    head.append(ac);
    menu.append(head);
    if (lightingOn()) {
      const c = tokenCenterOf(t);
      const [cls, name, says] = LIGHT_HERE[lightLevelAt(c.x, c.y)];
      const line = el('div', 'light-here ' + cls);
      line.append(el('b', '', name), document.createTextNode(' · ' + says));
      menu.append(line);
    }

    // Hit points
    const hp = t.hp || { cur: 0, max: 0, temp: 0 };
    const hpSec = el('div', 'card-sec');
    hpSec.append(el('div', 'sec-label', 'Hit points'));
    const nums = el('div', 'hp-nums');
    const cur = numInput(hp.max ? hp.cur : '', 'Current', 0, 9999);
    const max = numInput(hp.max || '', 'Max', 0, 9999);
    const temp = numInput(hp.temp || '', 'Temp', 0, 999);
    cur.addEventListener('change', () => send('token:hp', { id: t.id, cur: Number(cur.value) || 0 }));
    max.addEventListener('change', () => send('token:hp', { id: t.id, max: Number(max.value) || 0 }));
    temp.addEventListener('change', () => send('token:hp', { id: t.id, temp: Number(temp.value) || 0 }));
    nums.append(cur, el('span', 'slash', '/'), max, el('span', 'temp-label', 'temp'), temp);
    const quick = el('div', 'hp-quick');
    const amt = numInput('', 'Amount', 0, 9999);
    const apply = kind => {
      const n = Math.round(Number(amt.value));
      if (!(n > 0)) { amt.focus(); return; }
      if (!hp.max) { toast('Set the max hit points first.'); max.focus(); return; }
      send('token:hp', { id: t.id, [kind]: n });
      amt.value = '';
    };
    const dmg = el('button', 'tile dmg', 'Damage');
    const heal = el('button', 'tile heal', 'Heal');
    dmg.addEventListener('click', () => apply('damage'));
    heal.addEventListener('click', () => apply('heal'));
    amt.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); apply(e.shiftKey ? 'heal' : 'damage'); } });
    quick.append(amt, dmg, heal);
    hpSec.append(nums, quick);
    menu.append(hpSec);
    const ds = deathStrip(t);
    if (ds) menu.append(ds);

    // Conditions: the usual ones and any already on, or all of them.
    const condSec = el('div', 'card-sec');
    condSec.append(el('div', 'sec-label', 'Conditions'));
    const active = new Set(t.conditions || []);
    const condGrid = el('div', 'cond-grid');
    const shown = allConds ? Object.keys(CONDITION_INFO) : [...new Set([...COMMON_CONDS, ...Object.keys(CONDITION_INFO).filter(k => active.has(k))])];
    for (const key of shown) {
      const info = CONDITION_INFO[key];
      const b = el('button', 'cond' + (active.has(key) ? ' on' : ''));
      b.append(condIcon(key), el('span', '', info.name));
      b.setAttribute('aria-pressed', String(active.has(key)));
      b.addEventListener('click', () => {
        if (active.has(key)) active.delete(key); else active.add(key);
        send('token:conditions', { id: t.id, conditions: [...active] });
      });
      condGrid.append(b);
    }
    condSec.append(condGrid);
    if (t.conc && active.has('concentrating')) condSec.append(el('p', 'conc-note', `Concentrating on ${t.conc}`));
    const level = t.exhaustion || 0;
    if (allConds || level) {
      const exh = el('div', 'exh');
      const down = el('button', 'step', '−');
      const up = el('button', 'step', '+');
      down.setAttribute('aria-label', 'Less exhaustion');
      up.setAttribute('aria-label', 'More exhaustion');
      down.addEventListener('click', () => send('token:conditions', { id: t.id, exhaustion: Math.max(0, level - 1) }));
      up.addEventListener('click', () => send('token:conditions', { id: t.id, exhaustion: Math.min(6, level + 1) }));
      exh.append(el('span', '', 'Exhaustion'), down, el('b', '', String(level)), up);
      condSec.append(exh);
    }
    const more = el('button', 'link cond-more', allConds ? 'Fewer conditions' : 'All conditions and exhaustion…');
    more.addEventListener('click', () => { menuToken.allConds = !allConds; openTokenMenu(t, menuToken.x, menuToken.y, 'hud'); });
    condSec.append(more);
    menu.append(condSec);

    // Quick actions
    const acts = el('div', 'hud-acts');
    const act = (label, ico, fn, tip) => {
      const b = el('button', 'hud-act');
      b.append(icon(ico), el('span', '', label));
      if (tip) b.title = tip;
      b.addEventListener('click', () => { closeMenu(); fn(); });
      acts.append(b);
    };
    const entry = state.initiative.entries.find(e => e.tokenId === t.id);
    const waiting = (state.initiative.pending || []).some(p => p.tokenId === t.id);
    const heroOfToken = characters.find(c => c.tokenId === t.id);
    if (entry) {
      // Already in the turn order: say where, and jump to it.
      act(`In combat (${entry.value})`, 'action/ready', () => { showTab('init'); flashInitRow(entry.id); }, 'Already in the turn order: show its place');
    } else {
      act(waiting ? 'Roll initiative' : 'Initiative', 'action/ready', () => {
        if (heroOfToken) { send('init:add', { tokenId: t.id, name: t.name }); showTab('init'); return; }
        const mod = tokenInitMod(t);
        if (mod != null) { send('init:add', { tokenId: t.id, name: t.name, mod }); showTab('init'); return; }
        askInitBonus(t);
      }, heroOfToken ? "Roll initiative with the hero's bonus" : 'Roll initiative and add it to the turn order');
    }
    act(targets.has(t.id) ? 'Untarget' : 'Target', 'action/attack', () => toggleTarget(t.id), targets.has(t.id) ? 'Stop targeting it' : 'Make it your target: attacks show Hit or Miss, and damage from the chat applies to it');
    if (me.isGM) act(t.hidden ? 'Reveal' : 'Hide', t.hidden ? 'action/search' : 'action/hide', () => send('token:update', { id: t.id, hidden: !t.hidden }), t.hidden ? 'Reveal to players' : 'Hide from players');
    if (heroOfToken) act('Sheet', 'actors/character', () => openSheet(heroOfToken.id), 'Open the character sheet');
    else if (me.isGM && t.monster) act('Stat block', 'monster', () => openMonsterCard(t.id), 'Its stat block in a small window beside the map');
    const gear = el('button', 'hud-act');
    gear.append(el('b', 'hud-more', '⋯'), el('span', '', 'Settings'));
    gear.title = 'Name, colour, size, light, art' + (me.isGM ? ', owner and remove' : '') + ' · or double-click the token';
    gear.addEventListener('click', () => openTokenMenu(t, menuToken.x, menuToken.y, 'settings'));
    acts.append(gear);
    menu.append(acts);
  }

  // Someone else's token (right-click): its name, how hurt it looks, and Target.
  function tokenPeek(t) {
    const head = el('div', 'card-head');
    head.append(el('div', 'menu-title', t.name));
    menu.append(head);
    const look = hpText(t);
    const conds = (t.conditions || []).map(condName);
    if (look || conds.length) menu.append(el('p', 'peek-look', [look, ...conds].filter(Boolean).join(' · ')));
    const b = el('button', 'tile', targets.has(t.id) ? 'Stop targeting' : 'Target');
    b.type = 'button';
    b.title = 'Your attacks show Hit or Miss against your target';
    b.addEventListener('click', () => { closeMenu(); toggleTarget(t.id); });
    menu.append(b);
  }

  // A token's initiative bonus without asking: what it was placed with, or the Dexterity of its stat block.
  function tokenInitMod(t) {
    if (t.initMod != null) return t.initMod;
    const m = t.monster && monsterById(t.monster);
    return m && Array.isArray(m.abil) ? abilMod(m.abil[1]) : null;
  }
  // A plain token (no stat block): ask for its bonus right in the card.
  function askInitBonus(t) {
    openTokenMenu(t, menuToken ? menuToken.x : 100, menuToken ? menuToken.y : 100, 'hud');
    const row = el('form', 'init-ask');
    const inp = numInput('0', 'Initiative bonus', -20, 20);
    const go = el('button', 'tile small', 'Roll');
    go.type = 'submit';
    row.append(el('span', '', 'Initiative bonus'), inp, go);
    row.addEventListener('submit', e => {
      e.preventDefault();
      send('init:add', { tokenId: t.id, name: t.name, mod: Number(inp.value) || 0 });
      closeMenu();
      showTab('init');
    });
    menu.querySelector('.hud-acts').before(row);
    inp.focus();
    inp.select();
  }

  // Death saves on a hero at 0 hit points: three boxes each way, and the button that rolls one.
  function deathStrip(t) {
    if (!t.hp || !t.hp.max || t.hp.cur > 0 || !t.owner || t.summonedBy) return null;
    const d = t.death || { s: 0, f: 0 };
    const box = el('div', 'death-strip');
    const mine = canControl(t);
    const pips = (n, kind) => {
      const wrap = el('span', 'ds-pips ' + kind);
      for (let i = 0; i < 3; i++) {
        const p = el(mine ? 'button' : 'span', 'ds-pip' + (i < n ? ' on' : ''));
        if (mine) {
          p.type = 'button';
          p.title = kind === 'ok' ? 'Successes (click to set)' : 'Failures (click to set)';
          p.addEventListener('click', () => send('token:death', { id: t.id, s: kind === 'ok' ? (i < d.s ? i : i + 1) : d.s, f: kind === 'bad' ? (i < d.f ? i : i + 1) : d.f }));
        }
        wrap.append(p);
      }
      return wrap;
    };
    const status = d.f >= 3 ? 'Dead' : d.stable ? 'Stable' : 'Dying';
    box.append(el('b', 'ds-status', status), el('span', 'tiny', 'Saves'), pips(d.s, 'ok'), el('span', 'tiny', 'Fails'), pips(d.f, 'bad'));
    if (mine && d.f < 3 && !d.stable) {
      const r = el('button', 'tile small', 'Roll death save');
      r.type = 'button';
      r.addEventListener('click', () => send('token:deathSave', { id: t.id }));
      box.append(r);
    }
    return box;
  }

  function tokenSettings(t) {
    const head = el('div', 'card-head settings-head');
    const back = el('button', 'link back', '‹');
    back.title = 'Back to hit points and conditions';
    back.setAttribute('aria-label', back.title);
    back.addEventListener('click', () => openTokenMenu(t, menuToken.x, menuToken.y, 'hud'));
    const title = el('div', 'menu-title');
    const tname = nameEdit('tok:' + t.id, 'settings-name', t.name, t.name, name => send('token:update', { id: t.id, name }), 'Rename this token');
    title.append(el('span', 'settings-kicker', 'Token settings'), tname);
    head.append(back, title);
    menu.append(head);

    menu.append(menuButton('Rename', () => { const n = title.querySelector('.renamable'); if (n) n._start(); }));

    const colorRow = el('label', 'menu-row');
    colorRow.append(document.createTextNode('Colour'));
    const color = el('input');
    color.type = 'color';
    color.value = t.color;
    color.addEventListener('change', () => send('token:update', { id: t.id, color: color.value }));
    colorRow.append(color);
    menu.append(colorRow);

    const sizeRow = el('label', 'menu-row');
    sizeRow.append(document.createTextNode('Size'));
    const size = el('select');
    [['0.5', 'Tiny'], ['1', 'Medium'], ['2', 'Large'], ['3', 'Huge'], ['4', 'Gargantuan']].forEach(([v, n]) => {
      const o = el('option', '', n);
      o.value = v;
      if (Number(v) === t.size) o.selected = true;
      size.append(o);
    });
    size.addEventListener('change', () => send('token:update', { id: t.id, size: Number(size.value) }));
    sizeRow.append(size);
    menu.append(sizeRow);

    // What it carries and sees by (GM): a light (or a Darkness spell cast on something it holds), darkvision, and
    // blindsight/truesight/Devil's Sight (blank = whatever the hero's sheet or the creature's stat block says).
    const sameLight = (label, name) => !!name && label.split(' (')[0].replace(/ spell$/, '') === name.replace(/ spell$/, '');
    if (me.isGM) {
      const lightRow = el('label', 'menu-row');
      lightRow.append(document.createTextNode('Light'));
      const light = el('select');
      const curLight = t.light ? t.light.name : '';
      [['', 'None'], ...CARRIED_LIGHTS, ['dancing', 'Dancing light (10 ft dim)'], ['daylight', 'Daylight spell (60/120 ft)']].forEach(([v, n]) => {
        const o = el('option', '', n);
        o.value = v;
        if (v ? sameLight(n, curLight) : !curLight) o.selected = true;
        light.append(o);
      });
      if (curLight && ![...light.options].some(o => o.selected)) { const o = el('option', '', `${curLight} (${t.light.bright}/${t.light.dim} ft)`); o.value = '-'; o.disabled = true; o.selected = true; light.append(o); }
      light.addEventListener('change', () => send('token:update', { id: t.id, light: light.value || null }));
      lightRow.append(light);
      // What "from the sheet" comes to: the server works it out for heroes; a creature's stat block says it in words.
      const own = (key, words) => t.owner ? (t[key] || 0) : Math.max(0, ...words.map(w => { const m = new RegExp(w + '\\D{0,12}?(\\d{1,3})', 'i').exec(t.senses || ''); return m ? Number(m[1]) : 0; }));
      const senseRow = (label, key, field, words, tip) => {
        const row = el('label', 'menu-row');
        row.title = tip;
        row.append(document.createTextNode(label));
        const sel = el('select');
        const auto = own(field, words);
        const from = t.owner ? 'Sheet' : t.senses ? 'Stat block' : '';
        [['', !from ? 'None' : t[key] !== undefined ? `${from}'s` : `${from}: ${auto ? auto + ' ft' : 'none'}`], ['0', 'None'], ...[10, 30, 60, 90, 120].map(n => [String(n), n + ' ft'])].forEach(([v, n]) => {
          const o = el('option', '', n);
          o.value = v;
          if ((v === '' && t[key] === undefined) || (v !== '' && String(t[key]) === v)) o.selected = true;
          sel.append(o);
        });
        sel.addEventListener('change', () => send('token:update', { id: t.id, [key]: sel.value === '' ? null : Number(sel.value) }));
        row.append(sel);
        return row;
      };
      menu.append(lightRow,
        senseRow('Darkvision', 'darkvision', 'dv', ['darkvision'], 'Within this range darkness looks like dim light, and dim light like bright. Magical darkness stays dark.'),
        senseRow('Sees any darkness', 'clearSight', 'clear', ['blindsight', 'truesight'], "Blindsight, truesight or Devil's Sight: within this range it sees everything, even in magical darkness."));
    } else if (t.owner === me.id) {
      // Players light their own hero: a candle, torch, lantern, Light or Continual Flame, Darkness, or put it out.
      const lightRow = el('label', 'menu-row');
      lightRow.append(document.createTextNode('My light'));
      const light = el('select');
      const cur = t.light && !t.lightOff ? t.light.name : '';
      [['off', 'Out'], ...CARRIED_LIGHTS.filter(([v]) => v !== 'lamp')].forEach(([v, n]) => {
        const o = el('option', '', n);
        o.value = v;
        if ((v === 'off' && !cur) || (v !== 'off' && sameLight(n, cur))) o.selected = true;
        light.append(o);
      });
      light.addEventListener('change', () => send('token:light', { id: t.id, preset: light.value }));
      lightRow.append(light);
      menu.append(lightRow);
    }

    menu.append(menuButton('Choose token art…', () => openArtPicker({ title: `Art for ${t.name}`, heroesFirst: !t.monster && !!t.owner, onPick: url => send('token:update', { id: t.id, image: url }) })));
    if (t.image) menu.append(menuButton('Remove picture', () => send('token:update', { id: t.id, image: null })));

    if (me.isGM) {
      const ownerRow = el('label', 'menu-row');
      ownerRow.append(document.createTextNode('Controlled by'));
      const owner = el('select');
      renderOwnerSelect(owner, t.owner);
      owner.addEventListener('change', () => send('token:update', { id: t.id, owner: owner.value || null }));
      ownerRow.append(owner);
      menu.append(ownerRow);
      menu.append(el('div', 'menu-sep'));
      menu.append(menuButton('Remove from map', async () => {
        if (await askConfirm(`Remove "${t.name}" from the map?`)) send('token:delete', { id: t.id });
      }, 'danger'));
    }
  }

  function renderOwnerSelect(select, value) {
    if (!state || document.activeElement === select) return;
    const prev = value !== null ? value : select.value;
    select.replaceChildren();
    const none = el('option', '', 'GM only');
    none.value = '';
    select.append(none);
    for (const p of Object.values(state.players)) {
      const o = el('option', '', p.name);
      o.value = p.id;
      select.append(o);
    }
    select.value = prev && state.players[prev] ? prev : '';
  }

  // ---------- uploads ----------
  async function upload(file) {
    if (file.size > 25 * 1024 * 1024) throw new Error('That image is too large (max 25 MB).');
    const res = await fetch('/upload', {
      method: 'POST',
      headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-Upload-Token': uploadToken || '' },
      body: file,
    });
    let body = {};
    try { body = await res.json(); } catch { /* not json */ }
    if (!res.ok) throw new Error(body.error || 'Upload failed.');
    return body.url;
  }

  function pickImage(done) {
    const input = el('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/webp,image/gif';
    input.addEventListener('change', async () => {
      const file = input.files[0];
      if (!file) return;
      try { done(await upload(file)); } catch (err) { toast(err.message); }
    });
    input.click();
  }

  // ---------- token tab ----------
  // Add a token: search the Codex first (a stat block brings its art, hit points, AC and initiative bonus),
  // or make a plain token with any name.
  $('#token-add').addEventListener('click', () => openAddToken());
  function openAddToken() {
    if (!me || !me.isGM || !state) return;
    const { box, close } = openModal('add-token-modal');
    const head = el('div', 'sp-page-head');
    head.append(el('h2', '', 'Add a token'));
    const search = el('input', 'at-search');
    search.type = 'search';
    search.placeholder = 'Goblin, Bandit Captain… or any name';
    search.setAttribute('aria-label', 'A creature from the Codex, or a name for a plain token');
    const results = el('div', 'at-results');
    const detail = el('div', 'at-detail');
    box.append(head, search, results, detail);
    let list = [];
    let picked = null; // a stat block, or 'bare'
    allMonsters().then(l => { list = l || []; draw(); });

    const hitsFor = q => {
      if (!q) return [];
      const starts = [], has = [];
      for (const m of list) {
        const n = m.name.toLowerCase();
        if (n.startsWith(q)) starts.push(m); else if (n.includes(q)) has.push(m);
        if (starts.length >= 8) break;
      }
      return [...starts, ...has].slice(0, 8);
    };
    function draw() {
      const typed = search.value.trim();
      const hits = hitsFor(typed.toLowerCase());
      const rows = hits.map(m => {
        const b = el('button', 'at-hit' + (picked === m ? ' on' : ''));
        b.type = 'button';
        b.append(el('b', '', m.name), el('span', 'hint', `${m.size} ${m.type} · CR ${m.cr}${m.homebrew ? ' · homebrew' : ''}`));
        b.addEventListener('click', () => { picked = m; draw(); });
        return b;
      });
      const bare = el('button', 'at-hit at-bare' + (picked === 'bare' ? ' on' : ''));
      bare.type = 'button';
      bare.append(el('b', '', typed ? `A plain token called “${typed}”` : 'A plain token'), el('span', 'hint', 'No stat block: a name, a colour and a picture'));
      bare.addEventListener('click', () => { picked = 'bare'; draw(); });
      if (typed && !hits.length && list.length) rows.push(el('p', 'hint at-none', 'Nothing in the Codex by that name.'));
      results.replaceChildren(...rows, bare);
      drawDetail();
    }
    function drawDetail() {
      if (!picked) { detail.replaceChildren(el('p', 'hint', 'Type to search the Codex, then pick a creature, or make a plain token.')); return; }
      const hidden = el('input');
      hidden.type = 'checkbox';
      const hiddenRow = el('label', 'check');
      hiddenRow.append(hidden, ' Hidden from players until revealed');
      const go = el('button', 'plaque small', 'Place on map');
      go.type = 'submit';
      const form = el('form', 'stack');
      if (picked !== 'bare') {
        const m = picked;
        hidden.checked = true;
        const sum = el('div', 'at-sum');
        const art = m.token || tokenMap[m.id];
        if (art) { const img = el('img', 'at-art'); img.src = art; img.alt = ''; sum.append(img); }
        sum.append(el('div', '', `${m.name}: AC ${m.ac}, ${m.hp} hit points${m.hd ? ` (${m.hd})` : ''}, initiative ${signed(Array.isArray(m.abil) ? abilMod(m.abil[1]) : 0)}.`));
        const qty = numInput('1', 'How many', 1, 20);
        const qtyRow = el('label', 'field');
        qtyRow.append('How many ', qty);
        const hp = el('select');
        hp.append(new Option(`Average (${m.hp})`, 'avg'), new Option(`Roll ${m.hd || 'them'}`, 'roll'));
        hp.disabled = !m.hd;
        const hpRow = el('label', 'field');
        hpRow.append('Hit points ', hp);
        const init = el('input');
        init.type = 'checkbox';
        const initRow = el('label', 'check');
        initRow.append(init, ' Roll initiative too');
        const row = el('div', 'row');
        row.append(qtyRow, hpRow);
        form.append(sum, row, hiddenRow, initRow, group('btn-row end', go));
        form.addEventListener('submit', e => {
          e.preventDefault();
          placeMonster(m, { qty: clamp(Math.round(Number(qty.value)) || 1, 1, 20), rollHp: hp.value === 'roll', hidden: hidden.checked, init: init.checked });
          close();
        });
      } else {
        const name = el('input');
        name.maxLength = 40;
        name.required = true;
        name.value = search.value.trim();
        const nameRow = el('label', 'field grow');
        nameRow.append('Name ', name);
        const color = el('input');
        color.type = 'color';
        color.value = '#2e5e8a';
        const colorRow = el('label', 'field');
        colorRow.append('Colour ', color);
        const size = el('select');
        for (const [v, t] of [['0.5', 'Tiny'], ['1', 'Small / Medium'], ['2', 'Large'], ['3', 'Huge'], ['4', 'Gargantuan']]) size.append(new Option(t, v, v === '1', v === '1'));
        const sizeRow = el('label', 'field');
        sizeRow.append('Size ', size);
        const owner = el('select');
        renderOwnerSelect(owner, null);
        const ownerRow = el('label', 'field');
        ownerRow.append('Controlled by ', owner);
        const file = el('input');
        file.type = 'file';
        file.accept = 'image/png,image/jpeg,image/webp,image/gif';
        const fileRow = el('label', 'field');
        fileRow.append('Portrait (optional) ', file);
        const r1 = el('div', 'row');
        r1.append(nameRow, colorRow);
        const r2 = el('div', 'row');
        r2.append(sizeRow, ownerRow);
        form.append(r1, r2, fileRow, hiddenRow, group('btn-row end', go));
        form.addEventListener('submit', async e => {
          e.preventDefault();
          if (!name.value.trim()) { name.focus(); return; }
          go.disabled = true;
          try {
            const image = file.files[0] ? await upload(file.files[0]) : null;
            const s = Number(size.value);
            const p = freeSpotNearCenter(s);
            send('token:add', { name: name.value.trim(), color: color.value, size: s, image, x: p.x, y: p.y, owner: owner.value || null, hidden: hidden.checked });
            close();
          } catch (err) {
            toast(err.message);
            go.disabled = false;
          }
        });
      }
      detail.replaceChildren(form);
    }
    search.addEventListener('input', () => { picked = null; draw(); });
    search.addEventListener('keydown', e => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const first = hitsFor(search.value.trim().toLowerCase())[0];
      picked = first || 'bare';
      draw();
      const f = detail.querySelector('input:not([type=checkbox]):not([type=file]), button[type=submit]');
      if (f) f.focus();
    });
    draw();
    queueMicrotask(() => search.focus());
  }

  // Place new tokens in the middle of the screen, spiralling outwards so they don't stack.
  function freeSpotNearCenter(size) {
    const g = state.map.gridSize;
    const c = viewCenterOnMap();
    const start = snap(c.x - (size * g) / 2, c.y - (size * g) / 2, size);
    // Spots handed out in the last few seconds count too: the server may not have answered yet.
    const now = Date.now();
    recentSpots = recentSpots.filter(s => now - s.at < 3000);
    const taken = [...Object.values(state.tokens), ...recentSpots];
    const overlaps = (x, y) => taken.some(t => {
      const a = t.size * g, b = size * g;
      return x < t.x + a - 1 && t.x < x + b - 1 && y < t.y + a - 1 && t.y < y + b - 1;
    });
    const remember = p => { recentSpots.push({ x: p.x, y: p.y, size, at: now }); return p; };
    const step = Math.max(1, size) * g;
    for (let ring = 0; ring < 8; ring++) {
      for (let dx = -ring; dx <= ring; dx++) {
        for (let dy = -ring; dy <= ring; dy++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
          const x = start.x + dx * step, y = start.y + dy * step;
          if (!overlaps(x, y)) return remember({ x, y });
        }
      }
    }
    return remember(start);
  }
  let recentSpots = [];

  function renderTokenList() {
    const list = $('#token-list');
    const tokens = Object.values(state.tokens).sort((a, b) => a.name.localeCompare(b.name));
    if (!tokens.length) {
      list.replaceChildren(el('li', 'empty', 'The map is empty. Place a token above.'));
      return;
    }
    list.replaceChildren(...tokens.map(t => {
      const li = el('li');
      const dot = el('span', 'dot');
      dot.style.background = t.color;
      if (t.image) dot.style.backgroundImage = `url("${t.image}")`;
      const name = el('span', 't-name', t.name);
      const owner = el('span', 't-owner', t.hidden ? 'hidden' : t.owner && state.players[t.owner] ? state.players[t.owner].name : 'GM');
      const find = el('button', 'icon-btn', 'Find');
      find.title = 'Center the map on this token';
      find.addEventListener('click', () => {
        const s = t.size * state.map.gridSize;
        centerOn(t.x + s / 2, t.y + s / 2);
        select(t.id);
      });
      li.append(dot, name, owner, find);
      if (canControl(t)) {
        const more = el('button', 'icon-btn', '•••');
        more.title = 'Token options';
        more.addEventListener('click', ev => {
          ev.stopPropagation();
          const r = more.getBoundingClientRect();
          openTokenMenu(t, r.left - 160, r.bottom + 4, 'hud');
        });
        li.append(more);
      }
      return li;
    }));
  }

  // ---------- dice & chat ----------
  function modSuffix() {
    const mod = Math.round(Number($('#dice-mod').value) || 0);
    return mod ? (mod > 0 ? '+' : '') + mod : '';
  }
  document.querySelectorAll('.step').forEach(b => b.addEventListener('click', () => {
    const input = $('#dice-mod');
    input.value = clamp((Math.round(Number(input.value)) || 0) + Number(b.dataset.step), -20, 20);
  }));
  // Secret rolls made visible: while the tray's switch is on, a lit Secret badge sits on the sheet and the hotbar
  // (click it to roll openly again). The GM's stat-block card shows its own switch the same way.
  function syncSecretBadges() {
    const on = $('#dice-private').checked;
    for (const b of document.querySelectorAll('.secret-badge.tray-secret')) b.hidden = !on;
    const sb = $('#sb-secret').checked;
    const mb = $('#mon-secret');
    mb.classList.toggle('on', sb);
    mb.textContent = sb ? 'Secret' : 'Open';
    mb.title = sb ? 'Stat block rolls are secret: only you see them. Click to roll openly.' : 'Stat block rolls are seen by everyone. Click to make them secret.';
  }
  function secretBadge() {
    const b = el('button', 'secret-badge tray-secret on', 'Secret');
    b.type = 'button';
    b.title = 'Your rolls are secret: only you and the GM see them. Click to roll openly.';
    b.hidden = !$('#dice-private').checked;
    b.addEventListener('click', e => { e.stopPropagation(); $('#dice-private').checked = false; syncSecretBadges(); });
    return b;
  }
  $('#dice-private').addEventListener('change', syncSecretBadges);
  $('#sb-secret').addEventListener('change', syncSecretBadges);
  $('#sheet-secret').addEventListener('click', () => { $('#dice-private').checked = false; syncSecretBadges(); });
  $('#mon-secret').addEventListener('click', () => { $('#sb-secret').checked = !$('#sb-secret').checked; syncSecretBadges(); });
  syncSecretBadges();
  $('.tray').addEventListener('click', e => {
    const b = e.target.closest('button[data-die], button[data-adv]');
    if (!b) return;
    const priv = $('#dice-private').checked;
    if (b.dataset.die) send('roll', { expr: `1d${b.dataset.die}${modSuffix()}`, private: priv });
    else if (b.dataset.adv) {
      send('roll', { expr: `2d20${b.dataset.adv}1${modSuffix()}`, label: b.dataset.adv === 'kh' ? 'Advantage' : 'Disadvantage', private: priv });
    }
  });

  $('#chat-form').addEventListener('submit', e => {
    e.preventDefault();
    const input = $('#chat-input');
    const text = input.value.trim();
    if (!text) return;
    const m = text.match(/^\/(r|roll|gr|gmroll)\s+(.+)$/i);
    if (m) {
      // "/r 1d20+5 Perception" → label is anything after the dice
      const [, cmd, rest] = m;
      const dm = rest.match(/^([0-9d%khl+\-\s]+?)(?:\s+([^0-9+\-].*))?$/i);
      const expr = dm ? dm[1] : rest;
      const label = dm && dm[2] ? dm[2] : '';
      const priv = /^g/i.test(cmd) || $('#dice-private').checked;
      send('roll', { expr, label, private: priv });
    } else if (/^\/(r|roll|gr|gmroll)$/i.test(text)) {
      toast('Add dice after the command, like /r 1d20+5');
      return;
    } else {
      resolveChatLinks(text).then(r => send('chat', r.links.length ? { text: r.text, links: r.links } : { text: r.text }));
    }
    rememberChat(text);
    input.value = '';
  });

  // Ctrl+↑ / Ctrl+↓ (or ↑ / ↓ in an empty box) step through what you typed before.
  let chatHistory = [];
  try { chatHistory = JSON.parse(local.get('chatHistory') || '[]'); } catch { chatHistory = []; }
  if (!Array.isArray(chatHistory)) chatHistory = [];
  let chatPos = chatHistory.length;
  let chatDraft = '';
  function rememberChat(text) {
    if (chatHistory[chatHistory.length - 1] !== text) chatHistory.push(text);
    chatHistory = chatHistory.slice(-50);
    local.set('chatHistory', JSON.stringify(chatHistory));
    chatPos = chatHistory.length;
    chatDraft = '';
  }
  $('#chat-input').addEventListener('keydown', e => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    const input = e.target;
    const browsing = chatPos < chatHistory.length;
    if (!e.ctrlKey && !e.metaKey && input.value && !browsing) return;
    if (!chatHistory.length) return;
    e.preventDefault();
    if (!browsing) chatDraft = input.value;
    chatPos = clamp(chatPos + (e.key === 'ArrowUp' ? -1 : 1), 0, chatHistory.length);
    input.value = chatPos === chatHistory.length ? chatDraft : chatHistory[chatPos];
    input.setSelectionRange(input.value.length, input.value.length);
  });
  $('#chat-input').addEventListener('input', () => { chatPos = chatHistory.length; });

  $('#log-clear').addEventListener('click', async () => {
    if (await askConfirm('Clear the dice and chat log for everyone?')) send('log:clear');
  });

  function timeStr(ts) {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  // Pause / continue notices in a row, and any notice repeated word for word, fold into one line:
  // the latest shows, with a count, and hovering lists the ones before it. News (level-ups, new heroes) always gets its own line.
  const FOLDABLE = /^(The GM paused the game\.|The game continues\.)$/;
  function appendLog(entry) {
    const last = logEl.lastElementChild;
    const prev = last && last._sys ? last._sys[last._sys.length - 1] : null;
    if (entry.type === 'system' && prev !== null && (prev === entry.text || (FOLDABLE.test(prev) && FOLDABLE.test(entry.text)))) {
      const s = last._sys;
      s.push(entry.text);
      last.querySelector('.sys-text').textContent = entry.text;
      const more = last.querySelector('.sys-more');
      more.textContent = `+${s.length - 1}`;
      more.hidden = false;
      last.title = s.slice(-12).join('\n') + (s.length > 12 ? `\n(and ${s.length - 12} earlier)` : '');
      return last;
    }
    const div = logEntryEl(entry);
    logEl.append(div);
    return div;
  }

  function noteUnread() {
    // Only while the chat is folded away with the sidebar.
    if (!document.body.classList.contains('sidebar-off') || !$('#chat-win').closest('#panel')) return;
    const b = $('#sidebar-toggle .unread');
    b.textContent = String(Math.min(99, (Number(b.textContent) || 0) + 1));
    b.hidden = false;
    // Narrow screens have no edge tab: a dot on the rail tab that opens the panel (with the chat) instead.
    const tabBtn = $(`#tabs [data-tab="${local.get('tab') || 'init'}"]`) || $('#tabs [data-tab=party]');
    if (tabBtn && tabBtn.dataset.tab !== 'bestiary') tabBtn.classList.add('notify', 'notify-chat');
  }

  // Hide or show the sidebar (the button on the map's right edge, or the \ key).
  function setSidebar(on) {
    document.body.classList.toggle('sidebar-off', !on);
    const b = $('#sidebar-toggle');
    b.firstChild.textContent = on ? '›' : '‹';
    const label = on ? 'Hide the sidebar' : 'Show the sidebar';
    b.title = label + ' · \\';
    b.setAttribute('aria-label', label);
    b.setAttribute('aria-expanded', String(on));
    if (on) {
      const u = b.querySelector('.unread'); u.hidden = true; u.textContent = '';
      document.querySelectorAll('#tabs button.notify-chat').forEach(x => x.classList.remove('notify', 'notify-chat'));
    }
    // Below 1200 px the panel opens over the map and starts folded each time, so that choice isn't remembered.
    if (!narrowPanel.matches) local.set('sidebarOff', on ? '' : '1');
    window.dispatchEvent(new Event('resize'));
  }
  const narrowPanel = window.matchMedia('(max-width: 1200px)');
  $('#sidebar-toggle').addEventListener('click', () => setSidebar(document.body.classList.contains('sidebar-off')));
  if (local.get('sidebarOff') || narrowPanel.matches) setSidebar(false);
  narrowPanel.addEventListener('change', e => setSidebar(e.matches ? false : !local.get('sidebarOff')));

  // ---- chat cards that act: apply damage, roll the damage of an attack, a concentration save, a cast spell ----
  const applied = new Map(); // "entryId:tokenId" → what was applied, so a card shows it after a redraw
  // Is this token one whose hit points this person can change?
  const mayChange = id => { const t = state && state.tokens[id]; return !!(t && t.hp !== null && canControl(t)); };
  // Damage resistances, immunities and vulnerabilities a monster has to this damage type (the GM's hint for ½ or ×2).
  function resistNote(t, label) {
    const m = me && me.isGM && t && t.monster && monsterById(t.monster);
    const type = (String(label || '').match(new RegExp(`\\((${DAMAGE_TYPES.join('|')})\\)`, 'i')) || [])[1];
    if (!m || !type) return '';
    const has = txt => new RegExp(`\\b${type}\\b`, 'i').test(String(txt || ''));
    return has(m.immune) ? 'immune' : has(m.resist) ? 'resists' : has(m.vuln) ? 'vulnerable' : '';
  }
  // Apply buttons for a damage or healing roll: one row per target, or (for the GM) the picked tokens.
  function applyRows(e) {
    const heal = e.kind === 'heal';
    const wrap = el('div', 'apply');
    const amounts = heal ? [['Heal', 1, 'heal']] : [['Damage', 1, 'damage'], ['½', 0.5, 'damage'], ['×2', 2, 'damage'], ['Heal', 1, 'heal']];
    const row = (t, name, onApply, note) => {
      const r = el('div', 'apply-row');
      r.append(el('span', 'apply-name', name));
      if (note) r.append(el('i', 'apply-note', note));
      const done = t && applied.get(`${e.id}:${t.id}`);
      if (done) { r.append(el('span', 'apply-done', done)); return r; }
      for (const [txt, k, kind] of amounts) {
        const b = el('button', 'tile small' + (kind === 'heal' ? ' heal' : ' dmg'), txt);
        b.type = 'button';
        const n = Math.max(k < 1 ? 0 : 1, Math.floor(e.total * k));
        b.title = `${kind === 'heal' ? 'Heal' : 'Deal'} ${n}`;
        b.addEventListener('click', () => onApply(n, kind, r));
        r.append(b);
      }
      return r;
    };
    const mark = (r, ids, n, kind) => {
      const text = kind === 'heal' ? `+${n} ✓` : `−${n} ✓`;
      for (const id of ids) applied.set(`${e.id}:${id}`, text);
      r.querySelectorAll('button').forEach(b => b.remove());
      r.append(el('span', 'apply-done', text));
    };
    const ts = (e.targets || []).filter(x => mayChange(x.id));
    for (const x of ts) {
      const t = state.tokens[x.id];
      wrap.append(row(t, x.name, (n, kind, r) => {
        send('hp:apply', { items: [{ id: x.id, amount: n, kind }], crit: !!e.crit2, label: e.label });
        mark(r, [x.id], n, kind);
      }, resistNote(t, e.label)));
    }
    if (!e.targets && me && me.isGM) {
      // No targets: the GM applies it to whatever tokens are picked when they click.
      wrap.append(row(null, 'Picked tokens', (n, kind, r) => {
        const ids = [...selectedIds].filter(mayChange);
        if (!ids.length) { toast('Pick the tokens first: click one, or Shift-click several.', true); return; }
        send('hp:apply', { items: ids.map(id => ({ id, amount: n, kind })), crit: !!e.crit2, label: e.label });
        toast(`${kind === 'heal' ? 'Healed' : 'Dealt'} ${n} to ${ids.map(id => state.tokens[id].name).join(', ')}.`, true);
      }));
    }
    return wrap.childElementCount ? wrap : null;
  }
  // The targets an attack was rolled against: Hit or Miss each (with the AC, when this person may know it).
  function targetLine(e) {
    const line = el('div', 'roll-targets');
    for (const x of e.targets) {
      const chip = el('span', 'rt' + (x.hit === true ? ' hit' : x.hit === false ? ' miss' : ''));
      chip.append(el('span', '', x.name));
      if (x.hit !== undefined) chip.append(el('b', '', x.hit ? 'Hit' : 'Miss'));
      if (x.ac != null) chip.append(el('small', '', `AC ${x.ac}`));
      line.append(chip);
    }
    return line;
  }
  // "Roll damage" under an attack: the attacker (or the GM) rolls it against the same targets; doubled on a natural 20.
  function attackFollowUp(e) {
    if (!e.dmg || !me || !(me.isGM || e.fromId === me.id)) return null;
    const row = el('div', 'roll-next');
    // The damage goes against the same targets (a miss too: the GM may rule otherwise, and Apply is theirs to press).
    const ids = (e.targets || []).map(x => x.id);
    const crit = e.crit === 'nat20';
    const allMissed = !!(e.targets && e.targets.length && e.targets.every(x => x.hit === false));
    const b = el('button', crit ? 'plaque small' : allMissed ? 'link' : 'tile small', crit ? `Roll critical damage (${critExpr(e.dmg)})` : `Roll damage (${e.dmg})`);
    b.type = 'button';
    b.addEventListener('click', ev => doRoll({ expr: e.dmg, label: e.dmgLabel || 'Damage (damage)', kind: 'damage', targets: e.targets ? ids : undefined, crit, secret: !!e.private }, ev));
    row.append(b);
    return row;
  }
  // The Constitution save a concentrating creature makes when it takes damage.
  function concSaveButton(e) {
    const t = state && state.tokens[e.tokenId];
    if (!t || !canControl(t)) return null;
    const ch = characters.find(c => c.tokenId === t.id);
    let mod = 0, dice = '';
    if (ch) { const s = SheetCalc.calc(ch).saves.find(x => x.ability === 'CON'); if (s) { mod = s.mod; dice = s.dice || ''; } }
    else {
      const m = monsterById(t.monster);
      const save = m && String(m.saves || '').match(/\bCon\s*([+-]\d+)/i);
      mod = save ? Number(save[1]) : m && m.abil ? abilMod(m.abil[2]) : 0;
    }
    const b = rollButton(`Roll CON save ${signed(mod)}`, `1d20${signed(mod)}${dice}`, `${t.name}: CON save (concentration)`, !!t.hidden && me.isGM, { kind: '', conc: t.id, dc: e.dc });
    b.classList.add('tile', 'small');
    return b;
  }
  // A spell cast from a sheet: what, at which level, the save or attack, and its damage or healing to roll.
  function castCard(e, div) {
    div.classList.add('log-card');
    const lvl = e.level ? (e.level > e.base ? `at ${ordinal(e.level)} level` : `${ordinal(e.level)} level`) : 'cantrip';
    div.append(el('div', 'card-title', `${e.caster} casts ${e.spell}`));
    div.append(el('div', 'card-kind', [lvl, e.save, e.conc ? 'concentration' : ''].filter(Boolean).join(' · ')));
    const ch = characters.find(c => c.id === e.charId);
    const mine = me && (me.isGM || e.fromId === me.id || (ch && canEditChar(ch)));
    if (!mine) return;
    const row = el('div', 'roll-next');
    const what = `${e.caster}: ${e.spell} (${e.dmgKind === 'heal' ? 'healing' : e.dmgType || 'damage'})`;
    if (e.attack != null) row.append(withDamage(rollButton(`Spell attack ${signed(e.attack)}`, `1d20${signed(e.attack)}${e.attackDice || ''}`, `${e.caster}: ${e.spell} (attack)`), e.dmg, what));
    if (e.dmg) row.append(rollButton(`${e.dmgKind === 'heal' ? 'Roll healing' : 'Roll damage'} (${e.dmg})`, e.dmg, what, undefined, { kind: e.dmgKind === 'heal' ? 'heal' : 'damage' }));
    row.querySelectorAll('.rollable').forEach(b => b.classList.add('tile', 'small'));
    if (row.childElementCount) div.append(row);
  }

  function logEntryEl(e) {
    const div = el('div', `log-entry log-${e.type}`);
    if (e.type === 'conc') {
      div.classList.add('log-card');
      div.append(el('div', 'card-title', `${e.name}: concentration save, DC ${e.dc}`));
      if (e.spell) div.append(el('div', 'card-kind', `to keep ${e.spell} going`));
      const b = concSaveButton(e);
      if (b) { const row = el('div', 'roll-next'); row.append(b); div.append(row); }
      return div;
    }
    if (e.type === 'system') {
      div._sys = [e.text];
      div.append(el('span', 'sys-text', e.text));
      const more = el('span', 'sys-more');
      more.hidden = true;
      div.append(more);
      return div;
    }
    if (e.private) div.classList.add('private');
    const head = el('div', 'log-head');
    const who = el('span', 'log-who');
    const dot = el('span', 'dot');
    dot.style.background = e.color;
    who.append(dot, document.createTextNode(e.from));
    head.append(who);
    if (e.type === 'roll') head.append(el('span', 'log-label', e.label || 'rolled'));
    if (e.private) head.append(el('span', 'secret-tag', 'secret'));
    head.append(el('span', 'log-time', timeStr(e.ts)));
    div.append(head);

    if (e.type === 'chat') {
      if (e.text) div.append(el('div', 'log-text', e.text));
      for (const l of e.links || []) div.append(linkChip(l, e.from));
    } else if (e.type === 'cast') {
      castCard(e, div);
    } else if (e.type === 'card') {
      div.classList.add('log-card');
      div.append(el('div', 'card-title', e.title));
      div.append(el('div', 'card-kind', [e.kind, e.source].filter(Boolean).join(' · ')));
      const body = el('div', 'log-text');
      body.append(diceText(e.text || '', k => `${e.title} (${k})`));
      div.append(body);
    } else if (e.type === 'roll') {
      const body = el('div', 'roll-body');
      const detail = el('div', 'roll-detail');
      e.pieces.forEach((p, i) => {
        if (i > 0 || p.sign < 0) detail.append(el('span', '', p.sign < 0 ? '−' : '+'));
        if (!p.rolls) { detail.append(el('span', '', p.text)); return; }
        detail.append(el('span', '', p.text));
        p.rolls.forEach(r => {
          const d = el('span', 'die', String(r.r));
          if (!r.kept) d.classList.add('dropped');
          else if (r.max) d.classList.add('max');
          else if (r.min) d.classList.add('min');
          detail.append(d);
        });
      });
      const wrap = el('div', 'roll-total-wrap');
      const total = el('div', 'roll-total', String(e.total));
      if (e.crit) total.classList.add(e.crit);
      if (e.crit === 'nat20') wrap.append(el('span', 'seal'));
      wrap.append(total);
      body.append(detail, wrap);
      div.append(body);
      if (e.crit) div.append(el('div', `crit-tag ${e.crit}`, e.crit === 'nat20' ? 'Natural 20!' : 'Natural 1'));
      if (e.note) div.append(el('div', 'roll-note', e.note));
      if (e.targets && e.kind === 'attack') div.append(targetLine(e));
      if (e.kind === 'attack') { const f = attackFollowUp(e); if (f) div.append(f); }
      if (e.kind === 'damage' || e.kind === 'heal') {
        if (e.crit2) div.append(el('div', 'roll-note', 'Critical hit'));
        const a = state && applyRows(e);
        if (a) div.append(a);
        else if (e.targets) div.append(el('div', 'roll-note', `On ${e.targets.map(x => x.name).join(', ')}`));
      }
    }
    return div;
  }

  // ---------- initiative ----------
  // ---------- combat strip across the top of the map ----------
  let lastTurnId = null;
  let lastAskMe = '';
  function renderCombatStrip() {
    const strip = $('#combat-strip');
    const ini = state.initiative;
    const wasHidden = strip.hidden;
    if (!ini.entries.length && !(ini.pending || []).length) {
      strip.hidden = true;
      lastTurnId = null;
      if (!wasHidden && !viewTouched) fitted = fitView();
      return;
    }
    strip.hidden = false;
    const cur = ini.entries.find(e => e.id === ini.currentId);
    const mineNow = cur && me && !me.isGM && (cur.owner === me.id || (cur.tokenId && state.tokens[cur.tokenId] && state.tokens[cur.tokenId].owner === me.id));

    // A nudge when it becomes your turn.
    if (cur && cur.id !== lastTurnId) {
      if (lastTurnId !== null && mineNow) toast(`It's your turn, ${cur.name}!`, true);
      lastTurnId = cur.id;
      strip.classList.remove('turn-flash');
      void strip.offsetWidth;
      strip.classList.add('turn-flash');
    }

    const round = el('div', 'cs-round');
    round.append(el('span', 'tiny', 'Round'), el('b', '', String(ini.round)));
    const list = el('div', 'cs-list');
    for (const e of ini.entries) {
      const t = e.tokenId && state.tokens[e.tokenId];
      const b = el('button', 'cs-entry' + (e.id === ini.currentId ? ' current' : '') + (e.hidden ? ' hidden-entry' : ''));
      b.type = 'button';
      b.title = `${e.name} · initiative ${e.value}${t ? ' · click to find on the map' : ''}`;
      const face = el('span', 'cs-face');
      if (t && t.image) face.style.backgroundImage = `url("${t.image}")`;
      else { face.textContent = initials(e.name); if (t) face.style.backgroundColor = t.color; }
      const look = t && (t.hp && t.hp.max ? (t.hp.cur <= 0 ? 'down' : '') : t.hpState === 'down' ? 'down' : '');
      if (look === 'down') b.classList.add('down');
      b.append(face, el('span', 'cs-name', e.name), el('span', 'cs-init', String(e.value)));
      if (t) b.addEventListener('click', () => { const s = t.size * state.map.gridSize; centerOn(t.x + s / 2, t.y + s / 2); select(t.id); viewTouched = true; });
      list.append(b);
    }
    const ctrls = el('div', 'cs-ctrls');
    if (me && me.isGM) {
      const prev = el('button', 'tile', '◀');
      prev.title = 'Previous turn';
      prev.setAttribute('aria-label', 'Previous turn');
      prev.addEventListener('click', () => send('init:prev'));
      const next = el('button', 'plaque small', 'Next turn');
      next.addEventListener('click', () => send('init:next'));
      ctrls.append(prev, next);
    } else if (mineNow && state.options && state.options.playersEndTurn) {
      const end = el('button', 'plaque small', 'End my turn');
      end.addEventListener('click', () => send('init:next'));
      ctrls.append(end);
    }
    strip.classList.toggle('my-turn', !!mineNow);
    // Under the strip: who still has to roll, and what to remember about whoever is up.
    const under = el('div', 'cs-under');
    const pend = el('div', 'init-pending');
    renderPending(pend, true);
    const askMe = (ini.pending || []).filter(p => me && p.owner === me.id && state.tokens[p.tokenId]).map(p => p.tokenId).join();
    if (askMe && askMe !== lastAskMe) toast('Roll for initiative! Press the button at the top of the map.', true);
    lastAskMe = askMe;
    if (!pend.hidden) under.append(pend);
    const curTok = cur && cur.tokenId && state.tokens[cur.tokenId];
    if (curTok) {
      const bits = (curTok.conditions || []).map(c => (c === 'concentrating' && curTok.conc ? `Concentrating (${curTok.conc})` : condName(c)));
      if (curTok.exhaustion) bits.push(`Exhaustion ${curTok.exhaustion}`);
      if (curTok.death && curTok.hp && curTok.hp.cur <= 0) bits.push(curTok.death.stable ? 'Stable' : curTok.death.f >= 3 ? 'Dead' : `Death saves ${curTok.death.s}✓ ${curTok.death.f}✗`);
      else if (curTok.hp && curTok.hp.max && curTok.hp.cur <= 0 && curTok.owner && !curTok.summonedBy) bits.push('At 0 hit points: roll a death save');
      if (bits.length) under.append(el('div', 'cs-remind', `${cur.name}: ${bits.join(' · ')}`));
    }
    strip.replaceChildren(round, list, ctrls);
    if (under.childElementCount) strip.append(under);
    const curEl = list.querySelector('.current');
    if (curEl) list.scrollLeft = curEl.offsetLeft - list.clientWidth / 2 + curEl.offsetWidth / 2;
    if (wasHidden && !viewTouched) fitted = fitView();
  }
  $('#combat-strip').addEventListener('pointerdown', e => e.stopPropagation());
  $('#combat-strip').addEventListener('dblclick', e => e.stopPropagation());

  let wasInCombat = null;
  function renderInit() {
    const ini = state.initiative;
    renderCombatStrip();
    renderPause();
    if (me && me.isGM) { followMonsterTurn(); renderMonsterCard(); }
    if (me && me.isGM) setField('#opt-end-turn', !!(state.options && state.options.playersEndTurn));
    $('#round').textContent = ini.round;
    $('#init-empty').hidden = ini.entries.length > 0;
    // Players: outside combat the Initiative tab is empty, so they sit on Party; when combat starts the tab gets a mark.
    const inCombat = ini.entries.length > 0 || (ini.pending || []).length > 0;
    if (me && !me.isGM && inCombat !== wasInCombat) {
      const onInit = $('#tab-init').classList.contains('active');
      if (!inCombat && onInit) showTab('party');
      if (inCombat && wasInCombat !== null && !onInit) $('#tabs [data-tab=init]').classList.add('notify');
      if (!inCombat) $('#tabs [data-tab=init]').classList.remove('notify');
      wasInCombat = inCombat;
    }
    renderPending($('#init-pending'), false);
    $('#init-start').hidden = !(me && me.isGM);
    $('#init-start').textContent = ini.entries.length ? 'Add to combat…' : 'Start combat…';
    const list = $('#init-list');
    // Don't redraw from under a total being typed in.
    if (document.activeElement && document.activeElement.classList.contains('init-edit') && list.contains(document.activeElement)) return;
    list.replaceChildren(...ini.entries.map(entry => {
      const li = el('li');
      li.dataset.id = entry.id;
      if (entry.id === ini.currentId) li.classList.add('current');
      if (entry.hidden) li.classList.add('hidden-entry');
      const etok = entry.tokenId && state.tokens[entry.tokenId];
      if (etok && etok.hp && etok.hp.max && etok.hp.cur <= 0 && !(etok.owner && !etok.summonedBy)) li.classList.add('out');
      const editable = !!(me && me.isGM); // only the GM changes the order once it's rolled

      const value = el(editable ? 'button' : 'span', 'init-value', String(entry.value));
      if (editable) {
        value.title = 'Change the initiative total';
        value.addEventListener('click', () => {
          // Typed in place: Enter keeps it, Esc leaves it.
          const inp = numInput(entry.value, `Initiative for ${entry.name}`, -50, 100);
          inp.className = 'init-edit';
          value.replaceWith(inp);
          inp.focus();
          inp.select();
          let done = false;
          const finish = keep => {
            if (done) return;
            done = true;
            if (keep && inp.value.trim() !== '' && Number.isFinite(Number(inp.value)) && Number(inp.value) !== entry.value) send('init:update', { id: entry.id, value: Number(inp.value) });
            else renderInit();
          };
          inp.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); finish(true); } else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); finish(false); } });
          inp.addEventListener('blur', () => finish(true));
        });
      }
      const name = el('span', 'init-name');
      const title = el('span', 'init-title', entry.name);
      if (entry.hidden) title.append(el('small', '', 'hidden'));
      name.append(title);
      const tok = entry.tokenId && state.tokens[entry.tokenId];
      if (tok) {
        const bits = [];
        const h = hpText(tok);
        if (h) {
          const look = tok.hp && tok.hp.max ? (tok.hp.cur <= 0 ? 'down' : tok.hp.cur <= tok.hp.max / 2 ? 'bloodied' : '') : tok.hpState;
          const span = el('span', 'init-hp ' + (look || ''), h);
          bits.push(span);
        }
        if (tok.ac != null) bits.push(el('span', 'init-ac', `AC ${tok.ac}`));
        const conds = (tok.conditions || []).map(condName);
        if (tok.exhaustion) conds.push(`Exhaustion ${tok.exhaustion}`);
        if (conds.length) bits.push(el('span', 'init-conds', conds.join(', ')));
        if (bits.length) {
          const sub = el('span', 'init-sub');
          sub.append(...bits);
          name.append(sub);
        }
      }
      if (tok) {
        name.classList.add('clickable');
        name.title = 'Show on map';
        name.addEventListener('click', () => {
          const s = tok.size * state.map.gridSize;
          centerOn(tok.x + s / 2, tok.y + s / 2);
          select(tok.id);
        });
      }
      li.append(value, name);
      const acts = el('span', 'init-acts');
      li.append(acts);

      if (me && me.isGM) {
        // Reaction used this round (comes back at its turn), and a legendary creature's actions between turns.
        const leg = legendaryCount(tok);
        if (leg) {
          const pips = el('span', 'leg-pips');
          pips.title = `Legendary actions: ${leg - (entry.legUsed || 0)} of ${leg} left (they come back at its turn). Click to spend or give back.`;
          for (let i = 0; i < leg; i++) {
            const p = el('button', 'leg-pip' + (i < (entry.legUsed || 0) ? ' used' : ''));
            p.type = 'button';
            p.setAttribute('aria-label', pips.title);
            p.addEventListener('click', () => send('init:update', { id: entry.id, legUsed: i < (entry.legUsed || 0) ? i : i + 1 }));
            pips.append(p);
          }
          name.append(pips);
        }
        const re = el('button', 'icon-btn react' + (entry.reaction ? ' used' : ''), '⟲');
        re.title = entry.reaction ? 'Reaction used this round (click to give it back)' : 'Reaction ready (click when it is used)';
        re.setAttribute('aria-label', re.title);
        re.addEventListener('click', () => send('init:update', { id: entry.id, reaction: !entry.reaction }));
        acts.append(re);
        const turn = el('button', 'icon-btn', '▶');
        turn.title = "Make it this combatant's turn";
        turn.addEventListener('click', () => send('init:setTurn', { id: entry.id }));
        const up = el('button', 'icon-btn', '▲');
        up.title = 'Move up';
        up.addEventListener('click', () => send('init:move', { id: entry.id, dir: -1 }));
        const down = el('button', 'icon-btn', '▼');
        down.title = 'Move down';
        down.addEventListener('click', () => send('init:move', { id: entry.id, dir: 1 }));
        const vis = el('button', 'icon-btn', entry.hidden ? '◌' : '◉');
        vis.title = entry.hidden ? 'Reveal to players' : 'Hide from players';
        vis.setAttribute('aria-label', vis.title);
        vis.addEventListener('click', () => send('init:update', { id: entry.id, hidden: !entry.hidden }));
        acts.append(turn, up, down, vis);
      }
      if (editable) {
        const rm = el('button', 'icon-btn', '✕');
        rm.title = 'Remove from initiative';
        rm.setAttribute('aria-label', rm.title);
        rm.addEventListener('click', () => send('init:remove', { id: entry.id }));
        acts.append(rm);
      }
      return li;
    }));
  }

  // How many legendary actions a token's stat block gives it (3 unless its text says otherwise), or 0.
  function legendaryCount(t) {
    const m = t && t.monster && monsterById(t.monster);
    if (!m || !Array.isArray(m.legendary) || !m.legendary.length) return 0;
    const text = [...(m.traits || []), ...m.legendary].map(a => `${a.n} ${a.d}`).join(' ');
    const n = text.match(/Legendary Action Uses:?\s*(\d+)/i) || text.match(/can take (\d+) legendary actions/i);
    return n ? Math.min(9, Number(n[1])) : 3;
  }
  // Heroes still to roll initiative: their player gets a big Roll button; the GM can roll for them.
  function renderPending(box, onStrip) {
    if (!box) return;
    const pend = (state.initiative.pending || []).filter(p => state.tokens[p.tokenId]);
    box.hidden = !pend.length;
    if (!pend.length) { box.replaceChildren(); return; }
    const mine = pend.filter(p => me && p.owner === me.id);
    const kids = [];
    for (const p of mine) {
      const b = el('button', 'plaque small', `Roll initiative for ${p.name}`);
      b.type = 'button';
      b.addEventListener('click', () => send('init:add', { tokenId: p.tokenId, name: p.name }));
      kids.push(b);
    }
    const others = pend.filter(p => !mine.includes(p));
    if (others.length) kids.push(el('span', 'pend-names', `Waiting for ${others.map(p => p.name).join(', ')}`));
    if (me && me.isGM) {
      const b = el('button', 'tile small', 'Roll for them');
      b.type = 'button';
      b.title = "Roll the waiting heroes' initiative with their sheets' bonuses";
      b.addEventListener('click', () => send('init:rollPending'));
      kids.push(b);
    }
    box.classList.toggle('on-strip', !!onStrip);
    box.replaceChildren(...kids);
  }
  function flashInitRow(id) {
    const li = document.querySelector(`#init-list li[data-id="${id}"]`);
    if (!li) return;
    li.scrollIntoView({ block: 'nearest' });
    li.classList.remove('flash');
    void li.offsetWidth;
    li.classList.add('flash');
  }

  // Start combat: a list of the creatures on this map, ticked as you'd usually want them, and one Roll button.
  function openStartCombat() {
    if (!state || !me || !me.isGM) return;
    const ini = state.initiative;
    const inOrder = new Set([...ini.entries.map(e => e.tokenId), ...(ini.pending || []).map(p => p.tokenId)]);
    const toks = Object.values(state.tokens).filter(t => !inOrder.has(t.id));
    if (!toks.length) { toast(ini.entries.length ? 'Everyone on this map is already in the turn order.' : 'There are no tokens on this map yet.', true); return; }
    const { box, close } = openModal('start-combat');
    const head = el('div', 'sp-page-head');
    head.append(el('h2', '', ini.entries.length ? 'Add to combat' : 'Start combat'));
    const x = el('button', 'win-btn sp-close', '×');
    x.type = 'button';
    x.addEventListener('click', close);
    head.append(x);
    const heroIds = new Set(characters.map(c => c.tokenId).filter(Boolean));
    const order = t => (heroIds.has(t.id) ? 0 : t.owner ? 1 : t.hidden ? 3 : 2);
    const rows = toks.sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name)).map(t => {
      const lab = el('label', 'check sc-row');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = !t.hidden && !(t.hp && t.hp.max && t.hp.cur <= 0 && !t.owner);
      cb.dataset.id = t.id;
      const playerHere = t.owner && state.players[t.owner] && onlineIds.has(t.owner);
      const kind = heroIds.has(t.id) ? (playerHere ? `hero · ${state.players[t.owner].name} rolls` : 'hero · you roll it') : t.owner ? 'ally' : t.hidden ? 'hidden' : 'monster';
      const mod = heroIds.has(t.id) ? null : tokenInitMod(t);
      lab.append(cb, el('span', 'sc-name', t.name), el('small', '', kind + (mod != null ? ` · ${signed(mod)}` : '')));
      return lab;
    });
    const list = el('div', 'sc-list');
    list.append(...rows);
    const all = el('button', 'link', 'Tick all');
    all.type = 'button';
    all.addEventListener('click', () => list.querySelectorAll('input').forEach(cb => { cb.checked = true; }));
    const none = el('button', 'link', 'None');
    none.type = 'button';
    none.addEventListener('click', () => list.querySelectorAll('input').forEach(cb => { cb.checked = false; }));
    const playersRoll = el('label', 'check');
    const pr = el('input');
    pr.type = 'checkbox';
    pr.checked = true;
    playersRoll.append(pr, ' Players at the table roll for their own heroes');
    const go = el('button', 'plaque small', 'Roll initiative');
    go.type = 'button';
    go.addEventListener('click', () => {
      const picked = [...list.querySelectorAll('input:checked')].map(cb => state.tokens[cb.dataset.id]).filter(Boolean);
      if (!picked.length) { toast('Tick who takes part.', true); return; }
      startCombatFor(picked, pr.checked);
      close();
    });
    const tools = el('div', 'row spread');
    const links = el('span', 'btn-row');
    links.append(all, none);
    tools.append(links, go);
    box.append(head, el('p', 'hint', 'Monsters roll with their stat block’s Dexterity. Hidden creatures start unticked; tick them for an ambush.'), list, playersRoll, tools);
  }
  function startCombatFor(tokens, playersRoll = true) {
    const heroIds = new Set(characters.map(c => c.tokenId).filter(Boolean));
    send('init:start', { list: tokens.map(t => ({ tokenId: t.id, mod: heroIds.has(t.id) ? undefined : tokenInitMod(t) ?? 0 })), playersRoll });
    showTab('init');
  }
  $('#init-start').addEventListener('click', openStartCombat);

  $('#init-form').addEventListener('submit', e => {
    e.preventDefault();
    send('init:add', {
      name: $('#init-name').value,
      mod: $('#init-mod').value,
      value: $('#init-value').value,
      hidden: !!(me && me.isGM && $('#init-hidden').checked),
    });
    $('#init-name').value = '';
    $('#init-mod').value = '';
    $('#init-value').value = '';
    $('#init-name').focus();
  });
  $('#opt-end-turn').addEventListener('change', e => send('options:set', { playersEndTurn: e.target.checked }));
  $('#init-next').addEventListener('click', () => send('init:next'));
  // The turn order can leave the sidebar for a window of its own (remembered on this browser).
  // (the window itself is set up with the other floating windows, below)
  let initWindow = null;
  function undockInit() {
    const win = $('#init-win');
    if (!win.hidden) return;
    $('#init-win-body').append($('#init-body'));
    win.hidden = false;
    // First time out (or left as a sliver): a sensible size beside the sidebar.
    const r = win.getBoundingClientRect();
    if (r.width < 300 || r.height < 240 || r.top < 40) {
      const h = Math.min(520, window.innerHeight - 140);
      Object.assign(win.style, { width: '340px', height: `${h}px`, left: `${Math.max(8, window.innerWidth - 420 - 350)}px`, top: '70px' });
    }
    if (initWindow) { initWindow.front(); initWindow.save(); }
    $('#init-undock').hidden = true;
    $('#init-docked-note').hidden = false;
    local.set('initUndocked', '1');
  }
  function redockInit() {
    const win = $('#init-win');
    if (win.hidden) return;
    $('#tab-init').append($('#init-body'));
    win.hidden = true;
    $('#init-undock').hidden = false;
    $('#init-docked-note').hidden = true;
    local.set('initUndocked', '');
  }
  $('#init-undock').addEventListener('click', undockInit);
  $('#init-redock').addEventListener('click', redockInit);
  $('#init-win .win-back').addEventListener('click', redockInit);
  $('#init-prev').addEventListener('click', () => send('init:prev'));
  $('#init-sort').addEventListener('click', () => send('init:sort'));
  $('#init-clear').addEventListener('click', async () => {
    if (await askConfirm('End combat and clear the initiative order?')) send('init:clear');
  });

  // ---------- map settings (GM) ----------
  function setField(sel, value) {
    const input = $(sel);
    if (document.activeElement === input) return;
    if (input.type === 'checkbox') input.checked = !!value;
    else input.value = value;
  }

  function renderMapSettings() {
    if (!me || !me.isGM) return;
    const m = state.map;
    setField('#campaign-input', state.name);
    setField('#grid-show', m.showGrid);
    setField('#grid-size', m.gridSize);
    setField('#grid-color', m.gridColor);
    setField('#grid-ox', m.offsetX);
    setField('#grid-oy', m.offsetY);
    if (state.lighting) {
      setField('#light-enabled', state.lighting.enabled);
      setField('#light-ambient', state.lighting.ambient);
      $('#lights-count').textContent = (state.lights || []).length ? `${state.lights.length} light${state.lights.length === 1 ? '' : 's'}` : '';
    }
    $('#map-remove').hidden = !m.image;
    $('#map-size-row').hidden = !!m.image;
    setField('#map-w', Math.round(m.width / m.gridSize));
    setField('#map-h', Math.round(m.height / m.gridSize));
    $('#invite-link').value = state.publicUrl || location.origin + '/';
    const localOnly = !state.publicUrl && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
    $('#invite-local-warning').hidden = !localOnly;
    renderFoldStates();
  }

  // Each Map-tab section shows a one-word status on its heading, so you can see the setup without opening it.
  function renderFoldStates() {
    const m = state.map;
    const o = state.options || {};
    const n = (k, word) => `${k} ${word}${k === 1 ? '' : 's'}`;
    const here = (state.scenes || []).find(s => state.scene && s.id === state.scene.id);
    const wallsN = (state.walls || []).length;
    const lit = state.lighting && state.lighting.enabled;
    const cur = musicNow();
    const st = {
      maps: here ? here.name : '',
      image: m.image ? 'Picture set' : 'No picture',
      grid: `${Math.round(m.gridSize)} px${m.showGrid ? '' : ' · hidden'}`,
      walls: wallsN ? n(wallsN, 'wall') : 'No walls',
      vision: [VISION[visionMode()].name, lit && (state.lights || []).length ? n(state.lights.length, 'light') : ''].filter(Boolean).join(' · '),
      enc: (state.encounters || []).length ? `${state.encounters.length} saved` : '',
      music: cur ? (cur.playing ? '♪ ' : '❚❚ ') + cur.name : '',
      carry: o.encumbrance ? 'Encumbrance on' : '',
      campaign: state.name,
      invite: '',
    };
    for (const [k, v] of Object.entries(st)) { const s = document.getElementById('fs-' + k); if (s) s.textContent = v; }
    $('#scene-name-head').textContent = here ? here.name : 'this map';
    renderVision();
    if (!toolBar.hidden) syncToolBar();
  }

  // ---- Vision: one choice of four, each saying what players will see; the separate switches stay under More ----
  const VISION = {
    open: { name: 'Open', says: 'Players see the whole map and every token you haven\'t hidden.' },
    fog: { name: 'Fog', says: 'Players see only what you uncover. Paint the fog away with Reveal on the map\'s left toolbar.' },
    explore: { name: 'Explore', says: 'The fog lifts as heroes move, as far as they can see; walls and closed doors block it. Explored places stay mapped, but creatures show only while a hero can see them.' },
    lit: { name: 'Lit dungeon', says: 'Players see only what is lit and in their heroes\' sight. Darkvision sees darkness as dim light. Explored places stay mapped, and what is out of sight is dimmed, its creatures hidden.' },
    custom: { name: 'Custom', says: 'Your own mix of the switches under More.' },
  };
  function visionMode() {
    const lit = !!(state.lighting && state.lighting.enabled);
    const los = !!(state.options && state.options.los);
    if (!fog.enabled && !los && !lit) return 'open';
    if (fog.enabled && !fog.explore && !los && !lit) return 'fog';
    if (fog.enabled && fog.explore && los && !lit) return 'explore';
    if (fog.enabled && fog.explore && lit) return 'lit';
    return 'custom';
  }
  function renderVision() {
    if (!me || !me.isGM || !state) return;
    const mode = visionMode();
    const lit = !!(state.lighting && state.lighting.enabled);
    for (const b of document.querySelectorAll('[data-vmode]')) {
      const on = b.dataset.vmode === mode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    }
    let says = VISION[mode].says;
    if ((mode === 'explore' || mode === 'lit') && !(state.walls || []).length) says += ' This map has no walls yet, so nothing blocks sight.';
    if (mode === 'lit' && state.lighting.ambient === 'bright') says += ' The ambient light is daylight, so everything in sight is lit.';
    $('#vision-says').textContent = says;
    $('#vision-fog-row').hidden = !fog.enabled;
    $('#vision-lit').hidden = !lit;
    $('#vision-sight').hidden = lit; // lighting decides how far heroes see
  }
  for (const b of document.querySelectorAll('[data-vmode]')) b.addEventListener('click', () => send('vision:mode', { mode: b.dataset.vmode }));
  $('#scene-other').addEventListener('click', () => showTab('campaign'));
  // Open or closed sections are remembered in this browser.
  {
    let open = {};
    try { open = JSON.parse(local.get('mapFolds') || '{}') || {}; } catch { open = {}; }
    for (const d of document.querySelectorAll('details.map-fold')) {
      if (d.dataset.fold in open) d.open = !!open[d.dataset.fold];
      d.addEventListener('toggle', () => { open[d.dataset.fold] = d.open; local.set('mapFolds', JSON.stringify(open)); });
    }
  }

  // ---------- maps (scenes) and saved encounters (GM, Map tab) ----------
  function renderScenes() {
    if (!me || !me.isGM || !state.scenes) return;
    const list = $('#scene-list');
    const rows = state.scenes.map((s, i) => {
      const cur = s.id === state.scene.id;
      const row = el('li', 'scene-row' + (cur ? ' current' : ''));
      const name = nameEdit('map:' + s.id, 'scene-name', `${s.name}${cur ? ' (on the table)' : ''}`, s.name, n => send('scene:rename', { id: s.id, name: n }), `${s.tokens} token${s.tokens === 1 ? '' : 's'}. Click to rename`);
      row.append(name);
      const btn = (text, title, fn, disabled) => { const b = el('button', 'tile', text); b.type = 'button'; b.title = title; b.disabled = !!disabled; b.addEventListener('click', fn); row.append(b); };
      if (!cur) btn('Go', 'Put the table on this map', () => send('scene:switch', { id: s.id, bring: $('#scene-bring').checked }));
      btn('▲', 'Move up', () => send('scene:move', { id: s.id, dir: 'up' }), i === 0);
      btn('▼', 'Move down', () => send('scene:move', { id: s.id, dir: 'down' }), i === state.scenes.length - 1);
      btn('Rename', 'Rename this map', () => { const n = row.querySelector('.renamable'); if (n) n._start(); });
      btn('×', cur ? "You can't remove the map the table is on" : 'Remove this map and everything on it', () => {
        askConfirm(`Remove "${s.name}" with its ${s.tokens} token${s.tokens === 1 ? '' : 's'}, walls and fog? This can't be undone.`, 'Remove map').then(ok => { if (ok) send('scene:delete', { id: s.id }); });
      }, cur);
      return row;
    });
    list.replaceChildren(...rows);
  }
  $('#scene-add').addEventListener('click', () => {
    askText('Name for the new map', `Map ${(state.scenes || []).length + 1}`, 'Add map').then(n => { if (n !== null) send('scene:add', { name: n, bring: $('#scene-bring').checked }); });
  });
  $('#scene-copy').addEventListener('click', () => {
    const here = (state.scenes || []).find(s => s.id === state.scene.id);
    askText('Name for the copy', `${here ? here.name : 'Map'} copy`, 'Copy map').then(n => { if (n !== null) send('scene:copy', { name: n, bring: $('#scene-bring').checked }); });
  });

  const encOpen = new Set();
  function renderEncounters() {
    if (!me || !me.isGM || !state.encounters) return;
    const list = $('#enc-list');
    if (!state.encounters.length) { list.replaceChildren(el('li', 'hint', 'No saved encounters yet.')); return; }
    list.replaceChildren(...state.encounters.map(e => {
      const row = el('li', 'enc-row');
      const total = e.members.map(x => (typeof x.count === 'number' ? x.count : 0)).reduce((a, b) => a + b, 0);
      const dice = e.members.some(x => typeof x.count !== 'number');
      row.append(el('span', 'enc-name-label', `${e.name} (${dice ? '' : total + ' '}${dice ? e.members.length + ' kinds' : total === 1 ? 'creature' : 'creatures'})`));
      const btn = (text, title, fn) => { const b = el('button', 'tile', text); b.type = 'button'; b.title = title; b.addEventListener('click', fn); row.append(b); };
      btn('Place', 'Drop it in the middle of your view', () => {
        const p = viewCenterOnMap();
        send('encounter:spawn', { id: e.id, x: p.x, y: p.y, initiative: $('#enc-init').checked, hidden: $('#enc-hidden').checked });
      });
      btn(encOpen.has(e.id) ? 'Close' : 'Edit', 'See and change what is in it', () => { if (encOpen.has(e.id)) encOpen.delete(e.id); else encOpen.add(e.id); renderEncounters(); });
      btn('×', 'Delete this encounter', async () => { if (await askConfirm(`Delete the encounter "${e.name}"?`)) send('encounter:delete', { id: e.id }); });
      if (encOpen.has(e.id)) {
        const box = el('div', 'enc-members');
        const nameIn = el('input'); nameIn.value = e.name; nameIn.maxLength = 60;
        nameIn.addEventListener('change', () => send('encounter:update', { id: e.id, name: nameIn.value }));
        box.append(nameIn);
        e.members.forEach((mem, i) => {
          const r = el('div', 'enc-member');
          const cnt = el('input'); cnt.value = String(mem.count); cnt.title = 'How many: a number, or dice like 2d4'; cnt.setAttribute('aria-label', `How many ${mem.name}`);
          cnt.addEventListener('change', () => send('encounter:update', { id: e.id, members: e.members.map((_, j) => (j === i ? { count: cnt.value } : {})) }));
          const rm = el('button', 'tile', '×'); rm.type = 'button'; rm.title = 'Take it out of the encounter';
          rm.addEventListener('click', () => send('encounter:update', { id: e.id, members: e.members.map((_, j) => (j === i ? { remove: true } : {})) }));
          r.append(cnt, el('span', 'enc-member-name', `× ${mem.name}${mem.hp ? ` · ${mem.hp} HP` : ''}${mem.hidden ? ' · hidden' : ''}`), rm);
          box.append(r);
        });
        row.append(box);
      }
      return row;
    }));
  }
  $('#enc-save').addEventListener('click', () => {
    send('encounter:save', { name: $('#enc-name').value });
    $('#enc-name').value = '';
  });

  $('#light-enabled').addEventListener('change', e => send('lighting:set', { enabled: e.target.checked }));
  $('#light-ambient').addEventListener('change', e => send('lighting:set', { ambient: e.target.value }));
  $('#light-place').addEventListener('click', () => setTool(tool === 'light' ? 'select' : 'light'));
  $('#lights-clear').addEventListener('click', async () => {
    const n = (state && state.lights || []).length;
    if (n && await askConfirm(`Remove all ${n} lights from this map?`)) send('light:clear');
  });

  const mapUpdate = data => send('map:update', data);
  $('#campaign-input').addEventListener('change', e => mapUpdate({ campaignName: e.target.value }));
  $('#grid-show').addEventListener('change', e => mapUpdate({ showGrid: e.target.checked }));
  $('#grid-size').addEventListener('change', e => mapUpdate({ gridSize: Number(e.target.value) }));
  $('#grid-color').addEventListener('change', e => mapUpdate({ gridColor: e.target.value }));
  $('#grid-ox').addEventListener('change', e => mapUpdate({ offsetX: Number(e.target.value) }));
  $('#grid-oy').addEventListener('change', e => mapUpdate({ offsetY: Number(e.target.value) }));
  $('#map-w').addEventListener('change', e => mapUpdate({ width: Number(e.target.value) * state.map.gridSize }));
  $('#map-h').addEventListener('change', e => mapUpdate({ height: Number(e.target.value) * state.map.gridSize }));
  $('#map-remove').addEventListener('click', async () => {
    if (!await askConfirm('Remove the map image? Tokens stay where they are.')) return;
    const g = state.map.gridSize;
    mapUpdate({ image: null, width: 30 * g, height: 20 * g });
    fitted = false;
  });
  $('#map-file').addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const url = await upload(file);
      const img = new Image();
      img.onload = () => {
        fitted = false;
        mapUpdate({ image: url, width: img.naturalWidth, height: img.naturalHeight });
      };
      img.onerror = () => toast("Couldn't read that image.");
      img.src = url;
    } catch (err) {
      toast(err.message);
    }
    e.target.value = '';
  });
  $('#invite-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('#invite-link').value);
      toast('Player link copied.', true);
    } catch {
      $('#invite-link').select();
      toast('Press Ctrl+C to copy the link.', true);
    }
  });

  // ---------- floating windows ----------
  // Drag by the title bar, resize from the corner, minimise. Each browser remembers where it put them.
  let winZ = 60;
  function floatWindow(win, defaults, opts = {}) {
    const key = 'win:' + win.dataset.win;
    let saved = null;
    try { saved = JSON.parse(local.get(key) || 'null'); } catch { saved = null; }
    // Dockable windows sit in the side panel: the chat as a drawer along its bottom, the sheet filling the rest.
    const fill = opts.dockable === 'fill';
    let docked = false;
    let dockH = saved && saved.dockH ? saved.dockH : 0; // 0 = a share of the sidebar's height
    let floatRect = null;
    const place = r => {
      const w = clamp(r.w, 280, Math.max(280, window.innerWidth - 16));
      const h = clamp(r.h, 160, Math.max(160, window.innerHeight - 16));
      win.style.width = w + 'px';
      win.style.height = h + 'px';
      win.style.left = clamp(r.x, 120 - w, window.innerWidth - 120) + 'px';
      win.style.top = clamp(r.y, 0, window.innerHeight - 44) + 'px';
    };
    // Before the page has a real size (a hidden tab, say) there is nothing sensible to place against.
    const ready = () => window.innerWidth >= 360 && window.innerHeight >= 280;
    const usable = r => r && r.w >= 280 && r.h >= 160 && r.x >= 0 && r.x < window.innerWidth - 80 && r.y >= 0 && r.y < window.innerHeight - 44;
    let pending = !ready();
    if (usable(saved)) floatRect = { x: saved.x, y: saved.y, w: saved.w, h: saved.h };
    if (!pending) place(floatRect || defaults());
    if (saved && saved.min && (usable(saved) || saved.dock)) { win.dataset.fullH = saved.h; win.classList.add('min'); }
    const save = () => {
      if (!docked && (pending || !ready())) return;
      const min = win.classList.contains('min');
      if (!docked) {
        const r = win.getBoundingClientRect();
        floatRect = { x: r.left, y: r.top, w: win.offsetWidth, h: min ? Number(win.dataset.fullH) || defaults().h : win.offsetHeight };
      }
      local.set(key, JSON.stringify({ ...(floatRect || {}), min, dock: docked, dockH, dv: 2 }));
    };
    const front = () => { if (!docked) win.style.zIndex = ++winZ; };
    win.addEventListener('pointerdown', front);
    const head = win.querySelector('.win-head');

    const dockBtn = win.querySelector('.win-dock');
    const sidebar = $('#panel');
    // Docked, the chat sits at the bottom of the panel; its top edge drags to share the height.
    const setDockHeight = h => {
      dockH = h ? clamp(Math.round(h), 120, Math.max(120, sidebar.clientHeight - 140)) : 0;
      if (dockH) win.style.setProperty('--dock-h', dockH + 'px'); else win.style.removeProperty('--dock-h');
    };
    function dock(on, at) {
      docked = on;
      win.classList.toggle('docked', on);
      if (on) {
        const chat = $('#chat-win');
        if (fill && chat.parentNode === sidebar) sidebar.insertBefore(win, chat); else sidebar.append(win);
        for (const p of ['left', 'top', 'width', 'height', 'zIndex']) win.style[p] = '';
        setDockHeight(dockH);
      } else {
        document.body.append(win);
        place(at || floatRect || defaults());
        if (ready()) pending = false; // placed against a real screen, so it can be remembered
        win.style.zIndex = ++winZ;
      }
      if (dockBtn) {
        dockBtn.textContent = on ? '⇱' : '⇥';
        dockBtn.title = on ? 'Pop out as a floating window' : 'Put it back in the sidebar';
        dockBtn.setAttribute('aria-label', dockBtn.title);
      }
      save();
      setTimeout(updateMinBtn, 0);
      if (opts.onDock) opts.onDock(on);
      window.dispatchEvent(new Event('resize')); // the map and the dice re-measure
    }
    if (opts.dockable && dockBtn) dockBtn.addEventListener('click', () => dock(!docked));
    if (opts.dockable && !fill) {
      // Drag the top edge to change the docked height.
      const grip = el('div', 'dock-grip');
      grip.title = 'Drag to resize';
      win.append(grip);
      grip.addEventListener('pointerdown', e => {
        e.preventDefault();
        grip.setPointerCapture(e.pointerId);
        const startY = e.clientY;
        const startH = win.offsetHeight;
        const move = ev => setDockHeight(startH + (startY - ev.clientY));
        const up = () => {
          grip.removeEventListener('pointermove', move);
          grip.removeEventListener('pointerup', up);
          save();
          window.dispatchEvent(new Event('resize'));
        };
        grip.addEventListener('pointermove', move);
        grip.addEventListener('pointerup', up);
      });
    }

    // Is the pointer over the sidebar, where a floating window docks?
    const overDockZone = ev => {
      if (!opts.dockable || window.innerWidth <= 800 || document.body.classList.contains('sidebar-off')) return false;
      const r = sidebar.getBoundingClientRect();
      return ev.clientX > r.left - 20 && (fill || ev.clientY > r.top + r.height / 2);
    };

    head.addEventListener('pointerdown', e => {
      if (e.target.closest('button, input, label, select') || e.button !== 0) return;
      let r = win.getBoundingClientRect();
      let dx = e.clientX - r.left;
      let dy = e.clientY - r.top;
      const sx = e.clientX;
      const sy = e.clientY;
      head.setPointerCapture(e.pointerId);
      head.classList.add('dragging');
      const move = ev => {
        if (docked) {
          // Pull a docked window out once the pointer has really moved.
          if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 14) return;
          const w = (floatRect && floatRect.w) || 380;
          const h = (floatRect && floatRect.h) || Math.min(560, window.innerHeight - 120);
          dx = Math.min(80, w / 2);
          dy = 16;
          dock(false, { x: ev.clientX - dx, y: ev.clientY - dy, w, h });
          r = win.getBoundingClientRect();
        }
        win.style.left = clamp(ev.clientX - dx, 120 - r.width, window.innerWidth - 120) + 'px';
        win.style.top = clamp(ev.clientY - dy, 0, window.innerHeight - 44) + 'px';
        document.body.classList.toggle('dock-hint', overDockZone(ev));
      };
      const up = ev => {
        head.removeEventListener('pointermove', move);
        head.removeEventListener('pointerup', up);
        head.classList.remove('dragging');
        const hint = document.body.classList.contains('dock-hint');
        document.body.classList.remove('dock-hint');
        if (!docked && hint && overDockZone(ev)) { save(); dock(true); } else save();
      };
      head.addEventListener('pointermove', move);
      head.addEventListener('pointerup', up);
    });
    const toggleMin = () => {
      if (!docked && !win.classList.contains('min')) win.dataset.fullH = win.offsetHeight;
      win.classList.toggle('min');
      if (!docked && !win.classList.contains('min')) win.style.height = (Number(win.dataset.fullH) || defaults().h) + 'px';
      save();
      updateMinBtn();
      if (docked) window.dispatchEvent(new Event('resize'));
    };
    const minBtn = win.querySelector('.win-min');
    const winName = minBtn.getAttribute('aria-label').replace(/^Minimise\s*/i, '') || 'window';
    function updateMinBtn() {
      const isMin = win.classList.contains('min');
      minBtn.textContent = isMin ? (docked ? '▴' : '+') : '–';
      minBtn.title = isMin ? `Open ${winName}` : 'Minimise';
      minBtn.setAttribute('aria-label', isMin ? `Open ${winName}` : `Minimise ${winName}`);
    }
    minBtn.addEventListener('click', e => { e.stopPropagation(); toggleMin(); });
    head.addEventListener('dblclick', e => { if (!e.target.closest('button, input, label')) toggleMin(); });
    // A collapsed docked column opens with a click anywhere on it.
    head.addEventListener('click', e => { if (docked && win.classList.contains('min') && !e.target.closest('button, input, label')) toggleMin(); });
    setTimeout(updateMinBtn, 0);
    let t = null;
    new ResizeObserver(() => {
      if (win.hidden || docked || win.classList.contains('min')) return;
      clearTimeout(t);
      t = setTimeout(save, 300);
    }).observe(win);
    window.addEventListener('resize', () => {
      if (!ready() || docked) return;
      if (pending) { pending = false; place(floatRect || defaults()); return; }
      if (win.hidden || !win.offsetWidth) return; // a closed window has no size to keep on screen (it would land in the corner)
      const r = win.getBoundingClientRect();
      place({ x: r.left, y: r.top, w: win.offsetWidth, h: win.classList.contains('min') ? Number(win.dataset.fullH) || 300 : win.offsetHeight });
    });
    // Docked by default, so nothing covers the map until you choose to float it.
    // (A sheet saved before it could dock starts docked once.)
    const known = saved && 'dock' in saved && (saved.dv === 2 || !opts.dockReset);
    if (opts.dockable && (known ? saved.dock : true)) dock(true);
    // Make sure the window is a comfortable size (a strip left over from an old resize is stretched back out).
    const fit = (minW, minH) => {
      if (docked || !ready() || !win.offsetWidth) return; // not laid out yet (the page is still loading): nothing to measure
      const w = Math.min(Math.max(win.offsetWidth, minW), window.innerWidth - 16);
      const h = Math.min(Math.max(win.offsetHeight, minH), window.innerHeight - 16);
      if (w === win.offsetWidth && h === win.offsetHeight) return;
      const r = win.getBoundingClientRect();
      place({ x: Math.min(r.left, window.innerWidth - w - 8), y: Math.min(r.top, window.innerHeight - h - 8), w, h });
      save();
    };
    // A window first shown after the page loaded at a size too small to place it: place it now.
    const ensurePlaced = () => { if (docked || !ready()) return; if (pending || !win.style.left) { pending = false; place(floatRect || defaults()); } };
    return { front, save, dock, fit, ensurePlaced, isDocked: () => docked };
  }

  const initWinEl = $('#init-win');
  initWindow = floatWindow(initWinEl, () => ({ w: 340, h: Math.min(520, window.innerHeight - 140), x: Math.max(8, window.innerWidth - 420 - 350), y: 70 }));

  // ---- the stat block of the monster you're running: a small window beside the map, not the whole Codex ----
  const monCard = $('#mon-card');
  document.body.append(monCard);
  const monCardWin = floatWindow(monCard, () => ({ w: 360, h: Math.min(520, window.innerHeight - 200), x: 76, y: 150 })); // below the turn strip
  let monCardToken = null;
  let monFollow = local.get('monFollow') !== '0'; // opens by itself when a monster's turn comes up
  monCard.querySelector('.win-close').addEventListener('click', () => { monCard.hidden = true; monCardToken = null; });
  function openMonsterCard(tokenId, quiet) {
    const t = state && state.tokens[tokenId];
    const m = t && monsterById(t.monster);
    if (!m) { if (!quiet) toast(t && t.monster ? 'The bestiary is still loading. Try again in a moment.' : 'That token has no stat block.'); return; }
    monCardToken = tokenId;
    delete monCard.dataset.sig;
    renderMonsterCard();
    monCard.hidden = false;
    monCard.classList.remove('min');
    monCardWin.ensurePlaced();
    monCardWin.front();
    requestAnimationFrame(() => monCardWin.fit(300, 260));
  }
  function renderMonsterCard() {
    if (monCard.hidden && !monCardToken) return;
    const t = monCardToken && state.tokens[monCardToken];
    const m = t && monsterById(t.monster);
    if (!t || !m) { monCard.hidden = true; monCardToken = null; return; }
    // Redrawn only when something on it changed (not every time a token moves).
    const sig = JSON.stringify([t.id, t.name, t.hp, t.ac, t.conditions, m.id, monFollow]);
    if (sig === monCard.dataset.sig) return;
    monCard.dataset.sig = sig;
    const body = $('#mon-card-body');
    const keep = body.scrollTop;
    $('#mon-card-title').textContent = t.name;
    // Its own numbers first: hit points, AC and conditions as they are on the map.
    const live = el('div', 'mc-live');
    live.append(el('b', '', hpText(t) ? `HP ${hpText(t)}` : 'HP —'), el('span', '', `AC ${t.ac ?? m.ac}`));
    const conds = (t.conditions || []).map(condName);
    if (conds.length) live.append(el('span', 'mc-conds', conds.join(', ')));
    const ctl = el('div', 'mc-ctl');
    const follow = el('label', 'check');
    const fb = el('input');
    fb.type = 'checkbox';
    fb.checked = monFollow;
    fb.addEventListener('change', () => { monFollow = fb.checked; local.set('monFollow', monFollow ? '1' : '0'); });
    follow.append(fb, ' Open on each monster’s turn');
    const codex = el('button', 'link', 'Open in the Codex');
    codex.type = 'button';
    codex.addEventListener('click', () => { showTab('bestiary'); openMonster(m.id); });
    ctl.append(follow, codex);
    const sb = el('div', 'statblock compact');
    sb.append(...statBlock(m));
    body.replaceChildren(live, ctl, sb);
    body.scrollTop = keep;
  }
  // The GM's screen: a monster's turn comes up, its card comes up.
  let monTurnSeen = null;
  function followMonsterTurn() {
    if (!me || !me.isGM || !monFollow) return;
    const ini = state.initiative;
    const cur = ini.entries.find(e => e.id === ini.currentId);
    if (!cur || cur.id === monTurnSeen) return;
    monTurnSeen = cur.id;
    const t = cur.tokenId && state.tokens[cur.tokenId];
    if (t && t.monster && !t.owner && !(t.hp && t.hp.max && t.hp.cur <= 0)) openMonsterCard(t.id, true);
  }
  if (local.get('initUndocked')) undockInit();
  const chatWin = $('#chat-win');
  document.body.append(chatWin);
  const chatWindow = floatWindow(chatWin, () => {
    const h = Math.min(580, window.innerHeight - 110);
    return { w: 380, h, x: Math.max(8, window.innerWidth - 400 - 380 - 24), y: window.innerHeight - h - 16 };
  }, { dockable: true });
  chatWindow.front();

  const sheetWin = $('#sheet-win');
  // The sheet opens in the side panel (which widens for it) and can pop out as a floating window.
  const syncSheetDock = () => {
    const inPanel = !sheetWin.hidden && sheetWin.classList.contains('docked');
    if (inPanel === document.body.classList.contains('sheet-in-panel')) return;
    document.body.classList.toggle('sheet-in-panel', inPanel);
    window.dispatchEvent(new Event('resize'));
  };
  const sheetWindow = floatWindow(sheetWin, () => ({
    w: Math.min(900, window.innerWidth - 32), h: Math.max(400, window.innerHeight - 100), x: 16, y: 66,
  }), { dockable: 'fill', dockReset: true, onDock: on => { if (on && !sheetWin.hidden) setSidebar(true); syncSheetDock(); } });
  sheetWin.querySelector('.win-close').addEventListener('click', () => closeSheet());
  // Drag the panel's left edge to make the docked sheet wider or narrower.
  const SHEET_W = [380, 1000];
  const setSheetW = w => {
    const max = Math.max(SHEET_W[0], Math.min(SHEET_W[1], window.innerWidth - 420));
    const v = clamp(Math.round(w), SHEET_W[0], max);
    document.body.style.setProperty('--sheet-w', v + 'px');
    return v;
  };
  if (Number(local.get('sheetW'))) setSheetW(Number(local.get('sheetW')));
  {
    const grip = el('div', 'panel-grip');
    grip.title = 'Drag to make the sheet wider or narrower';
    $('#panel').append(grip);
    grip.addEventListener('pointerdown', e => {
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      const startX = e.clientX;
      const startW = $('#panel').offsetWidth;
      let w = startW;
      const move = ev => { w = setSheetW(startW + (startX - ev.clientX)); window.dispatchEvent(new Event('resize')); };
      const up = () => {
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', up);
        local.set('sheetW', String(w));
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up);
    });
  }

  // ---------- party & character sheets ----------
  let sheetId = null;
  let sheetTab = 'main';
  let editMode = false;
  let levelUpOpen = false;
  let sheetDirty = false;
  let srdClasses = null;
  let srdClassList = null; // the same list once it has loaded
  const canEditChar = ch => !!me && (me.isGM || ch.owner === me.id);
  const charToken = ch => (state && ch.tokenId ? state.tokens[ch.tokenId] : null);
  const charName = ch => (ch.custom && ch.custom.name) || ch.name;
  const classLine = eff => eff.classes.map(c => `${c.name} ${c.level}`).join(' / ');
  const ordinal = n => n + (n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th');

  // A class's subclasses: the 2014 SRD has one per class, the 2024 books several.
  const subsOf = k => (k ? k.subclasses || (k.subclass ? [k.subclass] : []) : []);
  const subOf = (k, name) => (name && String(name).trim() ? subsOf(k).find(x => x.name.toLowerCase() === String(name).trim().toLowerCase()) || null : null);
  function loadClasses() {
    if (!srdClasses) {
      // Not at the table yet (the 2024 books are only for people at it): ask again next time.
      srdClasses = fetch(rulesUrl('classes')).then(r => { if (!r.ok) throw new Error('not yet'); return r.json(); }).catch(() => { setTimeout(() => { srdClasses = null; }, 0); return []; }).then(list => { srdClassList = list; if (sheetId && sheetTab === 'features') { const ch = characters.find(c2 => c2.id === sheetId); if (ch) renderSheet(ch); } return list; });
    }
    return srdClasses;
  }

  function renderParty() {
    if (!state) return;
    const list = $('#party-list');
    $('#party-empty').hidden = characters.length > 0;
    list.replaceChildren(...characters.map(ch => {
      const eff = SheetCalc.calc(ch);
      const li = el('li');
      const b = el('button', 'hero' + (ch.id === sheetId ? ' open' : ''));
      const face = el('span', 'hero-face');
      if (ch.image) face.style.backgroundImage = `url("${ch.image}")`;
      else face.textContent = initials(charName(ch));
      const t = charToken(ch);
      const hp = t && t.hp ? t.hp : { cur: eff.hpMax, max: eff.hpMax };
      const info = el('span', 'hero-info');
      info.append(el('span', 'hero-name', charName(ch)), el('span', 'hero-meta', [eff.race, classLine(eff)].filter(Boolean).join(' · ')));
      const owner = ch.owner && state.players[ch.owner] ? state.players[ch.owner].name : 'GM';
      info.append(el('span', 'hero-owner', `Played by ${owner}${ch.ddbId ? ' · D&D Beyond' : ' · made here'}`));
      const nums = el('span', 'hero-nums');
      const hpEl = el('span', 'hero-hp' + (hp.cur <= hp.max / 2 ? ' low' : ''), `${hp.cur}/${hp.max}`);
      hpEl.title = 'Hit points';
      const acEl = el('span', 'hero-ac', String(eff.ac));
      acEl.title = 'Armour Class';
      nums.append(acEl, hpEl);
      b.append(face, info, nums);
      b.addEventListener('click', () => openSheet(ch.id));
      li.append(b);
      if (me && me.isGM) {
        // GM: who plays this hero, and getting it onto the map (a button, or drag the card onto the map).
        const row = el('div', 'hero-gm');
        const who = el('select', 'hero-owner-select');
        who.setAttribute('aria-label', `Who plays ${charName(ch)}`);
        renderOwnerSelect(who, ch.owner || '');
        who.addEventListener('change', () => send('character:owner', { id: ch.id, owner: who.value || null }));
        const lbl = el('label', 'hero-owner-label', 'Played by ');
        lbl.append(who);
        const onMap = !!t;
        const put = el('button', 'tile small', onMap ? 'Show on map' : 'Put on map');
        put.type = 'button';
        put.title = onMap ? 'Centre the map on this hero' : 'Place this hero in the middle of your view (or drag the card onto the map)';
        put.addEventListener('click', () => {
          if (t) { const s = t.size * state.map.gridSize; centerOn(t.x + s / 2, t.y + s / 2); select(t.id); viewTouched = true; return; }
          const c = viewCenterOnMap();
          const p = snap(c.x - state.map.gridSize / 2, c.y - state.map.gridSize / 2, 1);
          send('character:place', { id: ch.id, x: p.x, y: p.y });
        });
        row.append(lbl, put);
        li.append(row);
        if (!onMap) {
          li.draggable = true;
          li.addEventListener('dragstart', e => { e.dataTransfer.setData('text/x-hero', ch.id); e.dataTransfer.effectAllowed = 'copy'; });
        }
      }
      return li;
    }));
    renderOwnerSelect($('#import-owner'), null);
    renderOwnerSelect($('#create-owner'), null);
    if (me && me.isGM && currentItem && !$('#items-detail-view').hidden) { refreshGiveHeroes(); updateGivePreview(); }
    renderHotbar();
    for (const w of restWins.values()) w.draw();
    if (sheetId) {
      const ch = characters.find(c => c.id === sheetId);
      if (ch) renderSheet(ch); else closeSheet();
    }
  }

  function openSheet(id) {
    const ch = characters.find(c => c.id === id);
    if (!ch) return;
    if (sheetId !== id) { sheetTab = 'main'; editMode = false; levelUpOpen = false; }
    sheetId = id;
    sheetWin.hidden = false;
    sheetWin.classList.remove('min');
    if (sheetWindow.isDocked()) { setSidebar(true); markRail('party'); }
    sheetWindow.front();
    sheetWindow.fit(Math.min(760, window.innerWidth - 32), Math.min(560, window.innerHeight - 90));
    syncSheetDock();
    renderSheet(ch, true);
    renderParty();
  }
  let lastSheetId = null; // so C can bring back the sheet you just closed
  function closeSheet() {
    if (sheetId) lastSheetId = sheetId;
    sheetId = null;
    sheetWin.hidden = true;
    syncSheetDock();
    markRail(local.get('tab') || 'init');
    renderParty();
  }

  // A field that commits when you leave it (or press Enter).
  function editField(value, onCommit, opts = {}) {
    const i = el(opts.textarea ? 'textarea' : 'input', opts.cls || '');
    if (!opts.textarea) i.type = opts.type || 'text';
    if (opts.rows) i.rows = opts.rows;
    if (opts.placeholder) i.placeholder = opts.placeholder;
    if (opts.min != null) i.min = opts.min;
    if (opts.max != null) i.max = opts.max;
    if (opts.label) i.setAttribute('aria-label', opts.label);
    i.value = value == null ? '' : value;
    const start = i.value;
    i.addEventListener('change', () => { if (i.value !== start) onCommit(i.value); });
    if (!opts.textarea) i.addEventListener('keydown', e => { if (e.key === 'Enter') i.blur(); });
    return i;
  }
  const charEdit = (ch, field, value) => send('character:edit', { id: ch.id, field, value });

  // A roll button for a modifier, including dice from bonuses ("+5 +1d4").
  function modRoll(mod, dice, labelText, cls, notes) {
    const b = rollButton(signed(mod) + (dice ? ' ' + dice.replace(/^\+/, '+').replace(/([+-])/g, ' $1').trim() : ''), `1d20${signed(mod)}${dice || ''}`, labelText);
    if (cls) b.classList.add(...cls.split(' '));
    if (notes && notes.length) { b.classList.add('adjusted'); b.title = `${b.title}\n${notes.join('\n')}`; }
    return b;
  }

  function panel(title, ...kids) {
    const p = el('section', 'panel');
    if (title) p.append(el('h4', 'panel-title', title));
    p.append(...kids.filter(Boolean));
    return p;
  }

  $('#sheet').addEventListener('focusout', () => {
    setTimeout(() => {
      if (!sheetDirty || !sheetId) return;
      const a = document.activeElement;
      if (a && $('#sheet').contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return;
      const ch = characters.find(c => c.id === sheetId);
      if (ch) renderSheet(ch);
    }, 50);
  });

  function renderSheet(ch, force) {
    const root = $('#sheet');
    const a = document.activeElement;
    if (!force && a && root.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) { sheetDirty = true; return; }
    sheetDirty = false;
    const open = new Set([...root.querySelectorAll('details[open]')].map(d => d.dataset.key));
    const scroll = root.scrollTop;
    const eff = SheetCalc.calc(ch);
    const custom = ch.custom || {};
    const mine = canEditChar(ch);
    const edit = editMode && mine;
    const name = charName(ch);
    const label = what => `${name}: ${what}`;
    const t = charToken(ch);
    const hp = t && t.hp ? t.hp : { cur: eff.hpMax, max: eff.hpMax, temp: 0 };
    $('#sheet-win-title').textContent = name;
    sheetWin.classList.toggle('editing', edit);
    const out = [];

    // ---- banner ----
    const banner = el('div', 'sheet-banner');
    const face = el(edit ? 'button' : 'span', 'hero-face big');
    if (ch.image) face.style.backgroundImage = `url("${ch.image}")`;
    else face.textContent = initials(name);
    if (edit) {
      face.title = 'Change portrait';
      face.addEventListener('click', () => openArtPicker({ title: `Portrait for ${name}`, heroesFirst: true, onPick: url => charEdit(ch, 'image', url) }));
    }
    const ident = el('div', 'banner-ident');
    if (edit) ident.append(editField(name, v => charEdit(ch, 'name', v), { cls: 'name-input', label: 'Character name' }));
    else ident.append(el('h2', 'sheet-name', name));
    const subs = eff.classes.map(c => `${c.name} ${c.level}${c.sub ? ` (${c.sub})` : ''}`).join(' / ') || 'No class yet';
    ident.append(el('p', 'sheet-sub', `Level ${eff.level} · ${subs}`));
    if (edit) {
      const row = el('div', 'banner-edit');
      row.append(
        editField(eff.race, v => charEdit(ch, 'race', v), { placeholder: 'Species', label: 'Species' }),
        editField(eff.background, v => charEdit(ch, 'background', v), { placeholder: 'Background', label: 'Background' }),
        editField(custom.alignment ?? ch.alignment ?? '', v => charEdit(ch, 'alignment', v), { placeholder: 'Alignment', label: 'Alignment' }));
      ident.append(row);
    } else {
      ident.append(el('p', 'sheet-sub', [eff.race, eff.background, custom.alignment ?? ch.alignment].filter(Boolean).join(' · ')));
    }
    const acts = el('div', 'banner-acts');
    const insp = el('button', 'inspiration' + (ch.inspiration ? ' on' : ''), '✦');
    insp.title = ch.inspiration ? 'Inspired: click to spend' : 'No inspiration';
    insp.disabled = !mine;
    insp.addEventListener('click', () => send('character:inspiration', { id: ch.id, value: !ch.inspiration }));
    acts.append(insp);
    if (mine) {
      const lv = el('button', eff.unbuilt ? 'plaque small' : 'tile', eff.unbuilt ? 'Build character' : 'Level up');
      lv.addEventListener('click', () => (eff.unbuilt ? openBuilder(ch.id) : openLevelUp(ch.id)));
      const ed = el('button', edit ? 'plaque small' : 'tile', edit ? 'Done' : 'Edit sheet');
      ed.addEventListener('click', () => { editMode = !editMode; renderSheet(ch, true); });
      acts.append(lv, ed);
    }
    banner.append(face, ident, acts);
    out.push(banner);
    if (eff.unbuilt) {
      const nudge = el('div', 'card build-nudge');
      nudge.append(el('p', '', mine ? `${name} hasn't been built yet. Choose a class, species, background, ability scores and starting gear to reach level 1.` : `${name} hasn't been built yet.`));
      if (mine) { const b = el('button', 'plaque small', 'Build character'); b.addEventListener('click', () => openBuilder(ch.id)); nudge.append(b); }
      out.push(nudge);
    }

    // ---- the always-visible summary and the tabs, pinned while the page scrolls ----
    const sticky = el('div', 'sheet-sticky');
    sticky.append(sheetSummary(ch, eff, { mine, label, hp, t }));
    const tabs = el('nav', 'sheet-tabs');
    const TABS = [['main', 'Character', 'actors/character'], ['spells', 'Spells', 'items/spell'], ['features', 'Features', 'items/feature'], ['gear', 'Inventory', 'backpack'], ['notes', 'Notes', 'ink-pot']];
    for (const [k, txt, ic] of TABS) {
      const b = el('button', k === sheetTab ? 'active' : '');
      b.append(icon(ic), el('span', '', txt));
      b.addEventListener('click', () => { sheetTab = k; renderSheet(ch, true); root.scrollTop = 0; });
      tabs.append(b);
    }
    sticky.append(tabs);
    out.push(sticky);

    const body = el('div', 'sheet-page');
    if (sheetTab === 'main') body.append(...mainPage(ch, eff, { edit, mine, label, hp, t, custom }));
    else if (sheetTab === 'spells') body.append(...spellsPage(ch, eff, { edit, mine, label, open }));
    else if (sheetTab === 'features') body.append(...featuresPage(ch, eff, { edit, mine, label, open }));
    else if (sheetTab === 'gear') body.append(...gearPage(ch, { edit, mine }));
    else body.append(...notesPage(ch, { mine, custom }));
    out.push(body);

    const foot = el('p', 'hint sheet-foot');
    if (ch.readonlyUrl) {
      const link = el('a', '', 'Open on D&D Beyond');
      link.href = ch.readonlyUrl; link.target = '_blank'; link.rel = 'noopener noreferrer';
      foot.append(link, ' · ');
    }
    foot.append(ch.ddbId ? `Imported ${new Date(ch.importedAt).toLocaleDateString()}. Edits made here are kept when you refresh. ` : 'Made at the table. ');
    if (mine && ch.ddbId) {
      const refresh = el('button', 'link', 'Refresh from D&D Beyond');
      refresh.addEventListener('click', () => send('character:refresh', { id: ch.id }));
      foot.append(refresh, ' · ');
    }
    if (t) {
      const find = el('button', 'link', 'Find token');
      find.addEventListener('click', () => { const s = t.size * state.map.gridSize; centerOn(t.x + s / 2, t.y + s / 2); select(t.id); });
      foot.append(find);
    }
    if (me.isGM) {
      const rm = el('button', 'link danger', 'Remove from party');
      rm.addEventListener('click', async () => {
        if (await askConfirm(`Remove ${name}'s sheet? The token stays on the map.`)) { send('character:delete', { id: ch.id }); closeSheet(); }
      });
      foot.append(' · ', rm);
    }
    out.push(foot);

    root.replaceChildren(...out);
    root.scrollTop = scroll;
  }

  // ---- quick actions: one list of ten, the hotbar's slots ----
  // A star means "on the hotbar". The sheet's summary row, the player's numbered bar and the GM's strip all show the same list.
  // (Old heroes may still have a list of starred keys from before: it seeds the bar until the first change.)
  const favs = ch => (ch.custom && Array.isArray(ch.custom.favorites) ? ch.custom.favorites : []);
  const slotCache = new WeakMap();
  function quickSlots(ch) {
    if (!slotCache.has(ch)) slotCache.set(ch, hotbarSlots(ch, SheetCalc.calc(ch)));
    return slotCache.get(ch);
  }
  function starBtn(ch, key, mine) {
    if (!mine) return null;
    const on = quickSlots(ch).includes(key);
    const b = el('button', 'star' + (on ? ' on' : ''), on ? '★' : '☆');
    b.type = 'button';
    b.title = on ? 'Take off the hotbar' : 'Put on the hotbar';
    b.setAttribute('aria-label', b.title);
    b.addEventListener('click', e => {
      e.stopPropagation();
      const hb = quickSlots(ch).slice();
      const at = hb.indexOf(key);
      if (at >= 0) hb[at] = '';
      else if (hb.indexOf('') >= 0) hb[hb.indexOf('')] = key;
      else { toast('All ten hotbar slots are full. Clear one (its ×) first.'); return; }
      saveHotbar(ch, hb);
    });
    if (me && !me.isGM) queueMicrotask(() => hotbarDragSource(b, key));
    return b;
  }

  // Lets a player drag a sheet row (the one holding this star) onto a hotbar slot.
  function hotbarDragSource(star, key) {
    const parent = star.parentElement;
    const row = parent && (parent.closest('.sp-row, li, summary, .ab-box, .stat-box, .atk-row, .res-row') || parent);
    if (!row || row.dataset.hbKey || row.querySelector('input, textarea, select')) return;
    row.dataset.hbKey = key;
    row.draggable = true;
    row.classList.add('hb-draggable');
    row.addEventListener('dragstart', e => {
      e.stopPropagation();
      e.dataTransfer.setData('text/x-hotbar', key);
      e.dataTransfer.effectAllowed = 'copyMove';
      document.body.classList.add('hb-dragging');
    });
    row.addEventListener('dragend', () => document.body.classList.remove('hb-dragging'));
  }

  // One quick-action chip for a favourite key ("skill:stealth", "attack:Longsword", "spell:Fire Bolt", "res:cls:Fighter:Second Wind").
  function quickAction(ch, eff, key, mine) {
    const name = charName(ch);
    const label = what => `${name}: ${what}`;
    const cut = key.indexOf(':');
    const kind = key.slice(0, cut);
    const id = key.slice(cut + 1);
    const chip = el('span', 'qa');
    if (kind === 'skill') {
      const s = eff.skills.find(x => x.id === id);
      if (!s) return null;
      chip.append(icon(`abilities/${ABILITY_ICON[s.ability]}`), el('span', 'qa-name', s.name), modRoll(s.mod, s.dice, label(s.name), '', s.notes));
    } else if (kind === 'save') {
      const s = eff.saves.find(x => x.ability === id);
      if (!s) return null;
      chip.append(icon('trait-saves'), el('span', 'qa-name', `${id} save`), modRoll(s.mod, s.dice, label(`${id} save`), '', s.notes));
    } else if (kind === 'check') {
      const a = eff.abilities.find(x => x.ability === id);
      if (!a) return null;
      chip.append(icon(`abilities/${ABILITY_ICON[id]}`), el('span', 'qa-name', `${id} check`), modRoll(a.check.mod, a.check.dice, label(`${id} check`), '', a.check.notes));
    } else if (kind === 'init') {
      chip.append(icon('action/ready'), el('span', 'qa-name', 'Initiative'), modRoll(eff.initiative.mod, eff.initiative.dice, label('Initiative'), '', eff.initiative.notes));
    } else if (kind === 'attack') {
      const a = eff.attacks.find(x => x.name === id);
      if (!a) return null;
      const dmgLabel = label(`${a.name} (${(a.type || 'damage').toLowerCase()})`);
      chip.append(damageIcon(a.type), el('span', 'qa-name', a.name), withDamage(modRoll(a.hit, a.hitDice, label(`${a.name} (attack)`)), a.damage, dmgLabel),
        rollButton(a.damage.replace(/([+-])/g, ' $1 ').replace(/\s+/g, ' ').trim(), a.damage, dmgLabel, undefined, { kind: 'damage' }));
    } else if (kind === 'spell') {
      const sp = eff.spells.find(x => x.name === id);
      if (!sp) return null;
      const dt = spellDamageType(sp.desc);
      chip.append(dt ? damageIcon(dt) : icon('activity/cast'));
      const nm = el('button', 'qa-name link-like', sp.name);
      nm.title = 'Open in the Spells tab';
      nm.addEventListener('click', () => { openSheet(ch.id); sheetTab = 'spells'; renderSheet(ch, true); });
      chip.append(nm, ...spellQuickButtons(sp, eff, label));
    } else if (kind === 'res') {
      const r = eff.resources.find(x => x.key === id);
      if (!r) return null;
      chip.append(icon('action/restore-use'), el('span', 'qa-name', r.name), resourceControl(ch, r, mine, true));
    } else return null;
    chip.classList.add('qa-' + kind);
    return chip;
  }

  // Inline buttons for a spell: its spell attack, its first damage roll, its save.
  function spellQuickButtons(sp, eff, label) {
    const out = [];
    const sc = eff.spellcasting[0];
    const dice = (String(sp.desc || '').match(/\b\d+d\d+(?:\s*[+-]\s*\d+)?\b/) || [])[0];
    if (sc && sp.attack) out.push(withDamage(modRoll(sc.attack, sc.attackDice, label(`${sp.name} (attack)`)), dice, label(spellRollWhat(sp))));
    const area = spellArea(sp).shape;
    if (dice) {
      const b = rollButton(dice.replace(/\s+/g, ' '), dice, label(spellRollWhat(sp)));
      // An area spell: rolling its damage puts its template under your pointer straight away.
      if (area) { b.addEventListener('click', () => showSpellOnMap(sp)); b.title = `${b.title || 'Roll'} and place the ${area.size}-ft ${KIND_WORDS[area.kind]}`; }
      out.push(b);
    }
    if (sc && sp.save) out.push(el('span', 'tag', `${sp.save} DC ${sc.dc}`));
    if (area) out.push(templateButton(sp, area));
    return out;
  }
  // A small button that puts a spell's area on the map (a 20-ft circle, a 15-ft cone…).
  function templateButton(sp, area) {
    const b = el('button', 'tpl-btn');
    b.type = 'button';
    b.append(el('i', 'ico tpl-ico'), el('span', '', `${area.size} ft`));
    b.title = `Place ${sp.name}'s ${area.size}-ft ${KIND_WORDS[area.kind]} on the map`;
    b.addEventListener('click', e => { e.stopPropagation(); showSpellOnMap(sp); });
    return b;
  }

  // Pips for small pools (Action Surge, Rage), a counter with − and + for big ones (Ki, Lay on Hands).
  function resourceControl(ch, r, mine, compact) {
    const left = r.max - r.used;
    const set = used => send('character:resource', { id: ch.id, key: r.key, used });
    const wrap = el('span', 'res-ctl' + (left === 0 ? ' spent' : ''));
    if (r.max <= 8) {
      for (let i = 0; i < r.max; i++) {
        const avail = i < left;
        const pip = el('button', 'res-pip' + (avail ? '' : ' used'));
        pip.type = 'button';
        pip.disabled = !mine;
        pip.title = avail ? `Use ${r.name}` : `Recover a use of ${r.name}`;
        pip.setAttribute('aria-label', `${r.name}: ${left} of ${r.max} left`);
        pip.addEventListener('click', () => set(avail ? r.used + 1 : r.used - 1));
        wrap.append(pip);
      }
    } else {
      const minus = el('button', 'step', '−');
      const plus = el('button', 'step', '+');
      minus.disabled = plus.disabled = !mine;
      minus.title = `Use ${compact ? 'one' : 'some'}`;
      plus.title = 'Recover one';
      minus.addEventListener('click', () => set(Math.min(r.max, r.used + 1)));
      plus.addEventListener('click', () => set(Math.max(0, r.used - 1)));
      wrap.append(minus, el('b', 'res-count', `${left}/${r.max}`), plus);
    }
    return wrap;
  }

  // ---- the hero hotbar along the bottom of the map ----
  // Players see their own hero; the GM sees the hero whose token is selected.
  let hotbarMin = local.get('hotbarMin') === '1';
  function hotbarHero() {
    if (!me || !state || !characters.length) return null;
    const picked = selectedId && characters.find(c => c.tokenId === selectedId);
    if (picked) return picked;
    return me.isGM ? null : characters[0];
  }
  function renderHotbar() {
    const bar = $('#hotbar');
    const ch = hotbarHero();
    if (!ch) { bar.hidden = true; return; }
    const eff = SheetCalc.calc(ch);
    const t = charToken(ch);
    const hp = t && t.hp ? t.hp : { cur: eff.hpMax, max: eff.hpMax, temp: 0 };
    const mine = canEditChar(ch);
    bar.hidden = false;
    bar.classList.toggle('min', hotbarMin);
    bar.classList.toggle('player', !me.isGM);

    const face = el('button', 'hero-face hb-face');
    face.title = `Open ${charName(ch)}'s sheet`;
    if (ch.image) face.style.backgroundImage = `url("${ch.image}")`; else face.textContent = initials(charName(ch));
    face.addEventListener('click', () => openSheet(ch.id));

    const vitals = el('div', 'hb-vitals');
    const top = el('div', 'hb-top');
    top.append(el('b', 'hb-name', charName(ch)));
    const ac = el('span', 'hb-ac');
    ac.title = 'Armour Class';
    ac.append(icon('checked-shield'), String(eff.ac));
    top.append(ac);
    for (const c of (t && t.conditions) || []) top.append(condIcon(c, 'hb-cond'));
    top.append(secretBadge());
    const hpRow = el('div', 'hb-hp' + (hp.cur <= hp.max / 2 ? ' low' : ''));
    const barEl = el('span', 'sum-bar');
    const fill = el('span', 'fill');
    fill.style.width = clamp(hp.cur / hp.max, 0, 1) * 100 + '%';
    barEl.append(fill);
    hpRow.append(barEl, el('span', 'hb-hp-text', `${hp.cur}/${hp.max}${hp.temp ? ` +${hp.temp}` : ''}`));
    vitals.append(top, hpRow);
    // Down: the death saves take the place of the hit point bar.
    const ds = t && deathStrip(t);
    if (ds) { ds.classList.add('hb-death'); hpRow.replaceWith(ds); }

    const toggle = el('button', 'win-btn hb-toggle', hotbarMin ? '▴' : '▾');
    toggle.title = hotbarMin ? 'Show quick actions' : 'Hide quick actions';
    toggle.setAttribute('aria-label', toggle.title);
    toggle.addEventListener('click', () => { hotbarMin = !hotbarMin; local.set('hotbarMin', hotbarMin ? '1' : '0'); renderHotbar(); });

    // Players get a row of ten numbered slots over their vitals, spell slots and uses; the GM keeps the simple strip.
    if (me.isGM) { bar.replaceChildren(face, vitals, gmHotbarActions(ch, eff, mine), toggle); return; }
    const row = el('div', 'hb-row');
    row.append(face, vitals, ...[hotbarTray(ch, eff, mine)].filter(Boolean), toggle);
    bar.replaceChildren(hotbarSlotsEl(ch, eff, mine), row);
  }

  function gmHotbarActions(ch, eff, mine) {
    const acts = el('div', 'hb-actions');
    const keys = hotbarSlots(ch, eff).filter(Boolean);
    const chips = keys.map(k => quickAction(ch, eff, k, mine)).filter(Boolean);
    acts.append(...chips);
    for (const r of eff.resources.slice(0, 4)) {
      if (keys.includes(`res:${r.key}`)) continue;
      const chip = el('span', 'qa qa-res');
      chip.title = `${r.name}: ${r.max - r.used} of ${r.max} left`;
      chip.append(el('span', 'qa-name', r.name), resourceControl(ch, r, mine, true));
      acts.append(chip);
    }
    if (!acts.childElementCount) acts.append(el('span', 'hint', 'Star ☆ skills, attacks and spells on the sheet to put them here.'));
    return acts;
  }

  // ---- the player's numbered hotbar: slots 1-9 and 0 ----
  const HB_SIZE = 10;
  const savedHotbar = ch => (ch.custom && Array.isArray(ch.custom.hotbar)
    ? Array.from({ length: HB_SIZE }, (_, i) => ch.custom.hotbar[i] || '') : null);
  const saveHotbar = (ch, slots) => send('character:edit', { id: ch.id, field: 'hotbar', value: slots });
  // Until the player arranges it, the bar is filled from their starred actions (or initiative and two attacks).
  function hotbarSlots(ch, eff) {
    const saved = savedHotbar(ch);
    if (saved) return saved;
    const f = favs(ch);
    const start = f.length ? f : ['init:', ...eff.attacks.slice(0, 2).map(a => `attack:${a.name}`)];
    return Array.from({ length: HB_SIZE }, (_, i) => start[i] || '');
  }
  const slotNumber = i => String((i + 1) % 10);

  function hotbarSlotsEl(ch, eff, mine) {
    const slots = hotbarSlots(ch, eff);
    const wrap = el('div', 'hb-slots');
    slots.forEach((key, i) => {
      const cell = el('div', 'hb-slot');
      cell.dataset.slot = i;
      cell.append(el('span', 'hb-key', slotNumber(i)));
      const chip = key ? slotChip(ch, eff, key, mine) : null;
      if (chip) {
        cell.classList.add('filled');
        cell.append(chip);
        if (mine) {
          cell.draggable = true;
          const x = el('button', 'hb-clear', '×');
          x.type = 'button';
          x.title = 'Clear this slot';
          x.setAttribute('aria-label', `Clear slot ${slotNumber(i)}`);
          x.addEventListener('click', () => { const next = slots.slice(); next[i] = ''; saveHotbar(ch, next); });
          cell.append(x);
          cell.addEventListener('dragstart', e => {
            e.dataTransfer.setData('text/x-hotbar', key);
            e.dataTransfer.setData('text/x-hotbar-from', String(i));
            e.dataTransfer.effectAllowed = 'move';
            document.body.classList.add('hb-dragging');
          });
          // Dropped somewhere that isn't a slot: take it off the bar.
          cell.addEventListener('dragend', e => {
            document.body.classList.remove('hb-dragging');
            if (e.dataTransfer.dropEffect === 'none') { const next = slots.slice(); next[i] = ''; saveHotbar(ch, next); }
          });
        }
      } else {
        cell.classList.add('empty');
        cell.title = mine ? `Slot ${slotNumber(i)} is empty. Drag a skill, save, attack, spell or limited use here from your sheet.` : `Slot ${slotNumber(i)} is empty.`;
      }
      if (mine) {
        cell.addEventListener('dragover', e => {
          if (!e.dataTransfer.types.includes('text/x-hotbar')) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = e.dataTransfer.types.includes('text/x-hotbar-from') ? 'move' : 'copy';
          cell.classList.add('over');
        });
        cell.addEventListener('dragleave', () => cell.classList.remove('over'));
        cell.addEventListener('drop', e => {
          e.preventDefault();
          cell.classList.remove('over');
          document.body.classList.remove('hb-dragging');
          const dropped = e.dataTransfer.getData('text/x-hotbar');
          if (!dropped) return;
          const from = e.dataTransfer.getData('text/x-hotbar-from');
          const next = slots.slice();
          if (from !== '') { const j = Number(from); [next[i], next[j]] = [next[j], next[i]]; } // swap two slots
          else { const j = next.indexOf(dropped); if (j >= 0) next[j] = next[i]; next[i] = dropped; } // from the sheet
          saveHotbar(ch, next);
        });
      }
      wrap.append(cell);
    });
    return wrap;
  }

  // A quick-action chip squeezed into a slot tile: short roll labels, the full name on hover,
  // and a limited use shown as "2/3" that spends one when clicked.
  function slotChip(ch, eff, key, mine) {
    if (key.startsWith('res:')) {
      const r = eff.resources.find(x => x.key === key.slice(4));
      if (!r) return null;
      const left = r.max - r.used;
      const chip = el('span', 'qa qa-res');
      const use = el('button', 'rollable hb-use' + (left ? '' : ' spent'), `${left}/${r.max}`);
      use.type = 'button';
      use.disabled = !mine || !left;
      use.title = left ? `Use ${r.name} (${left} of ${r.max} left)` : `${r.name}: none left`;
      use.addEventListener('click', e => { e.stopPropagation(); send('character:resource', { id: ch.id, key: r.key, used: r.used + 1 }); });
      chip.append(icon('action/restore-use'), el('span', 'qa-name', r.name), use);
      chip.querySelector('.qa-name').title = r.name;
      return chip;
    }
    const chip = quickAction(ch, eff, key, mine);
    if (!chip) return null;
    const nm = chip.querySelector('.qa-name');
    if (nm) nm.title = nm.title || nm.textContent;
    for (const b of chip.querySelectorAll('.rollable')) b.textContent = b.textContent.replace(/\s+/g, '').replace(/^1d/, 'd');
    for (const t of chip.querySelectorAll('.tag')) { chip.title = t.textContent; t.remove(); }
    return chip;
  }

  // Spell slots and limited uses that aren't already on a slot, as small pip columns.
  function hotbarTray(ch, eff, mine) {
    const keys = hotbarSlots(ch, eff);
    const tray = el('div', 'hb-tray');
    const slotCol = (nm, slot, level) => {
      const col = el('div', 'hb-col');
      col.title = `${nm} spell slots: ${slot.max - slot.used} of ${slot.max} left`;
      col.append(el('span', 'hb-col-name', nm));
      const pips = el('span', 'pips');
      for (let i = 0; i < slot.max; i++) {
        const used = i < slot.used;
        const pip = el('button', 'pip' + (used ? ' used' : ''));
        pip.type = 'button';
        pip.disabled = !mine;
        pip.setAttribute('aria-label', `${nm} slot ${i + 1}, ${used ? 'spent' : 'available'}`);
        pip.addEventListener('click', () => send('character:slot', { id: ch.id, level, used: used ? i : i + 1 }));
        pips.append(pip);
      }
      col.append(pips);
      return col;
    };
    for (const s of eff.slots) tray.append(slotCol(ordinal(s.level), s, s.level));
    if (eff.pact) tray.append(slotCol('Pact', eff.pact, 'pact'));
    for (const r of eff.resources) {
      if (keys.includes(`res:${r.key}`)) continue;
      const col = el('div', 'hb-col');
      col.title = `${r.name}: ${r.max - r.used} of ${r.max} left`;
      col.append(el('span', 'hb-col-name', r.name), resourceControl(ch, r, mine, true));
      tray.append(col);
      if (tray.childElementCount >= 12) break;
    }
    return tray.childElementCount ? tray : null;
  }

  // Number keys fire a slot: its first roll, or one use of a limited ability.
  function fireHotbarSlot(i) {
    const bar = $('#hotbar');
    const cell = !bar.hidden && bar.querySelector(`.hb-slot[data-slot="${i}"]`);
    const btn = cell && cell.querySelector('.qa .rollable');
    if (!btn || btn.disabled) return;
    btn.click();
    cell.classList.remove('fired');
    void cell.offsetWidth;
    cell.classList.add('fired');
  }
  $('#hotbar').addEventListener('pointerdown', e => e.stopPropagation()); // don't pan the map from the hotbar
  $('#hotbar').addEventListener('dblclick', e => e.stopPropagation());

  // ---- the pinned summary at the top of the sheet ----
  function sheetSummary(ch, eff, { mine, label, hp, t }) {
    const box = el('div', 'sheet-summary');
    const row1 = el('div', 'sum-row');
    const hpBox = el('div', 'sum-hp' + (hp.cur <= hp.max / 2 ? ' low' : ''));
    const bar = el('span', 'sum-bar');
    const fill = el('span', 'fill');
    fill.style.width = clamp(hp.cur / hp.max, 0, 1) * 100 + '%';
    bar.append(fill);
    if (hp.temp) { const tmp = el('span', 'temp'); tmp.style.width = clamp(hp.temp / hp.max, 0, 1) * 100 + '%'; bar.append(tmp); }
    hpBox.append(icon('hit-points', 'hp-ico', 'Hit points'), el('b', '', `${hp.cur}`), el('span', 'of', `/ ${hp.max}`), bar);
    if (hp.temp) hpBox.append(el('span', 'temp-hp', `+${hp.temp}`));
    const stat = (ic, title, value) => { const s = el('span', 'sum-stat'); s.title = title; s.append(icon(ic, '', title), value instanceof Node ? value : el('b', '', value)); return s; };
    row1.append(hpBox,
      stat('checked-shield', 'Armour Class', String(eff.ac)),
      stat('action/ready', 'Initiative', modRoll(eff.initiative.mod, eff.initiative.dice, label('Initiative'), '', eff.initiative.notes)),
      stat('movement/walk', 'Speed', loadedSpeed(ch, eff).split(',')[0]));
    const conds = el('span', 'sum-conds');
    if (t) {
      for (const c of t.conditions || []) conds.append(condIcon(c, 'sum-cond'));
      if (t.exhaustion) conds.append(icon(`statuses/exhaustion-${Math.min(6, t.exhaustion)}`, 'sum-cond', `Exhaustion ${t.exhaustion}`));
    }
    if (conds.childElementCount) row1.append(conds);
    box.append(row1);
    // At 0 hit points: the death saves, right at the top.
    const ds = t && deathStrip(t);
    if (ds) box.append(ds);
    // What the conditions mean for the rolls (a reminder: Alt-click rolls with advantage, Ctrl-click with disadvantage).
    const nudge = t ? condNudge(t) : '';
    if (nudge) box.append(el('p', 'cond-nudge', nudge));

    // Resources, spell slots and hit dice
    if (eff.resources.length || eff.slots.length || eff.pact || eff.hitDice.length) {
      const row2 = el('div', 'sum-row sum-res');
      if (eff.hitDice.length) {
        const hd = el('span', 'res-chip hd-chip');
        hd.title = 'Hit dice left: spend them on a short rest (Short rest on the Character page)';
        hd.append(el('span', 'res-name', 'Hit dice'), el('b', '', eff.hitDice.map(h => `${h.max - h.used}/${h.max} d${h.die}`).join(' · ')));
        row2.append(hd);
      }
      for (const r of eff.resources) {
        const chip = el('span', 'res-chip');
        chip.title = `${r.name}: ${r.max - r.used} of ${r.max} left · recovers on a ${r.reset === 'other' ? 'special condition' : r.reset + ' rest'}`;
        chip.append(el('span', 'res-name', r.name), resourceControl(ch, r, mine, true));
        row2.append(chip);
      }
      if (eff.slots.length || eff.pact) {
        const slots = el('span', 'res-chip slots-chip');
        slots.title = 'Spell slots left: click one to spend it, Shift-click to get one back';
        slots.append(icon('items/spell'));
        const slotBtn = (key, text, s) => {
          const b = el(mine ? 'button' : 'span', 'slot-mini' + (s.used >= s.max ? ' spent' : ''), text);
          if (mine) {
            b.type = 'button';
            b.title = `${s.max - s.used} of ${s.max} left · click to spend one, Shift-click to get one back`;
            b.addEventListener('click', e => {
              const used = e.shiftKey ? Math.max(0, s.used - 1) : Math.min(s.max, s.used + 1);
              if (used !== s.used) send('character:slot', { id: ch.id, level: key, used });
            });
          }
          return b;
        };
        for (const s of eff.slots) slots.append(slotBtn(s.level, `${ordinal(s.level)} ${s.max - s.used}/${s.max}`, s));
        if (eff.pact) slots.append(slotBtn('pact', `Pact ${eff.pact.max - eff.pact.used}/${eff.pact.max}`, eff.pact));
        row2.append(slots);
      }
      box.append(row2);
    }

    // Quick actions
    // The same ten as the hotbar, in its order.
    const row3 = el('div', 'sum-row sum-qa');
    const chips = hotbarSlots(ch, eff).filter(Boolean).map(k => quickAction(ch, eff, k, mine)).filter(Boolean);
    row3.append(...chips);
    if (mine && !savedHotbar(ch) && !favs(ch).length) row3.append(el('span', 'hint qa-hint', 'Star ☆ any skill, save, attack or spell to put it here and on the hotbar.'));
    box.append(row3);
    return box;
  }

  // ---- Character page: the classic three columns ----
  function mainPage(ch, eff, { edit, mine, label, hp, t, custom }) {
    const grid = el('div', 'sheet-grid');

    // Column 1: ability scores
    const abil = el('div', 'col-abil');
    eff.abilities.forEach((a, i) => {
      const box = el('div', 'ab-box');
      const abName = el('span', 'ab-name');
      abName.append(icon(`abilities/${ABILITY_ICON[a.ability]}`), a.ability);
      box.append(abName);
      const st = starBtn(ch, `check:${a.ability}`, mine);
      if (st) { st.classList.add('ab-star'); box.append(st); }
      box.append(modRoll(a.check.mod, a.check.dice, label(`${a.ability} check`), 'ab-mod', a.check.notes));
      if (edit) {
        const setScore = custom.scores && custom.scores[a.ability] != null ? custom.scores[a.ability] : (ch.abilities[i] || {}).score;
        const inp = editField(setScore, v => charEdit(ch, 'scores', { [a.ability]: v === '' ? null : Number(v) }), { type: 'number', min: 1, max: 30, cls: 'ab-score-input', label: `${a.ability} score` });
        box.append(inp);
      } else {
        box.append(el('span', 'ab-score', String(a.score)));
      }
      abil.append(box);
    });

    // Column 2: proficiency, saves, skills
    const col2 = el('div', 'col-skills');
    const small = el('div', 'mini-row');
    const pbBox = el('div', 'mini-box');
    pbBox.append(el('b', '', signed(eff.pb)), el('span', '', 'Proficiency bonus'));
    const ppBox = el('div', 'mini-box');
    ppBox.append(el('b', '', String(eff.passivePerception)), el('span', '', 'Passive Perception'));
    small.append(pbBox, ppBox);
    col2.append(small);

    const profDot = (level, onClick, title) => {
      const d = el(onClick ? 'button' : 'span', 'prof-dot l' + String(level).replace('.', ''), level === 2 ? '◆' : level === 1 ? '●' : level === 0.5 ? '◐' : '○');
      d.title = title || (level === 2 ? 'Expertise' : level === 1 ? 'Proficient' : level === 0.5 ? 'Half proficiency' : 'Not proficient');
      if (onClick) { d.type = 'button'; d.addEventListener('click', onClick); }
      return d;
    };
    const saves = el('ul', 'check-list');
    for (const s of eff.saves) {
      const li = el('li');
      li.append(profDot(s.prof, edit ? () => charEdit(ch, 'saveProf', { [s.ability]: s.prof ? 0 : 1 }) : null),
        modRoll(s.mod, s.dice, label(`${s.ability} save`), 'check-mod', s.notes), el('span', 'check-name', { STR: 'Strength', DEX: 'Dexterity', CON: 'Constitution', INT: 'Intelligence', WIS: 'Wisdom', CHA: 'Charisma' }[s.ability]));
      const sst = starBtn(ch, `save:${s.ability}`, mine);
      if (sst) li.append(sst);
      saves.append(li);
    }
    col2.append(panel('Saving throws', saves));
    const skills = el('ul', 'check-list');
    const nextProf = p => (p === 0 ? 1 : p === 1 ? 2 : p === 2 ? 0.5 : 0);
    for (const s of eff.skills) {
      const li = el('li');
      li.append(profDot(s.prof, edit ? () => charEdit(ch, 'skillProf', { [s.id]: nextProf(s.prof) }) : null, edit ? 'Click to change: none → proficient → expertise → half' : null),
        modRoll(s.mod, s.dice, label(s.name), 'check-mod', s.notes), el('span', 'check-name', s.name), el('small', '', s.ability));
      const kst = starBtn(ch, `skill:${s.id}`, mine);
      if (kst) li.append(kst);
      skills.append(li);
    }
    col2.append(panel('Skills', skills));

    // Column 3: combat
    const col3 = el('div', 'col-combat');
    const trio = el('div', 'combat-trio');
    const acBox = el('div', 'shield');
    acBox.append(el('span', 'tiny', 'Armour'));
    if (edit) acBox.append(editField(custom.ac ?? eff.ac, v => charEdit(ch, 'ac', v === '' ? null : Number(v)), { type: 'number', min: 0, max: 50, label: 'Armour Class' }));
    else acBox.append(el('b', '', String(eff.ac)));
    acBox.append(el('span', 'tiny', 'Class'));
    const initBox = el('div', 'stat-box');
    initBox.append(modRoll(eff.initiative.mod, eff.initiative.dice, label('Initiative'), 'big', eff.initiative.notes), el('span', 'tiny', 'Initiative'));
    const ist = starBtn(ch, 'init:', mine);
    if (ist) { ist.classList.add('box-star'); initBox.append(ist); }
    const spBox = el('div', 'stat-box');
    if (edit) spBox.append(editField(custom.speed ?? ch.speed, v => charEdit(ch, 'speed', v || null), { label: 'Speed' }));
    else {
      const ls = loadedSpeed(ch, eff);
      const b = el('b', 'big' + (ls !== eff.speed ? ' slowed' : ''), ls.split(',')[0]);
      if (ls !== eff.speed) b.title = `${eff.speed.split(',')[0]} unladen: ${carriedLoad(ch, eff).label}`;
      spBox.append(b);
    }
    spBox.append(el('span', 'tiny', eff.speed.includes(',') && !edit ? eff.speed.split(',').slice(1).join(',').trim() : 'Speed'));
    trio.append(acBox, initBox, spBox);
    col3.append(trio);

    // Hit points
    const hpBox = el('section', 'panel hp-panel');
    const hpTop = el('div', 'hp-top');
    hpTop.append(el('span', 'tiny', 'Hit point maximum'));
    if (edit) hpTop.append(editField(custom.hpMax ?? eff.hpMax, v => charEdit(ch, 'hpMax', v === '' ? null : Number(v)), { type: 'number', min: 1, max: 9999, label: 'Hit point maximum' }));
    else hpTop.append(el('b', '', String(hp.max)));
    hpBox.append(hpTop);
    const hpNow = el('div', 'hp-now' + (hp.cur <= hp.max / 2 ? ' low' : ''));
    hpNow.append(el('b', '', String(hp.cur)), el('span', 'tiny', 'Current hit points'));
    if (hp.temp) hpNow.append(el('span', 'temp-hp', `+${hp.temp} temporary`));
    hpBox.append(hpNow);
    if (t && canControl(t)) {
      const quick = el('div', 'hp-quick');
      const amt = el('input');
      amt.type = 'number'; amt.min = 0; amt.placeholder = 'Amount'; amt.setAttribute('aria-label', 'Amount');
      const apply = kind => {
        const v = Math.round(Number(amt.value));
        if (v > 0) { send('token:hp', { id: t.id, [kind]: v }); amt.value = ''; }
      };
      const dmg = el('button', 'tile dmg', 'Damage');
      const heal = el('button', 'tile heal', 'Heal');
      const tmp = el('button', 'tile', 'Temp');
      dmg.addEventListener('click', () => apply('damage'));
      heal.addEventListener('click', () => apply('heal'));
      tmp.addEventListener('click', () => { const v = Math.round(Number(amt.value)); if (v >= 0) { send('token:hp', { id: t.id, temp: v }); amt.value = ''; } });
      quick.append(amt, dmg, heal, tmp);
      hpBox.append(quick);
    }
    if (mine) {
      const rest = el('div', 'rest-row');
      const sr = el('button', 'link', 'Short rest');
      const lr = el('button', 'link', 'Long rest');
      lr.title = 'Full hit points, every spell slot, features, half your hit dice';
      sr.title = 'Spend hit dice to heal; short-rest features and pact slots come back';
      sr.addEventListener('click', () => openRest(ch, 'short'));
      lr.addEventListener('click', () => openRest(ch, 'long'));
      rest.append(sr, lr);
      hpBox.append(rest);
    }
    col3.append(hpBox);

    // Attacks
    const atk = el('div', 'atk-table');
    const head = el('div', 'atk-row atk-head');
    head.append(el('span', '', 'Name'), el('span', '', 'Atk'), el('span', '', 'Damage / type'));
    atk.append(head);
    for (const a of eff.attacks) {
      const row = el('div', 'atk-row');
      const nm = el('span', 'atk-name');
      nm.append(damageIcon(a.type), a.name);
      const ast = starBtn(ch, `attack:${a.name}`, mine);
      if (ast) nm.prepend(ast);
      nm.title = [a.range, a.props, a.custom ? 'Added at the table' : ''].filter(Boolean).join(' · ');
      const dmgLabel = label(`${a.name} (${(a.type || 'damage').toLowerCase()})`);
      const hit = withDamage(modRoll(a.hit, a.hitDice, label(`${a.name} (attack)`), '', []), a.damage, dmgLabel);
      const dmg = rollButton(a.damage.replace(/([+-])/g, ' $1 ').replace(/\s+/g, ' ').trim(), a.damage, dmgLabel, undefined, { kind: 'damage' });
      if (a.notes.length) { row.classList.add('adjusted'); nm.title += `\n${a.notes.join('\n')}`; }
      const dmgCell = el('span', 'atk-dmg');
      dmgCell.append(dmg, el('small', '', a.type));
      row.append(nm, hit, dmgCell);
      if (edit) {
        const tools = el('span', 'row-tools');
        if (a.custom) {
          const e1 = el('button', 'icon-btn', '✎');
          e1.title = 'Edit';
          e1.addEventListener('click', () => openAttackForm(ch, (custom.attacks || []).find(x => x.id === a.id)));
          const d1 = el('button', 'icon-btn', '✕');
          d1.title = 'Remove';
          d1.addEventListener('click', () => send('character:removeItem', { id: ch.id, list: 'attacks', itemId: a.id }));
          tools.append(e1, d1);
        } else {
          const h1 = el('button', 'icon-btn', '✕');
          h1.title = 'Hide this imported attack';
          h1.addEventListener('click', () => charEdit(ch, 'hiddenAttacks', [...(custom.hiddenAttacks || []), a.name]));
          tools.append(h1);
        }
        row.append(tools);
      }
      atk.append(row);
    }
    if (!eff.attacks.length) atk.append(el('p', 'empty', 'No attacks yet.'));
    const atkPanel = panel('Attacks & spellcasting', atk);
    for (const sc of eff.spellcasting) {
      const p = el('p', 'sc-line');
      p.append(el('b', '', sc.className), ` ${sc.ability} · save DC ${sc.dc} · attack `, modRoll(sc.attack, sc.attackDice, label('Spell attack')));
      atkPanel.append(p);
    }
    if (edit) {
      const add = el('button', 'link', '+ Add an attack');
      add.addEventListener('click', () => openAttackForm(ch, null));
      atkPanel.append(add);
      if ((custom.hiddenAttacks || []).length) {
        const show = el('button', 'link', `Show ${custom.hiddenAttacks.length} hidden imported attack(s)`);
        show.addEventListener('click', () => charEdit(ch, 'hiddenAttacks', []));
        atkPanel.append(show);
      }
      atkPanel.append(el('div', 'attack-form-slot'));
    }
    col3.append(atkPanel);

    // Below: bonuses, proficiencies, classes (in edit mode)
    const lower = el('div', 'sheet-lower');
    lower.append(adjustmentsPanel(ch, eff, { mine }));
    // Proficiencies and training, in blocks like D&D Beyond's (Armor, Weapons, Tools, Languages, Senses).
    // The hero's player can change any of them in place (the pencil), not only in Edit sheet.
    const profPanel = panel('Proficiencies & training');
    const profBlocks = el('div', 'prof-blocks');
    const profText = custom.proficiencies ?? ch.proficiencies ?? '';
    // "Armor: Light armor. Weapons: Simple weapons. Tools: Thieves' Tools" in its parts (anything else stays whole).
    const parts = {};
    const re = /(Armor|Weapons|Tools)\s*:\s*([^]*?)(?=\.\s*(?:Armor|Weapons|Tools)\s*:|\.?\s*$)/g;
    let pm;
    while ((pm = re.exec(profText))) parts[pm[1]] = pm[2].trim();
    const structured = Object.keys(parts).length > 0;
    const setPart = (key, val) => {
      const next = { ...parts, [key]: val };
      return ['Armor', 'Weapons', 'Tools'].filter(x => next[x]).map(x => `${x}: ${next[x]}`).join('. ');
    };
    const block = (title, value, save, multiline) => {
      const b = el('div', 'prof-block');
      const head = el('div', 'prof-head');
      head.append(el('span', '', title));
      const body = el('div', 'prof-body', value || '—');
      if (mine || edit) {
        const pen = el('button', 'icon-btn pen', '✎');
        pen.type = 'button';
        pen.title = `Change ${title.toLowerCase()}`;
        pen.setAttribute('aria-label', pen.title);
        pen.addEventListener('click', () => {
          const inp = editField(value || '', v => save(v), { textarea: multiline, rows: 2 });
          body.replaceWith(inp);
          (inp.querySelector('input,textarea') || inp).focus();
        });
        head.append(pen);
      }
      b.append(head, body);
      profBlocks.append(b);
    };
    if (structured || !profText) {
      for (const key of ['Armor', 'Weapons', 'Tools']) block(key === 'Armor' ? 'Armor' : key, parts[key], v => charEdit(ch, 'proficiencies', setPart(key, (v || '').trim()) || null));
    } else block('Armor, weapons & tools', profText, v => charEdit(ch, 'proficiencies', v || null), true);
    block('Languages', custom.languages ?? ch.languages ?? '', v => charEdit(ch, 'languages', v || null));
    block('Senses', custom.senses ?? ch.senses ?? '', v => charEdit(ch, 'senses', v || null));
    profPanel.append(profBlocks);
    lower.append(profPanel);
    if (edit) lower.append(classesPanel(ch, eff));

    grid.append(abil, col2, col3);
    return [grid, lower];
  }

  function openAttackForm(ch, existing) {
    const slot = $('#sheet .attack-form-slot');
    if (!slot) return;
    const a = existing || { name: '', ability: 'STR', prof: true, magic: 0, dmgBonus: 0, dice: '1d8', type: 'Slashing', range: '5 ft.', props: '' };
    const form = el('form', 'mini-form');
    const f = (k, labelText, input) => { const lab = el('label', 'field'); lab.append(labelText, input); input.name = k; return lab; };
    const inp = (v, type) => { const i = el('input'); i.type = type || 'text'; i.value = v ?? ''; return i; };
    const abSel = el('select');
    for (const o of ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA', 'best']) { const op = el('option', '', o === 'best' ? 'STR or DEX (finesse)' : o); op.value = o; abSel.append(op); }
    abSel.value = a.ability;
    const prof = el('input'); prof.type = 'checkbox'; prof.checked = a.prof !== false;
    const profLab = el('label', 'check'); profLab.append(prof, ' Proficient'); prof.name = 'prof';
    form.append(
      el('div', 'row', ''),
    );
    const r1 = el('div', 'row'); r1.append(f('name', 'Name', inp(a.name)), f('dice', 'Damage dice', inp(a.dice)));
    const r2 = el('div', 'row'); r2.append(f('ability', 'Uses', abSel), f('magic', 'Magic +', inp(a.magic, 'number')), f('dmgBonus', 'Extra dmg', inp(a.dmgBonus, 'number')));
    const r3 = el('div', 'row'); r3.append(f('type', 'Damage type', inp(a.type)), f('range', 'Range', inp(a.range)));
    const r4 = el('div', 'row spread');
    const cancel = el('button', 'link', 'Cancel'); cancel.type = 'button';
    cancel.addEventListener('click', () => form.remove());
    const save = el('button', 'plaque small', existing ? 'Save' : 'Add attack'); save.type = 'submit';
    r4.append(profLab, cancel, save);
    form.replaceChildren(r1, r2, r3, f('props', 'Notes (properties)', inp(a.props)), r4);
    form.addEventListener('submit', e => {
      e.preventDefault();
      const v = form.elements;
      send('character:item', { id: ch.id, list: 'attacks', item: {
        id: existing ? existing.id : undefined, name: v.name.value, dice: v.dice.value, ability: v.ability.value, prof: prof.checked,
        magic: Number(v.magic.value) || 0, dmgBonus: Number(v.dmgBonus.value) || 0, type: v.type.value, range: v.range.value, props: v.props.value,
      } });
    });
    slot.replaceChildren(form);
    form.elements.name.focus();
  }

  // ---- Bonuses & penalties ----
  function adjustmentsPanel(ch, eff, { mine }) {
    const p = panel('Bonuses & penalties');
    const custom = ch.custom || {};
    const list = custom.adjustments || [];
    const names = Object.fromEntries(SheetCalc.TARGETS);
    const targetName = tg => names[tg] || (tg.startsWith('attack:') ? `${tg.slice(7)} attacks` : tg.startsWith('damage:') ? `${tg.slice(7)} damage` : tg);
    if (!list.length) p.append(el('p', 'empty', 'None. Add things like Bless (+1d4 to attacks and saves), a cursed blade (−1 to its attacks) or a ring (+1 AC).'));
    const ul = el('ul', 'adj-list');
    for (const a of list) {
      const li = el('li', a.active === false ? 'off' : '');
      const canTouch = mine && (!a.locked || me.isGM);
      const on = el('input');
      on.type = 'checkbox'; on.checked = a.active !== false; on.disabled = !canTouch;
      on.title = 'Active';
      on.addEventListener('change', () => send('character:adjust', { id: ch.id, adjustment: { ...a, active: on.checked } }));
      const text = el('span', 'adj-text');
      text.append(el('b', 'adj-val', a.value), ` ${targetName(a.target)}`);
      if (a.note) text.append(el('i', '', ` · ${a.note}`));
      if (a.locked) text.append(el('span', 'adj-lock', ' 🔒 GM'));
      else if (a.by) text.append(el('span', 'adj-by', ` · ${a.by}`));
      li.append(on, text);
      if (canTouch) {
        const rm = el('button', 'icon-btn', '✕');
        rm.title = 'Remove';
        rm.addEventListener('click', () => send('character:unadjust', { id: ch.id, adjId: a.id }));
        li.append(rm);
      }
      ul.append(li);
    }
    p.append(ul);
    if (mine) {
      const form = el('form', 'adj-form');
      const target = el('select');
      target.setAttribute('aria-label', 'Applies to');
      const group = (title, opts) => {
        const g = el('optgroup'); g.label = title;
        for (const [v, t] of opts) { const o = el('option', '', t); o.value = v; g.append(o); }
        target.append(g);
      };
      group('Common', SheetCalc.TARGETS.slice(0, 10));
      if (eff.attacks.length) group('Weapons', eff.attacks.flatMap(a => [[`attack:${a.name}`, `${a.name}: attack`], [`damage:${a.name}`, `${a.name}: damage`]]));
      group('Abilities', SheetCalc.TARGETS.filter(([v]) => /^(score|save|check):/.test(v)));
      group('Skills', SheetCalc.TARGETS.filter(([v]) => v.startsWith('skill:')));
      const value = el('input');
      value.placeholder = '+1, −2, 1d4';
      value.setAttribute('aria-label', 'Bonus');
      value.required = true;
      value.className = 'adj-value';
      const note = el('input');
      note.placeholder = 'Why (Bless, Cursed sword…)';
      note.setAttribute('aria-label', 'Reason');
      const add = el('button', 'plaque small', 'Add');
      add.type = 'submit';
      const row1 = el('div', 'row'); row1.append(value, target);
      const row2 = el('div', 'row'); row2.append(note);
      if (me.isGM) {
        const lock = el('input'); lock.type = 'checkbox'; lock.checked = !ch.owner || ch.owner !== me.id;
        const lab = el('label', 'check'); lab.title = 'Players cannot change or remove it'; lab.append(lock, ' Lock');
        row2.append(lab);
        form._lock = lock;
      }
      row2.append(add);
      form.append(row1, row2);
      form.addEventListener('submit', e => {
        e.preventDefault();
        send('character:adjust', { id: ch.id, adjustment: { target: target.value, value: value.value.replace(/−/g, '-'), note: note.value, locked: !!(form._lock && form._lock.checked) } });
        value.value = ''; note.value = '';
      });
      p.append(form);
    }
    return p;
  }

  // ---- Classes (edit mode) ----
  function classesPanel(ch, eff) {
    const custom = ch.custom || {};
    const p = panel('Classes & levels');
    const classes = (custom.classes && custom.classes.length ? custom.classes : eff.classes).map(k => ({
      name: k.name, level: k.level, sub: k.sub || '', hitDie: k.hitDie || 8, caster: k.caster || 'none', ability: k.ability || '',
    }));
    const commit = list => charEdit(ch, 'classes', list);
    const tbl = el('div', 'class-table');
    classes.forEach((k, i) => {
      const row = el('div', 'class-row');
      const upd = (field, v) => { const next = classes.map(x => ({ ...x })); next[i][field] = field === 'level' || field === 'hitDie' ? Number(v) : v; commit(next); };
      const sel = (opts, v, field) => { const s = el('select'); for (const [ov, ot] of opts) { const o = el('option', '', ot); o.value = ov; s.append(o); } s.value = String(v); s.addEventListener('change', () => upd(field, s.value)); return s; };
      row.append(
        editField(k.name, v => upd('name', v), { label: 'Class' }),
        editField(k.level, v => upd('level', v), { type: 'number', min: 1, max: 20, label: 'Level', cls: 'lvl' }),
        editField(k.sub, v => upd('sub', v), { placeholder: 'Subclass', label: 'Subclass' }),
        sel([['6', 'd6'], ['8', 'd8'], ['10', 'd10'], ['12', 'd12']], k.hitDie, 'hitDie'),
        sel([['none', 'No casting'], ['full', 'Full caster'], ['half', 'Half caster'], ['half24', 'Half caster (2024, from level 1)'], ['third', 'Third caster'], ['pact', 'Pact magic']], k.caster, 'caster'),
        sel([['', '—'], ['INT', 'INT'], ['WIS', 'WIS'], ['CHA', 'CHA']], k.ability, 'ability'));
      const rm = el('button', 'icon-btn', '✕');
      rm.title = 'Remove class';
      rm.addEventListener('click', () => commit(classes.filter((_, j) => j !== i)));
      row.append(rm);
      tbl.append(row);
    });
    p.append(tbl);
    p.append(el('p', 'hint', 'Changing levels here updates proficiency, spell slots and spellcasting. Use Level up to also add hit points and SRD features.'));
    if (ch.ddbId && custom.classes) {
      const reset = el('button', 'link', 'Go back to the D&D Beyond levels');
      reset.addEventListener('click', () => { charEdit(ch, 'classes', null); charEdit(ch, 'hpMax', null); });
      p.append(reset);
    }
    return p;
  }

  // Search box and filter chips for a long list in the sheet. Filters cards in place (no re-render while typing).
  const listQuery = {};
  const listFilter = {};
  function listTools(key, chips, placeholder) {
    const wrap = el('div', 'list-tools');
    const input = el('input', 'list-search');
    input.type = 'search';
    input.placeholder = placeholder;
    input.setAttribute('aria-label', placeholder);
    input.value = listQuery[key] || '';
    const apply = () => {
      const q = input.value.trim().toLowerCase();
      const f = listFilter[key] || 'all';
      listQuery[key] = input.value;
      const page = wrap.closest('.sheet-page') || wrap.parentElement;
      if (!page) return;
      for (const row of page.querySelectorAll('[data-search]')) {
        const flagOk = f === 'all' || (row.dataset.flags || '').split(' ').includes(f);
        row.hidden = !(flagOk && (!q || row.dataset.search.includes(q)));
      }
      for (const g of page.querySelectorAll('.filter-group')) {
        const rows = g.querySelectorAll('[data-search]');
        g.hidden = rows.length > 0 && [...rows].every(r => r.hidden);
      }
    };
    input.addEventListener('input', apply);
    wrap.append(input);
    if (chips && chips.length) {
      const bar = el('span', 'chips');
      for (const [v, t] of chips) {
        const b = el('button', 'chip-btn' + ((listFilter[key] || 'all') === v ? ' on' : ''), t);
        b.type = 'button';
        b.addEventListener('click', () => {
          listFilter[key] = v;
          bar.querySelectorAll('.chip-btn').forEach(x => x.classList.toggle('on', x === b));
          apply();
        });
        bar.append(b);
      }
      wrap.append(bar);
    }
    requestAnimationFrame(apply);
    return wrap;
  }

  function openSpellForm(ch, existing) {
    const slot = $('#sheet .spell-form-slot');
    if (!slot) return;
    const s = existing || { name: '', level: 1, school: '', time: '1 Action', range: '60 ft.', components: 'V, S', duration: 'Instantaneous', concentration: false, ritual: false, attack: '', save: '', desc: '', prepared: true };
    const form = el('form', 'mini-form card');
    const inp = (k, v, type) => { const i = el('input'); i.name = k; i.type = type || 'text'; i.value = v ?? ''; return i; };
    const lab = (t, x) => { const l = el('label', 'field'); l.append(t, x); return l; };
    const sel = (k, opts, v) => { const x = el('select'); x.name = k; for (const [ov, ot] of opts) { const o = el('option', '', ot); o.value = ov; x.append(o); } x.value = v; return x; };
    const chk = (k, v, t) => { const i = el('input'); i.type = 'checkbox'; i.name = k; i.checked = !!v; const l = el('label', 'check'); l.append(i, ' ' + t); return l; };
    const desc = el('textarea'); desc.name = 'desc'; desc.rows = 5; desc.value = s.desc || '';
    const r = (...k) => { const d = el('div', 'row'); d.append(...k); return d; };
    const cancel = el('button', 'link', 'Cancel'); cancel.type = 'button'; cancel.addEventListener('click', () => form.remove());
    const save = el('button', 'plaque small', existing ? 'Save spell' : 'Add spell'); save.type = 'submit';
    form.append(
      r(lab('Name', inp('name', s.name)), lab('Level', sel('level', Array.from({ length: 10 }, (_, i) => [String(i), i ? String(i) : 'Cantrip']), String(s.level)))),
      r(lab('School', inp('school', s.school)), lab('Casting time', inp('time', s.time))),
      r(lab('Range', inp('range', s.range)), lab('Components', inp('components', s.components))),
      r(lab('Duration', inp('duration', s.duration)), lab('Attack', sel('attack', [['', 'None'], ['melee', 'Melee spell attack'], ['ranged', 'Ranged spell attack']], s.attack || '')), lab('Save', sel('save', [['', 'None'], ...SheetCalc.ABILITIES.map(a => [a, a])], s.save || ''))),
      r(chk('concentration', s.concentration, 'Concentration'), chk('ritual', s.ritual, 'Ritual'), chk('prepared', s.prepared !== false, 'Prepared')),
      lab('Description (dice like 3d6 become clickable)', desc),
      r(cancel, save));
    form.addEventListener('submit', e => {
      e.preventDefault();
      const v = form.elements;
      send('character:item', { id: ch.id, list: 'spells', item: {
        id: existing ? existing.id : undefined, name: v.name.value, level: Number(v.level.value), school: v.school.value, time: v.time.value,
        range: v.range.value, components: v.components.value, duration: v.duration.value, attack: v.attack.value, save: v.save.value,
        concentration: v.concentration.checked, ritual: v.ritual.checked, prepared: v.prepared.checked, desc: desc.value,
      } });
    });
    slot.replaceChildren(form);
    form.elements.name.focus();
  }

  function openFeatureForm(ch, existing) {
    const slot = $('#sheet .feature-form-slot');
    if (!slot) return;
    const form = el('form', 'mini-form card');
    const nm = el('input'); nm.value = existing ? existing.name : ''; nm.required = true;
    const src = el('input'); src.value = existing ? existing.source : ''; src.placeholder = 'e.g. Feat, Fighter 4, Homebrew';
    const txt = el('textarea'); txt.rows = 6; txt.value = existing ? existing.text : '';
    const lab = (t, x) => { const l = el('label', 'field'); l.append(t, x); return l; };
    const row = el('div', 'row'); row.append(lab('Name', nm), lab('Source', src));
    const cancel = el('button', 'link', 'Cancel'); cancel.type = 'button'; cancel.addEventListener('click', () => form.remove());
    const save = el('button', 'plaque small', existing ? 'Save' : 'Add'); save.type = 'submit';
    const act = el('div', 'row spread'); act.append(cancel, save);
    form.append(row, lab('What it does', txt), el('p', 'hint', 'If it changes a number (+1 AC, +2 to saves), also add it under Bonuses & penalties on the Character page.'), act);
    form.addEventListener('submit', e => {
      e.preventDefault();
      send('character:item', { id: ch.id, list: 'features', item: { id: existing ? existing.id : undefined, name: nm.value, source: src.value, text: txt.value } });
    });
    slot.replaceChildren(form);
    nm.focus();
  }

  // ================= spellbook, features and leveling =================
  // SRD spells and feats (CC-BY-4.0), loaded once when first needed.
  let srdSpellsP = null;
  const loadSpells = () => (srdSpellsP = srdSpellsP || fetch(rulesUrl('spells')).then(r => { if (!r.ok) throw new Error('not yet'); return r.json(); }).catch(() => { setTimeout(() => { srdSpellsP = null; }, 0); return []; }));
  let srdFeatsP = null;
  const loadFeats = () => (srdFeatsP = srdFeatsP || fetch(rulesUrl('feats')).then(r => { if (!r.ok) throw new Error('not yet'); return r.json(); }).catch(() => { setTimeout(() => { srdFeatsP = null; }, 0); return []; }));
  // Library spells and feats a player may pick (only when the GM shares them); the GM always has the whole library.
  let choices = { spells: [], feats: [] };
  const librarySpells = () => (me && me.isGM ? library.entries.filter(e => e.kind === 'spell') : choices.spells);
  const libraryFeats = () => (me && me.isGM ? library.entries.filter(e => e.kind === 'feat') : choices.feats);

  const SCHOOLS = ['abjuration', 'conjuration', 'divination', 'enchantment', 'evocation', 'illusion', 'necromancy', 'transmutation'];
  const schoolKey = s => (SCHOOLS.includes(String(s || '').toLowerCase()) ? String(s).toLowerCase() : 'none');
  const spellLevelLine = sp => {
    const sch = sp.school ? String(sp.school).toLowerCase() : 'spell';
    const base = Number(sp.level) === 0 ? `${sp.school || 'Spell'} cantrip` : `${ordinal(Number(sp.level))}-level ${sch}`;
    return base + (sp.ritual ? ' (ritual)' : '');
  };
  const shortRange = r => String(r || '').replace(/\bfeet\b/i, 'ft').replace(/\bfoot\b/i, 'ft');

  // A floating window over the table (level-up, spell pages, items, the builder): the table stays lit and
  // usable behind it. Drag it by its title; clicking one brings it to the front; Esc closes the front one.
  let floatZ = 400;
  function bringToFront(box) { box.style.zIndex = String(++floatZ); }
  function makeDraggable(box, handleSel) {
    box.addEventListener('pointerdown', e => {
      bringToFront(box);
      const h = e.target.closest(handleSel);
      if (!h || !box.contains(h) || e.target.closest('button, input, select, textarea, a, label') || e.button !== 0) return;
      e.preventDefault();
      const r = box.getBoundingClientRect();
      const dx = e.clientX - r.left, dy = e.clientY - r.top;
      box.classList.add('dragging');
      const move = ev => {
        box.style.left = `${clamp(ev.clientX - dx, 8 - r.width + 80, window.innerWidth - 80)}px`;
        box.style.top = `${clamp(ev.clientY - dy, 0, window.innerHeight - 40)}px`;
      };
      const up = () => { box.classList.remove('dragging'); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
  }
  function openModal(cls) {
    const box = el('div', 'card book-modal float-win ' + (cls || ''));
    bringToFront(box);
    // box._onClose, if set, hears about the window closing however it closes (×, Esc, a button).
    const close = () => { if (!box.isConnected) return; box.remove(); document.removeEventListener('keydown', onKey, true); if (box._onClose) box._onClose(); };
    const onKey = e => {
      if (e.key !== 'Escape' || !box.isConnected) return;
      const top = [...document.querySelectorAll('.float-win')].sort((a, b) => Number(b.style.zIndex) - Number(a.style.zIndex))[0];
      if (top === box) { e.stopPropagation(); close(); }
    };
    document.addEventListener('keydown', onKey, true);
    makeDraggable(box, '.sp-page-head, .lu-head, .win-grip');
    document.body.append(box);
    // Open near the middle, each new window a step down and right of the last.
    const n = document.querySelectorAll('.float-win').length - 1;
    requestAnimationFrame(() => {
      const w = box.offsetWidth;
      box.style.left = `${Math.max(8, (window.innerWidth - w) / 2 + (n % 6) * 26)}px`;
      box.style.top = `${Math.max(8, 56 + (n % 6) * 26)}px`;
    });
    box.style.left = `${Math.max(8, (window.innerWidth - 620) / 2)}px`;
    box.style.top = '56px';
    return { overlay: box, box, close };
  }
  const freshChar = id => characters.find(c => c.id === id);

  // A question in the table's own style. buttons: [[label, value, primary?]]. Resolves with the value (null if closed).
  function askChoice(title, text, buttons) {
    return new Promise(resolve => {
      const { box, close } = openModal('ask-modal');
      let answer = null;
      box._onClose = () => resolve(answer);
      const head = el('div', 'sp-page-head');
      head.append(el('h2', '', title));
      const row = el('div', 'btn-row end');
      for (const [label, value, primary] of buttons) {
        const b = el('button', primary ? 'plaque small' : 'tile', label);
        b.type = 'button';
        b.addEventListener('click', () => { answer = value; close(); });
        row.append(b);
      }
      box.append(head, ...(text ? [el('p', '', text)] : []), row);
      queueMicrotask(() => { const p = row.querySelector('.plaque') || row.querySelector('button'); if (p) p.focus(); });
    });
  }
  // A yes/no in the table's style, in place of confirm(). Resolves true only on the OK button.
  function askConfirm(text, ok = 'Yes', title = 'Are you sure?') {
    return askChoice(title, text, [['Cancel', false], [ok, true, true]]).then(v => v === true);
  }
  // A name or other line of text, in place of prompt(). Resolves with the text (trimmed), or null if cancelled.
  function askText(title, value = '', ok = 'OK') {
    return new Promise(resolve => {
      const { box, close } = openModal('ask-modal');
      let answer = null;
      box._onClose = () => resolve(answer);
      const head = el('div', 'sp-page-head');
      head.append(el('h2', '', title));
      const form = el('form', 'ask-form');
      const inp = el('input');
      inp.value = value;
      inp.maxLength = 80;
      inp.setAttribute('aria-label', title);
      const row = el('div', 'btn-row end');
      const cancel = el('button', 'tile', 'Cancel');
      cancel.type = 'button';
      cancel.addEventListener('click', close);
      const go = el('button', 'plaque small', ok);
      go.type = 'submit';
      row.append(cancel, go);
      form.append(inp, row);
      form.addEventListener('submit', e => { e.preventDefault(); answer = inp.value.trim(); close(); });
      box.append(head, form);
      queueMicrotask(() => { inp.focus(); inp.select(); });
    });
  }
  // Rename in place: click the name (or Enter on it), type, Enter or click away keeps it, Esc puts it back.
  // `key` says which name is being edited, so a redraw of its list brings the box back with what was typed.
  let renaming = null; // { key, value }
  function nameEdit(key, cls, text, value, save, label) {
    if (renaming && renaming.key === key) {
      const inp = el('input', 'name-edit ' + cls);
      inp.value = renaming.value;
      inp.maxLength = 80;
      inp.setAttribute('aria-label', label || 'New name');
      let done = false;
      const finish = keep => {
        if (done) return;
        done = true;
        const v = inp.value.trim();
        renaming = null;
        if (keep && v && v !== value) save(v);
        if (inp.isConnected) inp.replaceWith(nameEdit(key, cls, text, value, save, label));
      };
      inp.addEventListener('input', () => { if (renaming && renaming.key === key) renaming.value = inp.value; });
      inp.addEventListener('keydown', e => {
        e.stopPropagation();
        if (e.key === 'Enter') { e.preventDefault(); finish(true); }
        else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
      });
      // A redraw takes the box away without the user leaving it: only a real click-away keeps the name.
      inp.addEventListener('blur', () => setTimeout(() => { if (inp.isConnected) finish(true); }));
      inp.addEventListener('click', e => e.stopPropagation());
      // Focus once it's in the page (straight after this redraw), not a frame later.
      // The name is selected when the box first opens; after a redraw the cursor goes back to the end of what was typed.
      const fresh = renaming.fresh;
      renaming.fresh = false;
      queueMicrotask(() => {
        if (!inp.isConnected || document.activeElement === inp) return;
        inp.focus();
        const n = inp.value.length;
        inp.setSelectionRange(fresh ? 0 : n, n);
      });
      return inp;
    }
    const span = el('span', cls + ' renamable', text);
    span.tabIndex = 0;
    span.title = label || 'Click to rename';
    span._start = () => { renaming = { key, value, fresh: true }; span.replaceWith(nameEdit(key, cls, text, value, save, label)); };
    span.addEventListener('click', e => { e.stopPropagation(); span._start(); });
    span.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); span._start(); } });
    return span;
  }

  // ---- rests: a short rest spends hit dice, a long rest says what comes back ----
  const restWins = new Map(); // hero id → redraw, so an open rest window follows its hit points and dice
  function openRest(ch, kind, fromParty) {
    if (restWins.has(ch.id)) restWins.get(ch.id).close();
    const { box, close } = openModal('rest-modal');
    box._onClose = () => { if (restWins.get(ch.id) && restWins.get(ch.id).box === box) restWins.delete(ch.id); };
    const draw = () => {
      const c = freshChar(ch.id);
      if (!c) { close(); return; }
      const eff = SheetCalc.calc(c);
      const t = charToken(c);
      const hp = t && t.hp ? t.hp : null;
      const head = el('div', 'sp-page-head');
      head.append(el('h2', '', `${kind === 'long' ? 'Long' : 'Short'} rest · ${charName(c)}`));
      const x = el('button', 'win-btn sp-close', '×');
      x.type = 'button';
      x.addEventListener('click', close);
      head.append(x);
      const kids = [head];
      if (hp) kids.push(el('p', 'rest-hp', `Hit points ${hp.cur} / ${hp.max}${hp.temp ? ` (+${hp.temp} temporary)` : ''}`));
      if (kind === 'short') {
        kids.push(el('p', 'hint', 'Spend hit dice to heal: each one is rolled with your Constitution modifier added. Spend them one at a time.'));
        const list = el('div', 'rest-dice');
        for (const h of eff.hitDice) {
          const left = h.max - h.used;
          const row = el('div', 'rest-die');
          row.append(el('b', '', `d${h.die}`), el('span', '', `${left} of ${h.max} left`));
          const b = el('button', 'tile small', 'Spend one');
          b.type = 'button';
          b.disabled = !left || (hp && hp.cur >= hp.max);
          b.title = hp && hp.cur >= hp.max ? 'Already at full hit points' : `Roll 1d${h.die} ${signed(eff.abilities[2].mod)} and heal that much`;
          b.addEventListener('click', () => send('character:hitDie', { id: c.id, die: h.die }));
          row.append(b);
          list.append(row);
        }
        if (!eff.hitDice.length) list.append(el('p', 'empty', 'No hit dice: this hero has no class levels yet.'));
        kids.push(list);
        const row = el('div', 'btn-row end');
        if (fromParty) {
          kids.push(el('p', 'hint', 'Your short-rest features and pact slots are already back.'));
          const done = el('button', 'plaque small', 'Done');
          done.type = 'button';
          done.addEventListener('click', close);
          row.append(done);
        } else {
          const cancel = el('button', 'tile', 'Cancel');
          cancel.type = 'button';
          cancel.addEventListener('click', close);
          const fin = el('button', 'plaque small', 'Finish the short rest');
          fin.type = 'button';
          fin.title = 'Short-rest features and pact slots come back';
          fin.addEventListener('click', () => { send('character:rest', { id: c.id, kind: 'short' }); close(); });
          row.append(cancel, fin);
        }
        kids.push(row);
      } else {
        const total = eff.hitDice.reduce((a, h) => a + h.max, 0);
        const spent = eff.hitDice.reduce((a, h) => a + h.used, 0);
        const back = Math.min(spent, Math.max(1, Math.floor(total / 2)));
        const ul = el('ul', 'rest-gains');
        const gain = txt => ul.append(el('li', '', txt));
        if (hp) gain(hp.cur < hp.max || hp.temp ? `Hit points back to ${hp.max}` : 'Hit points: already full');
        if (eff.slots.length || eff.pact) gain('Every spell slot');
        if (eff.resources.some(r => r.reset === 'long' || r.reset === 'short')) gain('Features that recover on a rest');
        if (back) gain(`${back} hit ${back === 1 ? 'die' : 'dice'} back`);
        if (t && t.exhaustion) gain(`One level of exhaustion gone (${t.exhaustion} → ${t.exhaustion - 1})`);
        kids.push(ul);
        const row = el('div', 'btn-row end');
        const cancel = el('button', 'tile', 'Cancel');
        cancel.type = 'button';
        cancel.addEventListener('click', close);
        const go = el('button', 'plaque small', 'Take the long rest');
        go.type = 'button';
        go.addEventListener('click', () => { send('character:rest', { id: c.id, kind: 'long' }); close(); });
        row.append(cancel, go);
        kids.push(row);
      }
      box.replaceChildren(...kids);
    };
    restWins.set(ch.id, { box, draw, close });
    draw();
  }
  // The GM rests the party: tick who, then rest them all at once.
  function openPartyRest(kind) {
    const heroes = characters.filter(c => !SheetCalc.calc(c).unbuilt);
    if (!heroes.length) { toast('No heroes to rest yet.', true); return; }
    const { box, close } = openModal('rest-modal');
    const head = el('div', 'sp-page-head');
    head.append(el('h2', '', `The party takes a ${kind} rest`));
    const x = el('button', 'win-btn sp-close', '×');
    x.type = 'button';
    x.addEventListener('click', close);
    head.append(x);
    const list = el('div', 'sc-list');
    for (const c of heroes) {
      const lab = el('label', 'check sc-row');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = true;
      cb.dataset.id = c.id;
      const t = charToken(c);
      lab.append(cb, el('span', 'sc-name', charName(c)), el('small', '', t && t.hp ? `${t.hp.cur}/${t.hp.max} HP` : 'not on this map'));
      list.append(lab);
    }
    const what = kind === 'long'
      ? 'Full hit points, every spell slot, features that recover on a rest, half their hit dice, and one level of exhaustion less.'
      : 'Short-rest features and pact slots come back. Each player is asked to spend hit dice on their own screen (heroes whose player isn’t here are asked on yours).';
    const go = el('button', 'plaque small', kind === 'long' ? 'Take the long rest' : 'Take the short rest');
    go.type = 'button';
    go.addEventListener('click', () => {
      const ids = [...list.querySelectorAll('input:checked')].map(cb => cb.dataset.id);
      if (!ids.length) { toast('Tick who rests.', true); return; }
      send('party:rest', { kind, ids });
      close();
    });
    const row = el('div', 'btn-row end');
    row.append(go);
    box.append(head, el('p', 'hint', what), list, row);
  }
  $('#party-short').addEventListener('click', () => openPartyRest('short'));
  $('#party-long').addEventListener('click', () => openPartyRest('long'));

  // ---- sharing a spell or feature in chat ----
  const spellLink = sp => ({
    k: 'spell', name: sp.name, level: Number(sp.level) || 0, school: sp.school || '', time: sp.time || '', range: sp.range || '',
    components: sp.components || '', duration: sp.duration || '', source: sp.source || '', conc: !!sp.concentration, ritual: !!sp.ritual,
    save: sp.save || '', attack: sp.attack ? 'Spell attack' : '', text: sp.desc || '',
  });
  const featureLink = f => ({ k: 'feature', name: f.name, source: f.source || '', text: f.text || '' });
  const shareToChat = link => { send('chat', { text: '', links: [link] }); toast(`${link.name} shared in chat.`); };
  // A chip in the chat that opens what someone shared.
  function linkChip(l, who) {
    const b = el('button', 'log-link');
    b.type = 'button';
    const meta = l.k === 'spell' ? spellLevelLine({ level: l.level, school: l.school, ritual: l.ritual }) : (l.source || 'Feature');
    const t = el('div');
    t.append(el('b', '', l.name), el('span', '', meta));
    b.append(icon(l.k === 'spell' ? 'activity/cast' : 'items/feature', 'll-ico'), t);
    b.title = 'Read it';
    b.addEventListener('click', () => openSharedPage(l, who));
    return b;
  }
  function openSharedPage(l, who) {
    const isSpell = l.k === 'spell';
    const { box, close } = openModal(isSpell ? `spell-page school-${schoolKey(l.school)}` : 'feature-page');
    const head = el('div', 'sp-page-head');
    head.append(el('h2', '', l.name), el('p', 'sp-page-level', isSpell ? spellLevelLine({ level: l.level, school: l.school, ritual: l.ritual }) : (l.source || '')));
    const x = el('button', 'win-btn sp-close', '×');
    x.type = 'button';
    x.setAttribute('aria-label', 'Close');
    x.addEventListener('click', close);
    head.append(x);
    box.append(head);
    if (isSpell) {
      const stats = el('div', 'sp-page-stats');
      for (const [k, v] of [['Casting time', l.time], ['Range', l.range], ['Components', l.components], ['Duration', l.duration]]) {
        const b = el('div', 'sp-stat');
        b.append(el('span', 'tiny', k), el('b', '', v || '—'));
        stats.append(b);
      }
      box.append(stats);
      const tags = [l.conc ? 'Concentration' : '', l.attack, l.save ? `${l.save} save` : ''].filter(Boolean);
      if (tags.length) { const row = el('div', 'sp-page-act'); for (const tg of tags) row.append(el('span', 'tag', tg)); box.append(row); }
    }
    const body = el('div', 'sp-page-text');
    for (const para of String(l.text || 'No description.').split(/\n{2,}/)) {
      const p = el('p');
      const m = para.match(/^(At Higher Levels\.)\s*/i);
      if (m) { p.append(el('b', '', m[1] + ' ')); p.append(diceText(para.slice(m[0].length), k => `${l.name} (${k})`)); }
      else p.append(diceText(para, k => `${l.name} (${k})`));
      body.append(p);
    }
    box.append(body);
    const foot = el('div', 'sp-page-foot');
    foot.append(el('span', 'hint', `Shared by ${who}`));
    if (isSpell) {
      const map = el('button', 'tile small', 'Show on map');
      map.type = 'button';
      map.addEventListener('click', () => { close(); showSpellOnMap({ name: l.name, range: l.range, desc: l.text }); });
      foot.append(map);
    }
    box.append(foot);
  }
  // [[Fireball]] in a chat message links the spell or feature of that name from your sheet (or the SRD).
  async function resolveChatLinks(text) {
    const rx = /\[\[([^\[\]]{2,60})\]\]/g;
    const found = [...text.matchAll(rx)].slice(0, 3);
    if (!found.length) return { text, links: [] };
    const pool = { spells: [], features: [] };
    for (const ch of characters.filter(c => me && (me.isGM || c.owner === me.id))) {
      try { const eff = SheetCalc.calc(ch); pool.spells.push(...eff.spells); pool.features.push(...eff.features); } catch { /* skip a broken sheet */ }
    }
    let srd = null;
    const links = [];
    const missing = [];
    for (const m of found) {
      const want = m[1].trim().toLowerCase();
      const sp = pool.spells.find(x => x.name.toLowerCase() === want);
      if (sp) { links.push(spellLink(sp)); continue; }
      const f = pool.features.find(x => x.name.toLowerCase() === want);
      if (f) { links.push(featureLink(f)); continue; }
      if (!srd) srd = await loadSpells();
      const s2 = srd.find(x => x.name.toLowerCase() === want);
      if (s2) links.push(spellLink(s2)); else missing.push(m[1].trim());
    }
    if (missing.length) toast(`No spell or feature called ${missing.join(', ')} on your sheet.`);
    return { text: text.replace(rx, '$1'), links };
  }
  const group = (cls, ...kids) => { const s = el('span', cls); s.append(...kids); return s; };

  // ---- a spell as a row of the spell table (like D&D Beyond's: cast, name, time, range, hit or DC, effect) ----
  // Cast: one click when only one slot level fits; otherwise a little list of the slots (lowest first) to upcast with.
  // The table hears about it (a card in the chat with the save DC and the damage), and concentration starts.
  function castSpell(ch, eff, sp, ev) {
    const lv = Number(sp.level) || 0;
    const slots = [...eff.slots.filter(s => s.level >= lv && s.used < s.max).map(s => ({ key: String(s.level), lv: s.level, left: s.max - s.used })),
      ...(eff.pact && eff.pact.level >= lv && eff.pact.used < eff.pact.max ? [{ key: 'pact', lv: eff.pact.level, left: eff.pact.max - eff.pact.used, pact: true }] : [])].sort((a, b) => a.lv - b.lv);
    if (!slots.length) { toast(`No spell slots of level ${lv} or higher left.`); return; }
    const go = async pick => {
      const t = charToken(ch);
      if (sp.concentration && t && t.conc && t.conc !== sp.name && (t.conditions || []).includes('concentrating')) {
        const ok = await askChoice(`Stop concentrating on ${t.conc}?`, `${sp.name} needs concentration too, so ${t.conc} ends when you cast it.`, [['Cancel', false], [`Cast ${sp.name}`, true, true]]);
        if (!ok) return;
      }
      send('character:cast', { id: ch.id, key: sp.key || sp.name, slot: pick.key });
      if (spellArea(sp).shape) showSpellOnMap(sp);
    };
    if (slots.length === 1) { go(slots[0]); return; }
    // Which slot: a small list by the button.
    rollMenu.replaceChildren(el('div', 'sec-label', `Cast ${sp.name} with…`));
    for (const s of slots) {
      const o = el('button', 'roll-opt', `${s.pact ? 'Pact slot' : `${ordinal(s.lv)}-level slot`}${s.pact ? ` (${ordinal(s.lv)})` : ''} · ${s.left} left${s.lv > lv ? ' · upcast' : ''}`);
      o.type = 'button';
      o.addEventListener('click', () => { rollMenu.hidden = true; go(s); });
      rollMenu.append(o);
    }
    rollMenu.hidden = false;
    const r = ev && ev.target && ev.target.getBoundingClientRect ? ev.target.getBoundingClientRect() : { left: window.innerWidth / 2, bottom: window.innerHeight / 2 };
    rollMenu.style.left = clamp(r.left, 8, window.innerWidth - rollMenu.offsetWidth - 8) + 'px';
    rollMenu.style.top = clamp(r.bottom + 4, 8, window.innerHeight - rollMenu.offsetHeight - 8) + 'px';
    const first = rollMenu.querySelector('.roll-opt');
    if (first) first.focus();
  }
  function spellRow(ch, eff, sp, { mine, label }) {
    const lv = Number(sp.level) || 0;
    const row = el('div', `sp-row school-${schoolKey(sp.school)}` + (sp.prepared === false ? ' unprepared' : ''));
    row.tabIndex = 0;
    row.setAttribute('role', 'button');
    row.setAttribute('aria-label', `${sp.name}, ${spellLevelLine(sp)}. Open the spell.`);
    row.dataset.search = `${sp.name} ${sp.school || ''} ${sp.desc || ''}`.toLowerCase();
    row.dataset.flags = [`lv${lv}`, sp.prepared !== false ? 'prepared' : '', sp.concentration ? 'conc' : '', sp.ritual ? 'ritual' : ''].join(' ');
    const lead = el('span', 'sp-lead');
    if (lv === 0) lead.append(el('span', 'sp-atwill', 'At will'));
    else if (mine && sp.prepared !== false) {
      const cast = el('button', 'sp-cast', 'Cast');
      cast.type = 'button';
      cast.title = 'Cast it: spends a slot (pick a higher one to upcast) and tells the table';
      cast.addEventListener('click', e => { e.stopPropagation(); castSpell(ch, eff, sp, e); });
      lead.append(cast);
    } else lead.append(el('span', 'sp-atwill', sp.prepared === false ? 'Not prepared' : ''));
    const dt = spellDamageType(sp.desc);
    const ic = el('span', 'sp-ico-wrap');
    ic.append(dt ? damageIcon(dt, 'sp-ico') : icon(sp.attack ? 'activity/attack' : sp.save ? 'activity/save' : 'activity/cast', 'sp-ico'));
    const nm = el('span', 'sp-name');
    nm.append(el('b', '', sp.name));
    const sub = el('small', '', [sp.school, lv ? '' : 'cantrip'].filter(Boolean).join(' '));
    if (sp.concentration) sub.append(el('i', 'sp-flag', 'C'));
    if (sp.ritual) sub.append(el('i', 'sp-flag', 'R'));
    if (sp.always) sub.append(el('i', 'sp-flag', 'always'));
    nm.append(sub);
    const sc = eff.spellcasting[0];
    const hit = el('span', 'sp-hit');
    const dice = (String(sp.desc || '').match(/\b\d+d\d+(?:\s*[+-]\s*\d+)?\b/) || [])[0];
    if (sc && sp.attack) hit.append(withDamage(modRoll(sc.attack, sc.attackDice, label(`${sp.name} (attack)`)), dice, label(spellRollWhat(sp))));
    else if (sc && sp.save) hit.append(el('span', 'sp-dc', `${sp.save} ${sc.dc}`));
    else hit.textContent = '—';
    const effect = el('span', 'sp-effect');
    const area = spellArea(sp).shape;
    if (dice) {
      const b = rollButton(dice.replace(/\s+/g, ' '), dice, label(spellRollWhat(sp)));
      if (area) b.addEventListener('click', () => showSpellOnMap(sp));
      effect.append(b);
      if (dt) effect.append(el('small', '', dt));
    }
    if (area) effect.append(templateButton(sp, area));
    if (!effect.childElementCount) effect.append(el('small', '', sp.attack || sp.save ? '' : 'Utility'));
    const st = starBtn(ch, `spell:${sp.name}`, mine);
    const notes = el('span', 'sp-notes', [sp.duration, sp.components].filter(Boolean).join(' · '));
    row.append(lead, ic, nm, el('span', 'sp-time', sp.time || ''), el('span', 'sp-range', shortRange(sp.range) || ''), hit, effect, notes, st || el('span'));
    const open = () => openSpellPage(ch.id, sp.key || sp.name);
    row.addEventListener('click', e => { if (!e.target.closest('button, a, input, select')) open(); });
    row.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target === row) { e.preventDefault(); open(); } });
    return row;
  }

  // ---- one spell as a page of the spellbook ----
  function openSpellPage(charId, key) {
    const ch = freshChar(charId);
    if (!ch) return;
    const eff = SheetCalc.calc(ch);
    const sp = eff.spells.find(s => (s.key || s.name) === key);
    if (!sp) return;
    const mine = canEditChar(ch);
    const label = what => `${charName(ch)}: ${what}`;
    const { box, close } = openModal(`spell-page school-${schoolKey(sp.school)}`);
    const head = el('div', 'sp-page-head');
    head.append(el('h2', '', sp.name), el('p', 'sp-page-level', spellLevelLine(sp)));
    const x = el('button', 'win-btn sp-close', '×');
    x.type = 'button';
    x.setAttribute('aria-label', 'Close');
    x.addEventListener('click', close);
    head.append(x);
    const stats = el('div', 'sp-page-stats');
    for (const [k, v] of [['Casting time', sp.time], ['Range', sp.range], ['Components', sp.components], ['Duration', sp.duration]]) {
      const b = el('div', 'sp-stat');
      b.append(el('span', 'tiny', k), el('b', '', v || '—'));
      stats.append(b);
    }
    box.append(head, stats);
    const sc = eff.spellcasting[0];
    if (sc && (sp.attack || sp.save || spellQuickButtons(sp, eff, label).length)) {
      const act = el('div', 'sp-page-act');
      if (sp.attack) act.append(el('span', 'tiny', 'Spell attack'), modRoll(sc.attack, sc.attackDice, label(`${sp.name} (attack)`)));
      if (sp.save) act.append(el('span', 'tag', `${sp.save} save · DC ${sc.dc}`));
      const dice = (String(sp.desc || '').match(/\b\d+d\d+(?:\s*[+-]\s*\d+)?\b/) || [])[0];
      const area = spellArea(sp).shape;
      if (dice) {
        const rb = rollButton(dice, dice, label(`${sp.name} (${spellDamageType(sp.desc) || 'damage'})`));
        if (area) rb.addEventListener('click', () => showSpellOnMap(sp));
        act.append(el('span', 'tiny', 'Roll'), rb);
      }
      if (area) act.append(templateButton(sp, area));
      box.append(act);
    }
    const body = el('div', 'sp-page-text');
    for (const para of String(sp.desc || 'No description.').split(/\n{2,}/)) {
      const p = el('p');
      const m = para.match(/^(At Higher Levels\.)\s*/i);
      if (m) { p.append(el('b', '', m[1] + ' ')); p.append(diceText(para.slice(m[0].length), k => label(`${sp.name} (${k})`))); }
      else p.append(diceText(para, k => label(`${sp.name} (${k})`)));
      body.append(p);
    }
    box.append(body);
    const tools = el('div', 'sp-page-tools');
    const onMap = el('button', 'tile small', 'Show on map');
    onMap.type = 'button';
    onMap.title = 'See its range around your token and place its area';
    onMap.addEventListener('click', () => { close(); showSpellOnMap(sp); });
    const shareSp = el('button', 'tile small', 'Share in chat');
    shareSp.type = 'button';
    shareSp.addEventListener('click', () => shareToChat(spellLink(sp)));
    tools.append(onMap, shareSp);
    // A summoning spell ("... uses the Fiendish Spirit stat block"): summon it, worked out for this hero.
    const sb = /uses the ([A-Z][A-Za-z' ]+?) stat block/.exec(sp.desc || '');
    if (sb && mine) {
      const sum = el('button', 'tile small', `Summon ${sb[1]}`);
      sum.type = 'button';
      sum.addEventListener('click', async () => {
        const list = await allMonsters();
        const mon = list.find(x => x.name.toLowerCase() === sb[1].toLowerCase());
        if (!mon) { toast(`${sb[1]} isn't in the Codex. Read the books folder, or add it to additions.txt.`); return; }
        close();
        openSummonModal(ch, mon, Number(sp.level) || 1);
      });
      tools.append(sum);
    }
    box.append(tools);
    const foot = el('div', 'sp-page-foot');
    const origin = sp.always ? `Always prepared (${sp.learnedAt || 'subclass'})` : !sp.custom ? 'From D&D Beyond'
      : /\d$/.test(sp.learnedAt || '') ? `Learned at ${sp.learnedAt}`
      : sp.learnedAt === 'Swapped' ? 'Swapped in at the table' : 'Added at the table';
    foot.append(el('span', 'hint', [origin, sp.source && sp.source !== 'SRD' ? sp.source : ''].filter(Boolean).join(' · ')));
    if (mine) {
      const btns = el('div', 'row');
      if (sp.custom && !sp.always) {
        const prep = el('button', 'tile small', sp.prepared === false ? 'Prepare' : 'Unprepare');
        prep.type = 'button';
        prep.addEventListener('click', async () => {
          // Preparing one more than the class allows: say so first.
          const eff2 = SheetCalc.calc(ch);
          const lim = preparedLimit(eff2);
          if (sp.prepared === false && lim && Number(sp.level) > 0 && preparedCount(eff2) >= lim && !await askConfirm(`You already have ${lim} spells prepared, your class's limit. Prepare ${sp.name} anyway?`)) return;
          const item = (ch.custom.spells || []).find(s => s.id === sp.id);
          if (item) send('character:item', { id: ch.id, list: 'spells', item: { ...item, prepared: item.prepared === false } });
          close();
        });
        btns.append(prep);
        if (!/^SRD$/.test(sp.source || '')) {
          const ed = el('button', 'tile small', 'Edit');
          ed.type = 'button';
          ed.addEventListener('click', () => { close(); editMode = true; sheetTab = 'spells'; renderSheet(ch, true); openSpellForm(ch, (ch.custom.spells || []).find(s => s.id === sp.id)); });
          btns.append(ed);
        }
      }
      const swap = el('button', 'tile small', 'Swap for another');
      swap.type = 'button';
      swap.title = 'Forget this spell and learn a different one (retraining, or the swap a bard, ranger, sorcerer or warlock gets when leveling up)';
      swap.addEventListener('click', () => { close(); openLearnSpells(ch.id, { swap: sp }); });
      const rm = el('button', 'link danger', sp.custom ? 'Remove' : 'Hide');
      rm.type = 'button';
      rm.title = sp.custom ? 'Remove this spell' : 'Hide this D&D Beyond spell (bring it back from Edit sheet)';
      rm.addEventListener('click', async () => {
        if (!await askConfirm(`${sp.custom ? 'Remove' : 'Hide'} ${sp.name}?`)) return;
        send('character:spells', { id: ch.id, remove: [sp.key] });
        close();
      });
      btns.append(swap, rm);
      foot.append(btns);
    }
    box.append(foot);
  }

  // ---- the spell picker: a grid of spells to choose from ----
  // opts: { classNames, maxLevel, cantrips: 'only' | 'no' | 'yes', exclude: Set of names, limit, single, onChange }
  function spellPicker(opts) {
    const wrap = el('div', 'picker');
    const selected = opts.selected || new Map(); // name → { ref, spell }; the caller may own it so choices survive a redraw
    const tools = el('div', 'picker-tools');
    const q = el('input', 'list-search');
    q.type = 'search';
    q.placeholder = 'Search spells';
    q.setAttribute('aria-label', 'Search spells');
    const levelSel = el('select');
    levelSel.setAttribute('aria-label', 'Spell level');
    const onlyBox = el('input');
    onlyBox.type = 'checkbox';
    onlyBox.checked = !!(opts.classNames && opts.classNames.length);
    const onlyLab = el('label', 'check');
    onlyLab.append(onlyBox, ` Only ${(opts.classNames || []).join(' / ') || 'class'} spells`);
    onlyLab.hidden = !(opts.classNames && opts.classNames.length);
    tools.append(q, levelSel, onlyLab);
    const count = el('p', 'picker-count hint');
    const grid = el('div', 'picker-grid');
    const preview = el('div', 'picker-preview hint');
    preview.textContent = 'Click a spell to choose it. Its description shows here.';
    wrap.append(tools, count, grid, preview);
    let all = [];
    const levels = () => {
      const lv = [];
      if (opts.cantrips !== 'no') lv.push(0);
      if (opts.cantrips !== 'only') for (let i = 1; i <= (opts.maxLevel ?? 9); i++) lv.push(i);
      return lv;
    };
    function updateCount() {
      const n = selected.size;
      const lim = opts.limit;
      count.textContent = opts.single ? (n ? `Chosen: ${[...selected.keys()][0]}` : 'Choose one.')
        : lim ? `${n} of ${lim} chosen${n > lim ? ' (more than usual: fine if your GM agrees)' : ''}` : `${n} chosen`;
      count.classList.toggle('over', !!lim && n > lim);
      opts.onChange && opts.onChange([...selected.values()].map(v => v.ref), [...selected.values()].map(v => v.spell));
    }
    function draw() {
      const term = q.value.trim().toLowerCase();
      const lv = levelSel.value === 'all' ? null : Number(levelSel.value);
      const allowed = new Set(levels());
      const list = all.filter(s => allowed.has(s.level) && (lv === null || s.level === lv)
        && !(opts.exclude && opts.exclude.has(s.name.toLowerCase()))
        && (!onlyBox.checked || !s.classes || s.classes.some(c => opts.classNames.includes(c)))
        && (!term || `${s.name} ${s.school} ${s.desc}`.toLowerCase().includes(term)));
      grid.replaceChildren(...list.slice(0, 400).map(s => {
        const b = el('button', `pk-card school-${schoolKey(s.school)}` + (selected.has(s.name) ? ' on' : ''));
        b.type = 'button';
        b.setAttribute('aria-pressed', String(selected.has(s.name)));
        b.append(el('b', '', s.name), el('span', '', `${s.level ? ordinal(s.level) : 'Cantrip'} · ${s.school || '—'}${s.concentration ? ' · C' : ''}${s.ritual ? ' · R' : ''}`));
        if (s.lib) b.append(el('i', 'pk-src', s.source || 'Library'));
        // Where it's from, when that isn't the SRD.
        else if (s.source && !/^SRD/.test(s.source)) b.append(el('i', 'pk-src', s.source.replace(/\s*\(2024\)$/, '')));
        b.addEventListener('click', () => {
          if (selected.has(s.name)) selected.delete(s.name);
          else { if (opts.single) selected.clear(); selected.set(s.name, { ref: s.ref, spell: s }); }
          preview.replaceChildren(el('b', '', `${s.name}. `), el('i', '', `${spellLevelLine(s)}; ${[s.time, s.range, s.components, s.duration].filter(Boolean).join(', ')}. `), document.createTextNode(String(s.desc || '').slice(0, 900)));
          draw();
          updateCount();
        });
        return b;
      }));
      if (!list.length) grid.append(el('p', 'empty', 'No spells match.'));
    }
    Promise.all([loadSpells()]).then(([srd]) => {
      all = [
        ...srd.map(s => ({ ...s, ref: { srd: s.name } })),
        ...librarySpells().map(e => ({ name: e.name, level: Number((e.meta || {}).level) || 0, school: (e.meta || {}).school || '', time: (e.meta || {}).time || '', range: (e.meta || {}).range || '',
          components: (e.meta || {}).components || '', duration: (e.meta || {}).duration || '', concentration: !!(e.meta || {}).concentration, ritual: !!(e.meta || {}).ritual,
          desc: e.text, classes: null, lib: true, source: e.source, ref: { entry: e.id } })),
      ];
      const lv = levels();
      levelSel.replaceChildren(...[['all', 'All levels'], ...lv.map(l => [String(l), l ? `${ordinal(l)} level` : 'Cantrips'])].map(([v, t]) => { const o = el('option', '', t); o.value = v; return o; }));
      draw();
      updateCount();
    });
    q.addEventListener('input', draw);
    levelSel.addEventListener('change', draw);
    onlyBox.addEventListener('change', draw);
    return wrap;
  }

  // "Learn spells" (or swap one) from the spellbook page.
  function openLearnSpells(charId, { swap } = {}) {
    const ch = freshChar(charId);
    if (!ch) return;
    const eff = SheetCalc.calc(ch);
    const { box, close } = openModal('learn-modal');
    const casters = eff.classes.filter(k => k.caster && k.caster !== 'none').map(k => k.name);
    const maxLevel = Math.max(eff.pact ? eff.pact.level : 0, ...eff.slots.map(s => s.level), 0) || 9;
    box.append(el('h2', '', swap ? `Swap ${swap.name}` : 'Learn spells'));
    box.append(el('p', 'hint', swap
      ? `Pick the spell that replaces ${swap.name}. Usually it must be from your class list and of a level you can cast.`
      : 'Copying a spell into a spellbook, a reward from your GM, or a spell you missed. Spells you already know are left out.'));
    let refs = [];
    const go = el('button', 'plaque small', swap ? 'Swap' : 'Learn');
    go.type = 'button';
    go.disabled = true;
    const picker = spellPicker({
      classNames: casters, maxLevel, cantrips: swap ? (Number(swap.level) === 0 ? 'only' : 'no') : 'yes',
      exclude: new Set(eff.spells.map(s => s.name.toLowerCase())), single: !!swap,
      onChange: r => { refs = r; go.disabled = !r.length; },
    });
    const own = el('button', 'link', 'Write your own spell instead');
    own.type = 'button';
    own.addEventListener('click', () => { close(); editMode = true; sheetTab = 'spells'; renderSheet(ch, true); openSpellForm(ch, null); });
    const cancel = el('button', 'link', 'Cancel');
    cancel.type = 'button';
    cancel.addEventListener('click', close);
    go.addEventListener('click', () => {
      send('character:spells', { id: ch.id, add: refs, remove: swap ? [swap.key] : [], announce: true, source: swap ? 'Swapped' : 'Learned' });
      close();
    });
    const actions = el('div', 'row spread');
    actions.append(own, group('row', cancel, go));
    box.append(picker, actions);
  }

  // ---- Spells page: the spellbook ----
  // 2024 prepared-spell limit: the sum of each class's "Prepared Spells" column (0 when the rules don't say).
  function preparedLimit(eff) {
    if (!is2024() || !srdClassList) return 0;
    let total = 0;
    for (const k of eff.classes) {
      const c = srdClassList.find(x => x.name === k.name);
      const p = c && c.progression && c.progression[Number(k.level)];
      if (p && p.prepared) total += p.prepared;
    }
    return total;
  }
  const preparedCount = eff => eff.spells.filter(s => Number(s.level) > 0 && s.prepared !== false && !s.always && !s.feat && !/^Feat: /.test(s.learnedAt || '')).length;
  function spellsPage(ch, eff, { edit, mine, label }) {
    const out = [];
    const stats = el('div', 'spell-stats');
    for (const sc of eff.spellcasting) {
      const b = el('div', 'stat-box wide');
      b.append(el('span', 'tiny', `${sc.className} · ${sc.ability}`));
      const line = el('div', 'sc-nums');
      line.append(el('b', '', `DC ${sc.dc}`), modRoll(sc.attack, sc.attackDice, label('Spell attack'), 'big'));
      b.append(line);
      stats.append(b);
    }
    if (eff.spellcasting.length) out.push(stats);
    const slotPips = (nm, slot, key) => {
      const pips = el('span', 'pips');
      for (let i = 0; i < slot.max; i++) {
        const used = i < slot.used;
        const pip = el('button', 'pip' + (used ? ' used' : ''));
        pip.type = 'button';
        pip.title = used ? 'Spent: click to recover' : 'Available: click to spend';
        pip.setAttribute('aria-label', `${nm} slot ${i + 1}, ${used ? 'spent' : 'available'}`);
        pip.disabled = !mine;
        pip.addEventListener('click', () => send('character:slot', { id: ch.id, level: key, used: used ? i : i + 1 }));
        pips.append(pip);
      }
      return pips;
    };
    // How many spells this hero should have, as a reminder (prepared casters choose each day).
    const reminders = [];
    const limit = preparedLimit(eff);
    if (limit) {
      // 2024: each class's table says how many level 1+ spells are prepared at once (always-prepared ones don't count).
      const n = preparedCount(eff);
      reminders.push(`Prepared: ${n} of ${limit}${n > limit ? ' (more than your class allows: unprepare some)' : ''}`);
    } else for (const k of eff.classes) {
      const i = SheetCalc.ABILITIES.indexOf(k.ability);
      const mod = i >= 0 ? eff.abilities[i].mod : 0;
      const lv = Number(k.level) || 0;
      if (k.name === 'Cleric' || k.name === 'Druid') reminders.push(`${k.name}: prepare ${Math.max(1, lv + mod)} spells each day from the whole ${k.name.toLowerCase()} list`);
      else if (k.name === 'Paladin' && lv >= 2) reminders.push(`Paladin: prepare ${Math.max(1, Math.floor(lv / 2) + mod)} spells each day`);
      else if (k.name === 'Wizard') reminders.push(`Wizard: prepare ${Math.max(1, lv + mod)} spells from your spellbook each day`);
    }
    const bar = el('div', 'sb-bar');
    const lvls = [...new Set(eff.spells.map(s => Number(s.level) || 0))].sort((a, b) => a - b);
    if (eff.spells.length) bar.append(listTools('spells', [['all', 'All'], ...lvls.map(l => [`lv${l}`, l ? ordinal(l) : 'Cantrip']), ['prepared', 'Prepared'], ['conc', 'Conc.'], ['ritual', 'Ritual']], 'Search your spells'));
    const anyTpl = el('button', 'tile small', 'Place a template');
    anyTpl.type = 'button';
    anyTpl.title = 'Any circle, cone, cube or line (T on the map)';
    anyTpl.addEventListener('click', () => { if (!sheetWin.hidden && !sheetWin.classList.contains('min')) sheetWin.querySelector('.win-min').click(); setTool('template'); });
    bar.append(anyTpl);
    if (mine) {
      const learn = el('button', 'plaque small', 'Learn spells');
      learn.type = 'button';
      learn.addEventListener('click', () => openLearnSpells(ch.id));
      bar.append(learn);
    }
    out.push(bar);
    if (reminders.length) out.push(el('p', 'hint sb-reminder', reminders.join(' · ') + '. Use Prepare / Unprepare on a spell’s page.'));
    if (eff.pact) {
      const row = el('div', 'sb-pact');
      row.append(el('span', 'tiny', `Pact slots (${ordinal(eff.pact.level)} level)`), slotPips('Pact', eff.pact, 'pact'));
      out.push(row);
    }
    const byLevel = new Map();
    for (const sp of eff.spells) {
      const lv = Number(sp.level) || 0;
      if (!byLevel.has(lv)) byLevel.set(lv, []);
      byLevel.get(lv).push(sp);
    }
    if (!eff.spells.length) out.push(el('p', 'empty', mine ? 'No spells yet. Press Learn spells, or level up a spellcaster.' : 'No spells.'));
    for (const [lvl, list] of [...byLevel.entries()].sort((a, b) => a[0] - b[0])) {
      const sec = el('section', 'sb-level filter-group');
      const h = el('div', 'sb-level-head');
      h.append(el('h4', '', lvl === 0 ? 'Cantrips' : `${ordinal(lvl)} level`));
      const slot = eff.slots.find(s => s.level === lvl);
      if (slot) { h.append(slotPips(`${ordinal(lvl)} level`, slot, lvl), el('span', 'slot-count', `${slot.max - slot.used}/${slot.max}`)); }
      else if (lvl === 0) h.append(el('span', 'hint', 'at will'));
      sec.append(h);
      const table = el('div', 'sp-table');
      const hr = el('div', 'sp-row sp-headrow');
      for (const t of [lvl ? 'Cast' : '', '', 'Name', 'Time', 'Range', 'Hit / DC', 'Effect', 'Notes', '']) hr.append(el('span', '', t));
      table.append(hr, ...list.sort((a, b) => a.name.localeCompare(b.name)).map(sp => spellRow(ch, eff, sp, { mine, label })));
      sec.append(table);
      out.push(sec);
    }
    if (edit) {
      const add = el('button', 'link', '+ Write a spell of your own');
      add.addEventListener('click', () => openSpellForm(ch, null));
      out.push(add, el('div', 'spell-form-slot'));
      const hidden = (ch.custom && ch.custom.hiddenSpells) || [];
      if (hidden.length) out.push(hiddenList(ch, 'spells', hidden));
    }
    return out;
  }

  // D&D Beyond spells or features you hid, with a way to bring each back.
  function hiddenList(ch, kind, names) {
    const p = el('p', 'hint hidden-list');
    p.append(`Hidden ${kind === 'spells' ? 'spells' : 'features'} from D&D Beyond: `);
    names.forEach((n, i) => {
      const b = el('button', 'link', n);
      b.type = 'button';
      b.title = 'Bring it back';
      b.addEventListener('click', () => send('character:hide', { id: ch.id, kind, name: n, hidden: false }));
      p.append(i ? ', ' : '', b);
    });
    return p;
  }

  // ---- Features page: cards in groups ----
  function featureGroup(f) {
    const s = f.source || '';
    if (/^feat$/i.test(s) || /\bfeat\b/i.test(s)) return 'Feats';
    if (/species|race|lineage/i.test(s)) return 'Species';
    if (/background/i.test(s)) return 'Background';
    const k = s.match(/^([A-Za-z' ]+?)\s+\d+$/);
    if (k) return k[1];
    return s || (f.custom ? 'Added at the table' : 'Other');
  }
  // Each class (and species, background, feats) has its own colour on the Features page.
  const CLASS_TINT = {
    Barbarian: '#b4452f', Bard: '#a2488f', Cleric: '#a8862a', Druid: '#4f7d32', Fighter: '#7a5a3a', Monk: '#3f7fa6',
    Paladin: '#c39a2c', Ranger: '#3c7650', Rogue: '#5a5f66', Sorcerer: '#b23a48', Warlock: '#6d3f8f', Wizard: '#3561a3',
    'Death Knight': '#4d8fb0', 'Demon Hunter': '#5e8a2c', Evoker: '#2f8f7a', Hunter: '#6b7a2f', Mage: '#4a6fc2', Priest: '#9a9a8a', Shaman: '#2e5fa8',
    Species: '#2a8a8a', Background: '#b5742a', Feats: '#7a4fb0',
  };
  // A group named after the hero's species or background ("Elf", "Sage") counts as Species or Background.
  const groupKind = (g, eff) => (eff && eff.race && g.toLowerCase() === String(eff.race).toLowerCase() ? 'Species'
    : eff && eff.background && g.toLowerCase() === String(eff.background).toLowerCase() ? 'Background' : g);
  const featureTint = (g, eff) => CLASS_TINT[groupKind(g, eff)] || '#8a6d4b';
  // A card that still waits for its choice: a plain "Fighting Style", or invocations the warlock has room for.
  function pendingChoice(eff, f) {
    if (!f.custom || !srdClassList) return null;
    const found = srdFeatureFor(srdClassList, f);
    if (!found) return null;
    if (f.name === 'Eldritch Invocations' && Array.isArray(found.srd.invocations)) {
      const k = eff.classes.find(x => x.name === found.srd.name);
      const lv = k ? Number(k.level) : found.lv;
      const room = ((found.srd.progression[lv] || {}).invocations || 0) - eff.features.filter(x => /^Eldritch Invocation: /.test(x.name)).length;
      return room > 0 ? { inv: true, srd: found.srd, lv, room } : null;
    }
    if (!found.fe || /\n\nYour (choice|expertise): /.test(f.text || '')) return null;
    return { fe: found.fe, srd: found.srd, lv: found.lv };
  }

  // The options a picked card ("Weapon Mastery: Longsword") came from, when that pick can be changed on a rest.
  const SWAPPABLE = /^(Weapon Mastery|Hunter's Prey|Defensive Tactics): /;
  function swapOptions(f, eff) {
    if (!SWAPPABLE.test(f.name) || !srdClassList) return null;
    const mine = new Set((eff ? eff.classes : []).map(k => k.name));
    for (const k of srdClassList.filter(x => !eff || mine.has(x.name))) {
      for (const levels of [k.levels, ...subsOf(k).map(s => s.levels)]) {
        for (const fe of Object.values(levels || {}).flat()) if (fe.choice && fe.choice.options.some(o => o.n === f.name)) return fe.choice.options;
      }
    }
    return null;
  }
  function featureCard(ch, eff, f, { mine }) {
    const card = el('div', 'ft-card');
    const pending = mine ? pendingChoice(eff, f) : null;
    if (pending) card.classList.add('needs-choice');
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', `${f.name}. Read the feature.`);
    card.dataset.search = `${f.name} ${f.source || ''} ${f.text || ''}`.toLowerCase();
    const top = el('div', 'ft-top');
    const grp = groupKind(featureGroup(f), eff);
    card.style.setProperty('--tint', featureTint(grp));
    const ico = el('span', 'ft-ico-wrap');
    ico.append(icon(grp === 'Feats' ? 'ability-score-improvement' : grp === 'Species' ? 'items/race' : grp === 'Background' ? 'items/loot' : 'items/feature', 'ft-ico'));
    top.append(ico);
    top.append(el('span', 'ft-src', f.source || ''));
    card.append(top, el('b', 'ft-name', f.name));
    const text = String(f.text || '').replace(/\s+/g, ' ').trim();
    card.append(el('span', 'ft-excerpt', text.length > 120 ? text.slice(0, 118) + '…' : text));
    const res = eff.resources.find(r => r.name.toLowerCase() === f.name.toLowerCase() || f.name.toLowerCase().startsWith(r.name.toLowerCase()));
    if (res) card.append(resourceControl(ch, res, mine, true));
    if (pending) card.append(el('span', 'ft-choose', pending.inv ? `Choose ${pending.room} invocation${pending.room > 1 ? 's' : ''} ▸` : 'Make your choice ▸'));
    // Picks the rules let you change after a rest: a mastered weapon, Hunter's Prey, Defensive Tactics.
    const swap = mine && f.custom ? swapOptions(f, eff) : null;
    if (swap) {
      const sel = el('select', 'ft-swap');
      sel.setAttribute('aria-label', `Change ${f.name}`);
      const have = new Set(eff.features.map(x => x.name));
      for (const [v, t] of [['', 'Change…'], ...swap.filter(o => !have.has(o.n)).map(o => [o.n, o.n.replace(/^[^:]+:\s*/, '')])]) { const o = el('option', '', t); o.value = v; sel.append(o); }
      sel.addEventListener('click', e => e.stopPropagation());
      sel.addEventListener('change', () => { if (sel.value) send('character:swapPick', { id: ch.id, featureId: f.id, to: sel.value }); });
      card.append(sel);
    }
    const open = () => openFeaturePage(ch.id, f.key || f.name);
    card.addEventListener('click', e => { if (!e.target.closest('button')) open(); });
    card.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target === card) { e.preventDefault(); open(); } });
    return card;
  }
  function openFeaturePage(charId, key) {
    const ch = freshChar(charId);
    if (!ch) return;
    const eff = SheetCalc.calc(ch);
    const f = eff.features.find(x => (x.key || x.name) === key);
    if (!f) return;
    const mine = canEditChar(ch);
    const label = what => `${charName(ch)}: ${what}`;
    const { box, close } = openModal('feature-page');
    const head = el('div', 'sp-page-head');
    head.append(el('h2', '', f.name), el('p', 'sp-page-level', f.source || ''));
    const x = el('button', 'win-btn sp-close', '×');
    x.type = 'button';
    x.setAttribute('aria-label', 'Close');
    x.addEventListener('click', close);
    head.append(x);
    box.append(head);
    const res = eff.resources.find(r => r.name.toLowerCase() === f.name.toLowerCase() || f.name.toLowerCase().startsWith(r.name.toLowerCase()));
    if (res) { const row = el('div', 'sp-page-act'); row.append(el('span', 'tiny', `Uses (${res.reset} rest)`), resourceControl(ch, res, mine, false)); box.append(row); }
    const body = el('div', 'sp-page-text');
    for (const para of String(f.text || 'No description.').split(/\n{2,}/)) { const p = el('p'); p.append(diceText(para, k => label(`${f.name} (${k})`))); body.append(p); }
    box.append(body);
    const shareFt = el('button', 'tile small', 'Share in chat');
    shareFt.type = 'button';
    shareFt.addEventListener('click', () => shareToChat(featureLink(f)));
    const ftTools = el('div', 'sp-page-tools');
    ftTools.append(shareFt);
    box.append(ftTools);
    // A choice this card is still waiting for (heroes made before choices were asked, or skipped at level-up).
    const pending = mine ? pendingChoice(eff, f) : null;
    if (pending) {
      const picked = new Set();
      const sec = el('div', 'ft-choose-box');
      const save = el('button', 'plaque small', 'Save my choice');
      save.type = 'button';
      save.disabled = true;
      const sync = () => { save.disabled = !picked.size; };
      if (pending.inv) {
        const have = new Set(eff.features.map(x => x.name));
        sec.append(el('h3', '', `Choose ${pending.room} Eldritch Invocation${pending.room > 1 ? 's' : ''}`),
          invocationGrid(pending.srd, { level: pending.lv, have, knowsBlast: eff.spells.some(s => s.name === 'Eldritch Blast'), pacts: [], picked, room: pending.room, onChange: sync }));
      } else {
        sec.append(el('h3', '', 'Make your choice'),
          choiceGrid(pending.fe, picked, {
            profSkills: new Set(eff.skills.filter(s => s.prof >= 1).map(s => s.name)),
            expertAlready: new Set(eff.skills.filter(s => s.prof >= 2).map(s => s.name)), onChange: sync,
          }));
      }
      save.addEventListener('click', () => { send('character:choose', { id: ch.id, featureId: f.id, picks: [...picked] }); close(); });
      const row = el('div', 'row end');
      row.append(save);
      sec.append(row);
      box.append(sec);
    }
    if (mine) {
      const foot = el('div', 'sp-page-foot');
      foot.append(el('span', 'hint', f.custom ? 'Added at the table' : 'From D&D Beyond'));
      const btns = el('div', 'row');
      if (f.custom) {
        const ed = el('button', 'tile small', 'Edit');
        ed.type = 'button';
        ed.addEventListener('click', () => { close(); editMode = true; sheetTab = 'features'; renderSheet(ch, true); openFeatureForm(ch, (ch.custom.features || []).find(x2 => x2.id === f.id)); });
        btns.append(ed);
      }
      const rm = el('button', 'link danger', f.custom ? 'Remove' : 'Hide');
      rm.type = 'button';
      rm.addEventListener('click', async () => {
        if (!await askConfirm(`${f.custom ? 'Remove' : 'Hide'} ${f.name}?`)) return;
        if (f.custom) send('character:removeItem', { id: ch.id, list: 'features', itemId: f.id });
        else send('character:hide', { id: ch.id, kind: 'features', name: f.name, hidden: true });
        close();
      });
      btns.append(rm);
      foot.append(btns);
      box.append(foot);
    }
  }

  function featuresPage(ch, eff, { edit, mine }) {
    const out = [];
    // Limited-use resources: spend from here or the summary; long/short rests restore them.
    const resPanel = panel('Limited uses');
    if (!eff.resources.length) resPanel.append(el('p', 'empty', edit ? 'None yet. Add one below (a magic item with charges, a feat used once a day…).' : 'None.'));
    const resGrid = el('div', 'res-grid');
    for (const r of eff.resources) {
      const row = el('div', 'res-row');
      const st = starBtn(ch, `res:${r.key}`, mine);
      if (st) row.append(st);
      row.append(el('span', 'res-name', r.name), el('small', 'res-reset', r.reset === 'other' ? 'special' : `${r.reset} rest`), resourceControl(ch, r, mine, false));
      if (edit && r.custom) {
        const rm = el('button', 'icon-btn', '✕');
        rm.title = 'Remove';
        rm.addEventListener('click', () => send('character:removeItem', { id: ch.id, list: 'resources', itemId: r.key }));
        row.append(rm);
      }
      resGrid.append(row);
    }
    resPanel.append(resGrid);
    if (edit) {
      const form = el('form', 'row adj-form');
      const nm = el('input'); nm.placeholder = 'Name (Bardic Inspiration, Wand charges…)'; nm.required = true;
      const max = el('input'); max.type = 'number'; max.min = 1; max.max = 999; max.value = 1; max.className = 'adj-value'; max.title = 'Uses';
      const reset = el('select');
      for (const [v, t] of [['long', 'Long rest'], ['short', 'Short rest'], ['other', 'Other']]) { const o = el('option', '', t); o.value = v; reset.append(o); }
      const add = el('button', 'plaque small', 'Add'); add.type = 'submit';
      form.append(nm, max, reset, add);
      form.addEventListener('submit', e => {
        e.preventDefault();
        send('character:item', { id: ch.id, list: 'resources', item: { name: nm.value, max: Number(max.value) || 1, reset: reset.value } });
      });
      resPanel.append(form);
    }
    out.push(resPanel);

    // Groups: each class (in level order), then feats, species, background, the rest.
    const groups = new Map();
    for (const f of eff.features) {
      const g = featureGroup(f);
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(f);
    }
    const classOrder = eff.classes.map(k => k.name);
    const rank = g0 => { const g = groupKind(g0, eff); return classOrder.includes(g) ? classOrder.indexOf(g) : g === 'Feats' ? 50 : g === 'Species' ? 51 : g === 'Background' ? 52 : 60; };
    if (!eff.features.length) out.push(el('p', 'empty', 'No features yet.'));
    else out.push(listTools('features', null, 'Search features and traits'));
    for (const [g, list] of [...groups.entries()].sort((a, b) => rank(a[0]) - rank(b[0]))) {
      const sec = el('section', 'sb-level filter-group ft-section');
      sec.style.setProperty('--tint', featureTint(g, eff));
      const h = el('div', 'sb-level-head');
      const k = eff.classes.find(x => x.name === g);
      h.append(el('h4', '', k ? `${g}${k.sub ? ` · ${k.sub}` : ''}` : g), el('span', 'hint', `${list.length}`));
      const grid = el('div', 'ft-grid');
      // Class features in the order they were gained.
      const lvOf = f => Number((String(f.source || '').match(/(\d+)$/) || [])[1]) || 0;
      grid.append(...list.slice().sort((a, b) => lvOf(a) - lvOf(b)).map(f => featureCard(ch, eff, f, { mine })));
      sec.append(h, grid);
      out.push(sec);
    }
    if (edit) {
      const add = el('button', 'link', '+ Add a feature, feat or trait');
      add.addEventListener('click', () => openFeatureForm(ch, null));
      out.push(add, el('div', 'feature-form-slot'));
      const hidden = (ch.custom && ch.custom.hiddenFeatures) || [];
      if (hidden.length) out.push(hiddenList(ch, 'features', hidden));
    }
    return out;
  }

  // ---- option cards for a feature's choice (Fighting Style, Metamagic, Expertise…) ----
  // picked: a Set the caller keeps. profSkills: names of skills the hero is proficient in (null = don't check).
  function choiceGrid(fe, picked, { profSkills, expertAlready, onChange } = {}) {
    const c = fe.choice;
    const wrap = el('div', 'lu-pick');
    const what = c.kind === 'expertise' ? `skill${c.choose > 1 ? 's' : ''} for Expertise (double proficiency)` : c.choose > 1 ? 'options' : 'option';
    const head = el('p', 'lu-sub');
    // When every option has the same text (the SRD's Dragon Ancestor), the names say it all.
    const sameText = c.options.length > 1 && c.options.every(o => o.d === c.options[0].d);
    const grid = el('div', 'lu-options' + (c.kind === 'feature' && !sameText ? ' wide' : ''));
    const draw = () => {
      head.textContent = `${fe.n}: choose ${c.choose} ${what} (${picked.size} of ${c.choose})`;
      grid.replaceChildren(...c.options.map(o => {
        let why = '';
        if (c.kind === 'expertise' && o.n !== "Thieves' Tools") {
          if (expertAlready && expertAlready.has(o.n)) why = 'already expert';
          else if (profSkills && !profSkills.has(o.n)) why = 'not proficient';
        }
        const b = el('button', 'lu-opt' + (picked.has(o.n) ? ' on' : '') + (why ? ' off' : ''));
        b.type = 'button';
        b.setAttribute('aria-pressed', String(picked.has(o.n)));
        b.append(el('b', '', o.n.replace(/^[^:]+:\s*/, '')));
        if (o.d && !sameText) { b.append(el('span', '', o.d.length > 170 ? o.d.slice(0, 168) + '…' : o.d)); b.title = o.d; }
        if (why) b.append(el('i', '', why));
        b.addEventListener('click', () => {
          if (picked.has(o.n)) picked.delete(o.n);
          else if (c.choose === 1) { picked.clear(); picked.add(o.n); }
          else if (picked.size < c.choose) picked.add(o.n);
          else { toast(`You can choose ${c.choose}. Untick one first.`); return; }
          draw();
          onChange && onChange();
        });
        return b;
      }));
    };
    draw();
    wrap.append(head, grid);
    return wrap;
  }
  // Eldritch Invocation cards: greyed out (with the reason) when a prerequisite is missing.
  function invocationGrid(srd, { level, have, knowsBlast, pacts, picked, room, onChange }) {
    const grid = el('div', 'lu-options wide');
    const draw = () => grid.replaceChildren(...srd.invocations.map(inv => {
      const full = `Eldritch Invocation: ${inv.n}`;
      let why = '';
      if (have.has(full)) why = 'already known';
      else if (inv.pre.level && level < inv.pre.level) why = `warlock level ${inv.pre.level}`;
      else if (inv.pre.spell && !knowsBlast) why = 'needs the eldritch blast cantrip';
      else if (inv.pre.feature && !have.has(inv.pre.feature) && !(pacts || []).includes(inv.pre.feature)) why = `needs ${inv.pre.feature}`;
      const on = picked.has(inv.n);
      const b = el('button', 'lu-opt' + (on ? ' on' : '') + (why ? ' off' : ''));
      b.type = 'button';
      b.setAttribute('aria-pressed', String(on));
      b.append(el('b', '', inv.n), el('span', '', inv.d.length > 170 ? inv.d.slice(0, 168) + '…' : inv.d));
      b.title = inv.d;
      if (why) b.append(el('i', '', why));
      b.addEventListener('click', async () => {
        if (on) picked.delete(inv.n);
        else if (why === 'already known') return;
        else if (why && !await askConfirm(`${inv.n}: ${why}. Take it anyway (with your GM's blessing)?`)) return;
        else if (picked.size >= room) {
          if (room === 1) { picked.clear(); picked.add(inv.n); } else { toast(`You can choose ${room}. Untick one first.`); return; }
        } else picked.add(inv.n);
        draw();
        onChange && onChange();
      });
      return b;
    }));
    draw();
    return grid;
  }
  // The SRD feature (with its choice) behind a card on the sheet, from its source ("Fighter 1").
  function srdFeatureFor(classes, f) {
    const sm = String(f.source || '').match(/^(.+?)\s+(\d+)$/);
    const srd = sm && classes.find(k => k.name === sm[1]);
    if (!srd) return null;
    const lv = Number(sm[2]);
    const all = [...(srd.levels[lv] || []), ...subsOf(srd).flatMap(x => x.levels[lv] || [])];
    return { srd, lv, fe: all.find(x => x.n === f.name && x.choice) || null };
  }

  // ================= the level-up wizard =================
  // Walks through what 5e (2014) gives at each level: class (or a new one), hit points, a subclass when it's
  // time, the new class features, an Ability Score Improvement or a feat, and new spells (with a swap).
  async function openLevelUp(charId) {
    const ch0 = freshChar(charId);
    if (!ch0) return;
    const eff0 = SheetCalc.calc(ch0);
    if (eff0.level >= 20) { toast('Already level 20.'); return; }
    if (eff0.unbuilt) { openBuilder(charId); return; }
    const [classes, srdFeats] = await Promise.all([loadClasses(), loadFeats(), loadSpells()]);
    const { box, close } = openModal('levelup-modal');
    const st = { pick: { cantrips: new Map(), spells: new Map(), swap: new Map() }, choices: {}, inv: new Set(), invSwapOut: '', invSwapPick: new Set(), className: eff0.classes[0] ? eff0.classes[0].name : (classes[0] && classes[0].name), hp: 'avg', sub: '', subOther: '', asiMode: 'scores', inc: {}, feat: '', featText: '', featName: '', featInc: '', spells: [], cantrips: [], swapOut: '', swapIn: [], extra: [], homebrew: { hitDie: 8, caster: 'none', ability: '' } };
    const head = el('div', 'lu-head');
    head.append(el('p', 'eyebrow', 'Level up'), el('h2', '', `${charName(ch0)} reaches level ${eff0.level + 1}`));
    const x = el('button', 'win-btn sp-close', '×');
    x.type = 'button';
    x.setAttribute('aria-label', 'Close');
    x.addEventListener('click', close);
    head.append(x);
    const body = el('div', 'lu-body');
    const foot = el('div', 'lu-foot');
    box.append(head, body, foot);

    function info() {
      const ch = freshChar(charId) || ch0;
      const eff = SheetCalc.calc(ch);
      const mine = eff.classes.find(k => k.name === st.className);
      const srd = classes.find(k => k.name === st.className);
      const homebrew = st.className === '__other';
      const fromLv = mine ? Number(mine.level) : 0;
      const toLv = fromLv + 1;
      const prog = srd && srd.progression ? srd.progression : {};
      const p0 = prog[fromLv] || { cantrips: 0, known: 0, maxSpell: 0 };
      const p1 = prog[toLv] || { cantrips: 0, known: 0, maxSpell: 0 };
      const hitDie = homebrew ? Number(st.homebrew.hitDie) : (mine && mine.hitDie) || (srd && srd.hitDie) || 8;
      const sub = mine && mine.sub ? mine.sub : '';
      const subNow = srd && !sub && toLv >= (srd.subclassLevel || 3);
      const asi = homebrew ? true : !!p1.asi;
      let newCantrips = Math.max(0, (p1.cantrips || 0) - (p0.cantrips || 0));
      let newSpells = 0;
      if (srd && srd.prep === 'known') newSpells = Math.max(0, (p1.known || 0) - (p0.known || 0));
      if (srd && srd.prep === 'spellbook') newSpells = toLv === 1 ? 6 : 2;
      const canSwap = srd && srd.prep === 'known' && fromLv >= 1;
      const caster = homebrew ? st.homebrew.caster !== 'none' : !!(srd && srd.caster && srd.caster !== 'none');
      const maxSpell = homebrew ? 9 : p1.maxSpell || 0;
      const features = [];
      if (srd) {
        features.push(...(srd.levels[toLv] || []));
        const sc = subOf(srd, sub || st.sub);
        if (sc) {
          features.push(...(sc.levels[toLv] || []).map(f => ({ ...f, sub: true })));
          // Chosen now with features below this level (a subclass picked late): those come too.
          if (!sub) for (let lv = 1; lv < toLv; lv++) features.push(...(sc.levels[lv] || []).map(f => ({ ...f, sub: true })));
        }
      }
      // Multiclassing: 13 in the old class's and the new class's key abilities (5e PHB p.163).
      let prereq = '';
      if (!mine && srd && eff.classes.length) {
        const sc = ab => eff.abilities[SheetCalc.ABILITIES.indexOf(ab)].score;
        const meets = req => (req || []).length === 0 || req.some(opt => Object.entries(opt).every(([ab, min]) => sc(ab) >= min));
        const fmt = req => req.map(opt => Object.entries(opt).map(([ab, min]) => `${ab} ${min}`).join(' and ')).join(' or ');
        const bad = [];
        if (!meets(srd.multiclass)) bad.push(`${srd.name} needs ${fmt(srd.multiclass)}`);
        for (const k of eff.classes) { const o = classes.find(c => c.name === k.name); if (o && !meets(o.multiclass)) bad.push(`leaving ${o.name} needs ${fmt(o.multiclass)}`); }
        prereq = bad.join('; ');
      }
      return { ch, eff, mine, srd, homebrew, fromLv, toLv, hitDie, sub, subNow, asi, newCantrips, newSpells, canSwap, caster, maxSpell, features, prereq };
    }

    const step = (n, title, ...kids) => {
      const s = el('section', 'lu-step');
      s.append(el('h3', '', `${n}. ${title}`), ...kids.filter(Boolean));
      return s;
    };
    const lab = (t, x2) => { const l = el('label', 'field'); l.append(t, x2); return l; };

    function render() {
      const I = info();
      const out = [];
      let n = 0;

      // 1. Class
      const sel = el('select');
      for (const k of I.eff.classes) { const o = el('option', '', `${k.name} (now level ${k.level}${k.sub ? `, ${k.sub}` : ''})`); o.value = k.name; sel.append(o); }
      const g = el('optgroup');
      g.label = 'Multiclass into';
      for (const k of classes) if (!I.eff.classes.some(x2 => x2.name === k.name)) { const o = el('option', '', k.name); o.value = k.name; g.append(o); }
      sel.append(g);
      const oth = el('option', '', 'Another class (homebrew or from a book)…');
      oth.value = '__other';
      sel.append(oth);
      sel.value = st.className;
      sel.addEventListener('change', () => { st.className = sel.value; for (const mp of Object.values(st.pick)) mp.clear(); st.choices = {}; st.inv.clear(); st.invSwapOut = ''; st.invSwapPick.clear(); st.swapOut = ''; st.sub = ''; render(); });
      const classKids = [lab('Class', sel)];
      if (I.homebrew) {
        const nm = el('input'); nm.placeholder = 'Class name'; nm.value = st.homebrew.name || '';
        nm.addEventListener('input', () => { st.homebrew.name = nm.value; });
        const hd = el('select'); for (const d of [6, 8, 10, 12]) { const o = el('option', '', 'd' + d); o.value = d; hd.append(o); } hd.value = st.homebrew.hitDie;
        hd.addEventListener('change', () => { st.homebrew.hitDie = Number(hd.value); render(); });
        const cast = el('select'); for (const [v, t] of [['none', 'No spellcasting'], ['full', 'Full caster'], ['half', 'Half caster'], ['third', 'Third caster'], ['pact', 'Pact magic']]) { const o = el('option', '', t); o.value = v; cast.append(o); } cast.value = st.homebrew.caster;
        cast.addEventListener('change', () => { st.homebrew.caster = cast.value; render(); });
        const ab = el('select'); for (const v of ['', 'INT', 'WIS', 'CHA']) { const o = el('option', '', v || 'Casting ability'); o.value = v; ab.append(o); } ab.value = st.homebrew.ability;
        ab.addEventListener('change', () => { st.homebrew.ability = ab.value; });
        const row = el('div', 'row'); row.append(lab('Name', nm), lab('Hit die', hd), lab('Spellcasting', cast), lab('Ability', ab));
        classKids.push(row);
      }
      if (I.prereq) classKids.push(el('p', 'lu-warn', `Multiclassing rule: ${I.prereq}. Your GM can allow it anyway.`));
      out.push(step(++n, `Class: ${I.homebrew ? 'homebrew' : `${st.className} ${I.toLv}`}`, ...classKids));

      // 2. Hit points
      const conMod = I.eff.abilities[2].mod;
      const avg = Math.max(1, I.hitDie / 2 + 1 + conMod);
      const hpRow = el('div', 'lu-choices');
      for (const [v, t, d] of [['avg', `Take ${avg}`, `the average (${I.hitDie / 2 + 1}) ${conMod >= 0 ? '+' : '−'} ${Math.abs(conMod)} CON`], ['roll', 'Roll', `1d${I.hitDie} ${conMod >= 0 ? '+' : '−'} ${Math.abs(conMod)} CON, rolled in the chat`]]) {
        const b = el('button', 'lu-choice' + (st.hp === v ? ' on' : ''));
        b.type = 'button';
        b.append(el('b', '', t), el('span', '', d));
        b.addEventListener('click', () => { st.hp = v; render(); });
        hpRow.append(b);
      }
      out.push(step(++n, 'Hit points', hpRow));

      // 3. Subclass
      if (I.srd && I.subNow) {
        const row = el('div', 'lu-choices');
        for (const sc of subsOf(I.srd)) {
          const b = el('button', 'lu-choice' + (st.sub === sc.name ? ' on' : ''));
          b.type = 'button';
          b.append(el('b', '', sc.name), el('span', '', sc.source ? `${sc.source}, features filled in` : 'From the SRD, with its features filled in'));
          b.addEventListener('click', () => { st.sub = sc.name; render(); });
          row.append(b);
        }
        const b2 = el('button', 'lu-choice' + (st.sub && !subOf(I.srd, st.sub) ? ' on' : ''));
        b2.type = 'button';
        b2.append(el('b', '', 'Another one'), el('span', '', is2024() ? 'From another book or your own: type its name, add its features below' : "From Xanathar's, Tasha's or your own: type its name, add its features below"));
        b2.addEventListener('click', () => { st.sub = st.subOther || ' '; render(); });
        row.append(b2);
        const kids = [el('p', 'hint', `${I.srd.name}s choose their path at level ${I.srd.subclassLevel}.`), row];
        if (st.sub && !subOf(I.srd, st.sub)) {
          const nm = el('input'); nm.placeholder = 'Subclass name (e.g. Path of the Zealot)'; nm.value = st.subOther;
          nm.addEventListener('input', () => { st.subOther = nm.value; st.sub = nm.value || ' '; });
          kids.push(nm);
        }
        out.push(step(++n, 'Subclass', ...kids));
      }

      // 4. What you gain
      const gains = el('div', 'ft-grid lu-gains');
      const shown = I.features.filter(f => !(/^Ability Score Improvement$/i.test(f.n) && I.asi));
      for (const f of shown) {
        const c = el('details', 'lu-gain');
        const s = el('summary');
        s.append(el('b', '', f.n), el('span', 'hint', f.sub ? ' subclass' : ''));
        c.append(s, el('p', '', f.d));
        gains.append(c);
      }
      const gainKids = [];
      if (shown.length) gainKids.push(gains);
      else gainKids.push(el('p', 'hint', I.srd ? `No new ${I.srd.name} features at level ${I.toLv} besides what's below.` : "This class isn't in the SRD: add its features from your book below."));
      // Features that ask you to choose: Fighting Style, Metamagic, Expertise, Favored Enemy, Pact Boon…
      for (const f of shown.filter(f2 => f2.choice)) {
        const c = f.choice;
        const picked = st.choices[f.n] || (st.choices[f.n] = new Set());
        const profSkills = new Set(I.eff.skills.filter(s => s.prof >= 1).map(s => s.name));
        const expertAlready = new Set(I.eff.skills.filter(s => s.prof >= 2).map(s => s.name));
        const what = c.kind === 'expertise' ? `skill${c.choose > 1 ? 's' : ''} for Expertise (double proficiency)` : c.choose > 1 ? 'options' : 'option';
        const box2 = el('div', 'lu-pick');
        box2.append(el('p', 'lu-sub', `${f.n}: choose ${c.choose} ${what} (${picked.size} of ${c.choose})`));
        const grid = el('div', 'lu-options' + (c.kind === 'feature' ? ' wide' : ''));
        for (const o of c.options) {
          // Expertise needs a skill you're already proficient in (Thieves' Tools always counts for a rogue).
          let why = '';
          if (c.kind === 'expertise' && o.n !== "Thieves' Tools") {
            if (expertAlready.has(o.n)) why = 'already expert';
            else if (!profSkills.has(o.n)) why = 'not proficient';
          }
          // A weapon already mastered, a maneuver already known.
          if (c.kind === 'feature' && I.eff.features.some(x => x.name === o.n)) why = 'already have it';
          const b = el('button', 'lu-opt' + (picked.has(o.n) ? ' on' : '') + (why ? ' off' : ''));
          b.type = 'button';
          b.setAttribute('aria-pressed', String(picked.has(o.n)));
          b.append(el('b', '', o.n.replace(/^[^:]+:\s*/, '')));
          if (o.d) { b.append(el('span', '', o.d.length > 170 ? o.d.slice(0, 168) + '…' : o.d)); b.title = o.d; }
          if (why) b.append(el('i', '', why));
          b.addEventListener('click', () => {
            if (picked.has(o.n)) picked.delete(o.n);
            else if (c.choose === 1) { picked.clear(); picked.add(o.n); }
            else if (picked.size < c.choose) picked.add(o.n);
            else { toast(`You can choose ${c.choose}. Untick one first.`); return; }
            render();
          });
          grid.append(b);
        }
        box2.append(grid);
        gainKids.push(box2);
      }
      for (const [i, fe] of st.extra.entries()) {
        const row = el('div', 'lu-extra');
        const nm = el('input'); nm.placeholder = 'Feature name'; nm.value = fe.name;
        nm.addEventListener('input', () => { fe.name = nm.value; });
        const tx = el('textarea'); tx.rows = 3; tx.placeholder = 'What it does (copy it from your book)'; tx.value = fe.text;
        tx.addEventListener('input', () => { fe.text = tx.value; });
        const rm = el('button', 'link danger', 'Remove'); rm.type = 'button';
        rm.addEventListener('click', () => { st.extra.splice(i, 1); render(); });
        row.append(nm, tx, rm);
        gainKids.push(row);
      }
      const addX = el('button', 'link', '+ Add a feature from your book (subclass features, homebrew…)');
      addX.type = 'button';
      addX.addEventListener('click', () => { st.extra.push({ name: '', text: '' }); render(); });
      gainKids.push(addX);
      out.push(step(++n, 'What you gain', ...gainKids));

      // Eldritch Invocations (warlocks): new ones up to what the table gives, and one swap per level.
      if (I.srd && Array.isArray(I.srd.invocations)) {
        const knownInv = I.eff.features.filter(f => /^Eldritch Invocation: /.test(f.name));
        if (((I.srd.progression[I.toLv] || {}).invocations || 0) > knownInv.length || knownInv.length) {
          const have = new Set(I.eff.features.map(f => f.name));
          const pacts = [...(st.choices['Pact Boon'] || [])];
          const knowsBlast = I.eff.spells.some(s => s.name === 'Eldritch Blast') || [...st.pick.cantrips.keys()].includes('Eldritch Blast');
          const kids = [];
          const newRoom = Math.max(0, ((I.srd.progression[I.toLv] || {}).invocations || 0) - knownInv.length);
          if (newRoom > 0) {
            kids.push(el('p', 'lu-sub', `New invocation${newRoom > 1 ? 's' : ''}: choose ${newRoom} (${st.inv.size} of ${newRoom})`));
            kids.push(el('p', 'hint', 'Greyed-out ones are missing a prerequisite. Hover a card for its full text.'));
            kids.push(invocationGrid(I.srd, { level: I.toLv, have, knowsBlast, pacts, picked: st.inv, room: newRoom, onChange: render }));
          }
          if (knownInv.length) {
            // 5e: each time you gain a warlock level, you can replace one invocation you know.
            const swapSel = el('select');
            for (const [v, t] of [['', "Don't swap"], ...knownInv.map(f => [f.key, f.name.replace(/^Eldritch Invocation: /, '')])]) { const o = el('option', '', t); o.value = v; swapSel.append(o); }
            swapSel.value = st.invSwapOut;
            swapSel.addEventListener('change', () => { st.invSwapOut = swapSel.value; st.invSwapPick.clear(); render(); });
            kids.push(el('p', 'lu-sub', 'Swap an invocation (optional)'), el('p', 'hint', 'Each warlock level, you may replace one invocation you know with another you qualify for.'), lab('Replace', swapSel));
            if (st.invSwapOut) {
              const without = new Set([...have].filter(n => n !== (knownInv.find(f => f.key === st.invSwapOut) || {}).name));
              for (const n2 of st.inv) without.add(`Eldritch Invocation: ${n2}`);
              kids.push(invocationGrid(I.srd, { level: I.toLv, have: without, knowsBlast, pacts, picked: st.invSwapPick, room: 1, onChange: render }));
            }
          }
          if (kids.length) out.push(step(++n, 'Eldritch Invocations', ...kids));
        }
      }

      // 5. Ability Score Improvement or a feat
      if (I.asi) {
        const modeRow = el('div', 'lu-choices');
        for (const [v, t, d] of [['scores', 'Improve ability scores', '+2 to one score, or +1 to two (20 at most)'], ['feat', 'Take a feat', 'Instead of the improvement']]) {
          const b = el('button', 'lu-choice' + (st.asiMode === v ? ' on' : ''));
          b.type = 'button';
          b.append(el('b', '', t), el('span', '', d));
          b.addEventListener('click', () => { st.asiMode = v; render(); });
          modeRow.append(b);
        }
        const kids = [modeRow];
        if (st.asiMode === 'scores') {
          const spent = Object.values(st.inc).reduce((s2, v) => s2 + v, 0);
          const grid = el('div', 'lu-scores');
          for (const [i, ab] of SheetCalc.ABILITIES.entries()) {
            const cur = I.eff.abilities[i].score;
            const inc = st.inc[ab] || 0;
            const cell = el('div', 'lu-score' + (inc ? ' up' : ''));
            const minus = el('button', 'step', '−'); minus.type = 'button'; minus.disabled = !inc;
            minus.setAttribute('aria-label', `Lower ${ab}`);
            minus.addEventListener('click', () => { st.inc[ab] = inc - 1; if (!st.inc[ab]) delete st.inc[ab]; render(); });
            const plus = el('button', 'step', '+'); plus.type = 'button'; plus.disabled = spent >= 2 || cur + inc >= 20 || inc >= 2;
            plus.setAttribute('aria-label', `Raise ${ab}`);
            plus.addEventListener('click', () => { st.inc[ab] = inc + 1; render(); });
            cell.append(el('span', 'tiny', ab), el('b', '', inc ? `${cur} → ${cur + inc}` : String(cur)), group('row', minus, plus));
            grid.append(cell);
          }
          kids.push(grid, el('p', 'hint', `${2 - spent} point${2 - spent === 1 ? '' : 's'} left.`));
        } else {
          const featSel = el('select');
          // 2024: General feats (Epic Boons from level 19); the scores option above is the Ability Score Improvement feat.
          const featOk = f => !f.category || (f.name !== 'Ability Score Improvement' && (f.category === 'General' || (f.category === 'Epic Boon' && I.toLv >= 19)));
          const opts = [['', 'Choose a feat…'], ...srdFeats.filter(featOk).map(f => [`srd:${f.name}`, `${f.name}${f.prereq ? ` (needs ${f.prereq})` : ''} · ${f.category ? `${f.category}, ${f.source || 'SRD'}` : 'SRD'}`]), ...libraryFeats().map(e => [`lib:${e.id}`, `${e.name}${e.meta && e.meta.prereq ? ` (needs ${e.meta.prereq})` : ''} · ${e.source || 'Library'}`]), ['own', 'Write one from your book…']];
          for (const [v, t] of opts) { const o = el('option', '', t); o.value = v; featSel.append(o); }
          featSel.value = st.feat;
          featSel.addEventListener('change', () => { st.feat = featSel.value; render(); });
          kids.push(lab('Feat', featSel));
          if (!libraryFeats().length) kids.push(el('p', 'hint', me && me.isGM ? 'Feats you import into Codex → Library show up here.' : 'Only the SRD feat is listed: ask your GM to share the library’s feats (Codex → Library), or write the feat from your book.'));
          const chosen = st.feat.startsWith('srd:') ? srdFeats.find(f => `srd:${f.name}` === st.feat) : st.feat.startsWith('lib:') ? libraryFeats().find(e => `lib:${e.id}` === st.feat) : null;
          if (chosen) kids.push(el('p', 'lu-feat-text', chosen.text));
          // Feats that grant spells (Magic Initiate, Fey Touched, Shadow Touched...): pick them here.
          const fparts = chosen ? Origins.featParts(chosen.name) : null;
          const fspec = fparts && Origins.FEAT_SPELLS[fparts.feat];
          if (fspec) {
            st.featSpells = st.featSpells || new Map();
            if (st.featFor !== chosen.name) { st.featFor = chosen.name; st.featSpells.clear(); st.featList = fparts.list || ''; }
            if (fspec.lists && !fparts.list) {
              const ls = el('select');
              for (const [v, t] of [['', 'Which spell list?'], ...fspec.lists.map(x => [x, x])]) { const o = el('option', '', t); o.value = v; ls.append(o); }
              ls.value = st.featList;
              ls.addEventListener('change', () => { st.featList = ls.value; st.featSpells.clear(); render(); });
              kids.push(lab('Spell list', ls));
            }
            kids.push(...featSpellPickers(fparts.feat, st.featList, st.featSpells));
          }
          if (st.feat === 'own') {
            const nm = el('input'); nm.placeholder = 'Feat name (e.g. War Caster)'; nm.value = st.featName;
            nm.addEventListener('input', () => { st.featName = nm.value; });
            const tx = el('textarea'); tx.rows = 4; tx.placeholder = 'What it does'; tx.value = st.featText;
            tx.addEventListener('input', () => { st.featText = tx.value; });
            kids.push(nm, tx);
          }
          const half = el('select');
          for (const [v, t] of [['', 'No ability increase'], ...SheetCalc.ABILITIES.map(a => [a, `+1 ${a} (a "half feat")`])]) { const o = el('option', '', t); o.value = v; half.append(o); }
          half.value = st.featInc;
          half.addEventListener('change', () => { st.featInc = half.value; });
          kids.push(lab('Does the feat raise a score?', half));
        }
        out.push(step(++n, 'Ability Score Improvement', ...kids));
      }

      // 6. Spells
      if (I.caster) {
        const kids = [];
        const known = new Set(I.eff.spells.map(s => s.name.toLowerCase()));
        const cls = I.homebrew ? [] : [I.srd.name];
        if (I.srd && I.srd.prep === 'prepared') {
          const prepN = ((I.srd.progression || {})[I.toLv] || {}).prepared;
          kids.push(el('p', 'hint', `${I.srd.name}s don't learn spells one by one: they prepare them each day from the whole ${I.srd.name.toLowerCase()} list (up to ${ordinal(I.maxSpell || 1)} level now${prepN ? `, ${prepN} prepared at a time` : ''}). Add the ones you prepare with Learn spells on the Spells page.`));
        }
        if (I.newCantrips) {
          kids.push(el('p', 'lu-sub', `New cantrip${I.newCantrips > 1 ? 's' : ''}: choose ${I.newCantrips}`));
          kids.push(spellPicker({ classNames: cls, cantrips: 'only', exclude: known, limit: I.newCantrips, selected: st.pick.cantrips }));
        }
        if (I.newSpells || I.homebrew) {
          const what = I.srd && I.srd.prep === 'spellbook' ? `Add ${I.newSpells} spells to your spellbook` : I.homebrew ? 'New spells (as your class allows)' : `New spell${I.newSpells > 1 ? 's' : ''}: choose ${I.newSpells}`;
          kids.push(el('p', 'lu-sub', `${what} (up to ${ordinal(I.maxSpell || 1)} level)`));
          kids.push(spellPicker({ classNames: cls, cantrips: 'no', maxLevel: I.maxSpell || 1, exclude: known, limit: I.newSpells || undefined, selected: st.pick.spells }));
        }
        if (I.canSwap) {
          const swapSel = el('select');
          const spellsNow = I.eff.spells.filter(s => Number(s.level) > 0);
          for (const [v, t] of [['', "Don't swap"], ...spellsNow.map(s => [s.key, `${s.name} (${ordinal(Number(s.level))})`])]) { const o = el('option', '', t); o.value = v; swapSel.append(o); }
          swapSel.value = st.swapOut;
          swapSel.addEventListener('change', () => { st.swapOut = swapSel.value; st.pick.swap.clear(); render(); });
          kids.push(el('p', 'lu-sub', 'Swap a spell (optional)'), el('p', 'hint', `${I.srd.name}s may replace one spell they know with another from the list each level.`), lab('Forget', swapSel));
          if (st.swapOut) kids.push(spellPicker({ classNames: cls, cantrips: 'no', maxLevel: I.maxSpell || 1, exclude: known, single: true, selected: st.pick.swap }));
        }
        if (kids.length) out.push(step(++n, 'Spells', ...kids));
      }

      const keep = box.scrollTop;
      body.replaceChildren(...out);
      box.scrollTop = keep;

      // Footer: undo, cancel, confirm.
      const log = I.eff.levelLog;
      const undo = el('button', 'link danger', log.length ? `Undo the last level-up (${log[log.length - 1].className} ${log[log.length - 1].classLevel})` : '');
      undo.type = 'button';
      undo.hidden = !log.length;
      undo.title = 'Takes back the hit points, ability scores, features and spells it gave, so you can level up again differently';
      undo.addEventListener('click', async () => {
        if (!await askConfirm('Undo the last level-up? Its hit points, ability score changes, features and spells are taken back.')) return;
        send('character:levelundo', { id: charId });
        close();
      });
      const cancel = el('button', 'link', 'Cancel');
      cancel.type = 'button';
      cancel.addEventListener('click', close);
      const go = el('button', 'plaque', `Reach level ${I.eff.level + 1}`);
      go.type = 'button';
      go.addEventListener('click', () => submit(I));
      foot.replaceChildren(undo, group('row', cancel, go));
    }

    async function submit(I) {
      if (I.homebrew && !(st.homebrew.name || '').trim()) { toast('Give the class a name.'); return; }
      if (I.subNow && st.sub === ' ') { toast('Type the subclass name, or pick the SRD one.'); return; }
      const missing = I.features.filter(f => f.choice && !(/^Ability Score Improvement$/i.test(f.n) && I.asi) && (st.choices[f.n] || new Set()).size < f.choice.choose).map(f => f.n);
      if (missing.length && !await askConfirm(`You haven't finished choosing for ${missing.join(', ')}. Level up anyway? (You can add the rest by hand later.)`)) return;
      const msg = {
        id: charId,
        className: I.homebrew ? st.homebrew.name.trim() : st.className,
        hitDie: st.homebrew.hitDie, caster: st.homebrew.caster, ability: st.homebrew.ability,
        hp: st.hp, features: true,
        sub: (st.sub || '').trim(),
        extraFeatures: st.extra.filter(f => f.name.trim()).map(f => ({ name: f.name.trim(), text: f.text })),
        spells: [...st.pick.cantrips.values(), ...st.pick.spells.values(), ...st.pick.swap.values()].map(v => v.ref),
        swapOut: st.pick.swap.size ? st.swapOut : '',
        choices: Object.entries(st.choices).filter(([, set]) => set.size).map(([feature, set]) => ({ feature, picks: [...set] })),
        invocations: [...st.inv],
        swapInvocation: st.invSwapOut && st.invSwapPick.size ? { out: st.invSwapOut, in: [...st.invSwapPick][0] } : null,
      };
      if (I.asi) {
        if (st.asiMode === 'scores') msg.asi = { mode: 'scores', inc: st.inc };
        else {
          const sFeat = st.feat.startsWith('srd:') ? srdFeats.find(f => `srd:${f.name}` === st.feat) : null;
          const feat = st.feat.startsWith('lib:') ? { entryId: st.feat.slice(4) }
            : sFeat ? { name: sFeat.name, text: (sFeat.prereq ? `Prerequisite: ${sFeat.prereq}\n\n` : '') + sFeat.text }
            : st.feat === 'own' && st.featName.trim() ? { name: st.featName.trim(), text: st.featText } : null;
          if (!feat) { toast('Choose a feat, or switch to improving ability scores.'); return; }
          msg.asi = { mode: 'feat', feat, inc: st.featInc ? { [st.featInc]: 1 } : {}, featList: st.featList || '', featSpells: st.featSpells ? [...st.featSpells.keys()] : [] };
        }
      }
      send('character:levelup', msg);
      close();
      sheetTab = 'main';
    }
    render();
  }

  // ---- Inventory page ----
  // One carried item in its own window: what the item database says about it, and equip, count, drop.
  async function openGearItem(ch, it, mine) {
    const { box, close } = openModal('item-page');
    const head = el('div', 'sp-page-head');
    head.append(el('h2', '', it.name));
    const x = el('button', 'win-btn sp-close', '×');
    x.type = 'button';
    x.setAttribute('aria-label', 'Close');
    x.addEventListener('click', close);
    head.append(x);
    const body = el('div', 'sp-page-body stack');
    box.append(head, body);
    const all = await allItems().catch(() => []);
    const base = String(it.name).toLowerCase().replace(/\s*\(.*\)$/, '');
    const ref = all.find(i => i.name.toLowerCase() === String(it.name).toLowerCase()) || all.find(i => i.name.toLowerCase() === base) || all.find(i => i.name.toLowerCase() === base.replace(/s$/, ''));
    const facts = el('dl', 'item-facts');
    const fact = (k, v) => { if (v) facts.append(el('dt', '', k), el('dd', '', String(v))); };
    fact('Type', ref && [ref.kind, ref.group].filter(Boolean).join(', '));
    fact('Rarity', ref && ref.magic ? `${ref.rarity}${ref.attune ? ` (requires attunement${ref.attune === true ? '' : ' ' + ref.attune})` : ''}` : '');
    fact('Damage', ref && ref.dice ? `${ref.dice} ${ref.dmgType || ''}` : '');
    fact('Properties', ref && ref.props && ref.props.length ? ref.props.join(', ') : '');
    fact('Mastery', ref && ref.mastery);
    fact('Armor class', ref && ref.ac ? `${ref.ac.base}${ref.ac.dex ? ` + DEX${ref.ac.max != null ? ` (max ${ref.ac.max})` : ''}` : ''}` : '');
    fact('Cost', ref && ref.cost);
    const wEach = itemWeight(it);
    if (!mine) fact('Weight', wEach ? `${fmtLb(wEach)} each` : '');
    else {
      // Players can set a weight (an item the list doesn't know, or a different one); empty goes back to the list's.
      const wIn = el('input', 'item-wt');
      wIn.type = 'number'; wIn.min = 0; wIn.step = 0.25;
      wIn.value = wEach || '';
      wIn.placeholder = '0';
      wIn.setAttribute('aria-label', `Weight of one ${it.name} in pounds`);
      wIn.addEventListener('change', () => equipItem(ch, it, { weight: wIn.value === '' ? null : Number(wIn.value) }));
      const dd = el('dd', 'item-wt-cell');
      dd.append(wIn, el('span', 'tiny', 'lb each'));
      facts.append(el('dt', '', 'Weight'), dd);
    }
    fact('Quantity', it.qty || 1);
    fact('From', it.source);
    fact('Notes', it.detail);
    body.append(facts);
    if (ref && ref.desc) body.append(el('p', 'sp-desc', ref.desc));
    else if (!ref) body.append(el('p', 'hint', "This item isn't in the item database, so there's no description. The GM can add one as an Item in the Library."));
    if (mine) {
      const row = el('div', 'row');
      const eq = el('button', 'plaque small', it.equipped ? 'Unequip' : 'Equip');
      eq.addEventListener('click', () => { equipItem(ch, it, { equipped: !it.equipped }); close(); });
      const drop = el('button', 'tile small danger', 'Remove from inventory');
      drop.addEventListener('click', async () => { if (await askConfirm(`Remove ${it.name} from ${charName(ch)}'s inventory?`)) { equipItem(ch, it, { drop: true }); close(); } });
      row.append(eq, drop);
      body.append(row);
    }
  }
  const equipItem = (ch, it, change) => send('character:equip', { id: ch.id, ...(it.custom ? { itemId: it.id } : { name: it.name }), ...change });

  // What a hero carries: imported items (with this table's changes) and the ones added here.
  const heroItems = ch => {
    const over = (ch.custom && ch.custom.itemOverrides) || {};
    return [...(ch.inventory || []).map(i => ({ ...i, ...(over[i.name] || {}) })).filter(i => !i.hidden), ...((ch.custom && ch.custom.inventory) || []).map(i => ({ ...i, custom: true }))];
  };
  // The item list's entry for a carried item ("Arrows" finds "Arrow", "Rope (50 ft)" finds "Rope").
  const itemRef = (all, name) => {
    const low = String(name).toLowerCase();
    const base = low.replace(/\s*\(.*\)$/, '');
    return all.find(i => i.name.toLowerCase() === low) || all.find(i => i.name.toLowerCase() === base) || all.find(i => i.name.toLowerCase() === base.replace(/s$/, '')) || all.find(i => i.name.toLowerCase() === base.replace(/es$/, '')) || null;
  };
  // Pounds for one: the sheet's own number when it has one, else the item list's.
  // Ammunition is listed by the bundle (20 arrows: 1 lb), but carried and counted one by one.
  const AMMO_LB = [[/^arrows?$/i, 1 / 20], [/^(crossbow )?bolts?$/i, 1.5 / 20], [/^(sling )?bullets?(, sling)?$/i, 1.5 / 20], [/^(firearm )?bullets?, firearm$|^firearm bullets?$/i, 2 / 10], [/^(blowgun )?needles?$/i, 1 / 50]];
  const itemWeight = it => {
    if (it.weight != null && it.weight !== '' && Number.isFinite(Number(it.weight))) return Number(it.weight);
    const ammo = AMMO_LB.find(([re]) => re.test(String(it.name).replace(/\s*\(.*\)$/, '').trim()));
    // ("Arrows (20)" is one bundle of twenty)
    if (ammo) return ammo[1] * (Number((/\((\d+)\)\s*$/.exec(it.name) || [])[1]) || 1);
    const ref = srdItems && itemRef(srdItems, it.name);
    return ref && Number(ref.weight) ? Number(ref.weight) : 0;
  };
  const fmtLb = n => `${Math.round(n * 100) / 100} lb`;
  // Carrying capacity (5e and 5.5e): 15 × Strength, and 30 × Strength to push, drag or lift.
  // Powerful Build (and Large heroes) count one size bigger. Coins weigh nothing at this table.
  function carriedLoad(ch, eff) {
    if (!srdItems && !carriedLoad.asked) carriedLoad.asked = true, loadItems().then(l => { if (l && l.length && sheetId === ch.id) { const c2 = characters.find(x => x.id === ch.id); if (c2) renderSheet(c2); } });
    const str = (eff.abilities.find(a => a.ability === 'STR') || {}).score || 10;
    const big = eff.features.some(f => /^Powerful Build$|Hippo Build|Little Giant/i.test(f.name)) || /\bLarge\b/.test(String((ch.custom && ch.custom.size) || ch.size || ''));
    const mult = big ? 2 : 1;
    let lb = 0;
    for (const it of heroItems(ch)) lb += itemWeight(it) * (Number(it.qty) || 1);
    lb = Math.round(lb * 100) / 100;
    const cap = str * 15 * mult;
    const variant = !!(state && state.options && state.options.encumbrance);
    let status = 'ok', slow = 0;
    if (lb > cap) status = 'over';
    else if (variant && lb > str * 10 * mult) { status = 'heavy'; slow = 20; }
    else if (variant && lb > str * 5 * mult) { status = 'light'; slow = 10; }
    const label = status === 'over' ? 'over carrying capacity, speed 5 ft'
      : status === 'heavy' ? 'heavily encumbered, −20 ft speed and disadvantage on ability checks, attack rolls and saving throws that use Strength, Dexterity or Constitution'
      : status === 'light' ? 'encumbered, −10 ft speed' : '';
    return { lb, cap, lift: str * 30 * mult, str, mult, variant, status, slow, label, marks: variant ? [str * 5 * mult, str * 10 * mult] : [] };
  }
  // The walking speed with what's carried taken into account.
  function loadedSpeed(ch, eff) {
    const L = carriedLoad(ch, eff);
    if (L.status === 'ok') return eff.speed;
    return eff.speed.replace(/^(\d+)/, m => String(L.status === 'over' ? Math.min(5, Number(m)) : Math.max(0, Number(m) - L.slow)));
  }
  function gearPage(ch, { edit, mine }) {
    const out = [];
    const items = heroItems(ch).sort((a, b) => b.equipped - a.equipped || a.name.localeCompare(b.name));
    if (items.length > 6) out.push(listTools('gear', [['all', 'All'], ['equipped', 'Equipped']], 'Search the pack'));
    const ul = el('ul', 'gear gear-table');
    const hr = el('li', 'gear-headrow');
    for (const t of ['Active', '', 'Name', 'Weight', 'Qty', '']) hr.append(el('span', '', t));
    if (items.length) ul.append(hr);
    // Pick an icon from what the item looks like.
    const gearIcon = it => {
      const s = `${it.name} ${it.detail || ''}`.toLowerCase();
      if (/\b\d+d\d+\b/.test(s) || /sword|axe|bow|dagger|mace|spear|hammer|crossbow|staff|club|javelin/.test(s)) return 'items/weapon';
      if (/\bac\b|armor|armour|shield|mail|plate/.test(s)) return 'items/equipment';
      if (/potion|scroll|ration|oil|antitoxin|elixir/.test(s)) return 'items/consumable';
      if (/kit|tools|instrument|supplies/.test(s)) return 'items/tool';
      if (/bag|pack|pouch|case|chest|quiver|sack|backpack/.test(s)) return 'items/container';
      return 'items/loot';
    };
    for (const it of items) {
      const li = el('li', it.equipped ? 'equipped' : '');
      li.dataset.search = `${it.name} ${it.detail || ''}`.toLowerCase();
      li.dataset.flags = it.equipped ? 'equipped' : '';
      // Active: worn or wielded (a checkbox, like D&D Beyond's).
      const act = el('input', 'gear-eq');
      act.type = 'checkbox';
      act.checked = !!it.equipped;
      act.disabled = !mine;
      act.title = it.equipped ? 'Equipped: click to take it off' : 'Click to equip';
      act.setAttribute('aria-label', `Equip ${it.name}`);
      act.addEventListener('click', e => { e.stopPropagation(); equipItem(ch, it, { equipped: act.checked }); });
      const nameCell = el('button', 'gear-name link-like', it.name);
      nameCell.type = 'button';
      nameCell.title = 'Inspect';
      if (it.detail || it.source) nameCell.append(el('small', 'gear-detail', [it.detail, it.source].filter(Boolean).join(' · ')));
      nameCell.addEventListener('click', () => openGearItem(ch, it, mine));
      const qtyCell = el('span', 'gear-qty');
      if (mine) {
        const minus = el('button', 'icon-btn', '−');
        const plus = el('button', 'icon-btn', '+');
        minus.type = plus.type = 'button';
        minus.title = 'One fewer';
        plus.title = 'One more';
        const q = Number(it.qty) || 1;
        minus.addEventListener('click', async () => { if (q > 1 || await askConfirm(`That's the last ${it.name}. Remove it?`)) equipItem(ch, it, q > 1 ? { qty: q - 1 } : { drop: true }); });
        plus.addEventListener('click', () => equipItem(ch, it, { qty: q + 1 }));
        qtyCell.append(minus, el('b', '', String(q)), plus);
      } else qtyCell.append(el('b', '', String(it.qty || 1)));
      const w = itemWeight(it);
      const wCell = el('span', 'gear-wt', w ? fmtLb(w * (Number(it.qty) || 1)) : '—');
      if (w && (Number(it.qty) || 1) > 1) wCell.title = `${fmtLb(w)} each`;
      li.append(act, icon(gearIcon(it), 'row-ico'), nameCell, wCell, qtyCell);
      if (mine) {
        const rm = el('button', 'icon-btn', '✕');
        rm.type = 'button';
        rm.title = 'Remove from inventory';
        rm.addEventListener('click', async () => { if (await askConfirm(`Remove ${it.name}?`)) equipItem(ch, it, { drop: true }); });
        li.append(rm);
      } else li.append(el('span'));
      ul.append(li);
    }
    // How much it all weighs, against what the hero can carry.
    const L = carriedLoad(ch, SheetCalc.calc(ch));
    const load = el('div', 'load load-' + L.status);
    const bar = el('div', 'load-bar');
    const fill = el('span', 'fill');
    fill.style.width = clamp(L.lb / L.cap, 0, 1) * 100 + '%';
    bar.append(fill);
    for (const m of L.marks) { const t = el('i', 'mark'); t.style.left = (m / L.cap) * 100 + '%'; t.title = fmtLb(m); bar.append(t); }
    const line = el('p', 'load-line');
    line.append(el('b', '', fmtLb(L.lb)), ` of ${fmtLb(L.cap)}`);
    if (L.label) line.append(el('span', 'tag load-tag', L.label.split(',')[0]));
    load.append(line, bar, el('p', 'hint', `Push, drag or lift up to ${fmtLb(L.lift)}. ${L.label ? L.label[0].toUpperCase() + L.label.slice(1) + '. ' : ''}${L.mult > 1 ? 'Counts as one size larger. ' : ''}Coins weigh nothing.`));
    out.push(panel('Carrying', load));
    out.push(panel(`Equipment (${items.length})`, items.length ? ul : el('p', 'empty', 'Nothing carried.')));
    if (mine && !edit) out.push(el('p', 'hint', 'Tick Active to equip or unequip, click a name to read the item, use − and + for how many. Edit sheet adds new items.'));
    if (edit) {
      const form = el('form', 'row adj-form');
      const qty = el('input'); qty.type = 'number'; qty.min = 1; qty.value = 1; qty.className = 'adj-value';
      const nm = el('input'); nm.placeholder = 'Item'; nm.required = true;
      const eq = el('input'); eq.type = 'checkbox';
      const eqL = el('label', 'check'); eqL.append(eq, ' Equipped');
      const add = el('button', 'plaque small', 'Add'); add.type = 'submit';
      form.append(qty, nm, eqL, add);
      form.addEventListener('submit', e => {
        e.preventDefault();
        send('character:item', { id: ch.id, list: 'inventory', item: { name: nm.value, qty: Number(qty.value) || 1, equipped: eq.checked } });
      });
      out.push(form);
    }
    const coins = ch.coins || {};
    const COIN = { pp: 'platinum', gp: 'gold', ep: 'electrum', sp: 'silver', cp: 'copper' };
    const purse = el('div', 'coins');
    for (const k of ['pp', 'gp', 'ep', 'sp', 'cp']) {
      if (!coins[k]) continue;
      const c = el('span', 'coin');
      const img = el('img');
      img.src = `/icons/currency/${COIN[k]}.webp`;
      img.alt = '';
      c.title = `${COIN[k]} pieces`;
      c.append(img, el('b', '', coins[k].toLocaleString()), el('small', '', k));
      purse.append(c);
    }
    if (purse.childElementCount) out.push(panel('Coin', purse));
    return out;
  }

  // ---- Notes page ----
  function notesPage(ch, { mine, custom }) {
    if (!mine) return [panel('Notes', el('p', 'sp-desc', custom.notes || 'No notes.'))];
    const ta = editField(custom.notes || '', v => charEdit(ch, 'notes', v), { textarea: true, rows: 16, placeholder: 'Backstory, allies, quests, loot to sell…' });
    ta.classList.add('notes');
    return [panel('Notes', ta, el('p', 'hint', 'Saved when you click outside the box. Only you and the GM can read them.'))];
  }

  // ---- Create a hero ----
  // Filled once the table has said hello (the 2024 rules come from the GM's books, for people at the table).
  let createFilled = false;
  let createClassList = null; // the classes on offer (2024: with their starting equipment)
  let originFeats = null; // feats a species can give (a human's Versatile Origin feat)
  let origins = { species: [], backgrounds: [] };
  let bgInc = {};
  function fillCreateClasses() {
    if (createFilled) return;
    createFilled = true;
    loadClasses().then(list => {
      if (!list.length) { createFilled = false; setTimeout(fillCreateClasses, 1500); return; }
      createClassList = list;
      const sel = $('#create-class');
      for (const k of list) { const o = el('option', '', k.name); o.value = k.name; sel.append(o); }
      const o = el('option', '', 'Another class (homebrew)…'); o.value = '__other'; sel.append(o);
      renderCreateChoices();
    });
  }
  // 2024: species and backgrounds to pick from, with what each gives (once the campaign's rules are known).
  let originsLoaded = false;
  function loadOrigins() {
    if (originsLoaded || !is2024() || !me) return;
    originsLoaded = true;
    Promise.all([fetch(rulesUrl('species')).then(r => (r.ok ? r.json() : [])), fetch(rulesUrl('backgrounds')).then(r => (r.ok ? r.json() : []))]).then(([species, backgrounds]) => {
      origins = { species, backgrounds };
      $('#species-list').replaceChildren(...species.map(s => { const o = el('option'); o.value = s.name; o.label = s.source || ''; return o; }));
      $('#bg-list').replaceChildren(...backgrounds.map(b => { const o = el('option'); o.value = b.name; o.label = b.feat ? `${b.feat}` : ''; return o; }));
      loadFeats().then(f => { originFeats = f; renderOrigin(); });
      $('#create-race').placeholder = 'Pick a species';
      $('#create-bg').placeholder = 'Pick a background';
      renderOrigin();
    }).catch(() => {});
  }
  const findByName = (list, v) => list.find(x => x.name.toLowerCase() === String(v || '').trim().toLowerCase());
  // What the chosen species and background give, and the choices they ask for: the background's ability
  // increases (+2/+1 or +1/+1/+1), species options (Draconic Ancestry, Elven Lineage, Small or Medium...),
  // a feat's spells (Magic Initiate) and starting equipment.
  let createPicks = {};
  let createEq = { class: 'A', background: 'A' };
  const createFeatSpells = new Map();
  const createVersatileSpells = new Map();
  const createClassSkills = new Set();
  const createSkilled = new Set();
  const createVersatileSkilled = new Set();
  const createToolPicks = new Set();
  let createBgTool = '';
  let createGearPicks = {};
  let createOriginFeat = ''; // an older book's background: the Origin feat chosen
  // A row of buttons to pick up to `max` of (skills, tools). taken: already given another way.
  function pickButtons(label, options, set, max, taken = new Set()) {
    const wrap = el('div', 'stack');
    const head = el('p', 'lu-sub', `${label}: choose ${max} (${set.size} of ${max})`);
    const row = el('div', 'row origin-inc');
    for (const o of options) {
      const on = set.has(o);
      const b = el('button', 'tile small' + (on ? ' on' : '') + (taken.has(o) && !on ? ' off' : ''), o);
      b.type = 'button';
      if (taken.has(o) && !on) b.title = 'You already have this from elsewhere';
      b.addEventListener('click', () => {
        if (on) set.delete(o);
        else if (set.size >= max) { if (max === 1) { set.clear(); set.add(o); } else { toast(`You can choose ${max}. Untick one first.`); return; } }
        else set.add(o);
        renderOrigin();
      });
      row.append(b);
    }
    wrap.append(head, row);
    return wrap;
  }
  function originSelect(label, opts, value, onPick) {
    const sel = el('select');
    for (const [v, t] of [['', 'Choose…'], ...opts.map(o => (Array.isArray(o) ? o : [o, o]))]) { const o = el('option', '', t); o.value = v; sel.append(o); }
    sel.value = value || '';
    sel.addEventListener('change', () => { onPick(sel.value); renderOrigin(); });
    const l = el('label', 'field');
    l.append(label, sel);
    return l;
  }
  // Spell pickers for a feat that grants spells (Magic Initiate's two cantrips and a level 1 spell).
  function featSpellPickers(featName, list, selected) {
    const spec = Origins.FEAT_SPELLS[featName];
    if (!spec) return [];
    const kids = [];
    if (spec.fixed) kids.push(el('p', 'hint', `${featName} also gives ${spec.fixed.join(' and ')}.`));
    if (spec.lists && !list) return kids;
    if (spec.cantrips) kids.push(el('p', 'lu-sub', `${featName}: ${spec.cantrips} cantrips${list ? ` from the ${list} list` : ''}`), spellPicker({ classNames: list ? [list] : [], cantrips: 'only', limit: spec.cantrips, selected }));
    if (spec.pick) kids.push(el('p', 'lu-sub', `${featName}: ${spec.pick.n} level ${spec.pick.level} spell${spec.pick.schools ? ` (${spec.pick.schools.join(' or ')})` : list ? ` from the ${list} list` : ''}`),
      spellPicker({ classNames: list ? [list] : [], cantrips: 'no', maxLevel: spec.pick.level, limit: spec.pick.n + (spec.cantrips ? spec.cantrips : 0), selected }));
    return kids;
  }
  function renderOrigin() {
    const box = $('#create-origin');
    if (!is2024()) { box.hidden = true; return; }
    const sp = findByName(origins.species, $('#create-race').value);
    const bg = findByName(origins.backgrounds, $('#create-bg').value);
    const kids = [];
    if (sp) {
      kids.push(el('p', 'hint', `${sp.name} (${sp.source}): ${sp.traits.map(t => t.n).join(', ')}. Speed ${sp.speed} ft.`));
      const row = el('div', 'row origin-picks');
      for (const spec of Origins.SPECIES_PICKS[sp.name] || []) {
        if (!sp.traits.some(t => t.n === spec.trait)) continue;
        if (spec.skill) row.append(originSelect(spec.trait, SheetCalc.SKILLS.map(s => s[1]), createPicks[spec.trait], v => { createPicks[spec.trait] = v; }));
        else if (spec.feat) {
          const featList = (originFeats || []).filter(f => f.category === spec.feat).map(f => f.name);
          row.append(originSelect(`${spec.trait} (an Origin feat)`, featList, createPicks[spec.trait], v => { createPicks[spec.trait] = v; createVersatileSpells.clear(); }));
        } else row.append(originSelect(spec.trait, spec.options, createPicks[spec.trait], v => { createPicks[spec.trait] = v; }));
      }
      if (/\bor Small\b/i.test(sp.size || '')) row.append(originSelect('Size', ['Medium', 'Small'], createPicks.Size || 'Medium', v => { createPicks.Size = v; }));
      if (row.childElementCount) kids.push(row);
      // A human's Versatile feat may grant spells too.
      const vf = createPicks.Versatile && Origins.FEAT_SPELLS[Origins.featParts(createPicks.Versatile).feat];
      if (vf) {
        if (vf.lists) kids.push(group('row', originSelect('Magic Initiate list', vf.lists, createPicks.versatileList, v => { createPicks.versatileList = v; createVersatileSpells.clear(); })));
        kids.push(...featSpellPickers(Origins.featParts(createPicks.Versatile).feat, createPicks.versatileList || '', createVersatileSpells));
      }
    }
    if (bg) {
      kids.push(el('p', 'hint', `${bg.name}: the ${bg.feat} feat, ${bg.skills.join(' and ')}${bg.tools ? `, ${bg.tools}` : ''}.`));
      for (const k of Object.keys(bgInc)) if (!bg.abilities.includes(k)) delete bgInc[k];
      const total = Object.values(bgInc).reduce((s, v) => s + v, 0);
      const row = el('div', 'row origin-inc');
      row.append(el('span', 'tiny', 'Ability increases:'));
      for (const ab of bg.abilities) {
        const v = bgInc[ab] || 0;
        const b = el('button', 'tile small' + (v ? ' on' : ''), `${ab} ${v ? '+' + v : '+0'}`);
        b.type = 'button';
        b.title = 'Click to add 1 (up to +2); +2 and +1, or +1 to all three';
        b.addEventListener('click', () => {
          const next = (v + 1) % 3;
          const others = Object.entries(bgInc).filter(([k]) => k !== ab).reduce((s, [, x]) => s + x, 0);
          if (next && others + next > 3) bgInc[ab] = 0; else bgInc[ab] = next;
          if (!bgInc[ab]) delete bgInc[ab];
          renderOrigin();
        });
        row.append(b);
      }
      const ok = total === 3 && Object.values(bgInc).every(x => x <= 2);
      row.append(el('span', 'hint', ok ? 'Done.' : `${3 - total} to give`));
      kids.push(row);
      // The background's feat may grant spells (Magic Initiate (Cleric): two Cleric cantrips and a level 1 spell).
      const parts = Origins.featParts(bg.feat);
      kids.push(...featSpellPickers(parts.feat, parts.list, createFeatSpells));
    } else if ($('#create-bg').value.trim()) {
      // A background from an older book: +2 and +1, or +1 to three, on any scores, and an Origin feat of your choice.
      kids.push(el('p', 'hint', `${$('#create-bg').value.trim()} isn't one of the 2024 backgrounds, so it's treated as one from an older book: raise one score by 2 and another by 1, or three scores by 1 (none above 20), and take an Origin feat.`));
      const total = Object.values(bgInc).reduce((s, v) => s + v, 0);
      const row = el('div', 'row origin-inc');
      row.append(el('span', 'tiny', 'Ability increases:'));
      for (const ab of SheetCalc.ABILITIES) {
        const v = bgInc[ab] || 0;
        const b = el('button', 'tile small' + (v ? ' on' : ''), `${ab} ${v ? '+' + v : '+0'}`);
        b.type = 'button';
        b.addEventListener('click', () => {
          const next = (v + 1) % 3;
          const others = Object.entries(bgInc).filter(([k2]) => k2 !== ab);
          const otherSum = others.reduce((s, [, x]) => s + x, 0);
          // +2 only alongside a single +1; three +1s otherwise.
          const bad = next && (otherSum + next > 3 || (next === 2 && others.length > 1) || (next === 1 && others.some(([, x]) => x === 2) && others.length > 1));
          bgInc[ab] = bad ? 0 : next;
          if (!bgInc[ab]) delete bgInc[ab];
          renderOrigin();
        });
        row.append(b);
      }
      const n = Object.keys(bgInc).length;
      const ok = total === 3 && (n === 2 || n === 3);
      row.append(el('span', 'hint', ok ? 'Done.' : `${Math.max(0, 3 - total)} to give`));
      kids.push(row);
      const originList = (originFeats || []).filter(f => f.category === 'Origin').map(f => f.name);
      kids.push(group('row', originSelect('Origin feat', originList, createOriginFeat, v => { createOriginFeat = v; createFeatSpells.clear(); createSkilled.clear(); })));
      const of = Origins.featParts(createOriginFeat).feat;
      const ofs = of && Origins.FEAT_SPELLS[of];
      if (ofs && ofs.lists) kids.push(group('row', originSelect('Magic Initiate list', ofs.lists, createPicks.originList, v => { createPicks.originList = v; createFeatSpells.clear(); })));
      if (ofs) kids.push(...featSpellPickers(of, createPicks.originList || '', createFeatSpells));
    }
    const k = (createClassList || []).find(x => x.name === $('#create-class').value);
    // The class's level 1 skills (the background's are already given), and its tools when it asks.
    const fromBg = new Set(bg ? bg.skills : []);
    if (k && k.skills) {
      for (const sk of [...createClassSkills]) if (!k.skills.options.includes(sk)) createClassSkills.delete(sk);
      kids.push(pickButtons(`${k.name} skills`, k.skills.options, createClassSkills, k.skills.choose, fromBg));
    }
    if (k && k.training && k.training.tools) {
      const opts = Origins.toolOptions(k.training.tools.of) || [];
      for (const t of [...createToolPicks]) if (!opts.includes(t)) createToolPicks.delete(t);
      kids.push(pickButtons(`${k.name} tools (${k.training.tools.of})`, opts, createToolPicks, k.training.tools.n));
    }
    if (bg) {
      const bgOpts = Origins.toolOptions(bg.tools);
      if (bgOpts) kids.push(group('row', originSelect(`${bg.name} tool`, bgOpts, createBgTool, v => { createBgTool = v; })));
      // The Skilled feat: three skills.
      if (Origins.featParts(bg.feat).feat === 'Skilled') kids.push(pickButtons('Skilled feat', SheetCalc.SKILLS.map(s => s[1]), createSkilled, 3, new Set([...fromBg, ...createClassSkills])));
    } else if (Origins.featParts(createOriginFeat).feat === 'Skilled') kids.push(pickButtons('Skilled feat', SheetCalc.SKILLS.map(s => s[1]), createSkilled, 3, new Set(createClassSkills)));
    if (sp && createPicks.Versatile === 'Skilled') kids.push(pickButtons('Skilled feat (Versatile)', SheetCalc.SKILLS.map(s => s[1]), createVersatileSkilled, 3, new Set([...fromBg, ...createClassSkills, ...createSkilled])));
    // Starting equipment: the gear (A) or the gold (B).
    const eqRows = [];
    for (const [key, label, text] of [['class', k ? k.name : '', k && k.equipment], ['background', bg ? bg.name : '', bg && bg.equipment]]) {
      if (!text) continue;
      const opts = Object.keys(Origins.equipmentOptions(text));
      if (!opts.length) continue;
      if (!opts.includes(createEq[key])) createEq[key] = opts[0];
      const sel = originSelect(`${label} equipment`, [...opts.map(o => [o, `Option ${o}`]), ['none', 'None (add it by hand)']], createEq[key], v => { createEq[key] = v || 'none'; });
      sel.title = text;
      eqRows.push(sel);
      // "Musical Instrument of your choice", "Artisan's Tools or Musical Instrument": which one.
      for (const it of (Origins.equipmentOptions(text)[createEq[key]] || [])) {
        const choices = it.name && Origins.toolOptions(it.name);
        if (!choices || !/of your choice|\bor\b|^Artisan's Tools$|^Musical Instrument$|^Gaming Set/i.test(it.name)) continue;
        eqRows.push(originSelect(it.name.replace(/\s*\(.*\)$/, ''), choices, createGearPicks[it.name], v => { createGearPicks[it.name] = v; }));
      }
    }
    if (eqRows.length) {
      const opts = [k && k.equipment, bg && bg.equipment].filter(Boolean);
      kids.push(group('row', ...eqRows), el('p', 'hint tiny', opts.join(' · ')));
    }
    box.replaceChildren(...kids);
    box.hidden = !kids.length;
    renderScores(); // the background's increases show on the scores
  }
  $('#create-race').addEventListener('input', () => { createPicks = {}; createVersatileSpells.clear(); renderOrigin(); });
  $('#create-bg').addEventListener('input', () => { bgInc = {}; createFeatSpells.clear(); renderOrigin(); });
  $('#create-class').addEventListener('change', e => {
    $('#create-custom-class').hidden = e.target.value !== '__other';
    createSub = '';
    createChoices = {};
    buildCantrips.clear();
    buildSpells.clear();
    renderCreateChoices();
    renderOrigin(); // that class's starting equipment
    renderBuildSpells();
  });
  // Level-1 choices for the new hero: the subclass (Cleric, Sorcerer, Warlock) and Fighting Style, Expertise…
  let createSub = '';
  let createChoices = {};
  async function renderCreateChoices() {
    const box = $('#create-choices');
    const list = await loadClasses();
    const srd = list.find(k => k.name === $('#create-class').value);
    const kids = [];
    if (srd && srd.subclassLevel === 1) {
      const sel = el('select');
      for (const [v, t] of [['', 'Choose later'], ...subsOf(srd).map(x => [x.name, `${x.name} (${x.source || 'SRD'}, features filled in)`]), ['__other', 'Another (from your book)…']]) { const o = el('option', '', t); o.value = v; sel.append(o); }
      const isOther = createSub && !subOf(srd, createSub);
      sel.value = isOther ? '__other' : createSub;
      sel.addEventListener('change', () => { createSub = sel.value === '__other' ? ' ' : sel.value; createChoices = {}; renderCreateChoices(); });
      const l = el('label', 'field');
      l.append(`${srd.name}s choose their ${srd.name === 'Cleric' ? 'Divine Domain' : srd.name === 'Sorcerer' ? 'Sorcerous Origin' : 'Otherworldly Patron'} at level 1`, sel);
      kids.push(l);
      if (isOther) {
        const nm = el('input');
        nm.placeholder = 'Subclass name';
        nm.value = createSub.trim();
        nm.addEventListener('input', () => { createSub = nm.value || ' '; });
        kids.push(nm);
      }
    }
    if (srd) {
      const feats = [...(srd.levels[1] || [])];
      const csc = subOf(srd, createSub);
      if (csc) feats.push(...(csc.levels[1] || []));
      for (const fe of feats.filter(f => f.choice)) kids.push(choiceGrid(fe, createChoices[fe.n] || (createChoices[fe.n] = new Set())));
    }
    box.hidden = !kids.length;
    box.replaceChildren(...kids);
  }
  let createPortrait = null;
  $('#create-portrait-btn').addEventListener('click', () => openArtPicker({
    title: 'Portrait for the new hero', heroesFirst: true,
    onPick: url => { createPortrait = url; $('#create-portrait').style.backgroundImage = `url("${url}")`; },
  }));
  // Creating a hero: just a name, a portrait and who plays it. The hero starts at level 0.
  $('#create-form').addEventListener('submit', e => {
    e.preventDefault();
    const p = freeSpotNearCenter(1);
    send('character:create', { blank: true, name: $('#create-name').value, x: p.x, y: p.y, owner: me && me.isGM ? $('#create-owner').value || null : null, image: createPortrait });
    createPortrait = null;
    $('#create-portrait').style.backgroundImage = '';
    $('#create-name').value = '';
    $('#create-card').open = false;
  });

  // ---- Ability scores in the builder: the standard array (each number once), point buy (27 points) or typed ----
  const ARRAY = [15, 14, 13, 12, 10, 8];
  const BUY_COST = { 8: 0, 9: 1, 10: 2, 11: 3, 12: 4, 13: 5, 14: 7, 15: 9 };
  let scoreMethod = 'array';
  let baseScores = {};
  const resetScores = () => { baseScores = scoreMethod === 'array' ? {} : Object.fromEntries(SheetCalc.ABILITIES.map(a => [a, scoreMethod === 'buy' ? 8 : 10])); };
  resetScores();
  // The increases the background (or an older book's background) gives, to show the final score.
  const scoreBonus = ab => Number(bgInc[ab]) || 0;
  function renderScores() {
    const box = $('#create-scores');
    for (const b of document.querySelectorAll('#score-method [data-method]')) b.classList.toggle('on', b.dataset.method === scoreMethod);
    const kids = [];
    const spent = SheetCalc.ABILITIES.reduce((s, a) => s + (BUY_COST[baseScores[a]] || 0), 0);
    for (const ab of SheetCalc.ABILITIES) {
      const cell = el('div', 'score-cell');
      cell.append(el('b', '', ab));
      const v = baseScores[ab];
      if (scoreMethod === 'array') {
        const sel = el('select');
        const used = new Set(SheetCalc.ABILITIES.filter(a => a !== ab && baseScores[a]).map(a => baseScores[a]));
        for (const n of ['', ...ARRAY.filter(n => !used.has(n))]) { const o = el('option', '', n === '' ? '—' : String(n)); o.value = String(n); sel.append(o); }
        sel.value = v ? String(v) : '';
        sel.setAttribute('aria-label', ab);
        sel.addEventListener('change', () => { if (sel.value) baseScores[ab] = Number(sel.value); else delete baseScores[ab]; renderScores(); });
        cell.append(sel);
      } else if (scoreMethod === 'buy') {
        const row = el('div', 'buy-row');
        const minus = el('button', 'tile small', '−');
        const plus = el('button', 'tile small', '+');
        minus.type = plus.type = 'button';
        minus.disabled = v <= 8;
        plus.disabled = v >= 15 || spent - BUY_COST[v] + BUY_COST[v + 1] > 27;
        minus.addEventListener('click', () => { baseScores[ab] = v - 1; renderScores(); });
        plus.addEventListener('click', () => { baseScores[ab] = v + 1; renderScores(); });
        row.append(minus, el('span', 'buy-val', String(v)), plus);
        cell.append(row);
      } else {
        const inp = el('input');
        inp.type = 'number'; inp.min = 3; inp.max = 20; inp.value = v;
        inp.setAttribute('aria-label', ab);
        inp.addEventListener('change', () => { baseScores[ab] = Math.max(1, Math.min(30, Number(inp.value) || 10)); renderScores(); });
        cell.append(inp);
      }
      const bonus = scoreBonus(ab);
      const total = Math.min(20, (Number(v) || 0) + bonus);
      const mod = SheetCalc.abilityMod(total || 10);
      cell.append(el('span', 'score-final', v ? `${bonus ? `+${bonus} → ` : ''}${total} (${mod >= 0 ? '+' : ''}${mod})` : '…'));
      kids.push(cell);
    }
    const note = scoreMethod === 'array' ? `Give each number once: ${ARRAY.filter(n => !Object.values(baseScores).includes(n)).join(', ') || 'all given'}.`
      : scoreMethod === 'buy' ? `${27 - spent} of 27 points left (8 to 15 before your background).` : 'Rolled or agreed with your GM.';
    box.replaceChildren(...kids, el('p', 'hint score-note', note));
  }
  for (const b of document.querySelectorAll('#score-method [data-method]')) b.addEventListener('click', () => { scoreMethod = b.dataset.method; resetScores(); renderScores(); });

  // ---- The builder: level 1 for a level 0 hero, opened from its sheet by its player or the GM ----
  const buildCantrips = new Map();
  const buildSpells = new Map();
  async function renderBuildSpells() {
    const box = $('#build-spells');
    const list = await loadClasses();
    const k = list.find(x => x.name === $('#create-class').value);
    const p1 = k && k.progression ? k.progression[1] || {} : {};
    const kids = [];
    if (k && k.caster && k.caster !== 'none') {
      const nc = p1.cantrips || 0;
      const ns = k.prep === 'spellbook' ? 6 : p1.known || p1.prepared || 0;
      if (nc) kids.push(el('p', 'lu-sub', `Cantrips: choose ${nc}`), spellPicker({ classNames: [k.name], cantrips: 'only', limit: nc, selected: buildCantrips }));
      if (ns) kids.push(el('p', 'lu-sub', k.prep === 'spellbook' ? 'Your spellbook: choose 6 level 1 spells' : `Level 1 spells: choose ${ns}${k.prep === 'prepared' ? ' to prepare (you can change them after a Long Rest)' : ''}`),
        spellPicker({ classNames: [k.name], cantrips: 'no', maxLevel: 1, limit: ns, selected: buildSpells }));
    }
    if (kids.length) kids.unshift(el('h4', 'lu-sub', 'First spells'));
    box.replaceChildren(...kids);
    box.hidden = !kids.length;
  }
  let buildingId = null;
  let closeBuilder = null;
  function openBuilder(charId) {
    const ch = freshChar(charId);
    if (!ch) return;
    if (closeBuilder) closeBuilder();
    buildingId = charId;
    const { box, close } = openModal('builder-modal');
    const head = el('div', 'lu-head');
    head.append(el('p', 'eyebrow', 'Level 1'), el('h2', '', `Build ${charName(ch)}`));
    const x = el('button', 'win-btn sp-close', '×');
    x.type = 'button';
    x.setAttribute('aria-label', 'Close');
    head.append(x);
    const body = el('div', 'lu-body');
    body.append($('#build-form'));
    box.append(head, body);
    closeBuilder = () => { $('#builder-host').append($('#build-form')); close(); closeBuilder = null; buildingId = null; };
    x.addEventListener('click', closeBuilder);
    fillCreateClasses();
    loadOrigins();
    renderOrigin();
    renderScores();
    renderBuildSpells();
  }
  $('#build-form').addEventListener('submit', e => {
    e.preventDefault();
    if (!buildingId) return;
    const missing = SheetCalc.ABILITIES.filter(a => !baseScores[a]);
    if (missing.length) { toast(`Give ${missing.join(', ')} a score first.`); return; }
    const other = $('#create-class').value === '__other';
    const bgKnown = !is2024() || !!findByName(origins.backgrounds, $('#create-bg').value);
    send('character:build', {
      id: buildingId, race: $('#create-race').value, background: $('#create-bg').value,
      className: other ? $('#create-class-name').value : $('#create-class').value,
      hitDie: Number($('#create-hd').value), caster: $('#create-caster').value, ability: $('#create-ability').value,
      scores: { ...baseScores },
      originFeat: bgKnown ? '' : createOriginFeat, originFeatList: createPicks.originList || '',
      spells: [...buildCantrips.values(), ...buildSpells.values()].map(v => v.ref),
      sub: other ? '' : createSub.trim(),
      choices: other ? [] : Object.entries(createChoices).filter(([, set2]) => set2.size).map(([feature, set2]) => ({ feature, picks: [...set2] })),
      bgInc,
      picks: createPicks,
      featSpells: [...createFeatSpells.keys()],
      versatileSpells: [...createVersatileSpells.keys()],
      equipment: createEq,
      classSkills: [...createClassSkills],
      toolPicks: [...createToolPicks],
      bgTool: createBgTool,
      skilledPicks: [...createSkilled],
      versatileSkilled: [...createVersatileSkilled],
      gearPicks: createGearPicks,
    });
    bgInc = {};
    createPicks = {};
    createFeatSpells.clear();
    createVersatileSpells.clear();
    for (const set2 of [createClassSkills, createToolPicks, createSkilled, createVersatileSkilled]) set2.clear();
    createBgTool = '';
    createGearPicks = {};
    createOriginFeat = '';
    createSub = '';
    createChoices = {};
    buildCantrips.clear();
    buildSpells.clear();
    resetScores();
    $('#create-race').value = '';
    $('#create-bg').value = '';
    renderCreateChoices();
    if (closeBuilder) closeBuilder();
  });

  $('#import-form').addEventListener('submit', e => {
    e.preventDefault();
    const url = $('#import-url').value.trim();
    if (!url) return $('#import-url').focus();
    const p = freeSpotNearCenter(1);
    send('character:import', { url, x: p.x, y: p.y, owner: me && me.isGM ? $('#import-owner').value || null : null });
  });

  $('#import-json-btn').addEventListener('click', async () => {
    const text = $('#import-json').value.trim();
    if (!text) return $('#import-json').focus();
    const p = freeSpotNearCenter(1);
    try {
      const res = await fetch(`/character-json?x=${encodeURIComponent(p.x)}&y=${encodeURIComponent(p.y)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Upload-Token': uploadToken || '' }, body: text,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Import failed.');
      onMessage({ type: 'imported', id: body.id, name: body.name });
    } catch (err) {
      toast(err.message);
    }
  });

  // ---------- bestiary (GM) ----------
  // SRD 5.1 monsters, loaded the first time the tab opens (public/srd/monsters.json).
  let monsters = null;
  let monsterLoad = null;
  let currentMonster = null;
  const SIZE_CELLS = { Tiny: 0.5, Small: 1, Medium: 1, Large: 2, Huge: 3, Gargantuan: 4 };
  const CR_RANGES = { '0-1': [0, 1], '2-4': [2, 4], '5-10': [5, 10], '11-16': [11, 16], '17-30': [17, 30] };
  const abilMod = score => Math.floor((score - 10) / 2);
  const signed = n => (n >= 0 ? '+' : '') + n;

  // Token art for SRD monsters (public/srd/token-map.json) and the whole gallery (public/tokens/index.json).
  let tokenMap = {};
  let tokenIndex = null;
  fetch('/srd/token-map.json').then(r => (r.ok ? r.json() : {})).then(m => { tokenMap = m || {}; }).catch(() => {});
  function loadTokenIndex() {
    if (!tokenIndex) tokenIndex = fetch('/tokens/index.json').then(r => (r.ok ? r.json() : { creatures: {}, heroes: [] })).catch(() => ({ creatures: {}, heroes: [] }));
    return tokenIndex;
  }

  // A gallery of the bundled token art, with search, a filter by creature type, and "upload my own".
  async function openArtPicker({ title, heroesFirst, onPick }) {
    const index = await loadTokenIndex();
    const overlay = el('div', 'overlay art-overlay');
    const box = el('div', 'card art-picker');
    const head = el('div', 'row spread');
    head.append(el('h3', '', title || 'Choose token art'));
    const close = el('button', 'win-btn art-close', '×');
    close.setAttribute('aria-label', 'Close');
    head.append(close);
    const search = el('input');
    search.type = 'search';
    search.placeholder = 'Search: wolf, dragon, wizard…';
    search.setAttribute('aria-label', 'Search token art');
    const type = el('select');
    type.setAttribute('aria-label', 'Kind');
    const groups = [['heroes', 'Heroes'], ...Object.keys(index.creatures).sort().map(k => [k, k[0].toUpperCase() + k.slice(1)])];
    for (const [v, t] of [['', 'All'], ...groups]) { const o = el('option', '', t); o.value = v; type.append(o); }
    if (heroesFirst) type.value = 'heroes';
    const controls = el('div', 'row');
    const upload = el('button', 'tile', 'Upload my own…');
    upload.type = 'button';
    controls.append(search, type, upload);
    const grid = el('div', 'art-grid');
    const credit = el('p', 'hint', index.heroes.length || Object.keys(index.creatures).length ? 'Token art from this table’s public/tokens folder.' : 'No token art installed. Upload your own, or see public/tokens/README.md.');
    box.append(head, controls, grid, credit);
    overlay.append(box);
    document.body.append(overlay);
    const done = url => { overlay.remove(); if (url) onPick(url); };
    close.addEventListener('click', () => done(null));
    overlay.addEventListener('pointerdown', e => { if (e.target === overlay) done(null); });
    overlay.addEventListener('keydown', e => { if (e.key === 'Escape') done(null); });
    upload.addEventListener('click', () => { overlay.remove(); pickImage(onPick); });
    const all = [
      ...index.heroes.map(t => ({ ...t, group: 'heroes' })),
      ...Object.entries(index.creatures).flatMap(([g, list]) => list.map(t => ({ ...t, group: g }))),
    ];
    const render = () => {
      const q = search.value.trim().toLowerCase();
      const hits = all.filter(t => (!type.value || t.group === type.value) && (!q || t.name.toLowerCase().includes(q))).slice(0, 240);
      grid.replaceChildren(...hits.map(t => {
        const b = el('button', 'art-cell');
        b.type = 'button';
        b.title = t.name;
        const img = el('img');
        img.src = t.url; img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
        b.append(img, el('span', '', t.name));
        b.addEventListener('click', () => done(t.url));
        return b;
      }));
      if (!hits.length && all.length) grid.append(el('p', 'empty', 'No art matches. Try another word, or upload your own.'));
    };
    search.addEventListener('input', render);
    type.addEventListener('change', render);
    render();
    search.focus();
  }

  function loadMonsters() {
    if (!monsterLoad) {
      monsterLoad = fetch(rulesUrl('monsters'))
        .then(r => { if (!r.ok) throw new Error('missing'); return r.json(); })
        .then(list => (monsters = list))
        .catch(() => { monsterLoad = null; toast("Couldn't load the bestiary."); return []; });
    }
    return monsterLoad;
  }

  // A stat block by id, if the bestiary has loaded (the GM's screen loads it on joining): homebrew first.
  function monsterById(id) {
    if (!id) return null;
    return (library.monsters || []).find(m => m.id === id) || (monsters || []).find(m => m.id === id) || null;
  }

  async function allMonsters() {
    const srd = await loadMonsters();
    return [...[...library.monsters].sort((a, b) => a.name.localeCompare(b.name)), ...srd];
  }

  async function renderBestiaryList() {
    const list = await allMonsters();
    const q = $('#bestiary-search').value.trim().toLowerCase();
    const range = CR_RANGES[$('#bestiary-cr').value];
    const hits = list.filter(m =>
      (!q || m.name.toLowerCase().includes(q) || m.type.toLowerCase().includes(q)) &&
      (!range || (m.crNum >= range[0] && m.crNum <= range[1])));
    $('#bestiary-count').textContent = `${hits.length} of ${list.length} monsters`;
    const ul = $('#bestiary-list');
    ul.replaceChildren(...hits.slice(0, 150).map(m => {
      const li = el('li');
      const b = el('button', 'mon-row' + (currentMonster && currentMonster.id === m.id ? ' on' : ''));
      b.dataset.id = m.id;
      const nameEl = el('span', 'mon-name', m.name);
      if (m.homebrew) nameEl.append(el('i', 'hb-tag', 'homebrew'));
      b.append(nameEl, el('span', 'mon-meta', `${m.size} ${m.type}${m.source ? ' · ' + m.source : ''}`), el('span', 'mon-cr', `CR ${m.cr}`));
      b.addEventListener('click', () => openMonster(m.id));
      li.append(b);
      return li;
    }));
    if (hits.length > 150) ul.append(el('li', 'empty', `…and ${hits.length - 150} more. Narrow the search.`));
    if (!hits.length) ul.append(el('li', 'empty', 'No monster answers to that name. Try part of it or its type (dragon, undead), widen the Challenge, or press New monster to make your own.'));
  }
  let searchTimer = null;
  $('#bestiary-search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(renderBestiaryList, 120); });
  $('#bestiary-cr').addEventListener('change', renderBestiaryList);
  $('#bestiary-back').addEventListener('click', () => backToMonsterList());

  async function openMonster(id) {
    const list = await allMonsters();
    const m = list.find(x => x.id === id);
    if (!m) { toast('That stat block is no longer in your Codex.'); return; }
    showCodex('monsters');
    currentMonster = m;
    $('#statblock').replaceChildren(...statBlock(m));
    // Spirits from Summon spells and a druid's forms: their numbers come from who summons them.
    if (m.scale) {
      const box = summonBox(m, sm => { currentMonster = sm; $('#statblock').replaceChildren(summonBoxEl, ...statBlock(sm)); });
      const summonBoxEl = box;
      $('#statblock').prepend(box);
    }
    $('#monster-copy').hidden = !!m.homebrew;
    $('#monster-edit').hidden = !m.homebrew;
    $('#monster-delete').hidden = !m.homebrew;
    $('#bestiary-list-view').hidden = true;
    $('#monster-editor').hidden = true;
    $('#bestiary-monster-view').hidden = false;
    $('#bestiary-monster-view').scrollTop = 0;
    markOpen($('#bestiary-list'), m.id);
  }

  // ---------- creatures whose numbers depend on the summoner ----------
  // "AC 12 + the spell's level", "HP 50 (Demon only) or 40 (Devil only) + 15 for each spell level above 6",
  // "Temp HP 3 times your Druid level", "Bonus equals your spell attack modifier": worked out for a hero and a spell level.
  const NUMWORD = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twice: 2 };
  const ABIL_WORD = { strength: 'STR', dexterity: 'DEX', constitution: 'CON', intelligence: 'INT', wisdom: 'WIS', charisma: 'CHA' };
  function summonerOf(ch) {
    const z = { pb: 2, atk: null, dc: null, mods: {}, scores: {}, levels: {} };
    if (!ch) return z;
    const eff = SheetCalc.calc(ch);
    z.pb = eff.pb || 2;
    SheetCalc.ABILITIES.forEach((ab, i) => { z.mods[ab] = eff.abilities[i].mod; z.scores[ab] = eff.abilities[i].score; });
    for (const k of eff.classes) z.levels[String(k.name).toLowerCase()] = Number(k.level) || 0;
    const sc = (eff.spellcasting || [])[0];
    if (sc) { z.atk = sc.attack; z.dc = sc.dc; }
    return z;
  }
  const only = (text, variant) => { const m2 = /\((\w+) only\)/i.exec(text); return !m2 || !variant || m2[1].toLowerCase() === variant.toLowerCase(); };
  // One formula's value: terms joined by "+", alternatives by "or", each term maybe "(Demon only)".
  function evalScale(text, c) {
    let total = 0;
    // "50 (Demon only) or 40 (Devil only) or 60 (Yugoloth only) + 15 ..." : the chosen variant's number
    const t = String(text).replace(/(\d+)\s*\((\w+) only\)(\s*or\s*)?/gi, (all, n, v) => (only(all, c.variant) ? `${n} ` : ''));
    for (let term of t.split(/\s*\+\s*/)) {
      term = term.trim();
      if (!term) continue;
      if (!only(term, c.variant)) continue;
      term = term.replace(/\s*\(\w+ only\)/i, '');
      let m2;
      if ((m2 = /^(\d+) (?:for each|per) spell level(?: above (\d+))?/i.exec(term))) total += Number(m2[1]) * Math.max(0, c.L - (Number(m2[2]) || 0));
      else if (/the spell's level|this spell's level/i.test(term)) total += c.L;
      else if ((m2 = /^(\w+) times your (\w+) level/i.exec(term))) total += (NUMWORD[m2[1].toLowerCase()] || Number(m2[1]) || 1) * (c.levels[m2[2].toLowerCase()] || 1);
      else if ((m2 = /your (\w+) modifier/i.exec(term))) total += c.mods[ABIL_WORD[m2[1].toLowerCase()]] || 0;
      else if (/your Proficiency Bonus/i.test(term)) total += c.pb;
      else if ((m2 = /^(\d+)/.exec(term))) total += Number(m2[1]);
    }
    return Math.max(1, total);
  }
  // The stat block for this summoner, spell level and variant.
  function scaleMonster(m, c) {
    const s = m.scale;
    const sign = n => (n >= 0 ? `+${n}` : String(n));
    const say = text => String(text || '')
      .replace(/Bonus equals your spell attack modifier/gi, c.atk != null ? `${sign(c.atk)} to hit` : 'your spell attack bonus to hit')
      .replace(/DC equals your spell save DC/gi, c.dc != null ? `DC ${c.dc}` : 'your spell save DC')
      .replace(/\b(?:the|this) spell's level\b/gi, s.base ? `the spell's level (${c.L})` : "the spell's level")
      .replace(/your (Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma) modifier/gi, (all, a) => `your ${a} modifier (${sign(c.mods[ABIL_WORD[a.toLowerCase()]] || 0)})`)
      .replace(/\s*\((\w+) only\)/gi, '');
    const keep = list => (list || []).filter(e => only(e.n, c.variant)).map(e => ({ n: e.n.replace(/\s*\((\w+) Only\)/i, ''), d: say(e.d) }));
    const abil = m.abil.map((v, i) => {
      const ab = SheetCalc.ABILITIES[i];
      if (s.form && c.hero) return s.abilFrom && s.abilFrom[ab] ? c.scores[s.abilFrom[ab]] : c.scores[ab];
      return v;
    });
    const tag = [c.variant, s.base ? `level ${c.L}` : '', c.heroName ? `${c.heroName}'s` : ''].filter(Boolean).join(', ');
    return {
      ...m,
      name: m.name, placeName: tag ? `${m.name} (${tag})` : m.name,
      ac: evalScale(s.ac, c), hp: evalScale(s.hp, c), hd: '',
      acNote: s.ac, speed: String(m.speed).split(/[;,]\s*/).filter(x => x && only(x, c.variant)).map(x => x.replace(/\s*\(\w+ only\)/gi, '')).join(', '),
      abil, pb: s.form || c.hero ? c.pb : m.pb,
      traits: keep(m.traits), actions: keep(m.actions), reactions: keep(m.reactions), legendary: keep(m.legendary),
    };
  }
  // The "Summoned by" box above such a stat block.
  function summonBox(m, onChange, opts = {}) {
    const s = m.scale;
    const box = el('div', 'summon-box');
    const hero = el('select');
    hero.setAttribute('aria-label', 'Summoned by');
    for (const [v, t] of [['', s.form ? 'Which druid?' : 'No hero (your numbers)'], ...characters.map(ch => [ch.id, charName(ch)])]) { const o = el('option', '', t); o.value = v; hero.append(o); }
    if (opts.heroId) hero.value = opts.heroId;
    const lvl = el('select');
    lvl.setAttribute('aria-label', 'Spell level');
    for (let L = Math.max(1, s.base || 1); L <= 9; L++) { const o = el('option', '', `Spell level ${L}`); o.value = L; lvl.append(o); }
    if (opts.level && opts.level >= (s.base || 1)) lvl.value = String(opts.level);
    const vari = el('select');
    vari.setAttribute('aria-label', 'Kind');
    for (const v of s.variants || []) { const o = el('option', '', v); o.value = v; vari.append(o); }
    const kids = [el('b', '', s.form ? 'Shape of' : 'Summoned by'), hero];
    if (s.base) kids.push(lvl);
    if ((s.variants || []).length) kids.push(vari);
    // With a hero picked: place the creature next to them (owned by their player), or take the form.
    const act = el('button', 'plaque small');
    act.type = 'button';
    const revert = el('button', 'link', 'Back to true form');
    revert.type = 'button';
    let current = null;
    act.addEventListener('click', () => {
      const ch = characters.find(x => x.id === hero.value);
      if (!ch || !current) return;
      if (s.form) send('token:shape', { charId: ch.id, form: { name: m.name, ac: current.ac, temp: current.hp, senses: m.senses || '' } });
      else send('token:summon', { charId: ch.id, name: current.placeName, monster: m.id, hp: current.hp, ac: current.ac, size: SIZE_CELLS[m.size] || 1, image: m.token || tokenMap[m.id] || null, senses: m.senses || '' });
      if (opts.done) opts.done();
    });
    revert.addEventListener('click', () => { const ch = characters.find(x => x.id === hero.value); if (ch) send('token:shape', { charId: ch.id, revert: true }); if (opts.done) opts.done(); });
    box.append(...kids, group('row', act, revert), el('span', 'hint', s.form ? 'AC, hit points and Strength and Dexterity come from the druid. Taking the form puts it on their token, with its hit points as temporary ones.' : 'AC, hit points, attack bonus and save DC come from the hero and the spell level.'));
    const update = () => {
      const ch = characters.find(x => x.id === hero.value) || null;
      const c = { ...summonerOf(ch), L: Number(lvl.value) || s.base || 1, variant: vari.value || '', hero: !!ch, heroName: ch ? charName(ch) : '' };
      current = scaleMonster(m, c);
      act.hidden = !ch || !(ch.tokenId || !s.form);
      act.textContent = ch ? (s.form ? `${charName(ch)} takes ${m.name}` : `Summon next to ${charName(ch)}`) : '';
      revert.hidden = !(s.form && ch && state && state.tokens[ch.tokenId] && state.tokens[ch.tokenId].shape);
      onChange(current);
    };
    for (const x of [hero, lvl, vari]) x.addEventListener('change', update);
    setTimeout(update, 0);
    return box;
  }

  // Summon from a spell: the creature worked out for this hero and spell level, then placed next to them.
  function openSummonModal(ch, mon, level) {
    const { box, close } = openModal('summon-modal');
    const head = el('div', 'sp-page-head');
    head.append(el('h2', '', mon.name));
    const x = el('button', 'win-btn sp-close', '×');
    x.type = 'button';
    x.addEventListener('click', close);
    head.append(x);
    const sbEl = el('div', 'statblock');
    const plain = !mon.scale;
    const ctl = plain ? null : summonBox(mon, sm => sbEl.replaceChildren(...statBlock(sm)), { heroId: ch.id, level, done: close });
    if (plain) {
      // A fixed stat block (Find Familiar's owl, say): place it as it is.
      const place = el('button', 'plaque small', `Summon next to ${charName(ch)}`);
      place.type = 'button';
      place.addEventListener('click', () => { send('token:summon', { charId: ch.id, name: mon.name, monster: mon.id, hp: mon.hp, ac: mon.ac, size: SIZE_CELLS[mon.size] || 1, image: mon.token || tokenMap[mon.id] || null, senses: mon.senses || '' }); close(); });
      sbEl.replaceChildren(...statBlock(mon));
      box.append(head, place, sbEl);
    } else box.append(head, ctl, sbEl);
  }

  // ---------- codex: switching, monster editor, library ----------
  // On a wide screen the Codex shows the list and the open entry side by side.
  const wideQuery = window.matchMedia('(min-width: 801px)');
  function codexWide() { return wideQuery.matches; }
  // Mark the open entry in a list.
  function markOpen(ul, id) { for (const b of ul.querySelectorAll('.mon-row')) b.classList.toggle('on', !!id && b.dataset.id === id); }
  function showCodex(which) {
    document.querySelectorAll('[data-codex]').forEach(b => b.classList.toggle('active', b.dataset.codex === which));
    $('#codex-monsters').hidden = which !== 'monsters';
    $('#codex-items').hidden = which !== 'items';
    $('#codex-library').hidden = which !== 'library';
    $('#codex-import').hidden = which !== 'import';
  }
  $('#codex-switch').addEventListener('click', e => {
    const b = e.target.closest('[data-codex]');
    if (!b) return;
    showCodex(b.dataset.codex);
    if (b.dataset.codex === 'library') renderLibraryList();
    if (b.dataset.codex === 'items') renderItemList();
  });

  // ---------- item database (GM) ----------
  // SRD 5.1 equipment and magic items, plus the item entries in the GM's library (labelled with their source).
  let srdItems = null;
  let itemsLoad = null;
  let currentItem = null;
  function loadItems() {
    if (!itemsLoad) {
      itemsLoad = fetch(rulesUrl('items'))
        .then(r => { if (!r.ok) throw new Error('missing'); return r.json(); })
        .then(list => (srdItems = list))
        .catch(() => { itemsLoad = null; toast("Couldn't load the item database."); return []; });
    }
    return itemsLoad;
  }
  async function allItems() {
    const srd = await loadItems();
    // (items read from a book are already in the rules' list)
    const brew = library.entries.filter(e => e.kind === 'item' && !e.book).map(e => {
      const meta = e.meta || {};
      return {
        id: 'lib-' + e.id, name: e.name, kind: 'Homebrew',
        group: [meta.itemType, e.source ? `from ${e.source}` : 'homebrew item'].filter(Boolean).join(', '),
        magic: !!meta.rarity, rarity: meta.rarity || '', attune: meta.attune || '',
        source: e.source || 'Your library', homebrew: true, desc: e.text || '',
      };
    });
    return [...brew, ...srd];
  }

  const RARITY_ORDER = ['Common', 'Uncommon', 'Rare', 'Very Rare', 'Legendary', 'Artifact', 'Varies'];
  async function renderItemList() {
    const list = await allItems();
    const q = $('#items-search').value.trim().toLowerCase();
    const kind = $('#items-kind').value;
    const magic = $('#items-magic').value;
    // The sources on hand: the SRD (2014 or 2024), the books, your library.
    const srcSel = $('#items-source');
    const sources = [...new Set(list.filter(i => !i.homebrew).map(i => i.source).filter(Boolean))].sort();
    if (srcSel.dataset.list !== sources.join('|')) {
      const keep = srcSel.value;
      srcSel.replaceChildren(...[['', 'All'], ...sources.map(x => [x, x]), ['homebrew', 'Your library']].map(([v, t]) => { const o = el('option', '', t); o.value = v; return o; }));
      srcSel.dataset.list = sources.join('|');
      srcSel.value = [...srcSel.options].some(o => o.value === keep) ? keep : '';
    }
    const source = srcSel.value;
    const hits = list.filter(i =>
      (!q || i.name.toLowerCase().includes(q) || (i.group || '').toLowerCase().includes(q)) &&
      (!kind || i.kind === kind) &&
      (!source || (source === 'homebrew' ? i.homebrew : !i.homebrew && i.source === source)) &&
      (!magic || (magic === 'mundane' ? !i.magic && !i.homebrew : magic === 'magic' ? i.magic : i.rarity === magic)));
    $('#items-count').textContent = `${hits.length} of ${list.length} items`;
    const ul = $('#items-list');
    ul.replaceChildren(...hits.slice(0, 200).map(i => {
      const li = el('li');
      const b = el('button', 'mon-row item-row' + (currentItem && currentItem.id === i.id ? ' on' : ''));
      b.dataset.id = i.id;
      const nm = el('span', 'mon-name');
      const KIND_ICON = { Weapon: 'items/weapon', Ammunition: 'items/weapon', Armor: 'items/equipment', Gear: 'items/loot', Tool: 'items/tool',
        Potion: 'items/consumable', Scroll: 'items/consumable', 'Mount or vehicle': 'actors/vehicle', Homebrew: 'item-grant' };
      nm.append(icon(KIND_ICON[i.kind] || 'properties/magical', 'row-ico'), i.name);
      if (i.homebrew) nm.append(el('i', 'hb-tag', 'library'));
      const meta = i.magic ? [i.kind, i.attune ? 'attunement' : ''].filter(Boolean).join(' · ') : [i.kind, i.group].filter(Boolean).join(' · ');
      const right = el('span', 'mon-cr' + (i.magic ? ' rarity r-' + (i.rarity || '').toLowerCase().replace(/\s+/g, '-') : ''), i.magic ? i.rarity : i.cost || '');
      b.append(nm, el('span', 'mon-meta', meta), right);
      b.addEventListener('click', () => openItem(i.id));
      li.append(b);
      return li;
    }));
    if (hits.length > 200) ul.append(el('li', 'empty', `…and ${hits.length - 200} more. Narrow the search.`));
    if (!hits.length) ul.append(el('li', 'empty', 'No item matches. Add your own as an "Item" entry in the Library.'));
  }
  let itemSearchTimer = null;
  $('#items-search').addEventListener('input', () => { clearTimeout(itemSearchTimer); itemSearchTimer = setTimeout(renderItemList, 120); });
  for (const s of ['#items-kind', '#items-magic', '#items-source']) $(s).addEventListener('change', renderItemList);
  $('#items-back').addEventListener('click', () => {
    currentItem = null;
    $('#items-detail-view').hidden = true;
    $('#items-list-view').hidden = false;
    renderItemList();
  });

  // One-line summary stored on the hero's inventory row ("1d8 slashing · Versatile (1d10)").
  function itemSummary(i) {
    const bits = [];
    if (i.dice) bits.push(`${i.dice} ${(i.dmgType || '').toLowerCase()}`.trim());
    if (i.props && i.props.length) bits.push(i.props.map(p => (p === 'Versatile' && i.versatile ? `Versatile (${i.versatile})` : p)).join(', '));
    if (i.mastery) bits.push(`Mastery: ${i.mastery}`);
    if (i.ac) bits.push(`AC ${i.ac.base}${i.ac.dex ? (i.ac.max != null ? ` + Dex (max ${i.ac.max})` : ' + Dex') : ''}`);
    if (i.magic) bits.push([i.rarity, i.attune].filter(Boolean).join(', '));
    if (!bits.length && i.desc) bits.push(i.desc.split(/\n/)[0].slice(0, 160));
    return bits.join(' · ').slice(0, 400);
  }

  async function openItem(id) {
    const list = await allItems();
    const i = list.find(x => x.id === id);
    if (!i) return;
    currentItem = i;
    const card = $('#item-card');
    const out = [el('h2', 'sb-name', i.name)];
    out.push(el('p', 'sb-meta', i.magic ? i.group + (i.attune ? ` (${i.attune})` : '') : [i.kind, i.group].filter(Boolean).join(', ')));
    out.push(el('div', 'sb-rule'));
    const prop = (k, v) => { if (v === '' || v == null) return; const p = el('p', 'sb-prop'); p.append(el('b', '', k + ' '), v); out.push(p); };
    prop('Cost', i.cost);
    prop('Weight', i.weight ? `${i.weight} lb.` : '');
    if (i.dice) {
      const d = document.createDocumentFragment();
      d.append(rollButton(i.dice, i.dice, `${i.name} (damage)`, true), ` ${(i.dmgType || '').toLowerCase()}`);
      if (i.versatile) d.append(', two-handed ', rollButton(i.versatile, i.versatile, `${i.name} (two-handed)`, true));
      prop('Damage', d);
    }
    prop('Range', [i.range, i.thrown ? `thrown ${i.thrown}` : ''].filter(Boolean).join(', '));
    prop('Properties', (i.props || []).join(', '));
    if (i.ac) prop('Armour Class', `${i.ac.base}${i.ac.dex ? (i.ac.max != null ? ` + Dex modifier (max ${i.ac.max})` : ' + Dex modifier') : ''}${i.kind === 'Armor' && i.group === 'Shield' ? ' (added to AC)' : ''}`);
    prop('Strength', i.strMin ? `${i.strMin} required` : '');
    prop('Stealth', i.stealth ? 'Disadvantage' : '');
    if (i.magic) prop('Rarity', i.rarity);
    if (i.desc) {
      out.push(el('div', 'sb-rule'));
      const body = el('p', 'entry-text');
      body.append(diceText(i.desc, k => `${i.name} (${k})`, true));
      out.push(body);
    }
    out.push(el('p', 'hint item-source', `Source: ${i.source}`));
    card.replaceChildren(...out);
    setupGiveForm(i);
    showCodex('items');
    $('#items-list-view').hidden = true;
    $('#items-detail-view').hidden = false;
    $('#items-detail-view').scrollTop = 0;
    markOpen($('#items-list'), i.id);
  }

  const isShield = i => i && i.kind === 'Armor' && /shield/i.test(i.group || i.name);

  function fillSelect(sel, options) {
    sel.replaceChildren(...options.map(([v, t]) => { const o = el('option', '', t); o.value = v; return o; }));
  }

  // What the chosen item is "based on": itself, or for "+1 Weapon"-style items the GM picks the weapon or armour.
  function baseOf(i) {
    if (i.dice || i.ac) return i;
    if (i.kind === 'Weapon' && i.magic) return (srdItems || []).find(x => x.id === $('#give-base-weapon-select').value) || null;
    if (i.kind === 'Armor' && i.magic) return (srdItems || []).find(x => x.id === $('#give-base-armor-select').value) || null;
    return null;
  }

  function armorAc(base, bonus, ch) {
    if (!base || !base.ac) return null;
    const eff = SheetCalc.calc(ch);
    const dex = eff.abilities[1].mod;
    if (isShield(base)) {
      const now = ch.custom && ch.custom.ac != null ? ch.custom.ac : ch.ac;
      return (Number(now) || 10) + base.ac.base + bonus;
    }
    const dexPart = base.ac.dex ? (base.ac.max != null ? Math.min(dex, base.ac.max) : dex) : 0;
    return base.ac.base + dexPart + bonus;
  }

  function updateGivePreview() {
    const i = currentItem;
    if (!i) return;
    const ch = characters.find(c => c.id === $('#give-hero').value);
    const base = baseOf(i);
    const bonus = i.bonus || 0;
    const lines = [];
    if (!$('#give-weapon').hidden && $('#give-attack').checked && base && base.dice) {
      lines.push(`Adds an attack: ${i.magic ? `${base.name} ${i.name.replace(/^Weapon,?\s*/, '')}` : i.name}, ${base.dice}${bonus ? ` +${bonus}` : ''} ${(base.dmgType || '').toLowerCase()}.`);
    }
    if (!$('#give-armor').hidden && $('#give-wear').checked && ch && base) {
      lines.push(`Sets ${charName(ch)}'s AC to ${armorAc(base, bonus, ch)}${isShield(base) ? ' (current AC plus the shield)' : ''}.`);
    }
    $('#give-preview').textContent = lines.join(' ');
  }

  function refreshGiveHeroes() {
    const heroes = characters;
    $('#give-none').hidden = heroes.length > 0;
    $('#give-form').querySelector('button[type=submit]').disabled = !heroes.length;
    const sel = $('#give-hero');
    if (document.activeElement === sel) return;
    const prev = sel.value;
    fillSelect(sel, heroes.map(ch => {
      const owner = ch.owner && state && state.players[ch.owner] ? state.players[ch.owner].name : 'GM';
      return [ch.id, `${charName(ch)} (${owner})`];
    }));
    if (heroes.some(h => h.id === prev)) sel.value = prev;
  }

  function setupGiveForm(i) {
    refreshGiveHeroes();
    $('#give-qty').value = i.kind === 'Ammunition' ? 20 : 1;
    const weapon = i.kind === 'Weapon';
    const armor = i.kind === 'Armor';
    $('#give-weapon').hidden = !weapon;
    $('#give-armor').hidden = !armor;
    $('#give-equipped').checked = weapon || armor;
    $('#give-attack').checked = true;
    $('#give-wear').checked = false;
    $('#give-base-weapon').hidden = !(weapon && i.magic && !i.dice);
    $('#give-base-armor').hidden = !(armor && i.magic && !i.ac);
    if (weapon && i.magic && !i.dice) fillSelect($('#give-base-weapon-select'), (srdItems || []).filter(x => x.kind === 'Weapon' && !x.magic).map(x => [x.id, x.name]));
    if (armor && i.magic && !i.ac) fillSelect($('#give-base-armor-select'), (srdItems || []).filter(x => x.kind === 'Armor' && !x.magic).map(x => [x.id, `${x.name} (${x.group})`]));
    updateGivePreview();
  }
  for (const s of ['#give-hero', '#give-attack', '#give-wear', '#give-base-weapon-select', '#give-base-armor-select']) $(s).addEventListener('change', updateGivePreview);

  $('#give-form').addEventListener('submit', e => {
    e.preventDefault();
    const i = currentItem;
    const ch = characters.find(c => c.id === $('#give-hero').value);
    if (!i || !ch) return;
    const base = baseOf(i);
    const bonus = i.bonus || 0;
    const name = i.magic && base && base !== i ? `${base.name} ${i.name.replace(/^(Weapon|Armor),?\s*/, '')}` : i.name;
    const msg = {
      id: ch.id,
      announce: $('#give-announce').checked,
      item: { name, qty: Number($('#give-qty').value) || 1, equipped: $('#give-equipped').checked, detail: itemSummary(base && base !== i ? { ...base, magic: i.magic, rarity: i.rarity, attune: i.attune } : i), source: i.source },
    };
    if (!$('#give-weapon').hidden && $('#give-attack').checked && base && base.dice) {
      const props = base.props || [];
      msg.attack = {
        name, dice: base.dice, type: base.dmgType || '', magic: bonus, prof: true,
        ability: props.includes('Finesse') ? 'best' : base.ranged ? 'DEX' : 'STR',
        range: [base.range, base.thrown ? `thrown ${base.thrown}` : ''].filter(Boolean).join(', '),
        props: [...props.map(p => (p === 'Versatile' && base.versatile ? `Versatile (${base.versatile})` : p)), ...(base.mastery ? [`Mastery: ${base.mastery}`] : [])].join(', '),
      };
    }
    if (!$('#give-armor').hidden && $('#give-wear').checked && base) msg.ac = armorAc(base, bonus, ch);
    send('character:give', msg);
  });

  const CRS = ['0', '1/8', '1/4', '1/2', ...Array.from({ length: 30 }, (_, i) => String(i + 1))];
  const entriesToText = list => (list || []).map(a => `${a.n}. ${a.d}`).join('\n\n');
  // "Name. Description" paragraphs, separated by a blank line.
  const textToEntries = text => String(text || '').split(/\n\s*\n/).map(p => p.trim()).filter(Boolean).map(p => {
    const mm = p.match(/^(.{1,80}?)\.\s+([\s\S]*)$/);
    return mm ? { n: mm[1].trim(), d: mm[2].trim() } : { n: p.slice(0, 80), d: '' };
  });

  // "Token art" field in the monster editor: a preview and a button that opens the gallery.
  function tokenArtRow() {
    const row = el('div', 'row portrait-row');
    const prev = el('span', 'hero-face art-preview');
    const btn = el('button', 'tile', 'Choose token art…');
    btn.type = 'button';
    btn.addEventListener('click', () => openArtPicker({
      title: 'Token art for this monster',
      onPick: url => { $('#monster-editor').dataset.token = url; prev.style.backgroundImage = `url("${url}")`; },
    }));
    row.append(prev, btn);
    return row;
  }

  function openMonsterEditor(m) {
    const form = $('#monster-editor');
    const v = m || { size: 'Medium', type: 'humanoid', align: 'any alignment', ac: 12, hp: 11, hd: '2d8+2', speed: '30 ft.', abil: [10, 10, 10, 10, 10, 10], cr: '1', languages: '—' };
    const input = (key, labelText, attrs = {}) => {
      const lab = el('label', 'field');
      lab.append(labelText);
      const i = el(attrs.textarea ? 'textarea' : 'input');
      i.name = key;
      if (attrs.type) i.type = attrs.type;
      if (attrs.rows) i.rows = attrs.rows;
      if (attrs.placeholder) i.placeholder = attrs.placeholder;
      if (attrs.required) i.required = true;
      i.value = v[key] != null ? v[key] : '';
      lab.append(i);
      return lab;
    };
    const select = (key, labelText, options) => {
      const lab = el('label', 'field');
      lab.append(labelText);
      const s = el('select');
      s.name = key;
      for (const o of options) { const opt = el('option', '', o); opt.value = o; s.append(opt); }
      s.value = v[key] != null ? String(v[key]) : options[0];
      lab.append(s);
      return lab;
    };
    const row = (...kids) => { const r = el('div', 'row'); r.append(...kids); return r; };
    const card = (title, ...kids) => { const c = el('div', 'card stack'); c.append(el('h3', '', title), ...kids); return c; };

    const abil = el('div', 'abil-edit');
    ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'].forEach((a, i) => {
      const lab = el('label', 'field');
      lab.append(a);
      const inp = el('input');
      inp.type = 'number'; inp.min = 1; inp.max = 30; inp.name = 'abil' + i;
      inp.value = (v.abil || [])[i] ?? 10;
      lab.append(inp);
      abil.append(lab);
    });

    const head = el('div', 'row spread');
    head.append(el('h3', 'editor-title', m && m.homebrew ? `Edit ${m.name}` : m ? `New homebrew from ${m.name}` : 'New homebrew monster'));
    form.replaceChildren(
      head,
      card('Identity',
        input('name', 'Name', { required: true }),
        row(select('size', 'Size', ['Tiny', 'Small', 'Medium', 'Large', 'Huge', 'Gargantuan']), input('type', 'Type', { placeholder: 'fiend (devil)' })),
        row(input('align', 'Alignment'), input('source', 'Source', { placeholder: "e.g. Volo's p.180" })),
        tokenArtRow()),
      card('Defences',
        row(input('ac', 'Armour Class', { type: 'number' }), input('acNote', 'AC note', { placeholder: 'natural armor' })),
        row(input('hp', 'Hit points', { type: 'number' }), input('hd', 'Hit dice', { placeholder: '4d8+4' })),
        input('speed', 'Speed', { placeholder: '30 ft., fly 60 ft.' })),
      card('Abilities', abil,
        input('saves', 'Saving throws', { placeholder: 'Dex +5, Wis +3' }),
        input('skills', 'Skills', { placeholder: 'Perception +4, Stealth +6' }),
        input('vuln', 'Damage vulnerabilities'), input('resist', 'Damage resistances'), input('immune', 'Damage immunities'),
        input('condImmune', 'Condition immunities'), input('senses', 'Senses', { placeholder: 'darkvision 60 ft., passive Perception 14' }),
        input('languages', 'Languages'), select('cr', 'Challenge rating', CRS)),
      card('Traits & actions',
        el('p', 'hint', 'One per paragraph, written as "Name. What it does." Leave a blank line between them. Write attacks the usual way ("+5 to hit … Hit: 7 (1d8 + 3)") and they become clickable.'),
        input('traitsText', 'Traits', { textarea: true, rows: 5 }),
        input('actionsText', 'Actions', { textarea: true, rows: 7 }),
        input('reactionsText', 'Reactions', { textarea: true, rows: 3 }),
        input('legendaryText', 'Legendary actions', { textarea: true, rows: 3 })),
    );
    form.elements.traitsText.value = entriesToText(v.traits);
    form.elements.actionsText.value = entriesToText(v.actions);
    form.elements.reactionsText.value = entriesToText(v.reactions);
    form.elements.legendaryText.value = entriesToText(v.legendary);
    const actions = el('div', 'row spread');
    const cancel = el('button', 'link', 'Cancel');
    cancel.type = 'button';
    cancel.addEventListener('click', () => (m ? openMonster(m.id) : backToMonsterList()));
    const save = el('button', 'plaque small', 'Save to homebrew');
    save.type = 'submit';
    actions.append(cancel, save);
    form.append(actions);
    form.dataset.editId = m && m.homebrew ? m.id : '';
    form.dataset.token = (m && (m.token || tokenMap[m.id])) || '';
    const art = form.querySelector('.art-preview');
    if (art && form.dataset.token) art.style.backgroundImage = `url("${form.dataset.token}")`;

    showCodex('monsters');
    $('#bestiary-list-view').hidden = true;
    $('#bestiary-monster-view').hidden = true;
    form.hidden = false;
    $('#tab-bestiary').scrollTop = 0;
    form.elements.name.focus();
  }

  function backToMonsterList() {
    $('#monster-editor').hidden = true;
    $('#bestiary-monster-view').hidden = true;
    $('#bestiary-list-view').hidden = false;
    currentMonster = null;
    renderBestiaryList();
  }

  $('#monster-editor').addEventListener('submit', e => {
    e.preventDefault();
    const f = e.target.elements;
    const monster = {
      id: e.target.dataset.editId || undefined,
      token: e.target.dataset.token || null,
      name: f.name.value, size: f.size.value, type: f.type.value, align: f.align.value, source: f.source.value,
      ac: Number(f.ac.value), acNote: f.acNote.value, hp: Number(f.hp.value), hd: f.hd.value, speed: f.speed.value,
      abil: [0, 1, 2, 3, 4, 5].map(i => Number(f['abil' + i].value)),
      saves: f.saves.value, skills: f.skills.value, vuln: f.vuln.value, resist: f.resist.value, immune: f.immune.value,
      condImmune: f.condImmune.value, senses: f.senses.value, languages: f.languages.value, cr: f.cr.value,
      traits: textToEntries(f.traitsText.value), actions: textToEntries(f.actionsText.value),
      reactions: textToEntries(f.reactionsText.value), legendary: textToEntries(f.legendaryText.value),
    };
    send('library:saveMonster', { monster });
  });
  $('#monster-new').addEventListener('click', () => openMonsterEditor(null));
  $('#monster-copy').addEventListener('click', () => currentMonster && openMonsterEditor({ ...currentMonster, homebrew: false, id: undefined, token: currentMonster.token || tokenMap[currentMonster.id] || null, source: 'Copy of SRD ' + currentMonster.name }));
  $('#monster-edit').addEventListener('click', () => currentMonster && openMonsterEditor(currentMonster));
  $('#monster-delete').addEventListener('click', async () => {
    if (currentMonster && await askConfirm(`Delete your homebrew ${currentMonster.name}? Tokens already on the map stay.`)) {
      send('library:deleteMonster', { id: currentMonster.id });
      backToMonsterList();
    }
  });

  // Library: spells, items, rules, handouts from the GM's own books.
  let currentEntry = null;
  function renderLibraryList() {
    const q = $('#library-search').value.trim().toLowerCase();
    const kind = $('#library-kind').value;
    const hits = [...library.entries]
      .filter(e => (!kind || e.kind === kind) && (!q || e.name.toLowerCase().includes(q) || (e.text || '').toLowerCase().includes(q)))
      .sort((a, b) => a.name.localeCompare(b.name));
    const ul = $('#library-list');
    if (!library.entries.length) {
      ul.replaceChildren(el('li', 'empty', 'Your library is empty. Add the spells, items and rules you use from your own books.'));
      return;
    }
    ul.replaceChildren(...hits.map(e => {
      const li = el('li');
      const b = el('button', 'mon-row' + (currentEntry && currentEntry.id === e.id ? ' on' : ''));
      b.dataset.id = e.id;
      b.append(el('span', 'mon-name', e.name), el('span', 'mon-meta', e.source || ''), el('span', 'mon-cr', e.kind));
      b.addEventListener('click', () => openEntry(e.id));
      li.append(b);
      return li;
    }));
    if (!hits.length) ul.append(el('li', 'empty', 'Nothing matches.'));
  }
  $('#library-search').addEventListener('input', renderLibraryList);
  $('#library-kind').addEventListener('change', renderLibraryList);

  function libraryView(which) {
    $('#library-list-view').hidden = which !== 'list';
    $('#library-entry-view').hidden = which !== 'entry';
    $('#entry-editor').hidden = which !== 'edit';
    $('#tab-bestiary').scrollTop = 0;
    for (const v of ['#library-entry-view', '#entry-editor']) $(v).scrollTop = 0;
    markOpen($('#library-list'), which === 'entry' && currentEntry ? currentEntry.id : null);
  }

  function openEntry(id) {
    const e = library.entries.find(x => x.id === id);
    if (!e) return;
    currentEntry = e;
    showCodex('library');
    const card = $('#entry-card');
    const body = el('div', 'entry-text');
    body.append(diceText(e.text || '', k => `${e.name} (${k})`));
    const meta = e.meta || {};
    const head = [];
    if (e.kind === 'spell' && (meta.school || meta.level)) head.push(meta.level ? `${ordinal(meta.level)}-level ${meta.school.toLowerCase()}${meta.ritual ? ' (ritual)' : ''}` : `${meta.school} cantrip`);
    if (e.kind === 'item' && (meta.itemType || meta.rarity)) head.push([meta.itemType, meta.rarity && meta.rarity.toLowerCase(), meta.attune && `(${meta.attune})`].filter(Boolean).join(', '));
    const props = [];
    const prop = (k, v) => { if (!v) return; const p = el('p', 'sb-prop'); p.append(el('b', '', k + ' '), v); props.push(p); };
    if (e.kind === 'spell') { prop('Casting Time', meta.time); prop('Range', meta.range); prop('Components', meta.components); prop('Duration', meta.duration); }
    if (e.kind === 'feat') prop('Prerequisite', meta.prereq);
    card.replaceChildren(el('h2', 'sb-name', e.name), el('p', 'sb-meta', [...head, e.kind, e.source].filter(Boolean).join(' · ')), el('div', 'sb-rule'), ...props, body);
    // Entries read from a book can't be changed or deleted here (Edit makes your own copy).
    $('#entry-delete').hidden = !!e.book;
    $('#entry-edit').textContent = e.book ? 'Copy to edit' : 'Edit';

    // Spells, feats and rules can go straight onto a hero's sheet.
    const learnable = ['spell', 'feat', 'rule'].includes(e.kind);
    $('#learn-form').hidden = !learnable;
    if (learnable) {
      $('#learn-title').textContent = e.kind === 'spell' ? 'Teach this spell to a hero' : 'Give this to a hero';
      const sel = $('#learn-hero');
      const prev = sel.value;
      sel.replaceChildren(...characters.map(ch => {
        const o = el('option', '', `${charName(ch)} (${ch.owner && state.players[ch.owner] ? state.players[ch.owner].name : 'GM'})`);
        o.value = ch.id;
        return o;
      }));
      if (characters.some(c => c.id === prev)) sel.value = prev;
      $('#learn-none').hidden = characters.length > 0;
      $('#learn-form').querySelector('button[type=submit]').disabled = !characters.length;
    }
    libraryView('entry');
  }
  // ---------- bulk import (Codex → Import) ----------
  let importRecords = [];
  let importFileText = null;
  let importFileName = '';
  const normName = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

  $('#import-file').addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 15 * 1024 * 1024) { toast('That file is too big. Split it into smaller files.'); return; }
    importFileText = await file.text();
    importFileName = file.name;
    $('#import-file-name').textContent = `${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB) loaded. Press Read it.`;
    $('#import-text').value = '';
    e.target.value = '';
    updateSplitChoice();
  });
  $('#import-split').addEventListener('change', () => { if (!$('#import-preview').hidden) $('#import-read').click(); });
  $('#import-text').addEventListener('input', () => {
    if (importFileText) { importFileText = null; importFileName = ''; $('#import-file-name').textContent = ''; }
    updateSplitChoice();
  });

  // Whole book pages come with headings; let the GM choose which depth starts a new entry.
  function updateSplitChoice() {
    const content = importFileText != null ? importFileText : $('#import-text').value;
    const levels = /\.(csv|tsv|json)$/i.test(importFileName) ? [] : Importer.headingLevels(content);
    const total = levels.reduce((n, l) => n + l.count, 0);
    const wrap = $('#import-split-wrap');
    const sel = $('#import-split');
    wrap.hidden = total < 2;
    if (wrap.hidden) { sel.replaceChildren(); return; }
    const prev = Number(sel.value) || 0;
    let running = 0;
    sel.replaceChildren(...levels.map(l => {
      running += l.count;
      const ex = l.examples.map(x => `“${x.length > 28 ? x.slice(0, 27) + '…' : x}”`).join(', ');
      const label = running === 1 ? `Keep it all as one entry (${ex})` : `${running} entries: headings like ${ex}`;
      const o = el('option', '', label);
      o.value = l.level;
      return o;
    }));
    // Default: the depth with the most headings (each spell, feat or item in a chapter).
    const best = levels.reduce((a, b) => (b.count > a.count ? b : a));
    sel.value = levels.some(l => l.level === prev) ? prev : best.level;
  }

  // ---- pages sent with the "Send to my table" bookmark (see send-to-table.src.js and inbox.html) ----
  const INBOX_KEY = 'importInbox';
  const readInbox = () => { try { const q = JSON.parse(localStorage.getItem(INBOX_KEY) || '[]'); return Array.isArray(q) ? q : []; } catch { return []; } };
  const writeInbox = q => { try { localStorage.setItem(INBOX_KEY, JSON.stringify(q)); } catch { /* storage full or blocked */ } };
  function renderInbox() {
    const list = $('#inbox-list');
    const q = me && me.isGM ? readInbox() : [];
    list.replaceChildren(...q.map(item => {
      const li = el('li', 'inbox-row');
      const info = el('div', 'inbox-info');
      info.append(el('b', '', item.title), el('span', 'hint', `${item.source || hostOf(item.url)} · ${Math.max(1, Math.round(item.text.length / 1024))} KB`));
      const load = el('button', 'plaque small', 'Load');
      load.type = 'button';
      load.addEventListener('click', () => loadInboxItem(item.id));
      const drop = el('button', 'win-btn', '×');
      drop.type = 'button';
      drop.title = 'Throw this page away';
      drop.setAttribute('aria-label', `Throw away ${item.title}`);
      drop.addEventListener('click', () => { writeInbox(readInbox().filter(x => x.id !== item.id)); renderInbox(); });
      li.append(info, load, drop);
      return li;
    }));
    if (q.length) list.prepend(el('li', 'hint', q.length === 1 ? 'Waiting to be loaded:' : `${q.length} pages waiting to be loaded:`));
  }
  const hostOf = url => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return 'a web page'; } };
  function loadInboxItem(id) {
    const q = readInbox();
    const item = q.find(x => x.id === id);
    if (!item) { renderInbox(); return; }
    importFileText = null;
    importFileName = '';
    $('#import-file-name').textContent = `From ${hostOf(item.url)}: ${item.title}`;
    $('#import-text').value = item.text;
    $('#import-source').value = item.source || Importer.sourceFromUrl(item.url) || $('#import-source').value;
    $('#import-split').value = '';
    writeInbox(q.filter(x => x.id !== id));
    renderInbox();
    updateSplitChoice();
    $('#import-read').click();
  }
  // A page just arrived: answer the inbox window, open Codex → Import and load it.
  if ('BroadcastChannel' in window) {
    const inbox = new BroadcastChannel('table-inbox');
    inbox.onmessage = e => {
      if (!me || !me.isGM || !e.data || e.data.type !== 'new') return;
      inbox.postMessage({ type: 'got', id: e.data.id });
      showTab('bestiary');
      showCodex('import');
      loadInboxItem(e.data.id);
      toast('A page arrived. Check it below, then press Import.');
    };
  }
  window.addEventListener('storage', e => { if (e.key === INBOX_KEY) renderInbox(); });

  // The bookmark itself: built from send-to-table.src.js with this table's address inside.
  fetch('/send-to-table.src.js').then(r => r.text()).then(src => {
    const a = $('#send-bookmarklet');
    a.href = 'javascript:' + encodeURIComponent(src.replace("'__TABLE__'", JSON.stringify(location.origin)));
    a.addEventListener('click', e => { e.preventDefault(); toast('Drag this button onto your bookmarks bar, then click it while reading a page.'); });
  }).catch(() => {});

  // Token art for an imported monster: an exact name match in the bundled art, if there is one.
  async function guessTokenArt(name) {
    const index = await loadTokenIndex();
    const k = normName(name);
    for (const list of Object.values(index.creatures)) for (const t of list) if (normName(t.name) === k) return t.url;
    return null;
  }

  $('#import-read').addEventListener('click', async () => {
    const content = importFileText != null ? importFileText : $('#import-text').value;
    if (!content.trim()) { toast('Paste something or load a file first.'); return; }
    try {
      const split = $('#import-split-wrap').hidden ? 0 : Number($('#import-split').value) || 0;
      importRecords = Importer.parse(content, { fileName: importFileName, kind: $('#import-kind').value, source: $('#import-source').value.trim(), splitLevel: split });
    } catch (err) {
      toast(err.message);
      return;
    }
    for (const r of importRecords) {
      r.include = true;
      if (r.kind === 'monster' && !r.monster.token) r.monster.token = await guessTokenArt(r.name);
    }
    renderImportPreview();
  });

  function renderImportPreview() {
    const box = $('#import-preview');
    box.hidden = !importRecords.length;
    if (!importRecords.length) { toast("Couldn't find anything to import in that."); return; }
    const counts = {};
    for (const r of importRecords) counts[r.kind] = (counts[r.kind] || 0) + 1;
    const dupes = importRecords.filter(r => isDuplicate(r)).length;
    const warned = importRecords.filter(r => r.warnings.length).length;
    $('#import-summary').textContent = `Found ${importRecords.length}: ${Object.entries(counts).map(([k, n]) => `${n} ${k}${n > 1 ? 's' : ''}`).join(', ')}.`
      + (dupes ? ` ${dupes} already in your Codex.` : '') + (warned ? ` ${warned} need a look (marked !).` : '');
    const KIND_ICON = { monster: 'monster', spell: 'items/spell', item: 'items/loot', feat: 'ability-score-improvement', rule: 'trait', handout: 'ink-pot', note: 'ink-pot' };
    $('#import-list').replaceChildren(...importRecords.map((r, i) => {
      const li = el('li', 'import-row' + (r.warnings.length ? ' warn' : ''));
      const chk = el('input');
      chk.type = 'checkbox';
      chk.checked = r.include;
      chk.setAttribute('aria-label', `Import ${r.name}`);
      chk.addEventListener('change', () => { importRecords[i].include = chk.checked; updateImportButton(); });
      const face = el('span', 'import-face');
      if (r.kind === 'monster' && r.monster.token) face.style.backgroundImage = `url("${r.monster.token}")`;
      else face.append(icon(KIND_ICON[r.kind] || 'ink-pot'));
      const info = el('div', 'import-info');
      const line1 = el('div', 'import-name');
      line1.append(el('b', '', r.name), el('span', 'tag', r.kind));
      if (isDuplicate(r)) line1.append(el('span', 'tag dup', 'already in Codex'));
      info.append(line1);
      info.append(el('div', 'import-meta', importDetail(r)));
      for (const w of r.warnings) info.append(el('div', 'import-warn', `! ${w}`));
      li.append(chk, face, info);
      return li;
    }));
    updateImportButton();
    box.scrollIntoView({ block: 'nearest' });
  }

  function importDetail(r) {
    const src = r.source ? ` · ${r.source}` : '';
    if (r.kind === 'monster') {
      const m = r.monster;
      return `${m.size} ${m.type} · CR ${m.cr || '?'} · AC ${m.ac} · ${m.hp} HP · ${m.actions.length} action${m.actions.length === 1 ? '' : 's'}${m.traits.length ? `, ${m.traits.length} trait${m.traits.length === 1 ? '' : 's'}` : ''}${src}`;
    }
    const meta = r.meta || {};
    if (r.kind === 'spell') return `${meta.school ? (meta.level ? `${ordinal(meta.level)}-level ${meta.school.toLowerCase()}` : `${meta.school} cantrip`) : 'level unknown'}${meta.concentration ? ' · concentration' : ''}${src}`;
    if (r.kind === 'item') return `${[meta.itemType, meta.rarity, meta.attune].filter(Boolean).join(', ') || 'item'}${src}`;
    const words = (r.text || '').split(/\s+/).filter(Boolean).length;
    return `${words} words${src}`;
  }

  function isDuplicate(r) {
    const k = String(r.name).trim().toLowerCase();
    if (r.kind === 'monster') return library.monsters.some(m => m.name.toLowerCase() === k);
    return library.entries.some(e => e.kind === r.kind && e.name.toLowerCase() === k);
  }

  function updateImportButton() {
    const n = importRecords.filter(r => r.include).length;
    const btn = $('#import-go');
    btn.disabled = !n;
    btn.textContent = n ? `Import ${n}` : 'Nothing selected';
  }

  $('#import-go').addEventListener('click', async () => {
    const chosen = importRecords.filter(r => r.include);
    if (!chosen.length) return;
    const payload = {
      mode: $('#import-mode').value,
      monsters: chosen.filter(r => r.kind === 'monster').map(r => r.monster),
      entries: chosen.filter(r => r.kind !== 'monster').map(r => ({ kind: r.kind, name: r.name, source: r.source, text: r.text, meta: r.meta })),
    };
    const btn = $('#import-go');
    btn.disabled = true;
    try {
      const res = await fetch('/library-import', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Upload-Token': uploadToken || '' }, body: JSON.stringify(payload) });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || 'The import failed.');
      toast(`Imported: ${out.added} new${out.replaced ? `, ${out.replaced} replaced` : ''}${out.skipped ? `, ${out.skipped} kept as they were` : ''}.`, true);
      importRecords = [];
      importFileText = null;
      importFileName = '';
      $('#import-text').value = '';
      $('#import-file-name').textContent = '';
      $('#import-preview').hidden = true;
      updateSplitChoice();
    } catch (err) {
      toast(err.message);
    } finally {
      updateImportButton();
    }
  });

  // Templates to start from: the same examples in each format.
  document.querySelectorAll('[data-template]').forEach(b => b.addEventListener('click', () => {
    const kind = b.dataset.template;
    const content = kind === 'csv' ? Importer.TEMPLATE_CSV : kind === 'json' ? Importer.TEMPLATE_JSON : Importer.TEMPLATE_TEXT;
    const type = kind === 'csv' ? 'text/csv' : kind === 'json' ? 'application/json' : 'text/plain';
    const url = URL.createObjectURL(new Blob([content], { type }));
    const a = el('a');
    a.href = url;
    a.download = `codex-import-template.${kind}`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }));

  $('#learn-form').addEventListener('submit', e => {
    e.preventDefault();
    if (!currentEntry) return;
    send('character:learn', { id: $('#learn-hero').value, entryId: currentEntry.id, announce: $('#learn-announce').checked });
  });

  function openEntryEditor(e) {
    showCodex('library');
    $('#entry-editor-title').textContent = e ? `Edit ${e.name}` : 'New entry';
    $('#entry-name').value = e ? e.name : '';
    $('#entry-kind').value = e ? e.kind : 'spell';
    $('#entry-source').value = e ? e.source : '';
    $('#entry-text').value = e ? e.text : '';
    $('#entry-editor').dataset.editId = e && !e.book ? e.id : '';
    libraryView('edit');
    $('#entry-name').focus();
  }

  $('#entry-new').addEventListener('click', () => openEntryEditor(null));
  $('#entry-edit').addEventListener('click', () => currentEntry && openEntryEditor(currentEntry));
  $('#entry-back').addEventListener('click', () => { currentEntry = null; libraryView('list'); renderLibraryList(); });
  $('#entry-cancel').addEventListener('click', () => (currentEntry ? openEntry(currentEntry.id) : libraryView('list')));
  $('#entry-delete').addEventListener('click', async () => {
    if (currentEntry && await askConfirm(`Delete "${currentEntry.name}" from your library?`)) {
      send('library:deleteEntry', { id: currentEntry.id });
      currentEntry = null;
      libraryView('list');
    }
  });
  $('#entry-share').addEventListener('click', () => {
    if (!currentEntry) return;
    send('library:share', { id: currentEntry.id });
    toast(`"${currentEntry.name}" shown in the chat.`, true);
  });
  $('#entry-editor').addEventListener('submit', e => {
    e.preventDefault();
    const kind = $('#entry-kind').value;
    const text = $('#entry-text').value;
    // Read spell, item and feat details out of the text ("2nd-level evocation", "Casting Time: …", "Wondrous item, rare").
    let meta;
    if (['spell', 'item', 'feat'].includes(kind)) {
      const [parsed] = Importer.parse(`Kind: ${kind}\n${$('#entry-name').value}\n${text}`, { format: 'text' });
      const old = e.target.dataset.editId && library.entries.find(x => x.id === e.target.dataset.editId);
      meta = parsed && parsed.meta;
      if (kind === 'spell' && meta && !meta.school && old && old.meta) meta = old.meta;
    }
    send('library:saveEntry', { entry: {
      id: e.target.dataset.editId || undefined,
      name: $('#entry-name').value, kind, source: $('#entry-source').value, text, meta,
    } });
  });

  // A button that rolls dice from the stat block into the log.
  // A stat block's roll: secret or not by the stat block's own switch.
  function rollable(text, expr, label, monsterName) {
    return rollButton(text, expr, `${monsterName}: ${label}`, undefined, { secretFrom: '#sb-secret' });
  }

  // Turns "+4 to hit" and "(1d6 + 2)" in a description into clickable rolls. The first damage after an attack is
  // that attack's, so the chat can offer it once the attack is rolled.
  function richText(text, monsterName, label) {
    const frag = document.createDocumentFragment();
    // "+4 to hit" (2014) or "Attack Roll: +4" (2024); damage in brackets, "(1d6 + 2)".
    const rx = /([+-]\d+) to hit|(Attack Roll:\s*)([+-]\d+)|\((\d+d\d+(?:\s*[+-]\s*\d+)?)\)/g;
    let last = 0;
    let mm;
    let atk = null;
    const type = (text.match(new RegExp(`\\b(${DAMAGE_TYPES.join('|')}) damage`, 'i')) || [])[1];
    const dmgLabel = `${label} (${type ? type.toLowerCase() : 'damage'})`;
    while ((mm = rx.exec(text))) {
      frag.append(text.slice(last, mm.index));
      if (mm[1]) { atk = rollable(mm[0], `1d20${mm[1]}`, `${label} (attack)`, monsterName); frag.append(atk); }
      else if (mm[3]) { atk = rollable(mm[3], `1d20${mm[3]}`, `${label} (attack)`, monsterName); frag.append(mm[2], atk); }
      else {
        frag.append('(', rollable(mm[4], mm[4], dmgLabel, monsterName), ')');
        if (atk && !atk._roll.dmg) withDamage(atk, mm[4], `${monsterName}: ${dmgLabel}`);
        atk = null;
      }
      last = rx.lastIndex;
    }
    frag.append(text.slice(last));
    return frag;
  }

  function bonusList(text, kind, monsterName) {
    const frag = document.createDocumentFragment();
    text.split(', ').forEach((part, i) => {
      if (i) frag.append(', ');
      const mm = part.match(/^(.*)\s([+-]\d+)$/);
      if (mm) frag.append(rollable(part, `1d20${mm[2]}`, `${mm[1]}${kind ? ' ' + kind : ''}`, monsterName));
      else frag.append(part);
    });
    return frag;
  }

  function statBlock(m) {
    const out = [];
    const rule = () => el('div', 'sb-rule');
    const prop = (label, value) => {
      const p = el('p', 'sb-prop');
      p.append(el('b', '', label + ' '), typeof value === 'string' ? document.createTextNode(value) : value);
      return p;
    };
    const section = (title, list) => {
      if (!list.length) return;
      if (title) out.push(el('h4', 'sb-section', title));
      for (const a of list) {
        const p = el('p', 'sb-entry');
        const name = el('b', '', a.n + '. ');
        p.append(name, richText(a.d, m.name, a.n.replace(/\s*\(.*\)$/, '')));
        out.push(p);
      }
    };

    out.push(el('h2', 'sb-name', m.name));
    out.push(el('p', 'sb-meta', `${m.size} ${m.type}, ${m.align}`));
    out.push(rule());
    out.push(prop('Armour Class', `${m.ac}${m.acNote ? ` (${m.acNote})` : ''}`));
    const hp = document.createDocumentFragment();
    if (m.hd) hp.append(`${m.hp} (`, rollable(m.hd, m.hd, 'Hit points', m.name), ')');
    else hp.append(String(m.hp));
    out.push(prop('Hit Points', hp));
    out.push(prop('Speed', m.speed));
    out.push(rule());
    const abil = el('div', 'sb-abil');
    ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'].forEach((a, i) => {
      const score = m.abil[i];
      const mod = abilMod(score);
      const cell = el('div');
      cell.append(el('b', '', a), rollable(`${score} (${signed(mod)})`, `1d20${signed(mod)}`, `${a} check`, m.name));
      abil.append(cell);
    });
    out.push(abil, rule());
    if (m.saves) out.push(prop('Saving Throws', bonusList(m.saves, 'save', m.name)));
    if (m.skills) out.push(prop('Skills', bonusList(m.skills, '', m.name)));
    if (m.vuln) out.push(prop('Damage Vulnerabilities', m.vuln));
    if (m.resist) out.push(prop('Damage Resistances', m.resist));
    if (m.immune) out.push(prop('Damage Immunities', m.immune));
    if (m.condImmune) out.push(prop('Condition Immunities', m.condImmune));
    if (m.senses) out.push(prop('Senses', m.senses));
    out.push(prop('Languages', m.languages));
    // A summoned creature or a druid's form has no challenge rating, and its summoner's proficiency bonus.
    if (m.scale) out.push(prop('Challenge', m.scale.form ? '— (the druid)' : '— (summoned)'));
    else out.push(prop('Challenge', `${m.cr} (${m.xp.toLocaleString()} XP)`));
    if (m.pb) out.push(prop('Proficiency Bonus', signed(m.pb)));
    out.push(rule());
    section('', m.traits);
    section('Actions', m.actions);
    section('Reactions', m.reactions);
    section('Legendary Actions', m.legendary);
    return out;
  }

  function rollHitDice(hd, fallback) {
    const mm = String(hd).replace(/\s+/g, '').match(/^(\d+)d(\d+)([+-]\d+)?$/);
    if (!mm) return fallback;
    const rnd = new Uint32Array(Number(mm[1]));
    crypto.getRandomValues(rnd);
    const total = Array.from(rnd, r => (r % Number(mm[2])) + 1).reduce((a, b) => a + b, 0) + Number(mm[3] || 0);
    return Math.max(1, total);
  }

  // Puts a stat block on the map near the middle of the screen: numbered when there's more than one of it.
  function placeMonster(m, { qty = 1, rollHp = false, hidden = true, init = false } = {}) {
    if (!m || !state) return;
    const size = SIZE_CELLS[m.size] || 1;
    const already = Object.values(state.tokens).filter(t => t.name === m.name || t.name.startsWith(m.name + ' ')).length;
    for (let i = 0; i < qty; i++) {
      const label = m.placeName || m.name; // "Fiendish Spirit (Devil, level 7, Zara's)"
      const name = qty > 1 || already ? `${label} ${already + i + 1}` : label;
      const maxHp = rollHp ? rollHitDice(m.hd, m.hp) : m.hp;
      const p = freeSpotNearCenter(size);
      send('token:add', {
        name, color: '#7b2a1f', size, x: p.x, y: p.y, hidden, owner: null,
        image: m.token || tokenMap[m.id] || null,
        hp: { cur: maxHp, max: maxHp }, ac: m.ac, monster: m.id, senses: m.senses || '',
        initiative: init, initMod: abilMod(m.abil[1]),
      });
    }
    toast(`${qty > 1 ? qty + ' × ' : ''}${m.name} placed on the map${hidden ? ', hidden from players' : ''}.`, true);
  }
  $('#sb-place').addEventListener('click', () => {
    if (!currentMonster || !state) return;
    placeMonster(currentMonster, {
      qty: clamp(Math.round(Number($('#sb-qty').value)) || 1, 1, 20),
      rollHp: $('#sb-hp').value === 'roll', hidden: $('#sb-hidden').checked, init: $('#sb-init').checked,
    });
    closeCodex(); // the Codex covers the spot they land on
  });

  // ---------- music ----------
  // The GM's playlist plays in everyone's browser at the same moment of the track.
  const musicAudio = new Audio();
  musicAudio.preload = 'auto';
  let musicMy = Number(local.get('musicVolume'));
  if (!Number.isFinite(musicMy) || local.get('musicVolume') === null) musicMy = 0.8;
  let musicMuted = local.get('musicMute') === '1';
  let musicBlocked = false; // the browser wants a click before it plays sound
  $('#music-my-volume').value = musicMy;
  $('#music-mute').checked = musicMuted;
  const musicNow = () => (state && state.music && state.music.current) || null;
  function musicPosition(cur) {
    return cur.offset + (cur.playing ? Math.max(0, (Date.now() + serverSkew - cur.startedAt) / 1000) : 0);
  }
  function syncMusic() {
    const cur = musicNow();
    const master = state && state.music ? state.music.volume : 0.6;
    musicAudio.volume = clamp(musicMuted ? 0 : master * musicMy, 0, 1);
    if (!cur) {
      if (!musicAudio.paused) musicAudio.pause();
      if (musicAudio.getAttribute('src')) { musicAudio.removeAttribute('src'); musicAudio.load(); }
      musicBlocked = false;
      return;
    }
    const url = new URL(cur.url, location.href).href;
    if (musicAudio.src !== url) musicAudio.src = cur.url;
    let pos = musicPosition(cur);
    const dur = musicAudio.duration;
    if (Number.isFinite(dur) && dur > 0 && pos >= dur) pos = state.music.repeat === 'one' ? pos % dur : dur - 0.05;
    if (Math.abs((musicAudio.currentTime || 0) - pos) > 1.5) { try { musicAudio.currentTime = pos; } catch { /* not loaded yet */ } }
    if (cur.playing) {
      if (musicAudio.paused) musicAudio.play().then(() => { musicBlocked = false; renderMusicButton(); }).catch(() => { musicBlocked = true; renderMusicButton(); });
    } else if (!musicAudio.paused) musicAudio.pause();
  }
  musicAudio.addEventListener('loadedmetadata', syncMusic);
  musicAudio.addEventListener('ended', () => {
    const cur = musicNow();
    if (cur && me && me.isGM) send('music:ended', { id: cur.id });
  });
  // Drift check: stay within a second or so of everyone else.
  setInterval(() => { if (musicNow() && musicNow().playing) syncMusic(); }, 5000);

  function renderMusicButton() {
    const cur = musicNow();
    const btn = $('#music-btn');
    btn.classList.toggle('playing', !!(cur && cur.playing && !musicBlocked && !musicMuted));
    btn.classList.toggle('blocked', !!(cur && cur.playing && musicBlocked));
    btn.textContent = musicMuted ? '♪̸' : '♪';
    btn.title = musicBlocked ? 'Music is playing: click to hear it' : cur ? `Music: ${cur.name}` : 'Music volume';
    $('#music-pop-now').textContent = cur ? `${cur.playing ? 'Playing' : 'Paused'}: ${cur.name}` : 'No music playing.';
  }
  $('#music-btn').addEventListener('click', e => {
    e.stopPropagation();
    if (musicBlocked) { musicBlocked = false; syncMusic(); }
    const pop = $('#music-pop');
    pop.hidden = !pop.hidden;
    $('#music-btn').setAttribute('aria-expanded', String(!pop.hidden));
  });
  document.addEventListener('click', e => { if (!e.target.closest('#music-ctl')) { $('#music-pop').hidden = true; $('#music-btn').setAttribute('aria-expanded', 'false'); } });
  $('#music-my-volume').addEventListener('input', e => { musicMy = Number(e.target.value); local.set('musicVolume', String(musicMy)); syncMusic(); });
  $('#music-mute').addEventListener('change', e => { musicMuted = e.target.checked; local.set('musicMute', musicMuted ? '1' : '0'); syncMusic(); renderMusicButton(); });

  function renderMusic() {
    if (!state || !state.music) return;
    syncMusic();
    renderMusicButton();
    if (!me || !me.isGM) return;
    const mu = state.music;
    const cur = mu.current;
    setField('#music-repeat', mu.repeat || 'all');
    setField('#music-volume', mu.volume);
    const now = $('#music-now');
    if (cur) {
      const name = el('b', '', cur.name);
      const toggle = el('button', 'tile small', cur.playing ? 'Pause' : 'Play');
      toggle.type = 'button';
      toggle.addEventListener('click', () => send(cur.playing ? 'music:pause' : 'music:resume'));
      const stop = el('button', 'tile small', 'Stop');
      stop.type = 'button';
      stop.addEventListener('click', () => send('music:stop'));
      now.replaceChildren(el('span', 'hint', cur.playing ? 'Playing ' : 'Paused '), name, toggle, stop);
    } else now.replaceChildren(el('span', 'hint', mu.tracks.length ? 'Nothing playing. Press ▶ on a track.' : 'No music yet.'));
    $('#music-list').replaceChildren(...mu.tracks.map((t, i) => {
      const li = el('li', 'music-row' + (cur && cur.id === t.id ? ' current' : ''));
      const play = el('button', 'icon-btn', '▶');
      play.type = 'button';
      play.title = `Play ${t.name} for everyone`;
      play.addEventListener('click', () => send('music:play', { id: t.id }));
      const name = nameEdit('track:' + t.id, 'music-name', t.name, t.name, v => send('music:rename', { id: t.id, name: v }), 'Click to rename');
      const up = el('button', 'icon-btn', '▲');
      up.type = 'button';
      up.title = 'Move up';
      up.disabled = i === 0;
      up.addEventListener('click', () => send('music:move', { id: t.id, dir: -1 }));
      const down = el('button', 'icon-btn', '▼');
      down.type = 'button';
      down.title = 'Move down';
      down.disabled = i === mu.tracks.length - 1;
      down.addEventListener('click', () => send('music:move', { id: t.id, dir: 1 }));
      const rm = el('button', 'icon-btn', '✕');
      rm.type = 'button';
      rm.title = 'Remove from the playlist';
      rm.addEventListener('click', () => askConfirm(`Remove "${t.name}" from the playlist?`, 'Remove').then(ok => { if (ok) send('music:remove', { id: t.id }); }));
      li.append(play, name, up, down, rm);
      return li;
    }));
  }
  $('#music-repeat').addEventListener('change', e => send('music:settings', { repeat: e.target.value }));
  $('#music-volume').addEventListener('change', e => send('music:settings', { volume: Number(e.target.value) }));
  const AUDIO_EXT = { mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', weba: 'audio/webm' };
  $('#music-file').addEventListener('change', async e => {
    const files = [...e.target.files];
    e.target.value = '';
    for (const file of files) {
      const ext = (file.name.match(/\.([a-z0-9]+)$/i) || [])[1] || '';
      const type = /^audio\//.test(file.type) ? file.type : AUDIO_EXT[ext.toLowerCase()];
      if (!type) { toast(`${file.name} isn't a music file I can play.`); continue; }
      if (file.size > 80 * 1024 * 1024) { toast(`${file.name} is too large (max 80 MB).`); continue; }
      toast(`Uploading ${file.name}…`, true);
      try {
        const res = await fetch('/upload', { method: 'POST', headers: { 'Content-Type': type, 'X-Upload-Token': uploadToken || '' }, body: file });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || 'Upload failed.');
        send('music:add', { name: file.name.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ').trim(), url: body.url });
      } catch (err) { toast(err.message); }
    }
  });

  // ---------- dice sound ----------
  // A clatter made on the fly (no sound files): each die lands, then bounces a few times, quieter each time.
  const diceSound = (() => {
    const toggle = $('#dice-sound');
    if (local.get('diceSound') === '0') toggle.checked = false;
    toggle.addEventListener('change', () => local.set('diceSound', toggle.checked ? '1' : '0'));
    let ctx = null;
    let noise = null;
    const audio = () => {
      if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        ctx = new AC();
        noise = ctx.createBuffer(1, Math.round(ctx.sampleRate * 0.05), ctx.sampleRate);
        const d = noise.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 3);
      }
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      return ctx;
    };
    // Browsers only allow sound after the person has clicked something on the page.
    window.addEventListener('pointerdown', () => { if (toggle.checked) audio(); }, { once: true });
    function clack(t, vol, pitch) {
      const src = ctx.createBufferSource();
      src.buffer = noise;
      src.playbackRate.value = 0.8 + Math.random() * 0.5;
      const band = ctx.createBiquadFilter();
      band.type = 'bandpass';
      band.frequency.value = pitch;
      band.Q.value = 2.5 + Math.random() * 3;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(vol, t);
      gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.07);
      src.connect(band).connect(gain).connect(ctx.destination);
      src.start(t);
      src.stop(t + 0.08);
    }
    function rattle(dice, short) {
      if (!toggle.checked || document.hidden) return;
      const c = audio();
      if (!c || c.state !== 'running') return;
      const n = Math.max(1, Math.min(dice || 1, 8));
      const t0 = c.currentTime + 0.05;
      for (let i = 0; i < n; i++) {
        let t = t0 + (short ? 0 : 0.18) + Math.random() * 0.15;
        let vol = (0.55 + Math.random() * 0.25) / Math.sqrt(n);
        let gap = 0.14 + Math.random() * 0.08;
        const pitch = 1700 + Math.random() * 2200;
        for (let b = 0; b < (short ? 2 : 6); b++) {
          clack(t, vol, pitch * (1 + (Math.random() - 0.5) * 0.25));
          t += gap;
          gap *= 0.62;
          vol *= 0.55;
        }
      }
    }
    return { rattle };
  })();

  // ---------- 3D dice ----------
  // Real dice tumble across the map in the roller's colour and land on the result the server rolled.
  const dice3d = (() => {
    const layer = $('#dice-layer');
    const toggle = $('#dice-3d');
    if (local.get('dice3d') === '0') toggle.checked = false;
    const SIDES = [4, 6, 8, 10, 12, 20, 100];
    let box = null;
    let loading = null;
    let queue = Promise.resolve();
    let current = '';
    let fadeTimer = null;
    let clearTimer = null;

    function colorset(color) {
      const c = /^#[0-9a-f]{6}$/i.test(color) ? color : '#7b2a1f';
      const [r, g, b] = [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
      const light = 0.299 * r + 0.587 * g + 0.114 * b > 150;
      return { name: 'table-' + c.slice(1), foreground: light ? '#2B2117' : '#F5E9D3', background: c, outline: light ? '#F5E9D3' : '#2B2117', texture: 'none', material: 'wood' };
    }

    function load() {
      if (loading) return loading;
      loading = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = '/vendor/dice-box/dice-box-threejs.umd.js';
        s.onload = resolve;
        s.onerror = () => reject(new Error('script failed'));
        document.head.append(s);
      }).then(async () => {
        const Lib = window['dice-box-threejs'];
        const DiceBox = Lib && (Lib.default || Lib);
        box = new DiceBox('#dice-layer', {
          assetPath: '/vendor/dice-box/', sounds: false, shadows: true,
          theme_material: 'wood', theme_customColorset: colorset('#7b2a1f'),
          baseScale: 125, strength: 1.4, light_intensity: 0.9, // big enough to read across the table
        });
        await box.initialize();
        current = 'table-7b2a1f';
      }).catch(err => {
        console.warn('3D dice unavailable:', err);
        box = null;
        toggle.checked = false;
        toggle.disabled = true;
        toggle.parentElement.title = "3D dice can't run in this browser";
      });
      return loading;
    }

    // "1d20+5" with dice [17] → "1d20@17". d100 is a tens die plus a ones die.
    function notation(e) {
      const groups = new Map();
      const push = (sides, v) => { if (!groups.has(sides)) groups.set(sides, []); groups.get(sides).push(v); };
      let count = 0;
      for (const p of e.pieces || []) {
        if (!p.rolls) continue;
        const mm = String(p.text).match(/d(\d+|%)/i);
        if (!mm) return null;
        const sides = mm[1] === '%' ? 100 : Number(mm[1]);
        if (!SIDES.includes(sides)) return null;
        for (const r of p.rolls) {
          if (sides === 100) {
            const tens = Math.floor((r.r % 100) / 10) * 10;
            push(100, tens === 0 ? 100 : tens);
            push(10, r.r % 10 === 0 ? 10 : r.r % 10);
          } else push(sides, r.r);
          count++;
        }
      }
      if (!count || count > 24) return null;
      const parts = [];
      const values = [];
      for (const [s, v] of groups) { parts.push(`${v.length}d${s}`); values.push(...v); }
      return parts.join('+') + '@' + values.join(',');
    }

    // After landing, the dice rest on the table for a while; "Toss again" throws them once more just for fun.
    const REST_MS = 9000;
    const toss = el('div', 'dice-toss');
    toss.hidden = true;
    const tossBtn = el('button', 'plaque small', 'Toss them again');
    tossBtn.type = 'button';
    tossBtn.title = 'Just for fun: the result in the chat stays as it was rolled';
    const tossClear = el('button', 'win-btn', '×');
    tossClear.type = 'button';
    tossClear.title = 'Clear the dice off the table';
    tossClear.setAttribute('aria-label', tossClear.title);
    toss.append(tossBtn, tossClear);
    layer.after(toss);
    toss.addEventListener('pointerdown', e => e.stopPropagation());
    let lastLocal = null; // { note, count } of the dice on the table, without their forced results
    tossBtn.addEventListener('click', () => {
      if (!box || !lastLocal) return;
      clearTimeout(fadeTimer);
      clearTimeout(clearTimer);
      layer.classList.add('active');
      diceSound.rattle(lastLocal.count);
      Promise.race([box.roll(lastLocal.note), new Promise(r => setTimeout(r, 6000))]).catch(() => {})
        .then(() => { fadeTimer = setTimeout(fadeOut, REST_MS); });
    });
    tossClear.addEventListener('click', fadeOut);

    function fadeOut() {
      layer.classList.remove('active');
      toss.hidden = true;
      clearTimeout(fadeTimer);
      clearTimeout(clearTimer);
      clearTimer = setTimeout(() => { if (box && !layer.classList.contains('active')) { try { box.clearDice(); } catch { /* already clear */ } } }, 700);
    }

    // Rolls waiting for the 3D dice. A flood of rolls doesn't pile up: the chat still shows every
    // result, but at most two wait their turn on the table.
    // show() resolves when the dice have landed (at once when there are no 3D dice), so the chat can wait.
    let pending = 0;
    function show(entry) {
      if (!entry || entry.type !== 'roll') return Promise.resolve();
      const note = toggle.checked ? notation(entry) : null;
      const count = (entry.pieces || []).reduce((n, p) => n + (p.rolls ? p.rolls.length : 0), 0);
      if (!note || pending >= 2) { if (count) diceSound.rattle(Math.min(count, 3), true); return Promise.resolve(); }
      pending++;
      queue = queue.then(async () => {
        try {
          await load();
          if (!box || !toggle.checked) return;
          clearTimeout(fadeTimer);
          clearTimeout(clearTimer);
          const cs = colorset(entry.color);
          if (cs.name !== current) {
            try { await box.updateConfig({ theme_customColorset: cs }); current = cs.name; } catch { /* keep old colours */ }
          }
          layer.classList.add('active');
          toss.hidden = true;
          diceSound.rattle(count);
          try {
            await Promise.race([box.roll(note), new Promise(r => setTimeout(r, 6000))]);
          } catch (err) { console.warn('dice roll', err); }
          lastLocal = { note: note.split('@')[0], count };
          toss.hidden = false;
          fadeTimer = setTimeout(fadeOut, pending > 1 ? 1200 : REST_MS);
        } finally { pending--; }
      });
      return queue;
    }

    toggle.addEventListener('change', () => {
      local.set('dice3d', toggle.checked ? '1' : '0');
      if (toggle.checked) load(); else fadeOut();
    });
    if (toggle.checked) setTimeout(load, 1500); // warm up after the table has loaded
    return { show, on: () => toggle.checked && !toggle.disabled };
  })();

  // ---------- tabs & toast ----------
  // The rail on the right edge picks what the side panel shows. The Codex is too big for it and opens over the map.
  function markRail(name) {
    document.querySelectorAll('#tabs button').forEach(b => {
      if (b.dataset.tab === 'bestiary') return;
      b.classList.toggle('active', b.dataset.tab === name);
      b.setAttribute('aria-selected', String(b.dataset.tab === name));
      if (b.dataset.tab === name) b.classList.remove('notify');
    });
  }
  function showTab(name) {
    if (name === 'map') name = 'scene';
    if (name === 'bestiary') { openCodex(); return; }
    markRail(name);
    document.querySelectorAll('#panel > .tab').forEach(t => t.classList.toggle('active', t.id === 'tab-' + name));
    local.set('tab', name);
  }
  $('#tabs').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    const name = b.dataset.tab;
    if (name === 'bestiary') { toggleCodex(); return; }
    const off = document.body.classList.contains('sidebar-off');
    const sheetUp = document.body.classList.contains('sheet-in-panel');
    // Clicking the tab that's already open folds the panel away; any tab brings it back.
    if (!off && !sheetUp && b.classList.contains('active')) { setSidebar(false); return; }
    if (sheetUp) closeSheet();
    showTab(name);
    if (off) setSidebar(true);
  });

  const codexWin = $('#codex-win');
  function openCodex() {
    if (!me || !me.isGM) return;
    renderBestiaryList();
    codexWin.hidden = false;
    codexWin.style.zIndex = ++winZ;
    $('#tabs [data-tab=bestiary]').classList.add('active');
  }
  function closeCodex() {
    codexWin.hidden = true;
    $('#tabs [data-tab=bestiary]').classList.remove('active');
  }
  function toggleCodex() { if (codexWin.hidden) openCodex(); else closeCodex(); }
  codexWin.querySelector('.win-close').addEventListener('click', closeCodex);
  codexWin.addEventListener('pointerdown', () => { codexWin.style.zIndex = ++winZ; });

  let toastTimer = null;
  function toast(text, info) {
    const t = $('#toast');
    t.textContent = text;
    t.classList.toggle('info', !!info);
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 3500);
  }

  // ---------- start ----------
  const savedTab = local.get('tab');
  if (['init', 'party', 'tokens', 'scene', 'campaign', 'map'].includes(savedTab)) showTab(savedTab);
  applyView();
  if (local.get('name')) connect();
  else openJoin();
})();
