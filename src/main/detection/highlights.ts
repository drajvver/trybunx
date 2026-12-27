import type { AudioWindow, DetectedEvent } from '../../shared/contracts'

/** Rank sustained reactions first, de-prioritizing likely replays and overlapping clips.
 * Keep the chronological event list intact and never discard a candidate here.
 */
export function rankHighlights(events: DetectedEvent[], windows: AudioWindow[],
  windowMs: number, clipSeconds: number, baselineTime: number | null): void {
  if (!windows.length) return
  const goals = events.filter(e => e.type === 'GOAL').map(e => e.event_time)
  const percentile = (samples: AudioWindow[], fraction: number) => {
    const sorted = samples.map(w => w.rmsDb).sort((a, b) => a - b)
    return sorted[Math.floor(sorted.length * fraction)]
  }
  const frames = (seconds: number) => Math.round(seconds * 1000 / windowMs)
  const ranked = events.filter(e => e.type === 'UNKNOWN_INTERESTING').map(event => {
    const i = frames(event.event_time)
    const reaction = percentile(windows.slice(i, i + Math.max(1, frames(3))), 0.5) ?? -140
    const background = percentile(windows.slice(Math.max(0, i - frames(60)), i), 0.8) ?? reaction
    // Limit the bonus for a sudden return from silence.
    const strength = reaction + 0.3 * Math.min(20, reaction - background)
    return { event, strength }
  }).sort((a, b) => b.strength - a.strength)

  const occupied = [...goals]
  const deferred = []
  let rank = 1
  for (const { event } of ranked) {
    if ((baselineTime !== null && event.event_time < baselineTime) ||
        occupied.some(t => Math.abs(t - event.event_time) < clipSeconds)) {
      deferred.push(event)
      continue
    }
    occupied.push(event.event_time)
    event.interest_rank = rank++
  }
  for (const event of deferred) event.interest_rank = rank++
}
