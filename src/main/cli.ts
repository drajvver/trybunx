#!/usr/bin/env node
/**
 * Headless analysis runner. Uses exactly the same pipeline core as the
 * Electron app, which makes the detection engine testable without a display
 * (PRD 3.3: easy offline testing) and enables benchmark runs (PRD 32/M5).
 */
import { parseArgs } from 'util'
import { resolve } from 'path'
import { runAnalysis } from './pipeline/analyze'
import { buildConfig } from './config/loader'
import { StageName } from '../shared/contracts'
import { Roi } from '../shared/contracts'

function parseRoi(spec: string): Roi {
  const parts = spec.split(',').map(Number)
  if (parts.length !== 4 || parts.some((n) => isNaN(n))) {
    throw new Error('Podaj --roi w formacie „x,y,szerokość,wysokość” jako liczby od 0 do 1.')
  }
  return { x: parts[0], y: parts[1], width: parts[2], height: parts[3] }
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      input: { type: 'string' },
      roi: { type: 'string' },
      config: { type: 'string' },
      'user-config': { type: 'string' },
      output: { type: 'string' },
      name: { type: 'string' },
      'keep-temp': { type: 'boolean' },
      help: { type: 'boolean' }
    },
    strict: true
  })

  if (values.help || !values.input) {
    console.log(`TrybunaTV AI Clip Hunter

Użycie:
  npm run analyze -- --input mecz.webm [--roi "0.04,0.03,0.18,0.08"] [opcje]

Opcje:
  --input         ścieżka do nagrania (wymagana)
  --roi           obszar wyniku w skali 0–1 (domyślnie wyszukiwany automatycznie)
  --config        plik ustawień YAML (domyślnie config/default.yaml)
  --user-config   dodatkowy plik ustawień YAML
  --output        folder wyników
  --name          nazwa folderu tej analizy
  --keep-temp     zachowaj pliki tymczasowe
  --help          wyświetl pomoc
`)
    return values.help ? 0 : 2
  }

  const cfg = buildConfig({
    defaultConfigPath: values.config
      ? resolve(values.config)
      : resolve(process.cwd(), 'config/default.yaml'),
    userConfigPath: values['user-config'] ? resolve(values['user-config']) : undefined
  })

  const labels: Record<StageName, string> = {
    prepare: 'Przygotowanie', scoreboard_scan: 'Odczyt wyniku', audio_analysis: 'Analiza dźwięku',
    build_events: 'Wyszukiwanie zdarzeń', generate_clips: 'Tworzenie klipów', write_outputs: 'Zapis wyników'
  }
  const stageProgress = new Map<StageName, number>()
  let currentStage: StageName | null = null

  const result = await runAnalysis({
    inputPath: resolve(values.input),
    roi: values.roi ? parseRoi(values.roi) : undefined,
    config: cfg,
    outputRoot: values.output ? resolve(values.output) : undefined,
    runName: values.name,
    keepTemp: values['keep-temp'],
    onStage: (stage, status, progress) => {
      if (progress !== undefined) stageProgress.set(stage, progress)
      if (status === 'running') {
        if (currentStage !== stage) {
          currentStage = stage
          console.log(`\n=== ${labels[stage]} ===`)
        }
        const pct = Math.floor((stageProgress.get(stage) ?? 0) * 100)
        process.stdout.write(`\r${labels[stage]}: ${pct}%   `)
      } else if (status === 'complete') {
        process.stdout.write(`\r${labels[stage]}: gotowe      \n`)
      } else if (status === 'failed') {
        process.stdout.write(`\r${labels[stage]}: błąd    \n`)
      } else if (status === 'skipped') {
        process.stdout.write(`\r${labels[stage]}: pominięto   \n`)
      }
    }
  })

  console.log(`\nWykryte zdarzenia: ${result.events.length}`)
  if (result.analysis.degraded.includes('scoreboard_unavailable')) {
    console.warn('Nie udało się odczytać wyniku. Analiza opiera się na dźwięku. Możesz wskazać obszar wyniku opcją --roi.')
  }
  for (const e of result.events) {
    console.log(
      `  ${e.type === 'GOAL' ? 'Bramka' : 'Ciekawy moment'} t=${e.event_time.toFixed(2)}s ` +
        `wynik ${e.score_before ?? '–'} → ${e.score_after ?? '–'}, pewność ${e.confidence}` +
        (e.clip ? ` klip=${e.clip.path}` : ' (bez klipu)')
    )
  }
  console.log(`Wyniki: ${result.analysis.output_dir}`)
  return 0
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(`\nAnaliza nie powiodła się: ${err.message}`)
    process.exit(1)
  })
