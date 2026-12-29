import UIKit
import WebKit
import ARKit
import CoreLocation
import NetworkExtension
import Network
import CryptoKit
import AVFoundation
import simd

@main
final class App: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        let window = UIWindow(frame: UIScreen.main.bounds)
        self.window = window
        window.rootViewController = WalkController()
        window.makeKeyAndVisible()
        return true
    }
}

final class WalkController: UIViewController, WKScriptMessageHandler, ARSessionDelegate {
    private let preview = ARSCNView()
    private var web: WKWebView!
    private let location = CLLocationManager()
    private let camera = FrameEncoder()
    private var token = "", walkID = ""
    private var locating = false, radio = false, processing = false
    private var total = 0
    private var lastPose = 0.0, lastLink = 0.0, lastFrame = 0.0, start = 0.0
    private var previous: simd_float4x4?
    private var linkPending = false
    private var hub: NWConnection?
    private var worldURL: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent(walkID + ".arworldmap")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        let config = WKWebViewConfiguration()
        config.userContentController.add(self, name: "walktrace")
        web = WKWebView(frame: view.bounds, configuration: config)
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.bounces = false
        web.isOpaque = false
        web.backgroundColor = .clear
        web.underPageBackgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        preview.frame = view.bounds
        preview.isHidden = true
        preview.session.delegate = self
        preview.session.delegateQueue = .main
        for item: UIView in [preview, web!] {
            item.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            view.addSubview(item)
        }
        let url = Bundle.main.url(forResource: "index", withExtension: "html")!
        web.loadFileURL(url, allowingReadAccessTo: url)
        NotificationCenter.default.addObserver(self, selector: #selector(background),
            name: UIApplication.didEnterBackgroundNotification, object: nil)
    }

    private func emit(_ kind: String, _ fields: [String: Any] = [:]) {
        var payload = fields
        payload["kind"] = kind
        payload["token"] = token
        guard JSONSerialization.isValidJSONObject(payload),
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let js = String(data: data, encoding: .utf8) else { return }
        web.evaluateJavaScript("window.walkEvent(" + js + ")", completionHandler: nil)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, web.url?.isFileURL == true,
              let data = message.body as? [String: Any], let type = data["type"] as? String else { return }
        if type == "stop" { stop(); return }
        if type == "export", token.isEmpty, let json = data["walk"] as? String {
            let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".walktrace")
            do {
                try Data(json.utf8).write(to: file, options: [.atomic, .completeFileProtection])
                let panel = UIActivityViewController(activityItems: [file], applicationActivities: nil)
                panel.completionWithItemsHandler = { _,_,_,_ in try? FileManager.default.removeItem(at: file) }
                present(panel, animated:true)
            } catch {
                web.evaluateJavaScript("window.walkExportFailed()")
            }
            return
        }
        if type == "send" {
            guard !token.isEmpty, data["token"] as? String == token,
                  let packet = data["packet"] as? String, packet.utf8.count <= 1024 else { return }
            hub?.send(content: Data(packet.utf8), completion: .idempotent)
            return
        }
        guard let id = data["id"] as? String, id.range(of: "^[0-9a-f]{32}$", options: .regularExpression) != nil else { return }
        if type == "delete" || type == "cancel" {
            stop()
            walkID = id
            try? FileManager.default.removeItem(at: worldURL)
            return
        }
        if type == "save" && id == walkID { save(); return }
        guard ["start", "locate"].contains(type), let sessionToken = data["token"] as? String else { return }
        stop()
        token = sessionToken
        processing = false
        walkID = id
        locating = type == "locate"
        radio = data["radio"] as? Bool ?? false
        if let host = data["hub"] as? String, let ip = IPv4Address(host) {
            let parameters = NWParameters.udp
            parameters.requiredInterfaceType = .wifi
            let channel = NWConnection(host: .ipv4(ip), port: 4200, using: parameters)
            hub = channel
            channel.start(queue: .main)
            listen(channel)
        }
        AVCaptureDevice.requestAccess(for: .video) { [weak self] allowed in
            DispatchQueue.main.async {
                guard let self, self.token == sessionToken else { return }
                guard allowed && ARWorldTrackingConfiguration.isSupported else {
                    self.emit("lost", ["message":"Camera access and AR tracking required"])
                    return
                }
                self.run(depth: data["depth"] as? Bool ?? true)
            }
        }
    }
    private func listen(_ channel: NWConnection) {
        channel.receiveMessage { [weak self] data, _, _, error in
            guard let self, self.hub === channel, error == nil else { return }
            if let data, data.count <= 1024, let packet = String(data: data, encoding: .utf8) {
                self.emit("ack", ["packet":packet])
            }
            self.listen(channel)
        }
    }

    private func run(depth: Bool) {
        let config = ARWorldTrackingConfiguration()
        config.planeDetection = [.horizontal, .vertical]
        if depth && ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth) {
            config.frameSemantics.insert(.sceneDepth)
        }
        if locating {
            guard let data = try? Data(contentsOf: worldURL),
                  let map = try? NSKeyedUnarchiver.unarchivedObject(ofClass: ARWorldMap.self, from: data) else {
                emit("lost",["message":"No saved camera reference"])
                return
            }
            config.initialWorldMap = map
        }
        start = ProcessInfo.processInfo.systemUptime
        lastFrame = 0; lastPose = 0; lastLink = 0; total = 0
        previous = nil; processing = false; linkPending = false
        preview.isHidden = false
        UIApplication.shared.isIdleTimerDisabled = true
        preview.session.run(config, options: [.resetTracking, .removeExistingAnchors])
        if radio { location.requestWhenInUseAuthorization() }
    }
    private func stop() {
        hub?.cancel()
        hub = nil
        preview.session.pause()
        preview.isHidden = true
        UIApplication.shared.isIdleTimerDisabled = false
        token = ""
    }
    @objc private func background() {
        guard !token.isEmpty else { return }
        if locating { emit("ended"); stop() }
        else if !processing { save() }
    }
    private func save() {
        guard !processing && !token.isEmpty else { return }
        processing = true
        let expected = token
        DispatchQueue.main.asyncAfter(deadline: .now()+6) { [weak self] in
            guard let self, self.token == expected, self.processing else { return }
            self.emit("saved", ["world":false])
            self.stop()
        }
        preview.session.getCurrentWorldMap { [weak self] map, _ in
            DispatchQueue.main.async {
                guard let self, self.token == expected else { return }
                var ok = false
                if let map {
                    do {
                        let data = try NSKeyedArchiver.archivedData(withRootObject: map, requiringSecureCoding: true)
                        let url = self.worldURL
                        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
                        try data.write(to: url, options: [.atomic,.completeFileProtection])
                        var file = url, values = URLResourceValues()
                        values.isExcludedFromBackup = true
                        try file.setResourceValues(values)
                        ok = true
                    } catch { ok = false }
                }
                self.emit("saved",["world":ok]); self.stop()
            }
        }
    }

    private func readLink(_ time: Double) {
        guard radio, !linkPending, time - lastLink > 1,
              location.authorizationStatus == .authorizedWhenInUse || location.authorizationStatus == .authorizedAlways else { return }
        lastLink = time; linkPending = true
        let expected = token
        NEHotspotNetwork.fetchCurrent { [weak self] network in
            DispatchQueue.main.async {
                guard let self, self.token == expected else { return }
                self.linkPending = false
                guard let address = network?.bssid else { return }
                // Only this walk can correlate successive identifiers.
                let digest = SHA256.hash(data: Data((self.walkID + address).utf8))
                self.emit("link", ["link":Data(digest.prefix(8)).base64EncodedString()])
            }
        }
    }
    func session(_ session: ARSession, cameraDidChangeTrackingState camera: ARCamera) {
        guard !token.isEmpty else { return }
        if case .normal = camera.trackingState { return }
        emit("lost",["message":locating ? "Look around a saved doorway" : "Tracking paused · move slowly"])
    }
    func session(_ session: ARSession, didFailWithError error: Error) {
        emit("lost", ["message":error.localizedDescription])
    }
    func session(_ session: ARSession, didUpdate frame: ARFrame) {
        guard !token.isEmpty, !processing, case .normal = frame.camera.trackingState,
              frame.timestamp > start, frame.timestamp - lastPose >= 0.12 else { return }
        let m = frame.camera.transform
        let p = m.columns.3
        let heading = atan2(-m.columns.2.x, m.columns.2.z)
        let position: [String:Any] = ["x":p.x, "y":p.y, "z":p.z, "yaw":heading, "t":frame.timestamp-start]
        let planes = frame.anchors.compactMap { $0 as? ARPlaneAnchor }
        var event: [String:Any] = ["p":position, "depth":frame.sceneDepth != nil]
        if let floor = planes.filter({ $0.classification == .floor }).map({ $0.transform.columns.3.y }).min() {
            event["floor"] = floor
        }
        emit("pose",event)
        lastPose = frame.timestamp
        if locating { return }
        readLink(frame.timestamp)
        guard frame.timestamp-lastFrame >= 0.45, total < 150 else { return }
        if let prev = previous, simd_distance(prev.columns.3,p)<0.32,
           simd_dot(prev.columns.2,m.columns.2)>0.955 { return }
        lastFrame = frame.timestamp
        if frame.sceneDepth == nil {
            let triangles = planes.prefix(80).map { anchor -> [Float] in
                let geo = anchor.geometry
                let vertices = geo.vertices
                let indices = geo.triangleIndices
                var out = [Float]()
                out.reserveCapacity(geo.triangleCount * 9)
                for i in 0..<(geo.triangleCount*3) {
                    let local = vertices[Int(indices[i])]
                    let world = anchor.transform * SIMD4<Float>(local,1)
                    out.append(contentsOf:[world.x,world.y,world.z])
                }
                return out
            }
            emit("planes",["planes":triangles])
        }
        if let data = camera.encode(frame) {
            emit("frame",["frame":data]); total += 1; previous = m
        }
    }
}
