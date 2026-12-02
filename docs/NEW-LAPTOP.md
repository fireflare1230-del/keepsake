# Working on Keepsake from another computer

GitHub (`fireflare1230-del/keepsake`, branch `master`) always has the latest code.

## One-time setup

1. Install **Git** (git-scm.com) and **Node.js 22 or newer** (nodejs.org).
2. Install the Claude desktop app and sign in.
3. Get the code. Either:
   - **OneDrive (easiest):** sign in to OneDrive with the same account. The whole
     `Desktop/Projects/Keepsake` folder (code, research, pitch materials, Claude
     agents) syncs by itself. Then open a terminal in `Keepsake/v2` and run
     `npm install` (node_modules is per-computer).
   - **GitHub only:** `git clone https://github.com/fireflare1230-del/keepsake.git v2`
     inside a new `Keepsake` folder, then `cd v2` and `npm install`. The research and
     pitch folders are not in the public repo (they mention real family), so copy
     those over from OneDrive or a USB stick.
4. Run `npx playwright install chromium` once if you want the e2e tests.
5. Open the `Keepsake` folder (not `v2`) in Claude Code.

## Every time you sit down

```
cd Keepsake/v2
git pull
npm install        # only needed if package.json changed
npm run dev        # http://localhost:5173
```

## Every time you stop

```
npm run verify
git add -A
git commit -m "what you changed"
git push
```

Never work on both computers at once without pulling first, or Git will ask you
to merge.

## Putting a new version on the live site

`npm run deploy -- --dotfiles` publishes to https://fireflare1230-del.github.io/keepsake/
(the `--dotfiles` flag matters; without it Pages silently serves an old build).
