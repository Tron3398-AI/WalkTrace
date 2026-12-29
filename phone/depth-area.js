// A visual landmark may have been taken while LiDAR was starting up.
// Keep the same local radius used to rule out competing image matches.
// A depth view across a room boundary cannot upgrade this landmark.
export const localRadius = 1.7
export function hasNearbyDepth(views, ref) {
  return !!ref && (!!ref.depth || views.some((v) =>
    v.depth && v.zone === ref.zone && Math.hypot(v.x - ref.x, v.z - ref.z) <= localRadius,
  ))
}
