# Uatrop

A two-player card game in a single HTML file: one row of 13 slots, Ace to King, place cards to score 2, 4 or 7 points.

**Play:** https://userkamin.github.io/uatrop/

- Local: two players on one screen, press **Start game**.
- Online: one player presses **Host online** and shares the 5-character room code (or the invite link); the other presses **Join online** and enters it.
- Offline: download `index.html` and open it in a browser (online play still needs an internet connection).

## Online relay

Online messages go through a small Cloudflare Worker in `relay/` (one Durable Object per room, Workers Free plan). It only forwards JSON between the host and guest; the host's browser runs the game.

- Deploy: `cd relay && npx wrangler@4.165.0 deploy` (needs a Cloudflare API token with Workers edit rights in `CLOUDFLARE_API_TOKEN`).
- Local test: `cd relay && npx wrangler@4.165.0 dev --port 8787`, serve `index.html` on localhost, and open it with `?relay=ws://127.0.0.1:8787`.
- Debug: add `?debug=1` to log every relay message to the browser console.

House rules are in the `RULES` block near the top of the script.
