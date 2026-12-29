import { cameraMotion, steadyCamera } from './follow.js'
import { mayFace, select } from './framing.js'
import { meshQueue } from './mesh-queue.js'
import * as T from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import {
  bounds,
  clearOfWalls,
  clamp,
  heatColor,
  latencyColor,
  step,
  surface,
  patches,
  projectTriangle,
} from './core.js'

const vector = (p, h) => new T.Vector3(p.x, h, p.z)
export function viewer(host, progress) {
  const renderer = new T.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'default' })
  host.append(renderer.domElement)
  const canvas = renderer.domElement,
    scene = new T.Scene(),
    camera = new T.PerspectiveCamera(42, 1, 0.04, 150)
  const orbit = new OrbitControls(camera, canvas)
  orbit.enableDamping = true
  orbit.maxPolarAngle = Math.PI * 0.485
  orbit.minDistance = 0.45
  const clouds = new Map(),
    queue = meshQueue(),
    pending = new Map()
  let requested = [], displayed = []
  let dirty = true,
    touched = false,
    pendingFit = false,
    measuredView = false,
    reframe = null,
    lastFit = -Infinity,
    movingUntil = 0,
    reduced = false
  let generation = 0,
    fused = -1,
    fusing = false,
    solidQueue = null,
    solidTimer = 0,
    afterDecode = null,
    expected = 0,
    incoming = 0
  const invalidate = () => {
    dirty = true
  }
  const interact = () => {
    movingUntil = performance.now() + 180
    dirty = true
  }
  orbit.addEventListener('start', () => {
    touched = true
    reframe = null
    pendingFit = false
    interact()
  })
  orbit.addEventListener('change', invalidate)
  document.addEventListener('visibilitychange', invalidate)
  canvas.addEventListener('webglcontextrestored', invalidate)
  const solid = new T.Group()
  scene.add(solid)
  let layer = 'color',
    fullHeight = false,
    showPath = false
  function solidInputs() {
    return [...clouds.values()].filter((o) => o.isMesh).map((o) => o.geometry.userData.source)
  }
  function cancelSolid() {
    clearTimeout(solidTimer)
    solidTimer = 0
    solidQueue?.clear()
    solidQueue = null
    fusing = false
  }
  function applyLayers() {
    const measured = [...clouds.values()].some((o) => o.isMesh)
    const layout = !measured || mode === 'wifi' || layer === 'layout'
    const shaded = !layout && layer === 'solid'
    dirty = true
    if (!shaded && (solidQueue || solidTimer)) cancelSolid()
    if (shaded && !incoming && !pending.size && !fusing && fused !== generation && !solidTimer) {
      // Keep the last complete surface visible until a replacement is ready.
      solidTimer = setTimeout(
        () => {
          solidTimer = 0
          if (layer !== 'solid' || incoming || pending.size || fusing || !clouds.size) return
          const stamp = generation
          fusing = true
          // A whole-house weld can take longer than the next capture.
          // Keep incoming tile decodes and their acknowledgements moving.
          const inputs = solidInputs()
          solidQueue ??= meshQueue()
          solidQueue.run({ inputs }, (surface) => {
            fusing = false
            if (stamp !== generation) {
              // Appends can show this intermediate result while the next
              // one builds. Never introduce a superseded measurement.
              const current = solidInputs()
              if (!surface?.indices.length || !inputs.every((source, i) => current[i] === source)) {
                applyLayers()
                return
              }
            }
            fused = stamp
            if (!surface?.indices.length) dispose(solid)
            else {
              const geometry = new T.BufferGeometry()
              geometry.setAttribute('position', new T.BufferAttribute(surface.position, 3))
              setIndices(geometry, surface)
              geometry.setAttribute('normal', new T.BufferAttribute(surface.normal, 3))
              setBounds(geometry, surface.box)
              dispose(solid)
              const material = new T.MeshStandardMaterial({
                color: 0x94acb1,
                side: T.DoubleSide,
                roughness: 0.96,
                clippingPlanes: [slice],
              })
              // One shared vertex buffer and material. Three uses an
              // array material to draw the visible index groups.
              geometry.userData.sections = surface.sections
              mesh(geometry, surface.sections ? [material] : material, 0, 0, 0, solid)
            }
            applyLayers()
          })
        },
        solid.children.length ? 240 : 0,
      )
    }
    host.dataset.meshState =
      incoming || pending.size ? 'loading' : shaded && (fusing || solidTimer) ? 'fusing' : 'ready'
    const background = (shaded && solid.children.length > 0) ||
      (pending.size === 1 && !incoming && clouds.size > 0)
    progress?.(host.dataset.meshState, incoming + pending.size, expected, background)
    solid.visible = shaded && solid.children.length > 0
    base.visible = layout
    for (const o of clouds.values()) o.visible = !measured || (!layout && !solid.visible)
    route.visible = mode === 'map' && (layout || showPath)
    walker.scale.setScalar(layout ? 1 : 0.55)
  }
  const base = new T.Group(),
    route = new T.Group(),
    heat = new T.Group()
  const slice = new T.Plane(new T.Vector3(0, -1, 0), 1.1)
  renderer.localClippingEnabled = true
  const walker = new T.Group(),
    labels = []
  scene.add(base, route, heat, walker, new T.HemisphereLight(0xfffcf5, 0xe5e1da, 2.3))
  const sun = new T.DirectionalLight(0xfff3df, 1.9)
  sun.position.set(-4, 10, 4)
  scene.add(sun)
  const fullRatio = Math.min(window.devicePixelRatio, 2)
  renderer.setPixelRatio(fullRatio)
  let walk,
    mode = 'map',
    motion,
    motionAt = 0,
    packetAt = 0,
    ground = 0,
    pos,
    heading = 0,
    pitch = 0,
    look,
    free = false,
    playing = false
  const keys = new Set(),
    walls = [],
    obstacles = new Set()
  const mat = (color, lit = true) =>
    lit ? new T.MeshStandardMaterial({ color, roughness: 0.88 }) : new T.MeshBasicMaterial({ color })
  function mesh(g, m, x, y, z, parent = base) {
    const obj = new T.Mesh(g, m)
    obj.position.set(x, y, z)
    parent.add(obj)
    return obj
  }
  const tile = (x, y, z, w, h, d, c, round = 0) =>
    mesh(round ? new RoundedBoxGeometry(w, h, d, 2, round) : new T.BoxGeometry(w, h, d), mat(c), x, y, z)
  const dot = (p, r, c, parent, h) =>
    mesh(new T.SphereGeometry(r, 14, 10), mat(c, false), p.x, h, p.z, parent)
  const pin = dot({ x: 0, z: 0 }, 0.146, 0x1672ed, walker, 0)
  const halo = mesh(
    new T.CircleGeometry(0.68, 48),
    new T.MeshBasicMaterial({ color: 0x1879fd, transparent: true, opacity: 0.19, side: T.DoubleSide }),
    0,
    -0.015,
    0,
    walker,
  )
  halo.rotation.x = -Math.PI / 2
  const ring = mesh(new T.RingGeometry(0.156, 0.215, 36), mat(0xffffff, false), 0, 0, 0, walker)
  ring.rotation.x = -Math.PI / 2
  ring.material.side = T.DoubleSide
  const face = mesh(new T.ConeGeometry(0.109, 0.23, 12), mat(0x156ada, false), 0, 0, -0.29, walker)
  face.rotation.x = -Math.PI / 2
  function dispose(group) {
    group.traverse((o) => {
      if (o.isInstancedMesh) o.dispose()
      o.geometry?.dispose()
      const materials = Array.isArray(o.material) ? o.material : [o.material]
      for (const material of materials) {
        material?.map?.dispose()
        material?.dispose()
      }
    })
    group.clear()
  }
  function line(points, color, radius = 0.014, parent = route) {
    if (points.length < 2) return
    const path = new T.CatmullRomCurve3(points, false, 'centripetal')
    const g = new T.TubeGeometry(path, Math.min(6000, points.length * 2), radius, 7, false)
    mesh(g, mat(color, false), 0, 0, 0, parent)
  }
  function decorate() {
    // Furniture and fixtures belong exclusively to the built-in example.
    const slab = (x, z, w, d, c, y = 0.045, h = 0.04) => tile(x, y, z, w, h, d, c, 0.024)
    const furniture = (x, z, w, d, h, c) => tile(x, h / 2, z, w, h, d, c, 0.075)
    const pillow = (x, z, w, d, c, y) => tile(x, y, z, w, 0.2, d, c, 0.09)
    slab(-2.98, -0.05, 2.45, 3.32, 0xe2d6bf)
    for (let i = 0; i < 12; i++) slab(-2.98, -1.55 + i * 0.27, 2.24, 0.018, 0xcabda8, 0.069, 0.006)
    furniture(-4.18, -0.12, 1.15, 3.14, 0.47, 0x6d9694)
    tile(-4.64, 0.65, -0.12, 0.26, 0.78, 3.1, 0x507978, 0.09)
    for (let i = 0; i < 3; i++) pillow(-4.05, -1.06 + i * 0.94, 0.85, 0.89, 0x92b3af, 0.53)
    for (const z of [-1.62, 1.38]) tile(-4.15, 0.5, z, 1, 0.57, 0.2, 0x6d9996, 0.09)
    tile(-2.72, 0.4, -0.19, 1.01, 0.16, 1.49, 0xb3855e, 0.08)
    tile(-2.72, 0.22, -0.19, 0.6, 0.42, 1.04, 0x976b49, 0.06)
    slab(-2.7, -0.38, 0.44, 0.33, 0xece6cd, 0.52, 0.07)
    furniture(-2.2, -3.02, 2.51, 0.47, 0.48, 0xb79370)
    tile(-2.2, 1.09, -3, 1.84, 1.03, 0.08, 0x324048)
    slab(3.5, -1.93, 2.56, 2.86, 0xc7d1d0)
    furniture(3.6, -1.96, 2, 2.67, 0.48, 0xaf8762)
    tile(3.6, 0.55, -1.96, 2.02, 0.39, 2.65, 0xf5ede4, 0.105)
    tile(3.6, 0.77, -3.26, 2.1, 1.42, 0.14, 0xa77855, 0.05)
    tile(3.6, 0.728, -1.49, 2.06, 0.17, 1.8, 0xbc8567, 0.08)
    for (const x of [3.12, 4.1]) pillow(x, -2.8, 0.87, 0.55, 0xfffaf1, 0.82)
    furniture(1.55, -3.09, 0.78, 0.59, 0.73, 0xbda88d)
    furniture(3.51, 0.69, 2.77, 0.69, 0.9, 0x688585)
    tile(3.51, 0.93, 0.69, 2.83, 0.11, 0.76, 0xf4e7ca, 0.035)
    furniture(4.56, 1.91, 0.66, 2.1, 0.9, 0x779895)
    tile(4.56, 0.93, 1.91, 0.72, 2 * 0.05, 2.1, 0xece2cf, 0.035)
    tile(3.14, 1, 0.65, 0.76, 0.025, 0.44, 0x536366)
    slab(0.18, 1.55, 1.01, 2.98, 0xd2bd9e)
    for (const [x, z] of [
      [-4.25, -2.76],
      [-4.3, 2.85],
      [1.62, 2.97],
      [4.54, -0.25],
    ]) {
      mesh(new T.CylinderGeometry(0.22, 0.16, 0.39, 18), mat(0xc1906f), x, 0.22, z)
      for (let i = 0; i < 7; i++) {
        const a = i * 2.4,
          o = mesh(
            new T.SphereGeometry(0.25, 9, 8),
            mat(i % 2 ? 0x497b58 : 0x679467),
            x + Math.sin(a) * 0.15,
            0.62 + i * 0.045,
            z + Math.cos(a) * 0.15,
          )
        o.scale.set(0.63, 1.34, 0.66)
        o.rotation.z = Math.sin(a)
      }
    }
  }
  function addDepth(f) {
    const raw = Uint8Array.from(atob(f.depth), (c) => c.charCodeAt(0))
    const { vertices, uv, triangles } = surface(f, new Uint16Array(raw.buffer))
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.BufferAttribute(vertices, 3))
    g.setAttribute('uv', new T.BufferAttribute(uv, 2))
    g.setIndex(triangles)
    const map = new T.TextureLoader().load(f.photo, invalidate)
    map.colorSpace = T.SRGBColorSpace
    mesh(g, new T.MeshBasicMaterial({ map, side: T.DoubleSide, clippingPlanes: [slice] }), 0, 0, 0)
    for (let i = 0; i < triangles.length; i += 3) {
      const j = triangles[i] * 3
      const h = vertices[j + 1] - ground
      if (h > 0.42 && h < 1.9)
        obstacles.add(Math.round(vertices[j] * 10) + ',' + Math.round(vertices[j + 2] * 10))
    }
  }
  function addPlanes(w) {
    const groups = new Map()
    let budget = 16000
    const frames = w.frames.filter((f) => !f.depth)
    for (const v of w.planes)
      for (let i = 0; i < v.length; i += 9) {
        const tri = v.slice(i, i + 9)
        for (const piece of budget > 0 && frames.length ? patches(tri) : [tri]) {
          const hit = budget-- > 0 ? projectTriangle(piece, frames) : null
          const key = hit?.frame ?? null
          if (!groups.has(key)) groups.set(key, { positions: [], uv: [] })
          const batch = groups.get(key)
          batch.positions.push(...piece)
          if (hit) batch.uv.push(...hit.uv)
        }
      }
    for (const [frame, batch] of groups) {
      const g = new T.BufferGeometry()
      g.setAttribute('position', new T.Float32BufferAttribute(batch.positions, 3))
      const opt = { side: T.DoubleSide, clippingPlanes: [slice] }
      if (frame) {
        g.setAttribute('uv', new T.Float32BufferAttribute(batch.uv, 2))
        const map = new T.TextureLoader().load(frame.photo, invalidate)
        map.colorSpace = T.SRGBColorSpace
        mesh(g, new T.MeshBasicMaterial({ ...opt, map }), 0, 0, 0)
      } else {
        g.computeVertexNormals()
        mesh(g, new T.MeshStandardMaterial({ ...opt, color: 0xc8d9ce }), 0, 0, 0)
      }
    }
  }
  function setBounds(geometry, box) {
    geometry.boundingBox = new T.Box3(new T.Vector3().fromArray(box), new T.Vector3().fromArray(box, 3))
    geometry.boundingSphere = geometry.boundingBox.getBoundingSphere(new T.Sphere())
  }
  // A sphere around a wall can extend into several sight lines that
  // never reach the wall itself. These grids have world-space vertices
  // with identity transforms, so we can test their actual extents.
  const frustum = new T.Frustum()
  const projection = new T.Matrix4()
  const extents = new T.Box3()
  function visibleSolid(g) {
    const { sections, fullCount } = g.userData
    if (!sections) return
    const offset = reduced && fullCount ? fullCount : 0
    g.clearGroups()
    // Keep adjacent visible spans together and preserve triangle order.
    // Solid is double-sided, so back-face tests here would open holes.
    for (const s of sections) {
      extents.min.fromArray(s.box)
      extents.max.fromArray(s.box, 3)
      extents.expandByScalar(0.001)
      if (extents.min.y > slice.constant || !frustum.intersectsBox(extents)) continue
      const start = offset ? offset + s.motionStart : s.start
      const end = offset ? offset + s.motionEnd : s.end
      if (start === end) continue
      const last = g.groups.at(-1)
      if (last && last.start + last.count === start) last.count = end - last.start
      else g.addGroup(start, end - start, 0)
    }
  }
  function visibleSurfaces() {
    if (!clouds.size || base.visible) return
    camera.updateMatrixWorld()
    projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    frustum.setFromProjectionMatrix(projection)
    if (solid.visible) return visibleSolid(solid.children[0].geometry)
    for (const o of clouds.values()) {
      if (!o.isMesh) continue
      // Pad for float projection near the viewport and section cut.
      extents.copy(o.geometry.boundingBox).expandByScalar(0.001)
      o.visible = extents.min.y <= slice.constant && frustum.intersectsBox(extents) &&
        mayFace(o.geometry.userData.facing, camera.position)
    }
  }
  function detail(g, moving) {
    const count = g.userData.fullCount
    if (count) g.setDrawRange(moving ? count : 0, moving ? g.index.count - count : count)
  }
  function setIndices(g, surface) {
    g.setIndex(new T.BufferAttribute(surface.indices, 1))
    g.userData.fullCount = surface.fullCount
    detail(g, reduced)
  }
  function attach(data, surface, map) {
    const { position, color } = surface
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.BufferAttribute(position, 3))
    // Three uploads every geometry attribute, even ones the material
    // never reads. Keep vertex colors only when JPEG decoding fell back
    // or the tile has no texture in the first place.
    if (!map) g.setAttribute('color', new T.BufferAttribute(color, 3))
    setIndices(g, surface)
    setBounds(g, surface.box)
    g.userData.landmarks = surface.landmarks
    if (surface.mesh) {
      const { indices, fullCount } = surface
      g.userData.facing = surface.facing
      g.userData.source = {
        position,
        indices: indices.subarray(0, fullCount),
        quick: fullCount ? indices.subarray(fullCount) : null,
      }
    }
    const material = surface.mesh
      ? new T.MeshBasicMaterial({
          vertexColors: !map,
          map,
          side: T.FrontSide,
          clippingPlanes: [slice],
        })
      : null
    if (material && surface.rimStart) {
      // Bias the rim behind overlapping observations. Among nearly
      // coincident textured faces prefer the camera closest to this
      // sight line. This alters depth testing only, never the geometry.
      const first = surface.rimStart
      const eye = new T.Vector3(...surface.capture)
      material.onBeforeCompile = (shader) => {
        shader.uniforms.rimStart = { value: first }
        shader.uniforms.sourceEye = { value: eye }
        shader.vertexShader = 'uniform int rimStart;uniform vec3 sourceEye;\n' +
          shader.vertexShader.replace('#include <project_vertex>', `
            #include <project_vertex>
            if (gl_VertexID >= rimStart) {
              gl_Position.z = mix(gl_Position.z,gl_Position.w,0.93);
            } else {
              vec3 ray = position - sourceEye;
              float deviation = 1.0 - dot(normalize(ray),normalize(position - cameraPosition));
              float bias = min(0.018, deviation * 0.025 + 0.003 * length(ray));
              gl_Position.z += 0.08 * bias / max(gl_Position.w,0.05);
            }
          `)
      }
    }
    if (map) g.setAttribute('uv', new T.BufferAttribute(surface.uv, 2, true))
    const cloud = surface.mesh
      ? new T.Mesh(g, material)
      : new T.Points(
          g,
          new T.PointsMaterial({ vertexColors: true, size: 0.085, clippingPlanes: [slice] }),
        )
    scene.add(cloud)
    clouds.set(data, cloud)
  }
  // A retry may replace a weak capture at the same slot. Keep the old
  // geometry and its texture together until the new pair can draw. Several
  // slots may share one cloud, so only release it after its final use.
  function releaseUnused() {
    const retained = new Set(displayed)
    for (const [key, cloud] of clouds) {
      if (retained.has(key)) continue
      scene.remove(cloud)
      cloud.geometry.dispose()
      cloud.material.map?.dispose()
      cloud.material.dispose()
      clouds.delete(key)
      generation++
    }
  }
  function syncSurfaces(tiles = [], preserve = false) {
    requested = tiles.slice()
    const retained = new Set(requested.filter(Boolean))
    if (!preserve || displayed.some((data, i) => data && !requested[i])) {
      // A different walk or explicit deletion must clear immediately.
      queue.clear()
      pending.clear()
      afterDecode = null
      pendingFit = measuredView = false
      reframe = null
      cancelSolid()
      generation++
      if (!preserve) touched = false
      dispose(solid)
      displayed = []
    }
    for (const key of pending.keys()) if (!retained.has(key)) pending.delete(key)
    displayed = requested.map((data, i) => (clouds.has(data) ? data : displayed[i]))
    releaseUnused()
    for (const data of retained) {
      if (clouds.has(data) || pending.has(data)) continue
      // A superseded JPEG may finish after a reset, even if the next walk
      // requests exactly the same bytes. Only its original job can commit.
      const ticket = {}
      pending.set(data, ticket)
      queue.run({ tile: data }, (surface) => {
        if (pending.get(data) !== ticket) return
        function commit(map = null) {
          if (pending.get(data) !== ticket) return map?.dispose()
          pending.delete(data)
          if (surface) {
            let adding = false
            for (let i = 0; i < requested.length; i++) {
              if (requested[i] !== data) continue
              if (!displayed[i]) adding = true
              displayed[i] = data
            }
            attach(data, surface, map)
            generation++
            releaseUnused()
            if (adding && !touched && (clouds.size === 1 || !pending.size)) pendingFit = true
          }
          applyLayers()
        }
        if (!surface?.mesh || !surface.texture) return commit()
        const texture = new T.TextureLoader().load(
          surface.texture,
          commit,
          undefined,
          () => {
            texture.dispose()
            commit()
          },
        )
        texture.colorSpace = T.SRGBColorSpace
        texture.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy())
      })
    }
  }
  function load(w, preserve = false) {
    const eye = camera.position.clone(),
      target = orbit.target.clone()
    walk = w
    dirty = true
    if (!preserve) touched = false
    playing = false
    free = false
    dispose(base)
    dispose(route)
    dispose(heat)
    walls.length = 0
    obstacles.clear()
    labels.splice(0).forEach((l) => l.el.remove())
    const b = bounds(w)
    ground = w.floor ?? (w.source === 'camera' ? (w.points[0]?.y ?? 0) - 1.5 : 0)
    const grid = new T.GridHelper(
      Math.ceil(b.size * 2 + 12),
      Math.ceil(b.size * 2 + 12),
      0xd1d9d8,
      0xd4ddda,
    )
    grid.position.set(b.x, ground - 0.14, b.z)
    base.add(grid)
    if (w.source === 'sample') {
      tile(0, -0.09, 0, 10.24, 0.18, 7.24, 0xdac5a6, 0.04)
      for (let i = 0; i < 28; i++) tile(0, 0.002, i * 0.25 - 3.375, 10, 0.003, 0.009, 0xbca88b)
      decorate()
    }
    // Use the measured perimeter as the floor, including for corner-only rooms.
    for (const polygon of w.outlines || []) {
      if (polygon.length < 3) continue
      const shape = new T.Shape(polygon.map(({ x, z }) => new T.Vector2(x, -z)))
      const floor = mesh(new T.ShapeGeometry(shape), mat(0xc9dfd6, false), 0, ground - 0.035, 0)
      floor.rotation.x = -Math.PI / 2
    }
    for (const [a, c] of w.walls) {
      const d = Math.hypot(c.x - a.x, c.z - a.z)
      const wall = tile(
        (a.x + c.x) / 2,
        ground + 0.5,
        (a.z + c.z) / 2,
        d + 0.12,
        1,
        0.14,
        0xf8f6ed,
        0.018,
      )
      wall.rotation.y = -Math.atan2(c.z - a.z, c.x - a.x)
      walls.push(wall)
    }
    if (!w.frames.some((f) => f.depth)) addPlanes(w)
    for (const f of w.frames) if (f.depth) addDepth(f)
    syncSurfaces(w.tiles, preserve)
    let trail = []
    for (const p of w.points) {
      if (trail.length && p.seg !== trail.at(-1).seg) {
        line(trail, 0x00968b)
        trail = []
      }
      const v = vector(p, ground + 0.16)
      v.seg = p.seg
      trail.push(v)
    }
    line(trail, 0x00968b)
    if (w.points.length) dot(w.points[0], 0.094, 0x007e71, route, ground + 0.16)
    for (const [i, p] of [...w.rooms, ...w.events].entries()) {
      const el = document.createElement('span')
      el.className = 'tag'
      const event = i >= w.rooms.length
      el.textContent = event ? 'Connection change' : p.name
      host.append(el)
      labels.push({ el, event, v: vector(p, ground + (event ? 0.5 : 1.32)) })
    }
    pos = w.points[0] ?? { x: 0, z: 0, y: 1.5, yaw: 0 }
    heading = pos.yaw
    pitch = 0
    setMode('map', false, preserve)
    if (preserve) {
      camera.position.copy(eye)
      orbit.target.copy(target)
      orbit.update()
    }
  }
  // Fit measured pixels in camera space. A small scan can be well above
  // the estimated floor, and may have a few distant isolated measurements.
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
  function fitSurface(automatic) {
    const groups = []
    let length = 0
    for (const o of clouds.values()) {
      if (!o.isMesh) continue
      const sample = o.geometry.userData.landmarks
      groups.push(sample)
      length += sample.length / 3
    }
    if (!length) return false
    const center = new T.Vector3(),
      values = new Float64Array(length)
    for (let axis = 0; axis < 3; axis++) {
      let j = 0
      for (const group of groups) for (let i = axis; i < group.length; i += 3) values[j++] = group[i]
      const cut = Math.floor(length * 0.015)
      center.setComponent(axis, 0.5 * (select(values, cut) + select(values, length - 1 - cut)))
    }
    const back = new T.Vector3(0.48, 0.95, 1).normalize()
    const right = new T.Vector3().crossVectors(camera.up, back).normalize()
    const up = new T.Vector3().crossVectors(back, right)
    const sy = Math.tan((camera.fov * Math.PI) / 360),
      sx = sy * camera.aspect
    const delta = new T.Vector3()
    let j = 0
    for (const group of groups)
      for (let i = 0; i < group.length; i += 3) {
        delta.fromArray(group, i).sub(center)
        values[j++] =
          delta.dot(back) + Math.max(Math.abs(delta.dot(right)) / sx, Math.abs(delta.dot(up)) / sy)
      }
    const distance = Math.max(orbit.minDistance, select(values, Math.floor((length - 1) * 0.99)) * 1.14)
    const eye = center.clone().addScaledVector(back, distance)
    if (automatic && measuredView) {
      // Ignore small changes in the fitted percentiles while the phone
      // is stationary. Compare to the visible camera so growth accumulates.
      const shift = Math.max(orbit.target.distanceTo(center), camera.position.distanceTo(eye)) / distance
      if (shift <= 0.035) return true
      if (!reduceMotion.matches) {
        reframe = {
          from: orbit.target.clone(),
          startEye: camera.position.clone(),
          center,
          eye,
          start: performance.now(),
          duration: Math.min(460, 220 + 320 * shift),
        }
        return true
      }
    }
    measuredView = true
    orbit.target.copy(center)
    camera.position.copy(eye)
    camera.lookAt(center)
    orbit.update()
    return true
  }
  function advanceFrame(now) {
    if (!reframe) return
    const { start, duration, from, startEye, center, eye } = reframe
    const t = reduceMotion.matches ? 1 : clamp((now - start) / duration, 0, 1)
    const weight = t * t * (3 - 2 * t)
    orbit.target.lerpVectors(from, center, weight)
    camera.position.lerpVectors(startEye, eye, weight)
    dirty = true
    if (t === 1) reframe = null
  }
  function fit(automatic = false) {
    lastFit = performance.now()
    reframe = null
    dirty = true
    if (!base.visible && fitSurface(automatic)) return
    measuredView = false
    // Frame the first measured wall even if the phone has not moved yet.
    const b = bounds(walk)
    if (clouds.size) {
      const box = new T.Box3()
      for (const o of clouds.values()) box.union(o.geometry.boundingBox)
      for (const p of walk.points) box.expandByPoint(vector(p, ground))
      for (const wall of walk.walls) for (const p of wall) box.expandByPoint(vector(p, ground))
      b.x = (box.min.x + box.max.x) * 0.5
      b.z = (box.min.z + box.max.z) * 0.5
      b.size = Math.max(b.size, box.max.x - box.min.x, box.max.z - box.min.z)
    }
    const d = (b.size + (clouds.size ? 0.25 : 1)) * Math.max(1, 1.15 / camera.aspect)
    orbit.target.set(b.x, ground + 0.18, b.z)
    camera.position.set(b.x + d * 0.41, ground + d * 1.27, b.z + d * 1.01)
    camera.lookAt(orbit.target)
    orbit.update()
  }
  function updateCutaway() {
    const inside = mode === 'walk' || mode === 'follow'
    const uncut = fullHeight && layer !== 'layout' && mode === 'map'
    slice.constant = inside || uncut ? 1e5 : ground + (walk.tiles?.length ? 2.25 : 1.1)
  }
  function setMode(m, latency = false, preserve = false, coverage = null) {
    mode = m
    const inside = m === 'walk' || m === 'follow'
    orbit.enabled = !inside
    if (inside) {
      pendingFit = false
      reframe = null
    }
    motion = null
    packetAt = motionAt = performance.now()
    camera.fov = m === 'follow' ? 58 : 42
    camera.updateProjectionMatrix()
    heat.visible = m === 'wifi'
    dispose(heat)
    if (heat.visible) {
      const dots = new Map()
      for (const s of coverage ? [] : latency ? walk.latency : walk.samples) {
        const key = Math.round(s.x * 4) + ',' + Math.round(s.z * 4)
        if (!dots.has(key)) dots.set(key, { x: s.x, z: s.z, values: [] })
        dots.get(key).values.push(latency ? s.ms : Math.max(...Object.values(s.values)))
      }
      // One draw for centers and one for translucent footprints, even
      // when a long survey contains thousands of measured cells.
      const points = coverage || [...dots.values()]
      if (points.length) {
        const centers = new T.InstancedMesh(
          new T.SphereGeometry(0.155, 12, 8),
          new T.MeshBasicMaterial(),
          points.length,
        )
        const halos = new T.InstancedMesh(
          new T.CircleGeometry(0.37, 30).rotateX(-Math.PI / 2),
          new T.MeshBasicMaterial({ opacity: 0.24, transparent: true, depthWrite: false }),
          points.length,
        )
        const matrix = new T.Matrix4(), color = new T.Color()
        points.forEach((s, i) => {
          const v = s.values?.sort((a, b) => a - b)[Math.floor(s.values.length / 2)]
          color.set(s.color ?? (latency ? latencyColor(v) : heatColor(v)))
          centers.setMatrixAt(i, matrix.makeTranslation(s.x, ground + 0.24, s.z))
          halos.setMatrixAt(i, matrix.makeTranslation(s.x, ground + 0.135, s.z))
          centers.setColorAt(i, color)
          halos.setColorAt(i, color)
        })
        heat.add(centers, halos)
      }
    }
    updateCutaway()
    for (const [i, group] of [route, heat, walker].entries())
      group.traverse((o) => {
        if (!o.material) return
        o.material.depthTest = group === route || inside
        o.renderOrder = 10 + i
      })
    for (const o of walls) {
      o.scale.y = inside ? 2.6 : 0.84
      o.position.y = ground + o.scale.y * 0.5
    }
    walker.visible = !inside
    applyLayers()
    if (orbit.enabled) {
      if (!preserve) fit()
    } else {
      heading = pos.yaw
      pitch = -(pos.tilt ?? 0.08)
    }
  }
  function resize() {
    dirty = true
    if (!host.clientWidth || !host.clientHeight) return
    camera.aspect = host.clientWidth / Math.max(1, host.clientHeight)
    renderer.setSize(host.clientWidth, host.clientHeight, false)
    camera.updateProjectionMatrix()
    if (walk && orbit.enabled && !touched) fit()
  }
  new ResizeObserver(resize).observe(host)
  resize()
  canvas.addEventListener('pointerdown', (e) => {
    if (mode === 'walk') {
      look = [e.clientX, e.clientY]
      canvas.setPointerCapture(e.pointerId)
    }
  })
  canvas.addEventListener('pointermove', (e) => {
    if (!look) return
    interact()
    heading -= (e.clientX - look[0]) * 0.005
    pitch = clamp(pitch + (e.clientY - look[1]) * 0.005, -1.35, 1.35)
    look = [e.clientX, e.clientY]
  })
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'])
    canvas.addEventListener(type, () => (look = null))
  window.addEventListener('keydown', (e) => {
    if (!document.querySelector('dialog[open]')) keys.add(e.code)
  })
  window.addEventListener('keyup', (e) => keys.delete(e.code))
  window.addEventListener('blur', () => keys.clear())
  function move(dir, d) {
    const p = step(pos, dir, d, 0)
    if (!clearOfWalls(p, walk.walls)) return
    for (let x = -1; x <= 1; x++)
      for (let z = -1; z <= 1; z++)
        if (obstacles.has(Math.round(p.x * 10) + x + ',' + (Math.round(p.z * 10) + z))) return
    pos = { ...pos, x: p.x, z: p.z }
    free = true
  }
  let prev = performance.now()
  function render(now) {
    const dt = Math.min(0.06, (now - prev) / 1000)
    prev = now
    if (!walk || document.hidden || !host.clientWidth) return
    if (pendingFit && (clouds.size <= 1 || now - lastFit > 1000)) {
      pendingFit = false
      if (orbit.enabled && !touched) fit(true)
    }
    advanceFrame(now)
    const moving = orbit.enabled
      ? orbit.update()
      : mode === 'follow'
        ? !!motion
        : keys.size > 0 || playing
    // Brief gaps between measured poses should not resize the drawing
    // buffer twice per packet. Restore full detail once motion settles.
    if (moving) movingUntil = now + 180
    const quick = clouds.size > 0 && (moving || now < movingUntil)
    if (quick !== reduced) {
      reduced = quick
      for (const o of clouds.values()) detail(o.geometry, quick)
      for (const o of solid.children) detail(o.geometry, quick)
      const ratio = quick ? Math.min(1, fullRatio) : fullRatio
      if (renderer.getPixelRatio() !== ratio) renderer.setPixelRatio(ratio)
      dirty = true
    }
    if (afterDecode && !pending.size) {
      const ack = afterDecode
      afterDecode = null
      requestAnimationFrame(ack)
    }
    if (!dirty && !moving) return
    dirty = false
    if (mode === 'follow') {
      const pose = motion ? motion(now - motionAt) : pos
      if (pose === pos) motion = null
      camera.position.set(pose.x, pose.y, pose.z)
      camera.rotation.set(-pose.tilt, -pose.yaw, 0, 'YXZ')
    } else if (!orbit.enabled) {
      const down = (k) => (keys.has(k) ? 1 : 0)
      heading += dt * 1.7 * (down('ArrowRight') - down('ArrowLeft'))
      const fwd = down('KeyW') + down('ArrowUp') - down('KeyS') - down('ArrowDown'),
        side = down('KeyD') - down('KeyA')
      if ((fwd || side) && !playing) move(heading + Math.atan2(side, fwd), dt * 1.55)
      camera.position.set(pos.x, pos.y, pos.z)
      camera.rotation.set(pitch, -heading, 0, 'YXZ')
    }
    walker.position.set(pos.x, ground + 0.23, pos.z)
    walker.rotation.y = -heading
    visibleSurfaces()
    renderer.render(scene, camera)
    for (const l of labels) {
      if ((!base.visible && !showPath) || !orbit.enabled || (l.event && mode !== 'wifi')) {
        if (!l.el.hidden) l.el.hidden = true
        continue
      }
      const p = l.v.clone().project(camera)
      l.el.hidden = Math.abs(p.z) > 1
      l.el.style.left = (p.x + 1) * 50 + '%'
      l.el.style.top = (1 - p.y) * 50 + '%'
    }
  }
  renderer.setAnimationLoop(render)
  return {
    load,
    expectTiles(received, total) {
      expected = total
      incoming = Math.max(0, total - received)
    },
    afterBatch(ack) {
      afterDecode = ack
    },
    updateTiles(tiles) {
      walk.tiles = tiles
      updateCutaway()
      syncSurfaces(tiles, true)
      applyLayers()
    },
    layers(style, path, height = false) {
      const refit = layer !== style && (layer === 'layout' || style === 'layout')
      layer = style
      showPath = path
      fullHeight = height
      if (walk) {
        updateCutaway()
        applyLayers()
      }
      if (walk && refit && orbit.enabled) fit()
    },
    setMode,
    fit() {
      touched = false
      pendingFit = false
      fit()
    },
    mark(visible) {
      const next = visible && orbit.enabled
      if (next !== walker.visible) dirty = true
      walker.visible = next
    },
    setPos(p) {
      if (mode === 'follow') {
        const now = performance.now()
        const gap = now - packetAt
        packetAt = now
        if (steadyCamera(pos, p)) return
        const from = motion ? motion(now - motionAt) : pos
        motion = cameraMotion(from, p, gap)
        motionAt = now
      }
      if (
        !pos ||
        pos.x !== p.x ||
        pos.z !== p.z ||
        pos.y !== p.y ||
        pos.yaw !== p.yaw ||
        pos.tilt !== p.tilt ||
        (pos.seg ?? 0) !== (p.seg ?? 0)
      ) dirty = true
      pos = p
      heading = p.yaw ?? 0
      if (mode === 'walk') pitch = -(p.tilt ?? 0.08)
      free = false
    },
    key(k, on) {
      on ? keys.add(k) : keys.delete(k)
    },
    play(on) {
      invalidate()
      playing = on
    },
    get layoutVisible() {
      return base.visible || route.visible
    },
    get position() {
      return pos
    },
    get free() {
      return free
    },
  }
}
