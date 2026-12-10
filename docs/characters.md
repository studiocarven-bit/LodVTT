# Characters

D&D Beyond import, quick play, rests, spells, level-ups.

[← Back to the README](../README.md)

## Party: characters from D&D Beyond (GM)
- In the **Party** tab, paste a D&D Beyond character link, choose who plays it, and press Import. The character must be public: in D&D Beyond open the character, then Manage → Character Settings → Character Privacy → Public.
- The table builds a sheet from it: abilities, saves, skills, AC, HP, speed, initiative, attacks, spell slots, every spell and feature (including content from books you own on D&D Beyond), proficiencies and inventory. It also places a token with the character's portrait, controlled by that player.
- Everything with a number rolls when you click it. Spell and feature text has clickable dice too.
- Spell slots are diamonds: click to spend, click again to recover. HP lives on the token, so damage taken at the table shows on the sheet.
- After a level-up, press **Refresh from D&D Beyond**. Damage taken at the table is kept.
- If D&D Beyond won't connect, use "Paste the data instead" under the import box.
- D&D Beyond does the rules. The table re-reads its choices, so an unusual build may show an AC or bonus that's a little off. Fix AC and HP on the token card if needed.
- The import reads an unofficial D&D Beyond address that their own character pages use. It may change or stop working someday. If it does, the paste fallback still works.

## Quick play: summary, quick actions and the hotbar
- The top of every character sheet stays pinned while you scroll. It shows HP with a bar, AC, initiative, speed, conditions, limited uses (Rage, Second Wind, wand charges…) and spell slots.
- **One list of quick actions:** the ten slots of the **hotbar** along the bottom of the map. The pinned summary shows the same ones, in the same order, and the GM's strip too.
- Star ☆ any skill, save, ability check, initiative, attack, spell or limited use to put it in the next empty slot; a filled star means it's on the hotbar, and clicking it again takes it off. When all ten are full, clear one first.
- **Players' hotbar:** ten numbered slots (1–9 and 0) above your portrait, HP and AC.
  - Press a number key to use that slot: it rolls the check, save or attack hit, or spends one use of Rage, Lucky and the like. Damage buttons sit under the attack.
  - Drag any skill, save, check, attack, spell or limited use from your sheet onto a slot. Drag slots onto each other to swap them, drag one off the bar or press its × to clear it.
  - A new hero's bar starts with initiative and their first two attacks.
  - Spell-slot diamonds and your other limited uses sit at the right of the bar. Click one to spend it, click a spent one to get it back.
- **GM's hotbar:** it shows the hero whose token you've selected, with that hero's quick actions. Number keys keep their map shortcuts for you (0 resets the zoom).
- Click the portrait to open the sheet. ▾ hides the quick actions and slots.
- **Limited uses:** SRD classes get theirs automatically (Rage, Bardic Inspiration, Channel Divinity, Wild Shape, Second Wind, Action Surge, Ki, Lay on Hands, Sorcery Points…). D&D Beyond heroes bring their features and item charges. Add your own on the Features tab. Short and long rests restore the right ones.
- The summary's spell-slot chips can be spent too: click one to use a slot, Shift-click to get one back.

## Rests and hit dice
- Every hero has **hit dice**, one per class level (d10 for a fighter, d6 for a wizard…), shown in the pinned summary as *Hit dice 3/5 d8*.
- **Short rest** (Character page) opens a window: **Spend one** rolls a hit die plus Constitution and heals that much, one at a time. *Finish the short rest* brings back short-rest features and pact slots.
- **Long rest** says what comes back before you take it: full hit points, every spell slot, rest features, half your hit dice (at least one), one level of exhaustion less, and no death saves.
- **The party rests (GM, Party tab):** *Short rest…* and *Long rest…* rest every ticked hero at once. On a short rest, each player who is hurt and has hit dice left gets the hit-dice window on their own screen (heroes whose player isn't here are asked on yours).
- Spells, features and the pack have search boxes and filters (prepared, concentration, ritual, equipped).

## The spellbook (Spells tab)
- The spells are listed in a table for each level, with that level's slot diamonds in its heading. The coloured edge is the school (red evocation, blue abjuration, violet illusion…). Each row has:
  - **Cast**: spends a slot. When more than one slot level fits, a short list lets you pick (the lowest first; a higher one upcasts, and damage like Fireball's grows to match). Everyone sees a card in the chat, *Mira casts Fireball at 4th level · DEX save DC 15*, with its damage or healing roll for the caster;
  - the spell's name, with C for concentration and R for ritual;
  - casting time and range;
  - **Hit / DC**: click it to roll the attack;
  - **Effect**: the damage dice to roll;
  - duration and components, and a ☆ to put it on the hotbar.
- The chips at the top filter the table by level, prepared, concentration or ritual.
- **Placing a spell's area:**
  - An area spell (a cone, cube, line or circle) shows a small pill such as **◁ 15 ft**. Click it to put the area on the map under your pointer.
  - Rolling an area spell's damage, or casting it, also puts its area on the map.
  - **Place a template** opens the template tool for any shape.
- Click a row to open the spell as a page of the book: its stats, roll buttons and full text. From there you can **Prepare / Unprepare**, **Swap for another** (retraining, or a level-up swap), **Edit** a homebrew spell, or **Remove** it. A D&D Beyond spell is **hidden** instead, and *Edit sheet* lists hidden ones to bring back.
- **Learn spells** opens a picker of all 319 SRD spells, filtered to your class and the levels you can cast (untick *Only … spells* for Magical Secrets and the like). Spells you already know are left out. *Write your own spell instead* covers anything else.
- Prepared casters get a reminder of how many spells they can prepare each day (Cleric and Druid: level + WIS, Paladin: half level + CHA, Wizard: level + INT from the spellbook).
- Drag a spell's row onto your hotbar like anything else.

## Features tab
- Features are cards grouped by class (with the subclass in the heading, in the order you gained them), then Feats, Species and Background. Each shows its source, the first lines of its text, and its uses if it has any. Click one for the full text, with Edit, Remove or Hide.

## Leveling up (Level up on the sheet)
A step-by-step window that follows the 2014 rules:
1. **Class:** another level in a class you have, a new class (with the multiclassing rule: 13 in the key abilities, shown as a warning your GM can overrule), or a homebrew class (name, hit die, kind of spellcasting).
2. **Hit points:** take the average or roll the hit die (rolled in the chat), plus CON.
3. **Subclass:** when it's time (Cleric, Sorcerer and Warlock at 1; Druid and Wizard at 2; everyone else at 3), pick the SRD one, whose features are filled in, or type another from your own book.
4. **What you gain:** the class and subclass features for the new level, each readable in full. *Add a feature from your book* adds anything the SRD doesn't have.
   - **Choices** appear as cards to pick from:
     - **Fighting Style** (Fighter, Paladin, Ranger, and the Champion's second one at 10)
     - **Metamagic** (Sorcerer: 2 at level 3, one more at 10 and 17)
     - **Pact Boon** (Warlock)
     - **Dragon Ancestor** (Draconic Sorcerer)
     - **Hunter's Prey**, **Defensive Tactics**, **Multiattack** and **Superior Hunter's Defense** (Hunter ranger)
     - **Favored Enemy** and **Natural Explorer** (Ranger)
     - **Expertise** (Rogue, Bard): only skills you're already proficient in, plus Thieves' Tools for rogues. The chosen skills get double proficiency on the sheet.
   - Each pick becomes its own feature card, for example *Fighting Style: Defense*.
   - **Eldritch Invocations** (Warlock) get their own step: as many new ones as the warlock table gives at that level (2 at level 2, more at 5, 7, 9, 12, 15 and 18). Ones you can't take yet are greyed out with the reason: the warlock level, the eldritch blast cantrip, or a Pact Boon. You can still take one with your GM's blessing.
   - **Swapping an invocation:** each time a warlock levels up, *Swap an invocation* lets them replace one invocation they know with another they qualify for. Undoing the level-up brings the old one back.
   - The window reminds you if a choice is left unfinished. Undoing the level-up undoes the choices too, Expertise included.
- **Creating and building a hero:** Party → *Create a hero here* only asks for a name, a portrait and who plays it. The hero starts at **level 0**. Its player (or you) opens the sheet and presses **Build character**. That opens the builder, a window you can move, with these steps:
  - class, species and background;
  - ability scores, in one of three ways:
    - the **standard array**: dropdowns where each of 15, 14, 13, 12, 10 and 8 can only be given once;
    - **point buy**: 27 points, 8 to 15;
    - typed in.
  - The scores show your background's increases on top.
  - skills, tools and starting gear;
  - the first cantrips and spells.
  - *Finish level 1* makes it a level 1 hero. A wizard's spellbook gets six spells, and the first four are prepared.
- **Backgrounds from older books** (2024 rules): type any background that isn't a 2024 one, such as *Haunted One* or *Far Traveler*.
  - The builder lets you raise one score by 2 and another by 1, or three scores by 1, on any abilities. None can go above 20.
  - You also choose an Origin feat. Its spells, or Skilled's three skills, are picked there too.
- **Level-1 choices when creating a hero** (in the builder): after you pick the class, the form asks for its level-1 choices, such as a Fighter's Fighting Style, a Rogue's Expertise, or a Ranger's Favored Enemy and Natural Explorer. Clerics, Sorcerers and Warlocks also pick their subclass there (the SRD one, or type one from your book), which brings that subclass's level-1 choices, such as the Draconic sorcerer's Dragon Ancestor.
- **Choosing later:** a feature card that still needs its choice is outlined in gold and says *Make your choice ▸*. That covers heroes made before this existed, and choices skipped while leveling. Open it, pick, and press *Save my choice*. A warlock with room for more invocations sees *Choose N invocations ▸* on their Eldritch Invocations card.
5. **Ability Score Improvement** (levels 4, 8, 12, 16 and 19; Fighters also 6 and 14, Rogues also 10): +2 to one score or +1 to two (never above 20), **or a feat**. Feats come from the SRD (Grappler), your library, or typed in from your book, with an optional +1 for "half feats". Raising CON adds the extra hit points for every earlier level too.
6. **Spells:** exactly what the class gets. New cantrips and new spells known for Bards, Rangers, Sorcerers and Warlocks, two spells for a Wizard's spellbook (six when you first become a wizard), and Clerics, Druids and Paladins are reminded they prepare from the whole list. Bards, Rangers, Sorcerers and Warlocks can also **swap one spell** they know. The pickers only offer spells of a level you can cast.
- The chat announces what the hero gained.
- **Changing your mind:** *Undo the last level-up* (at the bottom of the window) takes back that level's hit points, ability scores, feat, features and spells (and returns a swapped-out spell), so you can level up again differently. It goes back up to 20 level-ups. Spells and features can also be swapped, edited or removed any time from their pages.
- **Books you own:** spells and feats you import into Codex → Library appear in the pickers for you. Tick *Players can pick these spells and feats when they level up* (Codex → Library) to let players choose them too, like reading your book at the table. Only spells and feats are shared, never monsters, rules or notes, and unticking it takes them away again.
