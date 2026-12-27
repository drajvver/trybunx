import { open } from 'fs/promises'
import { AudioEvent, AudioWindow } from '../../shared/contracts'
import { AppConfig } from '../../shared/config'
import { resolveBinary, runProcess } from './process'

/**
 * Extract mono 16 kHz PCM analysis audio to a WAV file.
 * Does not need broadcast quality; see PRD section 15.
 */
export async function extractAnalysisAudio(
  inputPath: string,
  outputWavPath: string,
  sampleRate: number,
  signal?: AbortSignal
): Promise<string> {
  await runProcess(
    resolveBinary('ffmpeg'),
    [
      '-hide_banner',
      '-loglevel', 'error',
      '-nostdin',
      '-i', inputPath,
      '-vn',
      '-ac', '1',
      '-ar', String(sampleRate),
      '-c:a', 'pcm_s16le',
      '-y', outputWavPath
    ],
    { signal, timeoutSeconds: 24 * 3600 }
  )
  return outputWavPath
}

const DB_FLOOR = 1e-7 // ~ -140 dBFS guard

function rmsDb(samples: Int16Array | Float64Array, from: number, to: number): number {
  let sum = 0
  for (let i = from; i < to; i++) sum += samples[i] * samples[i]
  const rms = Math.sqrt(sum / Math.max(1, to - from)) / 32768
  return 20 * Math.log10(Math.max(rms, DB_FLOOR))
}

export interface AudioAnalysis {
  windows: AudioWindow[]
  timingWindows: AudioWindow[]
  events: AudioEvent[]
}

/**
 * Analyze 16-bit mono PCM data in RMS windows with a rolling baseline.
 * Pure function over the PCM buffer so it can be unit-tested directly.
 */
export function analyzePcm(
  pcm: Int16Array,
  cfg: AppConfig['audio'],
  signal?: AbortSignal
): AudioAnalysis {
  const windowSamples = Math.max(1, Math.round((cfg.sample_rate * cfg.rms_window_ms) / 1000))
  const totalWindows = Math.floor(pcm.length / windowSamples)
  const baselineWindows = Math.max(1, Math.round((cfg.baseline_seconds * 1000) / cfg.rms_window_ms))
  const cooldownWindows = Math.max(0, Math.round((cfg.spike_cooldown_seconds * 1000) / cfg.rms_window_ms))

  const windows: AudioWindow[] = []
  const events: AudioEvent[] = []
  let lastSpikeWindow = -Infinity

  for (let w = 0; w < totalWindows; w++) {
    if (signal?.aborted) throw new Error('cancelled')
    if (w % 500 === 0 && signal) signal.throwIfAborted()

    const from = w * windowSamples
    const to = from + windowSamples
    const db = rmsDb(pcm, from, to)
    const timestamp = (from / cfg.sample_rate)

    const baselineFrom = Math.max(0, w - baselineWindows)
    // A rolling median resists short peaks. Keep silence from making
    // the first audible sample look like a huge crowd reaction.
    const history = windows.slice(baselineFrom, w).map(v => v.rmsDb).sort((a,b) => a-b)
    const baselineDb = Math.max(cfg.silence_floor_db, history[Math.floor(history.length / 2)] ?? db)
    const deltaDb = db - baselineDb
    windows.push({ timestamp, rms: Math.pow(10, db / 20), rmsDb: db, baselineDb, deltaDb })

  }

  // Use the recording's loud passages as a second reference. Commentary
  // resuming after dead air should not qualify on relative gain alone.
  const levels = windows.map(v => v.rmsDb).sort((a,b) => a-b)
  const loud = levels[Math.floor(levels.length * 0.95)] ?? cfg.silence_floor_db
  const typical = levels[Math.floor(levels.length * 0.5)] ?? cfg.silence_floor_db
  // Require sustained energy around the onset, ignoring isolated clicks.
  const span = Math.max(1, Math.ceil(600 / cfg.rms_window_ms))
  const required = Math.max(1, Math.ceil(400 / cfg.rms_window_ms))
  for (let w = Math.max(2, Math.ceil(baselineWindows / 5)); w < windows.length; w++) {
    const { timestamp, deltaDb, rmsDb } = windows[w]
    if (w - lastSpikeWindow <= cooldownWindows || deltaDb < cfg.spike_threshold_db ||
        rmsDb < cfg.silence_floor_db) continue
    const sustained = windows.slice(w, w + span).filter(v =>
      v.rmsDb >= cfg.silence_floor_db && v.deltaDb >= cfg.spike_threshold_db * 0.75)
    if (sustained.length < required) continue
    const energy = windows.slice(w, w + span).reduce((sum, v) => sum + v.rms, 0) / span
    if (20 * Math.log10(energy) < loud - 1) continue
    lastSpikeWindow = w
    events.push({ type: 'audio_spike', timestamp, deltaDb, rmsDb })
  }
  // Smooth the timing signal independently of the stricter highlight gate.
  // The median over a second rejects pops even in an otherwise quiet mix.
  const length = Math.max(1, Math.round(1000 / cfg.rms_window_ms))
  const timingWindows = windows.map((v, i) => {
    const group = windows.slice(i, i + length).sort((a,b) => a.rmsDb - b.rmsDb)
    const median = group[Math.floor((group.length - 1) / 2)]
    const baselineDb = Math.max(cfg.silence_floor_db, Math.min(typical, v.baselineDb))
    return { ...median, timestamp: v.timestamp, baselineDb, deltaDb: median.rmsDb - baselineDb }
  })
  return { windows, events, timingWindows }
}

/** Parse a RIFF/WAVE file and return the 16-bit PCM samples. */
export async function readWavPcm(wavPath: string, signal?: AbortSignal): Promise<Int16Array> {
  signal?.throwIfAborted()
  const fh = await open(wavPath, 'r')
  try {
    const header = Buffer.alloc(12)
    await fh.read(header, 0, 12, 0)
    if (header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'WAVE') {
      throw new Error(`Not a WAV file: ${wavPath}`)
    }

    // Walk chunks to find fmt and data.
    let offset = 12
    let dataOffset = -1
    let dataLength = 0
    while (offset + 8 <= (await fh.stat()).size) {
      const chunkHeader = Buffer.alloc(8)
      await fh.read(chunkHeader, 0, 8, offset)
      const id = chunkHeader.toString('ascii', 0, 4)
      const size = chunkHeader.readUInt32LE(4)
      if (id === 'data') {
        dataOffset = offset + 8
        dataLength = size
        break
      }
      offset += 8 + size + (size % 2)
    }
    if (dataOffset < 0) throw new Error(`WAV file has no data chunk: ${wavPath}`)

    const buffer = Buffer.alloc(dataLength)
    await fh.read(buffer, 0, dataLength, dataOffset)
    const pcm = new Int16Array(buffer.length / 2)
    for (let i = 0; i < pcm.length; i++) pcm[i] = buffer.readInt16LE(i * 2)
    return pcm
  } finally {
    await fh.close()
  }
}
