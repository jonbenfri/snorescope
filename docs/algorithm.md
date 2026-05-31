# Algorithm notes

SnoreScope v0.1.0 uses a simple, transparent, rule-based detector.

## Pipeline

1. Load audio locally in the browser.
2. Prefer chunked WAV/PCM processing for long files.
3. Downsample internally to roughly 4 kHz for efficient snore-band analysis.
4. Split audio into 0.5 second non-overlapping windows.
5. For each window, estimate:
   - RMS loudness in dBFS
   - Snore-band energy ratio using high-pass and low-pass biquad filters
   - Zero-crossing rate
   - Clipping ratio
6. Estimate adaptive noise floor from low-percentile loudness.
7. Mark candidate windows using sensitivity-adjusted thresholds.
8. Merge neighboring candidate windows into likely snore events.
9. Merge nearby events into episodes.
10. Export summary metrics and candidate event tables.

## Metrics

- **Snore event count:** number of likely snore events.
- **Snore index:** likely snore events per recording hour. This is not AHI.
- **Snore burden:** percent of analyzed recording time labeled likely snoring.
- **Worst hour:** clock-relative recording hour with highest snore burden.
- **Longest episode:** longest cluster of likely snore events separated by short gaps.

## Why no AHI?

AHI requires scored apnea/hypopnea events and a sleep-time denominator. Audio-only snoring analysis cannot provide that reliably. SnoreScope intentionally avoids apnea/hypopnea claims.

## Known false positives

- Fans and air purifiers
- White noise machines
- Speech or TV
- Pets
- Partner snoring
- Bedding rubbing against the phone
- Clipped audio
- Phone vibration or table noise

## Known false negatives

- Quiet snoring
- Phone too far away
- Snoring masked by fan/white noise
- Mouth/airway sounds outside the detector's current band assumptions
- Non-snoring obstructive events

## Future validation ideas

- Public labeled test clips
- Manual review mode with true/false labels
- Calibration recording before sleep
- Per-device microphone normalization
- Comparison against commercial snore apps
- Comparison against HSAT/PSG snore channels when available
