"""Exercise live tile swaps in WebGL without a hub or a camera."""
from pathlib import Path
import json
import subprocess
import sys

from playwright.sync_api import sync_playwright


def tiles():
    # Deliberately make the fallback vertex color different from the JPEG.
    # The previous surface should stay on screen until the new texture loads.
    code = """
    import jpeg from 'jpeg-js'
    import {depthGrid} from './phone/grid.js'
    const w=96, h=72, n=w*h, mm=Buffer.alloc(n*2)
    const out=[[220,20,30],[20,210,50],[25,40,218]].map((rgb,i)=>{
      for(let k=0;k<n;k++) mm.writeUInt16LE(1600+i*160,k*2)
      const frame={w,h,mm:mm.toString('base64'),k:[80,80,48,36],
        m:[1,0,0,0,0,1,0,0,0,0,1,0,0,1.35,0,1]}
      const data=Buffer.alloc(n*16, Buffer.from([...rgb,255]))
      const jpg=jpeg.encode({data,width:w*2,height:h*2},90).data
      return depthGrid(frame,Buffer.alloc(3*n,100),jpg)
    })
    process.stdout.write(JSON.stringify(out))
    """
    return json.loads(subprocess.check_output(
        ["node", "--input-type=module", "-e", code], cwd=Path(__file__).resolve().parents[1]
    ))


def exercise(browser, path, fallback):
    page = browser.new_page(viewport={"width": 384, "height": 320})
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.set_default_timeout(10000)
    if fallback:
        page.add_init_script("window.Worker = class { constructor() { throw Error('No worker') } }")
    page.add_init_script("""(() => {
      window.deferred=[]
      window.hold=false
      window.acks=[]
      // The gray fallback RGB array contains only the linear equivalent
      // of byte value 100. Count WebGL uploads independently of geometry.
      window.colorBytes=0
      window.uvBytes=0
      const gl2=WebGL2RenderingContext.prototype
      const upload=gl2.bufferData
      gl2.bufferData=function(target,data,...args){
        if(target===this.ARRAY_BUFFER && data instanceof Float32Array &&
           data.length===96*72*3 && data.every(v=>Math.abs(v-0.12744)<0.0001))
          window.colorBytes+=data.byteLength
        if(target===this.ARRAY_BUFFER && data?.length===96*72*2)
          window.uvBytes+=data.byteLength
        return upload.call(this,target,data,...args)
      }
      window.ReactNativeWebView={postMessage:m=>acks.push(m)}
      const src=Object.getOwnPropertyDescriptor(HTMLImageElement.prototype,'src')
      Object.defineProperty(HTMLImageElement.prototype,'src',{...src,set(v){
        if(hold && v.startsWith('data:image/jpeg')) deferred.push((fail=false)=>
          fail ? this.dispatchEvent(new Event('error')) : src.set.call(this,v))
        else src.set.call(this,v)
      }})
      const original=HTMLCanvasElement.prototype.getContext
      HTMLCanvasElement.prototype.getContext=function(name,opts){
        if(name==='webgl2') opts={...opts,preserveDrawingBuffer:true}
        return original.call(this,name,opts)
      }
      window.pixel=async()=>{
        for(let i=0;i<3;i++) await new Promise(requestAnimationFrame)
        const gl=document.querySelector('canvas').getContext('webgl2')
        const rgba=new Uint8Array(4)
        gl.readPixels(gl.drawingBufferWidth/2,gl.drawingBufferHeight/2,1,1,gl.RGBA,gl.UNSIGNED_BYTE,rgba)
        return [...rgba]
      }
    })()""")
    def until(condition):
        page.evaluate("""async () => {
          const start=performance.now()
          while (!(%s)) {
            if (performance.now()-start>8000) throw Error("Tile stalled")
            await new Promise(requestAnimationFrame)
          }
        }""" % condition)

    page.goto(path.resolve().as_uri())
    page.evaluate("""tiles=>{
      const p={x:0,y:1.35,z:0,yaw:0,tilt:0}
      const base={path:[p],marker:p,rooms:[],names:[],zones:[],views:[],doors:[]}
      window.pushTile=(i,batch,reset=false)=>receive({...base,reset,batch,
        tiles:i===null ? [] : [{index:0,cloud:tiles[i]}]})
      pushTile(0,1)
    }""", tiles())
    until("acks.includes('decoded:1')")
    page.locator("#follow").click()
    first = page.evaluate("pixel()")
    assert first[0] > 180 and first[1] < 60, first
    print("Fallback RGB bytes on first textured draw", page.evaluate("colorBytes"), flush=True)
    assert page.evaluate("colorBytes") == 0
    print("UV bytes on first textured draw", page.evaluate("uvBytes"), flush=True)
    assert page.evaluate("uvBytes") == 96 * 72 * 2 * 2
    page.evaluate("hold=true;pushTile(1,2)")
    until("deferred.length===1")
    delayed = page.evaluate("pixel()")
    print("Initial and pending color pixels", first, delayed, flush=True)
    assert delayed == first and not page.evaluate("acks.includes('decoded:2')")
    # An older, superseded texture must never win, even if it arrives last.
    page.evaluate("pushTile(2,3)")
    until("deferred.length===2")
    assert page.evaluate("pixel()") == first
    page.evaluate("deferred.pop()()")
    until("acks.includes('decoded:3')")
    blue = page.evaluate("pixel()")
    assert blue[2] > 180 and blue[0] < 60, blue
    page.evaluate("deferred.pop()()")
    assert page.evaluate("pixel()") == blue
    page.locator("[data-layer=solid]").click()
    page.locator("#scene[data-mesh-state=ready]").wait_for()
    solid = page.evaluate("pixel()")
    assert solid != blue and solid[3] == 255, solid
    page.evaluate("pushTile(1,4)")
    until("deferred.length===1")
    assert page.evaluate("pixel()") == solid
    page.evaluate("deferred.pop()()")
    until("acks.includes('decoded:4')")
    assert page.evaluate("pixel()") == solid
    page.locator("#scene[data-mesh-state=ready]").wait_for()
    page.locator("[data-layer=color]").click()
    green = page.evaluate("pixel()")
    assert green[1] > 175 and green[2] < 70, green
    # Reset must discard the old room immediately, even with an identical
    # pending tile in the next map. Failed JPEG decoding still gets an ack.
    page.evaluate("pushTile(0,5)")
    until("deferred.length===1")
    page.evaluate("pushTile(0,6,true)")
    until("deferred.length===2")
    page.evaluate("deferred.shift()()")
    assert page.evaluate("pixel()") not in (first, green)
    assert not page.evaluate("acks.includes('decoded:6')")
    page.evaluate("deferred.shift()(true)")
    until("acks.includes('decoded:6')")
    page.locator("#follow").click()
    gray = page.evaluate("pixel()")
    assert max(gray[:3]) - min(gray[:3]) < 3 and gray[3] == 255, gray
    print("Total fallback RGB bytes after failed JPEG", page.evaluate("colorBytes"), flush=True)
    assert page.evaluate("colorBytes") == 96 * 72 * 3 * 4
    assert not errors, errors
    page.close()
    print("Passed color, solid, out-of-order replies, reset and image failure", "fallback" if fallback else "worker")


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=["--enable-unsafe-swiftshader"])
        for fallback in [False, True]:
            exercise(browser, Path(sys.argv[1] if len(sys.argv) > 1 else "dist/scene.html"), fallback)
        browser.close()
