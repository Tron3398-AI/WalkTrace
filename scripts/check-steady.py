"""Measure the Follow phone camera and actual WebGL draws on a generated wall."""
from pathlib import Path
import sys
from playwright.sync_api import sync_playwright


def check(browser, folder):
    page = browser.new_page(viewport={"width": 380, "height": 300}, device_scale_factor=2)
    page.set_default_timeout(10000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script("""(() => {
      const gl=WebGL2RenderingContext.prototype
      const uniform=gl.uniformMatrix4fv, location=gl.getUniformLocation, draw=gl.drawElements
      const viewed=new WeakSet()
      let x, yaw
      window.shown=[]
      gl.getUniformLocation=function(p,name){
        const value=location.call(this,p,name)
        if(value && name==='modelViewMatrix') viewed.add(value)
        return value
      }
      gl.uniformMatrix4fv=function(loc,transpose,m,...rest){
        if(viewed.has(loc)){
          x=-(m[0]*m[12]+m[1]*m[13]+m[2]*m[14])
          yaw=Math.atan2(m[8],m[0])
        }
        return uniform.call(this,loc,transpose,m,...rest)
      }
      gl.drawElements=function(mode,count,...rest){
        if(count>100) shown.push({x,yaw,count,width:this.drawingBufferWidth})
        return draw.call(this,mode,count,...rest)
      }
    })()""")
    page.goto((Path(folder) / "scene.html").resolve().as_uri())
    page.evaluate("""() => {
      const w=32,h=24,n=w*h,bytes=new Uint8Array(Math.ceil((93+5*n)/9)*9)
      const v=new DataView(bytes.buffer)
      v.setInt16(0,32767,true)
      v.setUint16(2,w,true)
      v.setUint16(4,h,true)
      v.setUint16(6,n,true)
      bytes[8]=2
      const cal=[36,36,w/2,h/2,1,0,0,0,0,1,0,0,0,0,1,0,0,1.4,0,1]
      cal.forEach((p,i)=>v.setFloat32(9+4*i,p,true))
      for(let i=0;i<n;i++){
        v.setUint16(93+2*i,1800,true)
        bytes.set([90,160,180],93+2*n+3*i)
      }
      const p={x:0,y:1.4,z:0,yaw:0,tilt:0}
      const cloud=btoa(String.fromCharCode(...bytes))
      receive({path:[p],rooms:[],names:['Home'],zones:[],views:[],marker:p,tiles:[{index:0,cloud}]})
      window.pose=(x,yaw=0,seg=0)=>receive({partial:true,marker:{...p,x,yaw,seg}})
    }""")
    page.locator("#scene[data-mesh-state=ready]").wait_for()
    page.locator("#follow").click()
    sample = page.evaluate("""async () => {
      const wait=ms=>new Promise(done=>setTimeout(done,ms))
      await wait(400)
      const initial=shown.at(-1)
      shown.length=0
      for(let i=0;i<16;i++){
        const sign=i%2?-1:1
        pose(sign*0.0008,sign*0.0005)
        await wait(90)
      }
      const quiet=shown.splice(0)
      for(let i=1;i<=16;i++){
        pose(i*0.0008,i*0.0005)
        await wait(60)
      }
      await wait(650)
      const creep=shown.splice(0)
      pose(.18,.18)
      await wait(700)
      const turn=shown.splice(0)
      pose(.08,.04,1)
      await wait(530)
      const reset=shown.splice(0)
      return {initial,quiet,creep,turn,reset}
    }""")
    page.close()
    assert not errors, errors
    quiet, creep, turn, reset = (sample[k] for k in ["quiet", "creep", "turn", "reset"])
    print(folder, "quiet draws", len(quiet), "reduced", sum(r["width"] < 760 for r in quiet),
          "slow draws", len(creep), "last slow pose", creep[-1], "turn draws", len(turn),
          "segment draws", len(reset), flush=True)
    if folder == "dist":
        assert sample['initial']['width'] == 760 and sample['initial']['count'] == 31*23*6
        assert not quiet, quiet
        assert abs(creep[-1]["x"] - 0.0128) <= 0.002
        assert abs(creep[-1]["yaw"] - 0.008) <= 0.0015
        assert all(r["width"] == 760 for r in creep)
        assert any(r["width"] == 380 for r in turn)
        assert turn[-1]["width"] == 760 and abs(turn[-1]["x"] - 0.18) < 1e-5
        assert turn[-1]["count"] == 31*23*6
        assert reset and all(abs(r["x"] - 0.08) < 1e-5 for r in reset)


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=["--enable-unsafe-swiftshader"])
        for root in sys.argv[1:] or ["dist"]:
            check(browser, root)
        browser.close()
