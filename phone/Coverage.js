import React from 'react'
import { Text, View } from 'react-native'
import { viewCoverage } from './scan-coverage'

const bands = ['High', 'Mid', 'Low']
const label = { color: '#3c645e', fontSize: 11, lineHeight: 13 }
export function Coverage({ map }) {
  const { fractions, active, row, depth } = viewCoverage(map)
  const selected = fractions[active]?.[row]
  const status = !depth ? 'Nearby views'
    : !map.nativePose || active < 0 ? 'Waiting for tracking'
    : !selected ? 'No surface yet'
    : selected < 0.5 ? 'Sparse depth'
    : 'Surface recorded'
  return (
    <View accessible accessibilityLabel={bands[row] + ' · ' + status}
      style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
      <View style={{ width: 102 }}>
        <Text style={{ ...label, fontWeight: '600' }}>{status}</Text>
        <Text style={label}>High · Mid · Low</Text>
      </View>
      {fractions.map((column, i) => (
        <View key={i} style={{ flex: 1, gap: 2 }}>
          {column.map((value, k) => {
            const here = i === active && (!depth || (map.nativePose && k === row))
            return (
              <View key={k} style={{
                height: 10,
                borderRadius: 4,
                borderWidth: 2,
                borderColor: here ? '#1558cf' : 'transparent',
                backgroundColor: !value ? '#dbe6e1' : value < 0.5 ? '#e4a32c' : '#008676',
              }} />
            )
          })}
        </View>
      ))}
    </View>
  )
}
