"""Measure dark seams on a synthetic painted wall in the actual WebGL viewer."""
import json
from pathlib import Path
import subprocess

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def tiles():
    program = """
    import {reconstructPixels} from './hub/geometry.mjs'
    const w=96, h=72, width=640, height=480
    const pose={x:0,y:1.35,z:0,yaw:0,tilt:0}
    const data=Buffer.alloc(width*height*4,Buffer.from([222,170,94,255]))
    const output=[0,0.17,0.32].map(drop=>{
      const mm=Buffer.alloc(w*h*2)
      let seed=871693
      for(let i=0;i<w*h;i++){
        seed=(Math.imul(seed,1664525)+1013904223)>>>0
        if(seed/4294967296>=drop) mm.writeUInt16LE(2000,2*i)
      }
      const frame={w,h,k:[80,80,48,36],mm:mm.toString('base64'),
        m:[1,0,0,0,0,1,0,0,0,0,1,0,0,pose.y,0,1]}
      const cloud=reconstructPixels({data,width,height},frame,pose,[],null,null,2)
      return {drop,cloud}
    })
    console.log(JSON.stringify(output))
    """
    return json.loads(subprocess.check_output(
        ["node", "--input-type=module", "-e", program], cwd=ROOT
    ))


def measure(page, cloud, batch, distance):
    page.evaluate("""([cloud, batch, distance])=>{
      const p={x:0,y:1.35,z:distance,yaw:0,tilt:0}
      receive({path:[p],marker:p,rooms:[],names:[],zones:[],views:[],doors:[],
        reset:true,batch,tiles:[{index:0,cloud}]})
    }""", [cloud, batch, distance])
    page.wait_for_function("batch=>acks.includes('decoded:'+batch)", arg=batch)
    page.locator("#follow").click()
    return page.evaluate("""async () => {
      for(let i=0;i<4;i++) await new Promise(requestAnimationFrame)
      const gl=document.querySelector('canvas').getContext('webgl2')
      const w=gl.drawingBufferWidth, h=gl.drawingBufferHeight
      const pixels=new Uint8Array(w*h*4)
      gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
      let count=0, total=0, dim=0
      // Fully opaque fragments only. Keep genuine openings out of the score.
      for(let i=0;i<pixels.length;i+=4){
        if(pixels[i+3]!==255) continue
        const error=Math.abs(pixels[i]-222)+Math.abs(pixels[i+1]-170)+Math.abs(pixels[i+2]-94)
        total+=error/3
        count++
        if(pixels[i]<200) dim++
      }
      return {count, error:+(total/count).toFixed(2), dark:+(100*dim/count).toFixed(1)}
    }""")


def run():
    samples = tiles()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=["--enable-unsafe-swiftshader"])
        page = browser.new_page(viewport={"width": 384, "height": 320})
        page.set_default_timeout(10000)
        page.add_init_script("""(() => {
          window.acks=[]
          window.ReactNativeWebView={postMessage:m=>acks.push(m)}
          const original=HTMLCanvasElement.prototype.getContext
          HTMLCanvasElement.prototype.getContext=function(name,opts){
            if(name==='webgl2') opts={...opts,preserveDrawingBuffer:true}
            return original.call(this,name,opts)
          }
        })()""")
        page.goto((ROOT / "dist/scene.html").as_uri())
        batch = 0
        spans = []
        for sample in samples:
            spans.append([])
            for distance in [0, 4, 10]:
                batch += 1
                score = measure(page, sample["cloud"], batch, distance)
                spans[-1].append(score["count"])
                print(sample["drop"], distance + 2, len(sample["cloud"]), score, flush=True)
                assert score["count"] > 120 and score["error"] < 2.5 and score["dark"] < 1, score
        # A lower error must not come from silently rendering the missing pieces.
        for full, partial, sparse in zip(*spans):
            assert full > partial > sparse, spans
        assert len(samples[2]["cloud"]) < 90000
        browser.close()


if __name__ == "__main__":
    run()
