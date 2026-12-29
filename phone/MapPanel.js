import React, { useState } from 'react'
import { View, Pressable, Text } from 'react-native'
import { RoomHeat } from './RoomHeat'
import { Coverage } from './Coverage'
import { LiveMap } from './LiveMap'
import { ScanView } from './ScanView'
import { liveLens } from './places'
import { Model } from './Model'
import { spotKey, cellValue, describeCell, inspectHeat, layers, legends, missing } from './heat'
export function MapPanel({ map, walking = false, mode, onMode, compact = false }) {
  const [layer, setLayer] = useState('ms')
  const [comparing, compare] = useState(false)
  const [selection, select] = useState(null)
  const { path, rooms, views, names, zones, scan, fix, lookup, cells = [] } = map
  const marker =
    walking && !map.lost && (lookup || map.active)
      ? lookup
        ? fix
        : { ...(map.nativePose || path.at(-1)), yaw: map.yaw }
      : null
  const showHeat = mode === 'Wi-Fi' && !scan
  const heat = showHeat && inspectHeat(cells, layer, selection)
  const scanning = walking && map.native && !lookup
  const options = compact ? ['Map', 'Wi-Fi'] : [...(scanning ? ['Scan'] : []), '3D', 'Map', 'Wi-Fi']
  const controls = (choices, selected, set) => (
    <View style={{ flexDirection: 'row', padding: 3, borderRadius: 12, backgroundColor: '#e1ece6' }}>
      {choices.map((t) => (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: selected === t }}
          onPress={() => set(t)}
          key={t}
          style={{
            flex: 1,
            backgroundColor: selected === t ? 'white' : 'transparent',
            borderRadius: 9,
            paddingVertical: 8,
            alignItems: 'center',
          }}
        >
          <Text
            numberOfLines={1}
            style={{ fontWeight: '600', fontSize: 13, color: selected === t ? '#006657' : '#4a655f' }}
          >
            {layers[t] || t}
          </Text>
        </Pressable>
      ))}
    </View>
  )
  return (
    <View style={{ flex: 1, gap: 5 }}>
      {!scan && controls(options, mode, onMode)}
      {walking && !lookup && !scan && mode === '3D' && <Coverage map={map} />}
      {showHeat &&
        controls(
          Object.keys(layers).filter(
            (t) => t !== 'quality' || cells.some((c) => c.quality != null) || layer === t,
          ),
          layer,
          (next) => {
            select(null)
            setLayer(next)
          },
        )}
      {scanning && mode === 'Scan' ? (
        <ScanView map={map} marker={marker} />
      ) : mode === '3D' && !scan ? (
        <Model
          data={map}
          marker={marker && { ...marker, ...liveLens(map, lookup, fix) }}
          still={!walking}
        />
      ) : (
        <LiveMap
          doors={map.doors}
          path={path}
          rooms={rooms}
          views={views}
          names={names}
          zones={zones}
          marker={marker}
          fix={!!fix}
          guess={fix ? null : map.guess}
          draft={scan?.points || (map.draft?.manual ? map.draft.corners : map.draft?.edge)}
          yaw={fix?.yaw ?? map.yaw}
          runs={map.draft?.runs}
          heading={Number.isFinite(fix?.rotation)}
          cells={heat ? heat.values : []}
          selected={heat?.point}
          inspect={(p) => select(spotKey(p))}
          layer={showHeat ? layer : ''}
        />
      )}
      {showHeat && (
        <View style={{ gap: 4 }}>
          {comparing && (
            <RoomHeat
              map={map}
              layer={layer}
              close={(target) => {
                compare(false)
                if (target) select(target)
              }}
            />
          )}
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Text style={{ flex: 1, fontSize: 12, color: '#37594e' }} numberOfLines={3}>
              {heat.point
                ? describeCell(heat.point, layer, map)
                : heat.values.length
                  ? legends[layer]
                  : missing[layer] || 'Waiting for measured samples…'}
            </Text>
            {!!rooms.length && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Compare rooms"
                hitSlop={6}
                onPress={() => compare(true)}
                style={{
                  paddingVertical: 8,
                  paddingHorizontal: 12,
                  borderRadius: 10,
                  backgroundColor: '#e1ece6',
                }}
              >
                <Text style={{ color: '#006657', fontWeight: '600', fontSize: 13 }}>Rooms</Text>
              </Pressable>
            )}
          </View>
          {heat.best && (
            <View style={{ flexDirection: 'row', gap: 6 }}>
              {(heat.varies ? ['worst', 'best'] : ['best']).map((kind) => (
                <Pressable
                  key={kind}
                  accessibilityRole="button"
                  onPress={() => select(kind)}
                  style={{
                    flex: 1,
                    alignItems: 'center',
                    paddingVertical: 9,
                    borderRadius: 10,
                    backgroundColor: selection === kind ? '#c7e8de' : '#e1ece6',
                  }}
                >
                  <Text style={{ fontWeight: '600', color: '#204b40', fontSize: 12 }}>
                    {!heat.varies ? 'All spots' : kind === 'best' ? 'Best' : 'Worst'} ·{' '}
                    {cellValue(layer, heat[kind][layer])}
                  </Text>
                </Pressable>
              ))}
              {heat.point ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => select(null)}
                  style={{ padding: 8 }}
                >
                  <Text style={{ fontSize: 12, color: '#204b40' }}>Clear</Text>
                </Pressable>
              ) : (
                <Text style={{ padding: 8, fontSize: 12, color: '#204b40' }}>Tap a spot</Text>
              )}
            </View>
          )}
        </View>
      )}
    </View>
  )
}
