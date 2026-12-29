"""Check a measured gap and the height cut in the actual embedded scene."""
import json
from pathlib import Path
import subprocess
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def surfaces():
    program = """
    import { visualSession } from './hub/vision.mjs'
    import { visualLoop } from './phone/visual.js'
    import jpeg from 'jpeg-js'
    const hub=visualSession(), session='8'.repeat(32)
    let serial=0, now=5000, current
    const pose={x:0,y:1.35,z:0,yaw:0,tilt:0}
    const s={path:[pose],views:[],rooms:[],surfaces:[],zone:1,nativePose:pose,
      ready:true, native:true, depthReady:true, tracker:{state:{at:now}}}
    const channel={view:(action,msg)=>hub.accept({...msg,action,at:now,session,
      nonce:String(++serial).padStart(32,'0')},now)}
    const loop=visualLoop(s,channel,()=>current,()=>{},()=>now)
    function capture(p, hole){
      const w=96,h=72,mm=Buffer.alloc(2*w*h)
      for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        if(hole && x>=42 && x<54 && y>=30 && y<42)continue
        mm.writeUInt16LE(2000,2*(y*w+x))
      }
      const width=640,height=480
      const color=p.y>2?[220,50,70,255]:[45,174,145,255]
      const data=Buffer.alloc(width*height*4,Buffer.from(color))
      return {pose:p,photo:jpeg.encode({data,width,height},80).data.toString('base64'),
        depth:{w,h,mm:mm.toString('base64'),k:[80,80,48,36],
        m:[1,0,0,0,0,1,0,0,0,0,1,0,0,p.y,0,1]}}
    }
    for(const [p,hole] of [[pose,true],[pose,false],[{...pose,y:3.15},false]]){
      s.nativePose=p
      current=capture(p,hole)
      for(let i=0;i<(hole?1:4);i++){
        now+=540
        current.frameTime=now/1000
        s.tracker.state.at=now
        await loop.tick()
      }
    }
    const tiny=capture(pose,false)
    const bytes=Buffer.from(tiny.depth.mm,'base64')
    for(const j of [35,36])bytes.fill(0,2*(96*j+47),2*(96*j+49))
    tiny.depth.mm=bytes.toString('base64')
    const tiles=hub.geometry(session,now).tiles.slice()
    const {cloud,overlay}=hub.accept({...tiny,action:'learn',gridVersion:2,enhance:true,
      nonce:String(++serial).padStart(32,'0'),at:now,index:3,session},now)
    console.log(JSON.stringify({tiles,tiny:{cloud,overlay,index:0}}))
    """
    return json.loads(subprocess.check_output(
        ["node", "--input-type=module", "-e", program], cwd=ROOT
    ))


def pixels(page):
    return page.evaluate("""async () => {
      for(let i=0;i<4;i++) await new Promise(requestAnimationFrame)
      const gl=document.querySelector('canvas').getContext('webgl2')
      const w=gl.drawingBufferWidth,h=gl.drawingBufferHeight
      const a=new Uint8Array(w*h*4)
      gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,a)
      let center=0, high=0
      for(let y=0;y<h;y++) for(let x=0;x<w;x++){
        const i=(y*w+x)*4
        if(a[i+3]!==255)continue
        if(a[i]>160 && a[i+1]<100) high++
        if(x>=w/2-12 && x<w/2+12 && y>=h/2-12 && y<h/2+12 && a[i+1]>120) center++
      }
      return {center,high}
    }""")


if __name__ == "__main__":
    sample = surfaces()
    tiles = sample["tiles"]
    assert len(tiles) == 3
    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=["--enable-unsafe-swiftshader"])
        page = browser.new_page(viewport={"width": 358, "height": 340}, reduced_motion="reduce")
        page.set_default_timeout(10000)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.add_init_script("""(() => {
          const get=HTMLCanvasElement.prototype.getContext
          HTMLCanvasElement.prototype.getContext=function(name,opts){
            if(name==='webgl2')opts={...opts,preserveDrawingBuffer:true}
            return get.call(this,name,opts)
          }
        })()""")
        page.goto((ROOT / "dist/scene.html").as_uri())
        page.evaluate("""cloud=>{
          const p={x:0,y:1.35,z:0,yaw:0,tilt:0}
          receive({path:[p],marker:p,rooms:[],names:[],zones:[],views:[],tiles:[{index:0,cloud}]})
        }""", tiles[0])
        ready = page.locator('#scene[data-mesh-state="ready"]')
        ready.wait_for()
        page.locator("#follow").click()
        height = page.locator("#height")
        assert not height.is_visible()
        before = pixels(page)
        page.evaluate("cloud=>receive({partial:true,tiles:[{index:1,cloud}]})", tiles[1])
        ready.wait_for()
        after = pixels(page)
        print("Measured center pixels before and after", before, after, flush=True)
        assert before["center"] == 0 and after["center"] == 24 * 24
        page.locator("#follow").click()
        page.evaluate("cloud=>receive({partial:true,tiles:[{index:2,cloud}]})", tiles[2])
        ready.wait_for()
        page.locator("#fit").click()
        cut = pixels(page)
        height.click()
        full = pixels(page)
        height.click()
        again = pixels(page)
        print("Upper wall pixels in cutaway, full height and cutaway again", cut, full, again)
        assert full["high"] > 1500 and cut["high"] == again["high"] == 0
        page.locator("[data-layer=layout]").click()
        assert not height.is_visible()
        page.locator("[data-layer=color]").click()
        page.evaluate("""tile=>{
          const p={x:0,y:1.35,z:0,yaw:0,tilt:0}
          receive({path:[p],marker:p,rooms:[],names:[],zones:[],views:[],tiles:[tile],reset:true})
        }""", sample["tiny"])
        ready.wait_for()
        assert "4 filled" in page.locator("#enhanced").inner_text()
        quality = page.locator("#quality").bounding_box()
        assert quality["x"] + quality["width"] < height.bounding_box()["x"]
        page.locator("#follow").click()
        enhanced = pixels(page)["center"]
        page.locator("#measured").click()
        ready.wait_for()
        measured = pixels(page)["center"]
        page.locator("#enhanced").click()
        ready.wait_for()
        restored = pixels(page)["center"]
        print("Tiny gap in AI, measured, AI", enhanced, measured, restored)
        assert enhanced == restored == 576 and measured < enhanced - 15
        page.locator("[data-layer=solid]").click()
        ready.wait_for()
        page.locator("#measured").click()
        ready.wait_for()
        assert page.locator("#measured").get_attribute("aria-pressed") == "true"
        page.evaluate("cloud=>receive({partial:true,tiles:[{index:0,cloud}]})", tiles[1])
        ready.wait_for()
        assert not page.locator("#quality").is_visible()
        assert not errors, errors
        browser.close()
