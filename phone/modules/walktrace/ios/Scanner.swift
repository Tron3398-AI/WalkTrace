import ARKit
import CoreImage
import CryptoKit
import ExpoModulesCore
import Network
import SceneKit
import UIKit

public final class WalkTraceScannerModule: Module {
    private var scanner: Scan?
    public func definition() -> ModuleDefinition {
        Name("WalkTraceScanner")
        Events("pose")
        View(ScanMeshView.self) {
            Prop("active") { [weak self] (view: ScanMeshView, active: Bool) in
                if active, let scan = self?.scanner { view.attach(scan.session, coverage: scan.archiveEnabled ? scan.coverage : nil) }
            }
        }
        Function("takeLaunchPairing") { () -> String? in
            guard let value = getenv("WALKTRACE_PAIRING") else { return nil }
            let code = String(cString: value)
            unsetenv("WALKTRACE_PAIRING")
            return code
        }
        AsyncFunction("start") { (mapping: Bool, lens: Double, detail: Bool) -> Bool in
            guard ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth) else { return false }
            self.scanner?.stop()
            let scan = Scan(lens: Float(lens)) { [weak self] event in self?.sendEvent("pose", event) }
            self.scanner = scan
            scan.run(mapping, detail: detail && mapping)
            return true
        }.runOnQueue(.main)
        AsyncFunction("sample") { (promise: Promise) in
            guard let scan = self.scanner, let frame = scan.current(), !scan.encoding else {
                promise.resolve(nil)
                return
            }
            // Capture a single ARFrame for synchronized color, depth and pose.
            // Keep camera buffer retention bounded even if the hub is slow.
            scan.encoding = true
            scan.encoder.async {
                let result = autoreleasepool { scan.sample(frame) }
                DispatchQueue.main.async {
                    scan.encoding = false
                    promise.resolve(result)
                }
            }
        }.runOnQueue(.main)
        AsyncFunction("detailShot") { (metadata: String, promise: Promise) in
            guard let scan = self.scanner else { promise.resolve(nil); return }
            scan.photograph(metadata, promise)
        }.runOnQueue(.main)
        AsyncFunction("detailPending") { () throws -> [String:Int] in
            try PhotoArchive.pending()
        }
        AsyncFunction("detailSync") { (run: String, host: String, secret: String, promise: Promise) in
            PhotoArchive.transfer(run, host, secret, promise)
        }
        AsyncFunction("corner") { () -> [String: Float]? in
            self.scanner?.corner()
        }.runOnQueue(.main)
        AsyncFunction("stop") {
            self.scanner?.stop()
            self.scanner = nil
        }.runOnQueue(.main)
        OnDestroy {
            if let scan = self.scanner { DispatchQueue.main.async { scan.stop() } }
        }
    }
}

// The camera, mesh, hit tests and depth tiles share one uninterrupted ARKit origin.
// The preview draws measured triangles even while the Mac is out of range.
public final class ScanMeshView: ExpoView, ARSCNViewDelegate {
    private let scene = ARSCNView(frame: .zero)
    public required init(appContext: AppContext? = nil) {
        super.init(appContext: appContext)
        clipsToBounds = true
        scene.delegate = self
        scene.preferredFramesPerSecond = 30
        scene.automaticallyUpdatesLighting = false
        scene.isUserInteractionEnabled = false
        addSubview(scene)
    }
    public override func layoutSubviews() {
        super.layoutSubviews()
        scene.frame = bounds
    }
    private var coverage: PhotoCoverage?
    fileprivate func attach(_ session: ARSession, coverage: PhotoCoverage?) {
        self.coverage = coverage
        if scene.session !== session { scene.session = session }
    }
    public func renderer(_ renderer: SCNSceneRenderer, nodeFor anchor: ARAnchor) -> SCNNode? {
        guard let mesh = anchor as? ARMeshAnchor else { return nil }
        let node = SCNNode()
        draw(mesh, node: node)
        return node
    }
    public func renderer(_ renderer: SCNSceneRenderer, didUpdate node: SCNNode, for anchor: ARAnchor) {
        if let mesh = anchor as? ARMeshAnchor { draw(mesh, node: node) }
    }
    private func draw(_ mesh: ARMeshAnchor, node: SCNNode) {
        let vertices = mesh.geometry.vertices
        let faces = mesh.geometry.faces
        guard vertices.count > 0, faces.count > 0 else { node.geometry = nil; return }
        // ARKit may reuse its buffers at the next update.
        let vertexBytes = (vertices.count - 1) * vertices.stride + 12
        let indexBytes = faces.count * faces.indexCountPerPrimitive * faces.bytesPerIndex
        guard vertexBytes + vertices.offset <= vertices.buffer.length, indexBytes <= faces.buffer.length else { return }
        let source = SCNGeometrySource(
            data: Data(bytes: vertices.buffer.contents().advanced(by: vertices.offset), count: vertexBytes),
            semantic: .vertex, vectorCount: vertices.count, usesFloatComponents: true,
            componentsPerVector: 3, bytesPerComponent: 4, dataOffset: 0, dataStride: vertices.stride)
        let element = SCNGeometryElement(data: Data(bytes: faces.buffer.contents(), count: indexBytes),
            primitiveType: .triangles, primitiveCount: faces.count, bytesPerIndex: faces.bytesPerIndex)
        var sources = [source]
        if let coverage {
            let colors = coverage.colors(vertices, mesh.transform)
            sources.append(SCNGeometrySource(data:colors,semantic:.color,vectorCount:vertices.count,
                usesFloatComponents:true,componentsPerVector:4,bytesPerComponent:4,dataOffset:0,dataStride:16))
        }
        let geometry = SCNGeometry(sources: sources, elements: [element])
        let material = SCNMaterial()
        material.isDoubleSided = true
        material.lightingModel = .constant
        material.fillMode = .lines
        material.diffuse.contents = coverage != nil ? UIColor.white : UIColor(red: 0.17, green: 1, blue: 0.81, alpha: 0.82)
        geometry.materials = [material]
        node.geometry = geometry
    }
}

// Share the same confidence filter between room outlines and saved geometry.
// Read buffer metadata only once, even for a 6,912-sample depth tile.
private final class Confidence {
    private let buffer: CVPixelBuffer
    private let base: UnsafeMutableRawPointer
    private let stride: Int

    init?(_ source: CVPixelBuffer?, matching map: CVPixelBuffer) {
        guard let source,
              CVPixelBufferGetWidth(source) == CVPixelBufferGetWidth(map),
              CVPixelBufferGetHeight(source) == CVPixelBufferGetHeight(map),
              CVPixelBufferLockBaseAddress(source, .readOnly) == kCVReturnSuccess else { return nil }
        guard let address = CVPixelBufferGetBaseAddress(source) else {
            CVPixelBufferUnlockBaseAddress(source, .readOnly)
            return nil
        }
        buffer = source
        base = address
        stride = CVPixelBufferGetBytesPerRow(source)
    }
    func low(_ x: Int, _ y: Int) -> Bool {
        base.load(fromByteOffset: y * stride + x, as: UInt8.self) == 0
    }
    deinit { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
}

private final class Scan {
    let session = ARSession()
    let encoder = DispatchQueue(label: "app.walktrace.encode", qos: .userInitiated)
    var encoding = false
    private var captureNativeDepth = false
    let context = CIContext(options: [.cacheIntermediates: false])
    let path = NWPathMonitor(requiredInterfaceType: .wifi)
    var timer: Timer?
    let lens: Float
    let emit: ([String: Any]) -> Void
    init(lens: Float, emit: @escaping ([String: Any]) -> Void) {
        self.lens = lens
        self.emit = emit
    }
    let coverage = PhotoCoverage()
    var archiveEnabled = false
    var stills = false
    var shooting = false
    let photos = DispatchQueue(label: "app.walktrace.stills", qos: .utility)
    func run(_ mapping: Bool, detail: Bool) {
        captureNativeDepth = mapping
        let config = ARWorldTrackingConfiguration()
        archiveEnabled = detail
        if detail, #available(iOS 16, *),
           let format = ARWorldTrackingConfiguration.recommendedVideoFormatForHighResolutionFrameCapturing {
            config.videoFormat = format
            stills = true
        }
        config.frameSemantics = .sceneDepth
        if ARWorldTrackingConfiguration.supportsFrameSemantics([.sceneDepth, .smoothedSceneDepth]) {
            config.frameSemantics.insert(.smoothedSceneDepth)
        }
        if mapping && ARWorldTrackingConfiguration.supportsSceneReconstruction(.mesh) {
            config.sceneReconstruction = .mesh
        }
        config.planeDetection = [.horizontal, .vertical]
        session.run(config)
        path.start(queue: .main)
        timer = Timer.scheduledTimer(withTimeInterval: 0.12, repeats: true) { [weak self] _ in
            guard let self else { return }
            guard let frame = self.current() else {
                self.emit(["normal":false])
                return
            }
            var p = self.pose(frame)
            p["depthReady"] = (frame.sceneDepth ?? frame.smoothedSceneDepth) != nil
            p["faces"] = frame.anchors.compactMap { ($0 as? ARMeshAnchor)?.geometry.faces.count }.reduce(0, +)
            if mapping {
                p["edges"] = self.ranges(frame)
                p["aim"] = self.hit(frame)?.distance
            }
            #if compiler(>=6.2)
            if #available(iOS 26, *), self.path.currentPath.status == .satisfied {
                switch self.path.currentPath.linkQuality {
                case .good: p["quality"] = "good"
                case .moderate: p["quality"] = "moderate"
                case .minimal: p["quality"] = "minimal"
                default: break
                }
            }
            #endif
            self.emit(p)
        }
    }
    func stop() {
        archiveEnabled = false
        timer?.invalidate()
        timer = nil
        session.pause()
        path.cancel()
    }
    func current() -> ARFrame? {
        guard let frame = session.currentFrame, case .normal = frame.camera.trackingState,
              ProcessInfo.processInfo.systemUptime-frame.timestamp < 0.5 else { return nil }
        return frame
    }
    func pose(_ frame: ARFrame) -> [String: Any] {
        let m = frame.camera.transform
        let p = m.columns.3, axis = m.columns.2
        return ["normal":true,"x":p.x,"z":p.z,"y":p.y+lens,
                "yaw":atan2(-axis.x,axis.z),"tilt":asin(min(1,max(-1,axis.y)))]
    }

    // Unproject in sensor coordinates. Filtering world height makes the
    // footprint independent of whether the phone is held upright or sideways.
    func ranges(_ frame: ARFrame) -> [[Float]] {
        guard let depth = frame.smoothedSceneDepth ?? frame.sceneDepth else { return [] }
        let map = depth.depthMap
        guard CVPixelBufferGetPixelFormatType(map) == kCVPixelFormatType_DepthFloat32,
              CVPixelBufferLockBaseAddress(map, .readOnly) == kCVReturnSuccess else { return [] }
        defer { CVPixelBufferUnlockBaseAddress(map, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(map) else { return [] }
        let w = CVPixelBufferGetWidth(map), h = CVPixelBufferGetHeight(map)
        let intr = frame.camera.intrinsics, size = frame.camera.imageResolution
        let transform = frame.camera.transform
        let confidence = Confidence(depth.confidenceMap, matching: map)
        var points = [[Float]]()
        for j in stride(from: h/24, to: h, by: max(1,h/12)) {
            let row = base.advanced(by: j*CVPixelBufferGetBytesPerRow(map)).assumingMemoryBound(to: Float.self)
            for i in stride(from: w/32, to: w, by: max(1,w/16)) {
                let d = row[i]
                guard d.isFinite && d > 0.35 && d <= 5.8, confidence?.low(i, j) != true else { continue }
                let x = ((Float(i)+0.5)*Float(size.width)/Float(w) - intr.columns.2.x) * d / intr.columns.0.x
                let y = (intr.columns.2.y - (Float(j)+0.5)*Float(size.height)/Float(h)) * d / intr.columns.1.y
                let p = transform * SIMD4<Float>(x,y,-d,1)
                if p.y > -0.45 && p.y < 0.75 { points.append([p.x, p.z]) }
            }
        }
        return points
    }
    func hit(_ frame: ARFrame) -> (point: SIMD4<Float>, distance: Float)? {
        guard let map = (frame.sceneDepth ?? frame.smoothedSceneDepth)?.depthMap,
              CVPixelBufferGetPixelFormatType(map) == kCVPixelFormatType_DepthFloat32,
              CVPixelBufferLockBaseAddress(map, .readOnly) == kCVReturnSuccess else { return nil }
        defer { CVPixelBufferUnlockBaseAddress(map, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(map) else { return nil }
        let x = CVPixelBufferGetWidth(map)/2, y = CVPixelBufferGetHeight(map)/2
        var depths = [Float]()
        for j in y-1...y+1 {
            let row = base.advanced(by: j*CVPixelBufferGetBytesPerRow(map)).assumingMemoryBound(to: Float.self)
            for i in x-1...x+1 where row[i].isFinite && row[i] >= 0.2 && row[i] <= 6 { depths.append(row[i]) }
        }
        guard depths.count >= 4 else { return nil }
        let d = depths.sorted()[depths.count/2]
        return (frame.camera.transform * SIMD4<Float>(0,0,-d,1), d)
    }
    func corner() -> [String:Float]? {
        guard let frame = current(), let h = hit(frame) else { return nil }
        return ["x":h.point.x,"z":h.point.z]
    }
    func sample(_ frame: ARFrame) -> [String:Any]? {
        let image = CIImage(cvPixelBuffer: frame.capturedImage)
        let scale = min(1,640/image.extent.width)
        let small = image.transformed(by:CGAffineTransform(scaleX:scale,y:scale))
        guard let jpg = context.jpegRepresentation(of:small,colorSpace:CGColorSpaceCreateDeviceRGB(),options:[:]) else { return nil }
        // Monotonic shutter time stays on the phone. Two requests can
        // read the same currentFrame if the camera stalls.
        var out: [String:Any] = [
            "photo":jpg.base64EncodedString(), "pose":pose(frame), "frameTime":frame.timestamp
        ]
        guard let depth = frame.smoothedSceneDepth ?? frame.sceneDepth else { return out }
        let intr = frame.camera.intrinsics, size = frame.camera.imageResolution
        let w = 96, h = Int((CGFloat(w)*size.height/size.width).rounded())
        let sx = Float(w)/Float(size.width), sy = Float(h)/Float(size.height)
        let k = [intr.columns.0.x*sx,intr.columns.1.y*sy,intr.columns.2.x*sx,intr.columns.2.y*sy]
        var transform = frame.camera.transform
        transform.columns.3.y += lens
        let matrix: [Float] = (0..<16).map { transform[$0/4][$0%4] }
        let map = depth.depthMap
        guard CVPixelBufferGetPixelFormatType(map) == kCVPixelFormatType_DepthFloat32,
              CVPixelBufferLockBaseAddress(map,.readOnly) == kCVReturnSuccess else { return out }
        defer { CVPixelBufferUnlockBaseAddress(map,.readOnly) }
        guard let ptr = CVPixelBufferGetBaseAddress(map) else { return out }
        let confidence = Confidence(depth.confidenceMap, matching: map)
        let width = CVPixelBufferGetWidth(map), height = CVPixelBufferGetHeight(map)
        let stride = CVPixelBufferGetBytesPerRow(map)
        func read(_ x: Int, _ y: Int) -> Float {
            if confidence?.low(x, y) == true { return 0 }
            return ptr.advanced(by: y * stride).assumingMemoryBound(to: Float.self)[x]
        }
        // The registration path keeps its original rays. Capture every
        // confidence-qualified sensor pixel for reconstruction separately.
        if captureNativeDepth, let full = DepthSampling.native(width: width, height: height, read: read) {
            out["nativeDepth"] = [
                "w":width, "h":height,
                "mm":full.withUnsafeBytes { Data($0).base64EncodedString() }
            ] as [String:Any]
        }
        let values = DepthSampling.grid(width: width, height: height, columns: w, rows: h, read: read)
        let encoded = values.withUnsafeBytes { Data($0).base64EncodedString() }
        out["depth"] = ["w":w,"h":h,"mm":encoded,"k":k,"m":matrix] as [String:Any]
        return out
    }
}

// A photographic master has its own calibration and storage. It never enters
// the small registration grid or the map's visual reference list.
private extension Scan {
    func photograph(_ request: String, _ promise: Promise) {
        guard archiveEnabled, !shooting, let live = current(),
              let bytes = request.data(using: .utf8),
              let info = try? JSONSerialization.jsonObject(with: bytes) as? [String:Any] else {
            promise.resolve(nil)
            return
        }
        shooting = true
        let take: (ARFrame?, Bool) -> Void = { [weak self] still, high in
            DispatchQueue.main.async {
                guard let self, self.archiveEnabled, let current = self.current() else {
                    self?.shooting = false
                    promise.resolve(nil)
                    return
                }
                let frame = still ?? current
                let distance = abs(frame.timestamp-current.timestamp)
                // Never attach another frame's depth as if it belonged to this RGB image.
                let depthFrame = frame.sceneDepth != nil ? frame : (distance < 0.11 ? current : frame)
                self.photos.async {
                    let result = autoreleasepool {
                        self.master(frame, depthFrame, info, high && still != nil)
                    }
                    DispatchQueue.main.async {
                        self.shooting = false
                        promise.resolve(result)
                    }
                }
            }
        }
        if stills, #available(iOS 16, *), (info["station"] as? Int ?? 0) > 0,
           ProcessInfo.processInfo.thermalState.rawValue < ProcessInfo.ThermalState.serious.rawValue {
            session.captureHighResolutionFrame { image, _ in take(image, true) }
        } else { take(live, false) }
    }

    func calibration(_ f: ARFrame) -> [String:Any] {
        var m = f.camera.transform
        m.columns.3.y += lens
        let k = f.camera.intrinsics
        let size = f.camera.imageResolution
        return ["m":(0..<16).map { m[$0/4][$0%4] }, "stamp":f.timestamp,
                "k":[k.columns.0.x,k.columns.1.y,k.columns.2.x,k.columns.2.y],
                "width":Int(size.width), "height":Int(size.height)]
    }

    func rangesForArchive(_ data: ARDepthData) -> [String:Any]? {
        let grid = data.depthMap
        let w = CVPixelBufferGetWidth(grid), h = CVPixelBufferGetHeight(grid)
        guard w > 0, h > 0, w*h <= 524288,
              CVPixelBufferGetPixelFormatType(grid) == kCVPixelFormatType_DepthFloat32,
              CVPixelBufferLockBaseAddress(grid,.readOnly) == kCVReturnSuccess else { return nil }
        defer { CVPixelBufferUnlockBaseAddress(grid,.readOnly) }
        guard let p = CVPixelBufferGetBaseAddress(grid) else { return nil }
        let c = data.confidenceMap
        let valid = c.map {
            CVPixelBufferGetWidth($0)==w && CVPixelBufferGetHeight($0)==h &&
            CVPixelBufferLockBaseAddress($0,.readOnly)==kCVReturnSuccess
        } ?? false
        defer { if valid, let c { CVPixelBufferUnlockBaseAddress(c,.readOnly) } }
        var mm = [UInt16](repeating:0,count:w*h)
        var trust = [UInt8](repeating:0,count:w*h)
        for y in 0..<h {
            let z = p.advanced(by:y*CVPixelBufferGetBytesPerRow(grid)).assumingMemoryBound(to:Float.self)
            for x in 0..<w where z[x].isFinite && z[x] > 0 && z[x] < 65 {
                mm[y*w+x] = UInt16((z[x]*1000).rounded()).littleEndian
            }
            if valid, let c, let q = CVPixelBufferGetBaseAddress(c) {
                let row = q.advanced(by:y*CVPixelBufferGetBytesPerRow(c)).assumingMemoryBound(to:UInt8.self)
                for x in 0..<w { trust[y*w+x] = row[x] }
            }
        }
        var result: [String:Any] = ["w":w,"h":h,"mm":mm.withUnsafeBytes { Data($0).base64EncodedString() }]
        if valid { result["confidence"] = Data(trust).base64EncodedString() }
        return result
    }

    func checkImage(_ buffer: CVPixelBuffer) -> [String:Double] {
        guard CVPixelBufferGetPlaneCount(buffer) > 0, CVPixelBufferLockBaseAddress(buffer,.readOnly) == kCVReturnSuccess else { return [:] }
        defer { CVPixelBufferUnlockBaseAddress(buffer,.readOnly) }
        guard let base = CVPixelBufferGetBaseAddressOfPlane(buffer,0) else { return [:] }
        let w = CVPixelBufferGetWidthOfPlane(buffer,0), h = CVPixelBufferGetHeightOfPlane(buffer,0)
        let line = CVPixelBufferGetBytesPerRowOfPlane(buffer,0), delta = max(1,w/1152)
        let px = base.assumingMemoryBound(to: UInt8.self)
        var white = 0, black = 0, n = 0, edges = 0, lap = 0.0
        for y in stride(from:delta,to:h-delta,by:max(h/124,1)) {
            for x in stride(from:delta,to:w-delta,by:max(w/168,1)) {
                let i = y*line+x, v = Int(px[i])
                let a = Int(px[i-delta]), b = Int(px[i+delta])
                let c = Int(px[i-line*delta]), d = Int(px[i+line*delta])
                n += 1
                if v >= 248 { white += 1 }
                if v <= 9 { black += 1 }
                if abs(a-b)+abs(c-d) > 22 {
                    edges += 1
                    lap += Double(abs(4*v-a-b-c-d))
                }
            }
        }
        return ["clipped":Double(white)/Double(max(n,1)), "dark":Double(black)/Double(max(n,1)),
                "sharpness":lap/Double(max(edges,1)), "texture":Double(edges)/Double(max(n,1))]
    }

    func master(_ f: ARFrame, _ depth: ARFrame, _ info: [String:Any], _ high: Bool) -> [String:Any] {
        guard case .normal = f.camera.trackingState,
              let run = info["run"] as? String, UUID(uuidString:run) != nil else { return ["issue":"tracking"] }
        var meta = info
        let quality = checkImage(f.capturedImage)
        let issue: String?
        if quality["dark",default:0] > 0.72 { issue = "dark" }
        else if quality["clipped",default:0] > 0.43 { issue = "bright" }
        else if quality["texture",default:0] > 0.012 && quality["sharpness",default:99] < 7 { issue = "blur" }
        else { issue = nil }
        if let issue, info["keep"] as? Bool != true { return ["issue":issue] }
        let id = UUID().uuidString.lowercased()
        meta["id"] = id
        meta["camera"] = calibration(f)
        meta["high"] = high
        meta["pose"] = pose(f)
        meta["quality"] = quality
        meta["shutter"] = f.camera.exposureDuration
        meta["ev"] = f.camera.exposureOffset
        meta["capturedAt"] = Date().timeIntervalSince1970
        if let issue { meta["warning"] = issue }
        if let raw = depth.sceneDepth, case .normal = depth.camera.trackingState {
            meta["depthCamera"] = calibration(depth)
            meta["depth"] = rangesForArchive(raw)
        }
        let image = CIImage(cvPixelBuffer:f.capturedImage)
        let qualityKey = CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String)
        guard let jpeg = context.jpegRepresentation(of:image,colorSpace:CGColorSpaceCreateDeviceRGB(),
                   options:[qualityKey:high ? 0.94 : 0.89]),
              var data = try? JSONSerialization.data(withJSONObject:meta) else { return ["issue":"encode"] }
        data.append(10)
        data.append(jpeg)
        guard data.count <= 31800000 else { return ["issue":"size"] }
        do {
            let dir = try PhotoArchive.folder()
            let free = try dir.resourceValues(forKeys:[.volumeAvailableCapacityForImportantUsageKey])
            if let space = free.volumeAvailableCapacityForImportantUsage, space < Int64(data.count)+600000000 {
                return ["issue":"storage"]
            }
            try data.write(to:dir.appendingPathComponent(run+"_"+id+".wt"),options:[.atomic,.completeFileProtection])
            if let grid = meta["depth"] as? [String:Any] {
                coverage.include(grid, depth.camera, weak:issue != nil)
            }
            return ["pose":pose(f),"id":id,"high":high,"width":Int(image.extent.width),
                    "depth":meta["depth"] != nil,"warning":issue ?? ""]
        } catch { return ["issue":"storage"] }
    }
}

private enum PhotoArchive {
    static func folder() throws -> URL {
        let fm = FileManager.default
        var dir = try fm.url(for:.applicationSupportDirectory,in:.userDomainMask,appropriateFor:nil,create:true)
            .appendingPathComponent("DetailOutbox",isDirectory:true)
        try fm.createDirectory(at:dir,withIntermediateDirectories:true)
        var flags = URLResourceValues()
        flags.isExcludedFromBackup = true
        try dir.setResourceValues(flags)
        return dir
    }
    static func pending() throws -> [String:Int] {
        var counts: [String:Int] = [:]
        for f in try FileManager.default.contentsOfDirectory(atPath:folder().path) where f.hasSuffix(".wt") {
            let key = String(f.prefix(36))
            if UUID(uuidString:key) != nil { counts[key,default:0] += 1 }
        }
        return counts
    }
    static let io = DispatchQueue(label:"app.walktrace.outbox",qos:.utility)
    // Only remove the queued photo after the paired Mac acknowledges its
    // unique id in an authenticated reply. Never store pairing material.
    static func transfer(_ run: String, _ host: String, _ secret: String, _ promise: Promise) {
        io.async {
            do {
                guard UUID(uuidString:run) != nil, secret.utf8.count == 32,
                      host.range(of:"^[0-9.]+$",options:.regularExpression) != nil,
                      let url = URL(string:"http://"+host+":8082/detail") else { throw URLError(.badURL) }
                let dir = try folder()
                let files = try FileManager.default.contentsOfDirectory(atPath:dir.path)
                    .filter { $0.hasPrefix(run+"_") && $0.hasSuffix(".wt") }
                guard let file = files.first else { promise.resolve(0); return }
                let src = dir.appendingPathComponent(file)
                let id = String(file.dropFirst(37).prefix(36))
                let raw = Array(secret.utf8)
                let bytes = stride(from:0,to:32,by:2).compactMap { UInt8(String(decoding:raw[$0...$0+1],as:UTF8.self),radix:16) }
                guard bytes.count == 16 else { throw URLError(.badURL) }
                let key = SymmetricKey(data:bytes)
                var plain = Data("WT06\n".utf8)
                plain.append(try Data(contentsOf:src,options:.mappedIfSafe))
                var req = URLRequest(url:url,cachePolicy:.reloadIgnoringLocalCacheData,timeoutInterval:45)
                req.httpMethod = "POST"
                req.setValue("application/octet-stream",forHTTPHeaderField:"Content-Type")
                req.httpBody = try AES.GCM.seal(plain,using:key).combined
                let config = URLSessionConfiguration.ephemeral
                config.isDiscretionary = false
                let client = URLSession(configuration:config)
                client.dataTask(with:req) { data, response, _ in
                    defer { client.finishTasksAndInvalidate() }
                    let status = (response as? HTTPURLResponse)?.statusCode
                    do {
                        guard status == 200, let data, data.count < 1024 else { throw URLError(.badServerResponse) }
                        let box = try AES.GCM.SealedBox(combined:data)
                        let ack = try AES.GCM.open(box,using:key)
                        guard ack == Data(("WT06:"+run+":"+id).utf8) else { throw URLError(.cannotDecodeContentData) }
                        try FileManager.default.removeItem(at:src)
                        promise.resolve(files.count-1)
                    } catch { promise.resolve(status == 507 ? -2 : -1) }
                }.resume()
            } catch { promise.resolve(-1) }
        }
    }
}

// An observed point is green only after a second accepted view from a
// different location. Keep this deliberately coarse and out of localization.
private final class PhotoCoverage {
    private let lock = NSLock()
    private var cells = [SIMD3<Int32>:(SIMD3<Float>,Int)]()
    private func cell(_ p: SIMD4<Float>) -> SIMD3<Int32> {
        SIMD3(Int32(floor(p.x*6)),Int32(floor(p.y*6)),Int32(floor(p.z*6)))
    }
    func include(_ g:[String:Any], _ camera: ARCamera, weak: Bool) {
        guard let w=g["w"] as? Int, let h=g["h"] as? Int,
              let b64=g["mm"] as? String, let data=Data(base64Encoded:b64) else {return}
        let confidence=(g["confidence"] as? String).flatMap { Data(base64Encoded:$0) }
        let k=camera.intrinsics, size=camera.imageResolution, m=camera.transform
        let origin=SIMD3(m.columns.3.x,m.columns.3.y,m.columns.3.z)
        var current=Set<SIMD3<Int32>>()
        for y in stride(from:0,to:h,by:3) {
            for x in stride(from:0,to:w,by:3) {
                let i=y*w+x
                if let confidence, confidence[i]==0 {continue}
                let z=Float(Int(data[i*2])+256*Int(data[i*2+1]))*0.001
                if z<0.2 || z>6 {continue}
                let a=((Float(x)+0.5)*Float(size.width)/Float(w)-k.columns.2.x)/k.columns.0.x
                let b=(k.columns.2.y-(Float(y)+0.5)*Float(size.height)/Float(h))/k.columns.1.y
                current.insert(cell(m*SIMD4(a*z,b*z,-z,1)))
            }
        }
        lock.lock()
        defer {lock.unlock()}
        for key in current {
            if let old=cells[key], old.1>0 {
                if !weak && old.1==1 && simd_distance(origin,old.0)>0.23 {cells[key]=(origin,2)}
            } else if cells.count < 200000 {cells[key]=(origin,weak ? -1 : 1)}
        }
    }
    func colors(_ vertices: ARGeometrySource, _ transform: simd_float4x4) -> Data {
        lock.lock()
        defer {lock.unlock()}
        var values=[SIMD4<Float>]()
        values.reserveCapacity(vertices.count)
        let ptr=vertices.buffer.contents().advanced(by:vertices.offset)
        for i in 0..<vertices.count {
            let a=ptr.advanced(by:i*vertices.stride).assumingMemoryBound(to:Float.self)
            let key=cell(transform*SIMD4(a[0],a[1],a[2],1))
            switch cells[key]?.1 {
            case 2: values.append(SIMD4(0.04,1,0.49,0.78))
            case 1: values.append(SIMD4(1,0.55,0.02,0.61))
            case -1: values.append(SIMD4(1,0.06,0.06,0.86))
            default: values.append(SIMD4(1,1,1,0.44))
            }
        }
        return values.withUnsafeBytes {Data($0)}
    }
}
