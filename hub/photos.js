import {world} from './photo-render.js'
const el=id=>document.getElementById(id)
const show=(id,on)=>{el(id).hidden=!on}
const label=(id,value)=>{el(id).textContent=value}
const option=(id,rows)=>el(id).replaceChildren(...rows.map(([text,value])=>new Option(text,value)))
const request=async(path,opts)=>{
  const response=await fetch('/photos/'+path,opts)
  if(!response.ok)throw Error('Mac unavailable or low on space. Check the hub and retry.')
  return response
}
const json=async(...args)=>(await request(...args)).json()
const controls=['sphere','model','free','source']
const canvas=el('world'),plan=el('plan'),ctx=plan.getContext('2d')
const state={mode:'sphere',pos:[0,0,0],yaw:0,pitch:0,zoom:1,fov:73}
let gl,collection,tour,part,loaded='',run='',token=0,current=0,drag=null,compare=false,dirty=true,waiting=false
let points=[],keys=new Set(),active=false,anim=0
function error(e){label('status',e.message)}
function graph(){
  const frames=part.frames
  const stops=part.nodes.length?part.nodes:frames
  let xmin=Infinity,xmax=-Infinity,zmin=Infinity,zmax=-Infinity
  for(const {p:[x,,z]} of frames){
    xmin=Math.min(xmin,x);xmax=Math.max(xmax,x);zmin=Math.min(zmin,z);zmax=Math.max(zmax,z)
  }
  const scale=Math.min(278/Math.max(1.1,xmax-xmin),222/Math.max(1.1,zmax-zmin))
  const coord=([x,,z])=>[172+scale*(x-(xmax+xmin)/2),140+scale*(z-(zmax+zmin)/2)]
  ctx.clearRect(0,0,344,280)
  ctx.beginPath()
  for(const f of frames)ctx.lineTo(...coord(f.p))
  ctx.lineWidth=3;ctx.strokeStyle='#93b1b0';ctx.stroke()
  points=stops.map(({p},i)=>{
    const [x,y]=coord(p)
    ctx.fillStyle='#c8f2dd';ctx.beginPath();ctx.arc(x,y,part.nodes.length?14:3,0,Math.PI*2);ctx.fill()
    if(part.nodes.length){
      ctx.fillStyle='#102c2b';ctx.font='bold 17px system-ui';ctx.textAlign='center';ctx.fillText(i+1,x,y+6)
    }
    return [x,y]
  })
  if(state.mode==='model')return
  ctx.save();ctx.translate(...coord(state.pos));ctx.rotate(state.yaw)
  ctx.fillStyle='#3994ff';ctx.strokeStyle='#fff';ctx.lineWidth=3
  ctx.beginPath();ctx.moveTo(0,-27);ctx.lineTo(-11,11);ctx.lineTo(0,6);ctx.lineTo(11,11);ctx.closePath();ctx.fill();ctx.stroke()
  ctx.restore()
}
function render(){
  dirty=false
  if(!part||state.mode==='source')return
  gl.draw(state);graph()
}
function displayBefore(){
  show('before',compare)
  for(const id of ['edge','old','split','compareText'])show(id,compare)
  if(compare)el('before').src='/photos/old/'+el('old').value
  el('compare').setAttribute('aria-pressed',String(compare))
}
el('old').onchange=displayBefore
el('compare').onclick=()=>{compare=!compare;displayBefore()}
el('split').oninput=({target})=>el('view').style.setProperty('--split',target.value+'%')
// ARKit stores the camera sensor in landscape orientation. Fit the entire
// rotated frame into the viewport, including the edges of portrait stills.
function fitSource(roll){
  const img=el('raw')
  const angle=Math.round(roll/(Math.PI/2))
  img.dataset.rotation=String(angle)
  const w=el('view').clientWidth,h=el('view').clientHeight
  img.style.width=(angle%2?h:w)+'px'
  img.style.height=(angle%2?w:h)+'px'
  img.style.transform='translate(-50%,-50%) rotate('+(angle*90)+'deg)'
}
function showSource(frame){
  const img=el('raw')
  fitSource(frame.roll??Math.PI/2)
  img.src='/photos/'+run+'/'+frame.id+'.wt'
  label('info',frame.size.join(' × ')+(frame.weak?' · Check quality':''))
  label('number',frame.depth?'LiDAR + photo':'Photo only')
  label('status','Full camera frame · '+(frame.station?'Stop '+frame.station:'Walking capture'))
}
function place(index,animate=false){
  const n=part.nodes.length
  const items=state.mode==='source'||!n?part.frames:part.nodes
  current=(index+items.length)%items.length
  const f=items[current]
  el('stops').value=String(current)
  const step=++anim
  if(state.mode==='source'){showSource(f);return}
  const from=state.pos.slice(),dest=f.p
  if(state.mode==='model'){
    label('info','Dollhouse · estimated cutaway');label('number',part.points.toLocaleString()+' splats')
    label('status','Drag to orbit · Scroll to zoom · Select a stop on the map to step inside.')
    dirty=true;return
  }
  if(!animate){
    state.yaw=f.yaw??Math.atan2(f.dir?.[0]||0,-(f.dir?.[2]||-1))
    state.pitch=f.dir?Math.asin(Math.max(-1,Math.min(1,f.dir[1]))):0
  }
  const spherical=state.mode==='sphere'
  label('info',spherical?'Stop '+f.station+' · '+f.angles+'/36 targets':'Free walk · reconstructed surfaces')
  label('number',spherical?(100*f.coverage).toFixed(1)+'% of sphere':part.points.toLocaleString()+' splats')
  label('status',spherical?'Drag to look around · Scroll to zoom · Dark areas have no photo. '+(f.weak?f.weak+' weak captures.':''):
    'Drag to look around · WASD or arrows to move · Q/E to descend or rise. Gaps reflect incomplete measurements.')
  gl.clear()
  const finish=()=>{
    if(step!==anim)return
    state.pos=dest.slice();dirty=true
    if(spherical)gl.photo('/photos/'+run+'/'+f.image).then(()=>{dirty=true}).catch(error)
  }
  if(!animate||!part.points||matchMedia('(prefers-reduced-motion: reduce)').matches){finish();return}
  const start=performance.now()
  function move(now){
    if(step!==anim)return
    const t=Math.min(1,(now-start)/600)
    state.pos=dest.map((x,i)=>from[i]+(x-from[i])*t*t*(3-2*t))
    dirty=true
    if(t<1)requestAnimationFrame(move)
    else finish()
  }
  requestAnimationFrame(move)
}
function mode(name,index=0){
  const usePhoto=name==='source'
  state.mode=name;state.fov=73;state.zoom=1
  if(name==='model'){state.yaw=.28;state.pitch=-1.04}
  for(const k of controls)el(k).setAttribute('aria-pressed',String(name===k))
  show('raw',usePhoto);show('world',!usePhoto);show('plan',!usePhoto)
  show('bottom',true);show('top',true)
  const frames=usePhoto||!part.nodes.length
  option('stops',(frames?part.frames:part.nodes).map((v,i)=>[frames?'Photo '+(i+1):'Stop '+v.station,i]))
  show('stops',name!=='model');show('prev',name!=='model');show('next',name!=='model')
  el('stops').parentElement.hidden=name==='model'
  place(index)
}
for(const k of controls)el(k).onclick=()=>mode(k,Math.min(current,Math.max(0,part.nodes.length-1)))
el('stops').onchange=()=>place(Number(el('stops').value),true)
el('prev').onclick=()=>place(current-1,true)
el('next').onclick=()=>place(current+1,true)
plan.onclick=e=>{
  const b=plan.getBoundingClientRect(),x=(e.clientX-b.x)*344/b.width,y=(e.clientY-b.y)*280/b.height
  const d=points.map(([a,b])=>Math.hypot(a-x,b-y))
  const id=d.indexOf(Math.min(...d))
  if(state.mode==='model')mode(part.nodes.length?'sphere':'free',id)
  else place(id,true)
}
async function segment(){
  const rev=++token
  const p=tour.segments[Number(el('segment').value)]
  const bytes=await (await request(run+'/'+p.model)).arrayBuffer()
  if(rev!==token)return
  part=p
  const count=test=>p.frames.filter(test).length
  const high=count(f=>f.high), depth=count(f=>f.depth), weak=count(f=>f.weak)
  label('quality',[p.nodes.length+' stops',high+' high-resolution photos',depth+' with depth',weak+' weak'].join(' · '))
  show('quality',true)
  try{
    gl??=world(canvas)
    gl.load(bytes,p.frames)
  }catch(e){error(Error('Use a WebGL 2 browser for 3D. Original photos remain available.'));gl=null}
  state.ceiling=p.frames.reduce((a,f)=>a+f.p[1],0)/p.frames.length+.68
  show('empty',false);show('tools',true)
  el('sphere').disabled=!gl||!p.nodes.length
  el('model').disabled=el('free').disabled=!gl||!p.points
  mode(!gl?'source':p.nodes.length?'sphere':p.points?'free':'source')
}
el('segment').onchange=()=>segment().catch(error)
function reset(){
  token++;anim++;part=tour=null;gl?.clear();loaded='';compare=false;displayBefore()
  for(const name of ['tools','top','bottom','raw','world','quality'])show(name,false)
  show('empty',true)
}
async function refresh(){
  if(waiting)return
  waiting=true
  try{
    collection=await json('list')
    const runs=collection.runs
    const next=runs.find(r=>r.id===run)||runs[0]
    label('space',(collection.free/1073741824).toFixed(1)+' GiB free on Mac')
    label('counts',next?next.count+' photos received · '+next.built+' rendered':'No photos received yet')
    show('runs',!!next);show('build',!!next)
    if(!next)return
    if(next.id!==run){reset();run=next.id}
    if([...el('runs').options].map(x=>x.value).join()!==runs.map(r=>r.id).join())
      option('runs',runs.map(r=>[new Date(r.date).toLocaleString(),r.id]))
    el('runs').value=run
    label('build',next.progress|| (next.built?'Rebuild tour':'Build tour'))
    el('build').disabled=!!collection.busy
    if(!el('old').options.length)option('old',collection.old.map((name,i)=>[name,i]))
    show('compare',!!collection.old.length)
    if(next.error)label('status',next.error)
    if(!next.built){
      show('empty',false);show('raw',true);show('top',true)
      label('info','Incoming photos');label('number',next.count+' received')
      if(!next.error)label('status',next.progress||'Save the map, wait for the transfer queue to empty, then choose Build tour.')
      if(el('raw').dataset.src!==next.first){
        el('raw').dataset.src=next.first;el('raw').src='/photos/'+run+'/'+next.first
        fitSource(Math.PI/2)
      }
      return
    }
    if(!next.progress){
      const local=run
      const result=await json(run+'/tour.json')
      if(local!==run||result.version===loaded)return
      tour=result
      option('segment',tour.segments.map((s,i)=>['Segment '+(i+1),i]))
      show('segment',tour.segments.length>1)
      await segment()
      if(local===run)loaded=tour.version
    }
  }catch(e){error(e)}
  finally{waiting=false}
}
el('build').onclick=async()=>{
  try{
    el('build').disabled=true
    const r=await json(run+'/build',{method:'POST',headers:{'x-tour-action':'build'}})
    if(!r.ok)throw Error('Another tour is building. Please wait.')
    refresh()
  }catch(e){error(e);el('build').disabled=false}
}
el('runs').onchange=()=>{run=el('runs').value;reset();refresh()}
canvas.onpointerdown=e=>{canvas.setPointerCapture(e.pointerId);drag={x:e.clientX,y:e.clientY}}
canvas.onpointermove=e=>{
  if(!drag)return
  state.yaw-=(e.clientX-drag.x)*.0045*state.fov/73
  state.pitch=Math.max(-1.55,Math.min(1.55,state.pitch+(e.clientY-drag.y)*.0045*state.fov/73))
  drag={x:e.clientX,y:e.clientY};dirty=true
}
canvas.onlostpointercapture=()=>drag=null
canvas.onwheel=e=>{
  e.preventDefault()
  if(state.mode==='model')state.zoom=Math.min(3,Math.max(.28,state.zoom*Math.exp(.001*e.deltaY)))
  else state.fov=Math.max(27,Math.min(104,state.fov+e.deltaY*.055))
  dirty=true
}
addEventListener('resize',()=>{
  dirty=true
  if(!el('raw').hidden)fitSource(Number(el('raw').dataset.rotation||0)*Math.PI/2)
})
addEventListener('keydown',e=>{
  if(e.metaKey||e.ctrlKey||e.altKey||e.target.matches('input,select'))return
  const k=e.key.toLowerCase()
  if(state.mode==='free'&&['w','s','a','d','e','q','arrowleft','arrowright','arrowup','arrowdown'].includes(k)){
    keys.add(k);e.preventDefault()
  }
})
addEventListener('keyup',e=>keys.delete(e.key.toLowerCase()))
addEventListener('blur',()=>keys.clear())
let tick=performance.now()
function update(now){
  const dt=Math.min(.085,(now-tick)/1000)
  tick=now
  if(state.mode==='free'&&keys.size&&part){
    const held=(a,b)=>Number(keys.has(a)||keys.has(b))
    const f=held('w','arrowup')-held('s','arrowdown'),r=held('d','arrowright')-held('a','arrowleft')
    state.pos[0]+=dt*(Math.sin(state.yaw)*f+Math.cos(state.yaw)*r)
    state.pos[2]+=dt*(-Math.cos(state.yaw)*f+Math.sin(state.yaw)*r)
    state.pos[1]+=dt*(held('e')-held('q'))
    dirty=true
  }
  if(dirty)render()
  requestAnimationFrame(update)
}
requestAnimationFrame(update)
refresh()
setInterval(refresh,2500)
