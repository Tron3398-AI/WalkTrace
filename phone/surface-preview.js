// The overlay belongs to one specific capture, not a slot or a room.
// It cannot enter a saved walk, a repair upload or a Track me reference.
const previews = new WeakMap()
export function rememberPreview(surface, overlay) {
  if (
    (typeof overlay?.delta === 'string' && overlay.delta.length <= 32000) ||
    (typeof overlay?.surface === 'string' && overlay.surface.length <= 200000)
  )
    previews.set(surface, overlay)
}
export function surfacePreview(surface) {
  return previews.get(surface)
}
