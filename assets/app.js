const VERSION = '0.1.0';
const state = {
  result: null,
  file: null,
  objectUrl: null,
  playTimer: null
};

const els = {
  form: document.querySelector('#night-form'),
  file: document.querySelector('#audio-file'),
  sensitivity: document.querySelector('#sensitivity'),
  sensitivityValue: document.querySelector('#sensitivity-value'),
  progressWrap: document.querySelector('#progress-wrap'),
  progressText: document.querySelector('#progress-text'),
  progressPercent: document.querySelector('#progress-percent'),
  progressBar: document.querySelector('#progress-bar'),
  results: document.querySelector('#results'),
  summaryCards: document.querySelector('#summary-cards'),
  timeline: document.querySelector('#timeline'),
  tableBody: document.querySelector('#events-table tbody'),
  audioPlayer: document.querySelector('#audio-player'),
  exportJson: document.querySelector('#export-json'),
  exportEvents: document.querySelector('#export-events'),
  exportSummary: document.querySelector('#export-summary'),
  exportHtml: document.querySelector('#export-html'),
  demoButton: document.querySelector('#demo-button')
};

init();

function init() {
  document.querySelectorAll('.tab').forEach(button => {
    button.addEventListener('click', () => selectTab(button.dataset.tab));
  });

  els.sensitivity.addEventListener('input', () => {
    els.sensitivityValue.textContent = els.sensitivity.value;
  });

  els.form.addEventListener('submit', async (event) => {
    event.preventDefault();
    await analyzeSelectedFile();
  });

  els.form.addEventListener('reset', () => {
    setTimeout(() => {
      els.sensitivityValue.textContent = els.sensitivity.value;
      clearResults();
    });
  });

  els.demoButton.addEventListener('click', () => {
    showResult(createDemoResult(), null);
  });

  els.exportJson.addEventListener('click', () => downloadJson(state.result, 'snorescope-report.json'));
  els.exportEvents.addEventListener('click', () => downloadText(eventsCsv(state.result), 'snorescope-events.csv', 'text/csv'));
  els.exportSummary.addEventListener('click', () => downloadText(summaryCsv(state.result), 'snorescope-summary.csv', 'text/csv'));
  els.exportHtml.addEventListener('click', () => downloadText(reportHtml(state.result), 'snorescope-report.html', 'text/html'));
}

function selectTab(name) {
  document.querySelectorAll('.tab').forEach(button => {
    const active = button.dataset.tab === name;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.tab-panel').forEach(panel => {
    const active = panel.id === name;
    panel.classList.toggle('is-active', active);
    panel.hidden = !active;
  });
}

async function analyzeSelectedFile() {
  const file = els.file.files?.[0];
  if (!file) {
    alert('Choose an audio file first.');
    return;
  }

  state.file = file;
  setBusy(true);
  clearResults(false);
  updateProgress(0, 'Preparing audio…');

  try {
    const options = getFormOptions();
    const isWav = /\.wav$|\.wave$/i.test(file.name) || ['audio/wav', 'audio/wave', 'audio/x-wav'].includes(file.type);
    const worker = new Worker('assets/analyzer.worker.js');

    const result = await new Promise((resolve, reject) => {
      worker.onmessage = (event) => {
        const { type, progress, message, result, message: errorMessage } = event.data;
        if (type === 'progress') updateProgress(progress, message);
        if (type === 'done') resolve(result);
        if (type === 'error') reject(new Error(errorMessage));
      };
      worker.onerror = () => reject(new Error('The analysis worker failed.'));

      if (isWav) {
        worker.postMessage({ type: 'analyzeWav', file, options });
      } else {
        analyzeCompressedAudio(file, options, worker).catch(reject);
      }
    });

    worker.terminate();
    updateProgress(100, 'Done');
    showResult(result, file);
  } catch (error) {
    console.error(error);
    alert(`${error.message}\n\nTip: for full-night recordings, use WAV/PCM when possible. Long M4A/MP3 files may exceed browser memory limits.`);
  } finally {
    setBusy(false);
  }
}

async function analyzeCompressedAudio(file, options, worker) {
  if (file.size > 350 * 1024 * 1024) {
    throw new Error('This compressed file is large for browser decoding. This version is most reliable with WAV/PCM for full-night recordings.');
  }
  updateProgress(4, 'Decoding compressed audio in browser memory…');
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) throw new Error('This browser does not support Web Audio decoding.');
  const audioContext = new AudioContextClass();
  const arrayBuffer = await file.arrayBuffer();
  const audioBuffer = await audioContext.decodeAudioData(arrayBuffer);
  const targetRate = 4000;
  const decimation = Math.max(1, Math.floor(audioBuffer.sampleRate / targetRate));
  const length = Math.floor(audioBuffer.length / decimation);
  const samples = new Float32Array(length);
  const channels = Math.min(audioBuffer.numberOfChannels, 2);

  for (let i = 0, j = 0; j < length; i += decimation, j++) {
    let mono = 0;
    for (let ch = 0; ch < channels; ch++) mono += audioBuffer.getChannelData(ch)[i] || 0;
    samples[j] = mono / channels;
    if (j % 200000 === 0) updateProgress(15 + (j / length) * 10, 'Preparing decoded samples…');
  }

  await audioContext.close?.();
  worker.postMessage({
    type: 'analyzeSamples',
    samples,
    sampleRate: audioBuffer.sampleRate / decimation,
    options: {
      ...options,
      fileName: file.name,
      fileSize: file.size,
      channels: audioBuffer.numberOfChannels,
      originalSampleRate: audioBuffer.sampleRate,
      durationSeconds: audioBuffer.duration
    }
  }, [samples.buffer]);
}

function getFormOptions() {
  const data = new FormData(els.form);
  return {
    sensitivity: Number(data.get('sensitivity') || 5),
    recordingDate: data.get('recording-date') || '',
    recordingStart: data.get('recording-start') || '',
    sleepStart: data.get('sleep-start') || '',
    wakeTime: data.get('wake-time') || '',
    placement: data.get('placement') || '',
    sleepers: data.get('sleepers') || '',
    noise: data.get('noise') || '',
    notes: data.get('notes') || ''
  };
}

function showResult(result, file) {
  state.result = result;
  if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
  state.objectUrl = file ? URL.createObjectURL(file) : null;
  els.audioPlayer.src = state.objectUrl || '';
  renderSummary(result);
  renderTimeline(result);
  renderEvents(result);
  els.results.hidden = false;
  els.results.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderSummary(result) {
  const s = result.summary;
  const t = result.thresholds;
  const cards = [
    ['Recording length', formatDuration(s.durationSeconds), `${formatNumber(s.durationHours, 2)} hours analyzed`],
    ['Likely snore events', String(s.snoreEventCount), `${formatNumber(s.snoreIndexPerHour, 1)} events/hour`],
    ['Snore burden', `${formatNumber(s.snoreBurdenPercent, 2)}%`, `${formatDuration(s.snoreSeconds)} labeled likely snoring`],
    ['Worst hour', `+${formatDuration(s.worstHourStartSeconds)}`, `${formatNumber(s.worstHourSnoreBurdenPercent, 2)}% burden`],
    ['Longest episode', formatDuration(s.longestEpisodeSeconds), `${s.episodeCount} episode clusters`],
    ['Noise floor', `${formatNumber(t.noiseFloorDb, 1)} dBFS`, `threshold ${formatNumber(t.thresholdDb, 1)} dBFS`],
    ['95th percentile loudness', `${formatNumber(t.p95Db, 1)} dBFS`, `median ${formatNumber(t.medianDb, 1)} dBFS`],
    ['Review flags', String(result.warnings.length), result.warnings[0] || 'No major review flags']
  ];

  els.summaryCards.innerHTML = cards.map(([label, value, sub]) => `
    <article class="card">
      <div class="label">${escapeHtml(label)}</div>
      <div class="value">${escapeHtml(value)}</div>
      <div class="sub">${escapeHtml(sub)}</div>
    </article>
  `).join('');

  if (result.warnings.length) {
    const warningCard = document.createElement('article');
    warningCard.className = 'card full-width';
    warningCard.innerHTML = `<div class="label">Warnings</div><div class="sub">${result.warnings.map(escapeHtml).join('<br>')}</div>`;
    els.summaryCards.appendChild(warningCard);
  }
}

function renderTimeline(result) {
  const canvas = els.timeline;
  const ctx = canvas.getContext('2d');
  const width = canvas.width;
  const height = canvas.height;
  const pad = { left: 54, right: 16, top: 20, bottom: 42 };
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = getCss('--panel');
  ctx.fillRect(0, 0, width, height);

  const points = result.timeline;
  const duration = result.summary.durationSeconds || 1;
  const minDb = Math.min(result.thresholds.noiseFloorDb - 6, -70);
  const maxDb = Math.max(result.thresholds.p95Db + 6, -20);
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  ctx.strokeStyle = getCss('--line');
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 0; i <= 4; i++) {
    const y = pad.top + (plotH / 4) * i;
    ctx.moveTo(pad.left, y);
    ctx.lineTo(width - pad.right, y);
  }
  ctx.stroke();

  ctx.fillStyle = getCss('--muted');
  ctx.font = '14px system-ui, sans-serif';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let i = 0; i <= 4; i++) {
    const db = maxDb - ((maxDb - minDb) / 4) * i;
    const y = pad.top + (plotH / 4) * i;
    ctx.fillText(`${Math.round(db)} dB`, pad.left - 8, y);
  }

  for (const point of points) {
    const x0 = pad.left + (point.start / duration) * plotW;
    const x1 = pad.left + (point.end / duration) * plotW;
    const y = pad.top + (1 - clamp((point.db - minDb) / (maxDb - minDb), 0, 1)) * plotH;
    const barW = Math.max(1, x1 - x0);
    ctx.fillStyle = point.candidate ? 'rgba(42,61,102,0.88)' : 'rgba(70,106,165,0.24)';
    ctx.fillRect(x0, y, barW, pad.top + plotH - y);
  }

  const thresholdY = pad.top + (1 - clamp((result.thresholds.thresholdDb - minDb) / (maxDb - minDb), 0, 1)) * plotH;
  ctx.strokeStyle = 'rgba(120,70,20,0.7)';
  ctx.setLineDash([8, 6]);
  ctx.beginPath();
  ctx.moveTo(pad.left, thresholdY);
  ctx.lineTo(width - pad.right, thresholdY);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.fillStyle = getCss('--muted');
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (let h = 0; h <= Math.ceil(duration / 3600); h++) {
    const x = pad.left + ((h * 3600) / duration) * plotW;
    if (x <= width - pad.right + 1) ctx.fillText(`${h}h`, x, height - pad.bottom + 14);
  }
}

function renderEvents(result) {
  const rows = result.events.slice(0, 300).map(event => `
    <tr>
      <td>${event.id}</td>
      <td>${formatDuration(event.start)}</td>
      <td>${formatDuration(event.duration)}</td>
      <td>${formatNumber(event.confidence * 100, 0)}%</td>
      <td>${formatNumber(event.avgDb, 1)} dBFS</td>
      <td>${formatNumber(event.avgBandRatio, 2)}</td>
      <td><button type="button" class="secondary" data-play="${event.start}" data-duration="${event.duration}">Play</button></td>
    </tr>
  `).join('');

  els.tableBody.innerHTML = rows || '<tr><td colspan="7">No likely snore events detected.</td></tr>';
  els.tableBody.querySelectorAll('[data-play]').forEach(button => {
    button.addEventListener('click', () => playSnippet(Number(button.dataset.play), Number(button.dataset.duration)));
  });
}

function playSnippet(start, duration) {
  if (!state.objectUrl) {
    alert('Snippet playback is available after analyzing a real selected audio file.');
    return;
  }
  if (state.playTimer) clearTimeout(state.playTimer);
  const player = els.audioPlayer;
  player.currentTime = Math.max(0, start - 0.6);
  player.play();
  state.playTimer = setTimeout(() => player.pause(), Math.max(1500, (duration + 1.2) * 1000));
}

function setBusy(busy) {
  els.form.querySelectorAll('input, select, textarea, button').forEach(el => {
    if (el.id !== 'reset-button') el.disabled = busy;
  });
  els.progressWrap.hidden = !busy;
}

function updateProgress(progress, message) {
  const pct = Math.max(0, Math.min(100, Math.round(progress || 0)));
  els.progressBar.value = pct;
  els.progressPercent.textContent = `${pct}%`;
  els.progressText.textContent = message || 'Working…';
}

function clearResults(clearFile = true) {
  state.result = null;
  if (clearFile) state.file = null;
  els.results.hidden = true;
  els.summaryCards.innerHTML = '';
  els.tableBody.innerHTML = '';
  const ctx = els.timeline.getContext('2d');
  ctx.clearRect(0, 0, els.timeline.width, els.timeline.height);
}

function eventsCsv(result) {
  if (!result) return '';
  const header = ['id', 'start_seconds', 'end_seconds', 'duration_seconds', 'confidence', 'avg_dbfs', 'avg_band_ratio'];
  const rows = result.events.map(ev => [ev.id, ev.start, ev.end, ev.duration, ev.confidence, ev.avgDb, ev.avgBandRatio]);
  return toCsv([header, ...rows]);
}

function summaryCsv(result) {
  if (!result) return '';
  const rows = [
    ['app', result.app],
    ['version', result.version],
    ['generated_at', result.generatedAt],
    ['duration_seconds', result.summary.durationSeconds],
    ['duration_hours', result.summary.durationHours],
    ['snore_event_count', result.summary.snoreEventCount],
    ['snore_index_per_hour', result.summary.snoreIndexPerHour],
    ['snore_burden_percent', result.summary.snoreBurdenPercent],
    ['snore_seconds', result.summary.snoreSeconds],
    ['longest_event_seconds', result.summary.longestEventSeconds],
    ['episode_count', result.summary.episodeCount],
    ['longest_episode_seconds', result.summary.longestEpisodeSeconds],
    ['worst_hour_start_seconds', result.summary.worstHourStartSeconds],
    ['worst_hour_snore_burden_percent', result.summary.worstHourSnoreBurdenPercent],
    ['noise_floor_dbfs', result.thresholds.noiseFloorDb],
    ['threshold_dbfs', result.thresholds.thresholdDb],
    ['warnings', result.warnings.join(' | ')]
  ];
  return toCsv([['metric', 'value'], ...rows]);
}

function reportHtml(result) {
  const safe = escapeHtml(JSON.stringify(result, null, 2));
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>SnoreScope Report</title><style>body{font-family:system-ui,sans-serif;max-width:900px;margin:2rem auto;padding:0 1rem;line-height:1.55}pre{white-space:pre-wrap;background:#f4f6fa;padding:1rem;border-radius:12px;overflow:auto}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:.5rem;text-align:left}</style></head><body><h1>SnoreScope Report</h1><p>Generated ${escapeHtml(result.generatedAt)} with SnoreScope v${VERSION}. Not a medical diagnosis.</p><h2>Summary</h2><table>${Object.entries(result.summary).map(([k,v]) => `<tr><th>${escapeHtml(k)}</th><td>${escapeHtml(String(v))}</td></tr>`).join('')}</table><h2>Warnings</h2><ul>${result.warnings.map(w => `<li>${escapeHtml(w)}</li>`).join('') || '<li>None</li>'}</ul><h2>Raw JSON</h2><pre>${safe}</pre></body></html>`;
}

function toCsv(rows) {
  return rows.map(row => row.map(value => {
    const text = String(value ?? '');
    return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  }).join(',')).join('\n') + '\n';
}

function downloadJson(data, fileName) {
  if (!data) return;
  downloadText(JSON.stringify(data, null, 2), fileName, 'application/json');
}

function downloadText(text, fileName, type) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function createDemoResult() {
  const duration = 8 * 3600;
  const timeline = [];
  const events = [];
  for (let t = 0; t < duration; t += 30) {
    const inCluster = (t > 3800 && t < 7200) || (t > 14500 && t < 18400) || (t > 23200 && t < 26000);
    const db = inCluster ? -31 - Math.random() * 8 : -56 + Math.random() * 8;
    timeline.push({ start: t, end: t + 30, db, bandRatio: inCluster ? 0.72 : 0.25, score: inCluster ? 0.72 : 0.05, candidate: inCluster && Math.random() > 0.25 });
    if (inCluster && Math.random() > 0.65) {
      const start = t + Math.random() * 20;
      const dur = 0.7 + Math.random() * 1.4;
      events.push({ id: events.length + 1, start: round(start, 2), end: round(start + dur, 2), duration: round(dur, 2), confidence: round(0.62 + Math.random() * 0.28, 2), avgDb: round(db, 1), avgBandRatio: round(0.55 + Math.random() * 0.24, 2), windowCount: 2 });
    }
  }
  const snoreSeconds = events.reduce((sum, ev) => sum + ev.duration, 0);
  return {
    app: 'SnoreScope',
    version: VERSION,
    generatedAt: new Date().toISOString(),
    meta: { source: 'demo', fileName: 'demo.synthetic.wav', durationSeconds: duration, sleepers: 'one', noise: 'quiet' },
    thresholds: { sensitivity: 5, noiseFloorDb: -56, thresholdDb: -44, bandThreshold: 0.45, medianDb: -53, p90Db: -36, p95Db: -31 },
    summary: {
      durationSeconds: duration,
      durationHours: 8,
      windows: timeline.length,
      snoreEventCount: events.length,
      snoreIndexPerHour: events.length / 8,
      snoreBurdenPercent: snoreSeconds / duration * 100,
      snoreSeconds,
      longestEventSeconds: Math.max(...events.map(e => e.duration)),
      episodeCount: 3,
      longestEpisodeSeconds: 3900,
      worstHourStartSeconds: 4 * 3600,
      worstHourSnoreBurdenPercent: 2.1,
      clippedWindowPercent: 0
    },
    timeline,
    events,
    episodes: [],
    warnings: ['This is a synthetic demo result.']
  };
}

function getCss(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function formatDuration(seconds) {
  seconds = Math.max(0, Number(seconds) || 0);
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.round(seconds % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatNumber(value, places) {
  return Number(value || 0).toLocaleString(undefined, { minimumFractionDigits: places, maximumFractionDigits: places });
}

function escapeHtml(value) {
  return String(value).replace(/[&<>'"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[ch]));
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function round(value, places) {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}
