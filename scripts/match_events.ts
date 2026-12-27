/** Ordered one-to-one assignment, maximizing recall then minimizing total timing error. */
export function matchEvents(predictions: number[], truth: number[], tolerance = 10) {
  const ordered = (times: number[]) => times.map((time, index) => ({ time, index }))
    .sort((a, b) => a.time - b.time)
  const actual = ordered(truth)
  type Match = { error: number; pairs: [number, number][] }
  const better = (a: Match, b: Match) => a.pairs.length === b.pairs.length
    ? a.error <= b.error ? a : b
    : a.pairs.length > b.pairs.length ? a : b
  let row: Match[] = Array(actual.length + 1).fill({ error: 0, pairs: [] })
  for (const prediction of ordered(predictions)) {
    const next = [row[0]]
    for (const [j, target] of actual.entries()) {
      const error = Math.abs(prediction.time - target.time)
      const skip = better(next[j], row[j + 1])
      next.push(error > tolerance ? skip : better(skip, {
        error: row[j].error + error,
        pairs: [...row[j].pairs, [prediction.index, target.index]]
      }))
    }
    row = next
  }
  return new Map(row[actual.length].pairs)
}
