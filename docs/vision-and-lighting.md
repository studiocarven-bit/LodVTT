# Vision, fog, walls and lighting

Setting up a scene so players see only what they should.

[← Back to the README](../README.md)

## Vision (GM, Scene tab)
- One choice says what players see on this map, and the card says it in words:
  - **Open:** no fog. Players see the whole map and every token you haven't hidden.
  - **Fog:** players see only what you uncover with the fog brushes.
  - **Explore:** the fog lifts as heroes move, as far as they can see, and walls and closed doors block it. Explored places stay mapped, but creatures show only while a hero can see them (line of sight).
  - **Lit dungeon:** Explore plus dynamic lighting. Players see only what is lit (or in darkvision) and in sight. The card then holds the ambient light and the lights to place.
- **More** holds the separate switches (fog, heroes clear it and how far, line of sight, shared sight, lighting) for any other mix; the choice then reads *Custom*. *Sight* is hidden in Lit dungeon, where light and darkvision decide how far a hero sees.
- The card warns when Explore or Lit dungeon is picked on a map with no walls yet.

## Fog of war (GM, Scene tab → Vision)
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

## Walls, doors and line of sight (GM)
- **Wall (L)** and **Door** on the map's left toolbar: click to start, click each corner, then double-click, right-click or press Esc to finish. While either tool is on, a bar over the map holds **Undo**, the wall count, *Remove all*, *Line of sight*, *Shared sight* and **Detect walls**, so you don't need the Scene tab while drawing. **Done** goes back to Select. Points snap to grid corners and the middle of square edges; hold Alt to place them freely.
- In the wall tools, right-click a wall to remove it. With Select, click a door to open or close it. *Remove all walls* is in the Scene tab.
- Players never see walls, only doors. Closed walls and doors stop players walking through them, by dragging or with the arrow keys. You can put tokens anywhere.
- **Doors:** with Select, click a door to open or close it. **Players can do this too**, when one of their heroes is next to the door (about a square away) and it isn't locked; the game must not be paused. **Right-click a door to lock or unlock it** (GM). A locked door shows a red 🔒, stays shut, and a player who tries it is told it's locked. Locking an open door shuts it, and even you unlock it before opening it.
- With fog on, a player's browser only receives the walls and doors of places already revealed, so the layout of the dungeon (and its doors) isn't on their screen before they've seen it.
- Opening, closing or locking a door makes the heroes look again, so what an open door lets them see is revealed at once.
- **Line of sight** (on in the Explore and Lit dungeon modes, or Vision → More; each map has its own, like fog and lighting): each player sees only what their hero can see from where it stands. Everything else is dimmed, and other tokens there aren't sent to their browser. With *The party shares sight*, everyone sees what any hero sees. Fog still hides what nobody has explored.

## Dynamic lighting (GM, Scene tab → Vision)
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

## Drawing walls faster (GM)
- **Ctrl+Z** in a wall tool undoes the last walls you added (a whole detect or a whole line at once). **Shift** keeps a line horizontal, vertical or 45°. New points snap onto existing wall corners (Alt places freely, but still snaps to a corner within a few pixels).
- **Drag a corner** (a faint dot appears on every wall end in the wall tools) to move it. Every wall that meets at that corner moves with it.
- **Detect walls** (Scene tab → Walls & doors): choose whether dark or light parts of the picture are rock, leave the threshold at 0 for auto, and press *Detect walls*. A teal preview shows where walls would go, along every edge between rock and open floor. *Add them* creates them (undoable), *Cancel* throws the preview away. It works on maps with solid dark or light rock and a clear floor, and gives only a rough start on maps drawn with thin wall lines, so tidy the result with the tools above.
