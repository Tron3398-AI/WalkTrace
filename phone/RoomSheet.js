import React, { useState } from 'react'
import { KeyboardAvoidingView, Modal, Pressable, Text, TextInput, View } from 'react-native'

export function RoomSheet({ suggested, rename, select, cancel, Button, styles }) {
  const [name, setName] = useState(suggested)
  return (
    <Modal transparent animationType="slide" onRequestClose={cancel}>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1, backgroundColor: '#0b282680' }}>
        <Pressable style={{ flex: 1 }} onPress={cancel} accessibilityLabel="Dismiss" />
        <View
          style={{
            padding: 22,
            paddingBottom: 38,
            borderTopLeftRadius: 26,
            borderTopRightRadius: 26,
            gap: 14,
            backgroundColor: '#f7f9f6',
          }}
        >
          <View style={styles.row}>
            <Text style={styles.logo}>{rename ? 'Room details' : 'Create room'}</Text>
            <Pressable onPress={cancel} hitSlop={12}>
              <Text style={styles.badge}>Cancel</Text>
            </Pressable>
          </View>
          <TextInput
            accessibilityLabel="Room name"
            placeholder="Room name"
            selectTextOnFocus
            maxLength={32}
            value={name}
            onChangeText={setName}
            style={[styles.input, { backgroundColor: 'white' }]}
          />
          {rename ? (
            <Button title="Save name" onPress={() => select(name, 'rename')} />
          ) : (
            <>
              <Text style={styles.copy}>
                Stand near the middle and turn slowly. Look at all four walls. The outline closes when enough
                of the room is visible.
              </Text>
              <Button title="Scan walls automatically" onPress={() => select(name, 'sweep')} />
              <Text style={styles.copy}>
                For an open space or an irregular room, mark the corners in order. You can also walk to each
                corner and use your position.
              </Text>
              <Button light title="Place corners myself" onPress={() => select(name, 'manual')} />
            </>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  )
}
