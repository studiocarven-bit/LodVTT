/* "Send to my table" bookmark. The table turns this file into a javascript: link (Codex → Import) with
   the TABLE placeholder below replaced by the table's address. Clicking it on a page you're reading (D&D Beyond or anywhere else)
   takes that page's text, or just the part you've selected, and opens your table's inbox with it.
   Nothing is sent anywhere else: the text travels in the address after "#", which never leaves your browser. */
(function () {
  var TABLE = '__TABLE__';
  var SKIP = 'script,style,noscript,svg,iframe,nav,header,footer,aside,form,button,input,select,textarea,img,video,[hidden],[aria-hidden="true"],' +
    '#toc,.yui-nav,.collapsible-block-folded,.collapsible-block-unfolded-link,.page-tags,#page-info,#page-options-container';
  /* Wiki pages keep fold-out blocks and inactive tabs hidden; they still hold content worth sending. */
  var SHOW = /collapsible-block-unfolded|collapsible-block-content|yui-content/;
  var JUNK = /comment|advert|breadcrumb|share|social|sidebar|related|rating|tooltip|popover|-tags|tags-|listing-header|site-bar|cookie/i;
  var BLOCK = /^(P|DIV|SECTION|ARTICLE|UL|OL|LI|TABLE|DL|DT|DD|BLOCKQUOTE|FIGURE|FIGCAPTION|PRE|CAPTION|HR)$/;
  var live = true;
  var done = [];
  var clean = function (s) { return String(s || '').replace(/\s+/g, ' ').trim(); };
  var cls = function (n) { return typeof n.className === 'string' ? n.className : ''; };
  function hidden(n) {
    if (!live || SHOW.test(cls(n)) || (n.parentElement && SHOW.test(cls(n.parentElement)))) return false;
    var cs = getComputedStyle(n);
    return cs.display === 'none' || cs.visibility === 'hidden';
  }
  function walk(node, out) {
    var kids = node.childNodes;
    for (var i = 0; i < kids.length; i++) {
      var n = kids[i];
      if (n.nodeType === 3) { out.push(n.nodeValue.replace(/\s+/g, ' ')); continue; }
      if (n.nodeType !== 1 || done.indexOf(n) >= 0) continue;
      if (n.matches(SKIP) || JUNK.test(cls(n)) || hidden(n)) continue;
      var tag = n.tagName;
      var next = n.nextElementSibling;
      /* "Casting Time" + "1 Action" side by side becomes "Casting Time: 1 Action". */
      if (/(^|[-_\s])label(\s|$)/i.test(cls(n)) && next && /(^|[-_\s])value(\s|$)/i.test(cls(next))) {
        out.push('\n' + clean(n.textContent).replace(/:$/, '') + ': ' + clean(next.textContent) + '\n');
        done.push(next);
        continue;
      }
      if (/^H[1-6]$/.test(tag)) {
        var h = clean(n.textContent);
        if (h) out.push('\n\n' + '######'.slice(0, Number(tag.charAt(1))) + ' ' + h + '\n\n');
        continue;
      }
      if (tag === 'BR') { out.push('\n'); continue; }
      if (tag === 'TD' || tag === 'TH') { walk(n, out); out.push(' | '); continue; }
      if (tag === 'TR') { out.push('\n'); walk(n, out); continue; }
      var block = BLOCK.test(tag);
      if (block) out.push('\n');
      if (tag === 'LI') out.push('• ');
      walk(n, out);
      if (block) out.push('\n');
      if (tag === 'P' || tag === 'TABLE') out.push('\n');
    }
  }

  var root;
  var sel = window.getSelection && getSelection();
  if (sel && !sel.isCollapsed && clean(sel.toString()).length > 20) {
    root = document.createElement('div');
    for (var r = 0; r < sel.rangeCount; r++) root.appendChild(sel.getRangeAt(r).cloneContents());
    live = false;
  } else {
    /* D&D Beyond book pages, D&D Beyond stat blocks, then anything else. */
    root = document.querySelector('.p-article-content') || document.querySelector('.mon-stat-block') || document.querySelector('#page-content') ||
      document.querySelector('main') || document.querySelector('#content') || document.querySelector('article') || document.body;
  }
  var out = [];
  /* The page's own title (an h1 or .page-title) heads the text when it sits outside what we send. */
  var titleEl = document.querySelector('#page-title, .page-title') || document.querySelector('main h1, #content h1') || document.querySelector('h1');
  if (live && titleEl && !root.contains(titleEl) && !root.querySelector('h1')) out.push('# ' + clean(titleEl.textContent) + '\n\n');
  walk(root, out);
  var text = out.join('')
    .replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/ \| *\n/g, '\n').replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n').trim();
  if (text.length < 20) { alert('Send to my table: there is no text on this page to send.'); return; }

  /* The book name, when the page shows one ("Xanathar's Guide to Everything, pg. 150"). */
  var source = '';
  var srcEls = document.querySelectorAll('[class*="source"]');
  for (var s = 0; s < srcEls.length && !source; s++) {
    var st = clean(srcEls[s].textContent);
    if (/,\s*pg\.?\s*\d/i.test(st) && st.length < 120) source = st.split(/,\s*pg\.?/i)[0].slice(0, 60);
  }
  /* Some pages write "Source: <book>" as their first line. */
  var srcLine = !source && text.match(/^Source\s*:\s*(.+)$/im);
  if (srcLine) source = clean(srcLine[1]).replace(/,?\s*(pg\.?|page|p\.)\s*\d+.*$/i, '').slice(0, 60);

  var payload = JSON.stringify({ v: 1, title: clean(document.title).split(/\s+[-|–]\s+/)[0].slice(0, 80), url: location.href, source: source, text: text });
  var link = TABLE + '/inbox.html#' + encodeURIComponent(payload);
  if (link.length > 1900000) { alert('Send to my table: this page is too big to send in one go. Select part of it, then click the bookmark again.'); return; }
  var w = window.open(link, '_blank');
  if (!w) alert('Send to my table: your browser blocked the window. Allow pop-ups for this site, then click the bookmark again.');
})();
