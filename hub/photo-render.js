import * as T from 'three'

// Compact per-voxel surfels with color, opacity and radius fitted against
// overlapping camera frames. The depth prepass prevents blending through walls.
export function world(canvas) {
  const gl = new T.WebGLRenderer({canvas,alpha:false})
  const camera = new T.PerspectiveCamera(73,1,.045,50)
  const flat = new T.OrthographicCamera(-1,1,1,-1,0,1)
  const scene = new T.Scene(),post = new T.Scene()
  const floating=gl.extensions.has('EXT_color_buffer_float')||gl.extensions.has('EXT_color_buffer_half_float')
  const depth = new T.WebGLRenderTarget(2,2,{depthTexture:new T.DepthTexture(2,2,T.UnsignedIntType)})
  const sum = new T.WebGLRenderTarget(2,2,{depthBuffer:false,type:floating?T.HalfFloatType:T.UnsignedByteType})
  const size=new T.Vector2()
  const opts = {zmap:{value:null},size:{value:size},pass:{value:0},cut:{value:1000},gain:{value:floating?1:.125}}
  const vert=`
    attribute vec3 center,axis,tint;
    attribute float opacityFit,sigma;
    uniform float cut;
    varying vec2 delta;
    varying vec4 rgba;
    void main(){
      gl_Position=vec4(2.,2.,2.,1.);
      vec4 c=viewMatrix*vec4(center,1.);
      if(c.z>-.09||center.y>cut)return;
      vec3 n=normalize(axis);
      vec3 a=normalize(cross(n,abs(n.y)>.94?vec3(1,0,0):vec3(0,1,0)));
      vec3 b=cross(a,n);
      delta=position.xy*2.18;
      vec3 shift=(delta.x*a+delta.y*b)*max(sigma,-c.z*.00145);
      gl_Position=projectionMatrix*(c+viewMatrix*vec4(shift,0.));
      rgba=vec4(tint,opacityFit);
    }`
  const frag=`
   varying vec2 delta;
   varying vec4 rgba;
   uniform vec2 size;
   uniform float gain;
   uniform highp sampler2D zmap;
   void main(){
     float r=dot(delta,delta);
     #ifdef IS_DEPTH
       if(r>2.5)discard;
       gl_FragColor=vec4(0.);
     #else
       if(r>4.6)discard;
       float b=texture2D(zmap,gl_FragCoord.xy/size).r;
       float z=2.25/(50.-b*49.955);
       float diff=max(0.,1./gl_FragCoord.w-z);
       float w=gain*rgba.a*exp(-.5*r-diff/(.018+.009*z));
       gl_FragColor=vec4(rgba.rgb*w,w);
     #endif
   }`
  const pre = new T.ShaderMaterial({uniforms:opts,vertexShader:vert,fragmentShader:frag,defines:{IS_DEPTH:1},
    side:T.DoubleSide,colorWrite:false})
  const color = new T.ShaderMaterial({uniforms:opts,vertexShader:vert,fragmentShader:frag,
    depthTest:false,depthWrite:false,transparent:true,side:T.DoubleSide,forceSinglePass:true,
    blending:T.CustomBlending,blendSrc:T.OneFactor,blendDst:T.OneFactor,blendEquation:T.AddEquation})
  const screen = new T.ShaderMaterial({
    uniforms:{sum:{value:sum.texture},pano:{value:null},photo:{value:0},
      eye:{value:camera.matrixWorld},inv:{value:camera.projectionMatrixInverse}},
    depthWrite:false,depthTest:false,vertexShader:`varying vec2 st;
    void main(){st=uv;gl_Position=vec4(position.xy,0.,1.);}`,
    fragmentShader:`
      uniform sampler2D sum,pano;
      uniform mat4 eye,inv;
      uniform float photo;
      varying vec2 st;
      void main(){
        vec4 v=texture2D(sum,st);
        vec3 bg=mix(vec3(.047,.102,.12),vec3(.146,.20,.215),st.y);
        vec3 col=v.a>.001?v.rgb/v.a:bg;
        if(photo>.0){
          vec3 d=normalize(mat3(eye)*(inv*vec4(st*2.-1.,1.,1.)).xyz);
          vec2 uv=vec2(.5+atan(d.x,-d.z)/6.2831853,.5-asin(clamp(d.y,-1.,1.))/3.14159265);
          vec3 pic=texture2D(pano,uv).rgb;
          col=mix(col,pic,photo);
        }
        gl_FragColor=vec4(col,1.);
      }`})
  post.add(new T.Mesh(new T.PlaneGeometry(2,2),screen))
  gl.setClearColor(0,0)
  let model,center=new T.Vector3(),radius=5,request=0
  function load(bytes,frames){
    if(model){scene.remove(model);model.geometry.dispose();model=null}
    const bounds=new T.Box3()
    for(const f of frames)bounds.expandByPoint(new T.Vector3(...f.p))
    if(bytes.byteLength){
      const n=bytes.byteLength/20
      const geometry=new T.InstancedBufferGeometry()
      geometry.setAttribute('position',new T.Float32BufferAttribute([-1,-1,0,1,-1,0,1,1,0,-1,1,0],3))
      geometry.setIndex([0,1,2,0,2,3])
      const pos=new Float32Array(n*3),norm=new Int8Array(n*3),rgb=new Uint8Array(n*3)
      const alpha=new Uint8Array(n),scales=new Float32Array(n)
      const f=new Float32Array(bytes),b=new Uint8Array(bytes),signed=new Int8Array(bytes)
      const v=new T.Vector3()
      for(let i=0;i<n;i++){
        for(let k=0;k<3;k++){
          pos[i*3+k]=f[i*5+k]
          norm[i*3+k]=signed[i*20+12+k]
          rgb[i*3+k]=b[i*20+16+k]
        }
        alpha[i]=b[i*20+15];scales[i]=b[i*20+19]/3000
        if(i%8===0)bounds.expandByPoint(v.fromArray(pos,i*3))
      }
      for(const [name,arr,d,normed] of [['center',pos,3,false],['axis',norm,3,true],['tint',rgb,3,true],
        ['opacityFit',alpha,1,true],['sigma',scales,1,false]]){
        geometry.setAttribute(name,new T.InstancedBufferAttribute(arr,d,normed))
      }
      geometry.instanceCount=n
      model=new T.Mesh(geometry,pre)
      model.frustumCulled=false
      scene.add(model)
    }
    center=bounds.getCenter(center)
    radius=Math.max(2,bounds.getSize(new T.Vector3()).length()*.66)
  }
  function clear(){
    request++
    screen.uniforms.pano.value?.dispose()
    screen.uniforms.pano.value=null
  }
  async function photo(url){
    clear()
    const rev=request
    const tex=await new T.TextureLoader().loadAsync(url)
    if(rev!==request){tex.dispose();return}
    tex.flipY=false;tex.wrapS=T.RepeatWrapping
    tex.minFilter=T.LinearFilter;tex.generateMipmaps=false
    screen.uniforms.pano.value=tex
  }
  function draw(state){
    const width=canvas.clientWidth,height=canvas.clientHeight
    if(!width||!height)return
    const scale=Math.min(devicePixelRatio,2,Math.sqrt(2600000/(width*height)))
    const w=Math.round(width*scale),h=Math.round(height*scale)
    if(canvas.width!==w||canvas.height!==h)gl.setSize(w,h,false)
    gl.getDrawingBufferSize(size)
    depth.setSize(size.x,size.y);sum.setSize(size.x,size.y)
    camera.aspect=width/height;camera.fov=state.fov
    camera.updateProjectionMatrix()
    camera.rotation.set(state.pitch,-state.yaw,0,'YXZ')
    camera.position.fromArray(state.pos)
    const orbit=state.mode==='model'
    if(orbit)camera.position.copy(center).addScaledVector(camera.getWorldDirection(new T.Vector3()),-radius*state.zoom)
    opts.cut.value=orbit?state.ceiling:1000
    const show=state.mode==='sphere'&&!!screen.uniforms.pano.value
    screen.uniforms.photo.value=show?1:0
    if(!show && model){
      model.material=pre;opts.zmap.value=null
      gl.setRenderTarget(depth);gl.render(scene,camera)
      model.material=color;opts.zmap.value=depth.depthTexture
      gl.setRenderTarget(sum);gl.render(scene,camera)
    }else{
      camera.updateMatrixWorld()
      gl.setRenderTarget(sum);gl.clear()
    }
    gl.setRenderTarget(null);gl.render(post,flat)
  }
  return {load,photo,clear,draw}
}
