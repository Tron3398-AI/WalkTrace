"""Count submitted wall triangles and compare the WebGL pixels across builds."""
from pathlib import Path
import sys
from playwright.sync_api import sync_playwright


def check(browser, root, noisy, solid=False, moving=False):
    page = browser.new_page(viewport={"width": 360, "height": 320})
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.set_default_timeout(10000)
    page.add_init_script("""(() => {
      const p=HTMLCanvasElement.prototype, get=p.getContext
      p.getContext=function(name,options){
        if(name==='webgl2') options={...options,preserveDrawingBuffer:true}
        return get.call(this,name,options)
      }
      const gl=WebGL2RenderingContext.prototype, draw=gl.drawElements, clear=gl.clear
      gl.clear=function(mask){
        if(mask & this.COLOR_BUFFER_BIT) window.calls=window.faces=0
        return clear.call(this,mask)
      }
      gl.drawElements=function(mode,count,...rest){
        if(count>100){window.calls++;window.faces+=count/3}
        return draw.call(this,mode,count,...rest)
      }
    })()""")
    if moving:
        # Sample the same interpolated pose even on different GPUs.
        page.add_init_script("""(() => {
          const frame=requestAnimationFrame.bind(window), now=performance.now.bind(performance)
          window.requestAnimationFrame=fn=>frame(t=>fn(window.scanTime ?? t))
          performance.now=()=>window.scanTime ?? now()
        })()""")
    page.goto((Path(root) / "scene.html").resolve().as_uri())
    page.evaluate("""noisy => {
      const w=32,h=24,n=w*h,bytes=new Uint8Array(Math.ceil((93+5*n)/9)*9)
      const v=new DataView(bytes.buffer)
      v.setInt16(0,32767,true)
      v.setUint16(2,w,true)
      v.setUint16(4,h,true)
      v.setUint16(6,n,true)
      bytes[8]=2
      let seed=1725
      const rand=()=> (seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296
      const tiles=[]
      for(const x of [-3.5,0,3.5]) for(const z of [-3.5,0,3.5]){
        for(let side=0;side<4;side++) for(const y of [.3,1.43,2.56]){
          const t=side*Math.PI/2,c=Math.cos(t),s=Math.sin(t)
          const cal=[36,36,w/2,h/2,c,0,s,0,0,1,0,0,-s,0,c,0,x,y,z,1]
          cal.forEach((p,i)=>v.setFloat32(9+4*i,p,true))
          let count=0
          for(let i=0;i<n;i++){
            const mm=noisy ? (rand()<.06 ? 0 : 1700+Math.round((rand()-.5)*26)) : 1700
            if(mm) count++
            v.setUint16(93+2*i,mm,true)
            bytes.set([80+side*50,95+Math.round(y*30),160+Math.round(x*12)],93+2*n+3*i)
          }
          v.setUint16(6,count,true)
          tiles.push({index:tiles.length,cloud:btoa(String.fromCharCode(...bytes))})
        }
      }
      const start={x:0,y:1.4,z:0,yaw:0,tilt:0}
      receive({tiles,path:[start],rooms:[],names:['Home'],zones:[],views:[],marker:start})
    }""", noisy)
    page.locator("#scene[data-mesh-state=ready]").wait_for()
    if solid:
        page.locator("[data-layer=solid]").click()
        page.locator("#scene[data-mesh-state=ready]").wait_for()
    page.locator("#follow").click()
    page.wait_for_timeout(400)
    frames = page.evaluate("""async moving => {
      if(moving) window.scanTime=performance.now()+500
      const frames=[], canvas=document.querySelector('canvas')
      for(let i=0;i<24;i++){
        const marker={x:(i%3-1)*1.65,y:1.4,z:(i%4-2)*.81,yaw:i*Math.PI/12,
                      tilt:[0,.35,-.5][i%3],seg:i+1}
        if(moving) window.scanTime+=600
        receive({partial:true,marker})
        if(moving) {
          window.scanTime+=100
          receive({partial:true,marker:{...marker,x:marker.x+.09,yaw:marker.yaw+.15}})
          window.scanTime+=50
        }
        for(let j=0;j<3;j++) await new Promise(requestAnimationFrame)
        frames.push([calls,faces,canvas.toDataURL()])
      }
      return frames
    }""", moving)
    page.close()
    assert not errors, errors
    assert all(count > 0 for count, _, _ in frames)
    calls = sum(count for count, _, _ in frames)
    faces = sum(n for _, n, _ in frames)
    print(root, "moving" if moving else "still", "solid" if solid else "color", "noisy" if noisy else "flat", len(frames), "poses", calls, "draws", faces, "triangles", flush=True)
    if root == "dist" and solid:
        assert faces < 1000000 and calls < 230
        if moving and not noisy:
            assert faces < 330000
    elif root == "dist" and not moving:
        if noisy:
            assert calls < 400 and faces < 500000
        else:
            assert calls <= 350 and faces == calls*31*23*2
    pixels = [data for _, _, data in frames]
    assert len(set(pixels)) > 16
    return calls, pixels


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=["--enable-unsafe-swiftshader"])
        solid = "--solid" in sys.argv
        moving = "--moving" in sys.argv
        roots = [s for s in sys.argv[1:] if s not in ["--solid", "--moving"]]
        for noisy in [False, True]:
            baseline = None
            for root in roots or ["dist"]:
                calls, pixels = check(browser, root, noisy, solid, moving)
                if baseline is None:
                    baseline = pixels
                else:
                    assert pixels == baseline, [i for i in range(len(pixels)) if pixels[i] != baseline[i]]
                    print("All rendered images agree", flush=True)
        browser.close()
