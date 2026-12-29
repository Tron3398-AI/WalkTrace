# WalkTrace field guide

WalkTrace pairs a carried iPhone with one computer on the same home network. Walk once to create a map, then use **Track me** from a place you visited. The iPhone and the Mac share one floor plan, live 3D scene and Wi-Fi measurements. The project runs independently of other home systems and uses no gateway-specific API.

## Capture a photo tour with WalkTrace 0.6.0

A photo tour adds full camera images to the usual LiDAR walk. **Scan a room** still works on its own. Photo tours require a LiDAR iPhone, the native app, and the native Mac hub. For a new Mac, install the local renderer once in the repository root.

```sh
python3.12 -m venv .local/renderer
.local/renderer/bin/python -m pip install -r scripts/requirements-tour.txt
```

1. Start the hub with `npm run native`. Open the [dashboard](http://127.0.0.1:4199/), pair the phone, then open [Photo tours](http://127.0.0.1:4199/photos) on the Mac. A trusted phone connected by cable can also pair with `npm run native -- --pair-usb --wait-unlock` during the first 15 minutes. The camera waits for you to begin.
2. Stand near the center, hold the phone upright and tap **Scan a photo tour**. Face a landmark such as the desk. Keep the lens over one spot as you turn. Center the target and pause at each angle. Follow all three rows of 12 targets, first level, then toward the ceiling, then toward the floor. Red targets mark weak captures. Improve the lighting and keep the lens steady. Tap **Walk** to end a stop early.
3. The phone switches to walking capture at 36/36. Move slowly around the chair or toward a doorway. The live mesh shows white for unseen, amber for one observation, green for another viewpoint, and red for weak coverage. Aim into gaps from a new position. At a spot about 1–2 m away, tap **Start 360°**. For a quick test, two complete stops with a short walk between them are enough to make a comparison. Keep the same scan running as you pass between rooms.
4. Name the room and check that you have saved views for **Track me**. Tap **Save map** and leave WalkTrace open until the queue empties. Compare the photo count on both screens. If you restart the app or pair again, choose **Resume** and **Send to Mac** to transfer waiting photos to your current Mac.
5. Choose **Build tour** on the Mac. Use **360° stops** for the sharpest view. Drag to look, scroll to zoom, and select stops on the mini-map. **Walk** uses WASD or arrow keys and Q/E for height. **Dollhouse** orbits the cutaway. **Original photos** lets you inspect the underlying capture. If photos arrived during processing, choose **Rebuild tour**. Interrupted tracking can split a tour into separate segments.
6. **Compare old scan** appears when the previous tour comparison exists at `.local/comparison/Compare.html`. Select a previous angle such as **First view** or **From the door**, turn the new view to match, and drag the divider. The old rendering is on the left. Alignment is manual because independent scans have separate coordinate origins.

The live preview and Track Me keep their existing measured references and limits. Photo tours store additional photos until space runs low. Stationary shots request high resolution when supported. Walking shots, heat or camera fallback can use regular AR frames. The phone saves calibration and raw depth with confidence where available. The Mac stitches a panorama for each stop and fits the colors, opacity and size of small 3D splats to overlapping observations. This processing runs after **Build tour**. Dark patches, double edges, or gaps in the walk can occur when views are missing or the camera moves during a turn. A complete direction count cannot establish coverage behind furniture.

**Privacy and storage.** Only scan spaces you have permission to record. Full images may include people, screens and areas without depth. The app stores waiting shots in its protected local outbox until the paired Mac acknowledges each encrypted upload. The phone reserves about 600 MB and the Mac about 500 MB when accepting photos. Allow additional space for rendering. The Mac stores unencrypted originals and derived views under `.local/photo-tours/<scan-id>/` with local access permissions. Deleting a phone map leaves the transfer queue and Mac archive intact. Keep these folders private. The dashboard serves photos on loopback only.

## Scan with the installed iPhone app

The full scanner uses a LiDAR iPhone, the installed WalkTrace app and a Mac on the same home network. Keep the Mac awake. The native app does not require an Expo login.

1. Double-click **Start WalkTrace.command** or run `npm run native` on the Mac. On the iPhone tap **Scan the Mac QR** and point it at the [local dashboard](http://127.0.0.1:4199/). Allow Local Network and Camera. If the screen already says **Mac connected**, skip pairing.
2. Stand near the middle of a room. Tap **Scan a room** and point the phone at a nearby wall. Look for **LiDAR**, a rising face count and green triangles on the phone. Check **Live 3D** on the Mac for colored surfaces. If the face count increases but surfaces stay at zero, check the connection to the Mac.
3. Turn slowly in place to measure the perimeter. The compass arrow points where the phone faces. Amber marks show missing directions and green marks show wall readings. Turn toward the amber marks. The small map leaves a gap wherever the scanner needs more readings. Tap **Create room** to enter a name and choose **Scan walls automatically**, or let the outline close and use **Name room**. The estimated area appears when the room closes.
4. For a partly open room or a hard-to-see boundary, select **Pin corners** instead. Aim the crosshair at a corner and tap **Pin corner**. If a corner is out of range, stand there and tap **Use my spot**. Continue in order around the room, then tap **Finish room** after at least three corners. Use **Undo** to correct a misplaced point.
5. Walk through the hall without ending the scan. Pause at recognizable doorways and furniture until the view count goes up. In the middle of the next room tap **Next room** and repeat. Use **3D** to rotate the reconstruction, **Map** for the route or **Wi-Fi** for measured coverage. Return to **Scan** to see the mesh.
6. Tap **Save map**. Saved scans with enough depth open inside the room. Tap **Next view** to step through captured positions. Use **Spots** to jump directly to a recorded viewpoint on a floor plan or choose a room with saved views. Use **Overview** to orbit or **Walk inside** to return. To test location, return to an earlier spot, tap **Track me** and face a recorded landmark. Look for a blue dot, the room or nearest room, and estimated local X/Z coordinates. A blank wall can supply depth but may have too few features for location matching.

In **3D**, the grid shows nearby depth readings in eight directions. The top, middle and bottom rows correspond to aiming high, level and low. A blue outline follows your aim. Gray means there is no usable reading in that direction here, amber means fewer than half the depth samples were usable and green means at least half were. Try a different angle on gaps. Green can still include holes in the model.

### Compare the AI preview with measured depth

To revisit an existing walk, open it on the paired iPhone and tap **View on Mac**. Keep the app in the foreground as the surfaces arrive. The Mac rebuilds the preview from saved measurements and masked textures and returns it to the phone. You can do this without scanning again.

During a scan, open **3D** on the iPhone or **Live 3D** on the Mac. In **Color** and **Solid**, tap **Measured** to hide corrections without moving your viewpoint. Tap **AI** to bring them back. The Mac aligns up to eight nearby captures, combines consistent depths, blends colors and uses a small neural network to estimate depth in narrow gaps. The enhanced viewer also extends surface edges slightly to hide thin cracks. **AI · 12 filled** counts 12 previously empty depth samples across the surfaces. Several captures can show the same spot. Edge extensions do not count as filled samples.

New LiDAR scans retain the native depth grid alongside the smaller grid used for location matching. Older scans retain their original resolution. The live camera can supply color cues unavailable in a saved walk. Large gaps and obscured objects can remain incomplete. Check **Measured** before deciding to revisit a spot.

Estimates can be wrong. The green **Scan** mesh, coverage guide, room boundaries, Wi-Fi map and **Track me** use original observations. Saving a map keeps its measurements and landmarks separate from the temporary preview. An [offline 3D replay](validation.md#walktrace-050) is a separate file that includes the enhanced view and should be kept private.

### Fill a white gap

During a live scan, aim the iPhone at the gap and pause for about a second. WalkTrace checks for missing depth even when you return to a previously recorded angle. For a small patch, tap **Rescan** in **Scan** or **3D** and keep the phone steady. This uses the center of the phone camera. Dragging the 3D model only rotates the preview.

If you see **No new detail** or **No clear depth**, take a small step sideways, aim back into the corner and try again. Keep both walls in view. A new measurement uses a surface slot and leaves the earlier surface in place. Reflective surfaces, distant areas and objects hidden behind furniture can still leave holes.

If the gap is near the ceiling, tap **Full height** in the 3D overview on the iPhone or Mac. The usual cutaway hides the top of the room above 2.25 m. Tap again to restore it. You can also use **Follow phone** to check a corner from the camera position. Full height works on existing scans. Rescan requires an active scan with a free 3D slot.

### Record useful views

When you start scanning, pause until you see both a **View** and a **Surface**. If the photo arrives first, keep the phone aimed at the same landmark. WalkTrace can replace that early reference with a photo and depth readings from the same later capture. This helps **Track me** place you when you return a little to either side.

Watch the two counters on **Scan**. Surfaces build the colored 3D model. Views are the landmarks **Track me** can recognize. With the 0.4.11 app and hub you can save up to 144 of each on a walk. If one fills up, the other can still grow and Wi-Fi measurements continue. When both are full, save this walk before starting another. An older hub supports 96 of each. Update both before opening a larger scan.

If Wi-Fi drops, keep the scan open and return to coverage. **Restoring 3D** on the Mac shows how many recorded surfaces have come back. You can keep walking during recovery. Wait for the message to clear before exporting. Sweep any area you passed while disconnected again, since new camera views need a connection. If you restarted the hub, save the walk on the phone and pair with the new QR code.

At a doorway, keep the phone steady as you cross. WalkTrace uses the camera position when the image was taken, even if the Mac replies after you have entered another room. To see below a table or shelf, lower the phone and pause so the new angle can be captured.

Walk all the way through each doorway with tracking active. The route and floor plan use that crossing to leave an opening for **Walk inside**. A gap in the route means tracking was interrupted. After it recovers, walk back through the doorway if the wall is still closed. The opening uses an estimated width. The measured 3D surfaces stay intact.

If you see **Sparse depth**, hold the same view for a moment. WalkTrace can try twice more and replace the surface when the new reading fills gaps and preserves coverage across the image. If the warning persists, move closer to a textured wall. Sweeping up too quickly can blur a landmark just as turning sideways can.

Starting with 0.4.9, the iPhone uses several LiDAR readings in each small patch to steady flat and sloping surfaces. At a sharp edge it keeps the center reading. A missing center stays empty in recorded depth. **Track me** continues to use that depth. Old scans still work.

The **3D** overview widens as new walls come into view. Drag or zoom to keep your own viewpoint while scanning. Tap **Fit** to show the whole scan and resume automatic framing. Reduce Motion makes large adjustments immediate.

On live walks the 3D viewer receives position updates independently of surface loading. If tracking breaks between screen refreshes, **Follow phone** skips the animation across the gap.

When the wall has scattered gaps, the viewer checks nearby measurements for a consistent slope. It can steady an existing point on that slope. In **Measured**, empty pixels stay empty. For a cleaner scan, pause where nearby furniture meets the wall, then take another view from the side.

While you pan or walk in **3D**, WalkTrace temporarily simplifies flat patches. It keeps the measured outline of each patch, including gaps around missing depth readings. Pause the view to inspect the full mesh.

Keep some of the previous view in frame as you turn. On new scans the Mac compares overlapping surfaces and evens out small brightness changes between views. It skips the correction if the depth, color or visible area disagree. When you zoom out, tiny holes in a surface can make its edges look dark. The hub uses measured colors around each small gap to reduce this effect. The original depth stays open. Previously saved textures stay as recorded.

The automatic outline follows the measured points. When all four walls have enough evidence, WalkTrace fits straight edges and intersects them at the corners. Otherwise, finish the turn so the scanner can follow an irregular boundary. Check the outline before leaving the room, especially at a wide opening or an alcove. This floor plan is separate from the measured 3D mesh.

The [native module](../phone/modules/walktrace/ios/Scanner.swift) uses a single ARKit world-tracking session for motion, [scene depth](https://developer.apple.com/documentation/ARKit/displaying-a-point-cloud-using-scene-depth) and mesh reconstruction. The Mac projects aligned depth and color into surface tiles. Automatic outlines estimate a perimeter from measured returns at several heights. Furniture, openings, glass and distant walls can affect the outline. Manual corners describe the floor plan. The floor and wall heights in that plan are schematic. Older walks with no depth or corners require a new scan to capture surfaces. Starting one keeps previous saves.

### Find your spot again

Open a saved walk, stand at a different spot you mapped and tap **Track me**. Face a familiar view, ideally a doorway and something closer to you. Wait for two camera checks. If the view is uncertain, the iPhone and Mac can ask you to tilt up or down toward the angles you recorded or turn left or right. Keep your feet in place, follow the number of degrees shown and pause when asked. If a familiar wall fills the screen, include a second object at a different distance. Similar walls can appear in more than one room.

When a match takes too long, the dot clears. Hold still and let the phone take two new views. For a rough room hint, the phone looks for at least three recent magnetic and network readings together near the same spot. Moving away or losing the connection clears the old evidence. A hint alone cannot place the dot.

If the dot would travel through a mapped wall into an adjacent room, WalkTrace can hide it and ask for another view. Face a familiar landmark in the room you are in. If the opening is missing, check that your original walk crossed the doorway without a tracking interruption.

At a recorded crossing shared by two room outlines, the result can say **Doorway · Kitchen / Office**. When you move into one room, the label follows the estimated position. Outside the outlines, **Closest room** describes the nearest mapped area while the dot stays at the estimated position.

When the phone is steady and the first depth match is strong, WalkTrace can request the next view sooner. Keep the phone facing that spot until you see the dot. The same camera frame cannot count twice.

With LiDAR in both views, WalkTrace now waits for matching 3D landmarks. If you see **Waiting for LiDAR**, hold the phone still facing nearby furniture. A new reading starts a fresh pair of camera checks. If the best photo was taken before LiDAR started, Track me checks nearby depth views in the same room. Follow the turn or tilt prompt if the app needs another angle. In areas recorded only with the camera, **Closest view** can still show the earlier camera position. Choose a view with visible features at different distances for a stronger location estimate.

For both new and saved LiDAR views, the Mac checks the slope of nearby surfaces when locating a visual landmark between depth readings. If the first comparison finds too few matching 3D points, the Mac also looks for the saved landmarks in the current view. When the depth readings are sparse, the Mac can check the same photo once more at a larger size. Keep the phone still. The dot still needs agreement between two separate captures. These estimates are only used for matching. Gaps in the saved mesh stay open.

When the usual depth check falls short, the Mac can use a few more landmarks if the photos agree on their location in both directions. Keep some nearby and distant features in the frame. This also works with existing LiDAR maps.

A shared picture or cabinet can make two rooms look alike. Include a bit of the room beyond it. The hub checks those background details and can reject a view if the position depends too much on a foreground edge. This can take extra looks. In an empty room, or one with identical furnishings, it can still miss or mistake a location. If the dot stays hidden, try facing another part of the room you recorded. The direction cue alone never places a dot.

### Show a saved scan on the Mac

In **On this iPhone**, open any saved walk. Choose **View on Mac**. The phone shares the floor plan, recorded poses, textured geometry and measured cells through the paired connection. It leaves the camera, sensor polling and position matching off. A scan with no recognizable features can still be shared. Leave WalkTrace in the foreground while exploring.

On the [dashboard](http://127.0.0.1:4199/), wait for the surface count to finish. Select **3D model → Walk inside → Spots**. Tap a green position on the floor plan, or choose a room. The viewer opens at a recorded camera position and heading when available. Use **Next view** for other angles at the same spot. Return to **Overview** to rotate. Choose **Wi-Fi** and click a measured spot or choose **Best** or **Worst** to inspect the value, probe count, room if known, and map coordinates. Each metric ranks its own observations. For example, less delay is better and higher signal power is better. Variation needs two successful probes per cell on new walks.

Tap **Stop sharing** to clear the dashboard. Moving the app to the background also stops sharing. If the connection drops, the dashboard hides the preview after about 3.5 seconds. Close separately opened replays and remove any unneeded exports yourself. A replay or file is an independent copy.

### Reopen an exported walk

On the Mac, choose **Save .walktrace** while a complete map is shared. Later use [Open a .walktrace file](http://127.0.0.1:4199/replay) on the dashboard. Drop the file or choose it from this Mac. This reader works without the phone and keeps the selected map in the current tab. It neither uploads the file nor imports it into browser storage.

New exports include measured Wi-Fi cells, room polygons, and saved camera positions and directions when available. Choose a room or **Next view** in the replay to stand at a recorded spot. **Layout** shows the room plan. Older files still open with the data they originally contained. The route clock uses approximate pacing. Recognition features stay on the phone and are shared with the paired hub only for matching.

### Watch the reconstruction while walking

In WalkTrace 0.4.1 and later, choose **Live 3D → Follow phone** on the Mac or **3D → Follow phone** on the iPhone. The control appears once the phone is sending camera poses and there are surfaces to see. Turn or tilt the phone to see the corresponding part of the reconstructed model. A gap can mean the measurement is still arriving or that the angle needs another pass. Choose **Overview** to see the entire scan. Use **Scan** on the iPhone to pin corners.

During a scan the dashboard shows the current coordinates, the room outline you are in and a scan tip. Select **Wi-Fi at this spot** to open the matching heatmap cell. The reading summarizes measurements for that half-meter cell. Outside a measured cell the dashboard leaves the reading empty. The display gives priority to signal power if available, then link quality, then delay or missed probes.

During **Track me**, Follow phone requires a current depth match with a known direction. With WalkTrace 0.4.15 on the Mac and iPhone, the view lines up with the saved scan even if you started holding the phone higher or lower. Two captures must agree after accounting for your movement. The viewer returns to Overview if tracking drops. Unknown positions and closest-view matches cannot supply the live perspective. Recorded views are still available in **Walk inside** after you save.

### Compare Wi-Fi by room

Open **Wi-Fi** on a live walk or saved map. Choose a metric, then **Rooms** on iPhone or **Compare rooms** on the Mac. Select a room to highlight its worst measured spot for that metric. The colors use the same thresholds as the map. Each spot counts once, so a long pause at the doorway won't outweigh the rest of the room. Gray means the spot is missing a reading for this metric. A room with no probes has no score. Hallway spots outside the outlines appear separately.

A half-meter square can cross a wall. WalkTrace separates the samples on either side when you finish an outline. Moving a wall in a saved copy updates its measurements too. The phone uses the position and link rating from the start of each probe and skips readings interrupted by a loss of tracking. Use **Missed** to see unanswered probes. **Signal** requires a separate access-point power measurement.

### Inspect a scan

**Color** shows the textured mesh for the selected depth source. **Solid** joins overlapping observations into a shaded surface. **Layout** shows the estimated floor and walls with room labels. Use **Path** to overlay the route in the 3D overview. **Fit** recenters the model. During motion the viewer simplifies flat areas for speed and restores full detail when you stop. In 0.4.17, **Follow phone** holds the camera steady through tiny sensor fluctuations. Slow turns still accumulate, and each new surface can appear while the phone is steady. This affects only the 3D display. Saved maps retain their original geometry. The saved model can be viewed offline. The Mac is needed to collect new surfaces or test a position.

If a reading improves while you hold still, the viewer keeps the old surface visible until its replacement is ready. In **Solid**, you can keep rotating the model while the next one is built. If a rebuild takes a moment, **Updating solid model** appears. New measurements can keep arriving during the update. The updated viewer also filters depth on each original camera ray so the color stays aligned near gaps. This works on existing scans that contain calibrated depth, without rewriting the saved measurements.

On the installed app, keep some distance from the subject. If the close-up warning appears, give the camera a wider view of the room. After measuring the perimeter, tilt the phone slowly up and down to capture the floor and the higher parts of walls. Revisit gaps from a different angle. Stay aware of obstacles and avoid walking backward.

Version 0.3.2 uses the original depth grid and calibration for new surfaces, preserving depth in millimeter units. This describes how measurements are stored. Actual accuracy depends on the sensor and the scene. Where available it also saves a color texture up to 384 × 288 for a 96 × 72 depth grid. Unobserved pixels are masked before compression. Older scans can recover geometry from matching saved depth frames when opened, but cannot gain higher resolution camera textures. The original is left intact.

### Install or update on a development iPhone

Use Node.js 22 or newer, Xcode with an iOS SDK, CocoaPods, a signing team, and a paired iOS 17+ LiDAR iPhone in Developer Mode. From the repository root run `npm ci`, `npm ci --prefix phone` and `npm run install:ios`. Select the physical device and configure signing if requested. Keep the bundle ID and team the same on updates to retain the app's data.

If a signed Release build is already staged for this iPhone under `.local/device-build/Build/Products/Release-iphoneos`, connect the unlocked phone by USB and double-click **Update WalkTrace iPhone.command**. The updater checks the signed build against this checkout, checks the development profile and the app already on the phone, checks for active scans, and installs in place. It opens the app and the dashboard. Scan the Mac QR if prompted. Run `node scripts/update-phone.mjs --check` to check the local package without contacting the phone. A new checkout or expired profile needs a signed build through Xcode.

For direct pairing, quit WalkTrace when idle, connect one unlocked trusted development iPhone over USB and start the hub with `npm run native -- --pair-usb`. The Mac passes a temporary code to this launch. The camera starts only when you choose a scan or location check. You can unplug after pairing. After quitting or restarting the hub, use the current dashboard QR to reconnect.

## Expo Go without LiDAR

On a Mac with Node.js 22 or newer, double-click **Start Expo WalkTrace.command**. Keep the terminal open. The launcher opens the [local dashboard](http://127.0.0.1:4199/) and reuses an existing hub if it finds one. For manual setup run these commands from the repository.

```sh
npm ci
npm ci --prefix phone
npm run login --prefix phone
npm run iphone
```

Skip login if already signed in. On a physical iPhone use the [same Expo account](https://docs.expo.dev/troubleshooting/expo-go-sign-in-required/) in [Expo Go](https://apps.apple.com/app/expo-go/id982107779) and the Expo CLI on the Mac. Account setup in a web dashboard alone does not sign the CLI in. The login command starts the browser flow. You do not need to create another Expo project.

1. Connect both devices to the same trusted network. Keep the Mac awake. Scan the QR with iPhone Camera, open Expo Go and allow local network access. If WalkTrace asks to pair, scan the same QR from inside WalkTrace. A restart creates a fresh code.
2. Tap **Map my home** or **Map a new walk**. Allow Camera and Motion & Fitness. Hold the phone upright, facing forward. Start with a doorway or bookshelf in good light. Pause until the first green dot appears. Each dot is a view usable for later comparison.
3. Tap **Name room** as you enter. Slowly sweep across details at different heights. Pause when you turn, then walk forward with overlapping views. Keep the scan running through halls and doorways. Check **3D** to see the reconstruction and angle guide instead of the viewfinder. The camera stays active while scanning. Watch your surroundings as you move.
4. In Expo Go, add walls with **Trace a room**. Stand near the center, point the ring where the floor meets the wall and rotate in place until **Save room** activates. A full sweep measures each angle automatically. Set the actual lens height and step length under **Measurements and pairing** for a better scale. A flat floor, visible wall bases and a level portrait grip help. Walls are optional for recognizing a view.
5. **Save map** keeps this scan on the phone. A route without recognizable views can still be saved with **Save route**. Open **Edit room** to rename an area or move a corner in 10 cm steps. **Save a copy** preserves the original.
6. Return to a different recorded spot, tap **Track me** and hold the phone facing a familiar landmark. The app samples the available sensors and turns on the camera automatically. If asked, turn slowly in place. A match shows the estimated room or closest room, local X/Z coordinates in meters, and a blue dot on the phone and Mac. **Stop locating** ends sharing.

For a first test, map two rooms and the connecting hallway. Return to the first room from the second one. See [the validation checklist](validation.md) for testing actual accuracy.

### What the map means

- **Map** shows the route, outlines and saved camera positions. A tentative area uses magnetic and link readings only when at least two named areas can be distinguished. It never supplies a precise position. A blue dot during lookup requires two recent, spatially consistent camera matches. Blank, ambiguous or stale views clear the estimate. The circle is a visual cue and has no calibrated error bound. **Closest view** places the dot at a matched reference. **Depth estimate** uses aligned depth landmarks. When two fits agree on rotation and position, the dot follows short movements using the phone’s current AR pose until the next camera check. When nearby objects shift against the back wall, the hub can also check whether matched features line up in 3D. It rejects conflicting room matches. A missed check, lost tracking, excessive movement or timeout clears that estimate. No return check alters your saved walk.
- **3D** shows reconstructed geometry with optional route and layout views. Drag to orbit. On a saved map choose **Walk inside**, drag to look and hold the arrow controls to move. On the Mac use **Live 3D** or **Open 3D replay**. A replay is a snapshot. WASD and arrow keys are supported. Crossed walls and detected doors create openings.
- **Wi-Fi** shows measured cells along the walk, including halls. Green means better for the selected metric. Blank areas have no data. Delay is the median round trip to this Mac. Variation is the median absolute deviation in milliseconds. Missed is the fraction of unanswered application probes. These measurements include network and software delay. The iOS 26 **Link** layer uses [Apple’s link-quality categories](https://developer.apple.com/documentation/network/nwpath/linkquality-swift.enum) when reported by the native scanner. **Signal** needs an independent reading in dBm.
- Expo Go uses motion and step length for relative coordinates. It can triangulate sparse colored points from overlapping camera views with enough sideways separation. A turn in place alone supplies no baseline. A visual fix uses a nearby matching saved camera position. Direction changes, step estimates, unfamiliar angles, lighting and similar-looking rooms affect results. The map has one level, up to 16 outlines and 96 learned views. Save before continuing with a separate map. Neither absolute accuracy nor a complete reconstruction is guaranteed.

## Optional measured signal power

An ordinary iOS app has [limited Wi-Fi information](https://developer.apple.com/forums/thread/721067). The Mac's own Wi-Fi reading would describe the Mac. For real power samples use an existing, authorized access-point collector measuring the carried phone. Set `WALKTRACE_RSSI_FILE` to an absolute JSON file outside this repository and `WALKTRACE_DEVICE` to the matching local alias when starting the hub. The collector must update the file with a fresh Unix timestamp in milliseconds, for example the following schema with an illustrative expired timestamp.

```json
{"device":"carried-phone","at":1700000000000,"dbm":-62}
```

Only matching samples up to two seconds old count. This is power observed by the AP for that client. The file reader cannot collect readings from a router by itself. With no collector, the dBm layer remains unavailable. No credentials or specific router brand are required for ordinary mapping.

## Data and recovery

- Map only with permission and tell everyone present when recording. In the current phone app the Mac processes temporary camera frames, descriptors, depth, motion, room names and derived measurements locally. The phone retains saved descriptors, colored geometry, camera-derived surface textures, available depth grids, paths, room annotations and sensor observations. Textures may include recognizable objects or people. Treat these as sensitive. The app removes temporary Expo JPEGs after encoding. **Delete** removes a selected phone map. Delete copies and exports separately.
- The QR contains the session key. Keep it private. Phone telemetry, views, probes and responses use AES-GCM. The Expo manifest and bundle travel over local HTTP and include project and account metadata. Use a trusted LAN. TCP 8082 is the phone gateway. Metro runs on loopback 8083. The local browser listens on loopback 4199. Avoid port forwarding. Use one hub at a time. If necessary run `npm run iphone -- PRIVATE_IPV4` to select the Mac interface. Check local network permissions, clock sync and guest network isolation.
- A stale location disappears after about 3.5 seconds. The hub clears the route from memory after about 30 seconds without updates. Inactive visual state expires within about one minute. Backgrounding stops the phone session and attempts to save the current walk. After a hub restart, scan its new QR. Open a saved map and tap **View on Mac** to share it, or **Track me** to request a live estimate. Stop the hub with Control+C. Close open replay snapshots when done.
- **Save .walktrace** creates an unencrypted viewer export of the shared route, geometry, surface textures, room outlines, room markers, camera poses and available Wi-Fi measurements. The dashboard samples the route. With both ends on 0.4.3 it retains the measured cells from the last 8,000 observations. Use the updated viewer to open larger exports. Replay timing is approximate. Keep the phone map for recognition. The standalone viewer (`npm start`, [port 4198](http://127.0.0.1:4198/)) opens with a simulated apartment. Use **My walks** to import your own export.

## Other projects in this repository

The following earlier clients use a separate interface and storage. For the guided iPhone app use the instructions above. [Device-free research](research.md) covers a supervised experimental motion scorer. The live map tracks a participating phone. Device-free positioning has not been demonstrated.

### Earlier iPhone WebView scanner

1. Use a Mac with Xcode and the iOS SDK. Run `npm ci` and `npm run build` from this directory. Open [WalkTrace.xcodeproj](../ios/WalkTrace.xcodeproj).
2. Set your signing team and a unique bundle ID. Choose a physical ARKit-capable iPhone running iOS 17 or newer. If your profile lacks Access Wi-Fi Information, remove that optional capability and leave Wi-Fi observations off. Camera capture and the optional local hub are separate.
3. Choose **New walk** and give it a name. Start near the center of a well-lit room. Slowly scan the floor, corners, furniture and doorways from multiple positions. Mark the room, walk through the door and keep overlapping views of the previous space. Finish near a recognizable landmark.
4. Open **3D map** and **Walk**. Depth is enabled only on supported devices. The capture budget is 150 selected frames, up to 480 pixels wide, with depth downsampled to 80 columns. Watch for gaps and use short walks.
5. If saving the camera reference succeeds, **Locate phone → Use camera** attempts to align another visit. Start near the final landmark with similar lighting. The AR reference stays on the original device.

Apple documents [scene depth](https://developer.apple.com/documentation/arkit/ardepthdata) and [saving world data](https://developer.apple.com/documentation/arkit/saving-and-loading-world-data). The ordinary [current Wi-Fi network API](https://developer.apple.com/documentation/networkextension/nehotspotnetwork/fetchcurrent%28completionhandler%3A%29) provides connection information under qualifying permissions. This app requests precise location only for optional connection observations. It never treats a network identifier as signal power. For a measured layer on iPhone, pair a local hub for round-trip time or add independently measured dBm values from **Tools**.

### Android

Use a current Android System WebView, Android 10 or newer, JDK 17, Android SDK platform 35, Build Tools 35.0.0 and zip. Set `JAVA_HOME` and `ANDROID_HOME`, install the Node dependencies and run `bash android/build.sh`. The script bundles the viewer and generates a local debug key under `.local/`. It verifies the signed `dist/WalkTrace-debug.apk`. This is a development build.

Measure your stride over several steps. Hold the phone flat with its top edge forward. Grant physical activity for automatic steps and use manual turns if needed. To collect signal measurements, turn on Wi-Fi, Location and precise location permission, then opt in before recording. Pause at each marked spot for a fresh scan. [Android throttles scans](https://developer.android.com/develop/connectivity/wifi/wifi-scan). The app requests one every 31 seconds and listens for updated results. A radio sample may arrive long after the next footstep. Missing measurements stay blank.

On a return visit choose **Locate phone → Use Wi-Fi** on the saved walk. The matcher needs two or more shared radio identifiers. It compares signal levels, penalizes missing observations and rejects weak or geographically inconsistent matches. A live estimate expires after eight seconds. Room labels are based on proximity to your markers. This is a heuristic with no calibrated accuracy.

### Optional UDP hub for the earlier clients

On a trusted home network, start a single-phone session on a computer with Node.js 22+.

```sh
npm run hub
```

Open [the dashboard on that computer](http://127.0.0.1:4199/). On the phone, expand **Share with a local hub** in **New walk** or **Locate phone** and paste the printed pairing code. Allow local network access. Leave the code blank for offline use. If the computer has several interfaces, use `npm run hub -- PRIVATE_IPV4` with the address reachable from the phone. Both clocks should be within ten seconds. Guest network isolation can block direct traffic.

The pairing code contains a random session key. Keep it private. The phone sends encrypted coordinates twice a second to UDP port 4200, along with time, source, route segment and a temporary session ID. No photos, room labels or radio identifiers are sent to the hub. Its browser dashboard listens only on loopback. The hub holds at most 1,800 recent positions in memory. After updates stop it hides the marker after 3.5 seconds and clears the route after about 30 seconds. Stop with Ctrl+C to invalidate the key. Avoid port forwarding.

Walks, frames and measurements are stored in the device's WebView or browser storage. The app uses per-walk aliases for radio IDs. Treat the data as sensitive. **Tools → Delete walk** removes a saved recording. Exported files are unencrypted and need separate deletion. Only record spaces you have permission to map and let everyone present know when you are recording.
