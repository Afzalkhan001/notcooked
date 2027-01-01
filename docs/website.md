# Website

`apps/site` builds the public website: a short home page, one page each for the rules, the system design, agents, what goes wrong, the results and questions, and a "not found" page. The rules, findings, scores and comparisons are read from NotCooked and `bench/` during the build, so they change when NotCooked does. The numbers about reported problems come from `docs/research.md` and `docs/research-attacks.md`, the wipe guard message from the real hook, the first-run results from `bench/sets.json` and "Measured so far" in `README.md` (the site leads with the last set in the file), and the token counts from `bench/context-results.md`. The build stops if it can no longer find one of them, or if a link on the site goes nowhere.

The build also makes the download, `notcooked.zip`, from the files in `plugins/notcooked`. After changing NotCooked, run `npm run build:plugin` first, or the download holds the old version. `npm run release` stops if the download does not have every rule on the site, or if the text about a test set is not written yet. The same files always give the same zip.

A new rule appears by itself, under "More" on the rules page. To put it in a group, add its name to `GROUPS` in `src/lists.mjs`.

## See it on your computer

```powershell
npm run build:packages
npm run build -w notcooked-site
npm run preview -w notcooked-site
```

Then open http://localhost:4173.

## Publish it

The site is at https://afzalkhan001.github.io/notcooked/. To publish a change, push it, then open Actions > Website on GitHub and choose Run workflow. It never runs by itself. The steps below are for setting it up somewhere else.

1. Put the repository on GitHub.
2. Fill in both values in `apps/site/site.config.json`:
   - `url`: where the site will live, such as `https://example.com` or `https://OWNER.github.io/notcooked`
   - `repository`: the GitHub owner and name, such as `OWNER/notcooked`. The install commands and links use it.
3. Choose where it is hosted.

**GitHub Pages:** in the repository, open Settings > Pages and set Source to "GitHub Actions". Then open Actions > Website and choose Run workflow.

**Any other host:** run `npm run release -w notcooked-site` and upload the contents of `apps/site/dist`. It is plain files with no server. Set `404.html` as the "not found" page.

`npm run release` stops with a message until both values are filled in. That is on purpose: without them, the install commands and the picture shown for shared links would not work.

## Change it

| File | What it holds |
|---|---|
| `build.mjs` | Collects the data and writes the pages |
| `src/home.mjs` | The home page, and where its old parts have moved |
| `src/pages.mjs` | The pages for agents, what goes wrong, results and questions |
| `src/prompt.mjs` | The prompt that has an AI agent install NotCooked |
| `zip.mjs` | Packs the download |
| `src/lists.mjs` | The rules page and the system design page |
| `src/motion.js`, `src/shaders.js` | The moving picture |
| `src/style.css`, `src/site.js` | The look, and the buttons and search |
| `src/share.png` | The picture shown when someone shares a link |
| `samples/transfer-service` | An insecure example used on the design page. Do not fix it. |

**The moving picture.** Each point is one character of the sample shop's source code, drawn with WebGL and no added packages. A section with `data-scene` is one chapter: `motion.js` has a shape and a camera position for each name, and moves the points from one to the next as the page scrolls. `data-ground` sets the chapter's colours. The broken encryption rings come from the build.

Visitors can pause it. If their computer asks for less motion, each chapter is a still picture. Without WebGL or JavaScript the page still shows all of its text.

The label colours (red, orange, yellow, light blue) mean critical, high, medium and low. Do not use them for other labels.
To redraw the share picture after changing the home page, build, run `node apps/site/share.mjs`, and build again. It uses the Chrome or Edge on your computer.

The fonts are Mona Sans and Martian Mono, both under the SIL Open Font License. The licences are in `src/fonts` and are published with the site.
