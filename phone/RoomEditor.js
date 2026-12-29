import React, { useState } from 'react'
import { KeyboardAvoidingView, Modal, Pressable, ScrollView, Text, TextInput, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import Svg, { Circle, Polygon } from 'react-native-svg'
import { editRoom } from './edits'
import { saveMap } from './storage'

export function RoomEditor({ map, close, saved, styles, Button }) {
  const choices = map.names.map((_, i) => i).filter((i) => i || map.views.some((v) => v.zone === 0))
  const first = choices.find(Boolean) ?? 0
  const [zone, setZone] = useState(first),
    [name, setName] = useState(first ? map.names[first] : '')
  const [point, setPoint] = useState(0),
    [error, setError] = useState('')
  const outline = (i) => map.rooms[map.zones.indexOf(i)] || []
  const [poly, setPoly] = useState(outline(first))
  function select(i) {
    setPoint(0)
    setZone(i)
    setName(i ? map.names[i] : '')
    setPoly(outline(i))
    setError('')
  }
  function move(dx, dz) {
    setPoly((old) => old.map((p, i) => (i === point ? { x: p.x + dx, z: p.z + dz } : p)))
  }
  function save() {
    let edited
    try {
      edited = editRoom(map, zone, name, poly)
    } catch (e) {
      setError(e.message)
      return
    }
    try {
      saved(saveMap({ ...edited, step: map.stride, start: Date.now() }))
    } catch {
      setError('Could not save a copy. Check iPhone storage.')
    }
  }
  const xs = poly.map((p) => p.x),
    zs = poly.map((p) => p.z)
  const width = Math.max(...xs) - Math.min(...xs),
    height = Math.max(...zs) - Math.min(...zs)
  const scale = Math.min(260 / width, 152 / height)
  const x = (p) => 160 + (p.x - Math.min(...xs) - width / 2) * scale
  const z = (p) => 96 + (p.z - Math.min(...zs) - height / 2) * scale
  return (
    <Modal animationType="slide" onRequestClose={close}>
      <SafeAreaView style={styles.page}>
        <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
          <ScrollView contentContainerStyle={styles.stack} keyboardShouldPersistTaps="handled">
            <View style={styles.row}>
              <Text style={styles.logo}>Edit room</Text>
              <Button light title="Cancel" onPress={close} />
            </View>
            <Text style={styles.copy}>
              Choose one area. Saving creates a new map and keeps the original.
            </Text>
            <ScrollView horizontal contentContainerStyle={{ gap: 8 }}>
              {choices.map((i) => (
                <Button
                  key={i}
                  light={i !== zone}
                  title={i ? map.names[i] : 'Unlabeled views'}
                  onPress={() => select(i)}
                />
              ))}
            </ScrollView>
            <TextInput
              accessibilityLabel="Room name"
              placeholder="Room name"
              maxLength={32}
              value={name}
              onChangeText={setName}
              style={[styles.input, { backgroundColor: 'white' }]}
            />
            {!zone && <Text style={styles.copy}>This name applies to all remaining unlabeled views.</Text>}
            {!!poly.length && (
              <>
                <View style={styles.card}>
                  <Svg width="100%" height={192} viewBox="0 0 320 192">
                    <Polygon
                      points={poly.map((p) => x(p) + ',' + z(p)).join(' ')}
                      stroke="#226955"
                      strokeWidth={2}
                      fill="#d9efe6"
                    />
                    {poly.map((p, i) => (
                      <Circle
                        key={i}
                        cx={x(p)}
                        cy={z(p)}
                        r={i === point ? 10 : 7}
                        fill={i === point ? '#1472eb' : '#26725b'}
                        stroke="white"
                        strokeWidth={2}
                        onPress={() => setPoint(i)}
                      />
                    ))}
                  </Svg>
                  <Button
                    light
                    title={'Next corner  ·  ' + (point + 1) + ' / ' + poly.length}
                    onPress={() => setPoint((point + 1) % poly.length)}
                  />
                  <Text style={styles.copy}>Move the blue corner by 10 cm per tap.</Text>
                  <View style={styles.actions}>
                    {[
                      ['←', -0.1, 0],
                      ['↑', 0, -0.1],
                      ['↓', 0, 0.1],
                      ['→', 0.1, 0],
                    ].map(([title, a, b]) => (
                      <View style={{ flex: 1 }} key={title}>
                        <Button light title={title} onPress={() => move(a, b)} />
                      </View>
                    ))}
                  </View>
                  <Pressable onPress={() => select(zone)}>
                    <Text style={styles.badge}>Reset room</Text>
                  </Pressable>
                </View>
              </>
            )}
            {!!error && <Text style={styles.error}>{error}</Text>}
            <Button title="Save a copy" onPress={save} />
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  )
}
