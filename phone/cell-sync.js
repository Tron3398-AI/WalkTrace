// An acknowledged heatmap is immutable. A live observation replaces just
// one cell or appends a new one. A room edit can change the entire grouping.
export function cellSync() {
  let previous, base
  return {
    encode(context) {
      const cells = context?.cells
      if (!cells) return context
      const full = { ...context, cellSync: 1 }
      if (!previous || cells.length < previous.length) return full
      let start = 0
      if (cells === previous) start = cells.length
      else while (start < previous.length && cells[start] === previous[start]) start++
      let end = cells.length
      while (end > start && cells[end - 1] === previous[end - 1]) end--
      if (end - start >= cells.length) return full
      return { ...full, cells: cells.slice(start, end), patch: { base, start } }
    },
    // Only use a delta after the hub acknowledges support and this exact
    // snapshot. On any failure send a full replacement on the next pulse.
    received(context, ack) {
      previous = ack?.cellSync === 1 ? context?.cells : undefined
      base = ack?.at
    },
  }
}
