# WalkTrace validation

The target journey is to map rooms and a hallway continuously, leave the last recorded spot, and locate the phone while stationary at an earlier spot. The current build estimates relative positions on a single level. It has no measured accuracy for a real household yet.

## Reproduce the computer checks

From the repository root install dependencies with `npm ci` and `npm ci --prefix phone`. Stop the hub before the integration checks. For the Expo test the CLI must be signed in.

```sh
npm run build
npm test
node scripts/check-hub.mjs
node scripts/check-phone.mjs --native
node scripts/check-phone.mjs
swiftc -frontend -parse phone/modules/walktrace/ios/Scanner.swift
```

For the optional 3D browser regression test, use Python 3.9+ with Playwright and Chromium installed. Run `python3 scripts/check-render.py` after `npm run build`. It serves only synthetic data through a browser route and can run alongside a real scan.

The initial verification passed 53 automated tests and all three hub checks. The hub checks ran over local interfaces on one Mac. Both iPhone gateway modes decoded an actual pairing QR, exchanged encrypted payloads, verified an absent and then a simulated access-point reading, and mapped three generated scenes. After a simulated save and reopen, two changed views of the second scene located it while the last recorded position was in the third. A blank view removed the location. The test validated the dashboard route and the exported mesh. The Expo run also checked the iOS manifest and downloaded the application bundle. The storage tests used an in-memory substitute for Expo File. In the Mac browser, a simulated two-room model was checked in plan, heatmap, 3D overview and first-person views.

## WalkTrace 0.5.0

### Rebuild a saved walk locally

After installing dependencies, run the following from the repository root with a local copy of a calibrated iPhone map. Choose a new output filename.

```sh
npm run build
node scripts/rebuild-walk.mjs /path/to/walktrace-map.json /path/to/replay.html
```

Open the HTML file locally in a WebGL browser. It contains the route, room information, masked textures, measured surfaces and reconstructed previews. It is sensitive even after the hub stops. The command writes a new owner-readable file and leaves the input alone. Use **Spots** to pick a capture, then switch between **Measured** and **AI** at the same pose. Check thin cracks, furniture silhouettes and doorways in **Color** and **Solid**.

For a version comparison, use the same source walk, recorded camera poses, viewport size, field of view and layer. Count transparent WebGL pixels before compositing the background. Divide the sum by the total pixels across all poses. Edge extensions can hide cracks without adding a depth sample. Neither this ratio nor the filled count measures physical accuracy.

### Reconstruction and checks

The iPhone retains eligible samples at native depth resolution, up to 65,536 positions per mapping capture. Invalid readings stay zero. The Mac [fusion worker](../hub/fusion.mjs) projects original rays from up to eight nearby earlier captures into each view. It resolves the nearest surface per camera, combines agreeing returns, estimates supported gaps and blends low-frequency color differences while retaining texture detail. The native path limits the display grid to 128 × 96. Older calibrated grids keep their original dimensions. The enhanced renderer extends open mesh edges by at most 1.35 grid pixels or 35 mm, whichever is smaller. Only the measured grid and original visual landmarks feed matching. An enhanced tile never becomes evidence for a later tile.

- Run `node --test tests/fusion.test.js tests/refine.test.js` for occlusion, texture, depth, fallback and preview isolation checks. Run the native gateway check above for encrypted delivery and export isolation.
- Compile `swiftc phone/modules/walktrace/ios/DepthSampling.swift scripts/check-sampling.swift -o /tmp/walktrace-sampling` and run `/tmp/walktrace-sampling` for synthetic 256 × 192 depth input.
- The checked-in model runs locally in JavaScript. Optional regeneration with `python3 scripts/train-completion.py` uses CPU PyTorch and simulated scan lines only. Its held-out results describe synthetic data.
- To check new hardware captures, scan a short loop around a textured corner and an open doorway. Verify native depth dimensions in the saved file, replay the same route and check the doorway stays open. Test **Track me** at marked positions separately. Reprocessing an older grid cannot test the new sensor capture or establish location accuracy.

## WalkTrace 0.4.22

### Live depth preview on the Mac

The existing Mac vision worker runs [the preview pass](../hub/refine.mjs) once per accepted calibrated tile. The main thread continues responding to position and Wi-Fi updates. The worker projects up to three previous measured grids into the current camera, keeping the closest return per camera ray. Conflicts veto filling. It fits a 5 × 5 inverse-depth plane to original neighbors and uses a small neural network to estimate confidence for a missing center and the smoothing weight for a measured center. A measured sample can move up to 20 mm in the preview before the viewer's usual filtering.

Only enclosed components of at most five missing samples spanning at most three rows and three columns are candidates. The worker checks support, depth edges, residuals and contrast in the live photo. The mask for the original JPEG and its padding stay unchanged. Depth predictions never feed another prediction. Complex corners, glass, larger gaps, borders and occlusions still need another pass. A small object entirely missed by the camera and depth sensor can be indistinguishable from a hole.

The display correction uses one signed byte per sample plus two bytes per filled range. It travels beside the measured tile in the encrypted learning reply and in the dashboard's explicit preview request. The iPhone keeps corrections in a weak map keyed by the specific captured surface. Only the 3D viewer applies them, on a separate copy. Exports, landmark matching, recovery uploads, coverage, room boundaries and saved scans use the original measurements. Replaying a saved scan on the Mac recomputes previews without the original photo's contrast check.

### Reproducing the checks

- Run `node --test tests/refine.test.js` to check known geometry, conflicting frames, stale slots and matching. Run `node scripts/check-phone.mjs --native` with the local hub stopped to check encrypted preview delivery, measured exports and location checks.
- Run `npm run build` then `python3 scripts/check-corners.py` with Playwright and Chromium. In the 24 × 24 pixel center region of a synthetic wall, a 2 × 2 missing patch produced 576 colored pixels in AI, 456 in Measured and 576 again when switched back. The 12 × 12 gap required a new measurement. The test also covers Solid and the full height control.
- Run `node scripts/benchmark-preview.mjs` for the incremental cost. Across 80 warmed synthetic 96 × 72 frames on an M4 with Node 26.9.0, the pass took 2.75 ms median and 3.02 ms at the 95th percentile. The extra JSON was around 11 KB per affected frame. This excludes the original vision pipeline, wireless transfer and phone rendering.
- The moving textured fixture used four camera positions with 12% random dropout and ±12 mm simulated noise. It filled 2,543 of 3,215 missing samples. On the original measured rays, mean absolute world Z error after rendering geometry fell from 1.41 mm to 0.99 mm. These synthetic results cannot establish home scanning or localization accuracy.

### Model provenance

[Training](../scripts/train-depth.py) uses deterministic [generated examples](../scripts/depth-examples.mjs) of oblique walls, steps, narrow ridges, corners and curved relief. The 12-input network has two hidden layers of 12 and 8 units. It trained on 144,000 synthetic patches. The remaining 16,000 patches were held out. With a single-frame score threshold of 0.82, 4,666 of 7,913 missing centers passed the network alone and 97.6% of those were within 10 mm on that dataset. Runtime also applies geometry and visibility checks. The score threshold drops to 0.72 when a projected measurement agrees.

The checked-in [weights](../hub/depth-weights.json) run locally with Node. Retraining is optional with CPU PyTorch and Node. Run `python3 scripts/train-depth.py` from the root to regenerate the weights and print held-out metrics. Training uses no household images or scans.

### Physical check still needed

In a new room, pause at a textured wall, turn toward a door frame and sweep back across the same wall. Compare **AI** and **Measured** in **Follow phone**. Confirm the door stays open and the preview follows new measurements. Check a fresh **Rescan** can close a gap in Measured. Save the walk, move to another recorded spot and use **Track me** facing a known landmark. Compare the returned location against a marked physical position.
