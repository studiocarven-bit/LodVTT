# LodVTT

A free virtual tabletop for fifth edition fantasy games, compatible with the SRD 5.1 (2014 rules) and SRD 5.2 (2024 rules). It runs on your own PC: you're the GM, and your friends join from their browser with a link. Nothing to buy and no accounts.

![The GM's view of a dungeon: walls, doors, lights and tokens on the map, with the turn order beside it](docs/images/hero.jpg)

## See it in play

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/lighting.jpg" alt="A player's view of a torch-lit chamber, with shadows behind the pillars"><br>
      <b>Lighting and line of sight:</b> players see only what their hero can.
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/combat.jpg" alt="A targeted skeleton, the turn order, and an attack in the chat marked Hit with a damage button"><br>
      <b>Initiative and combat:</b> target, attack, see the hit, roll damage.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/sheet.jpg" alt="A character sheet open beside the map, with a skill roll in the chat"><br>
      <b>Character sheet:</b> click any number to roll it.
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/builder.jpg" alt="The character builder with class, species, background and ability scores"><br>
      <b>Character builder:</b> a level 1 hero, step by step.
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <img src="docs/images/phone.jpg" alt="Two phone screens: the map with the hotbar, and a character sheet with dice"><br>
      <b>On a phone:</b> the map, your sheet and the dice, in the browser with nothing to install.
    </td>
  </tr>
</table>

## What's inside

| | | |
|---|---|---|
| **Map** | Grid, tokens, pings, several maps, saved encounters | [Details](docs/map-and-tokens.md) |
| **Vision** | Fog of war, walls and doors, line of sight, lighting, darkvision | [Details](docs/vision-and-lighting.md) |
| **Play** | 3D dice, chat, initiative, targets, damage, conditions | [Details](docs/combat.md) |
| **Characters** | Clickable sheets, builder, level-ups, hotbar, spellbook | [Details](docs/characters.md) |
| **Content** | SRD monsters, spells and items, homebrew, D&D Beyond imports | [Details](docs/gm-tools.md) |
| **Rules** | Each campaign plays by the 2014 or the 2024 rules | [Details](docs/rules-2024.md) |
| **Music** | Background tracks the GM plays for the table | [Details](docs/gm-tools.md) |
| **Play online** | Friends join from a link, on a PC, tablet or phone | [Details](docs/getting-started.md) |

## Quick start

1. Install [Node.js](https://nodejs.org) 18 or newer.
2. Double-click **`start-online.bat`** for friends joining over the internet, or **`start.bat`** to try it on your own PC. Keep the black window open while you play.
3. Open the **GM link** it prints (`http://localhost:3000/?gm=...`). **Never share this link.** Anyone who has it is the GM.
4. Send your players the **trycloudflare.com link** from the same window. It changes every time you start the table.

For the 2024 rules you also need `pdftotext` (from Poppler; Git for Windows includes it). On macOS or Linux, run `npm install`, then `npm start` (add `-- --online` for a public link). Online play needs [cloudflared](https://github.com/cloudflare/cloudflared); see [Getting started](docs/getting-started.md) for the one-time setup.

## Guides

| Guide | What's in it |
|---|---|
| [Getting started](docs/getting-started.md) | Players and campaigns, the GM login, online play |
| [The 2024 rules](docs/rules-2024.md) | Switching a campaign to SRD 5.2 and what it adds |
| [The screen and the sheet](docs/interface.md) | Side panel, phone and tablet layouts, the character sheet window |
| [Maps and tokens](docs/map-and-tokens.md) | Uploading maps, encounters, token settings |
| [Dice, initiative and combat](docs/combat.md) | Rolls, spell areas, attacks, damage, conditions |
| [Vision, fog, walls and lighting](docs/vision-and-lighting.md) | Setting up a scene so players see only what they should |
| [Characters](docs/characters.md) | D&D Beyond import, quick play, rests, spells, level-ups |
| [GM tools](docs/gm-tools.md) | Bestiary, permissions, items, importing books, the Codex |

## Your data

Everything is saved in the `data` folder: `campaign.json` holds the campaign and characters, `library.json` holds your homebrew and library, and `uploads` holds images and portraits. Copy that folder to back up your campaign. `data/config.json` holds your GM key. Delete it to get a new GM link, for example if the old one leaked.

Anyone who opens the player link can pick any name on the list, so this is for friends, not security.

## Look and feel

The **Lantern** theme: aged parchment, walnut ink, oxblood plaques and a leather bar with a brass medallion. The art in `public/lantern` is CC BY 4.0. The Alegreya fonts in `public/fonts` are bundled so the table works offline (SIL Open Font License).

## Content and licensing

This is an independent project, not affiliated with or endorsed by Wizards of the Coast.

- **Code:** MIT (`LICENSE`).
- **Rules content:** this work includes material from the System Reference Document 5.1 and 5.2.1 by Wizards of the Coast LLC, both licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/legalcode). The full attribution is in `THIRD-PARTY-NOTICES.md`.
- **Art, fonts and libraries:** each has its own licence, listed in `THIRD-PARTY-NOTICES.md`. The condition and coin icons are **non-commercial** (CC BY-NC-SA 4.0).
- **Your books:** content you import from books you own stays in `data/` on your PC. Don't commit or share it.

## Contributing

Issues and pull requests are welcome. Please don't add rules text, art or maps from anything that isn't openly licensed: only SRD content, your own work, or material whose licence allows redistribution.
