# Can a fixed Wi-Fi receiver flag movement?

A walking phone gives a route relative to a starting point. Device-free sensing replaces that moving sensor with fixed radio links. The first question here is deliberately small. Does variation on one link distinguish a volunteer walking across it from a quiet control on another trial?

## Evidence and limits

- A receiver reports aggregate signal power (RSSI) in dBm. Reflections can reinforce or cancel each other. A moving object can make a particular link stronger or weaker. A single power value is ambiguous across positions. Wilson and Patwari demonstrated [motion imaging using variation on many links](https://arxiv.org/abs/0909.5417) in a 34-node experiment. Their results do not establish accuracy for one laptop or a consumer router.
- Channel state information (CSI) describes the channel in more detail, across frequency components. [Espressif's ESP-CSI project](https://github.com/espressif/esp-csi/blob/master/README.md) offers a route to controlled CSI acquisition on compatible hardware. Keep this as an optional next experiment. Ordinary phone scan results and a hub round trip do not supply CSI.
- This repository has a single-link experiment. The desktop scorer uses labeled windows and reports errors. There is no evidence here for identity, continuous occupancy, device-free room localization or reliable detection of a stationary person.

## Run one supervised trial

Use a private test area where everyone present agrees. One volunteer walks without a device. Keep a Mac connected to Wi-Fi in a fixed position. Have an observer relay the cues without crossing the path. Keep the access point, laptop angle, doors and network load as stable as possible. Stop if someone enters unexpectedly.

```sh
swift lab/Receiver.swift --record > trial.csv
```

The recorder sends instructions to the terminal and writes only seconds, trial number, label and dBm to the CSV. There is one quiet baseline and a shuffled sequence of three still and three walk trials. Each prompt has a four-second transition, followed by 16 readings about half a second apart. The recorder aborts on channel changes or an invalid reading. It cannot distinguish same-channel roaming or detect every cached reading.

Open **Motion research lab** in the app, paste the CSV and select **Score trial**. Use the synthetic example to check the scorer without hardware. Delete the local CSV after review if you do not need to keep it.

For each window, drop one maximum and one minimum, then measure the remaining range. Flag motion when the range reaches the larger of 3 dB and the baseline range plus 2 dB. This unvalidated threshold is fixed before the scored windows. Report flagged walks / all walks and false alarms / all still trials separately. A flat trace, incomplete run or missed cue is inconclusive.

## What would justify another phase?

Repeat on different days with new quiet controls and the same preselected rule. Keep entire days separate when tuning. Add quiet-room negative trials with doors moving, changes in traffic and a fan, then a volunteer sitting still. Log failures, missed scans and false alarms alongside successes. Check whether there is any reproducible improvement over predicting the majority class.

Only if those checks show a repeatable effect, compare multiple fixed links with known positions against the same labeled controls. Use held-out rooms, record false positives per hour and retain an unknown state. Any subsequent CSI study needs its own hardware, consent and validation. No passive monitoring runs as part of ordinary WalkTrace walks.
