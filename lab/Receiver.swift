import Foundation
import CoreWLAN

// One fixed, connected Mac. Send prompts to stderr so stdout stays a clean CSV.
func prompt(_ line: String) {
    FileHandle.standardError.write(Data((line + "\n").utf8))
}
func abortTrial(_ line: String) -> Never {
    prompt(line + " Discard this run.")
    exit(1)
}
guard CommandLine.arguments.dropFirst().first == "--record" else {
    prompt("For a supervised, consented experiment, run swift lab/Receiver.swift --record > trial.csv")
    exit(0)
}
guard let wifi = CWWiFiClient.shared().interface(), let channel = wifi.wlanChannel()?.channelNumber else {
    abortTrial("Connect this Mac to Wi-Fi first.")
}
let now = { ProcessInfo.processInfo.systemUptime }
let start = now()
let trials = ["baseline"] + ["walk","still","walk","still","walk","still"].shuffled()
prompt("Keep the Mac and access point fixed. Read the next cue, then follow it until the next prompt.")
print("seconds,trial,label,dbm")
var distinct = Set<Int>()
for (i,label) in trials.enumerated() {
    prompt("\(i + 1) of \(trials.count)  " + (label == "walk"
        ? "WALK across the marked path repeatedly, without carrying any device."
        : "STILL  Leave the path and keep the area quiet."))
    Thread.sleep(forTimeInterval: 4)
    let begin = now()
    for j in 0..<16 {
        let delay = begin + Double(j) * 0.5 - now()
        if delay > 0 { Thread.sleep(forTimeInterval: delay) }
        let dbm = wifi.rssiValue()
        guard (-110 ... -1).contains(dbm), wifi.wlanChannel()?.channelNumber == channel else {
            abortTrial("The link changed channel or became unavailable.")
        }
        distinct.insert(dbm)
        print(String(format: "%.3f", locale: Locale(identifier: "en_US_POSIX"), now()-start) + ",\(i),\(label),\(dbm)")
    }
}
if distinct.count == 1 { prompt("Every value was identical. Treat this run as inconclusive.") }
prompt("Finished. Paste the CSV into Motion research lab.")
