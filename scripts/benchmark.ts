/**
 * Benchmark runner (PRD section 32 Milestone 5 / section 34).
 *
 * Measures goal recall, precision, duplicate rate, timestamp error and clip
 * coverage against a manually annotated dataset:
 *
 *   dataset/
 *     match1.mp4
 *     match1.truth.json   { "events": [{ "type": "GOAL", "timestamp": 4034.5 }] }
 *     match2.mp4 ...
 *
 * Usage: npm run benchmark -- --dir dataset [--roi "x,y,w,h"]
 *        (or place a per-video "roi" field into each truth.json)
 */
import { parseArgs } from 'util'
import { readdirSync, readFileSync, existsSync, mkdirSync } from 'fs'
import { join, resolve } from 'path'
import { runAnalysis } from '../src/main/pipeline/analyze'
import { buildConfig } from '../src/main/config/loader'
import { matchEvents } from './match_events'
import type { Roi } from '../src/shared/contracts'

interface Truth {
  events: Array<{ type: string; timestamp: number; roi?: Roi }>
  roi?: Roi
}

interface VideoReport {
  video: string
  truthCount: number
  detectedCount: number
  truePositives: number
  duplicates: number
  timestampErrors: number[]
  clipCovered: number
  correctDetections: number
  verticalOk: number
  interestingMoments: number[]
  missedGoals: number[]
  matchedGoals: Array<{ expected: number; detected: number; clip?: string }>
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      dir: { type: 'string' },
      'no-vertical': { type: 'boolean' },
      roi: { type: 'string' },
      output: { type: 'string' }
    },
    strict: true
  })
  if (!values.dir) {
    console.error('Użycie: npm run benchmark -- --dir <katalog> [--roi "x,y,w,h"] [--no-vertical]')
    return 2
  }
  const datasetDir = resolve(values.dir)
  const globalRoi = values.roi
    ? (() => {
        const [x, y, width, height] = values.roi.split(',').map(Number)
        return { x, y, width, height }
      })()
    : undefined

  const cfg = buildConfig({
    defaultConfigPath: resolve(process.cwd(), 'config/default.yaml'),
    overrides: values['no-vertical'] ? [{ vertical: { enabled: false } }] : []
  })
  const outDir = resolve(values.output ?? join(datasetDir, 'benchmark_output'))
  mkdirSync(outDir, { recursive: true })

  const videos = readdirSync(datasetDir).filter((f) => /\.(mp4|mkv|mov|webm)$/i.test(f))
  if (videos.length === 0) {
    console.error(`Brak nagrań w katalogu ${datasetDir}`)
    return 2
  }

  const reports: VideoReport[] = []
  let processingSeconds = 0

  for (const video of videos) {
    const truthPath = join(datasetDir, video.replace(/\.[^.]+$/, '') + '.truth.json')
    if (!existsSync(truthPath)) {
      console.warn(`Pominięto ${video} z powodu braku opisu zdarzeń`)
      continue
    }
    const truth = JSON.parse(readFileSync(truthPath, 'utf8')) as Truth
    const roi = truth.roi ?? globalRoi
    const truthGoals = truth.events.filter((e) => e.type === 'GOAL')
    console.log(`\n=== ${video} (${truthGoals.length} bramek w opisie) ===`)

    const started = Date.now()
    const result = await runAnalysis({
      inputPath: join(datasetDir, video),
      roi,
      config: cfg,
      outputRoot: outDir,
      onStage: (stage, status, progress) => {
        if (status === 'running' && progress !== undefined) {
          process.stdout.write(`\r${stage} ${Math.round(progress * 100)}%   `)
        } else if (status !== 'running') {
          process.stdout.write(`\r${stage} ${status}   \n`)
        }
      }
    })
    processingSeconds += (Date.now() - started) / 1000

    const goals = result.events.filter((e) => e.type === 'GOAL')

    // Odsetek powtórzeń: same transition matched to multiple ground-truth slots is impossible;
    // duplicates = detected events sharing a transition key beyond the first.
    const seen = new Map<string, number>()
    let duplicates = 0
    for (const g of goals) {
      const key = `${g.score_before}|${g.score_after}`
      const n = seen.get(key) ?? 0
      if (n > 0) duplicates++
      seen.set(key, n + 1)
    }

    const matches = matchEvents(goals.map(g => g.event_time), truthGoals.map(g => g.timestamp))
    const timestampErrors: number[] = []
    let clipCovered = 0
    let truePositives = 0
    let verticalOk = 0
    for (const [index, target] of matches) {
      const g = goals[index]
      const t = truthGoals[target]
      truePositives++
      timestampErrors.push(Math.abs(g.event_time - t.timestamp))
      if (g.clip && g.clip.startSeconds <= t.timestamp && g.clip.endSeconds >= t.timestamp) {
        clipCovered++
      }
      if (
        g.clip_vertical &&
        g.clip_vertical.startSeconds <= t.timestamp && g.clip_vertical.endSeconds >= t.timestamp &&
        Math.abs(g.clip_vertical.durationSeconds - (g.clip?.durationSeconds ?? 0)) <= 1.0 &&
        g.clip_vertical.width === 1080 &&
        g.clip_vertical.height === 1920
      ) {
        verticalOk++
      }
    }

    reports.push({
      video,
      matchedGoals: [...matches].map(([i, j]) => ({
        expected: truthGoals[j].timestamp, detected: goals[i].event_time, clip: goals[i].clip?.path
      })),
      interestingMoments: result.events.filter(e => e.type === 'UNKNOWN_INTERESTING').sort((a, b) => (a.interest_rank ?? Infinity) - (b.interest_rank ?? Infinity)).map(e => e.event_time),
      missedGoals: truthGoals.filter((_, i) => ![...matches.values()].includes(i)).map(t => t.timestamp),
      truthCount: truthGoals.length,
      detectedCount: goals.length,
      truePositives,
      duplicates,
      timestampErrors,
      clipCovered,
      correctDetections: truePositives,
      verticalOk
    })

    console.log(
      `wykryto=${goals.length} dopasowano=${truePositives}/${truthGoals.length} powtórzenia=${duplicates} pionowe=${verticalOk}/${truePositives}`
    )
  }

  if (!reports.length) throw new Error("Brak nagrań z opisem zdarzeń.")

  // Aggregate PRD 34 metrics.
  const totalTruth = reports.reduce((n, r) => n + r.truthCount, 0)
  const totalDetected = reports.reduce((n, r) => n + r.detectedCount, 0)
  const totalTp = reports.reduce((n, r) => n + r.truePositives, 0)
  const totalDuplicates = reports.reduce((n, r) => n + r.duplicates, 0)
  const errors = reports.flatMap((r) => r.timestampErrors).sort((a, b) => a - b)
  const middle = Math.floor(errors.length / 2)
  const median = errors.length ? (errors[middle] + errors[Math.floor((errors.length - 1) / 2)]) / 2 : null
  const correctDetections = reports.reduce((n, r) => n + r.correctDetections, 0)
  const clipCovered = reports.reduce((n, r) => n + r.clipCovered, 0)
  const verticalOk = reports.reduce((n, r) => n + r.verticalOk, 0)

  const summary = {
    videos: reports.length,
    goal_recall: totalTruth ? totalTp / totalTruth : 0,
    goal_precision: totalDetected ? totalTp / totalDetected : 0,
    duplicate_rate: totalDetected ? totalDuplicates / totalDetected : 0,
    median_timestamp_error_seconds: median,
    clip_coverage: correctDetections ? clipCovered / correctDetections : 0,
    vertical_coverage: cfg.vertical.enabled && correctDetections ? verticalOk / correctDetections : null,
    targets: {
      goal_recall: '>= 0.90',
      goal_precision: '>= 0.95',
      duplicate_rate: 0,
      median_timestamp_error_seconds: '<= 3',
      clip_coverage: '>= 0.95'
    },
    processing_seconds: Math.round(processingSeconds),
    reports
  }

  const summaryPath = join(outDir, 'benchmark_summary.json')
  const { writeFile } = await import('fs/promises')
  await writeFile(summaryPath, JSON.stringify(summary, null, 2))

  console.log('\n=== Podsumowanie testu ===')
  console.log(`Czułość wykrywania bramek:            ${(summary.goal_recall * 100).toFixed(1)}%  (cel >= 90%)`)
  console.log(`Precyzja wykrywania bramek:         ${(summary.goal_precision * 100).toFixed(1)}%  (cel >= 95%)`)
  console.log(`Odsetek powtórzeń:         ${summary.duplicate_rate.toFixed(3)}  (cel 0)`)
  console.log(`Mediana błędu czasu: ${median?.toFixed(2) ?? '—'}s  (cel <= 3s)`)
  console.log(`Pokrycie klipami:          ${(summary.clip_coverage * 100).toFixed(1)}%  (cel >= 95%)`)
  if (summary.vertical_coverage !== null) console.log(`Pokrycie klipami pionowymi:      ${(summary.vertical_coverage * 100).toFixed(1)}%  (cel >= 95%)`)
  console.log(`\nSzczegóły: ${summaryPath}`)
  return 0
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(`Test nie powiódł się: ${err.message}`)
    process.exit(1)
  })
