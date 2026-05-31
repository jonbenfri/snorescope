const VERSION = '0.1.0';
const WINDOW_SECONDS = 0.5;
const TARGET_SAMPLE_RATE = 4000;

self.onmessage = async (event) => {
  const { type, file, samples, sampleRate, options } = event.data;
  try {
    if (type === 'analyzeWav') {
      const result = await analyzeWav(file, options || {});
      self.postMessage({ type: 'done', result });
    } else if (type === 'analyzeSamples') {
      const result = analyzeSampleArray(samples, sampleRate, options || {});
      self.postMessage({ type: 'done', result });
    }
  } catch (error) {
    self.postMessage({ type: 'error', message: error.message || String(error) });
  }
};

async function analyzeWav(file, options) {
  self.postMessage({ type: 'progress', progress: 2, message: 'Reading WAV header…' });
  const headerBuffer = await file.slice(0, Math.min(file.size, 262144)).arrayBuffer();
  const header = parseWavHeader(headerBuffer);
  validateWav(header);

  const effectiveRate = header.sampleRate / Math.max(1, Math.floor(header.sampleRate / TARGET_SAMPLE_RATE));
  const features = createFeatureCollector(effectiveRate);
  const decimation = Math.max(1, Math.floor(header.sampleRate / TARGET_SAMPLE_RATE));
  const bytesPerSample = header.bitsPerSample / 8;
  const chunkBytes = alignToBlock(4 * 1024 * 1024, header.blockAlign);
  let bytesRead = 0;
  let framesRead = 0;

  const hp = new Biquad('highpass', effectiveRate, 45, 0.707);
  const lp = new Biquad('lowpass', effectiveRate, 900, 0.707);

  while (bytesRead < header.dataLength) {
    const remaining = header.dataLength - bytesRead;
    const size = Math.min(chunkBytes, remaining);
    const safeSize = size === remaining ? size : alignToBlock(size, header.blockAlign);
    const chunk = await file.slice(header.dataOffset + bytesRead, header.dataOffset + bytesRead + safeSize).arrayBuffer();
    processWavChunk(new DataView(chunk), header, bytesPerSample, decimation, framesRead, hp, lp, features);
    bytesRead += safeSize;
    framesRead += safeSize / header.blockAlign;
    const pct = 3 + (bytesRead / header.dataLength) * 87;
    self.postMessage({ type: 'progress', progress: pct, message: 'Analyzing WAV audio…' });
    await pauseBriefly();
  }

  features.finish();
  self.postMessage({ type: 'progress', progress: 92, message: 'Detecting snore candidates…' });
  return buildResult(features.windows, {
    ...options,
    source: 'wav-chunked',
    fileName: file.name,
    fileSize: file.size,
    originalSampleRate: header.sampleRate,
    effectiveSampleRate: effectiveRate,
    channels: header.channels,
    bitsPerSample: header.bitsPerSample,
    audioFormat: header.audioFormat,
    durationSeconds: header.dataLength / header.byteRate
  });
}

function analyzeSampleArray(samples, sampleRate, options) {
  self.postMessage({ type: 'progress', progress: 5, message: 'Analyzing decoded audio…' });
  const effectiveRate = sampleRate;
  const features = createFeatureCollector(effectiveRate);
  const hp = new Biquad('highpass', effectiveRate, 45, 0.707);
  const lp = new Biquad('lowpass', effectiveRate, 900, 0.707);
  const total = samples.length;
  const stride = Math.max(1, Math.floor(total / 200));

  for (let i = 0; i < total; i++) {
    const x = clamp(samples[i], -1, 1);
    features.add(x, lp.process(hp.process(x)));
    if (i % stride === 0) {
      self.postMessage({ type: 'progress', progress: 5 + (i / total) * 84, message: 'Analyzing decoded audio…' });
    }
  }

  features.finish();
  self.postMessage({ type: 'progress', progress: 92, message: 'Detecting snore candidates…' });
  return buildResult(features.windows, {
    ...options,
    source: 'decoded-audio',
    originalSampleRate: options.originalSampleRate || sampleRate,
    effectiveSampleRate: effectiveRate,
    durationSeconds: total / effectiveRate
  });
}

function processWavChunk(view, header, bytesPerSample, decimation, frameOffset, hp, lp, features) {
  const frames = Math.floor(view.byteLength / header.blockAlign);
  for (let frame = 0; frame < frames; frame++) {
    const globalFrame = frameOffset + frame;
    if (globalFrame % decimation !== 0) continue;
    let mono = 0;
    const base = frame * header.blockAlign;
    for (let ch = 0; ch < header.channels; ch++) {
      mono += readSample(view, base + ch * bytesPerSample, header.audioFormat, header.bitsPerSample);
    }
    const x = clamp(mono / header.channels, -1, 1);
    features.add(x, lp.process(hp.process(x)));
  }
}

function createFeatureCollector(sampleRate) {
  const windowSize = Math.max(128, Math.round(sampleRate * WINDOW_SECONDS));
  const windows = [];
  let n = 0;
  let rawSq = 0;
  let bandSq = 0;
  let absSum = 0;
  let zc = 0;
  let clipped = 0;
  let prev = 0;
  let hasPrev = false;

  function push() {
    if (n === 0) return;
    const duration = n / sampleRate;
    const rms = Math.sqrt(rawSq / n);
    const bandRms = Math.sqrt(bandSq / n);
    const db = 20 * Math.log10(rms + 1e-9);
    const bandRatio = bandRms / (rms + 1e-9);
    const start = windows.length * WINDOW_SECONDS;
    windows.push({
      start,
      end: start + duration,
      rms,
      db,
      bandRatio: clamp(bandRatio, 0, 1.5),
      zcrPerSec: zc / duration,
      meanAbs: absSum / n,
      clipRatio: clipped / n
    });
    n = rawSq = bandSq = absSum = zc = clipped = 0;
    hasPrev = false;
    prev = 0;
  }

  return {
    windows,
    add(x, band) {
      rawSq += x * x;
      bandSq += band * band;
      absSum += Math.abs(x);
      if (Math.abs(x) > 0.985) clipped++;
      if (hasPrev && ((x >= 0 && prev < 0) || (x < 0 && prev >= 0))) zc++;
      prev = x;
      hasPrev = true;
      n++;
      if (n >= windowSize) push();
    },
    finish() { push(); }
  };
}

function buildResult(windows, meta) {
  const sensitivity = Number(meta.sensitivity || 5);
  const dbs = windows.map(w => w.db).filter(Number.isFinite).sort((a, b) => a - b);
  const noiseFloorDb = percentileSorted(dbs, 20);
  const medianDb = percentileSorted(dbs, 50);
  const p90Db = percentileSorted(dbs, 90);
  const p95Db = percentileSorted(dbs, 95);
  const thresholdDb = noiseFloorDb + (18 - sensitivity * 1.2);
  const bandThreshold = clamp(0.45 - (sensitivity - 5) * 0.022, 0.28, 0.62);
  const minZcr = 6;
  const maxZcr = 650;

  const scored = windows.map(w => {
    const loudScore = clamp((w.db - thresholdDb) / 15, 0, 1);
    const bandScore = clamp((w.bandRatio - bandThreshold) / 0.45, 0, 1);
    const zcrScore = w.zcrPerSec >= minZcr && w.zcrPerSec <= maxZcr ? 1 : 0;
    const clippingPenalty = w.clipRatio > 0.1 ? 0.5 : 1;
    const score = clamp((0.55 * loudScore + 0.35 * bandScore + 0.1 * zcrScore) * clippingPenalty, 0, 1);
    const candidate = w.db >= thresholdDb && w.bandRatio >= bandThreshold && w.zcrPerSec >= minZcr && w.zcrPerSec <= maxZcr && w.clipRatio <= 0.16;
    return { ...w, score, candidate };
  });

  const events = mergeWindowsToEvents(scored);
  const episodes = mergeEventsToEpisodes(events);
  const durationSeconds = meta.durationSeconds || (windows.at(-1)?.end || 0);
  const hours = Math.max(durationSeconds / 3600, 1 / 3600);
  const snoreSeconds = events.reduce((sum, ev) => sum + ev.duration, 0);
  const worstHour = findWorstHour(events, durationSeconds);
  const timeline = downsampleTimeline(scored, 1600);
  const warnings = buildWarnings(meta, durationSeconds, windows, events);

  return {
    app: 'SnoreScope',
    version: VERSION,
    generatedAt: new Date().toISOString(),
    meta: cleanMeta(meta),
    thresholds: {
      sensitivity,
      noiseFloorDb,
      thresholdDb,
      bandThreshold,
      medianDb,
      p90Db,
      p95Db
    },
    summary: {
      durationSeconds,
      durationHours: durationSeconds / 3600,
      windows: windows.length,
      snoreEventCount: events.length,
      snoreIndexPerHour: events.length / hours,
      snoreBurdenPercent: (snoreSeconds / Math.max(durationSeconds, 1)) * 100,
      snoreSeconds,
      longestEventSeconds: maxValue(events, 'duration'),
      episodeCount: episodes.length,
      longestEpisodeSeconds: maxValue(episodes, 'duration'),
      worstHourStartSeconds: worstHour.start,
      worstHourSnoreBurdenPercent: worstHour.burdenPercent,
      clippedWindowPercent: percent(scored.filter(w => w.clipRatio > 0.05).length, scored.length)
    },
    timeline,
    events,
    episodes,
    warnings
  };
}

function mergeWindowsToEvents(windows) {
  const events = [];
  let open = null;
  let gap = 0;
  const allowedGap = WINDOW_SECONDS;

  for (const w of windows) {
    if (w.candidate) {
      if (!open) open = { start: w.start, end: w.end, windows: [], gapSeconds: 0 };
      open.end = w.end;
      open.windows.push(w);
      gap = 0;
    } else if (open) {
      gap += WINDOW_SECONDS;
      if (gap > allowedGap) {
        closeEvent(open, events);
        open = null;
        gap = 0;
      }
    }
  }
  if (open) closeEvent(open, events);
  return events.map((event, index) => ({ id: index + 1, ...event }));
}

function closeEvent(open, events) {
  const duration = open.end - open.start;
  if (duration < 0.35 || duration > 5.5) return;
  const avgDb = average(open.windows.map(w => w.db));
  const avgBandRatio = average(open.windows.map(w => w.bandRatio));
  const confidence = average(open.windows.map(w => w.score));
  events.push({
    start: round(open.start, 3),
    end: round(open.end, 3),
    duration: round(duration, 3),
    confidence: round(confidence, 3),
    avgDb: round(avgDb, 2),
    avgBandRatio: round(avgBandRatio, 3),
    windowCount: open.windows.length
  });
}

function mergeEventsToEpisodes(events) {
  const episodes = [];
  let open = null;
  for (const ev of events) {
    if (!open || ev.start - open.end > 10) {
      if (open) episodes.push(finishEpisode(open));
      open = { start: ev.start, end: ev.end, count: 1, snoreSeconds: ev.duration };
    } else {
      open.end = ev.end;
      open.count++;
      open.snoreSeconds += ev.duration;
    }
  }
  if (open) episodes.push(finishEpisode(open));
  return episodes.map((episode, index) => ({ id: index + 1, ...episode }));
}

function finishEpisode(open) {
  return {
    start: round(open.start, 3),
    end: round(open.end, 3),
    duration: round(open.end - open.start, 3),
    eventCount: open.count,
    snoreSeconds: round(open.snoreSeconds, 3)
  };
}

function findWorstHour(events, durationSeconds) {
  if (durationSeconds <= 0) return { start: 0, burdenPercent: 0 };
  const bins = Math.max(1, Math.ceil(durationSeconds / 3600));
  const values = new Array(bins).fill(0);
  for (const ev of events) {
    const startBin = Math.floor(ev.start / 3600);
    const endBin = Math.floor((ev.end - 0.001) / 3600);
    for (let b = startBin; b <= endBin; b++) {
      const binStart = b * 3600;
      const binEnd = Math.min((b + 1) * 3600, durationSeconds);
      const overlap = Math.max(0, Math.min(ev.end, binEnd) - Math.max(ev.start, binStart));
      values[b] += overlap;
    }
  }
  let bestIndex = 0;
  for (let i = 1; i < values.length; i++) if (values[i] > values[bestIndex]) bestIndex = i;
  const binDuration = Math.min(3600, durationSeconds - bestIndex * 3600) || 3600;
  return { start: bestIndex * 3600, burdenPercent: (values[bestIndex] / binDuration) * 100 };
}

function downsampleTimeline(windows, maxPoints) {
  if (windows.length <= maxPoints) {
    return windows.map(w => slimWindow(w));
  }
  const bucket = Math.ceil(windows.length / maxPoints);
  const out = [];
  for (let i = 0; i < windows.length; i += bucket) {
    const slice = windows.slice(i, i + bucket);
    out.push({
      start: slice[0].start,
      end: slice.at(-1).end,
      db: round(max(slice.map(w => w.db)), 2),
      bandRatio: round(average(slice.map(w => w.bandRatio)), 3),
      score: round(max(slice.map(w => w.score)), 3),
      candidate: slice.some(w => w.candidate)
    });
  }
  return out;
}

function slimWindow(w) {
  return {
    start: round(w.start, 3),
    end: round(w.end, 3),
    db: round(w.db, 2),
    bandRatio: round(w.bandRatio, 3),
    score: round(w.score, 3),
    candidate: Boolean(w.candidate)
  };
}

function buildWarnings(meta, durationSeconds, windows, events) {
  const warnings = [];
  if (meta.source === 'decoded-audio') warnings.push('Compressed audio was decoded in memory. For full-night files, WAV/PCM is more reliable in browsers.');
  if (durationSeconds < 2 * 3600) warnings.push('Recording is shorter than two hours; overnight statistics may not be representative.');
  if (meta.sleepers && meta.sleepers !== 'one') warnings.push('More than one sleeper may cause false positives or attribution errors.');
  if (meta.noise && meta.noise !== 'quiet') warnings.push('Background noise may increase false positives. Review snippets.');
  if (events.length === 0) warnings.push('No snore-like events were detected with the current sensitivity. Try increasing sensitivity or reviewing recording quality.');
  const clipped = windows.filter(w => w.clipRatio > 0.05).length / Math.max(windows.length, 1);
  if (clipped > 0.03) warnings.push('Some windows appear clipped or overloaded. Increase phone distance or reduce recording gain next time.');
  return warnings;
}

function parseWavHeader(buffer) {
  const view = new DataView(buffer);
  if (text(view, 0, 4) !== 'RIFF' || text(view, 8, 4) !== 'WAVE') throw new Error('This does not look like a standard little-endian RIFF/WAVE file.');
  let offset = 12;
  const header = {};
  while (offset + 8 <= view.byteLength) {
    const id = text(view, offset, 4);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === 'fmt ') {
      header.audioFormat = view.getUint16(body, true);
      header.channels = view.getUint16(body + 2, true);
      header.sampleRate = view.getUint32(body + 4, true);
      header.byteRate = view.getUint32(body + 8, true);
      header.blockAlign = view.getUint16(body + 12, true);
      header.bitsPerSample = view.getUint16(body + 14, true);
    } else if (id === 'data') {
      header.dataOffset = body;
      header.dataLength = size;
      break;
    }
    offset = body + size + (size % 2);
  }
  if (!header.dataOffset) throw new Error('Could not find a data chunk in this WAV file.');
  return header;
}

function validateWav(header) {
  if (!header.audioFormat || !header.channels || !header.sampleRate || !header.bitsPerSample) throw new Error('Missing required WAV format information.');
  if (![1, 3].includes(header.audioFormat)) throw new Error('Unsupported WAV encoding. Use PCM or 32-bit float WAV.');
  if (header.audioFormat === 1 && ![8, 16, 24, 32].includes(header.bitsPerSample)) throw new Error('Unsupported PCM bit depth. Use 8, 16, 24, or 32-bit PCM WAV.');
  if (header.audioFormat === 3 && header.bitsPerSample !== 32) throw new Error('Only 32-bit float WAV is supported.');
  if (header.channels < 1 || header.channels > 8) throw new Error('Unsupported number of channels.');
}

function readSample(view, offset, format, bits) {
  if (format === 3 && bits === 32) return view.getFloat32(offset, true);
  if (bits === 8) return (view.getUint8(offset) - 128) / 128;
  if (bits === 16) return view.getInt16(offset, true) / 32768;
  if (bits === 24) {
    let value = view.getUint8(offset) | (view.getUint8(offset + 1) << 8) | (view.getUint8(offset + 2) << 16);
    if (value & 0x800000) value |= 0xff000000;
    return value / 8388608;
  }
  if (bits === 32) return view.getInt32(offset, true) / 2147483648;
  return 0;
}

class Biquad {
  constructor(type, sampleRate, freq, q) {
    const omega = 2 * Math.PI * freq / sampleRate;
    const sin = Math.sin(omega);
    const cos = Math.cos(omega);
    const alpha = sin / (2 * q);
    let b0, b1, b2, a0, a1, a2;

    if (type === 'highpass') {
      b0 = (1 + cos) / 2;
      b1 = -(1 + cos);
      b2 = (1 + cos) / 2;
    } else {
      b0 = (1 - cos) / 2;
      b1 = 1 - cos;
      b2 = (1 - cos) / 2;
    }
    a0 = 1 + alpha;
    a1 = -2 * cos;
    a2 = 1 - alpha;

    this.b0 = b0 / a0;
    this.b1 = b1 / a0;
    this.b2 = b2 / a0;
    this.a1 = a1 / a0;
    this.a2 = a2 / a0;
    this.x1 = this.x2 = this.y1 = this.y2 = 0;
  }

  process(x) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}

function cleanMeta(meta) {
  const allowed = ['source', 'fileName', 'fileSize', 'originalSampleRate', 'effectiveSampleRate', 'channels', 'bitsPerSample', 'audioFormat', 'durationSeconds', 'recordingDate', 'recordingStart', 'sleepStart', 'wakeTime', 'placement', 'sleepers', 'noise', 'notes'];
  return Object.fromEntries(allowed.filter(key => meta[key] !== undefined && meta[key] !== '').map(key => [key, meta[key]]));
}

function text(view, offset, length) {
  return Array.from({ length }, (_, i) => String.fromCharCode(view.getUint8(offset + i))).join('');
}

function percentileSorted(values, p) {
  if (!values.length) return 0;
  const index = (p / 100) * (values.length - 1);
  const lo = Math.floor(index);
  const hi = Math.ceil(index);
  if (lo === hi) return values[lo];
  return values[lo] + (values[hi] - values[lo]) * (index - lo);
}

function alignToBlock(bytes, blockAlign) { return Math.max(blockAlign, Math.floor(bytes / blockAlign) * blockAlign); }
function average(values) { return values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0; }
function max(values) { return values.length ? Math.max(...values) : 0; }
function maxValue(rows, key) { return rows.length ? Math.max(...rows.map(row => row[key] || 0)) : 0; }
function percent(count, total) { return total ? (count / total) * 100 : 0; }
function clamp(value, min, max) { return Math.min(max, Math.max(min, value)); }
function round(value, places) { const factor = 10 ** places; return Math.round(value * factor) / factor; }
function pauseBriefly() { return new Promise(resolve => setTimeout(resolve, 0)); }
