// A tile cell covers several LiDAR pixels. Use only samples whose centers
// are inside that cell. Low confidence, invalid and out-of-range returns
// do not participate. The caller owns the buffer lock for the entire pass.
enum DepthSampling {
    // Native sensor coordinates share the camera transform of the small grid.
    // Keep invalid samples empty and bound the per-shutter transfer.
    static func native(width: Int, height: Int, read: (Int, Int) -> Float) -> [UInt16]? {
        guard width > 0, height > 0, width <= 65536 / height else { return nil }
        var output = [UInt16](repeating: 0, count: width * height)
        for y in 0..<height {
            for x in 0..<width {
                let d = read(x, y)
                if d >= 0.2 && d <= 6 {
                    output[y * width + x] = UInt16((d * 1000).rounded()).littleEndian
                }
            }
        }
        return output
    }

    private struct Footprint {
        let first: Int
        let end: Int
        let center: Float
        let nearest: Int

        init(_ i: Int, _ source: Int, _ target: Int) {
            // First source pixel whose center is on or beyond the left edge.
            first = (2 * i * source + target - 1) / (2 * target)
            end = (2 * (i + 1) * source + target - 1) / (2 * target)
            center = (Float(i) + 0.5) * Float(source) / Float(target)
            nearest = (2 * i + 1) * source / (2 * target)
        }
    }

    static func grid(width: Int, height: Int, columns: Int, rows: Int,
                     read: (Int, Int) -> Float) -> [UInt16] {
        guard width > 0, height > 0, columns > 0, rows > 0 else { return [] }
        let xs = (0..<columns).map { Footprint($0, width, columns) }
        var result = [UInt16](repeating: 0, count: rows * columns)
        for j in 0..<rows {
            let y = Footprint(j, height, rows)
            for i in 0..<columns {
                let z = sample(xs[i], y, read)
                if z >= 0.2 && z <= 6 { result[j * columns + i] = UInt16((z * 1000).rounded()) }
            }
        }
        return result
    }

    private static func sample(_ x: Footprint, _ y: Footprint, _ read: (Int, Int) -> Float) -> Float {
        if x.end - x.first < 2 || y.end - y.first < 2 {
            return read(x.nearest, y.nearest)
        }
        var closest: Float = 0, minimum: Float = 6, maximum: Float = 0
        var n: Float = 0, sx: Float = 0, sy: Float = 0, sz: Float = 0
        var xx: Float = 0, yy: Float = 0, xy: Float = 0, xz: Float = 0, yz: Float = 0
        var sides = 0
        for v in y.first..<y.end {
            let b = Float(v) + 0.5 - y.center
            for u in x.first..<x.end {
                let d = read(u, v)
                guard d >= 0.2 && d <= 6 else { continue }
                if u == x.nearest && v == y.nearest { closest = d }
                minimum = min(minimum, d)
                maximum = max(maximum, d)
                let a = Float(u) + 0.5 - x.center
                if a < 0 { sides |= 1 }
                if a > 0 { sides |= 2 }
                if b < 0 { sides |= 4 }
                if b > 0 { sides |= 8 }
                let z = 1 / d
                n += 1
                sx += a
                sy += b
                sz += z
                xx += a * a
                yy += b * b
                xy += a * b
                xz += a * z
                yz += b * z
            }
        }
        // Keep a missing center empty. Even four agreeing corners could
        // describe the background behind a thin unmeasured chair leg.
        let band = min(0.065, 0.022 + 0.015 * minimum)
        guard closest > 0, n >= 4, sides == 15, maximum - minimum <= band else { return closest }

        // On a plane inverse depth is affine. Fit at the calibrated center
        // instead of assigning an off-center sample to that ray.
        let mx = sx / n, my = sy / n, mz = sz / n
        xx -= sx * mx
        yy -= sy * my
        xy -= sx * my
        xz -= sx * mz
        yz -= sy * mz
        let det = xx * yy - xy * xy
        guard det > 0.025 * n * n else { return closest }
        let dx = (xz * yy - yz * xy) / det
        let dy = (yz * xx - xz * xy) / det
        let d = 1 / (mz - dx * mx - dy * my)
        guard d >= minimum, d <= maximum, abs(d - closest) < 0.025 else { return closest }
        return d
    }
}
