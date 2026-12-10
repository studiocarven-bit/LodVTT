# Dice, initiative and combat

Rolls, spell areas, attacks, damage, conditions.

[← Back to the README](../README.md)

## Dice & Chat
- Click a die to roll it, with the *Modifier* box added. *Adv* and *Dis* roll 2d20 and keep the higher or lower die.
- Type rolls in chat: `/r 1d20+5 Perception`, `/r 2d20kh1+3`, `/r 4d6kh3`, `/r 8d6`.
- `/gr ...` or the *Secret roll* box makes a roll only you and the GM see. While the box is ticked, every roll from your sheet and hotbar is secret too, and a lit **Secret** badge shows on the sheet's title bar and the hotbar so you don't forget. Click the badge to roll openly again.
- **Ctrl+↑ / Ctrl+↓** in the chat box bring back what you typed before (plain ↑ works too when the box is empty).
- All rolls happen on the server, so nobody can fake a result. Natural 20s and 1s are highlighted.
- **Limits:** at most 50 dice in one roll. Each player can roll 20 times a minute and 5 times in 3 seconds, and send 30 chat messages a minute. The GM gets more room. The 3D dice show at most two rolls waiting at once; the chat still shows every result.
- **3D dice and sound:** the dice clatter when they land (*Sound* in the dice tray turns it off) and stay on the table for a few seconds. **Toss them again** at the top right of the map throws them once more just for fun; the result in the chat stays as rolled. × clears them away.
- **Sharing a spell or feature:** open it on your sheet and press **Share in chat**. It appears as a card in the chat that anyone can click to read the whole thing (the dice in it roll too). You can also type its name in double brackets in a message, like `I cast [[Fireball]]`; it finds the spell or feature on your sheet (the GM's search covers every hero), then the SRD spells.

## Spell areas and range (everyone)
- Open a spell and press **Show on map**. A dotted ring shows its range around your token (select a different token to measure from it) and the spell's area is ready to place: a circle for a sphere, cylinder or radius, a cone, a cube or a line, sized from the spell's own text (a Fireball is a 20 ft circle, Lightning Bolt a 100 × 5 ft line). A spell that starts from you (Burning Hands, Thunderwave) follows the mouse from your token, so you only aim and click. Otherwise click where it goes and drag to turn it; it snaps to 15° steps unless you hold Shift. The shape turns red if you place it out of range.
- The **template tool** (the cone on the left toolbar, or **T**) does the same for any shape and size you type in. Templates show to everyone, are coloured by who placed them, and count the tokens inside them (hover for the names). They stay until you click the × on their label. *Clear mine* removes yours; the GM also has *Clear all*. A player can have 8 out at once.
- The shape is a guide for the table, not a rule: nothing rolls or changes by itself. Cones are as wide at the far end as they are long, as in the 5e rules, and a template counts a token when the middle of it is inside.

## Initiative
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

## Targets, attacks and damage
- **Right-click a token and choose Target** (anyone's token: a player right-clicking a monster gets a small card with *Target*). It gets a dashed ring in your colour, and a chip at the top of the map names your targets (× clears them).
- An **attack** rolled while you have targets shows **Hit** or **Miss** against each one. The GM sees the armour class; players see Hit or Miss, and the AC only of party members.
- Under an attack, **Roll damage** rolls its damage against the same targets. On a natural 20 it becomes **Roll critical damage** (every die doubled).
- A **damage or healing roll** has buttons under it for each target: **Damage**, **½**, **×2** and **Heal**. The GM gets them for every target; a player only for tokens they control (so a player's hit on a monster is applied by the GM with one click). With no targets, the GM's buttons apply to the tokens picked on the map. The GM also sees when a monster resists, is immune or is vulnerable to that damage type.
- Every change of hit points gets one line in the log: *Mira's Scimitar: Goblin takes 7 damage (3/10)*. Party numbers are for everyone; for monsters players read *is hit, looks hurt* and only you see the numbers.
- **Advantage and disadvantage:** Alt-click any d20 roll (sheet, hotbar, stat block) for advantage, Ctrl-click for disadvantage. **Right-click a roll button** for the same choices, a critical hit for a damage roll, and secret or not.
- A hero's sheet reminds them what their conditions do to their rolls (Poisoned: disadvantage on attacks and ability checks…). The table doesn't apply it for you.

## Pausing the game (GM)
- **❚❚** on the map's left toolbar, or **Space**, pauses the game. Everyone sees a "Paused" banner. Players can still chat, but they can't move tokens, roll or use anything on their sheet until you carry on (▶ or Space again).

## Hit points and conditions
- Right-click a token to open its HUD, next to the token. It holds AC, current, max and temp HP, a damage/heal box (temp HP soaks damage first), the eight conditions used most (Prone, Poisoned, Frightened, Grappled, Restrained, Stunned, Unconscious, Concentrating) plus any already on it, and a row of quick actions: **Initiative**, **Hide**/**Reveal** (GM), **Sheet** or **Stat block**, and **⋯ Settings**.
- *All conditions and exhaustion…* shows all 14 conditions plus Concentrating, and exhaustion 0–6. Exhaustion also shows whenever a creature has some.
- Tokens show an HP bar, condition badges, a red ring when bloodied and turn grey when down.
- Players see the numbers of party tokens. For monsters they only see how hurt they look (Unhurt, Hurt, Bloodied or Down).
- **A monster at 0** shows a skull, is struck through in the turn order and is skipped by *Next*.
- **A hero at 0** falls Unconscious (their concentration ends) and gets **death saves** on the HUD, at the top of their sheet and on the hotbar: three boxes each way and **Roll death save** (10 or more succeeds, a 1 counts twice, a 20 brings them back with 1 hit point; three successes is stable, three failures is dead). Damage while down is a failed save (two from a critical hit), and damage as large as their maximum kills outright. Healing wakes them and clears the boxes. Click a box to set it by hand.
- **Concentration:** casting a concentration spell from the sheet marks the caster *Concentrating* (the HUD names the spell), and asks first if it would end another one. When a concentrating creature takes damage, the chat shows a **Constitution save** with its DC (10 or half the damage) and a button for whoever controls it. A failed save ends the concentration.
