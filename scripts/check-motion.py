"""Run a generated walk in the bundled WebGL viewer, without a phone or hub."""
from pathlib import Path
import sys
from playwright.sync_api import sync_playwright


def prepare(browser, page_path, count, fallback=False, live=False):
    page = browser.new_page(viewport={"width": 380, "height": 300}, device_scale_factor=2)
    page.set_default_timeout(30000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    # Observe the actual draw calls, independent of software GPU speed.
    page.add_init_script("""(() => {
        window.drawStats = []
        const proto = WebGL2RenderingContext.prototype
        const draw = proto.drawElements
        proto.drawElements = function(mode, size, ...args) {
          if (size > 3000) drawStats.push([size / 3, this.drawingBufferWidth, performance.now()])
          return draw.call(this, mode, size, ...args)
        }
    })()""")
    if fallback:
        page.add_init_script("window.Worker = class { constructor() { throw Error('Disabled in check') } }")
    if live:
        page.add_init_script("""(() => {
          window.patches=[]
          window.replies=[]
          window.acks=[]
          window.hold=true
          window.ReactNativeWebView={postMessage:m=>acks.push(m)}
          const post=Worker.prototype.postMessage
          Worker.prototype.postMessage=function(message,...rest){
            const {id,job}=message
            if(job?.tile) window.decoder=this
            if(job?.inputs){
              const buffers=new Set()
              let updated=0
              for(const input of job.inputs){
                if(typeof input==='number') continue
                updated++
                for(const a of [input.position,input.indices,input.quick])
                  if(a) buffers.add(a.buffer)
              }
              const bytes=[...buffers].reduce((n,b)=>n+b.byteLength,0)
              const deliver=this.onmessage
              this.onmessage=e=>{
                if(e.data.id!==id) return deliver.call(this,e)
                this.onmessage=deliver
                replies.push(e.data.result.fullCount/3)
                if(!hold) return deliver.call(this,e)
                hold=false
                window.release=()=>{window.release=null;deliver.call(this,e)}
              }
              const start=performance.now()
              post.call(this,message,...rest)
              patches.push({updated,bytes,total:job.inputs.length,separate:this!==decoder,
                            ms:performance.now()-start})
            } else post.call(this,message,...rest)
          }
        })()""")
    page.goto(page_path.resolve().as_uri())
    page.evaluate("""([count,live]) => {
        const n=96*72, bytes=new Uint8Array(Math.ceil((93+5*n)/9)*9), data=new DataView(bytes.buffer)
        data.setInt16(0,32767,true)
        data.setUint16(2,96,true)
        data.setUint16(4,72,true)
        bytes[8]=2
        for(let i=0;i<n;i++){
          data.setUint16(93+2*i,1800+Math.round(Math.cos(i%96/8)*7),true)
          bytes.set([90,160,180],93+2*n+3*i)
        }
        const tiles=Array.from({length:count+(live?3:0)},(_,i)=>{
          const params=[80,80,48,36,1,0,0,0,0,1,0,0,0,0,1,0,(i%16)*.095,1.45,Math.floor(i/16)*.56,1]
          params.forEach((val,j)=>data.setFloat32(9+4*j,val,true))
          return {index:i,cloud:btoa(String.fromCharCode(...bytes))}
        })
        const marker={x:.7,y:1.45,z:3.5,yaw:0,tilt:0}
        const model={path:[marker],rooms:[],names:['Home'],views:[],zones:[],doors:[],marker,static:true}
        if(live){
          model.static=false
          window.push=(slot,i,batch)=>receive({...model,tiles:[{...tiles[i],index:slot}],batch})
        }
        window.receive({...model,tiles:tiles.slice(0,count)})
    }""", [count,live])
    page.locator("#scene[data-mesh-state=ready]").wait_for()
    return page, errors


def measure(browser, page_path, count, fallback=False):
    page, errors = prepare(browser, page_path, count, fallback)
    page.locator("[data-layer=solid]").click()
    page.locator("#scene[data-mesh-state=ready]").wait_for()
    page.locator("#mode").click()
    page.evaluate("window.drawStats.length=0")
    page.keyboard.down("ArrowRight")
    page.evaluate("""async () => {
        for (let i = 0; i < 90 && drawStats.filter(([,w])=>w===380).length < 5; i++)
          await new Promise(requestAnimationFrame)
    }""")
    page.keyboard.up("ArrowRight")
    page.evaluate("""async () => {
        for (let i = 0; i < 90 && drawStats.at(-1)?.[1] !== 760; i++)
          await new Promise(requestAnimationFrame)
    }""")
    assert page.evaluate("drawStats.at(-1)?.[1]===760")
    moving, stopped = page.evaluate("[drawStats.find(([,w])=>w===380)[0], drawStats.at(-1)[0]]")
    assert not errors, errors
    page.close()
    return moving, stopped


def live_solid(browser, page_path, count):
    page, errors = prepare(browser, page_path, count, live=True)
    def until(condition):
        page.evaluate("""async () => {
          const start=performance.now()
          while (!(%s)) {
            if (performance.now()-start>20000) throw Error("No progress")
            await new Promise(requestAnimationFrame)
          }
        }""" % condition)

    # Finish decoding a new tile while the previous solid reply is held.
    page.locator("[data-layer=solid]").click()
    until("!!window.release")
    assert page.locator("#preparing").inner_text() == "Building solid model…"
    assert page.evaluate("!drawStats.some(([faces])=>faces===replies[0])")
    page.evaluate("i => push(i,i,1)", count)
    until("acks.includes('decoded:1')")
    page.evaluate("release()")
    ready = page.locator("#scene[data-mesh-state=ready]")
    ready.wait_for()
    until("drawStats.some(([faces])=>faces===replies[1])")
    assert page.evaluate("drawStats.some(([faces])=>faces===replies[0])")
    # Hold the next reply and replace an input before it returns. The
    # intermediate model now contains a retired tile and must never draw.
    assert page.evaluate("""i=>{
        hold=true
        push(i,i,2)
        return document.querySelector('#preparing').hidden
    }""", count + 1)
    until("!!window.release")
    page.locator("#preparing").wait_for()
    assert page.locator("#preparing").inner_text() == "Updating solid model…"
    page.evaluate("i => push(0,i,3)", count + 2)
    until("acks.includes('decoded:3')")
    page.evaluate("drawStats.length=0;release()")
    ready.wait_for()
    until("drawStats.some(([faces])=>faces===replies[3])")
    assert page.evaluate("replies[2]!==replies[3] && !drawStats.some(([f])=>f===replies[2])")
    assert page.locator("#preparing").is_hidden()
    updates = page.evaluate("patches")
    assert [p["total"] for p in updates] == [count, count+1, count+2, count+2], updates
    assert all(p["separate"] for p in updates), updates
    assert [p["updated"] for p in updates] == [count, 1, 1, 1], updates
    assert all(p["bytes"] == updates[0]["bytes"] // count for p in updates[1:]), updates
    assert not errors, errors
    print("Live Solid input bytes", [p["bytes"] for p in updates],
          "triangles", page.evaluate("replies"), flush=True)
    page.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=["--enable-unsafe-swiftshader"])
        for root in sys.argv[1:] or ["dist"]:
            for count, expected in [(8, 86855), (32, 312222), (96, 936666), (144, 1404999)]:
                moving, stopped = measure(browser, Path(root) / "scene.html", count)
                assert stopped == expected and 0 < moving <= stopped, (moving, stopped)
                if not sys.argv[1:]:
                    assert moving < stopped // 5, (moving, stopped)
                print(root, count, "surfaces", moving, "triangles in motion,", stopped, "at rest", flush=True)
        if not sys.argv[1:]:
            moving, stopped = measure(browser, Path("dist/scene.html"), 8, fallback=True)
            assert 0 < moving < stopped // 5 and stopped == 86855
            print("Checked motion and restoration without a web worker")
            live_solid(browser, Path("dist/scene.html"), 8)
            live_solid(browser, Path("dist/scene.html"), 142)
        browser.close()
