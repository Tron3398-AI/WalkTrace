"""Optional browser check using Playwright. Only generated data is served."""
import base64
import json
import struct
import subprocess
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def textured_tile():
    # Use the real hub encoder so a missing image permission or a broken UV
    # atlas fails in the same WebGL context as the embedded phone viewer.
    code = """
    import { reconstruct } from './hub/geometry.mjs'
    import { picture } from './tests/scene.js'
    const mm=Buffer.alloc(96*72*2)
    for(let i=0;i<96*72;i++)mm.writeUInt16LE(1700,2*i)
    const depth={w:96,h:72,k:[80,80,48,36],mm:mm.toString('base64'),
      m:[1,0,0,0,0,1,0,0,0,0,1,0,0,1.3,0,1]}
    process.stdout.write(reconstruct(picture(5),depth,{x:0,y:1.3,z:0,yaw:0,tilt:0},[],null,null,2))
    """
    return subprocess.check_output(["node", "--input-type=module", "-e", code], cwd=ROOT, text=True)


def rectangle(x):
    return [{"x": x + dx, "z": z} for dx, z in [(0, -1.8), (3.4, -1.8), (3.4, 2.2), (0, 2.2)]]


def tile():
    data = bytearray(struct.pack("<hHHH?", 32767, 48, 90, 4320, False))
    for i in range(48 * 90):
        data.extend(struct.pack("<hhhBBB", i // 48 * 4 - 380, i % 48 * 4, -129, 56, 150, 159))
    return base64.b64encode(data).decode("ascii")


path = [{"x": -3 + i * 0.48, "z": 0.55} for i in range(14)]
rooms = [rectangle(-4), rectangle(0.6)]
context = {
    "names": ["Home", "Office", "Kitchen"],
    "zones": [1, 2], "lookup": False, "model": "depth", "faces": 512,
    "views": [{**path[2], "zone": 1}, {**path[9], "zone": 2}],
    "match": -1, "path": path, "doors": [],
    "cells": [{**p, "ms": 9 + i * 6, "dbm": None} for i, p in enumerate(path)],
}
data = {
    "stage": "installed", "live": True, "displayId": 1, "version": 2, "surfaces": 1, "rooms": rooms,
    "points": [{**path[2], "active": True}], "context": context,
}
model = {**context, "rooms": rooms, "static": True, "marker": path[2], "tiles": [{"index": 0, "cloud": tile()}]}
viewer = (ROOT / "dist/dashboard.html").read_text().replace("STAGE_ID", "installed")
scene = (ROOT / "dist/scene.html").read_text()
replay = {
    "version": 1, "id": "test", "source": "steps", "date": 1, "name": "Generated walk",
    "points": [{**p, "y": 1.5, "seg": 0, "t": i * 0.52, "yaw": 0} for i, p in enumerate(path)],
    "frames": [], "walls": [], "events": [], "samples": [], "planes": [], "tiles": [tile()],
    "rooms": [{**path[2], "name":"Office"}, {**path[9], "name":"Kitchen"}],
    "scan":{"rooms":rooms, "model":"depth", "names":context["names"], "zones":[1,2],
            "views":[{**v, "yaw":0.5, "tilt":0.2} for v in context["views"]],
            "cells":[{**p,"n":2,"quality":i%3,"loss":0,"jitter":i+1} for i,p in enumerate(context["cells"])]},
}
standalone = (ROOT / "dist/index.html").read_text().replace(
    "<body>", '<body><script id="hub-walk" type="application/json">' + json.dumps({"walk": replay}) + "</script>", 1
)
pages = {
    "/map": ("text/html", standalone),
    "/replay": ("text/html", (ROOT / "dist/index.html").read_text().replace("<body>", "<body data-file-view>")) ,
    "/": ("text/html", viewer),
    "/scene": ("text/html", scene),
    "/geometry": ("application/json", json.dumps({"version": 2, "tiles": [tile()]})),
    "/route": ("application/json", json.dumps(data)),
}


def route_local(route):
    url = route.request.url
    if not url.startswith("http://walktrace.test/"):
        return route.abort()
    route_path = url.removeprefix("http://walktrace.test")
    if route_path not in pages:
        return route.abort()
    kind, body = pages[route_path]
    route.fulfill(body=body, content_type=kind + "; charset=utf-8")


def assert_size(canvas, w, h):
    box = canvas.bounding_box()
    assert abs(box["width"] - w) < 1 and abs(box["height"] - h) < 1, box


with sync_playwright() as pw:
    browser = pw.chromium.launch(args=["--enable-unsafe-swiftshader"])
    errors = []
    for w, h, ratio in [(358, 340, 3), (1280, 700, 2)]:
        page = browser.new_page(viewport={"width": w, "height": h}, device_scale_factor=ratio)
        page.set_default_timeout(6000)
        page.route("**/*", route_local)
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto("http://walktrace.test/scene")
        # Check actual pixels on the WebGL canvas, independent of status text and labels.
        page.evaluate("m => window.receive(m)", {**model, "tiles": []})
        page.locator(".tag", has_text="Office").wait_for()
        page.evaluate("() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))")
        before = page.locator("canvas").screenshot(scale="css")
        page.evaluate("m => window.receive(m)", model)
        page.locator("#scene[data-mesh-state=ready]").wait_for()
        page.evaluate("() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))")
        assert before != page.locator("canvas").screenshot(scale="css"), "No change after receiving depth"
        tag = page.locator(".tag", has_text="Office")
        tag.wait_for(state="hidden")
        assert page.locator("#path").get_attribute("aria-pressed") == "false"
        color = page.locator("canvas").screenshot(scale="css")
        page.locator("[data-layer=solid]").click()
        page.locator("#scene[data-mesh-state=ready]").wait_for()
        assert page.locator("canvas").screenshot(scale="css") != color
        page.locator("[data-layer=layout]").click()
        tag.wait_for()
        page.locator("[data-layer=color]").click()
        page.locator("#path").click()
        tag.wait_for()
        page.locator("#path").click()
        tag.wait_for(state="hidden")
        page.locator("#fit").click()
        assert_size(page.locator("canvas"), w, h)
        assert "1 surface" in page.locator("#help").inner_text()
        page.locator("#mode").click()
        assert page.locator("#pad").is_visible()
        page.locator("#mode").click()
        assert page.locator("#pad").is_hidden()
        page.evaluate("m=>window.receive(m)", {**model, "enter":True, "marker":None})
        assert page.locator("#pad").is_visible()
        page.locator("#next").click()
        assert "View 2 of 2" in page.locator("#help").inner_text()
        page.locator("#spots").click()
        # Each walked edge becomes two wall runs in the actual 3D viewer's inset plan.
        assert page.locator('#floor polyline[stroke="#638278"]').count() == 10
        assert page.locator('#floor polyline[stroke="#83b4aa"]').count() == 1
        page.get_by_role("button", name="Office").click()
        assert "View 1 of 2 · Office" in page.locator("#help").inner_text()
        page.locator("#spots").click()
        page.locator("#floor circle").nth(1).click()
        assert "View 2 of 2 · Kitchen" in page.locator("#help").inner_text()
        page.locator("#mode").click()
        assert page.locator("#pad").is_hidden()
        page.evaluate("""() => {
          window.loadedTexture = false
          const create = document.createElementNS.bind(document)
          document.createElementNS = (...args) => {
            const el = create(...args)
            if (el instanceof HTMLImageElement)
              el.addEventListener('load', () => { document.documentElement.dataset.textured = String(el.naturalWidth >= 192) })
            return el
          }
        }""")
        photo_scene = {**model, "reset": True, "marker": None, "enter": True,
                       "tiles": [{"index": 0, "cloud": textured_tile()}],
                       "views": [{"x": 0, "y": 1.3, "z": 0, "yaw": 0, "tilt": 0}]}
        page.evaluate("m=>window.receive(m)", photo_scene)
        page.locator("html[data-textured=true]").wait_for(state="attached")
        assert page.locator("#pad").is_visible()
        print("Checked textured depth, 3D scene, floor labels and first-person controls at", w, h)
        live = {**photo_scene, "static": False, "enter": False, "marker": photo_scene["views"][0]}
        page.evaluate("d=>window.receive(d)", live)
        page.locator("#follow").click()
        assert "Phone view" in page.locator("#help").inner_text()
        assert page.locator("#pad").is_hidden() and page.locator("#fit").is_hidden()
        assert page.locator("[data-layer=layout]").is_hidden()
        live.update({"reset":False,"tiles":[]})
        stationary = page.locator("canvas").screenshot(scale="css")
        live["marker"] = {**live["marker"], "yaw":0.45, "tilt":0.2, "x":0.15}
        page.evaluate("d=>window.receive(d)", {"partial": True, "marker": live["marker"]})
        page.wait_for_timeout(490)
        assert stationary != page.locator("canvas").screenshot(scale="css"), "phone camera did not turn"
        page.locator("#follow").click()
        assert page.locator("#fit").is_visible()
        page.locator("#follow").click()
        page.evaluate("d=>window.receive(d)", {"partial": True, "marker": None})
        assert page.locator("#follow").is_hidden() and page.locator("#fit").is_visible()
        assert page.locator("[data-layer=layout]").is_visible()
        print("Checked live perspective, turning, overview and loss of tracking at", w, h)
        # Run the same producer as the phone, with a mocked native messaging
        # boundary and a real WebGL scene, mesh worker and frame scheduler.
        page.goto("http://walktrace.test/scene")
        producer = subprocess.check_output([
            "node_modules/.bin/esbuild", "phone/model-stream.js", "--bundle",
            "--format=iife", "--global-name=WalkTraceProducer"
        ], cwd=ROOT, text=True)
        page.evaluate("""([model,cloud]) => {
          """ + producer + """
          const producer = WalkTraceProducer.modelStream
          const bytes = Uint8Array.from(atob(cloud),c=>c.charCodeAt(0))
          const view = new DataView(bytes.buffer)
          const surfaces = Array.from({length:9},(_,i)=>{
            view.setFloat32(9+16*4,i*.05,true)
            return {x:i*.05, y:1.3,z:0,yaw:0,zone:1,count:6912,cloud:btoa(String.fromCharCode(...bytes))}
          })
          window.receipts = []
          const stream = producer((meta,packet)=>window.receive({...JSON.parse(meta), ...packet}))
          window.ReactNativeWebView = { postMessage(msg) {
            window.receipts.push([msg,document.querySelector('#scene').dataset.meshState,
              document.querySelector('#preparing').textContent])
            document.documentElement.dataset.receipts = window.receipts.length
            stream.message(msg)
          }}
          stream.update({...model,native:true,surfaces},null,true)
          stream.message('ready')
        }""", [model, photo_scene["tiles"][0]["cloud"]])
        page.locator('html[data-receipts="3"]').wait_for(state="attached")
        receipts = page.evaluate("receipts")
        assert [row[0] for row in receipts] == ["decoded:1", "decoded:2", "decoded:3"], receipts
        assert "4 of 9" in receipts[0][2] and "8 of 9" in receipts[1][2], receipts
        assert receipts[-1][1] == "ready", receipts
        page.locator("#preparing").wait_for(state="hidden")
        assert page.locator("#pad").is_visible()
        page.locator("#next").click()
        assert "View 2 of 9" in page.locator("#help").inner_text()
        page.locator("#mode").click()
        assert "9 surfaces" in page.locator("#help").inner_text()
        print("Checked progressive phone model loading and room navigation at", w, h)
        if w > 1000:
            page.goto("http://walktrace.test/")
            frame = page.frame_locator("iframe")
            frame.locator("[data-layer=layout]").click()
            frame.locator(".tag", has_text="Kitchen").wait_for()
            assert "512 mesh faces" in page.locator("#meter").inner_text()
            assert "Office" in page.locator("#area").inner_text()
            assert "21 ms delay" in page.locator("#here").inner_text()
            page.locator("#here").click()
            assert "Office · 21 ms" in page.locator("#spot").inner_text()
            page.get_by_role("button", name="Live 3D").click()
            size = page.locator("iframe").bounding_box()
            assert_size(frame.locator("canvas"), size["width"], size["height"])
            page.get_by_role("button", name="Floor plan").click()
            assert page.locator("canvas").is_visible()
            page.get_by_role("button", name="Wi-Fi", exact=True).click()
            assert "14 measured cells" in page.locator("#legend").inner_text()
            page.get_by_text("Compare rooms", exact=True).wait_for()
            assert page.locator("#byRoom").is_visible()
            area = page.locator("#compare").bounding_box()
            drawing = page.locator("canvas").bounding_box()
            assert area["x"] >= drawing["x"] + drawing["width"]
            page.locator("#byRoom button", has_text="Office").click()
            assert "Office · 33 ms" in page.locator("#spot").inner_text()
            page.locator("#byRoom button", has_text="Kitchen").click()
            assert "Kitchen · 87 ms" in page.locator("#spot").inner_text()
            page.get_by_text("Compare rooms", exact=True).click()
            assert page.locator("canvas").bounding_box()["width"] > drawing["width"]
            page.get_by_text("Compare rooms", exact=True).click()
            page.get_by_role("button", name="Worst · 87 ms", exact=True).click()
            assert "Kitchen · 87 ms" in page.locator("#spot").inner_text()
            page.get_by_role("button", name="Best · 9 ms").click()
            assert "Office · 9 ms" in page.locator("#spot").inner_text()
            page.get_by_role("button", name="Clear").click()
            assert "Select a spot" in page.locator("#spot").inner_text()
            page.locator("select").select_option("dbm")
            assert "unavailable" in page.locator("#legend").inner_text()
            assert page.locator("#byRoom button", has_text="Office").is_disabled()
            assert "missing" in page.locator("#byRoom").inner_text()
            page.get_by_role("button", name="Live 3D").click()
            frame.locator(".tag", has_text="Office").wait_for()
            # Delay a surface response while a second, then a missing, pose arrives.
            # Watch the messages delivered to the actual scene across that delay.
            page.evaluate("""() => {
              window.shown = []
              window.markerUpdates = []
              document.querySelector('iframe').contentWindow.addEventListener('message', ({data}) => {
                if(data.type!=='walktrace')return
                shown.push([data.model.marker?.x ?? null, data.model.tiles.length])
                if(data.model.partial && 'marker' in data.model) markerUpdates.push(Object.keys(data.model))
              })
              const fetchNow = window.fetch
              window.fetch = (url,options) => {
                if (url !== '/geometry?since=2') return fetchNow(url,options)
                return new Promise(resolve => { window.releaseMesh = cloud =>
                  resolve(new Response(JSON.stringify({version:3,changes:[{index:1,cloud}]})))
                })
              }
            }""")
            moving = {**data, "version": 3, "surfaces": 2}
            pages["/route"] = ("application/json", json.dumps(moving))
            page.wait_for_function("typeof window.releaseMesh === 'function'")
            moving["context"] = {**context, "surfaceCue": "sparse"}
            moving["points"] = [{**path[10], "active": True}]
            pages["/route"] = ("application/json", json.dumps(moving))
            page.wait_for_function("x => shown.some(([pos]) => pos===x)", arg=path[10]["x"])
            assert "Sparse depth here" in page.locator("#guide").inner_text()
            search = {**moving, "points": [], "context": {**context, "lookup": True, "turn": 20}}
            pages["/route"] = ("application/json", json.dumps(search))
            page.get_by_text("Stay in place. Turn the phone 20° right slowly.", exact=True).wait_for()
            assert page.locator("#walk").is_hidden()
            assert page.locator("#area").text_content() == ""
            page.wait_for_function("shown.at(-1)?.[0] === null")
            page.evaluate("cloud => window.releaseMesh(cloud)", tile())
            page.wait_for_function("shown.some(([,tiles]) => tiles===1)")
            assert page.evaluate("shown.find(([,tiles]) => tiles===1)[0]") is None
            updates = page.evaluate("markerUpdates")
            assert len(updates) >= 2 and all("path" not in keys and "views" not in keys for keys in updates)
            print("Checked live pose and clearing while a 3D surface was delayed")
            del search["context"]["turn"]
            for tilt, direction in [(-28, "up"), (13, "down")]:
                search["context"]["tiltBy"] = tilt
                pages["/route"] = ("application/json", json.dumps(search))
                page.get_by_text(f"Stay in place. Tilt the phone {abs(tilt)}° {direction} slowly.", exact=True).wait_for()
                assert page.locator("#walk").is_hidden()
                assert page.locator("#area").text_content() == ""
            del search["context"]["tiltBy"]
            search["context"]["reason"] = "depth"
            pages["/route"] = ("application/json", json.dumps(search))
            page.locator("#meter", has_text="Waiting for LiDAR").wait_for()
            assert page.locator("#walk").is_hidden() and page.locator("#area").text_content() == ""
            search["context"].update({"turn": None, "reason": "boundary"})
            pages["/route"] = ("application/json", json.dumps(search))
            page.get_by_text("Estimate crosses a mapped wall", exact=False).wait_for()
            search["context"]["turn"] = 0
            pages["/route"] = ("application/json", json.dumps(search))
            page.get_by_text("Hold still while we check this angle.", exact=True).wait_for()
            search["context"]["surfaceCount"] = 3
            pages["/route"] = ("application/json", json.dumps(search))
            page.get_by_text("Restoring 3D 2 of 3", exact=False).wait_for()
            assert page.locator("#save").is_hidden()
            assert "Hold still" in page.locator("#meter").inner_text()
            search["surfaces"] = 3
            pages["/route"] = ("application/json", json.dumps(search))
            page.locator("#save").wait_for()
            assert "Restoring" not in page.locator("#meter").inner_text()
            print("Checked 3D recovery progress, location guidance and export availability")
            # Restore a camera-free map in the same dashboard and verify that
            # switching sessions clears both marker and renderer controls.
            saved = {**data, "displayId": 2, "points": [], "context": {**context, "preview": True, "expected": 2}}
            pages["/route"] = ("application/json", json.dumps(saved))
            page.get_by_text("Receiving saved map", exact=False).wait_for()
            assert page.locator("#walk").is_hidden()
            assert page.locator("#area").text_content() == ""
            assert page.locator("#save").is_hidden()
            saved["context"]["expected"] = 1
            pages["/route"] = ("application/json", json.dumps(saved))
            page.get_by_text("Saved map · 2 rooms", exact=False).wait_for()
            assert page.locator("#save").is_visible()
            assert "Camera off" in page.locator("output").inner_text()
            frame.locator("#mode").click()
            frame.locator("#spots").click()
            frame.get_by_role("button", name="Kitchen").click()
            assert "Kitchen" in frame.locator("#help").inner_text()
            pages["/route"] = ("application/json", json.dumps({"stage":"installed","points":[],"live":False}))
            page.locator("#tools").wait_for(state="hidden")
            assert page.locator("iframe").is_hidden()
            assert page.locator("iframe").get_attribute("src") is None
            print("Checked live tabs, Wi-Fi values, preview sync, saved views and clearing")
            page.add_init_script("""window.stats={draws:0, max:0, batches:[]}
              const gl=WebGL2RenderingContext.prototype, draw=gl.drawElements
              const instances=gl.drawElementsInstanced
              gl.drawElementsInstanced=function(mode,n,type,offset,count) {
                window.stats.batches.push(count)
                return instances.call(this,mode,n,type,offset,count)
              }
              gl.drawElements=function(mode,n,...args) {
                window.stats.draws++
                window.stats.max=Math.max(n,window.stats.max)
                return draw.call(this,mode,n,...args)
              }
            """)
            page.goto("http://walktrace.test/map")
            page.locator("#scene[data-mesh-state=ready]").wait_for()
            page.wait_for_timeout(450)
            full = page.evaluate("window.stats.max")
            assert full > 10000, full
            idle = page.evaluate("window.stats.draws")
            page.wait_for_timeout(240)
            assert page.evaluate("window.stats.draws") == idle
            page.locator("[data-mode=walk]").click()
            page.keyboard.down("ArrowRight")
            page.wait_for_timeout(220)
            page.evaluate("window.stats.max=0")
            page.wait_for_timeout(350)
            moving = page.evaluate("window.stats.max")
            page.keyboard.up("ArrowRight")
            page.wait_for_timeout(500)
            restored = page.evaluate("window.stats.max")
            assert 0 < moving < full and restored == full, (moving, full, restored)
            page.locator("#play").click()
            page.wait_for_timeout(800)
            assert int(page.locator("#scrub").input_value()) > 0
            print("Checked replay, idle rendering, motion detail and full detail after stopping")
            page.locator("#play").click()
            page.locator("[data-mode=map]").click()
            page.locator("[data-style=layout]").click()
            page.locator(".tag", has_text="Office").wait_for()
            page.locator("[data-style=solid]").click()
            page.locator("#scene[data-mesh-state=ready]").wait_for()
            page.locator("[data-style=color]").click()
            page.locator("#stops .row", has_text="Kitchen").click()
            assert "View 2 of 2" in page.locator("#where").inner_text()
            page.locator("#nextPose").click()
            assert "View 1 of 2" in page.locator("#where").inner_text()
            page.locator("[data-mode=wifi]").click()
            page.locator("#layer").select_option("quality")
            assert "Best Good" in page.locator("#description").inner_text()
            page.locator("#layer").select_option("jitter")
            assert "Worst 14 ms" in page.locator("#description").inner_text()
            page.evaluate("() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))")
            assert page.evaluate("stats.batches.slice(-2)") == [14, 14]
            assert page.locator("#layer option[value=dbm]").is_disabled()
            print("Checked replay styles, room views and Wi-Fi layers")
            page.locator("#library").click()
            page.get_by_role("button", name="Open a walk file").wait_for()
            page.locator("#file").set_input_files({
                "name":"import.walktrace", "mimeType":"application/octet-stream",
                "buffer":json.dumps({**replay,"name":"Reopened walk"}).encode()})
            page.get_by_role("heading", name="Reopened walk").wait_for()
            page.locator("#nextPose").click()
            assert "View 1 of 2" in page.locator("#where").inner_text()
            print("Checked reimporting a viewer file from My walks")
            requests = []
            page.on("request",lambda r: requests.append(r.url))
            page.add_init_script("window.dbOpens=0; indexedDB.open=()=>{dbOpens++; throw Error('Unexpected storage')}")
            page.goto("http://walktrace.test/replay")
            page.locator("#chooseFile").wait_for()
            assert page.locator("#desk").is_hidden()
            def choose_file(content):
                page.locator("#localFile").set_input_files({
                  "name":"scan.walktrace", "mimeType":"application/octet-stream", "buffer":content})
            choose_file(b'{}')
            page.get_by_text("Could not open the scan", exact=False).wait_for()
            choose_file(json.dumps(replay).encode())
            page.locator("#nextPose").click()
            assert page.locator("#source").inner_text().lower() == "saved file · local replay"
            assert page.evaluate("window.dbOpens") == 0
            assert all(s.startswith("blob:") or s == "http://walktrace.test/replay" for s in requests)
            print("Checked local file recovery without IndexedDB or network uploads")
        page.close()
    browser.close()
    assert not errors, errors
