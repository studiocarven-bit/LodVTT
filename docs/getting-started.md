# Getting started

Players and campaigns, the GM login and online play.

[← Back to the README](../README.md)

## The door: players and campaigns
- **Players pick their name.** Opening the link shows the table's players. A player taps their name and is in; a new player taps **＋ New player**, types a name and picks a colour once. After that their browser remembers them. Everyone is the same person in every campaign, so the **Played by** list on your heroes always shows the same names. **Not you? Switch player** (click your name at the top right) goes back to the list.
- **Players who already joined** before this existed are turned into profiles automatically, so their heroes stay theirs.
- **GM login:** the **Game Master login** link at the bottom of the door asks for your GM key (the part after `?gm=` in the link the start window prints), so you can come in without the long link. The long link still works. Your seat is never in the players' list, and a player can't take it.
- **Campaigns:** the **Campaigns** button in the top bar (GM only) lists your campaigns. **Create and open** starts a fresh one; **Open** moves the whole table to another (everyone's page reloads and they join again, and the door says which campaign is open tonight). Each campaign keeps its own heroes, map, tokens, fog and log. Players, the library (your book content) and uploaded images are shared by all of them. **Delete** keeps the file next to the others with `.deleted` on the end.
- **Players list:** the same menu lists everyone with a profile. **Remove** frees a name; their heroes stay, unclaimed.
- Anyone who opens the link can pick any name on the list, so this is for friends, not security. Profiles are saved in `data/profiles.json`, campaigns in `data/campaigns.json` and `data/campaign*.json`.

## One-time setup for online play

`start-online.bat` uses Cloudflare Tunnel (free, no account) to give your table a public link without changing router settings. Install it once by opening PowerShell and running:

```powershell
winget install --id Cloudflare.cloudflared
```

Then close and reopen any open windows so Windows finds it.
