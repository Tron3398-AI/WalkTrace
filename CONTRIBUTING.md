# Contributing to WalkTrace

Try a small change in [the sample apartment](src/demo.js), such as a second route through the same rooms. Check that the room list, route playback and Wi-Fi views agree.

Use Node.js 22 or newer and run these checks in the repository root.

```sh
npm ci
npm run build
npm test
```

For hub changes, stop any running hub, run `npm ci --prefix phone`, then run `node scripts/check-hub.mjs` and `node scripts/check-phone.mjs --native`. The latter simulates a phone. Describe device tests separately in your pull request.

Use generated scenes for examples. Remove photos, maps, device addresses, network identifiers and QR codes from reports.
