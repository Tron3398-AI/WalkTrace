// Compile together with the app's DepthSampling.swift. Uses synthetic
// Float32 depth maps and the same invalid sentinel as the iPhone reader.
import Foundation

@main
struct SamplingCheck {
    static let columns = 96, rows = 72
    static let width = 256, height = 192
    static let cells = columns * rows

    static func grid(_ samples: [Float]) -> [UInt16] {
        DepthSampling.grid(width: width, height: height, columns: columns, rows: rows) { x, y in
            samples[y * width + x]
        }
    }
    static func previous(_ samples: [Float], _ i: Int) -> UInt16 {
        let x = (2 * (i % columns) + 1) * width / (2 * columns)
        let y = (2 * (i / columns) + 1) * height / (2 * rows)
        let d = samples[y * width + x]
        return d >= 0.2 && d <= 6 ? UInt16((d * 1000).rounded()) : 0
    }
    static func trial(drop: Float, noise: Float) {
        var seed: UInt32 = 8849417
        func random() -> Float {
            seed = 1664525 &* seed &+ 1013904223
            return Float(seed) / 4294967296
        }
        var kept = 0, missed = 0, edge = 0
        var before: Double = 0, after: Double = 0, elapsed: Double = 0
        let count = 30
        for frame in 0..<count {
            func depth(_ u: Float, _ v: Float) -> Float {
                let left = 0.12 + 0.015 * Float(frame)
                if u > left && u < left + 0.22 && v > u * 0.3 && v < 0.8 { return 1.25 }
                return 1 / (0.32 + 0.11 * (u - 0.5) - 0.045 * (v - 0.5))
            }
            let source = (0..<(width * height)).map { i -> Float in
                let u = (Float(i % width) + 0.5) / Float(width)
                let v = (Float(i / width) + 0.5) / Float(height)
                if random() < drop { return 0 }
                return depth(u, v) + noise * (random() - 0.5)
            }
            let start = ProcessInfo.processInfo.systemUptime
            let new = grid(source)
            elapsed += ProcessInfo.processInfo.systemUptime - start
            precondition(new.count == cells)
            for i in 0..<cells {
                let old = previous(source, i)
                let u = (Float(i % columns) + 0.5) / Float(columns)
                let v = (Float(i / columns) + 0.5) / Float(rows)
                let expected = Double(depth(u, v)) * 1000
                precondition((new[i] == 0) == (old == 0))
                if new[i] == 0 {
                    missed += 1
                } else {
                    // Score like-for-like rays. A reference pixel can itself
                    // straddle an edge. Check those separately for changes.
                    if abs(Double(old) - expected) > 100 {
                        edge += 1
                        precondition(new[i] == old)
                        continue
                    }
                    kept += 1
                    before += abs(Double(old) - expected)
                    after += abs(Double(new[i]) - expected)
                }
            }
        }
        print("drop", drop, "matched", kept, "empty", missed, "edge", edge,
              "mean mm", before / Double(kept), after / Double(kept),
              "ms/tile", elapsed * 1000 / Double(count))
        precondition(kept + missed + edge == count * cells && after < before * 0.8)
    }

    static func boundaries() {
        // Off-axis thin slats against a distant wall. Agreeing corner rays
        // around an invalid central measurement cannot reveal a hidden leg.
        var seed: UInt32 = 495359
        for k in 0..<90 {
            let slope = Float(k % 15) * 0.13 - 1
            let thickness = 0.7 + Float(k / 15) * 0.45
            let source = (0..<(width * height)).map { i -> Float in
                let x = Float(i % width) + 0.5
                let y = Float(i / width) + 0.5
                let offset = (x + (y - 36) * slope).truncatingRemainder(dividingBy: 14)
                seed = 1664525 &* seed &+ 1013904223
                if seed % 10 < 3 { return 0 }
                return abs(offset - 7) < thickness / 2 ? 1.2 : 3
            }
            let output = grid(source)
            for i in 0..<cells { precondition(output[i] == previous(source, i)) }
        }
        let bad: [Float] = [.nan, .infinity, -.infinity, 0, -1, 0.15, 8]
        for value in bad {
            let output = grid([Float](repeating: value, count: width * height))
            precondition(output.allSatisfy { $0 == 0 })
        }
        for (w, h) in [(96, 72), (64, 48), (193, 145), (256, 192), (384, 288)] {
            let output = DepthSampling.grid(width: w, height: h, columns: columns, rows: rows) { x, y in
                precondition((0..<w).contains(x) && (0..<h).contains(y))
                return 2
            }
            precondition(output.count == cells && output.allSatisfy { $0 == 2000 })
        }
    }

    // Optional bridge for check-native-depth.mjs. Only synthetic, raw UInt16
    // millimeters in and out. Every pair uses the very same source readings.
    static func compareTiles() {
        let data = FileHandle.standardInput.readData(ofLength: width * height * 2)
        precondition(data.count == width * height * 2)
        let source = (0..<(width * height)).map { i in
            Float(UInt16(data[i * 2]) | UInt16(data[i * 2 + 1]) << 8) / 1000
        }
        let old = (0..<cells).map { previous(source, $0) }
        for tile in [old, grid(source)] {
            tile.withUnsafeBytes { FileHandle.standardOutput.write(Data($0)) }
        }
    }

    static func main() {
        if CommandLine.arguments.contains("--tiles") { return compareTiles() }
        var reads = 0
        let native = DepthSampling.native(width: width, height: height) { x, y in
            reads += 1
            if x == 0 { return .nan }
            if x == 1 { return 0 }
            return Float(y * 2 + x + 500) / 1000
        }!
        precondition(native.count == width * height && reads == native.count)
        for (i, d) in native.enumerated() {
            let x = i % width, y = i / width
            precondition(d == (x < 2 ? 0 : UInt16(y * 2 + x + 500)))
        }
        precondition(DepthSampling.native(width: 1024, height: 1024) { _,_ in 1 } == nil)
        print("Full grid preserved", native.count, "rays")
        boundaries()
        for drop: Float in [0, 0.17, 0.32, 0.52] { trial(drop: drop, noise: 0.036) }
    }
}
