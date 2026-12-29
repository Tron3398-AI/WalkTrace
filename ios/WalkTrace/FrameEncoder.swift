import ARKit
import CoreImage
import UIKit

/// Keep the native landscape camera axes for both color and depth.
final class FrameEncoder {
    private let context = CIContext()
    func encode(_ frame: ARFrame) -> [String:Any]? {
        let image = CIImage(cvPixelBuffer: frame.capturedImage)
        let scale = min(1,480/image.extent.width)
        let small = image.transformed(by: CGAffineTransform(scaleX: scale,y: scale))
        guard let jpg = context.jpegRepresentation(of: small, colorSpace: CGColorSpaceCreateDeviceRGB(),
                                                    options: [:]) else { return nil }
        let camera = frame.camera, intr = camera.intrinsics, size = camera.imageResolution
        let m = camera.transform
        var out: [String:Any] = ["photo":"data:image/jpeg;base64,"+jpg.base64EncodedString(),
            "timestamp":frame.timestamp, "matrix":(0..<16).map { m[$0/4][$0%4] }]
        let depth = frame.sceneDepth
        let w = 80, h = Int((CGFloat(w)*size.height/size.width).rounded())
        let sx = Float(w)/Float(size.width), sy = Float(h)/Float(size.height)
        out["k"] = [intr.columns.0.x*sx,intr.columns.1.y*sy,intr.columns.2.x*sx,intr.columns.2.y*sy]
        out["width"] = w; out["height"] = h
        guard let depth else { return out }
        let map = depth.depthMap
        guard CVPixelBufferGetPixelFormatType(map) == kCVPixelFormatType_DepthFloat32,
              CVPixelBufferLockBaseAddress(map,.readOnly) == kCVReturnSuccess else { return out }
        defer { CVPixelBufferUnlockBaseAddress(map,.readOnly) }
        guard let ptr = CVPixelBufferGetBaseAddress(map) else { return out }
        let conf = depth.confidenceMap
        let locked = conf.map { CVPixelBufferLockBaseAddress($0,.readOnly) == kCVReturnSuccess } ?? false
        defer { if let conf, locked { CVPixelBufferUnlockBaseAddress(conf,.readOnly) } }
        let width = CVPixelBufferGetWidth(map), height = CVPixelBufferGetHeight(map)
        var values = [UInt16](repeating:0,count:w*h)
        for j in 0..<h {
            let y = (2*j+1)*height/(2*h)
            let row = ptr.advanced(by:y*CVPixelBufferGetBytesPerRow(map)).assumingMemoryBound(to:Float.self)
            for i in 0..<w {
                let x = (2*i+1)*width/(2*w), z = row[x]
                if let conf, locked, CVPixelBufferGetWidth(conf)==width, CVPixelBufferGetHeight(conf)==height,
                   let base = CVPixelBufferGetBaseAddress(conf),
                   base.load(fromByteOffset:y*CVPixelBufferGetBytesPerRow(conf)+x, as:UInt8.self)==0 { continue }
                if z.isFinite && z >= 0.18 && z <= 6 {values[j*w+i] = UInt16((z*1000).rounded())}
            }
        }
        out["depth"] = values.withUnsafeBytes { Data($0).base64EncodedString() }
        return out
    }
}
