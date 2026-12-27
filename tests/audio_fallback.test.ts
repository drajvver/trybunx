import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { runAnalysis } from '../src/main/pipeline/analyze'
import { resolveConfig } from '../src/shared/config'
import { resolveBinary } from '../src/main/media/process'

it('exports an audio-only moment without a manual ROI or a functioning OCR worker', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trybunx-audio-'))
  try {
    const inputPath = join(dir, 'match.mkv')
    execFileSync(resolveBinary('ffmpeg'), [
      '-v', 'error', '-f', 'lavfi', '-i', 'color=size=320x180:rate=10:duration=14',
      '-f', 'lavfi', '-i', 'sine=frequency=250:duration=14:sample_rate=16000',
      '-af', "volume='if(between(t,5,6),4,0.2)':eval=frame", '-c:a', 'pcm_s16le', inputPath
    ])
    const result = await runAnalysis({
      inputPath, outputRoot: dir, pythonPath: process.execPath, workerScriptPath: join(dir, 'missing.js'),
      config: resolveConfig({ vertical: { enabled: false }, clips: { create_clips_for_unknown: true } })
    })
    expect(result.analysis.degraded).toContain('scoreboard_unavailable')
    expect(result.events).toHaveLength(1)
    expect(result.events[0].type).toBe('UNKNOWN_INTERESTING')
    expect(result.events[0].event_time).toBeCloseTo(5, 0)
    expect((await stat(result.events[0].clip!.path)).size).toBeGreaterThan(0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}, 30000)
