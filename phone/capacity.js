// Keep each encrypted request within the existing /view budget. Older
// companions and hubs only support a single batch per map.
export const referenceBatch = 96
export const mapCapacity = 144
export const repairBatch = 4

export function capacityHint(views, surfaces, capacity = mapCapacity) {
  const full = views >= capacity
  if (surfaces == null) return full ? 'Map full. Save to start tracking.' : ''
  if (surfaces >= capacity)
    return full
      ? '3D and views full. Save this walk.'
      : '3D full. Keep walking to record views and Wi-Fi.'
  return full ? 'Views full. Keep scanning for 3D and Wi-Fi.' : ''
}
