"""Read the actual WebGL camera while adding a new wall to a live scan."""

from pathlib import Path
import sys
from playwright.sync_api import sync_playwright


def check(browser, root, reduced=False):
    page = browser.new_page(
        viewport={"width": 520, "height": 380}, reduced_motion="reduce" if reduced else "no-preference"
    )
    page.set_default_timeout(8000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script("""(() => {
      const gl = WebGL2RenderingContext.prototype
      const uniform = gl.uniformMatrix4fv, location = gl.getUniformLocation
      const viewed = new WeakMap(), draw = gl.drawElements
      let lastEye, program, meshProgram
      window.centers = []
      gl.getUniformLocation = function(p, name) {
        const value = location.call(this, p, name)
        if (value && name === 'modelViewMatrix') viewed.set(value,p)
        return value
      }
      gl.uniformMatrix4fv = function(loc, transpose, m, ...rest) {
        if (viewed.has(loc)) {
          program = viewed.get(loc)
          lastEye = -(m[0]*m[12]+m[1]*m[13]+m[2]*m[14])
        }
        return uniform.call(this,loc,transpose,m,...rest)
      }
      gl.drawElements = function(mode,count,...rest){
        // The first full wall identifies its material program. The same
        // program draws a different index range during motion.
        if (count === 31*23*6) meshProgram = program
        if (meshProgram && program === meshProgram && Number.isFinite(lastEye) &&
            (!centers.length || Math.abs(centers.at(-1)-lastEye)>0.0001)) centers.push(lastEye)
        return draw.call(this,mode,count,...rest)
      }
    })()""")
    page.goto((Path(root) / "scene.html").resolve().as_uri())
    page.evaluate("""() => {
      const w=32,h=24,n=w*h,bytes=new Uint8Array(Math.ceil((93+5*n)/9)*9)
      const v=new DataView(bytes.buffer)
      v.setInt16(0,32767,true)
      v.setUint16(2,w,true)
      v.setUint16(4,h,true)
      bytes[8]=2
      for(let i=0;i<n;i++){
        v.setUint16(93+2*i,1800,true)
        bytes.set([90,160,180],93+2*n+3*i)
      }
      window.wall = (index,x,reset=false) => {
        const params=[36,36,w/2,h/2,1,0,0,0,0,1,0,0,0,0,1,0,x,1.4,0,1]
        params.forEach((val,j)=>v.setFloat32(9+4*j,val,true))
        const cloud=btoa(String.fromCharCode(...bytes))
        window.receive({reset,tiles:[{index,cloud}],path:[{x:0,z:0}],rooms:[],
          names:['Home'],views:[],marker:null,static:false})
      }
      wall(0,0)
    }""")
    ready = page.locator("#scene[data-mesh-state=ready]")
    ready.wait_for()

    def frames(ms):
        page.evaluate(
            """ms=>new Promise(done=>{
          const start=performance.now()
          function tick(){if(performance.now()-start>=ms)done();else requestAnimationFrame(tick)}
          requestAnimationFrame(tick)
        })""",
            ms,
        )

    frames(1100)
    page.evaluate("centers.splice(0,centers.length-1); wall(1,3)")
    ready.wait_for()
    frames(900)
    trace = page.evaluate("centers")
    steps = [b - a for a, b in zip(trace, trace[1:])]
    assert steps and abs(trace[-1] - trace[0]) > 1.2, trace
    ratio = max(map(abs, steps)) / abs(trace[-1] - trace[0])
    print(
        root,
        "reduced" if reduced else "normal",
        len(steps),
        "moves, largest jump",
        round(ratio, 3),
        flush=True,
    )
    if root == "dist":
        if reduced:
            assert len(steps) == 1, trace
        else:
            assert len(steps) >= 3 and min(steps) > 0 and ratio < 0.8, trace
    # User interaction must take precedence over later automatic changes.
    page.mouse.move(200, 190)
    page.mouse.down()
    page.mouse.up()
    frames(300)
    page.evaluate("centers.splice(0,centers.length-1); wall(2,6)")
    ready.wait_for()
    frames(1450)
    assert len(page.evaluate("centers")) == 1, page.evaluate("centers")
    page.locator("#fit").click()
    frames(200)
    assert len(page.evaluate("centers")) >= 2
    if root == "dist" and not reduced:
        # Fit resumes automatic framing. A gesture partway through the next
        # movement must leave the camera where the user took control.
        frames(950)
        page.evaluate("centers.splice(0,centers.length-1); wall(3,10)")
        page.evaluate("""async () => {
            for(let i=0;i<120 && centers.length<3;i++) await new Promise(requestAnimationFrame)
            if(centers.length<3) throw Error('Automatic framing did not resume')
        }""")
        page.mouse.move(230, 180)
        page.mouse.down()
        page.mouse.up()
        stopped = page.evaluate("centers.at(-1)")
        frames(650)
        assert abs(stopped - page.evaluate("centers.at(-1)")) < 0.001
        # A new scan starts at its own first wall, without traveling from
        # the previous house. A nearby duplicate should leave it steady.
        page.evaluate("centers.splice(0,centers.length-1); wall(0,-3,true)")
        ready.wait_for()
        frames(1150)
        first = page.evaluate("centers.at(-1)")
        assert first < -1
        page.evaluate("centers.splice(0,centers.length-1); wall(1,-2.995)")
        ready.wait_for()
        frames(700)
        assert len(page.evaluate("centers")) == 1, page.evaluate("centers")
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=["--enable-unsafe-swiftshader"])
        for root in sys.argv[1:] or ["dist"]:
            check(browser, root)
            check(browser, root, True)
        browser.close()
