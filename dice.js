'use strict';
// Dice roller. Supports expressions like:
//   d20, 1d20+5, 2d6+1d4+3, 2d20kh1 (advantage), 2d20kl1 (disadvantage),
//   4d6kh3 (stat roll), 4d6dl1, d% / 1d100, 8d6-2
// Rolling happens on the server so nobody can fake a result.

const crypto = require('crypto');

const TERM = /^(\d*)d(\d+|%)(?:(kh|kl|dh|dl)(\d+))?$/;
const MAX_DICE = 50; // a 9th-level meteor swarm is 40d6; anything bigger is a typo or a prank

function rollDie(sides) {
  return crypto.randomInt(1, sides + 1);
}

function keepMask(rolls, mode, k) {
  // indexes ordered from highest to lowest roll
  const order = rolls.map((_, i) => i).sort((a, b) => rolls[b] - rolls[a]);
  const n = rolls.length;
  let keep;
  if (mode === 'kh') keep = order.slice(0, k);
  else if (mode === 'kl') keep = order.slice(Math.max(0, n - k));
  else if (mode === 'dh') keep = order.slice(k);
  else keep = order.slice(0, Math.max(0, n - k)); // dl
  const set = new Set(keep);
  return rolls.map((_, i) => set.has(i));
}

function roll(input) {
  const expr = String(input == null ? '' : input).replace(/\s+/g, '').toLowerCase();
  if (!expr) throw new Error('Type a dice roll, like 1d20+5.');
  if (expr.length > 100) throw new Error('That roll is too long.');

  const parts = expr.match(/[+-]?[^+-]+/g);
  if (!parts || parts.join('') !== expr) throw new Error(`Couldn't read "${input}". Try something like 2d6+3.`);

  let total = 0;
  let diceCount = 0;
  const pieces = [];
  const keptD20s = [];

  for (const part of parts) {
    const sign = part[0] === '-' ? -1 : 1;
    const body = part.replace(/^[+-]/, '');

    if (/^\d+$/.test(body)) {
      const n = Number(body);
      if (n > 10000) throw new Error('That number is too big.');
      total += sign * n;
      pieces.push({ sign, text: body });
      continue;
    }

    const m = body.match(TERM);
    if (!m) throw new Error(`Couldn't read "${body}". Try something like 2d6+3.`);
    const count = m[1] === '' ? 1 : Number(m[1]);
    const sides = m[2] === '%' ? 100 : Number(m[2]);
    if (count < 1) throw new Error('You need to roll at least one die.');
    if (sides < 2 || sides > 1000) throw new Error('Dice need between 2 and 1000 sides.');
    diceCount += count;
    if (diceCount > MAX_DICE) throw new Error(`That's more than ${MAX_DICE} dice.`);

    const rolls = Array.from({ length: count }, () => rollDie(sides));
    const kept = m[3] ? keepMask(rolls, m[3], Number(m[4])) : rolls.map(() => true);
    const sum = rolls.reduce((s, r, i) => s + (kept[i] ? r : 0), 0);
    total += sign * sum;

    pieces.push({
      sign,
      text: body,
      rolls: rolls.map((r, i) => ({ r, kept: kept[i], max: r === sides, min: r === 1 })),
    });
    if (sides === 20) rolls.forEach((r, i) => { if (kept[i]) keptD20s.push(r); });
  }

  // Only call out a natural 20/1 when exactly one d20 counts (a normal check, attack or save).
  let crit = null;
  if (keptD20s.length === 1) crit = keptD20s[0] === 20 ? 'nat20' : keptD20s[0] === 1 ? 'nat1' : null;

  return { expr, total, pieces, crit };
}

module.exports = { roll };
