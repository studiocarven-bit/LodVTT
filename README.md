# LodVTT

A small self-hosted virtual tabletop for fifth edition fantasy games, compatible with the SRD 5.1 (2014 rules) and SRD 5.2 (2024 rules). It runs on your own PC: you're the GM, and your friends join from their browser with a link. Nothing to buy and no accounts.

- Map with a grid, tokens, dice, chat, initiative and music
- Fog of war, walls and doors, line of sight, dynamic lighting, darkvision and magical darkness
- Character sheets with clickable rolls, a character builder, level-ups and a hotbar
- The SRD monsters, spells and items, plus your own homebrew and library
- Import of public D&D Beyond characters

This is an independent project, not affiliated with or endorsed by Wizards of the Coast. See [Content and licensing](#content-and-licensing).

## Requirements

- [Node.js](https://nodejs.org) 18 or newer.
- Windows for the `.bat` shortcuts. On macOS or Linux run `npm install`, then `npm start` (add `-- --online` for a public link).
- For online play, [cloudflared](https://github.com/cloudflare/cloudflared) (see below).
- For the 2024 rules, `pdftotext` (from Poppler; Git for Windows includes it).

## Starting a session

1. Double-click **`start-online.bat`** if friends are joining over the internet, or **`start.bat`** to try it on your own PC.
2. A black window opens. Keep it open while you play, because closing it stops the table.
3. Open the **GM link** it prints (`http://localhost:3000/?gm=...`) in your browser. **Never share this link.** Anyone who has it is the GM.
4. Send your players the **trycloudflare.com link** the window prints. It also appears in the **Map** tab under "Invite players". The link changes every time you start the table.

The first start installs a small package from the internet, which takes a few seconds.

### The door: players and campaigns
- **Players pick their name.** Opening the link shows the table's players. A player taps their name and is in; a new player taps **＋ New player**, types a name and picks a colour once. After that their browser remembers them. Everyone is the same person in every campaign, so the **Played by** list on your heroes always shows the same names. **Not you? Switch player** (click your name at the top right) goes back to the list.
- **Players who already joined** before this existed are turned into profiles automatically, so their heroes stay theirs.
- **GM login:** the **Game Master login** link at the bottom of the door asks for your GM key (the part after `?gm=` in the link the start window prints), so you can come in without the long link. The long link still works. Your seat is never in the players' list, and a player can't take it.
- **Campaigns:** the **Campaigns** button in the top bar (GM only) lists your campaigns. **Create and open** starts a fresh one; **Open** moves the whole table to another (everyone's page reloads and they join again, and the door says which campaign is open tonight). Each campaign keeps its own heroes, map, tokens, fog and log. Players, the library (your book content) and uploaded images are shared by all of them. **Delete** keeps the file next to the others with `.deleted` on the end.
- **Players list:** the same menu lists everyone with a profile. **Remove** frees a name; their heroes stay, unclaimed.
- Anyone who opens the link can pick any name on the list, so this is for friends, not security. Profiles are saved in `data/profiles.json`, campaigns in `data/campaigns.json` and `data/campaign*.json`.

### 2024 rules
Each campaign plays by the **2014** rules (SRD 5.1, built in) or the **2024** rules (SRD 5.2). Old campaigns stay on 2014 and nothing in them changes.
1. The free **SRD 5.2.1** PDF is in `books/srd-5.2.1`.
2. **Campaigns → Read the books folder.** It reads the PDF once (about half a minute) and saves what it found in `data/books`.
3. Under **Rules for this campaign**, pick **2024 rules**, then **Use these rules**. Everyone's page reloads. A new campaign can start on 2024 straight away: pick **2024 rules** next to its name.

What 2024 gives you:
- **Classes and subclasses:** the 2024 classes with their SRD subclasses. Level up lists them with their features filled in. Fighting Style is a choice of Fighting Style feats.
- **Species and backgrounds:** creating a hero offers the SRD 5.2 species and backgrounds. The species' traits and the background's feat and skills go on the sheet, and the **Ability increases** buttons give +2 and +1 (or +1 to all three). Species that ask for a choice get a pick: Draconic Ancestry, Elven Lineage, Gnomish Lineage, Giant Ancestry, Fiendish Legacy, Small or Medium, and a human's Skillful skill and Versatile feat.
- **Feats with spells:** Magic Initiate asks for its two cantrips and level 1 spell from its list.
- **Starting equipment:** the class's and the background's option A (gear) or B (gold). Gear goes in the pack, weapons become attacks (with their mastery), armour and a shield set the AC, and the gold goes in the purse.
- **Skills and training:** the class's level 1 skills are picked on the create form, and its armour, weapon and tool training goes on the sheet. Expertise, the Wizard's Scholar and the Ranger's Deft Explorer are picks when leveling up.
- **Lineage and subclass spells** arrive at the right levels, marked "always prepared". Circle of the Land's spells change with the land you pick each day, so add those yourself.
- **Prepared spells:** the Spells page shows "Prepared: 4 of 6" from the class tables, and preparing one more asks first.
- **Class picks:** Weapon Mastery is a choice of weapons, and the "choose one of the following" features (Hunter's Prey, Divine Order, Primal Order...) are picks.
- **Summoned creatures:** stat blocks whose numbers depend on the summoner get a **Summoned by** box in Codex → Monsters, and a hero's summoning spell has a **Summon** button.
- **Equipment:** Codex → Items has the 2024 weapons with **Weapon Mastery**, adventuring gear, tools and the SRD 5.2 magic items.
- **Your own additions:** make `books/additions.txt` to add spells, feats and stat blocks you wrote yourself, then **Read the books folder**. `books/example-additions.txt` shows the layout. The file is ignored by git.

### The sheet, windows and dice
- **Spells page:** see *The spellbook* below.
- **Features page:** each group has its own colour and a larger icon: each class, species, background and feats.
- **Inventory page:** the items are listed in a table.
  - Tick **Active** to equip or unequip an item. Taking armour or a shield off or on changes the AC for heroes made here, Unarmored Defense included.
  - Click a name to read the item: its type, damage, properties, mastery, AC, cost and description. The item window also has Equip/Unequip and Remove.
  - **−** and **+** change how many you carry. **✕** removes the item.
  - D&D Beyond heroes keep these changes even when their list is imported again.
- **Carrying:** the Inventory page adds up the weight of everything carried. Coins weigh nothing.
  - The bar shows it against a carrying capacity of 15 × Strength. Powerful Build doubles it. Above that, the hero's speed drops to 5 ft.
  - The GM can turn on **Encumbrance** in the Campaign tab's Carrying section. Over 5 × Strength then costs 10 ft of speed, and over 10 × Strength costs 20 ft. The sheet's speed shows the slower number.
  - Weights come from the item list, and arrows, bolts and bullets count one by one. In an item's window, the player can type a weight for anything the list doesn't know.
- **Proficiencies and languages:** the panel on the Character page shows Armor, Weapons, Tools, Languages and Senses separately. The player can edit each one with its ✎.
- **Windows:** spell pages, features, items, level-up and the builder are windows that float over the table without darkening it.
  - Drag a window by its title, and resize it from the corner.
  - Clicking a window brings it to the front. Esc closes the front one.
- **Questions** (removing a token, clearing the log, deleting a map…) come up as a small card in the table's style instead of the browser's pop-up: Enter answers yes, Esc cancels. Names of maps, tracks and tokens are changed in place: click the name, type, Enter.
  - Chat & dice stay docked at the bottom of the side panel, and **⇱** pops them out.
  - The character sheet opens in the side panel too (see *The side panel* below), and **⇱** pops it out.
  - Esc also closes the character sheet (docked or floating), the Codex, the monster's stat block window and the token card, and minimises a floating chat or turn order. In a text box, the first Esc leaves the box.
  - The turn order's **⧉** pops it out into its own window, and **⇲** puts it back. Each browser remembers where you put them.
- **Dice:** the 3D dice are bigger. With 3D dice on, the chat shows *rolls…* until the dice land, and then the result. With 3D dice off, the result shows straight away.

### One-time setup for online play

`start-online.bat` uses Cloudflare Tunnel (free, no account) to give your table a public link without changing router settings. Install it once by opening PowerShell and running:

```powershell
winget install --id Cloudflare.cloudflared
```

Then close and reopen any open windows so Windows finds it.

## What you can do

**The side panel**
- A rail of icons on the screen's right edge picks what the panel shows: **Combat** (the turn order), **Party**, **Tokens**, and for the GM **Codex**, **Scene** and **Campaign**. Hover an icon for what it holds.
- Click the tab that's already open to fold the panel away, so the map gets nearly the whole width. Any icon brings it back. The **›** tab on the map's edge and the **\\** key do the same.
- **Scene (GM)** is the map you're on: Map picture, Grid, Vision, Walls & doors and Encounters, in the order you set a map up. *Other maps ›* jumps to Campaign.
- **Campaign (GM)** is everything else: Maps (switch, add, copy), Music, Invite players, Carrying and Campaign name.
- Their sections fold: click a heading to open or close it, and your browser remembers which are open. Each heading shows a short status (how many walls, the vision mode, the track playing…), so you can check the setup without opening anything.
- **Character sheets** open in the panel, which widens to fit (drag its left edge to make it wider or narrower). The map stays in view, and Chat & dice shrink to make room. **⇱** pops the sheet out as a floating window, and **⇥** or dropping it on the panel puts it back. Clicking another rail icon, ×, Esc or **C** closes it.
- **The Codex (GM)** opens big over the map: the rail's Codex icon or **K**. The list is on the left and the open monster, item or entry on the right, so you can browse without losing your place. *Place on map* sits beside the stat block and closes the Codex so you see where the creatures landed.

**Screen sizes**
- **Wider than 1200 px:** the map and the side panel sit side by side, as above.
- **801 to 1200 px (laptops, small windows):** the panel opens over the map instead of beside it, so the map keeps nearly the whole width. It starts folded each time; click a rail icon to open it and the open one again to fold it.
- **800 px and narrower (tablets and phones):** the map fills the screen and the rail becomes a tab bar along the bottom. Tapping a tab slides the panel up from the bottom, and tapping the open tab puts it away. A character sheet takes most of the screen there, with a small chat under it. The hotbar stays at the bottom of the map.
- When the panel is folded and new chat arrives, the rail tab that opens it gets a red dot.
- Text uses five sizes throughout (12, 14, 16, 20 and 28 px). Buttons and form labels are in normal letters; small capitals are kept for headings, tabs, window titles and the big plaque buttons. Every button is at least 24 × 24 px.

**Map (GM, Scene tab)**
- Upload a map image (PNG, JPG, WEBP or GIF, up to 25 MB), or play on a blank grid.
- Line the grid up with a map's printed grid using *Square size* and *Shift X / Y*. One square is 5 ft.
- Drag empty space to pan, scroll to zoom, and double-click (or use the ping tool) to ping a spot for everyone.
- Zoomed far out, tokens never draw smaller than 24 px on screen, so they stay easy to see and grab.
- Players sit on the Party tab outside combat. When combat starts, the Combat icon gets a red dot, and when it ends they go back to Party.
- On the "Who is joining?" list, the name this browser used last comes first, marked *you, last time*.

**Maps and encounters (GM: maps in the Campaign tab, encounters in the Scene tab)**
- **Several maps:** the *Maps* card holds one map per floor or location. Each has its own picture, grid, tokens, walls, doors, fog and templates. *New blank map* starts empty; *Copy this map's setup* keeps the picture, grid and walls (no tokens or fog), handy for a second floor. *Go* puts the table on that map; click a name (or *Rename*) to rename it in place, and ▲▼ and × tidy the list. Players only ever see the map the table is on, never the list or the names.
- **The party comes along:** with *The party comes along when I switch* ticked, the heroes (and creatures they summoned) leave in a row in the middle of the new map; monsters stay on the map they were on, exactly as you left them, ready for when you come back. Untick it to move the table without them.
- **Saved encounters:** *Save monsters here* stores every creature on the current map that isn't a hero (name, picture, size, HP, AC, hidden or not, and where each stands relative to the others). *Place* drops the whole group in the middle of your view, in the same formation, on any map, with numbered names (Goblin 1, Goblin 2…) and full HP. Tick *Roll initiative when placed* to add them to the turn order, or *Hidden from players* to place them hidden.
- **Counts:** *Edit* shows each member with a count box. Type a number or dice, like `2d4` or `1d4+1`; the dice are rolled each time you place the encounter. × takes a member out; there are up to 20 of each and 60 per placement.

**Tokens (Tokens tab)**
- **Add a token…** (GM) searches the Codex as you type. Pick a creature and it arrives with its stat block, art, hit points, AC and initiative bonus; choose how many, average or rolled hit points, hidden or not, and whether to roll initiative. Or pick **A plain token** for anything else: a name, colour, size, picture and who controls it. Enter picks the first match, and Enter again places it.
- The rest of the tab is the list of what's on the map.
- The GM controls every token and picks which player controls each one. Players can only move their own.
- *Hidden* tokens are visible only to the GM (shown faded with a dashed border). Use them to set up an ambush, then reveal it.
- While dragging, the token shows the distance moved in feet. Tokens snap to the grid.
- Right-click a token (or use ••• in the list) for its HUD: hit points, conditions, initiative, target, hide/reveal and its sheet or stat block.
- **⋯ Settings** on the HUD, or double-clicking a token you control, opens **Token settings**: rename (click the name and type; Enter or clicking away keeps it, Esc puts it back), colour, size, light, darkvision, blindsight or truesight, art, who controls it, and remove. **‹** goes back to the HUD.

**Dice & Chat**
- Click a die to roll it, with the *Modifier* box added. *Adv* and *Dis* roll 2d20 and keep the higher or lower die.
- Type rolls in chat: `/r 1d20+5 Perception`, `/r 2d20kh1+3`, `/r 4d6kh3`, `/r 8d6`.
- `/gr ...` or the *Secret roll* box makes a roll only you and the GM see. While the box is ticked, every roll from your sheet and hotbar is secret too, and a lit **Secret** badge shows on the sheet's title bar and the hotbar so you don't forget. Click the badge to roll openly again.
- **Ctrl+↑ / Ctrl+↓** in the chat box bring back what you typed before (plain ↑ works too when the box is empty).
- All rolls happen on the server, so nobody can fake a result. Natural 20s and 1s are highlighted.
- **Limits:** at most 50 dice in one roll. Each player can roll 20 times a minute and 5 times in 3 seconds, and send 30 chat messages a minute. The GM gets more room. The 3D dice show at most two rolls waiting at once; the chat still shows every result.
- **3D dice and sound:** the dice clatter when they land (*Sound* in the dice tray turns it off) and stay on the table for a few seconds. **Toss them again** at the top right of the map throws them once more just for fun; the result in the chat stays as rolled. × clears them away.
- **Sharing a spell or feature:** open it on your sheet and press **Share in chat**. It appears as a card in the chat that anyone can click to read the whole thing (the dice in it roll too). You can also type its name in double brackets in a message, like `I cast [[Fireball]]`; it finds the spell or feature on your sheet (the GM's search covers every hero), then the SRD spells.

**Spell areas and range (everyone)**
- Open a spell and press **Show on map**. A dotted ring shows its range around your token (select a different token to measure from it) and the spell's area is ready to place: a circle for a sphere, cylinder or radius, a cone, a cube or a line, sized from the spell's own text (a Fireball is a 20 ft circle, Lightning Bolt a 100 × 5 ft line). A spell that starts from you (Burning Hands, Thunderwave) follows the mouse from your token, so you only aim and click. Otherwise click where it goes and drag to turn it; it snaps to 15° steps unless you hold Shift. The shape turns red if you place it out of range.
- The **template tool** (the cone on the left toolbar, or **T**) does the same for any shape and size you type in. Templates show to everyone, are coloured by who placed them, and count the tokens inside them (hover for the names). They stay until you click the × on their label. *Clear mine* removes yours; the GM also has *Clear all*. A player can have 8 out at once.
- The shape is a guide for the table, not a rule: nothing rolls or changes by itself. Cones are as wide at the far end as they are long, as in the 5e rules, and a template counts a token when the middle of it is inside.

**Initiative**
- **Start combat** (Combat tab, or the sword on the map's left toolbar) lists every token on this map: heroes and visible monsters ticked, hidden ones and monsters at 0 unticked (tick them for an ambush). **Roll initiative** rolls for them all at once: monsters with their stat block's Dexterity, heroes with their sheet. With a hero's player at the table, that player gets a **Roll initiative** button at the top of the map instead; **Roll for them** rolls for anyone who's away. Once combat is going, the same button reads **Add to combat…**.
- The order sorts itself as people roll. Before the first *Next*, the top of the order is up; after that, whoever is up stays up. Click a total to type a new one (Enter keeps it, Esc leaves it); the entry moves to its new place. *Sort* puts everything back highest first.
- Right-clicking a token and choosing **Initiative** does the same for one creature, without asking for its bonus. A token already in the order shows **In combat (15)** instead, which jumps to its row; nobody is added twice. A plain token with no stat block asks for its bonus right in the card.
- **＋ Someone not on the map** (Combat tab) adds a lair action or an off-screen ally by name.
- GM: *Next* moves to the next turn (counting rounds) and skips monsters at 0 hit points (▶ still picks one). ▲▼ break ties, and *Hide* keeps a monster out of the players' list.
- Each combatant has a **⟲ reaction** toggle (click it when the reaction is used), and a legendary monster has **legendary action pips** (3 unless its stat block says otherwise). Both come back at the start of its turn.
- The strip at the top of the map reminds you of whoever is up: conditions, what they concentrate on, and death saves.
- When a monster's turn comes up, its **stat block opens in a small window** beside the map (untick *Open on each monster's turn* in it to stop that). The HUD's *Stat block* opens the same window; *Open in the Codex* goes to the full Codex.
- **End combat** clears the order and logs how many rounds it lasted.
- Only the GM changes the order. When a player rolls initiative, the table rolls it with the bonus from their sheet; they can't type their own total, change it later or remove themselves.
- *Players can end their own turn* (Combat tab) shows an **End my turn** button to the player whose turn it is. It's off unless you tick it.
- The token whose turn it is glows on the map.

**Targets, attacks and damage**
- **Right-click a token and choose Target** (anyone's token: a player right-clicking a monster gets a small card with *Target*). It gets a dashed ring in your colour, and a chip at the top of the map names your targets (× clears them).
- An **attack** rolled while you have targets shows **Hit** or **Miss** against each one. The GM sees the armour class; players see Hit or Miss, and the AC only of party members.
- Under an attack, **Roll damage** rolls its damage against the same targets. On a natural 20 it becomes **Roll critical damage** (every die doubled).
- A **damage or healing roll** has buttons under it for each target: **Damage**, **½**, **×2** and **Heal**. The GM gets them for every target; a player only for tokens they control (so a player's hit on a monster is applied by the GM with one click). With no targets, the GM's buttons apply to the tokens picked on the map. The GM also sees when a monster resists, is immune or is vulnerable to that damage type.
- Every change of hit points gets one line in the log: *Mira's Scimitar: Goblin takes 7 damage (3/10)*. Party numbers are for everyone; for monsters players read *is hit, looks hurt* and only you see the numbers.
- **Advantage and disadvantage:** Alt-click any d20 roll (sheet, hotbar, stat block) for advantage, Ctrl-click for disadvantage. **Right-click a roll button** for the same choices, a critical hit for a damage roll, and secret or not.
- A hero's sheet reminds them what their conditions do to their rolls (Poisoned: disadvantage on attacks and ability checks…). The table doesn't apply it for you.

**Picking several tokens (GM)**
- **Shift-click** tokens, or **Shift-drag a box** on empty map, to pick several. Dragging one of them moves them all, keeping their places.
- A bar over the map then offers **Hide**, **Reveal**, **Add to combat**, and an amount with **Damage** or **Heal** for all of them (handy for a Fireball). Esc or × lets go of them.

**Pausing the game (GM)**
- **❚❚** on the map's left toolbar, or **Space**, pauses the game. Everyone sees a "Paused" banner. Players can still chat, but they can't move tokens, roll or use anything on their sheet until you carry on (▶ or Space again).

**Hit points and conditions**
- Right-click a token to open its HUD, next to the token. It holds AC, current, max and temp HP, a damage/heal box (temp HP soaks damage first), the eight conditions used most (Prone, Poisoned, Frightened, Grappled, Restrained, Stunned, Unconscious, Concentrating) plus any already on it, and a row of quick actions: **Initiative**, **Hide**/**Reveal** (GM), **Sheet** or **Stat block**, and **⋯ Settings**.
- *All conditions and exhaustion…* shows all 14 conditions plus Concentrating, and exhaustion 0–6. Exhaustion also shows whenever a creature has some.
- Tokens show an HP bar, condition badges, a red ring when bloodied and turn grey when down.
- Players see the numbers of party tokens. For monsters they only see how hurt they look (Unhurt, Hurt, Bloodied or Down).
- **A monster at 0** shows a skull, is struck through in the turn order and is skipped by *Next*.
- **A hero at 0** falls Unconscious (their concentration ends) and gets **death saves** on the HUD, at the top of their sheet and on the hotbar: three boxes each way and **Roll death save** (10 or more succeeds, a 1 counts twice, a 20 brings them back with 1 hit point; three successes is stable, three failures is dead). Damage while down is a failed save (two from a critical hit), and damage as large as their maximum kills outright. Healing wakes them and clears the boxes. Click a box to set it by hand.
- **Concentration:** casting a concentration spell from the sheet marks the caster *Concentrating* (the HUD names the spell), and asks first if it would end another one. When a concentrating creature takes damage, the chat shows a **Constitution save** with its DC (10 or half the damage) and a button for whoever controls it. A failed save ends the concentration.

**Vision (GM, Scene tab)**
- One choice says what players see on this map, and the card says it in words:
  - **Open:** no fog. Players see the whole map and every token you haven't hidden.
  - **Fog:** players see only what you uncover with the fog brushes.
  - **Explore:** the fog lifts as heroes move, as far as they can see, and walls and closed doors block it. Explored places stay mapped, but creatures show only while a hero can see them (line of sight).
  - **Lit dungeon:** Explore plus dynamic lighting. Players see only what is lit (or in darkvision) and in sight. The card then holds the ambient light and the lights to place.
- **More** holds the separate switches (fog, heroes clear it and how far, line of sight, shared sight, lighting) for any other mix; the choice then reads *Custom*. *Sight* is hidden in Lit dungeon, where light and darkvision decide how far a hero sees.
- The card warns when Explore or Lit dungeon is picked on a map with no walls yet.

**Fog of war (GM, Scene tab → Vision)**
- Choose **Fog** (or Explore) under Vision, then pick **Reveal (V)** or **Cover (X)** on the map's left toolbar. A bar of fog options appears over the map: Reveal or Cover, the shape, the brush size, *Reveal all*, *Cover all*, *Heroes clear it* and *Sight*. The shapes are:
  - **▭ Squares:** drag a box.
  - **◯ Circle:** press at the centre and drag out to the edge.
  - **✎ Brush:** paint freely, like a corridor. **−** and **+** on the bar (or **[** and **]**) make the brush narrower or wider (1 to 10 squares).
- Later strokes paint over earlier ones, so you can reveal a room and cover a corner of it again. *Reveal all* and *Cover all* start fresh.
- Players see solid darkness. Monsters under the fog aren't sent to their browser at all, while their own tokens always stay visible. You see the fog as a dark veil.
- **Heroes clear the fog as they explore** (the Explore and Lit dungeon modes, or Vision → More): each time a player's token moves a square or more, the fog lifts from what it can see.
  - *Sight* sets how far that is: 30, 60 or 120 ft, or no limit.
  - Walls and closed doors block it, so a room stays dark until someone opens its door and looks in.
  - What was seen stays revealed. You can still cover it again with the brushes.

**Walls, doors and line of sight (GM)**
- **Wall (L)** and **Door** on the map's left toolbar: click to start, click each corner, then double-click, right-click or press Esc to finish. While either tool is on, a bar over the map holds **Undo**, the wall count, *Remove all*, *Line of sight*, *Shared sight* and **Detect walls**, so you don't need the Scene tab while drawing. **Done** goes back to Select. Points snap to grid corners and the middle of square edges; hold Alt to place them freely.
- In the wall tools, right-click a wall to remove it. With Select, click a door to open or close it. *Remove all walls* is in the Scene tab.
- Players never see walls, only doors. Closed walls and doors stop players walking through them, by dragging or with the arrow keys. You can put tokens anywhere.
- **Doors:** with Select, click a door to open or close it. **Players can do this too**, when one of their heroes is next to the door (about a square away) and it isn't locked; the game must not be paused. **Right-click a door to lock or unlock it** (GM). A locked door shows a red 🔒, stays shut, and a player who tries it is told it's locked. Locking an open door shuts it, and even you unlock it before opening it.
- With fog on, a player's browser only receives the walls and doors of places already revealed, so the layout of the dungeon (and its doors) isn't on their screen before they've seen it.
- Opening, closing or locking a door makes the heroes look again, so what an open door lets them see is revealed at once.
- **Line of sight** (on in the Explore and Lit dungeon modes, or Vision → More; each map has its own, like fog and lighting): each player sees only what their hero can see from where it stands. Everything else is dimmed, and other tokens there aren't sent to their browser. With *The party shares sight*, everyone sees what any hero sees. Fog still hides what nobody has explored.

**Dynamic lighting (GM, Scene tab → Vision)**
- The **Lit dungeon** mode turns it on for this map (or tick *Dynamic lighting* under More). *Ambient light* is the baseline: **Daylight** lights everything, **Dusk** lights everything dimly, **Dark** lights nothing but lights and darkvision (a dungeon).
- **Place lights** (the bulb on the left toolbar): a bar over the map holds the light to place, the light count, *Remove all*, *Lighting on* and the ambient light. Pick a light (candle 5/10 ft, lamp 15/45, torch 20/40, hooded lantern 30/60, Light spell 20/40, Dancing light 10 ft dim, Continual flame 20/40, Daylight spell 60/120) and click the map. The rings show bright light (solid) and dim light out to the dashed edge. With the tool on, right-click a light to remove it. Lights stop at walls and closed doors, so opening a door lets the glow through.
- **Creatures can carry a light**: double-click a token (or right-click → ⋯ Settings) → *Light*. It moves with them (a hidden creature's light stays off) and lights its own bearer and everything near it. A torch carried by a creature the heroes can't see still glows where they can see: players get the light, not the creature.
- **Senses.** Each creature sees by one of these, out to a range:
  - **Normal sight** needs light: bright light shows everything, dim light shows it dimmer, darkness shows nothing.
  - **Darkvision**: within its range, darkness looks like dim light and dim light looks like bright. It can't see into magical darkness.
  - **Blindsight, truesight or Devil's Sight**: within its range, nothing is dark to it, magical darkness included.
- **Where senses come from:** a hero's sheet (its *Senses* line, as D&D Beyond imports it, and features such as Darkvision, Superior Darkvision, Devil's Sight or Blind Fighting); a creature's stat block when it's placed from the Codex, summoned or used for Wild Shape (the best of the hero's and the form's); or what you set by hand. Double-click a token (or right-click → ⋯ Settings): *Darkvision* and *Sees any darkness* show what the sheet or stat block gives (*Sheet: 120 ft*); pick a range to override it, or *None*.
- **What players see:** only what is lit (or within their senses) and in line of sight. Bright light shows it clearly, dim light dimmer. Monsters in the dark, behind a wall, or under the fog aren't sent to their browser at all. With *Heroes clear the fog as they explore* on, they only clear the squares they could really see, so a candle reveals the squares around it and not the whole room.
- Turning lighting on makes line of sight apply too, whatever the Line of sight switch says.
- **Magical darkness**: pick *Darkness spell* in the light list and click the map. It is a 15 ft sphere (purple on your map) that no light reaches and darkvision can't see into or through: it hides whatever is behind it, and a hero standing inside sees nothing. Only blindsight, truesight or Devil's Sight see through it. It stops at walls like any light. Right-click it with the Place lights tool to remove it.
  - To cast it on something a creature carries (a warlock's Devil's Sight trick), pick *Darkness spell* as the token's light. It moves with them.
- **Darkness and Daylight undo each other**, as in both rulebooks: placing Darkness where its sphere touches the light of a Light, Dancing Lights or Continual Flame spell dispels that spell, and placing Daylight where it touches a Darkness sphere dispels the Darkness. Whoever cast it gets a note saying what was dispelled. Torches and lanterns don't count: they just can't light magical darkness. A wall between the two keeps them apart.
- **The light a creature stands in**: with lighting on, its HUD (right-click the token) starts with a line saying whether it is in bright light, dim light (lightly obscured: disadvantage on Perception to spot it), darkness (heavily obscured to anyone without darkvision: attacks against it have disadvantage, its attacks advantage) or magical darkness.
- **Players light their own heroes**: double-click your hero's token (or right-click → ⋯ Settings) → *My light* (out, candle, torch, hooded lantern, Light spell, Continual flame, Darkness spell). Players get faint rings around their hero for light (solid bright, dashed dim), Darkness (purple), darkvision (dotted) and blindsight or truesight (dash-dot). A GM-set light stays the GM's; setting one clears a player's "out".

**Drawing walls faster (GM)**
- **Ctrl+Z** in a wall tool undoes the last walls you added (a whole detect or a whole line at once). **Shift** keeps a line horizontal, vertical or 45°. New points snap onto existing wall corners (Alt places freely, but still snaps to a corner within a few pixels).
- **Drag a corner** (a faint dot appears on every wall end in the wall tools) to move it. Every wall that meets at that corner moves with it.
- **Detect walls** (Scene tab → Walls & doors): choose whether dark or light parts of the picture are rock, leave the threshold at 0 for auto, and press *Detect walls*. A teal preview shows where walls would go, along every edge between rock and open floor. *Add them* creates them (undoable), *Cancel* throws the preview away. It works on maps with solid dark or light rock and a clear floor, and gives only a rough start on maps drawn with thin wall lines, so tidy the result with the tools above.

**Bestiary (GM)**
- All 334 SRD 5.1 monsters, searchable by name or type and filterable by challenge rating.
- Stat blocks are clickable: attack bonuses (2014's "+4 to hit" and 2024's "Attack Roll: +4"), damage dice, ability checks, saves, skills and hit dice all roll straight into the log, secretly by default (the stat block window's title bar shows **Secret** or **Open**: click it to switch). An attack knows its damage, so the chat offers *Roll damage* after it.
- *Place on map* drops one or more of the monster with HP (average or rolled), AC, the right size, hidden if you like, and optionally rolls their initiative too. Their card links back to the stat block.

**Who can do what**
- The GM creates or imports every hero and chooses which player plays it. Players can't create heroes, import characters or place tokens.
- A player only ever receives their own hero's sheet. Other players' sheets and GM-controlled heroes are never sent to their browser.
- A player can move and edit only the tokens and sheets the GM assigned to them. Only the GM removes tokens or heroes.
- In combat, players right-click their own hero's token and choose **Initiative**. Adding other combatants, and changing the order, is the GM's job.
- **Party tab (GM):** each hero has **Played by**, so you can hand a hero to a player (or take it back) at any time. Their sheet, token and place in the turn order follow. Giving the hero's token to someone from the token card does the same.
- **Put on map** places a hero whose token isn't on the map in the middle of your view. You can also drag the hero's card onto the map. **Show on map** jumps to a hero who's already there.

**Party: characters from D&D Beyond (GM)**
- In the **Party** tab, paste a D&D Beyond character link, choose who plays it, and press Import. The character must be public: in D&D Beyond open the character, then Manage → Character Settings → Character Privacy → Public.
- The table builds a sheet from it: abilities, saves, skills, AC, HP, speed, initiative, attacks, spell slots, every spell and feature (including content from books you own on D&D Beyond), proficiencies and inventory. It also places a token with the character's portrait, controlled by that player.
- Everything with a number rolls when you click it. Spell and feature text has clickable dice too.
- Spell slots are diamonds: click to spend, click again to recover. HP lives on the token, so damage taken at the table shows on the sheet.
- After a level-up, press **Refresh from D&D Beyond**. Damage taken at the table is kept.
- If D&D Beyond won't connect, use "Paste the data instead" under the import box.
- D&D Beyond does the rules. The table re-reads its choices, so an unusual build may show an AC or bonus that's a little off. Fix AC and HP on the token card if needed.
- The import reads an unofficial D&D Beyond address that their own character pages use. It may change or stop working someday. If it does, the paste fallback still works.

**Getting around the map**
- The toolbar on the left of the map has **Select (S)**, **Measure (M)**, **Ping (P)**, **Templates (T)**, **Character sheet (C)** (your hero, or the selected token's; press again to close), the GM's fog brushes **Reveal (V)** and **Cover (X)** when fog is on, the GM's **Wall (L)**, **Door**, **Pause (Space)** and **Start combat**, **zoom** with the current level (click it for 100%), **Fit (F)**, **Find my hero (H)** and **How to play (?)**. Hover any button for its name and shortcut.
- **Moving with the keyboard:** the arrow keys step your token one square (players' arrows move their hero even when nothing is selected). **W A S D** do the same once you've selected your token. Handy when your hero is stuck under another token; clicking a stack also picks up your own token first.
- The ruler measures the 5e way (5 ft squares, diagonals count as one square), and everyone else sees your ruler live.
- The map fits itself to the space between the toolbar, the turn order and the hotbar, and keeps fitting as the layout changes until you pan or zoom yourself. **F** fits it again. You can't lose the map off the edge.
- While there's an initiative order, a **turn strip** runs across the top of the map with portraits, initiative and whose turn it is. Click someone to find them on the map. The GM has Next and Previous there. A player gets a nudge when their turn comes up, and **End my turn** if the GM allows it.
- The first time someone joins, a short **How to play** card appears with the three things to know (players: your hero, moving, combat; the GM: setting the scene, monsters, heroes). The **?** button shows every tip, shortcuts included.
- An empty map (no picture, no tokens) says what to do next: the GM gets *Upload a map…*, *Party* and *Codex* buttons, and players are told the GM is setting the scene.
- On the map's left toolbar, **Measure** is a ruler and **Ping** is a pin. Double-clicking empty map also pings.

**Quick play: summary, quick actions and the hotbar**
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

**Rests and hit dice**
- Every hero has **hit dice**, one per class level (d10 for a fighter, d6 for a wizard…), shown in the pinned summary as *Hit dice 3/5 d8*.
- **Short rest** (Character page) opens a window: **Spend one** rolls a hit die plus Constitution and heals that much, one at a time. *Finish the short rest* brings back short-rest features and pact slots.
- **Long rest** says what comes back before you take it: full hit points, every spell slot, rest features, half your hit dice (at least one), one level of exhaustion less, and no death saves.
- **The party rests (GM, Party tab):** *Short rest…* and *Long rest…* rest every ticked hero at once. On a short rest, each player who is hurt and has hit dice left gets the hit-dice window on their own screen (heroes whose player isn't here are asked on yours).
- Spells, features and the pack have search boxes and filters (prepared, concentration, ritual, equipped).

**The spellbook (Spells tab)**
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

**Features tab**
- Features are cards grouped by class (with the subclass in the heading, in the order you gained them), then Feats, Species and Background. Each shows its source, the first lines of its text, and its uses if it has any. Click one for the full text, with Edit, Remove or Hide.

**Leveling up (Level up on the sheet)**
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

**Token art and icons**
- No token art is included. Upload pictures on any token card, or add your own gallery: put `.webp` images in `public/tokens` and run `node scripts/index-tokens.js` (see `public/tokens/README.md`).
- Conditions show as icons on tokens. The sheet, item database and hotbar use the same icon set.

**Chat & Dice window**
- It starts docked in the bottom part of the side panel, so the map keeps most of the screen. Drag its top edge to give it more or less of the panel.
- Press ⇱ (or drag its title bar) to pop it out as a floating window you can move and resize. Press ⇥, or drop it on the lower half of the panel, to dock it again.
- – minimises it to its title bar; click the bar to open it again. Your browser remembers where you put it.
- Pause and resume notices in a row fold into one line with a count (hover it to see them all), so they don't push rolls out of view. Level-ups and other news always get their own line.
- *3D dice* and *Sound* switches are in the dice tray.

**Hiding the side panel**
- The **›** tab on the map's right edge (or the **\\** key, or clicking the open tab on the rail) hides the panel, and the map takes the whole width except the thin rail. **‹** or any rail icon brings it back.
- While it's hidden, a red count on the tab shows how many new rolls and messages are waiting.

**Music (GM, Campaign tab)**
- *Add music…* takes MP3, OGG, WAV or M4A files (up to 80 MB each). Press ▶ on a track to play it for everyone. Everyone hears the same moment of the track, even someone who joins halfway through.
- Pause, Stop, rename (click the name), reorder (▲▼) and remove (✕). *When a track ends* plays the next one, repeats it, or stops. *Volume for everyone* sets the overall level.
- Every player has a **♪** button at the top right with their own volume and a mute. If their browser blocks sound until they click something, the ♪ glows: one click and the music starts.
- Music files are saved in `data/uploads` with your maps and portraits.

**Items (GM, Codex → Items)**
- Search 578 SRD 5.1 items: weapons, armour, gear, tools, mounts and every SRD magic item. Filter by kind, by mundane, magic or rarity, and by source. Item entries in your Library show up here too, labelled with their book.
- **Give to a hero** puts the item in their inventory with a short summary and its source. Weapons can become an attack straight away (finesse weapons use the better of STR or DEX). Armour can set their AC from their DEX, and a shield adds to their current AC. For "+1 weapon" style items you pick which weapon or armour it is.
- Gifts can be announced in the chat or handed over quietly. Only the GM can give items.

**Importing a lot at once (GM, Codex → Import)**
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

**Sending pages from D&D Beyond (GM)**
- **Set up once:** in Codex → Import, drag the **Send to my table** button onto your browser's bookmarks bar (Ctrl+Shift+B shows the bar). Do this in the browser where you run the table as GM, opened at `http://localhost:3000`, so the bookmark points at your own PC.
- **Use it:** open a page in that browser and click the bookmark. It can be a single spell, feat, magic item or monster, or a chapter of a book you own there. A small window confirms it and closes itself. The page lands in Codex → Import and the preview opens.
- **Only part of a page:** select it first, then click the bookmark.
- **Whole chapters:** a **Split into entries at** choice appears, showing how many entries each heading depth would make. It picks the depth with the most headings, which is usually one entry per spell or feat. For a subclass page you can keep it as one entry or split out each feature. Features ("3rd-level … feature") arrive as feats, so *Give to a hero* puts them on the Features tab.
- **Book name:** filled in from the D&D Beyond link or the page's "pg." line.
- **Privacy:** the page's text travels only inside your browser, in the part of the address after `#`, which browsers never send to any server. Nothing is uploaded anywhere until you press Import, and then only to your own PC.
- **If the table isn't open,** pages wait (up to 20) and appear under the bookmark button next time you open Codex → Import. Load one, or × to throw it away.
- **One page per click, on purpose:** D&D Beyond's terms forbid automated bulk downloading, and an account could be flagged for it.

**Codex: monsters and your library (GM)**
- **Monsters** lists the SRD bestiary plus your homebrew. Use *New monster* to build one from scratch, or *Copy to homebrew* on any SRD stat block to tweak it, for example to type in a monster from one of your own books. Write traits and actions as "Name. Text" paragraphs, and attacks written the usual way become clickable.
- **Library** holds spells, items, feats, rules and handouts from your own books. Press **Show to players** to post one into the chat as a card.
- Homebrew and the library are saved in `data/library.json`. They stay on your PC and are never sent to players unless you press Show to players.

**Previewing the player view:** in the Campaign tab (Invite players), click "Open a player view". It opens a separate player identity in a new tab.

## Your data

Everything is saved in the `data` folder: `campaign.json` holds the campaign and characters, `library.json` holds your homebrew and library, and `uploads` holds images and portraits. Copy that folder to back up your campaign. `data/config.json` holds your GM key. Delete it to get a new GM link, for example if the old one leaked.

## Look and feel

The **Lantern** theme: aged parchment, walnut ink, oxblood plaques and a leather bar with a brass medallion. The art in `public/lantern` is CC BY 4.0. The Alegreya fonts in `public/fonts` are bundled so the table works offline (SIL Open Font License).

## Content and licensing

- **Code:** MIT (`LICENSE`).
- **Rules content:** this work includes material from the System Reference Document 5.1 and 5.2.1 by Wizards of the Coast LLC, both licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/legalcode). The full attribution is in `THIRD-PARTY-NOTICES.md`.
- **Art, fonts and libraries:** each has its own licence, listed in `THIRD-PARTY-NOTICES.md`. The condition and coin icons are **non-commercial** (CC BY-NC-SA 4.0).
- **Your books:** content you import from books you own stays in `data/` on your PC. Don't commit or share it.

## Contributing

Issues and pull requests are welcome. Please don't add rules text, art or maps from anything that isn't openly licensed: only SRD content, your own work, or material whose licence allows redistribution.
