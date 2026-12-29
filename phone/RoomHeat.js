import React from 'react'
import { Modal, Pressable, ScrollView, Text, View } from 'react-native'
import { layers, legends, roomHeat } from './heat'

export function RoomHeat({ map, layer, close }) {
  return (
    <Modal transparent animationType="slide" onRequestClose={() => close()}>
      <View style={{ flex: 1, backgroundColor: '#0b282680' }}>
        <Pressable accessibilityLabel="Dismiss" style={{ flex: 1 }} onPress={() => close()} />
        <View
          style={{
            backgroundColor: '#f7f9f6',
            maxHeight: '80%',
            padding: 20,
            paddingBottom: 34,
            borderTopLeftRadius: 24,
            borderTopRightRadius: 24,
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text style={{ fontSize: 21, fontWeight: '700', color: '#173833' }}>
              Rooms · {layers[layer]}
            </Text>
            <Pressable accessibilityRole="button" hitSlop={12} onPress={() => close()}>
              <Text style={{ color: '#006657', fontWeight: '600' }}>Done</Text>
            </Pressable>
          </View>
          <Text style={{ marginVertical: 12, color: '#42635b', lineHeight: 20 }}>
            {legends[layer]}
            {'. Tap a room to see its worst measured spot.'}
          </Text>
          <ScrollView>
            {roomHeat(map, layer).map((row, i) => (
              <Pressable
                key={i}
                accessibilityRole="button"
                disabled={!row.target}
                accessibilityState={{ disabled: !row.target }}
                onPress={() => close(row.target)}
                style={({ pressed }) => ({
                  paddingVertical: 14,
                  gap: 8,
                  borderTopWidth: 1,
                  borderColor: '#dbe5de',
                  backgroundColor: pressed ? '#e2efe8' : 'transparent',
                })}
              >
                <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
                  <Text style={{ flex: 1, fontWeight: '600', fontSize: 16, color: '#193d36' }}>
                    {row.name}
                  </Text>
                  <Text style={{ color: '#116857', fontWeight: '600', fontSize: 13 }}>{row.label}</Text>
                </View>
                <View
                  style={{
                    height: 7,
                    backgroundColor: '#dce5e1',
                    borderRadius: 5,
                    overflow: 'hidden',
                    flexDirection: 'row',
                  }}
                >
                  {row.counts.map((c) => (
                    <View key={c.label} style={{ flex: c.count, backgroundColor: c.color }} />
                  ))}
                </View>
                <Text style={{ color: '#47645d', fontSize: 13 }}>{row.detail}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      </View>
    </Modal>
  )
}
