import { displayPath, wallsFor } from './passages.js'
import { bandsForMap, tappedSpot } from './heat-drawing'
import React from 'react'
import { View, Text, Pressable, StyleSheet } from 'react-native'
import Svg, { G, Path, Circle, Text as Label } from 'react-native-svg'

export function LiveMap({
  path,
  rooms,
  draft = [],
  doors = [],
  runs,
  yaw = 0,
  views = [],
  names = [],
  marker = path.at(-1),
  cells = [],
  layer = '',
  selected,
  inspect,
  guess,
  zones = [],
  fix = false,
  heading = false,
  small = false,
}) {
  const layout = React.useRef(null)
  const last = marker
  const route = displayPath(path)
  const all = [...route, ...rooms.flat(), ...draft, ...views, ...cells, ...(marker ? [marker] : [])]
  let loX = 0,
    loZ = 0,
    hiX = 0,
    hiZ = 0
  for (const p of all) {
    loX = Math.min(loX, p.x)
    hiX = Math.max(hiX, p.x)
    loZ = Math.min(loZ, p.z)
    hiZ = Math.max(hiZ, p.z)
  }
  const scale = Math.min(34, 250 / (hiX - loX), 144 / (hiZ - loZ))
  const x = (p) => 160 + scale * (p.x - (loX + hiX) / 2),
    z = (p) => 100 + scale * (p.z - (loZ + hiZ) / 2)
  const line = (ps) => ps.map((p, i) => (i ? 'L' : 'M') + x(p) + ' ' + z(p)).join(' ')
  const walls = wallsFor(rooms, path, doors).map(line).join(' ')
  const trail = route
    .map((p, i) => (i && (p.seg ?? 0) === (route[i - 1].seg ?? 0) ? 'L' : 'M') + x(p) + ' ' + z(p))
    .join(' ')
  const unit = Math.ceil(15 / scale)
  const labels = []
  names.forEach((name, zone) => {
    const poly = rooms[zones.indexOf(zone)]
    const p = poly?.length
      ? {
          x: poly.reduce((sum, v) => sum + v.x, 0) / poly.length,
          z: poly.reduce((sum, v) => sum + v.z, 0) / poly.length,
        }
      : views.find((v) => v.zone === zone)
    if (!zone || !p) return
    const u = Math.max(46, Math.min(274, x(p)))
    const top = Math.max(14, z(p) - 14)
    const row = [top, top + 32, top - 16].find(
      (v) => v > 10 && v < 185 && labels.every((l) => Math.abs(l.u - u) > 88 || Math.abs(l.v - v) > 13),
    )
    if (row) labels.push({ name: name.length > 14 ? name.slice(0, 13) + '…' : name, u, v: row, zone })
  })
  let grid = ''
  for (let i = -22; i <= 22; i++) {
    const u = i * scale * unit
    grid += 'M' + (x(path[0]) + u) + ' 0v200M0 ' + (z(path[0]) + u) + 'h320'
  }
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: '#edf4ef',
        borderRadius: 20,
        overflow: 'hidden',
        minHeight: small ? 0 : 128,
      }}
    >
      <Svg width="100%" height="100%" viewBox="0 0 320 200">
        <Path d={grid} stroke="#d4e4db" strokeWidth={0.7} />
        {rooms.map((room, i) => (
          <G key={i}>
            <Path
              d={line(room) + ' Z'}
              fill={guess != null && zones[i] === guess ? '#b9d9ff' : '#cee9de'}
            />
            <Label
              x={room.reduce((s, p) => s + x(p), 0) / room.length}
              y={room.reduce((s, p) => s + z(p), 0) / room.length - 8}
              textAnchor="middle"
              fontSize={10}
              fill="#335f58"
            >
              {zones[i] ? '' : 'Room ' + (i + 1)}
            </Label>
          </G>
        ))}
        {!!walls && <Path d={walls} stroke="#548275" strokeWidth={2} fill="none" />}
        {draft.length > 1 && (
          <Path
            d={runs ? runs.map(line).join(' ') : line(draft)}
            stroke="#bd6830"
            fill="none"
            strokeWidth={2.5}
          />
        )}
        {draft.map((p, i) => (
          <Circle key={i} cx={x(p)} cy={z(p)} r={2} fill="#d87430" />
        ))}
        {path.length > 1 && (
          <Path d={trail} stroke="#00786c" strokeWidth={3.4} strokeLinejoin="round" fill="none" />
        )}
        <Circle cx={x(path[0])} cy={z(path[0])} r={4.5} fill="#18483f" />
        {!layer &&
          views.map((p, i) => (
            <Circle
              key={'spot' + i}
              cx={x(p)}
              cy={z(p)}
              r={4}
              stroke="white"
              strokeWidth={1.2}
              fill="#008779"
            />
          ))}
        {!!layer &&
          bandsForMap(cells, layer, x, z, scale).map((batch, i) => (
            <Path key={'heat' + i} d={batch.d} fill={batch.color} opacity={0.74} />
          ))}
        {labels.map(({ name, u, v, zone }) => (
          <Label
            key={'name' + zone}
            x={u}
            y={v}
            fontSize={10}
            fontWeight="600"
            textAnchor="middle"
            fill="#0a4b40"
          >
            {name}
          </Label>
        ))}
        {last && fix && (
          <Circle
            cx={x(last)}
            cy={z(last)}
            r={Math.min(34, Math.max(15, scale * 1.1))}
            fill="#216bea24"
            stroke="#3378dc"
            strokeDasharray="4 3"
          />
        )}
        {last && (
          <G
            transform={
              'translate(' + x(last) + ',' + z(last) + ') rotate(' + (yaw * 180) / Math.PI + ')'
            }
          >
            {heading && <Path d="M0 0 L-10 -19 L10 -19 Z" fill="#176dfb55" />}
            {fix ? (
              <Circle cx={0} cy={0} r={8} fill="#1372fb" stroke="white" strokeWidth={2} />
            ) : (
              <Path
                d="M0 -16 L-9 9 L0 6 L9 9 Z"
                fill="#1472eb"
                stroke="white"
                strokeWidth={2}
                strokeLinejoin="round"
              />
            )}
          </G>
        )}
        {!!layer && selected && (
          <Circle
            cx={x(selected)}
            cy={z(selected)}
            r={Math.max(8, scale * 0.4)}
            fill="none"
            stroke="#152b39"
            strokeWidth={2}
          />
        )}
      </Svg>
      {!!layer && !!inspect && (
        <Pressable
          style={StyleSheet.absoluteFill}
          accessible={false}
          onLayout={(event) => {
            layout.current = event.nativeEvent.layout
          }}
          onPress={(event) => {
            const spot = tappedSpot(cells, layout.current, event.nativeEvent, x, z, scale)
            if (spot) inspect(spot)
          }}
        />
      )}
      {!small && (
        <Text style={{ position: 'absolute', bottom: 7, left: 12, fontSize: 11, color: '#56716b' }}>
          {unit} m grid
        </Text>
      )}
    </View>
  )
}
