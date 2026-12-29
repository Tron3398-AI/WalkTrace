import { mapCapacity } from './capacity.js'
import React from 'react'
import { View, Text, StyleSheet } from 'react-native'
import Svg, { Circle, Path } from 'react-native-svg'
import { requireNativeView } from 'expo'
import { LiveMap } from './LiveMap'

function SweepCompass({ covered, yaw }) {
  return (
    <View pointerEvents="none" style={styles.compass}>
      <Svg width={72} height={72} viewBox="0 0 72 72">
        <Circle cx={36} cy={36} r={36} fill="#092421e8" />
        {covered.map((done, i) => {
          const angle = (i * Math.PI) / 18 - yaw
          return (
            <Circle
              key={i}
              r={2}
              cx={36 + Math.sin(angle) * 27}
              cy={36 - Math.cos(angle) * 27}
              fill={done ? '#4df0b2' : '#ffb947'}
            />
          )
        })}
        <Path d="M36 17 L24 48 L36 43 L48 48 Z" fill="white" />
      </Svg>
    </View>
  )
}
function PhotoGuide({detail}) {
  const aim=detail.aim
  const x=Math.max(-84,Math.min(84,(aim?.yaw||0)*2.7))
  const y=Math.max(-70,Math.min(70,-(aim?.pitch||0)*2))
  return <View pointerEvents="none" style={StyleSheet.absoluteFill}>
    <View style={{position:'absolute',top:10,right:10,borderRadius:14,padding:9,backgroundColor:'#092421ee'}}>
      <Text style={[styles.white,{fontSize:11,marginBottom:4}]}>Stop {detail.station} · {detail.index}/36</Text>
      {[0,1,2].map(r=><View key={r} style={{flexDirection:'row',gap:3,marginVertical:2}}>
        {detail.flags.slice(r*12,r*12+12).map((n,i)=><View key={i} style={{
          width:6,height:6,borderRadius:3,backgroundColor:n<0?'#ff7163':n===2?'#4df0b2':n===1?'#ffc35a':
            r*12+i===detail.index?'#fff':'#526e6c'}} />)}
      </View>)}
    </View>
    {aim && <View style={{position:'absolute',left:'50%',top:'50%',marginLeft:-26,marginTop:-26,
      width:52,height:52,borderRadius:26,borderWidth:3,borderColor:aim.aligned?'#4df0b2':'#ffc35a',
      backgroundColor:detail.busy?'#4df0b255':'#0002',transform:[{translateX:x},{translateY:y}]}}/>}
  </View>
}
let Mesh
export function ScanView({ map, marker }) {
  Mesh ??= requireNativeView('WalkTraceScanner')
  const d = map.draft
  return (
    <View style={styles.frame}>
      <Mesh active style={StyleSheet.absoluteFill} />
      <View style={styles.chip}>
        <View style={[styles.dot, { backgroundColor: map.depthReady ? '#4df0b2' : '#ffc575' }]} />
        <Text style={styles.white}>
          {map.depthReady ? 'LiDAR' : 'Waiting for depth'}
          {map.faces ? '   ·   ' + map.faces.toLocaleString() + ' faces' : ''}
        </Text>
      </View>
      {map.detail?.active && !d?.manual ? <PhotoGuide detail={map.detail}/> : d?.covered && <SweepCompass covered={d.covered} yaw={map.yaw} />}
      <View style={styles.center} pointerEvents="none">
        <View style={styles.focus}>
          <View style={styles.point} />
        </View>
        {d?.manual && <Text style={styles.range}>{map.aim ? map.aim.toFixed(2) + ' m' : 'No depth'}</Text>}
      </View>
      <View style={styles.inset} pointerEvents="none">
        <LiveMap
          doors={map.doors}
          path={map.path}
          rooms={map.rooms}
          marker={marker}
          yaw={map.yaw}
          small
          runs={d?.runs}
          draft={d?.manual ? d.corners : d?.edge}
        />
      </View>
      <View style={styles.readout}>
        <Text style={styles.white}>
          {d
            ? d.manual
              ? d.corners.length + ' corners'
              : d.percent + '% around'
            : map.rooms.length + ' rooms'}
        </Text>
        {map.detail && <Text style={styles.detail}>White · unseen{'\n'}Amber · one angle{'\n'}Green · multiple{'\n'}Red · weak</Text>}
        {!map.detail && <Text style={styles.detail}>
          {map.surfaces?.length || 0}/{map.capacity ?? mapCapacity} surfaces
        </Text>}
        <Text style={styles.detail}>
          {map.views.length}/{map.capacity ?? mapCapacity} views
        </Text>
      </View>
    </View>
  )
}
const styles = StyleSheet.create({
  frame: { flex: 1, borderRadius: 20, backgroundColor: '#102526', overflow: 'hidden' },
  chip: {
    position: 'absolute',
    top: 12,
    left: 12,
    borderRadius: 16,
    paddingVertical: 8,
    paddingHorizontal: 12,
    backgroundColor: '#092421ed',
    flexDirection: 'row',
    gap: 6,
    alignItems: 'center',
  },
  dot: { width: 8, height: 8, borderRadius: 5 },
  white: { color: '#fff', fontSize: 13, fontWeight: '700' },
  compass: { position: 'absolute', top: 10, right: 10 },
  center: { ...StyleSheet.absoluteFillObject, justifyContent: 'center', alignItems: 'center' },
  focus: {
    height: 34,
    width: 34,
    borderRadius: 18,
    borderWidth: 2,
    borderColor: '#fff',
    backgroundColor: '#0b242758',
    alignItems: 'center',
    justifyContent: 'center',
  },
  point: { width: 6, height: 6, borderRadius: 4, backgroundColor: '#fff' },
  range: {
    position: 'absolute',
    top: '50%',
    marginTop: 22,
    color: 'white',
    fontWeight: '600',
    padding: 4,
    backgroundColor: '#092421ce',
  },
  readout: {
    position: 'absolute',
    bottom: 12,
    left: 12,
    borderRadius: 12,
    backgroundColor: '#092421e0',
    padding: 10,
    gap: 2,
  },
  detail: { color: '#a8e8d6', fontSize: 12 },
  inset: {
    position: 'absolute',
    right: 12,
    bottom: 12,
    width: 124,
    height: 90,
    borderRadius: 16,
    overflow: 'hidden',
    borderColor: '#ffffffa0',
    borderWidth: 2,
  },
})
