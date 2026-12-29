// Guided stills and moving keyframes are independent of the small, latency-
// sensitive visual registration loop. A target advances only on durable save.
const rad = Math.PI / 180
const angle = x => Math.atan2(Math.sin(x), Math.cos(x))
const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z)
const tilts = [0,56,-56]
const rows = ['Level','Ceiling','Floor']
const issues = {
  bright:'Too bright. Reduce glare or close the blinds.',
  dark:'Too dark. Turn on a light.',
  blur:'Blurry. Hold still and let the camera focus.',
  storage:'Phone storage low. Save and clear space.',
  size:'Image too large. Try another angle.',
  encode:'Camera busy. Hold still.',
  tracking:'Tracking interrupted. Return to a familiar angle.',
}
export function target(origin, index) {
  const ring = Math.floor(index/12)
  const yaw = (ring === 1 ? -1 : 1)*(index%12)*30*rad
  return { yaw:angle(origin.yaw+yaw), tilt:tilts[ring]*rad, ring }
}
export function aimAt(p, goal) {
  const pitch = (goal.tilt-p.tilt)/rad, yaw = angle(goal.yaw-p.yaw)/rad
  const up = Math.abs(pitch) > 7, turn = Math.abs(yaw) > 6
  const hint = up ? (pitch>0?'Tilt up ':'Tilt down ')+Math.round(Math.abs(pitch))+'°'
    : turn ? (yaw>0?'Turn right ':'Turn left ')+Math.round(Math.abs(yaw))+'°' : 'Hold still'
  return {yaw,pitch,hint,aligned:!up&&!turn}
}
export function detailSurvey(s, shoot, saved, clock=Date.now) {
  let busy=false, station=0, origin, index=0, active=true, epoch, last, stable, gate=0, misses=0
  let hint='', until=0, ended=false, previous, revision=0
  const flags = Array(36).fill(0)
  const state = {active,total:0,flags,station:1,index,guide:'Hold upright. Start facing a landmark.'}
  function note(text,ms=1250){hint=text;until=clock()+ms}
  function toggle(){
    if(busy)return
    revision++
    active=!active
    state.active=active
    origin=stable=null
    until=gate=misses=0
    state.aim=null
    if(active){index=0;flags.fill(0);state.index=0;state.station=station+1}
  }
  async function tick(){
    const now=clock(), p=s.nativePose
    if(ended||busy)return
    if(!s.ready||s.lost||!p||now-p.at>700||s.naming||s.draft?.manual){
      stable=null;state.aim=null
      state.guide=s.draft?.manual?'Finish your corners to resume photos.':'Hold still while tracking recovers.'
      return
    }
    if(active && !origin){
      station++; origin={...p};epoch=s.trackingEpoch||0
      state.station=station
    }
    if(active && (s.trackingEpoch||0)!==epoch){
      toggle();note('Tracking changed. Start a new 360° here.',4500);return
    }
    const goal=active ? target(origin,index) : null
    state.aim=goal?aimAt(p,goal):null
    const shift=active?distance(origin,p):0
    const slow=(s.angularSpeed||0) < (active?10:44) && (s.speed||0) < (active?.15:1.1)
    if(!slow||!state.aim?.aligned||shift>.34)stable=null
    const prefix=goal?rows[goal.ring]+' '+(index%12+1)+'/12 · ':''
    state.guide=now<until?hint:active?prefix+(shift>.34?'Return to the start of this spin or tap Walk.':
      !state.aim.aligned?state.aim.hint:!slow?'Slow down':'Hold still for photo'):
      !slow?'Slow down for sharper photos.':'Walk past both sides of furniture. Start a 360° at the next stop.'
    if(now<gate)return
    if(active){
      if(!slow||shift>.34||!state.aim.aligned)return
      stable??=now
      if(now-stable<315)return
    }else{
      if(!slow || (last && distance(last,p)<.27 && Math.abs(angle(last.yaw-p.yaw))<17*rad &&
         Math.abs(last.tilt-p.tilt)<15*rad))return
    }
    const rev=revision, startEpoch=s.trackingEpoch||0
    busy=state.busy=true
    if(active)state.guide=prefix+'Capturing…'
    const requested={run:s.detailRun,zone:s.zone,epoch:startEpoch,station:active?station:0,
      slot:active?index:-1,order:state.total,keep:misses>=2}
    try{
      const frame=await shoot(JSON.stringify(requested))
      if(!frame?.id){
        const issue=frame?.issue||'tracking'
        if(['dark','bright','blur'].includes(issue))misses++
        if(active)flags[index]=-1
        note(issues[issue]||'Try again.',1700)
        gate=clock()+(issue==='storage'?8000:1150)
        return
      }
      state.total++
      state.width=frame.width
      saved()
      if(ended||rev!==revision||startEpoch!==(s.trackingEpoch||0))return
      last=frame.pose
      misses=0
      gate=clock()+(active?380:670)
      if(!active)return
      const actual=aimAt(frame.pose,goal)
      if(Math.abs(actual.pitch)>11||Math.abs(actual.yaw)>10||distance(origin,frame.pose)>.38){
        note('Moved during exposure. Return to the target.');return
      }
      flags[index]=frame.warning?-1:frame.depth?2:1
      index++;state.index=index;state.aim=null
      if(index===36){
        const weak=flags.filter(f=>f<0).length
        state.active=active=false;origin=null
        note(weak?'360° saved with '+weak+' weak shots. Revisit in better light.':
          '360° saved. Move 1–2 m for the next stop.',4800)
      }else note(frame.warning?'Saved a weak photo. Check lighting.':'✓ Photo saved',450)
    }catch{gate=clock()+1350;note('Capture interrupted. Hold still.')}
    finally{busy=state.busy=false;stable=null}
  }
  return {tick,toggle,state,stop(){ended=true;revision++}}
}

// No pairing secret is written to disk. An old outbox requires an explicit
// transfer on the currently paired Mac after a relaunch or change of pairing.
export function outbox(scanner, pair, update){
  const runs=new Set()
  let stopped=false, sending=false, timer
  async function pump(){
    if(stopped||sending)return
    sending=true
    let delay=90
    try{
      const waiting=await scanner.detailPending()
      if(stopped)return
      const count=Object.values(waiting).reduce((a,b)=>a+b,0)
      update({count})
      const run=Object.keys(waiting).find(k=>runs.has(k))
      if(!run)return
      const left=await scanner.detailSync(run,pair.host,pair.secret)
      if(stopped)return
      if(left<0){
        update({count,warning:left===-2?'Mac storage low':'Waiting for Mac'})
        delay=4500
      }
    }catch{delay=4500}
    finally{sending=false}
    if(!stopped)timer=setTimeout(pump,delay)
  }
  return {add(run){runs.add(run);clearTimeout(timer);pump()},
    async resume(){for(const k of Object.keys(await scanner.detailPending()))runs.add(k);pump()},
    check:pump, stop(){stopped=true;clearTimeout(timer)}}
}
