# WalkTrace

> [!IMPORTANT]
> **WalkTrace is under heavy development.** Room scanning, 3D reconstruction and indoor positioning are experimental. Expect frequent changes, occasional tracking loss and gaps in scans. [Report a bug](https://github.com/Tron3398-AI/WalkTrace/issues) with steps to reproduce it and keep personal scans private.

WalkTrace uses a LiDAR iPhone and a Mac to map rooms, replay your path in 3D and explore Wi-Fi measurements. Real scans can have missing surfaces, rough edges and uneven textures.

## Try the simulated apartment

The browser demo uses a hand-built floor plan and simulated Wi-Fi readings. It shows how the viewer works. Actual scans vary with the room, lighting and camera coverage.

Use Node.js 22 or newer. From the repository root, run

```sh
npm ci
npm start
```

Open [the local viewer](http://127.0.0.1:4198/). Press **Play** to follow the route, choose **Walk** to explore at eye level, or select **Wi-Fi** to see the simulated signal map. The demo runs without a phone or account.

## Capture your own space

The native scanner requires macOS, Xcode, CocoaPods, a signing team and a LiDAR iPhone with iOS 17 or newer. Use your own bundle identifier and signing configuration. Start in the repository root after installing the viewer dependencies.

```sh
npm ci --prefix phone
npm run install:ios
npm run native
```

Open [the hub](http://127.0.0.1:4199/), pair the phone and choose **Scan a room**. The [field guide](docs/guide.md) covers room boundaries, photo tours, locating the phone, exported walks and the Expo Go option.

**Privacy.** Maps can include room layouts, textures and network readings. Photo tours store original images on the Mac. Keep exports, pairing codes and the local capture folder private. Use the sample apartment when reporting a bug.

## Explore the code

| Area | Start here |
| --- | --- |
| Browser viewer and synthetic walks | [src](src) |
| Phone capture and ARKit module | [phone](phone) |
| Pairing, reconstruction and local dashboard | [hub](hub) |
| Reproducible checks and known limits | [Validation](docs/validation.md) |

Indoor positioning is experimental. Blank walls, reflections and repeated room layouts can cause the phone to lose its location.

## Contributing

See the [contribution guide](CONTRIBUTING.md) for a small first change and the checks to run.

Created by [Tron3398-AI](https://github.com/Tron3398-AI) · [MIT license](LICENSE)
