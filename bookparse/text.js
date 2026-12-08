'use strict';
// Reading a PDF's text on this PC (with pdftotext, which comes with Git for Windows) and tidying it:
// page furniture removed, and the spacing and letter mistakes of scanned books repaired from a word list.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

function findPdftotext() {
  const tries = [
    process.env.PDFTOTEXT,
    'C:\\Program Files\\Git\\mingw64\\bin\\pdftotext.exe',
    'C:\\Program Files (x86)\\Git\\mingw64\\bin\\pdftotext.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Git', 'mingw64', 'bin', 'pdftotext.exe'),
  ].filter(Boolean);
  for (const p of tries) if (fs.existsSync(p)) return p;
  return 'pdftotext'; // on the PATH, if anywhere
}

// The whole book as text, pages separated by \f. The PDF is copied to a plain temporary name first:
// pdftotext can't open paths with some characters (an apostrophe in "Player's Handbook").
// layout: keep the page's columns where they print (for reading tables).
function pdfText(file, layout = false) {
  return new Promise((resolve, reject) => {
    const tmp = path.join(os.tmpdir(), `table-book-${process.pid}-${Date.now()}.pdf`);
    try { fs.copyFileSync(file, tmp); } catch (e) { reject(e); return; }
    execFile(findPdftotext(), ['-enc', 'UTF-8', ...(layout ? ['-layout'] : []), tmp, '-'], { maxBuffer: 256 * 1024 * 1024, windowsHide: true }, (err, out) => {
      fs.rm(tmp, { force: true }, () => {});
      if (err) reject(new Error(err.code === 'ENOENT' ? 'pdftotext was not found (it comes with Git for Windows).' : err.message));
      else resolve(String(out));
    });
  });
}

// Typographic characters to plain ones, so every book reads the same.
function normalize(s) {
  return s
    .replace(/[\u2018\u2019\u02bc]/g, "'").replace(/[\u201c\u201d]/g, '"')
    .replace(/\u2014/g, '--').replace(/\u2013/g, '-').replace(/\u2212/g, '-')
    .replace(/[\u00ad\u2060]/g, '').replace(/(\d)- (\d)/g, '$1-$2').replace(/\ufb01/g, 'fi').replace(/\ufb02/g, 'fl')
    .replace(/[\u2022\ufffd\u25cf]/g, '-').replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ');
}

// Words known to be real (taken from the clean books), used to repair a scan.
function wordSet(...texts) {
  const set = new Set(['a', 'i', 'an', 'as', 'at', 'be', 'by', 'do', 'if', 'in', 'is', 'it', 'no', 'of', 'on', 'or', 'so', 'to', 'up', 'we', 'he', 'me', 'my', 'us']);
  for (const t of texts) for (const w of String(t).toLowerCase().match(/[a-z][a-z']*/g) || []) if (w.length > 1) set.add(w.replace(/'s$/, '').replace(/'$/, '')), set.add(w);
  return set;
}

// Repairs one line of a scanned book: "Dexte rity" -> "Dexterity", "Coblin" -> "Goblin", "ld6" -> "1d6".
function repairLine(line, dict) {
  if (!dict) return line;
  let s = line
    .replace(/\b[lI](d(?:4|6|8|10|12|20|100))\b/g, '1$1')
    .replace(/\b(\d+)\s?[lI](d\d)/g, '$11$2')
    .replace(/(\d)\s+d(\d)/g, '$1d$2')
    .replace(/\bS(d(?:4|6|8|10|12)\b)/g, '5$1').replace(/\b[lI]O(d\d)/g, '10$1').replace(/\b[lI](\d)/g, '1$1')
    .replace(/\bup tol\b/g, 'up to 1').replace(/\b[lI]s\b/g, 'Is');
  const toks = s.split(' ');
  const core = t => t.replace(/^[("']+/, '').replace(/[.,;:!?)"']+$/, '');
  const known = t => { const c = core(t).toLowerCase(); return !c || dict.has(c) || /^\d/.test(c); };
  const letters = t => /^[("']?[A-Za-z']+[.,;:!?)"']*$/.test(t);
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    let done = false;
    if (letters(toks[i])) {
      for (let k = Math.min(4, toks.length - i); k >= 2; k--) {
        const parts = toks.slice(i, i + k);
        // inner parts carry no punctuation (that would end a word)
        if (!parts.every((p, j) => letters(p) && (j === k - 1 || /[A-Za-z]$/.test(p)) && (j === 0 || /^[A-Za-z]/.test(p)))) continue;
        if (parts.every(known)) continue;
        const joined = parts.join('');
        if (!dict.has(core(joined).toLowerCase())) continue;
        out.push(joined);
        i += k - 1;
        done = true;
        break;
      }
    }
    if (done) continue;
    let t = toks[i];
    // A scanned capital G often reads as C ("Ciant", "Coblin").
    const c = core(t);
    if (/^[Cc][a-z]{2,}$/.test(c) && !dict.has(c.toLowerCase()) && dict.has('g' + c.slice(1).toLowerCase())) t = t.replace(c, (c[0] === 'C' ? 'G' : 'g') + c.slice(1));
    out.push(t);
  }
  return out.join(' ');
}

const SMALL = new Set(['of', 'the', 'and', 'a', 'an', 'to', 'in', 'on', 'or', 'for', 'with', 'from', 'at', 'by']);
// "PATH OF THE WILD HEART" -> "Path of the Wild Heart"
function titleCase(s) {
  return s.toLowerCase().split(' ').map((w, i) => (i > 0 && SMALL.has(w) ? w : w.replace(/(^|[-'(])([a-z])/g, (m, a, b) => a + b.toUpperCase()).replace(/'S\b/, "'s"))).join(' ');
}
const isUpper = s => /[A-Z]/.test(s) && s === s.toUpperCase();

// Lines that are page furniture, not the book's words.
const JUNK = [
  /^\d{1,3}$/, /^\d{1,3}\s+System Reference Document/i, /^System Reference Document 5\.2/i,
  /^CHAPT\s?ER\s*\d+\s*[I|]/i, /^ARTIST:/i, /^[^A-Za-z0-9]{1,4}$/, /^(?![A-Z][a-z]{2}$).{1,3}$/,
];
// The book's text as lines, page furniture gone, optionally repaired.
function bookLines(raw, dict) {
  const out = [];
  for (let line of normalize(raw).split(/\n|\f/)) {
    line = line.trim();
    if (!line) { out.push(''); continue; }
    // A small number alone is a table's level ("3", then the spells you get at level 3), not a page number:
    // kept as a marker that tables can read and running text skips.
    if (/^\d{1,2}$/.test(line) && Number(line) >= 1 && Number(line) <= 20) { out.push(`§${line}`); continue; }
    if (JUNK.some(r => r.test(line))) continue;
    out.push(dict ? repairLine(line, dict) : line);
  }
  return out;
}

// Paragraph lines back into text: a line that stops mid-sentence joins the next one.
function joinText(lines, dict) {
  const paras = [];
  let cur = '';
  for (const l of lines) {
    const t = l.trim();
    if (!t || /^§\d+$/.test(t)) continue;
    if (cur && !/[.:!?)"]$/.test(cur) && /^[a-z(0-9]/.test(t)) cur += (cur.endsWith('-') ? '- ' : ' ') + t;
    else { if (cur) paras.push(cur); cur = t; }
  }
  if (cur) paras.push(cur);
  // A word broken across two lines of a column ("Con- stitution"), joined only when that makes a real word.
  return paras.join('\n').replace(/([A-Za-z]+)- ([a-z]+)/g, (m, a, b) => (dict && dict.has((a + b).toLowerCase()) ? a + b : m)).trim();
}

module.exports = { pdfText, normalize, wordSet, repairLine, titleCase, isUpper, bookLines, joinText, findPdftotext };
