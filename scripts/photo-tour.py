"""Offline renderer for paired WalkTrace photo archives. No network or tracking writes."""
import io
import json
import os
import sys
import secrets
import math
from pathlib import Path
import numpy as np
from PIL import Image
from scipy.ndimage import map_coordinates, gaussian_filter
from scipy.spatial.transform import Rotation

os.umask(0o077)
root = Path(sys.argv[1]).resolve()
version = secrets.token_hex(6)
def publish(path, data):
    tmp = root / (path + '.tmp')
    tmp.write_text(json.dumps(data, allow_nan=False, separators=(',', ':')))
    tmp.replace(root / path)
def progress(text):
    publish('progress.json', dict(text=text))

class Camera:
    def __init__(self, c):
        mat = np.asarray(c['m']).reshape(4,4).T
        self.eye = mat[:3,3].copy()
        self.R = mat[:3,:3].copy()
        self.ref = self.R.copy()
        self.fx,self.fy,self.cx,self.cy = np.asarray(c['k'])/[c['width'],c['height'],c['width'],c['height']]
        self.aspect = c['width']/c['height']
    def project(self, rays):
        a = rays @ self.R[:,0]
        b = rays @ self.R[:,1]
        d = rays @ -self.R[:,2]
        z = np.maximum(.01,d)
        return self.cx+self.fx*a/z, self.cy-self.fy*b/z, d
    def rays(self, u,v):
        return np.stack([(u-self.cx)/self.fx,(self.cy-v)/self.fy,-np.ones_like(u)],-1) @ self.R.T

class Shot(Camera):
    def __init__(self, path):
        self.path=path
        with path.open('rb') as f:
            self.meta=json.loads(f.readline(3_000_001))
            self.start=f.tell()
        super().__init__(self.meta['camera'])
        self.gain=np.ones(3)
        self.depth=None
        self.weak=bool(self.meta.get('warning'))
        dep=self.meta.pop('depth',None)
        if dep:
            import base64
            self.dc=Camera(self.meta['depthCamera'])
            shape=dep['h'],dep['w']
            self.depth=np.frombuffer(base64.b64decode(dep['mm']),'<u2').reshape(shape)*np.float32(.001)
            self.conf=np.frombuffer(base64.b64decode(dep['confidence']),np.uint8).reshape(shape) if 'confidence' in dep else np.ones(shape,np.uint8)
            self.depth[(self.conf==0)|(self.depth<.19)|(self.depth>6.5)]=0
    def image(self,width):
        with self.path.open('rb') as f:
            f.seek(self.start)
            with Image.open(io.BytesIO(f.read())) as im:
                if im.width*im.height>51_000_000:raise ValueError('Image too large')
                w=min(width,im.width)
                h=round(w*im.height/im.width)
                im.draft('RGB',(w,h))
                return np.asarray(im.convert('RGB').resize((w,h),Image.Resampling.LANCZOS))
    def preview(self):
        self.rgb=self.image(448)
        self.gray=gaussian_filter(self.rgb.mean(2).astype('f'),.9)
        self.dy,self.dx=np.gradient(self.gray)
    def aligned(self, rv):
        adjust=Rotation.from_rotvec(rv).as_matrix()
        self.R=adjust@self.ref
        if self.depth is not None:self.dc.R=adjust@self.dc.ref
    def project_panorama(self, rays, center):
        # Use rotation where range is missing. Reproject supported rays from
        # the common optical center to mitigate small shifts during a spin.
        u,v,z=self.project(rays)
        if self.depth is None or np.linalg.norm(center-self.eye)<.012:return u,v,z
        a,b,d=self.dc.project(rays)
        depth=sample(self.depth,a,b,0)
        valid=(depth>0)&(d>.1)&(a>0)&(b>0)&(a<1)&(b<1)
        scale=np.maximum(.25,(depth-(center-self.dc.eye)@-self.dc.R[:,2])/np.maximum(d,.1))
        off=(center-self.eye)
        uu,vv,_=self.project(rays+off/scale[:,None])
        move=np.sqrt((uu-u)**2+(vv-v)**2)
        wt=np.where(valid,np.minimum(1,.042/np.maximum(.0001,move)),0.)
        return u+wt*(uu-u),v+wt*(vv-v),z

def sample(im,u,v,order=1):
    coords=[v*im.shape[0]-.5,u*im.shape[1]-.5]
    if im.ndim==2:return map_coordinates(im,coords,order=order,mode='nearest')
    return np.stack([map_coordinates(ch,coords,order=order,mode='nearest') for ch in im.transpose(2,0,1)],-1)

def inside(u,v,d,p=.012):
    return (d>.16)&(u>p)&(v>p)&(u<1-p)&(v<1-p)

def refine(group):
    # Small, regularized rotations minimize robust overlap residuals. The
    # confidence check rejects occlusions when both cameras have depth.
    n=len(group)
    if n<2:return
    for s in group:s.preview()
    pairs=[]
    for i,a in enumerate(group):
        jset=[j for j,b in enumerate(group) if j!=i and a.R[:,2]@b.R[:,2]>.32]
        if not jset:continue
        h,w=a.gray.shape
        y,x=np.mgrid[3:h-3:4,3:w-3:4]
        u,v=(x.ravel()+.5)/w,(y.ravel()+.5)/h
        rays=a.rays(u,v)
        if a.depth is not None:
            da,db,dz=a.dc.project(rays)
            depths=sample(a.depth,da,db,0)
            use=(depths>.2)&(dz>.1)
            xyz=a.eye+rays*np.where(use,depths/np.maximum(.1,dz),3.)[:,None]
        else:xyz=a.eye+3.*rays
        colors=sample(a.rgb,u,v).astype(float)
        for j in jset:
            b=group[j]
            U,V,D=b.project(xyz-b.eye)
            ok=inside(U,V,D,.045)&(colors.mean(1)>15)&(colors.mean(1)<238)
            if b.depth is not None:
                q,t,r=b.dc.project(xyz-b.dc.eye)
                measured=sample(b.depth,q,t,0)
                ok&=(measured==0)|(np.abs(measured-r)<.06+.034*r)
            if ok.sum()<96:continue
            s=sample(b.rgb,U[ok],V[ok]).astype(float)
            gain=np.median(np.log(s+14)-np.log(colors[ok]+14),axis=0)
            pairs.append((i,j,xyz[ok],sample(a.gray,u[ok],v[ok]),gain))
    if not pairs:return
    A=np.zeros((len(pairs),n))
    for k,(i,j,_,_,_) in enumerate(pairs): A[k,i]=1;A[k,j]=-1
    gains=np.linalg.solve(A.T@A+np.eye(n)*.75,A.T@np.array([p[-1] for p in pairs]))
    for s,g in zip(group,gains):s.gain=np.exp(np.clip(.7*g+.3*g.mean(),-.28,.28))
    for bindex,b in enumerate(group):
        rot=np.zeros(3)
        for _ in range(4):
            lhs=np.eye(3)*1.5e8
            rhs=-1.5e8*rot
            for i,j,xyz,col,gain in pairs:
                if j!=bindex:continue
                rays=xyz-b.eye
                u,v,_=b.project(rays)
                ref=sample(b.gray,u,v)
                diff=(col+14)*math.exp(gain.mean())-14-ref
                gx=sample(b.dx,u,v)*b.gray.shape[1]
                gy=sample(b.dy,u,v)*b.gray.shape[0]
                jac=[]
                for axis in np.eye(3):
                    x,y,_=b.project(rays-.0001*np.cross(axis,rays))
                    jac.append(((x-u)*gx+(y-v)*gy)*1.e4)
                jac=np.array(jac).T
                weight=1/(1+(diff/12)**2)
                lhs+=jac.T@(jac*weight[:,None])
                rhs+=jac.T@(weight*diff)
            step=np.linalg.solve(lhs,rhs)
            rot+=np.clip(step,-.0025,.0025)
            rot*=min(1,.009/max(1.e-8,np.linalg.norm(rot)))
            b.aligned(rot)
        del b.gray,b.dx,b.dy,b.rgb

def panorama(group,center,name):
    # Inverse projection with edge feathering. No multi-megapixel intermediate
    # for each input image. The final pass keeps the strongest views sharp.
    W=6144 if max(s.meta['camera']['width'] for s in group)>2000 else 3072
    H=W//2
    out=np.zeros((H,W,3),np.float32)
    weights=np.zeros((H,W),np.float32)
    for s in group:
        image=s.image(3376)
        face=-s.R[:,2]
        yaw=np.arctan2(face[0],-face[2])
        tilt=np.arcsin(np.clip(face[1],-1,1))
        radius=math.atan(math.hypot(max(s.cx,1-s.cx)/s.fx,max(s.cy,1-s.cy)/s.fy))+.08
        span=np.pi if abs(tilt)+radius>=np.pi/2 else math.asin(min(1,math.sin(radius)/math.cos(tilt)))
        columns=np.arange(math.floor((yaw-span)*W/(2*np.pi)+W/2),math.ceil((yaw+span)*W/(2*np.pi)+W/2))[:W]%W
        lon=((columns+.5)/W-.5)*np.pi*2
        angles=np.stack([np.sin(lon),np.zeros_like(lon),-np.cos(lon)],1)
        top=max(0,int((.5-(tilt+radius)/np.pi)*H))
        end=min(H,int((.5-(tilt-radius)/np.pi)*H)+1)
        for row in range(top,end,56):
            lat=(.5-(np.arange(row,min(row+56,end))+.5)/H)*np.pi
            rays=np.cos(lat)[:,None,None]*angles
            rays[:,:,1]=np.sin(lat)[:,None]
            rays=rays.reshape(-1,3)
            u,v,z=s.project_panorama(rays,center)
            good=inside(u,v,z,.001)
            if not good.any():continue
            ix,iy=columns[np.nonzero(good)[0]%len(columns)],row+np.nonzero(good)[0]//len(columns)
            u,v=u[good],v[good]
            edge=2*np.minimum.reduce([u,1-u,v,1-v])
            w=np.minimum(1,edge/.14)**2*np.maximum(.1,z[good])**24
            if s.weak:w*=.18
            rgb=sample(image,u,v)
            out[iy,ix]+=w[:,None]*((rgb+14.)*s.gain-14.)
            weights[iy,ix]+=w
    seen=weights>1e-9
    for y in range(0,H,96):
        slab=out[y:y+96]
        slab/=np.maximum(weights[y:y+96],1.e-9)[:,:,None]
        slab[~seen[y:y+96]]=[22,35,39]
    Image.fromarray(np.clip(out,0,255).astype('uint8')).save(root/name,quality=93,subsampling=0)
    lat=np.sin((np.arange(H)+.5)*np.pi/H)
    return float(np.average(seen.mean(1),weights=lat))

def unit(v):
    return v/np.maximum(1e-7,np.linalg.norm(v,axis=-1,keepdims=True))

def observations(s, stride):
    if s.depth is None:return
    h,w=s.depth.shape
    step=max(stride,int(round(w/150)))
    y,x=np.mgrid[1:h-1:step,1:w-1:step]
    d=s.depth[y,x]
    y,x=y[d>0],x[d>0]
    if len(x)<3:return
    def unproject(x,y):
        d=s.depth[y,x]
        return s.dc.eye+s.dc.rays((x+.5)/w,(y+.5)/h)*d[:,None]
    xyz=unproject(x,y)
    dx=unproject(x+1,y)-unproject(x-1,y)
    dy=unproject(x,y+1)-unproject(x,y-1)
    normal=unit(np.cross(dy,dx))
    view=unit(s.eye-xyz)
    cos=(normal*view).sum(1)
    raw=s.depth[y,x]
    normal[(cos<.22)|(np.linalg.norm(dx,axis=1)>.075*raw)|(np.linalg.norm(dy,axis=1)>.075*raw)]=view[(cos<.22)|(np.linalg.norm(dx,axis=1)>.075*raw)|(np.linalg.norm(dy,axis=1)>.075*raw)]
    u,v,z=s.project(xyz-s.eye)
    valid=inside(u,v,z,.003)
    image=s.image(1152)
    color=np.clip((sample(image,u,v)+14.)*s.gain-14.,0,255)
    scale=np.clip(raw*step/(w*s.dc.fx),.007,.075)
    score=(.55+.225*s.conf[y,x])*(.25+.75*np.clip((view*normal).sum(1),0,1))
    if s.weak:score*=.42
    return np.column_stack((xyz,normal,color,scale,score))[valid].astype('f')

def fuse(shots):
    # Merge nearby measurements in a bounded voxel grid. Accumulate support,
    # normals and color without constructing an unbounded frame stack.
    pool=None
    pitch=.016
    for i,s in enumerate(shots):
        part=observations(s,max(1,round(math.sqrt(len(shots)/180))))
        if part is not None:pool=part if pool is None else np.vstack((pool,part))
        if pool is None or (i!=len(shots)-1 and len(pool)<620000):continue
        while True:
            x,y,z=np.floor(pool[:,:3]/pitch).astype('int64').T
            key=(x*1048576+y)*1048576+z
            _,ind=np.unique(key,return_inverse=True)
            ind=ind.ravel()
            weight=pool[:,-1]
            sumw=np.bincount(ind,weights=weight)
            q=np.stack([np.bincount(ind,weights=a*weight)/sumw for a in pool[:,:-1].T],1)
            pool=np.column_stack([q,sumw]).astype('f')
            if len(pool)<485000:break
            pitch*=1.26
    if pool is None or len(pool)==0:return np.empty((0,11),np.float32)
    pool[:,3:6]=unit(pool[:,3:6])
    pool[:,9]=np.clip(np.maximum(pool[:,9]*.66,pitch*.69),.005,.065)
    pool[:,10]=np.clip(.32+.26*np.sqrt(pool[:,10]),.36,.96)
    return pool

def train(model,shots):
    # Optimize Gaussian albedo, radius and opacity through a normalized
    # differentiable four-tap splat rasterizer. Range gating keeps surfaces on
    # opposite sides of a depth edge from supervising one another.
    if not len(model):return {}
    xyz=model[:,:3]
    col=model[:,6:9]
    size=model[:,9]
    op=model[:,10]
    start=size.copy()
    colors=col.copy()
    losses=[]
    rng=np.random.default_rng(0)
    ids=rng.choice(len(model),min(110000,len(model)),replace=False)
    xyz0=xyz[ids].astype(float)
    trainset=[s for s in shots if s.depth is not None and not s.weak]
    trainset=trainset[::max(1,math.ceil(len(trainset)/72))]
    for e in range(4):
        error=0.;count=0
        progress('Fitting 3D photo detail · pass '+str(e+1)+' of 4')
        for i in rng.permutation(len(trainset)):
            s=trainset[i]
            u,v,d=s.project(xyz0-s.eye)
            ok=np.flatnonzero(inside(u,v,d,.021))
            if len(ok)<48:continue
            a,b,r=s.dc.project(xyz0[ok]-s.dc.eye)
            measured=sample(s.depth,a,b,0)
            ok=ok[(measured>.15)&(abs(measured-r)<.026+.013*r)&inside(a,b,r)]
            if len(ok)<48:continue
            if not hasattr(s,'train'):
                target=s.image(176)
                s.trainShape=target.shape[:2]
                s.train=np.clip((target+14.)*s.gain-14.,0,255).reshape(-1,3)
            h,w=s.trainShape
            cx,cy=u[ok]*w-.5,v[ok]*h-.5
            px=cx.astype(int)[:,None]+[0,1,0,1]
            py=cy.astype(int)[:,None]+[0,0,1,1]
            taps=(py*w+px).ravel()
            if taps.max()>=len(s.train) or taps.min()<0:continue
            j=ids[ok]
            sigma=np.clip(size[j]*w*s.fx/d[ok],.45,2.4)
            r2=((px-cx[:,None])**2+(py-cy[:,None])**2)/sigma[:,None]**2
            splat=op[j,None]*np.exp(-.5*r2)
            sums=np.bincount(taps,splat.ravel(),minlength=h*w)
            share=splat.ravel()/np.maximum(.000001,sums[taps])
            pred=np.stack([np.bincount(taps,share*np.repeat(c,4),minlength=h*w) for c in col[j].T],1)
            valid=sums>.18
            residual=pred-s.train
            error+=np.abs(residual[valid]).sum()
            count+=valid.sum()*3
            if e==3:continue
            grad=(share[:,None]*np.clip(residual[taps],-26,26)*valid[taps,None]).reshape(-1,4,3)
            dc=grad.sum(1)
            dw=(grad*(col[j,None,:]-pred[taps].reshape(-1,4,3))).sum(2)
            lr=.23/(1+e)
            col[j]=np.clip(col[j]-lr*(dc+.06*(col[j]-colors[j])),0,255)
            op[j]=np.clip(op[j]*np.exp(-lr*.00045*dw.sum(1)),.24,.99)
            size[j]=np.clip(size[j]*np.exp(-lr*.00025*(dw*r2).sum(1)),start[j]*.86,start[j]*1.14)
        if count:losses.append(round(float(error/count),3))
    return {'trainingViews':len(trainset),'optimized':len(ids) if losses else 0,'renderMAE':losses}

def write_geometry(model,filename):
    # Compact vertex format. Positions and normals remain measured.
    rows=np.empty(len(model),dtype=[('xyz','<f4',3),('normal','i1',3),('alpha','u1'),('rgb','u1',3),('sigma','u1')])
    rows['xyz']=model[:,:3]
    rows['normal']=np.rint(model[:,3:6]*127)
    rows['alpha']=np.rint(model[:,10]*255)
    rows['rgb']=np.rint(model[:,6:9])
    rows['sigma']=np.clip(np.rint(model[:,9]*3000),1,255)
    rows.tofile(root/filename)

def run():
    progress('Reading saved camera frames')
    shots=sorted([Shot(p) for p in root.glob('*.wt')],key=lambda a:a.meta['order'])
    if not shots:raise ValueError('No captures')
    # A relocalization jump must not silently merge different tracking origins.
    segments=[]
    for epoch in sorted(set(s.meta['epoch'] for s in shots)):
        frames=[s for s in shots if s.meta['epoch']==epoch]
        groups={}
        for s in frames:
            station=s.meta['station']
            if station:groups.setdefault(station,{})[s.meta['slot']]=s
        nodes=[]
        for station,slots in sorted(groups.items()):
            progress('Stitching stop '+str(station)+' · '+str(len(slots))+' angles')
            group=list(slots.values())
            center=np.median([s.eye for s in group],0)
            refine(group)
            name=version+'-p'+str(station)+'.jpg'
            coverage=panorama(group,center,name)
            start=-slots.get(0,group[0]).R[:,2]
            nodes.append(dict(station=station,p=center.tolist(),yaw=float(np.arctan2(start[0],-start[2])),image=name,
                              coverage=coverage,angles=len(group),weak=sum(s.weak for s in group)))
        progress('Merging native depth · '+str(len(frames))+' frames')
        model=fuse(frames)
        training=train(model,frames)
        file=version+'-p'+str(epoch)+'.bin'
        write_geometry(model,file)
        segments.append(dict(epoch=epoch,nodes=nodes,model=file,points=len(model),training=training,
            frames=[dict(id=s.meta['id'],p=s.eye.tolist(),dir=(-s.R[:,2]).tolist(),zone=s.meta['zone'],
                         station=s.meta['station'],size=[s.meta['camera']['width'],s.meta['camera']['height']],
                         roll=float(np.arctan2(-s.R[1,0],s.R[1,1])),weak=s.weak,high=bool(s.meta.get('high')),depth=s.depth is not None) for s in frames]))
    publish('tour.json',dict(count=len(shots),version=version,segments=segments))
    # Remove only obsolete generated assets after the replacement is readable.
    import re
    for p in root.glob('*-p*'):
        if not p.name.startswith(version) and re.fullmatch('[0-9a-f]{12}-p[0-9]+[.](jpg|bin)',p.name):p.unlink()
if __name__=='__main__':run()
