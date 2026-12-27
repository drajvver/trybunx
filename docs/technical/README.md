# Dokumentacja techniczna

Ten katalog jest przeznaczony dla osób rozwijających projekt. Zwykli
użytkownicy powinni zacząć od [głównego przewodnika](../../README.md).

## Wymagania

- Node.js 20 lub nowszy;
- FFmpeg dostępny w systemie;
- `uv` do przygotowania środowiska Pythona.

```bash
npm install
npm run python:setup
npm run dev
```

Na macOS FFmpeg można zainstalować poleceniem `brew install ffmpeg`.

## Testy i build

```bash
npm run typecheck
npm test
npm run build
```

Test E2E generuje syntetyczne nagranie i wymaga FFmpeg z filtrem `drawtext`.

## Architektura

Electron i TypeScript obsługują aplikację, interfejs, analizę mediów oraz
generowanie klipów. Izolowany worker Pythona wykonuje OCR wyniku oraz śledzenie
piłki. FFmpeg odpowiada za odczyt i kodowanie materiałów.

Najważniejsze katalogi:

- `src/main/` — proces główny, potok analizy i obsługa plików wideo;
- `src/renderer/` — interfejs React;
- `src/shared/` — kontrakty i konfiguracja;
- `python/` — worker OCR i śledzenia;
- `config/default.yaml` — ustawienia domyślne.

Szczegółowe decyzje i historia zmian są w [JOURNAL.md](../../JOURNAL.md), a
oryginalne wymagania produktu w [prd.md](../../prd.md).

## Weryfikacja wykrywania zdarzeń

Plik `example.truth.json` zawiera siedem czasów bramek podanych w sekundach
od początku nagrania. Plik wideo `example.webm` pozostaje lokalny. Aby ocenić
wykrywanie wraz z automatycznym wyszukiwaniem wyniku, umieść oba pliki w
katalogu projektu i wykonaj poniższe polecenie.

```bash
npm run benchmark -- --dir . --output output/benchmark --no-vertical
```

Opcja `--no-vertical` pomija czasochłonne tworzenie klipów pionowych.
Skrypt dopasowuje każdą bramkę najwyżej raz z tolerancją 10 sekund. Sprawdza,
czy w oknie klipu mieści się czas podany w opisie meczu. Pole
`interestingMoments` w raporcie zawiera czasy kandydatów w kolejności sugerowanej do ręcznej oceny.
Lista bramek nie opisuje innych akcji, więc nie służy do obliczania ich
precyzji. Analizator nie odczytuje plików z adnotacjami.

Bez parametru `--roi` aplikacja sprawdza górną i dolną część obrazu w pięciu
momentach nagrania. Wymaga zgodnych odczytów w co najmniej trzech z nich.
Jeżeli grafika zmienia położenie lub jest rzadko widoczna, warto podać
`--roi` ręcznie. Bez czytelnego wyniku aplikacja wykorzystuje sam dźwięk.
Ustawienie `clips.create_clips_for_unknown` steruje eksportem takich akcji,
a ich lista jest zawsze zapisywana w pliku `events.json`.
