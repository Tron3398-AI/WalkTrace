// Only /detail is reachable over the paired LAN connection. Rendering, the
// original camera images, and all comparisons stay on the local dashboard.
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdir, open, link, unlink, readdir, readFile, stat, statfs, writeFile } from 'node:fs/promises'
import { existsSync, createReadStream } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const repo=fileURLToPath(new URL('../',import.meta.url))
export const photoRoot=join(repo,'.local','photo-tours')
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const header=Buffer.from('WT06\n')
const limit=32_000_000
const array=(v,n)=>Array.isArray(v)&&v.length===n&&v.every(x=>Number.isFinite(x)&&Math.abs(x)<100000)
function camera(c){
  return c && array(c.m,16)&&array(c.k,4)&&c.k[0]>1&&c.k[1]>1&&Number.isFinite(c.stamp)&&
    [c.width,c.height].every(x=>Number.isInteger(x)&&x>=32&&x<=10000)&&c.width*c.height<=51000000
}
export function unpackMaster(bytes){
  const i=bytes.indexOf(10)
  if(i<1||i>3000000||bytes.length>limit)throw Error('Invalid frame')
  const m=JSON.parse(bytes.subarray(0,i).toString('utf8'))
  const jpg=bytes.subarray(i+1)
  if(!uuid.test(m.run)||!uuid.test(m.id)||!camera(m.camera)||!Number.isFinite(m.capturedAt)||
    ![m.order,m.station,m.epoch,m.zone].every(n=>Number.isSafeInteger(n)&&n>=0&&n<1000000)||
    !Number.isInteger(m.slot)||m.slot< -1||m.slot>=36||((m.station===0)!==(m.slot===-1))||
    jpg.length<50||jpg.readUInt16BE(0)!==0xffd8||jpg.readUInt16BE(jpg.length-2)!==0xffd9)throw Error('Invalid master')
  if(m.depth){
    const {w,h,mm,confidence}=m.depth
    if(!camera(m.depthCamera)||![w,h].every(n=>Number.isInteger(n)&&n>=4&&n<=2048)||
      w*h>524288||typeof mm!=='string'||Buffer.from(mm,'base64').length!==w*h*2||
      (confidence!==undefined&&(typeof confidence!=='string'||Buffer.from(confidence,'base64').length!==w*h)))
      throw Error('Invalid sensor data')
  }
  return {m,jpg}
}
async function space(root){
  const s=await statfs(root)
  return s.bavail*s.bsize
}
export async function persistMaster(key,packet,root=photoRoot){
  if(packet.length<64||packet.length>limit)throw Error('Invalid size')
  const plain=Buffer.from(await crypto.subtle.decrypt({name:'AES-GCM',iv:packet.subarray(0,12)},key,packet.subarray(12)))
  if(!plain.subarray(0,header.length).equals(header))throw Error('Not a capture')
  const data=plain.subarray(header.length)
  const {m}=unpackMaster(data)
  const dir=join(root,m.run)
  await mkdir(dir,{mode:0o700,recursive:true})
  const dst=join(dir,m.id+'.wt')
  const temp=dst+'.'+randomBytes(8).toString('hex')+'.tmp'
  if(!existsSync(dst)){
    if(await space(root)<data.length+500_000_000)throw Object.assign(Error('Storage'),{code:'ENOSPC'})
    try{
      const f=await open(temp,'wx',0o600)
      try{await f.writeFile(data);await f.sync()}finally{await f.close()}
      try{await link(temp,dst)}catch(e){if(e.code!=='EEXIST')throw e}
    }finally{await unlink(temp).catch(()=>{})}
  }
  if(!(await readFile(dst)).equals(data))throw Error('Conflicting duplicate')
  const directory=await open(dir,'r')
  try{await directory.sync()}finally{await directory.close()}
  const iv=randomBytes(12)
  const ack=Buffer.from('WT06:'+m.run+':'+m.id)
  return Buffer.concat([iv,Buffer.from(await crypto.subtle.encrypt({name:'AES-GCM',iv},key,ack))])
}
let writes=0
export async function receiveMaster(key,req,res){
  const finish=(code,body='')=>{
    res.writeHead(code,{'Content-Type':'application/octet-stream','Cache-Control':'no-store'})
    res.end(body)
  }
  const n=Number(req.headers['content-length'])
  if(req.headers['content-type']!=='application/octet-stream'||!Number.isInteger(n)||n>limit||n<64)return finish(413)
  if(writes>=2)return finish(429)
  writes++
  try{
    let size=0
    const chunks=[]
    for await(const b of req){size+=b.length;if(size>n)return finish(413);chunks.push(b)}
    if(size!==n)return finish(400)
    return finish(200,await persistMaster(key,Buffer.concat(chunks)))
  }catch(e){return finish(e.code==='ENOSPC'?507:400)}
  finally{writes--}
}
const json=async file=>JSON.parse(await readFile(file,'utf8'))
const files=async dir=>(await readdir(dir).catch(()=>[])).filter(f=>uuid.test(f.slice(0,-3))&&f.endsWith('.wt'))
const oldPath=join(repo,'.local','comparison','Compare.html')
let old
async function before(){
  if(old)return old
  if(!existsSync(oldPath))return []
  const data=(await readFile(oldPath,'utf8')).split('const views=')[1]?.split(';\nconst el=')[0]
  if(!data)return []
  old=JSON.parse(data).map(({new:src,name})=>({name,jpeg:Buffer.from(src.split(',')[1],'base64')}))
  return old
}
export function photoViewer(root=photoRoot){
  let busy=null
  const errors=new Map()
  async function render(run,dir){
    if(busy||!(await files(dir)).length)return false
    if(await space(dir)<450_000_000)throw Error('Low storage')
    const local=join(repo,'.local','renderer','bin','python')
    const python=process.env.WALKTRACE_PYTHON||(existsSync(local)?local:'python3')
    if(busy)return false
    busy=run;errors.delete(run)
    await unlink(join(dir,'progress.json')).catch(()=>{})
    const child=spawn(python,['-B',join(repo,'scripts','photo-tour.py'),dir],{
      env:{...process.env,OPENBLAS_NUM_THREADS:'2',OMP_NUM_THREADS:'2',VECLIB_MAXIMUM_THREADS:'2'},
      stdio:['ignore','ignore','pipe']})
    let err=''
    child.stderr.on('data',chunk=>{err=(err+chunk).slice(-2048)})
    child.on('error',()=>{err='Could not start the renderer'})
    child.on('close',status=>{
      if(status!==0){
        errors.set(run,'Render stopped. Original photos are safe. Check free space and renderer setup.')
        writeFile(join(dir,'render.log'),err,{mode:0o600}).catch(()=>{})
      }
      busy=null
    })
    return true
  }
  return async function photos(req,res){
    const send=(status,type,body)=>{
      res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store',
       'Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff',
       'Content-Security-Policy':"default-src 'none'; img-src 'self' blob:; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'"})
      if(body?.pipe)body.on('error',()=>res.destroy()).pipe(res)
      else res.end(body)
    }
    const fail=()=>send(404,'text/plain','Unavailable')
    const reply=v=>send(200,'application/json',JSON.stringify(v))
    try{
      if(req.headers.host!=='127.0.0.1:4199'||['cross-site','same-site'].includes(req.headers['sec-fetch-site']))return fail()
      const path=req.url.split('?')[0]
      const [,,run,asset,extra]=path.split('/')
      if(extra!==undefined)return fail()
      if(req.method==='POST'){
        if(!uuid.test(run)||asset!=='build'||req.headers['x-tour-action']!=='build')return fail()
        return reply({ok:await render(run,join(root,run))})
      }
      if(req.method!=='GET')return fail()
      if(path==='/photos')return send(200,'text/html; charset=utf-8',await readFile(join(repo,'hub','photos.html')))
      if(path==='/photos/app.js')return send(200,'text/javascript',await readFile(join(repo,'dist','photos.js')))
      if(path==='/photos/list'){
        await mkdir(root,{recursive:true,mode:0o700})
        const runs=[]
        for(const id of (await readdir(root)).filter(x=>uuid.test(x))){
          const dir=join(root,id), list=await files(dir)
          if(!list.length)continue
          const date=(await stat(dir)).birthtimeMs
          const output=await json(join(dir,'tour.json')).catch(()=>null)
          runs.push({id,date,count:list.length,built:output?.count||0,first:list[0],
            progress:id===busy?(await json(join(dir,'progress.json')).catch(()=>null))?.text||'Preparing':null,
            error:errors.get(id)})
        }
        return reply({runs:runs.sort((a,b)=>b.date-a.date),old:(await before()).map(v=>v.name),busy,free:await space(root)})
      }
      if(run==='old'&&/^\d+$/.test(asset)){
        const view=(await before())[Number(asset)]
        return view?send(200,'image/jpeg',view.jpeg):fail()
      }
      if(!uuid.test(run)||!asset)return fail()
      const file=join(root,run,asset)
      if(!existsSync(file))return fail()
      if(uuid.test(asset.slice(0,-3))&&asset.endsWith('.wt'))
        return send(200,'image/jpeg',unpackMaster(await readFile(file)).jpg)
      if(asset==='tour.json')return reply(await json(file))
      if(/^[a-f0-9]{12}-(?:p\d+\.(?:jpg|bin))$/.test(asset))
        return send(200,asset.endsWith('.jpg')?'image/jpeg':'application/octet-stream',createReadStream(file))
      return fail()
    }catch{return fail()}
  }
}
