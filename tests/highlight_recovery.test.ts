import { rankHighlights } from '../src/main/detection/highlights'
import { describe, expect, it } from 'vitest'
import { matchEvents } from '../scripts/match_events'
import { assembleEvents } from '../src/main/pipeline/analyze'
import { AnalysisLogger } from '../src/main/pipeline/logger'
import { detectScoreChanges } from '../src/main/detection/score_state'
import { analyzePcm } from '../src/main/media/audio'
import { DEFAULT_CONFIG as cfg } from '../src/shared/config'
import { ScoreChange } from '../src/shared/contracts'

const score = (home: number) => ({ home, away: 0 })
const change = (home: number, changeTime: number): ScoreChange => ({
  from: score(home - 1), to: score(home), changeTime, confirmedAt: changeTime + 2,
  validation: 'valid', refined: false
})
const ctx = {
  cfg, logger: new AnalysisLogger(), ocrSamples: [], audioWindows: [], duration: 200,
  audioEvents: [{ timestamp: 5, deltaDb: 12 }]
}

describe('highlight recovery', () => {
  it('keeps audio-only events and close goals independently, even without clip export', () => {
    const events = assembleEvents([change(1, 22), change(2, 28)], ctx)
    expect(events.map(e => [e.type, e.event_time])).toEqual([
      ['UNKNOWN_INTERESTING', 5], ['GOAL', 18], ['GOAL', 24]
    ])
    expect(assembleEvents([], ctx)).toEqual([events[0]])
  })

  it('does not chain unrelated spikes through a long series of short gaps', () => {
    const audioEvents = [5, 12, 19, 26].map(timestamp => ({ timestamp, deltaDb: timestamp }))
    expect(assembleEvents([], { ...ctx, audioEvents }).map(e => e.event_time)).toEqual([12, 26])
  })

  it('searches missing-score intervals and attaches the reaction only once', () => {
    const events = assembleEvents([change(1, 90), change(2, 97)], {
      ...ctx, ocrSamples: [{ timestamp: 10, ok: true, confidence: 1, score: score(0) }],
      audioEvents: [{ timestamp: 21, deltaDb: 13 }],
      audioWindows: [{ timestamp: 21, rms: 0.1, rmsDb: -20, baselineDb: -33, deltaDb: 13 }]
    })
    expect(events.map(e => e.event_time)).toEqual([21, 93])
    expect(events[0].detected_from_score_change).toBe(90)
    expect(events[1].signals.audio_spike).toBe(false)
  })

  it('cached copies cannot confirm a score and suspicious jumps cannot poison later reads', () => {
    const samples = [1,1,1,3,3,3,1,1,1].map((home, timestamp) => ({
      timestamp, score: score(home), confidence: 1, ok: true, reused: timestamp === 1 || timestamp === 2
    }))
    const result = detectScoreChanges(samples, cfg.ocr, { initialBaseline: score(0) })
    expect(result.changes.map(c => [c.validation, c.changeTime])).toEqual([['suspicious', 3], ['valid', 6]])
  })

  it('measures dBFS and ignores sub-floor noise and a single click', () => {
    const pcm = new Int16Array(16000 * 12)
    pcm.fill(1, 16000 * 4)
    pcm[16000 * 8] = 32767
    const { windows, events } = analyzePcm(pcm, cfg.audio)
    expect(windows[25].rmsDb).toBeCloseTo(-90.31, 2)
    expect(events).toHaveLength(0)
  })

  it('matches nearby truth labels once each and chooses the smallest error', () => {
    expect([...matchEvents([15, 11, 19], [10, 20])]).toEqual([[1, 0], [2, 1]])
    expect([...matchEvents([11, 16], [10, 20])]).toEqual([[0, 0], [1, 1]])
  })
})

it('prioritizes sustained standalone reactions over overlapping goal footage', () => {
  const events = assembleEvents([change(1, 84)], {
    ...ctx, audioEvents: [20, 45, 68].map(timestamp => ({ timestamp, deltaDb: 10 }))
  })
  const windows = Array.from({ length: 100 }, (_, timestamp) => ({
    timestamp, rms: 0, rmsDb: timestamp >= 68 ? -5 : timestamp >= 45 ? -10 : -25,
    baselineDb: -30, deltaDb: 10
  }))
  rankHighlights(events, windows, 1000, 20, null)
  expect(events.map(e => e.interest_rank)).toEqual([2, 1, 3, undefined])
})
