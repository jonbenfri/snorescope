# SnoreScope

SnoreScope is a privacy-first static web app for estimating snore burden from overnight audio.

- **Version:** 0.1.0
- **Hosting target:** GitHub Pages
- **Runtime:** Browser only
- **Data model:** Local-only; no uploads, no accounts, no cookies, no analytics
- **Medical status:** Not a medical device; does not diagnose sleep apnea

## What it does

SnoreScope lets a user select an overnight audio file, enter a few notes about the night, and run a simple local snoring analysis. It reports likely snore event count, snore burden, longest snore episode, loudness statistics, and downloadable JSON/CSV/HTML reports.

The first release intentionally uses a transparent rule-based detector rather than machine learning. It is meant for personal tracking and open research, not diagnosis.

## Quick start

1. Clone or download this repository.
2. Open `index.html` in a browser, or serve the folder locally.
3. Choose an audio file and fill in the night form.
4. Click **Analyze audio**.
5. Review candidate snippets and export the report.

For best full-night performance, use a WAV/PCM file. Compressed files such as M4A or MP3 may work for shorter recordings, but very long compressed files can exceed browser memory limits because browsers decode them into memory.

## Deploy to GitHub Pages

1. Create a public repository at `github.com/jonbenfri/snorescope`.
2. Upload these files to the repository root.
3. In GitHub, go to **Settings → Pages**.
4. Set the source to **Deploy from a branch**.
5. Choose the default branch and `/root`.
6. Save and wait for Pages to publish.

If you use a separate `snorescope.github.io` Pages repository, upload the same files to that repository root instead.

## Supported files

Best supported:

- `.wav` / `.wave`
- PCM 8/16/24/32-bit WAV
- 32-bit float WAV
- Mono or stereo

Experimental fallback:

- `.m4a`, `.mp3`, `.aac`, `.ogg`, `.webm`, depending on browser support
- Best for shorter files only

## Repository layout

```text
.
├── index.html
├── assets/
│   ├── app.js
│   ├── analyzer.worker.js
│   └── styles.css
├── docs/
│   ├── algorithm.md
│   ├── deployment.md
│   ├── privacy.md
│   └── recording-guide.md
├── CHANGELOG.md
├── LICENSE
├── package.json
└── VERSION
```

## Versioning

This project uses semantic versioning.

- `0.1.x`: audio-only snore-burden MVP
- `0.2.x`: expected future work such as better calibration, manual labeling, browser recording, or test fixtures
- `1.0.0`: stable documented algorithm and public validation dataset/tests

## Limitations

SnoreScope can be wrong. False positives may come from fans, white-noise machines, speech, pets, blankets rubbing, a partner, or recording artifacts. False negatives may occur when snoring is quiet, distant, masked by noise, or not strongly low-frequency.

SnoreScope does not estimate AHI and does not detect apnea or hypopnea. A quiet recording does not rule out sleep apnea.

## Development

No build step is required. The app is dependency-free.

Useful local server commands:

```bash
python3 -m http.server 8000
# then open http://localhost:8000
```

Optional syntax check if Node.js is installed:

```bash
node --check assets/app.js
node --check assets/analyzer.worker.js
```

## License

MIT License. See `LICENSE`.
