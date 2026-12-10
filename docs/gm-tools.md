# GM tools

Bestiary, permissions, items, importing books, the Codex.

[← Back to the README](../README.md)

## Bestiary (GM)
- All 334 SRD 5.1 monsters, searchable by name or type and filterable by challenge rating.
- Stat blocks are clickable: attack bonuses (2014's "+4 to hit" and 2024's "Attack Roll: +4"), damage dice, ability checks, saves, skills and hit dice all roll straight into the log, secretly by default (the stat block window's title bar shows **Secret** or **Open**: click it to switch). An attack knows its damage, so the chat offers *Roll damage* after it.
- *Place on map* drops one or more of the monster with HP (average or rolled), AC, the right size, hidden if you like, and optionally rolls their initiative too. Their card links back to the stat block.

## Who can do what
- The GM creates or imports every hero and chooses which player plays it. Players can't create heroes, import characters or place tokens.
- A player only ever receives their own hero's sheet. Other players' sheets and GM-controlled heroes are never sent to their browser.
- A player can move and edit only the tokens and sheets the GM assigned to them. Only the GM removes tokens or heroes.
- In combat, players right-click their own hero's token and choose **Initiative**. Adding other combatants, and changing the order, is the GM's job.
- **Party tab (GM):** each hero has **Played by**, so you can hand a hero to a player (or take it back) at any time. Their sheet, token and place in the turn order follow. Giving the hero's token to someone from the token card does the same.
- **Put on map** places a hero whose token isn't on the map in the middle of your view. You can also drag the hero's card onto the map. **Show on map** jumps to a hero who's already there.

## Music (GM, Campaign tab)
- *Add music…* takes MP3, OGG, WAV or M4A files (up to 80 MB each). Press ▶ on a track to play it for everyone. Everyone hears the same moment of the track, even someone who joins halfway through.
- Pause, Stop, rename (click the name), reorder (▲▼) and remove (✕). *When a track ends* plays the next one, repeats it, or stops. *Volume for everyone* sets the overall level.
- Every player has a **♪** button at the top right with their own volume and a mute. If their browser blocks sound until they click something, the ♪ glows: one click and the music starts.
- Music files are saved in `data/uploads` with your maps and portraits.

## Items (GM, Codex → Items)
- Search 578 SRD 5.1 items: weapons, armour, gear, tools, mounts and every SRD magic item. Filter by kind, by mundane, magic or rarity, and by source. Item entries in your Library show up here too, labelled with their book.
- **Give to a hero** puts the item in their inventory with a short summary and its source. Weapons can become an attack straight away (finesse weapons use the better of STR or DEX). Armour can set their AC from their DEX, and a shield adds to their current AC. For "+1 weapon" style items you pick which weapon or armour it is.
- Gifts can be announced in the chat or handed over quietly. Only the GM can give items.

## Importing a lot at once (GM, Codex → Import)
- **Paste text:** copy stat blocks, spells, magic items, feats, rules or notes from D&D Beyond, a PDF or your own documents. Separate entries with a line of `---` (or use `##` headings). The importer recognises what each one is:
  - **stat blocks** become monsters, with every stat and clickable attacks
  - **"3rd-level evocation" + Casting Time** become spells with level, school, range, components, duration and attack or save
  - **"Wondrous item, rare (requires attunement)"** becomes an item with its rarity
  - **"Prerequisite:"** becomes a feat
  - anything else uses the kind you pick
- **Or load a file:** `.txt` or `.md`, a spreadsheet saved as `.csv` (columns `kind, name, source, text`; the text cell can hold a whole stat block), or `.json` (including another table's `library.json`). The **Templates** links download a filled-in example of each format.
- You add `Kind:` and `Source:` lines above an entry to set them yourself. A **Source** box fills in entries that have none.
- **Check before importing:** a preview lists everything found, flags anything it wasn't sure about (with !) and anything already in your Codex. Untick what you don't want, then choose whether same-named entries are replaced, kept or doubled up.
- Imported monsters get matching token art automatically when a token has the same name.
- **Give to a hero:** library spells, feats and rules have a *Give to a hero* button. Spells arrive on the hero's Spells tab with their level, attack and save; feats arrive on the Features tab.
- Book content you import stays private on your PC. Only what you show or give reaches players.

## Sending pages from D&D Beyond (GM)
- **Set up once:** in Codex → Import, drag the **Send to my table** button onto your browser's bookmarks bar (Ctrl+Shift+B shows the bar). Do this in the browser where you run the table as GM, opened at `http://localhost:3000`, so the bookmark points at your own PC.
- **Use it:** open a page in that browser and click the bookmark. It can be a single spell, feat, magic item or monster, or a chapter of a book you own there. A small window confirms it and closes itself. The page lands in Codex → Import and the preview opens.
- **Only part of a page:** select it first, then click the bookmark.
- **Whole chapters:** a **Split into entries at** choice appears, showing how many entries each heading depth would make. It picks the depth with the most headings, which is usually one entry per spell or feat. For a subclass page you can keep it as one entry or split out each feature. Features ("3rd-level … feature") arrive as feats, so *Give to a hero* puts them on the Features tab.
- **Book name:** filled in from the D&D Beyond link or the page's "pg." line.
- **Privacy:** the page's text travels only inside your browser, in the part of the address after `#`, which browsers never send to any server. Nothing is uploaded anywhere until you press Import, and then only to your own PC.
- **If the table isn't open,** pages wait (up to 20) and appear under the bookmark button next time you open Codex → Import. Load one, or × to throw it away.
- **One page per click, on purpose:** D&D Beyond's terms forbid automated bulk downloading, and an account could be flagged for it.

## Codex: monsters and your library (GM)
- **Monsters** lists the SRD bestiary plus your homebrew. Use *New monster* to build one from scratch, or *Copy to homebrew* on any SRD stat block to tweak it, for example to type in a monster from one of your own books. Write traits and actions as "Name. Text" paragraphs, and attacks written the usual way become clickable.
- **Library** holds spells, items, feats, rules and handouts from your own books. Press **Show to players** to post one into the chat as a card.
- Homebrew and the library are saved in `data/library.json`. They stay on your PC and are never sent to players unless you press Show to players.

## Previewing the player view
In the Campaign tab (Invite players), click "Open a player view". It opens a separate player identity in a new tab.
