import React, { useEffect, useRef } from 'react'
import { WebView } from 'react-native-webview'
import html from './model.generated'
import { modelStream } from './model-stream'
const source = { html }
export function Model({ data, marker, still = false }) {
  const ref = useRef(null),
    stream = useRef(null)
  stream.current ??= modelStream((model, packet) =>
    ref.current?.injectJavaScript(
      'window.receive(Object.assign(' + model + ',' + JSON.stringify(packet) + ')); true;',
    ),
  )
  useEffect(() => {
    stream.current.update(data, marker, still)
  }, [data, marker, still])
  return (
    <WebView
      ref={ref}
      source={source}
      style={{ flex: 1, backgroundColor: '#e8f1eb' }}
      incognito
      scrollEnabled={false}
      originWhitelist={['*']}
      onShouldStartLoadWithRequest={(r) => r.url === 'about:blank' || r.url.startsWith('data:text/html')}
      onMessage={(e) => stream.current.message(e.nativeEvent.data)}
      onContentProcessDidTerminate={() => {
        stream.current.suspend()
        ref.current?.reload()
      }}
    />
  )
}
