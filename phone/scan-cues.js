// The phone and dashboard share one short instruction. A capture can
// contribute depth even when a blank wall supplied no visual landmarks.
export const surfaceCues = {
  start: 'Hold still facing a nearby wall.',
  landmark: 'Pause at a doorway or shelf for a Track me view.',
  sparse: 'Sparse depth here. Hold still, then try a closer angle.',
  middle: 'Hold the phone level to capture the middle of the wall.',
  upper: 'Tilt up slowly to fill in the upper walls.',
  lower: 'Tilt down toward the floor and furniture.',
  side: 'Turn slowly to the side for another surface.',
  varied: 'Keep this pace. Pause at doors and turns.',
}
