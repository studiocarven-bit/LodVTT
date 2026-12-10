# Maps and tokens

Uploading maps, encounters, token settings.

[← Back to the README](../README.md)

## Map (GM, Scene tab)
- Upload a map image (PNG, JPG, WEBP or GIF, up to 25 MB), or play on a blank grid.
- Line the grid up with a map's printed grid using *Square size* and *Shift X / Y*. One square is 5 ft.
- Drag empty space to pan, scroll to zoom, and double-click (or use the ping tool) to ping a spot for everyone.
- Zoomed far out, tokens never draw smaller than 24 px on screen, so they stay easy to see and grab.
- Players sit on the Party tab outside combat. When combat starts, the Combat icon gets a red dot, and when it ends they go back to Party.
- On the "Who is joining?" list, the name this browser used last comes first, marked *you, last time*.

## Maps and encounters (GM: maps in the Campaign tab, encounters in the Scene tab)
- **Several maps:** the *Maps* card holds one map per floor or location. Each has its own picture, grid, tokens, walls, doors, fog and templates. *New blank map* starts empty; *Copy this map's setup* keeps the picture, grid and walls (no tokens or fog), handy for a second floor. *Go* puts the table on that map; click a name (or *Rename*) to rename it in place, and ▲▼ and × tidy the list. Players only ever see the map the table is on, never the list or the names.
- **The party comes along:** with *The party comes along when I switch* ticked, the heroes (and creatures they summoned) leave in a row in the middle of the new map; monsters stay on the map they were on, exactly as you left them, ready for when you come back. Untick it to move the table without them.
- **Saved encounters:** *Save monsters here* stores every creature on the current map that isn't a hero (name, picture, size, HP, AC, hidden or not, and where each stands relative to the others). *Place* drops the whole group in the middle of your view, in the same formation, on any map, with numbered names (Goblin 1, Goblin 2…) and full HP. Tick *Roll initiative when placed* to add them to the turn order, or *Hidden from players* to place them hidden.
- **Counts:** *Edit* shows each member with a count box. Type a number or dice, like `2d4` or `1d4+1`; the dice are rolled each time you place the encounter. × takes a member out; there are up to 20 of each and 60 per placement.

## Tokens (Tokens tab)
- **Add a token…** (GM) searches the Codex as you type. Pick a creature and it arrives with its stat block, art, hit points, AC and initiative bonus; choose how many, average or rolled hit points, hidden or not, and whether to roll initiative. Or pick **A plain token** for anything else: a name, colour, size, picture and who controls it. Enter picks the first match, and Enter again places it.
- The rest of the tab is the list of what's on the map.
- The GM controls every token and picks which player controls each one. Players can only move their own.
- *Hidden* tokens are visible only to the GM (shown faded with a dashed border). Use them to set up an ambush, then reveal it.
- While dragging, the token shows the distance moved in feet. Tokens snap to the grid.
- Right-click a token (or use ••• in the list) for its HUD: hit points, conditions, initiative, target, hide/reveal and its sheet or stat block.
- **⋯ Settings** on the HUD, or double-clicking a token you control, opens **Token settings**: rename (click the name and type; Enter or clicking away keeps it, Esc puts it back), colour, size, light, darkvision, blindsight or truesight, art, who controls it, and remove. **‹** goes back to the HUD.

## Token art and icons
- No token art is included. Upload pictures on any token card, or add your own gallery: put `.webp` images in `public/tokens` and run `node scripts/index-tokens.js` (see `public/tokens/README.md`).
- Conditions show as icons on tokens. The sheet, item database and hotbar use the same icon set.

## Picking several tokens (GM)
- **Shift-click** tokens, or **Shift-drag a box** on empty map, to pick several. Dragging one of them moves them all, keeping their places.
- A bar over the map then offers **Hide**, **Reveal**, **Add to combat**, and an amount with **Damage** or **Heal** for all of them (handy for a Fireball). Esc or × lets go of them.
