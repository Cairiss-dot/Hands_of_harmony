// =====================================================================
// HANDS OF HARMONY — MAESTRO EDITION (v3: full orchestra)
// A hand-conducted virtual orchestra
// p5.js (graphics) + ml5.js HandPose (tracking) + Web Audio API (sound)
//
//   RIGHT HAND = baton
//     downstroke ........ a beat (tempo follows you)
//     height ............ dynamics (pp → fff)
//     finger spread ..... articulation: fist = staccato, half open = portato, open = legato
//     tilt .............. tone colour (dark ↔ bright); tilt far = minor / major
//
//   LEFT HAND = cues (position picks the section)
//     height ............ the section's volume
//     fist .............. cut it off
//     one finger ........ SOLO (other sections duck)
//     pinch (OK sign) ... mute / unmute with sordino (toggle)
//     roll .............. pan the section left / right
//     push / pull ....... closer = drier, farther = more reverb
//
//   BOTH HANDS TOGETHER = TUTTI + cymbal crash
// =====================================================================

// ---------- Tunables ------------------------------------------------
const BATON_START_V    = 0.55;  // downward speed (screen heights / sec) that starts a stroke
const BATON_MIN_TRAVEL = 0.04;  // minimum stroke length (fraction of screen height)
const TUTTI_DISTANCE   = 0.14;  // hands closer than this (fraction of height) = tutti
const UI_FONT = '"Segoe UI", "Helvetica Neue", Arial, sans-serif';
const ARTN = ['STACCATO', 'PORTATO', 'LEGATO'];
const POSE_LABEL = { fist: 'CUT', point: 'SOLO', pinch: 'MUTE', open: 'OPEN' };

// ---------- Helpers -------------------------------------------------
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const mtof  = (m) => 440 * Math.pow(2, (m - 69) / 12);
const ftom  = (f) => 69 + 12 * Math.log2(f / 440);
const nowMs = () => performance.now();
const amp   = (v) => 0.1 + 0.9 * v * v;   // perceptual dynamic curve
const hum   = () => (Math.random() - 0.5) * 0.014;            // human timing wobble (s)
const jit   = (v) => clamp(v * (0.94 + Math.random() * 0.12), 0, 1.1); // velocity wobble
const fmtSigned = (v) => (v >= 0 ? '+' : '') + Math.round(v);

// ---------- App state -----------------------------------------------
let mirror = true;
let showCam = true;
let showHelp = false;
let helpUntil = 0;
let started = false;

let handPose, video;
let hands = [];
let newData = false, handsStamp = 0, lastTick = 0;
let modelStatus = 'loading';   // loading | ready | failed
let camStatus = 'idle';        // idle | starting | ready | timeout | off
let detecting = false;
let soloRole = null;
let together = false;
let lastTutti = 0;
let soloIdx = -1;
let lite = false;          // lighter audio (fewer voices) for slower computers — toggle with L
let liteAuto = false;
let startedAt = 0;

// ---------- Orchestra / music state ---------------------------------
let pieceIdx = 0;
let bpm = 96;
let beatInBar = 0;
let barCount = 0;
let chordIdx = 0;
let nextAutoBeat = 0;

const state = {
  dyn: 0.45, manualDyn: 0.45,
  art: 1, artT: 1, manualArt: 1,        // 0 = staccato … 1 = legato
  color: 0, colorT: 0, mood: 0,         // tone colour −1 … 1, mood −1 minor / 0 natural / 1 major
  root: 50, curBeat: -1, chordName: '—', bar: 0
};
const artMode = () => (state.art >= 0.66 ? 2 : state.art >= 0.33 ? 1 : 0);
const brightMul = () => Math.pow(2, state.color * 0.9);

// Sections are laid out left → right on the stage (the left hand maps onto them).
// Each section holds several instruments that play together in their own roles.
const SECTIONS = [
  { key: 'strings', name: 'STRINGS', inst: 'VIOLINS · VIOLAS · CELLOS · BASSES · PIZZICATO',
    hue: 38, rows: 4, base: 3, send: 0.30, gain: 1.00, hint: 'Q', target: 0.70, pan0: -0.60,
    eq: [['peaking', 280, 3, 0.9], ['peaking', 1100, 2.5, 1.1], ['highshelf', 5500, -5, 0.7]] },
  { key: 'woodwinds', name: 'WOODWINDS', inst: 'FLUTE · OBOE · CLARINET · BASSOON',
    hue: 150, rows: 3, base: 3, send: 0.28, gain: 1.10, hint: 'W', target: 0, pan0: -0.40,
    eq: [['peaking', 900, 2, 0.8], ['highshelf', 7000, -3, 0.7]] },
  { key: 'horns', name: 'HORNS', inst: 'FRENCH HORNS',
    hue: 85, rows: 2, base: 3, send: 0.30, gain: 1.00, hint: 'E', target: 0, pan0: -0.18,
    eq: [['peaking', 400, 3, 0.9], ['highshelf', 5000, -6, 0.7]] },
  { key: 'choir', name: 'CHOIR & ORGAN', inst: 'SOPRANO · ALTO · TENOR · BASS · PIPE ORGAN',
    hue: 330, rows: 3, base: 3, send: 0.45, gain: 0.95, hint: 'R', target: 0, pan0: 0,
    eq: [['peaking', 500, 2, 0.8], ['peaking', 3000, 2, 1.0], ['highshelf', 8000, -3, 0.7]] },
  { key: 'brass', name: 'BRASS', inst: 'TRUMPETS · TROMBONES · TUBA',
    hue: 8, rows: 3, base: 3, send: 0.22, gain: 0.90, hint: 'T', target: 0, pan0: 0.20,
    eq: [['peaking', 520, 3, 1.0], ['peaking', 1500, 3, 1.0], ['highshelf', 6000, -4, 0.7]] },
  { key: 'harp', name: 'HARP & KEYS', inst: 'HARP · PIANO · CELESTA · GLOCKENSPIEL',
    hue: 190, rows: 2, base: 2, send: 0.38, gain: 1.00, hint: 'Y', target: 0, pan0: 0.40,
    eq: [['peaking', 500, 2, 0.8], ['highshelf', 6000, -2, 0.7]] },
  { key: 'percussion', name: 'PERCUSSION', inst: 'TIMPANI · BASS DRUM · SNARE · TRIANGLE · CYMBALS',
    hue: 275, rows: 2, base: 2, send: 0.25, gain: 1.00, hint: 'U', target: 0, pan0: 0.60,
    eq: [['lowshelf', 150, 2, 0.7]] }
];
const SEC = {};
SECTIONS.forEach((s) => {
  SEC[s.key] = s;
  s.level = s.target; s.pulse = 0; s.focus = 0; s.players = [];
  s.bus = null; s.out = null; s.tone = null; s.panner = null; s.sendNode = null;
  s.duck = 1; s.muted = false; s.panOff = 0; s.wet = 1;
});

// Scores. Chord offsets are semitones above `key` (MIDI note).
const PIECES = [
  { name: 'Triumph',  sub: 'D major · 4/4',  key: 50, meter: 4, bpm: 96,
    chords: [{ n: 'D', o: 0, q: 'M' }, { n: 'A', o: 7, q: 'M' }, { n: 'Bm', o: 9, q: 'm' }, { n: 'G', o: 5, q: 'M' }],
    motifs: [[3, 4, 5, 4, 3, 2, 4, 3], [5, 4, 3, 4, 5, 3, 2, 3]], arp: [0, 1, 2, 3, 4, 5, 4, 3] },
  { name: 'Nocturne', sub: 'A minor · 4/4',  key: 45, meter: 4, bpm: 72,
    chords: [{ n: 'Am', o: 0, q: 'm' }, { n: 'F', o: 8, q: 'M' }, { n: 'C', o: 3, q: 'M' }, { n: 'G', o: 10, q: 'M' }],
    motifs: [[2, 3, 4, 3, 5, 4, 3, 2], [1, 2, 3, 5, 4, 3, 2, 1]], arp: [0, 2, 1, 3, 2, 4, 3, 5] },
  { name: 'Waltz',    sub: 'F major · 3/4',  key: 53, meter: 3, bpm: 112,
    chords: [{ n: 'F', o: 0, q: 'M' }, { n: 'Dm', o: -3, q: 'm' }, { n: 'Bb', o: 5, q: 'M' }, { n: 'C', o: 7, q: 'M' }],
    motifs: [[3, 4, 5, 4, 3, 1], [5, 3, 4, 2, 3, 4]], arp: [0, 2, 4, 3, 5, 4] },
  { name: 'Storm',    sub: 'D minor · 4/4',  key: 50, meter: 4, bpm: 132,
    chords: [{ n: 'Dm', o: 0, q: 'm' }, { n: 'Bb', o: -4, q: 'M' }, { n: 'Gm', o: 5, q: 'm' }, { n: 'A', o: 7, q: 'M' }],
    motifs: [[0, 2, 1, 3, 2, 4, 3, 5], [5, 3, 4, 2, 3, 1, 2, 0]], arp: [0, 2, 4, 5, 4, 2, 3, 1] }
];

// =====================================================================
// AUDIO ENGINE (Web Audio)
// Natural-sounding voices without sample files:
//   strings  — ensembles of bowed voices: band-limited waveform, 4 detuned players,
//              delayed vibrato, bow scoop + bow noise, body resonances on the bus
//   winds    — flute / clarinet harmonic spectra, breath noise, delayed vibrato
//   brass    — rich harmonic spectrum, lip "scoop" and filter bloom, formant EQ
//   harp     — real Karplus–Strong plucked-string physical model
//   timpani  — modal synthesis (inharmonic drum partials, pitch glide)
// plus per-note timing / velocity humanisation and a lush generated reverb.
// =====================================================================
let ctx, master, comp, reverb, reverbGain, analyser, noiseBuf, freqData;
const WAVES = {};
const ksCache = new Map();

function initAudio() {
  const AC = window.AudioContext || window.webkitAudioContext;
  ctx = new AC();

  master = ctx.createGain();
  master.gain.value = 0.6;

  comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -20;
  comp.knee.value = 24;
  comp.ratio.value = 3.5;
  comp.attack.value = 0.01;
  comp.release.value = 0.3;

  analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  analyser.smoothingTimeConstant = 0.78;
  freqData = new Uint8Array(analyser.frequencyBinCount);

  master.connect(comp);
  comp.connect(analyser);
  analyser.connect(ctx.destination);

  // Concert-hall reverb from a generated impulse response
  reverb = ctx.createConvolver();
  reverb.buffer = makeImpulse(3.4);
  reverbGain = ctx.createGain();
  reverbGain.gain.value = 0.8;
  reverb.connect(reverbGain);
  reverbGain.connect(master);

  // Shared noise buffer (breath, bow, percussion)
  const len = Math.floor(ctx.sampleRate * 4);
  noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
  const nd = noiseBuf.getChannelData(0);
  for (let i = 0; i < len; i++) nd[i] = Math.random() * 2 - 1;

  // Harmonic spectra (PeriodicWaves)
  const sawAmps = [], bassAmps = [];
  for (let n = 1; n <= 28; n++) sawAmps.push(1 / Math.pow(n, 1.08));
  for (let n = 1; n <= 14; n++) bassAmps.push(1 / Math.pow(n, 1.2));
  WAVES.string = makeWave(sawAmps);
  WAVES.bass   = makeWave(bassAmps);
  WAVES.flute  = makeWave([1, 0.28, 0.10, 0.04]);
  WAVES.clar   = makeWave([1, 0, 0.55, 0, 0.28, 0, 0.14, 0, 0.07]);
  WAVES.brass  = makeWave([1, 0.9, 0.75, 0.6, 0.48, 0.38, 0.28, 0.2, 0.14, 0.1, 0.07, 0.05]);
  WAVES.oboe    = makeWave([1, 0.9, 0.8, 0.65, 0.5, 0.36, 0.25, 0.16, 0.1, 0.06]);
  WAVES.bassoon = makeWave([1, 0.85, 0.65, 0.5, 0.38, 0.27, 0.19, 0.13, 0.09]);
  WAVES.horn    = makeWave([1, 0.62, 0.36, 0.2, 0.12, 0.07, 0.04, 0.02]);
  WAVES.trumpet = makeWave([1, 1, 0.9, 0.8, 0.65, 0.5, 0.38, 0.28, 0.2, 0.14, 0.1, 0.07, 0.05, 0.03]);
  WAVES.tuba    = makeWave([1, 0.55, 0.3, 0.17, 0.1, 0.05]);
  WAVES.organ   = makeWave([1, 0.75, 0.5, 0.45, 0, 0.3, 0, 0.15, 0, 0.1]);
  const choirAmps = [], pianoAmps = [];
  for (let n = 1; n <= 24; n++) choirAmps.push(1 / Math.pow(n, 1.2));
  for (let n = 1; n <= 16; n++) pianoAmps.push(1 / Math.pow(n, 1.25));
  WAVES.choir = makeWave(choirAmps);
  WAVES.piano = makeWave(pianoAmps);

  // One processing chain per section:
  // notes → body EQ → sordino filter → panner → level → master (+ reverb send)
  SECTIONS.forEach((s) => {
    s.bus = ctx.createGain();
    let node = s.bus;
    s.eq.forEach(([type, f, g, q]) => {
      const b = ctx.createBiquadFilter();
      b.type = type;
      b.frequency.value = f;
      b.gain.value = g;
      b.Q.value = q;
      node.connect(b);
      node = b;
    });
    s.tone = ctx.createBiquadFilter();
    s.tone.type = 'lowpass';
    s.tone.frequency.value = 18000;
    s.tone.Q.value = 0.5;
    node.connect(s.tone);

    s.panner = ctx.createStereoPanner();
    s.panner.pan.value = s.pan0;
    s.tone.connect(s.panner);

    s.out = ctx.createGain();
    s.out.gain.value = 0;
    s.panner.connect(s.out);
    s.out.connect(master);

    s.sendNode = ctx.createGain();
    s.sendNode.gain.value = s.send;
    s.out.connect(s.sendNode);
    s.sendNode.connect(reverb);
  });
}

function makeWave(amps) {
  const real = new Float32Array(amps.length + 1);
  const imag = new Float32Array(amps.length + 1);
  amps.forEach((a, i) => { imag[i + 1] = a; });
  return ctx.createPeriodicWave(real, imag);
}

// Hall impulse: pre-delay, early reflections, and a tail that darkens as it decays
function makeImpulse(seconds) {
  const rate = ctx.sampleRate;
  const len = Math.floor(rate * seconds);
  const pre = Math.floor(rate * 0.018);
  const buf = ctx.createBuffer(2, len, rate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let lp = 0;
    for (let i = pre; i < len; i++) {
      const x = (i - pre) / (len - pre);
      const env = Math.pow(1 - x, 2.4);
      const a = 0.2 + 0.75 * x;                 // more smoothing later = darker tail
      lp = a * lp + (1 - a) * (Math.random() * 2 - 1);
      d[i] = lp * env * 2.2;
    }
    [0.011, 0.019, 0.027, 0.041, 0.057, 0.073].forEach((tt, k) => {
      const idx = pre + Math.floor(rate * (tt + ch * 0.003));
      if (idx < len) d[idx] += (k % 2 ? -0.5 : 0.5) * (1 - k * 0.1);
    });
  }
  return buf;
}

// attack → hold → release envelope on an AudioParam
function envelope(param, t, peak, attack, hold, release) {
  const a = Math.min(attack, hold * 0.9);
  param.setValueAtTime(0.0001, t);
  param.linearRampToValueAtTime(peak, t + a);
  param.setValueAtTime(peak, t + hold);
  param.exponentialRampToValueAtTime(0.0001, t + hold + release);
}

// Sustained filtered noise (breath, bow hiss)
function noiseNote(bus, t, type, freq, q, dur, peak, attack, release) {
  const s = ctx.createBufferSource();
  s.buffer = noiseBuf;
  s.loop = true;
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  const g = ctx.createGain();
  envelope(g.gain, t, peak, attack, dur, release);
  s.connect(f);
  f.connect(g);
  g.connect(bus);
  s.start(t, Math.random() * 1.5);
  s.stop(t + dur + release + 0.05);
}

// Short filtered noise burst (percussion, chiff)
function noiseHit(bus, t, type, freq, q, dur, peak) {
  const s = ctx.createBufferSource();
  s.buffer = noiseBuf;
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(peak, t + 0.003);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(f);
  f.connect(g);
  g.connect(bus);
  s.start(t, Math.random() * 1.4);
  s.stop(t + dur + 0.05);
}

// --- Strings: ensembles of bowed voices (violin / viola / cello) ---
const STRING_KIND = {
  violin: { cut: 1.15, voices: [-12, -4, 5, 13], vib: 7, noise: 1.0 },
  viola:  { cut: 0.85, voices: [-10, 0, 9],      vib: 6, noise: 1.2 },
  cello:  { cut: 0.68, voices: [-8, 2, 10],      vib: 5, noise: 1.6 }
};

function stringNote(bus, t, f, dur, vel, attack, kind) {
  const K = STRING_KIND[kind || 'violin'];
  const rel = 0.45 + Math.random() * 0.1;
  const end = t + dur + rel + 0.1;
  const g = ctx.createGain();
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.Q.value = 0.4;
  const cut = (750 + vel * 2600) * brightMul() * K.cut;
  lp.frequency.setValueAtTime(cut * 0.55, t);
  lp.frequency.linearRampToValueAtTime(cut, t + attack + 0.06);
  const vcs = lite ? K.voices.slice(0, 2) : K.voices;
  envelope(g.gain, t, (0.1 / vcs.length) * amp(vel), attack, dur, rel);

  // two shared vibrato LFOs per note, delayed in (players start vibrato late)
  const lfos = [0, 1].map(() => {
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 4.9 + Math.random() * 1.3;
    const lg = ctx.createGain();
    lg.gain.setValueAtTime(0, t);
    lg.gain.linearRampToValueAtTime(dur > 0.5 ? K.vib * (0.85 + Math.random() * 0.3) : 1, t + Math.min(0.55, dur * 0.7));
    lfo.connect(lg);
    lfo.start(t);
    lfo.stop(end);
    return lg;
  });

  vcs.forEach((d, i) => {
    const o = ctx.createOscillator();
    o.setPeriodicWave(WAVES.string);
    o.frequency.value = f;
    const base = d + (Math.random() - 0.5) * 4;
    o.detune.setValueAtTime(base - 20, t);                // bow "scoop" up to pitch
    o.detune.linearRampToValueAtTime(base, t + 0.07);
    lfos[i % 2].connect(o.detune);
    o.connect(lp);
    o.start(t + Math.random() * 0.012);
    o.stop(end);
  });

  lp.connect(g);
  g.connect(bus);
  if (!lite) noiseNote(bus, t, 'bandpass', Math.min(f * 3, 7000), 1.1, 0.04, 0.007 * K.noise * amp(vel), 0.01, attack + 0.08); // bow noise
}

// --- Woodwinds: flute · clarinet · oboe · bassoon ---
const WOOD_KIND = {
  flute:    { wave: 'flute',   lo: 4500, hi: 3000, peak: 0.12,  att: 0.045, noise: 0.030, nf: 3.0, vib: 7 },
  clarinet: { wave: 'clar',    lo: 2600, hi: 3000, peak: 0.12,  att: 0.045, noise: 0.012, nf: 3.0, vib: 6 },
  oboe:     { wave: 'oboe',    lo: 2400, hi: 2600, peak: 0.075, att: 0.030, noise: 0.008, nf: 2.5, vib: 5, formant: 1300 },
  bassoon:  { wave: 'bassoon', lo: 900,  hi: 1300, peak: 0.12,  att: 0.050, noise: 0.012, nf: 3.0, vib: 3 }
};

function woodNote(bus, t, f, dur, vel, kind) {
  const K = WOOD_KIND[kind || (ftom(f) >= 78 ? 'flute' : 'clarinet')];
  const rel = 0.12, end = t + dur + rel + 0.1;
  const g = ctx.createGain();
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = (K.lo + vel * K.hi) * brightMul();
  envelope(g.gain, t, K.peak * amp(vel), K.att, dur, rel);

  const o = ctx.createOscillator();
  o.setPeriodicWave(WAVES[K.wave]);
  o.frequency.value = f;
  o.detune.setValueAtTime(-28, t);                      // soft pitch "chiff"
  o.detune.linearRampToValueAtTime(0, t + 0.05);

  const lfo = ctx.createOscillator();
  lfo.frequency.value = 5 + Math.random() * 0.6;
  const lg = ctx.createGain();
  lg.gain.setValueAtTime(0, t);
  lg.gain.linearRampToValueAtTime(dur > 0.35 ? K.vib : 0, t + Math.min(0.4, dur * 0.8));
  lfo.connect(lg);
  lg.connect(o.detune);
  lfo.start(t);
  lfo.stop(end);

  o.connect(lp);
  if (K.formant) {                                       // nasal reed resonance
    const pk = ctx.createBiquadFilter();
    pk.type = 'peaking';
    pk.frequency.value = K.formant;
    pk.gain.value = 6;
    pk.Q.value = 1.4;
    lp.connect(pk);
    pk.connect(g);
  } else {
    lp.connect(g);
  }
  g.connect(bus);
  o.start(t);
  o.stop(end);

  if (!lite) noiseNote(bus, t, 'bandpass', Math.min(f * K.nf, 8000), 0.9, dur, K.noise * amp(vel), 0.03, 0.1); // breath / reed
}

// --- Brass family: trumpet · trombone · French horn · tuba ---
const BRASS_KIND = {
  trumpet:  { wave: 'trumpet', lo: 420, top: (v) => 1500 + v * 3800, peak: 0.026, att: 0.035, scoop: -16, chiff: 0.030, vib: 5 },
  trombone: { wave: 'brass',   lo: 320, top: (v) => 900 + v * 3000,  peak: 0.034, att: 0.060, scoop: -22, chiff: 0.020, vib: 4 },
  horn:     { wave: 'horn',    lo: 260, top: (v) => 650 + v * 1700,  peak: 0.050, att: 0.110, scoop: -12, chiff: 0.006, vib: 3 },
  tuba:     { wave: 'tuba',    lo: 200, top: (v) => 420 + v * 800,   peak: 0.070, att: 0.080, scoop: -10, chiff: 0.010, vib: 0 }
};

function brassNote(bus, t, f, dur, vel, kind) {
  const K = BRASS_KIND[kind || 'trombone'];
  const rel = 0.18, end = t + dur + rel + 0.05;
  const g = ctx.createGain();
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.Q.value = 1.2;
  const top = K.top(vel) * brightMul();
  lp.frequency.setValueAtTime(K.lo, t);
  lp.frequency.exponentialRampToValueAtTime(top, t + 0.09);                                  // bloom
  lp.frequency.exponentialRampToValueAtTime(Math.max(K.lo * 1.5, top * 0.6), t + 0.09 + Math.max(0.15, dur));
  envelope(g.gain, t, K.peak * amp(vel), K.att, dur, rel);

  let lg = null;
  if (K.vib > 0) {
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 4.8 + Math.random() * 0.6;
    lg = ctx.createGain();
    lg.gain.setValueAtTime(0, t);
    lg.gain.linearRampToValueAtTime(dur > 0.6 ? K.vib : 0, t + 0.5);
    lfo.connect(lg);
    lfo.start(t);
    lfo.stop(end);
  }

  (lite ? [0] : [-3, 3]).forEach((d) => {
    const o = ctx.createOscillator();
    o.setPeriodicWave(WAVES[K.wave]);
    o.frequency.value = f;
    o.detune.setValueAtTime(d + K.scoop, t);                // lip "scoop"
    o.detune.linearRampToValueAtTime(d, t + 0.045);
    if (lg) lg.connect(o.detune);
    o.connect(lp);
    o.start(t);
    o.stop(end);
  });
  lp.connect(g);
  g.connect(bus);
  if (!lite) noiseHit(bus, t, 'bandpass', Math.min(f * 4, 6000), 1, 0.06, K.chiff * amp(vel));         // attack chiff
}

// --- Double bass ---
function bassNote(bus, t, f, dur, vel, attack) {
  const rel = 0.25, end = t + dur + rel + 0.05;
  const g = ctx.createGain();
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = (420 + vel * 500) * brightMul();
  envelope(g.gain, t, 0.12 * amp(vel), attack, dur, rel);
  const o1 = ctx.createOscillator();
  o1.setPeriodicWave(WAVES.bass);
  o1.frequency.value = f;
  const o2 = ctx.createOscillator();
  o2.type = 'sine';
  o2.frequency.value = f;
  const g2 = ctx.createGain();
  g2.gain.value = 1.2;
  o1.connect(lp);
  o2.connect(g2);
  g2.connect(lp);
  lp.connect(g);
  g.connect(bus);
  o1.start(t); o1.stop(end);
  o2.start(t); o2.stop(end);
  noiseHit(bus, t, 'lowpass', 900, 0.7, 0.05, 0.02 * amp(vel));                          // bow thump
}

// --- Plucked strings: Karplus–Strong physical model, rendered once per pitch and cached ---
function ksBuffer(N, sr, freq, t60) {
  const key = N + '@' + sr + '@' + (t60 || 0);
  if (ksCache.has(key)) return ksCache.get(key);
  const T60 = t60 || clamp(2.8 - freq / 600, 0.9, 2.6);
  const len = Math.floor(sr * Math.min(2.6, T60 * 1.25 + 0.25));
  const buf = ctx.createBuffer(1, len, sr);
  const d = buf.getChannelData(0);

  // excitation: noise smoothed by a pluck-position comb
  const ex = new Float32Array(N);
  let prev = 0;
  for (let i = 0; i < N; i++) { prev = 0.55 * prev + 0.45 * (Math.random() * 2 - 1); ex[i] = prev; }
  const pp = Math.max(1, Math.floor(N * 0.17));
  for (let i = 0; i < N; i++) d[i] = ex[i] - 0.6 * ex[(i + pp) % N];

  const decay = Math.pow(10, -3 / (T60 * freq));
  for (let i = N; i < len; i++) d[i] = 0.5 * (d[i - N] + d[i - N - 1 >= 0 ? i - N - 1 : 0]) * decay;

  let peak = 0;
  for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(d[i]));
  const sc = 0.9 / (peak || 1);
  for (let i = 0; i < len; i++) d[i] *= sc;
  const fade = Math.min(len, Math.floor(sr * 0.12));
  for (let i = 0; i < fade; i++) d[len - 1 - i] *= i / fade;

  ksCache.set(key, buf);
  return buf;
}

function harpNote(bus, t, f, vel) {
  const sr = ctx.sampleRate;
  const N = Math.max(2, Math.round(sr / f - 0.5));
  const actual = sr / (N + 0.5);
  const s = ctx.createBufferSource();
  s.buffer = ksBuffer(N, sr, actual);
  s.playbackRate.value = f / actual;                      // exact tuning
  const g = ctx.createGain();
  g.gain.value = 0.34 * amp(vel);
  s.connect(g);
  g.connect(bus);
  s.start(t);
}

// Pizzicato: the same plucked-string model, but short and darker
function pizzNote(bus, t, f, vel) {
  const sr = ctx.sampleRate;
  const N = Math.max(2, Math.round(sr / f - 0.5));
  const actual = sr / (N + 0.5);
  const s = ctx.createBufferSource();
  s.buffer = ksBuffer(N, sr, actual, 0.45);
  s.playbackRate.value = f / actual;
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = (2200 + vel * 2500) * brightMul();
  const g = ctx.createGain();
  g.gain.value = 0.3 * amp(vel);
  s.connect(lp);
  lp.connect(g);
  g.connect(bus);
  s.start(t);
}

// --- Celesta / glockenspiel bells ---
function bell(bus, t, f, vel, scale) {
  const sc = scale || 1;
  [[1, 0.14, 2.2], [2.76, 0.06, 1.1], [5.4, 0.03, 0.5]].forEach(([mult, a, dec]) => {
    const d = dec * sc;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(a * amp(vel), t + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, t + d);
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.value = f * mult;
    o.connect(g);
    g.connect(bus);
    o.start(t);
    o.stop(t + d + 0.1);
  });
}

function glockNote(bus, t, f, vel) {
  bell(bus, t, f, vel, 0.45);
  noiseHit(bus, t, 'bandpass', 6500, 1.2, 0.02, 0.02 * amp(vel));   // mallet click
}

// --- Timpani: modal synthesis (inharmonic membrane partials) ---
function timpani(bus, t, f, vel) {
  const base = f * (2 / 3);   // the 1.5× partial carries the perceived pitch
  [[1, 0.5, 1.0], [1.5, 1, 1.6], [1.99, 0.5, 1.1], [2.44, 0.3, 0.8], [2.9, 0.15, 0.5], [3.4, 0.08, 0.35]]
    .forEach(([ratio, a, dec]) => {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.setValueAtTime(base * ratio * 1.18, t);
      o.frequency.exponentialRampToValueAtTime(base * ratio, t + 0.09);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.28 * a * amp(vel), t + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dec);
      o.connect(g);
      g.connect(bus);
      o.start(t);
      o.stop(t + dec + 0.05);
    });
  noiseHit(bus, t, 'lowpass', 900, 0.7, 0.06, 0.18 * amp(vel));   // mallet
}

function snareTick(bus, t, vel) {
  noiseHit(bus, t, 'highpass', 2500, 0.7, 0.09, 0.1 * amp(vel));
  noiseHit(bus, t, 'bandpass', 220, 1.5, 0.07, 0.05 * amp(vel));
}

function cymbal(bus, t, vel) {
  noiseHit(bus, t, 'highpass', 6000, 0.7, 2.6, 0.18 * amp(vel));
  noiseHit(bus, t, 'bandpass', 9500, 1.2, 1.6, 0.09 * amp(vel));
  noiseHit(bus, t, 'bandpass', 4200, 2.0, 1.2, 0.05 * amp(vel));
}

// --- Piano: bright harmonic spectrum whose upper partials fade first, plus hammer noise ---
function pianoNote(bus, t, f, vel) {
  const decay = clamp(3.2 - f / 500, 1.1, 3.0);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(0.11 * amp(vel), t + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.setValueAtTime((1500 + vel * 6000) * brightMul(), t);
  lp.frequency.exponentialRampToValueAtTime(Math.max(500, f * 2), t + decay * 0.7);
  (lite ? [0] : [-1.8, 1.8]).forEach((d) => {            // two slightly detuned strings
    const o = ctx.createOscillator();
    o.setPeriodicWave(WAVES.piano);
    o.frequency.value = f;
    o.detune.value = d;
    o.connect(lp);
    o.start(t);
    o.stop(t + decay + 0.1);
  });
  lp.connect(g);
  g.connect(bus);
  noiseHit(bus, t, 'bandpass', 1800, 0.9, 0.03, 0.03 * amp(vel));   // hammer
}

// --- Choir: glottal-style source through vowel formants (ah / oh / oo / eh) ---
const VOWELS = {
  a: [800, 1150, 2900],
  o: [450, 800, 2830],
  u: [325, 700, 2530],
  e: [400, 1600, 2700]
};

function choirNote(bus, t, f, dur, vel, attack, scale, vowel) {
  const rel = 0.4, end = t + dur + rel + 0.1;
  const g = ctx.createGain();
  envelope(g.gain, t, 0.045 * amp(vel), attack, dur, rel);

  const src = ctx.createGain();
  const lfo = ctx.createOscillator();
  lfo.frequency.value = 5.2 + Math.random() * 0.8;
  const lg = ctx.createGain();
  lg.gain.setValueAtTime(0, t);
  lg.gain.linearRampToValueAtTime(dur > 0.5 ? 14 : 3, t + Math.min(0.6, dur * 0.7));
  lfo.connect(lg);
  lfo.start(t);
  lfo.stop(end);

  (lite ? [0] : [-7, 6]).forEach((d) => {                 // two voices per part = a small section
    const o = ctx.createOscillator();
    o.setPeriodicWave(WAVES.choir);
    o.frequency.value = f;
    o.detune.value = d;
    lg.connect(o.detune);
    o.connect(src);
    o.start(t);
    o.stop(end);
  });

  const F = VOWELS[vowel || 'a'];
  const Q = [5, 6, 8];
  const makeup = [4, 3, 1.6];
  F.forEach((fc, i) => {
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = fc * scale;
    bp.Q.value = Q[i];
    const bg = ctx.createGain();
    bg.gain.value = makeup[i];
    src.connect(bp);
    bp.connect(bg);
    bg.connect(g);
  });
  g.connect(bus);
  if (!lite) noiseNote(bus, t, 'bandpass', 2600, 0.8, dur, 0.006 * amp(vel), attack, 0.2);   // breath
}

// --- Pipe organ: drawbar-style spectrum with a slow tremulant ---
function organNote(bus, t, f, dur, vel, attack) {
  const rel = 0.25, end = t + dur + rel + 0.1;
  const g = ctx.createGain();
  envelope(g.gain, t, 0.05 * amp(vel), attack || 0.04, dur, rel);
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 3500 * brightMul();
  const o = ctx.createOscillator();
  o.setPeriodicWave(WAVES.organ);
  o.frequency.value = f;
  const trem = ctx.createOscillator();
  trem.frequency.value = 5.8;
  const tg = ctx.createGain();
  tg.gain.value = 0.004;
  trem.connect(tg);
  tg.connect(g.gain);
  trem.start(t);
  trem.stop(end);
  o.connect(lp);
  lp.connect(g);
  g.connect(bus);
  o.start(t);
  o.stop(end);
  noiseHit(bus, t, 'bandpass', Math.min(f * 4, 6000), 1.2, 0.05, 0.012 * amp(vel));   // pipe chiff
}

// --- Bass drum ---
function bassDrum(bus, t, vel) {
  const o = ctx.createOscillator();
  o.type = 'sine';
  o.frequency.setValueAtTime(140, t);
  o.frequency.exponentialRampToValueAtTime(48, t + 0.12);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(0.55 * amp(vel), t + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
  o.connect(g);
  g.connect(bus);
  o.start(t);
  o.stop(t + 0.65);
  noiseHit(bus, t, 'lowpass', 2000, 0.7, 0.03, 0.12 * amp(vel));
}

// --- Triangle ---
function triangleHit(bus, t, vel) {
  [[4800, 0.05, 1.4], [7300, 0.03, 1.0], [11000, 0.02, 0.6]].forEach(([fr, a, dec]) => {
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.value = fr;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(a * amp(vel), t + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dec);
    o.connect(g);
    g.connect(bus);
    o.start(t);
    o.stop(t + dec + 0.05);
  });
  noiseHit(bus, t, 'highpass', 8000, 0.7, 0.04, 0.03 * amp(vel));
}

// =====================================================================
// CONDUCTING / SCHEDULING
// =====================================================================
function isOn(s) {
  return s.bus && (s.level > 0.015 || s.target > 0.015);
}

function queuePulse(s, delay, strength) {
  if (visEvents.length > 240) return;
  visEvents.push({ sec: s, at: ctx.currentTime + delay, strength });
}

function triggerBeat(accent, source) {
  if (!ctx || ctx.state !== 'running') return;

  const P = PIECES[pieceIdx];
  const spb = 60 / bpm;
  const t = ctx.currentTime + 0.03;
  const beat = beatInBar;

  if (beat === 0) {
    chordIdx = barCount % P.chords.length;
    barCount++;
  }
  const barNum = Math.max(0, barCount - 1);
  const ch = P.chords[chordIdx];
  const q = state.mood < 0 ? 'm' : state.mood > 0 ? 'M' : ch.q;   // tilt far = minor / major
  const root = P.key + ch.o;
  const third = q === 'm' ? 3 : 4;
  const tones = [0, third, 7, 12, 12 + third, 19];
  const mode = artMode();                                          // 0 staccato · 1 portato · 2 legato
  const dyn = state.dyn;
  const v = clamp(dyn * (0.8 + 0.4 * accent), 0.05, 1);
  const barDur = spb * P.meter;
  const holdDur = barDur * 0.97;
  const motif = P.motifs[barNum % P.motifs.length];
  // the choir's vowel follows the tone colour: dark = "oo", neutral = "ah", bright = "eh"
  const vowel = state.color < -0.4 ? 'u' : state.color < -0.1 ? 'o' : state.color < 0.35 ? 'a' : 'e';

  state.root = root;
  state.curBeat = beat;
  state.chordName = ch.n.replace(/m$/, '') + (q === 'm' ? 'm' : '');
  state.bar = barNum + 1;

  // ---- STRINGS: violins, violas, cellos, basses (staccato = pizzicato) ----
  const S = SEC.strings;
  if (isOn(S)) {
    const cellos = [root, root + 7];
    const violas = [root + 12 + third];
    const violins = [root + 19, root + 24];
    const bf = root - 12;
    const sv = (x) => jit(v * x);

    if (mode === 2) {
      if (beat === 0) {
        const att = 0.12 + spb * 0.15;
        cellos.forEach((m, i) => stringNote(S.bus, t + i * 0.01 + hum(), mtof(m), holdDur, sv(1), att, 'cello'));
        violas.forEach((m) => stringNote(S.bus, t + 0.014 + hum(), mtof(m), holdDur, sv(1), att, 'viola'));
        violins.forEach((m, i) => stringNote(S.bus, t + 0.02 + i * 0.01 + hum(), mtof(m), holdDur, sv(i ? 0.8 : 1), att, 'violin'));
        queuePulse(S, 0, 1);
      }
      // a soaring violin line on the strong beats once the dynamics open up
      if (dyn > 0.35 && (beat === 0 || (P.meter === 4 && beat === 2))) {
        const lead = root + 12 + tones[motif[(beat * 2) % motif.length]];
        stringNote(S.bus, t + 0.01 + hum(), mtof(lead), spb * (P.meter === 4 ? 2 : P.meter) * 0.95, sv(0.9), 0.1, 'violin');
        queuePulse(S, 0, 0.7);
      }
      if (beat === 0) bassNote(S.bus, t, mtof(bf), spb * (P.meter === 4 ? 2 : P.meter) * 0.96, v, 0.06);
      else if (P.meter === 4 && beat === 2) bassNote(S.bus, t, mtof(bf + 7), spb * 2 * 0.96, v * 0.85, 0.06);
    } else if (mode === 1) {
      const d = spb * 0.95;
      const w = beat === 0 ? 1 : 0.78;
      cellos.forEach((m) => stringNote(S.bus, t + hum(), mtof(m), d, sv(w), 0.05, 'cello'));
      violas.forEach((m) => stringNote(S.bus, t + hum(), mtof(m), d, sv(w), 0.05, 'viola'));
      violins.forEach((m) => stringNote(S.bus, t + hum(), mtof(m), d, sv(w), 0.05, 'violin'));
      bassNote(S.bus, t, mtof(beat === 2 ? bf + 7 : bf), spb * 0.85, v * w, 0.04);
      queuePulse(S, 0, beat === 0 ? 1 : 0.6);
    } else {
      const w = beat === 0 ? 1 : 0.78;
      cellos.concat(violas, violins).forEach((m) => pizzNote(S.bus, t + hum(), mtof(m), sv(w)));
      pizzNote(S.bus, t, mtof(beat === 2 ? bf + 7 : bf), sv(0.9));
      queuePulse(S, 0, beat === 0 ? 1 : 0.6);
    }
  }

  // ---- WOODWINDS: flute / oboe / clarinet melody + bassoon bass line ----
  const W = SEC.woodwinds;
  if (isOn(W)) {
    const wd = [spb * 0.18, spb * 0.4, spb * 0.55][mode];
    for (let k = 0; k < 2; k++) {
      const e = beat * 2 + k;
      const m = root + 12 + tones[motif[e % motif.length]];
      const when = t + k * spb / 2 + hum();
      const kind = m >= 80 ? 'flute' : (barNum % 2 === 0 ? 'oboe' : 'clarinet');
      woodNote(W.bus, when, mtof(m), wd, jit(v * (k ? 0.8 : 1)), kind);
      queuePulse(W, when - t, 0.7);
    }
    let bn = root - 12;
    while (bn < 36) bn += 12;
    const bd = mode === 1 ? spb * 0.85 : spb * 0.3;
    if (beat === 0) woodNote(W.bus, t + hum(), mtof(bn), mode === 2 ? spb * (P.meter === 4 ? 2 : 3) * 0.95 : bd, jit(v * 0.9), 'bassoon');
    else if (P.meter === 4 && beat === 2) woodNote(W.bus, t + hum(), mtof(bn + 7), mode === 2 ? spb * 2 * 0.95 : bd, jit(v * 0.75), 'bassoon');
  }

  // ---- FRENCH HORNS: warm sustained harmony ----
  const Hn = SEC.horns;
  if (isOn(Hn)) {
    const hn = [root + 7, root + 12, root + 12 + third, root + 19];
    if (mode === 2) {
      if (beat === 0) {
        hn.forEach((m, i) => brassNote(Hn.bus, t + i * 0.012 + hum(), mtof(m), holdDur, jit(v * (i === 3 ? 0.8 : 1)), 'horn'));
        queuePulse(Hn, 0, 1);
      }
    } else if (mode === 1) {
      hn.forEach((m) => brassNote(Hn.bus, t + hum(), mtof(m), spb * 0.9, jit(v * (beat === 0 ? 1 : 0.75)), 'horn'));
      queuePulse(Hn, 0, 0.7);
    } else {
      hn.forEach((m) => brassNote(Hn.bus, t + hum(), mtof(m), spb * 0.28, jit(v * (beat === 0 ? 1 : 0.7)), 'horn'));
      if (dyn > 0.5) hn.forEach((m) => brassNote(Hn.bus, t + spb / 2 + hum(), mtof(m), spb * 0.2, jit(v * 0.55), 'horn'));
      queuePulse(Hn, 0, 0.8);
    }
  }

  // ---- CHOIR & ORGAN ----
  const Ch = SEC.choir;
  if (isOn(Ch)) {
    let cb = root;
    while (cb < 40) cb += 12;
    const voices = [[cb, 0.86], [root + 7, 0.93], [root + 12 + third, 1.04], [root + 19, 1.14]];   // B · T · A · S
    if (mode === 2) {
      if (beat === 0) {
        const att = 0.22 + spb * 0.1;
        voices.forEach(([m, sc], i) => choirNote(Ch.bus, t + i * 0.015 + hum(), mtof(m), holdDur, jit(v * (i === 0 ? 0.9 : 1)), att, sc, vowel));
        queuePulse(Ch, 0, 1);
      }
    } else if (mode === 1) {
      voices.forEach(([m, sc]) => choirNote(Ch.bus, t + hum(), mtof(m), spb * 0.9, jit(v * (beat === 0 ? 1 : 0.75)), 0.08, sc, 'a'));
      queuePulse(Ch, 0, 0.7);
    } else {
      voices.forEach(([m, sc]) => choirNote(Ch.bus, t + hum(), mtof(m), spb * 0.25, jit(v * (beat === 0 ? 1 : 0.75)), 0.012, sc, 'a'));
      noiseHit(Ch.bus, t, 'bandpass', 3200, 0.8, 0.05, 0.02 * amp(v));   // "ha" aspirate
      queuePulse(Ch, 0, 0.8);
    }
    if (dyn > 0.3 && (mode !== 2 || beat === 0)) {
      const od = mode === 2 ? holdDur : mode === 1 ? spb * 0.9 : spb * 0.3;
      organNote(Ch.bus, t + hum(), mtof(root - 12), od, jit(v * 0.8), mode === 2 ? 0.06 : 0.02);
    }
    if (dyn > 0.62 && mode === 2 && beat === 0) {
      [root + 12, root + 12 + third, root + 19].forEach((m) => organNote(Ch.bus, t + hum(), mtof(m), holdDur, jit(v * 0.6), 0.08));
    }
  }

  // ---- BRASS: trumpets, trombones, tuba ----
  const B = SEC.brass;
  if (isOn(B)) {
    const stab = (vel, d, second) => {
      [root + 12 + third, root + 19].forEach((m) => brassNote(B.bus, t + 0.004 + hum() * 0.5, mtof(m), d, jit(vel), 'trumpet'));
      [root, root + 7, root + 12].forEach((m) => brassNote(B.bus, t + 0.006 + hum() * 0.5, mtof(m), d, jit(vel), 'trombone'));
      brassNote(B.bus, t + 0.008, mtof(second ? root - 5 : root - 12), d, jit(vel), 'tuba');
      queuePulse(B, 0, vel);
    };
    if (beat === 0) {
      stab(v, [spb * 0.35, spb * 1.0, spb * 1.7][mode], false);
      // trumpet fanfare when playing loudly
      if (dyn > 0.8 && mode !== 0) {
        brassNote(B.bus, t + spb * 0.5, mtof(root + 19), spb * 0.2, jit(v * 0.8), 'trumpet');
        brassNote(B.bus, t + spb * 0.75, mtof(root + 24), spb * 0.5, jit(v * 0.85), 'trumpet');
      }
    } else if ((P.meter === 4 && beat === 2) || dyn > 0.72) {
      stab(v * 0.65, [spb * 0.3, spb * 0.6, spb * 0.9][mode], true);
    }
  }

  // ---- HARP & KEYS: harp arpeggios, piano chords, celesta and glockenspiel sparkle ----
  const H = SEC.harp;
  if (isOn(H)) {
    for (let k = 0; k < 2; k++) {
      const e = beat * 2 + k;
      const when = t + k * spb / 2 + hum();
      harpNote(H.bus, when, mtof(root + tones[P.arp[e % P.arp.length]]), jit(v * (k ? 0.7 : 1)));
      queuePulse(H, when - t, 0.6);
      if (k === 1 && dyn > 0.55) {
        const gm = root + 24 + tones[motif[e % motif.length]];
        glockNote(H.bus, when, mtof(gm), jit(v * 0.7));
      }
    }
    if (beat === 0 || (P.meter === 4 && beat === 2)) {
      const pv = jit(v * (beat === 0 ? 0.75 : 0.55));
      [root + 12, root + 12 + third, root + 19].forEach((m, i) => pianoNote(H.bus, t + i * 0.008 + hum(), mtof(m), pv));
      if (beat === 0) pianoNote(H.bus, t + hum(), mtof(root - 12), pv);
    }
    if (beat === 0 && dyn > 0.5) bell(H.bus, t, mtof(root + 24 + third), v);
    if (P.meter === 4 && beat === 2 && dyn > 0.8) bell(H.bus, t, mtof(root + 31), v * 0.8);
  }

  // ---- PERCUSSION: timpani, bass drum, snare, triangle, cymbals ----
  const Pc = SEC.percussion;
  if (isOn(Pc)) {
    let tm = root - 12;
    while (tm < 40) tm += 12;
    if (beat === 0) {
      timpani(Pc.bus, t, mtof(tm), jit(v));
      if (dyn > 0.7) bassDrum(Pc.bus, t, jit(v));
      queuePulse(Pc, 0, 1);
    } else if (P.meter === 4 && beat === 2) {
      timpani(Pc.bus, t, mtof(tm + 7), jit(v * 0.65));
      if (dyn > 0.85) bassDrum(Pc.bus, t, jit(v * 0.7));
      queuePulse(Pc, 0, 0.7);
    } else if (dyn > 0.5) {
      snareTick(Pc.bus, t, v * 0.6);
      queuePulse(Pc, 0, 0.4);
    }
    if (dyn > 0.55) snareTick(Pc.bus, t + spb / 2, v * 0.4);
    if (dyn > 0.35 && beat % 2 === 1) triangleHit(Pc.bus, t + spb / 2, v * 0.6);
    if (dyn > 0.93 && beat === 0 && chordIdx === 0) cymbal(Pc.bus, t, v);
  }

  beatInBar = (beat + 1) % P.meter;
  podiumPulse = 1;
}

function tutti() {
  if (!ctx || ctx.state !== 'running') return;
  const now = nowMs();
  if (now - lastTutti < 1500) return;
  lastTutti = now;

  SECTIONS.forEach((s) => { s.target = Math.max(s.target, 0.85); s.muted = false; });
  state.dyn = Math.max(state.dyn, 0.95);

  const t = ctx.currentTime + 0.01;
  cymbal(master, t, 1);
  let tm = state.root - 12;
  while (tm < 40) tm += 12;
  timpani(master, t, mtof(tm), 1);

  flash = 1;
  SECTIONS.forEach((s) => spawnPuff(s, 10, 1));
  ripples.push({ x: cx, y: cy, r: 10, a: 1, hue: 45, speed: 16 });
}

function setPiece(i) {
  pieceIdx = i;
  const P = PIECES[i];
  bpm = P.bpm;
  beatInBar = 0;
  barCount = 0;
  chordIdx = 0;
  state.chordName = P.chords[0].n;
  state.curBeat = -1;
  baton.intervals = [];
  flash = Math.max(flash, 0.25);
}

// =====================================================================
// HAND TRACKING
// =====================================================================
const baton = {
  active: false, was: false, tx: 0, ty: 0, x: 0, y: 0,
  vy: 0, down: false, startY: 0, peak: 0, downSince: 0,
  lastBeat: 0, trail: [], intervals: [], lastNy: 0, hasLast: false, roll: 0, pose: 'open'
};
const cue = {
  active: false, was: false, tx: 0, ty: 0, x: 0, y: 0,
  zone: -1, pending: -1, since: 0, pose: 'open', lastPose: 'open', lastPinch: 0,
  roll: 0, depth: 0, depthRef: 0
};
const viz = { cue: { pts: null, tgt: null, alpha: 0 }, baton: { pts: null, tgt: null, alpha: 0 } };
const poseHist = { cue: [], baton: [] };

const BONES = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],
               [9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];
const TIPS = [4, 8, 12, 16, 20];
const FINGERS = [[5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]];

function gotHands(results) {
  hands = results;
  handsStamp = nowMs();
  newData = true;
}

function videoW() { return (video && video.elt && video.elt.videoWidth) || 640; }
function videoH() { return (video && video.elt && video.elt.videoHeight) || 480; }

// "cover" mapping: camera image fills the window, hands are mapped the same way
function viewTransform() {
  const vw = videoW(), vh = videoH();
  const s = Math.max(width / vw, height / vh);
  return { vw, vh, s, ox: (width - vw * s) / 2, oy: (height - vh * s) / 2 };
}

function toScreen(x, y, T) {
  const xx = mirror ? T.vw - x : x;
  return { x: xx * T.s + T.ox, y: y * T.s + T.oy };
}

// ratio of fingertip reach to palm length: ≈1.0–1.3 fist, ≈1.9–2.2 open hand
function openness(kp) {
  const palm = Math.hypot(kp[0].x - kp[9].x, kp[0].y - kp[9].y) || 1;
  let sum = 0;
  for (const i of [8, 12, 16, 20]) sum += Math.hypot(kp[0].x - kp[i].x, kp[0].y - kp[i].y) / palm;
  return sum / 4;
}

// Finger-by-finger pose, roll angle and distance-to-camera estimate
function analyzeHand(kp, pts, vh) {
  const d = (a, b) => Math.hypot(kp[a].x - kp[b].x, kp[a].y - kp[b].y);
  const palm = d(0, 9) || 1;
  const ext = FINGERS.map(([m, p, dd, t]) => d(0, t) > d(0, p) * 1.15);   // index, middle, ring, pinky
  const fingers = ext.filter(Boolean).length;
  const pinchR = d(4, 8) / palm;
  const okSign = pinchR < 0.38 && (ext[1] + ext[2] + ext[3] >= 2);
  let pose = 'open';
  if (okSign) pose = 'pinch';
  else if (fingers === 0) pose = 'fist';
  else if (fingers === 1 && ext[0]) pose = 'point';
  const roll = Math.atan2(pts[9].x - pts[0].x, -(pts[9].y - pts[0].y)) * 180 / Math.PI;
  const depth = palm / vh;
  return { ext, fingers, pinchR, pose, roll, depth };
}

function votePose(role, raw) {
  const h = poseHist[role];
  h.push(raw);
  if (h.length > 5) h.shift();
  const counts = {};
  let best = raw, bc = 0;
  for (const p of h) {
    counts[p] = (counts[p] || 0) + 1;
    if (counts[p] > bc) { bc = counts[p]; best = p; }
  }
  return best;
}

function maybeStartDetection() {
  if (detecting || !handPose || !video || camStatus !== 'ready') return;
  if (!video.elt.videoWidth) return;
  handPose.detectStart(video, gotHands);
  detecting = true;
}

function updateTracking() {
  const now = nowMs();
  if (now - handsStamp > 700) {
    baton.active = false;
    cue.active = false;
    baton.down = false;
    baton.hasLast = false;
    viz.baton.tgt = null;
    viz.cue.tgt = null;
    soloIdx = -1;
  }
  if (!newData) return;
  newData = false;

  const dt = clamp((now - lastTick) / 1000, 0.01, 0.25);
  lastTick = now;
  const T = viewTransform();

  const list = [];
  for (const h of hands) {
    const kp = h.keypoints;
    if (!kp || kp.length < 21) continue;
    const pts = kp.map((k) => toScreen(k.x, k.y, T));
    const palm = { x: (pts[0].x + pts[9].x) / 2, y: (pts[0].y + pts[9].y) / 2 };
    list.push(Object.assign(
      { pts, palm, nx: palm.x / width, ny: palm.y / height, open: openness(kp) },
      analyzeHand(kp, pts, T.vh)
    ));
  }

  baton.active = false;
  cue.active = false;
  viz.baton.tgt = null;
  viz.cue.tgt = null;
  soloIdx = -1;

  if (!list.length) {
    baton.down = false;
    baton.hasLast = false;
    together = false;
    return;
  }

  let cueHand = null, batonHand = null;
  if (list.length >= 2) {
    list.sort((a, b) => a.nx - b.nx);
    cueHand = list[0];
    batonHand = list[list.length - 1];
  } else {
    const h = list[0];
    if (soloRole === 'cue' && h.nx < 0.56) cueHand = h;
    else if (soloRole === 'baton' && h.nx > 0.44) batonHand = h;
    else if (h.nx < 0.5) { cueHand = h; soloRole = 'cue'; }
    else { batonHand = h; soloRole = 'baton'; }
  }

  if (cueHand) updateCue(cueHand, now);
  if (batonHand) updateBaton(batonHand, now, dt);
  else { baton.down = false; baton.hasLast = false; }

  if (cueHand && batonHand) {
    const d = Math.hypot(cueHand.palm.x - batonHand.palm.x, cueHand.palm.y - batonHand.palm.y) / height;
    const tog = d < TUTTI_DISTANCE;
    if (tog && !together) tutti();
    together = tog;
  } else {
    together = false;
  }

  viz.cue.tgt = cueHand ? cueHand.pts : null;
  viz.baton.tgt = batonHand ? batonHand.pts : null;
}

function updateCue(h, now) {
  cue.active = true;
  cue.tx = h.palm.x;
  cue.ty = h.palm.y;
  cue.pose = votePose('cue', h.pose);
  cue.roll = h.roll;
  cue.depth = h.depth;
  cue.depthRef = cue.depthRef ? cue.depthRef * 0.997 + h.depth * 0.003 : h.depth;

  // Which section is the hand over? (hysteresis + dwell so sweeping past doesn't change levels)
  const n = SECTIONS.length;
  let z = h.nx * n;
  if (cue.zone >= 0 && z > cue.zone - 0.12 && z < cue.zone + 1.12) z = cue.zone;
  else z = clamp(Math.floor(z), 0, n - 1);
  if (z !== cue.pending) { cue.pending = z; cue.since = now; }
  if (now - cue.since > 150) cue.zone = cue.pending;

  if (cue.zone >= 0) {
    const s = SECTIONS[cue.zone];

    // fist = cut, any other pose = height sets volume
    s.target = cue.pose === 'fist' ? 0 : clamp(map(h.ny, 0.88, 0.2, 0.06, 1), 0.06, 1);

    if (cue.pose !== 'fist') {
      // roll the hand to pan the section (with a dead zone, the offset persists)
      if (Math.abs(h.roll) > 16) s.panOff = clamp(Math.sign(h.roll) * (Math.abs(h.roll) - 16) / 30, -1, 1);
      // push / pull the hand: farther than usual = more reverb, closer = drier
      const rel = cue.depthRef / Math.max(h.depth, 0.001);
      if (Math.abs(rel - 1) > 0.2) s.wet = clamp(rel * rel, 0.25, 2.2);
    }

    // pinch (OK sign) toggles the sordino, once per pinch
    if (cue.pose === 'pinch' && cue.lastPose !== 'pinch' && now - cue.lastPinch > 700) {
      s.muted = !s.muted;
      cue.lastPinch = now;
      ripples.push({ x: cue.tx, y: cue.ty, r: 6, a: 0.9, hue: s.hue, speed: 5 });
    }
    // one finger = solo
    if (cue.pose === 'point') soloIdx = cue.zone;
  }
  cue.lastPose = cue.pose;
}

function updateBaton(h, now, dt) {
  baton.active = true;
  baton.tx = h.palm.x;
  baton.ty = h.palm.y;
  baton.pose = votePose('baton', h.pose);
  baton.roll = h.roll;

  // finger spread → articulation, tilt → colour / mood
  state.artT = clamp(map(h.open, 1.2, 1.9, 0, 1), 0, 1);
  state.colorT = clamp(h.roll / 35, -1, 1);
  if (h.roll > 38) state.mood = 1;
  else if (h.roll < -38) state.mood = -1;
  else if (Math.abs(h.roll) < 22) state.mood = 0;

  // downstroke detection
  const ny = h.ny;
  if (!baton.hasLast) { baton.lastNy = ny; baton.hasLast = true; baton.vy = 0; }
  const vy = (ny - baton.lastNy) / dt;
  baton.lastNy = ny;
  baton.vy += (vy - baton.vy) * 0.55;

  if (!baton.down) {
    if (baton.vy > BATON_START_V && now - baton.lastBeat > 220) {
      baton.down = true;
      baton.startY = ny - baton.vy * dt;
      baton.peak = baton.vy;
      baton.downSince = now;
    }
  } else {
    baton.peak = Math.max(baton.peak, baton.vy);
    if (baton.vy < 0.15) {
      baton.down = false;
      if (ny - baton.startY > BATON_MIN_TRAVEL) fireBaton(baton.peak, now);
    } else if (now - baton.downSince > 900) {
      baton.down = false;
    }
  }
}

function fireBaton(peak, now) {
  if (baton.lastBeat) {
    const iv = now - baton.lastBeat;
    if (iv < 1800) {
      baton.intervals.push(iv);
      if (baton.intervals.length > 4) baton.intervals.shift();
      const avg = baton.intervals.reduce((a, b) => a + b, 0) / baton.intervals.length;
      bpm = clamp(60000 / avg, 46, 176);
    } else {
      baton.intervals.length = 0;
    }
  }
  baton.lastBeat = now;
  nextAutoBeat = now + 60000 / bpm;

  const accent = clamp(peak / 2.2, 0.25, 1);
  triggerBeat(accent, 'baton');
  ripples.push({ x: baton.x || baton.tx, y: baton.y || baton.ty, r: 8, a: 0.9, hue: 45, speed: 7 });
  if (showHelp && helpUntil) helpUntil = Math.min(helpUntil, now + 6000);
}

// ---------- Per-frame conducting logic ------------------------------
function updateConducting() {
  const now = nowMs();

  // The orchestra keeps time by itself if the baton stops
  if (now >= nextAutoBeat) {
    const spbMs = 60000 / bpm;
    const batonRecent = baton.lastBeat && (now - baton.lastBeat) < spbMs * 2.2;
    if (!batonRecent) triggerBeat(0.55, 'auto');
    nextAutoBeat = now + spbMs;
  }

  if (baton.active) {
    if (!baton.was) { baton.x = baton.tx; baton.y = baton.ty; }
    baton.x += (baton.tx - baton.x) * 0.45;
    baton.y += (baton.ty - baton.y) * 0.45;
    baton.trail.push({ x: baton.x, y: baton.y });
  } else if (baton.trail.length) {
    baton.trail.shift();
  }
  if (baton.trail.length > 26) baton.trail.shift();
  baton.was = baton.active;

  if (cue.active) {
    if (!cue.was) { cue.x = cue.tx; cue.y = cue.ty; }
    cue.x += (cue.tx - cue.x) * 0.4;
    cue.y += (cue.ty - cue.y) * 0.4;
  }
  cue.was = cue.active;

  // Dynamics, articulation and colour (hand values, or keyboard fallbacks)
  const tgtDyn = baton.active
    ? clamp(map(baton.y / height, 0.85, 0.12, 0.08, 1.0), 0.05, 1)
    : state.manualDyn;
  state.dyn += (tgtDyn - state.dyn) * 0.07;
  state.art += ((baton.active ? state.artT : state.manualArt) - state.art) * 0.2;
  state.color += ((baton.active ? state.colorT : state.mood * 0.6) - state.color) * 0.1;

  if (ctx) {
    const t = ctx.currentTime;
    master.gain.setTargetAtTime(0.3 + 0.7 * state.dyn, t, 0.06);
    SECTIONS.forEach((s, i) => {
      s.level += (s.target - s.level) * 0.1;
      s.focus += ((cue.active && cue.zone === i ? 1 : 0) - s.focus) * 0.15;
      s.pulse *= 0.9;
      s.duck += (((soloIdx >= 0 && soloIdx !== i) ? 0.3 : 1) - s.duck) * 0.12;
      if (s.out) {
        s.out.gain.setTargetAtTime(s.level * s.gain * s.duck * (s.muted ? 0.75 : 1), t, 0.05);
        s.tone.frequency.setTargetAtTime(s.muted ? 1300 : 18000, t, 0.08);
        s.panner.pan.setTargetAtTime(clamp(s.pan0 + s.panOff, -1, 1), t, 0.1);
        s.sendNode.gain.setTargetAtTime(s.send * s.wet, t, 0.1);
      }
    });
  }
}

// =====================================================================
// VISUAL STATE
// =====================================================================
let cx = 0, cy = 0, R = 300;
let particles = [], ripples = [], visEvents = [], hitboxes = [];
let podiumPulse = 0, flash = 0;
let fpsSmooth = 60;

const HINTS = [
  'RIGHT HAND — strike downward and stop to give a beat',
  'Raise your right hand for fortissimo, lower it for pianissimo',
  'Close your right hand for staccato, open it wide for legato',
  'Tilt your right hand to darken or brighten the tone — tilt far for minor / major',
  'LEFT HAND — point at a section and raise an open palm to bring it in',
  'Left fist = cut off · one finger = solo · pinch = mute (sordino)',
  'Roll your left hand to pan a section · push or pull it for reverb',
  'Bring both hands together for a TUTTI and cymbal crash',
  'Close your right hand and the strings switch to pizzicato',
  'Tilt your right hand: the choir sings “oo” when dark, “ah” neutral, “eh” bright',
  'Press 1–4 to change the piece · Q W E R T Y U toggle sections'
];

function layout() {
  cx = width / 2;
  cy = height * 0.9;
  R = Math.min(width * 0.43, height * 0.78);

  const span0 = Math.PI + 0.12;
  const span1 = Math.PI * 2 - 0.12;
  const wedge = (span1 - span0) / SECTIONS.length;

  SECTIONS.forEach((s, i) => {
    s.a0 = span0 + i * wedge;
    s.a1 = s.a0 + wedge;
    s.am = (s.a0 + s.a1) / 2;
    s.players = [];
    for (let r = 0; r < s.rows; r++) {
      const n = s.base + r;
      const rad = R * (0.36 + 0.58 * (r + 0.5) / s.rows);
      for (let k = 0; k < n; k++) {
        const a = s.a0 + wedge * (0.12 + 0.76 * (k + 0.5) / n);
        s.players.push({ x: cx + Math.cos(a) * rad, y: cy + Math.sin(a) * rad, ph: Math.random() * 6.28, row: r });
      }
    }
  });
}

function spawnPuff(s, n, strength) {
  if (!s.players.length) return;
  for (let i = 0; i < n; i++) {
    if (particles.length > 520) particles.shift();
    const p = s.players[Math.floor(Math.random() * s.players.length)];
    particles.push({
      x: p.x, y: p.y,
      vx: random(-0.5, 0.5), vy: random(-1.9, -0.5),
      life: 1, decay: random(0.012, 0.026),
      size: random(2, 5) * (0.7 + strength * 0.6), hue: s.hue
    });
  }
}

function updateVisualEvents() {
  if (!ctx) return;
  const t = ctx.currentTime;
  for (let i = visEvents.length - 1; i >= 0; i--) {
    const e = visEvents[i];
    if (t >= e.at) {
      e.sec.pulse = Math.min(1.2, e.sec.pulse + 0.4 + 0.6 * e.strength);
      spawnPuff(e.sec, 1 + Math.floor(e.strength * 2), e.strength);
      visEvents.splice(i, 1);
    }
  }
}

// =====================================================================
// p5 LIFECYCLE
// =====================================================================
function setup() {
  createCanvas(windowWidth, windowHeight);
  pixelDensity(Math.min(window.devicePixelRatio || 1, 1.5));
  colorMode(HSB, 360, 100, 100, 1);
  textFont(UI_FONT);
  layout();
  setPiece(0);

  // Load the hand model while the player reads the intro
  try {
    ml5.handPose({ maxHands: 2 }, (model) => {
      handPose = model;
      modelStatus = 'ready';
      maybeStartDetection();
    });
  } catch (err) {
    modelStatus = 'failed';
    console.error('HandPose could not start:', err);
  }

  document.getElementById('startBtn').addEventListener('click', () => startConcert(true));
  document.getElementById('kbBtn').addEventListener('click', () => startConcert(false));
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
  layout();
}

async function startConcert(useCamera) {
  if (started) return;
  started = true;
  initAudio();
  await ctx.resume();

  document.getElementById('intro').classList.add('hide');
  showHelp = true;
  helpUntil = nowMs() + 26000;
  startedAt = nowMs();
  nextAutoBeat = nowMs() + 800;

  if (useCamera) startCamera();
  else camStatus = 'off';
}

function startCamera() {
  camStatus = 'starting';
  video = createCapture(VIDEO, () => {
    camStatus = 'ready';
    maybeStartDetection();
  });
  video.hide();
  setTimeout(() => {
    if (camStatus === 'starting' && !(video && video.elt.videoWidth)) camStatus = 'timeout';
  }, 7000);
}

function draw() {
  fpsSmooth += (frameRate() - fpsSmooth) * 0.05;

  drawBackground();
  if (started) {
    maybeStartDetection();
    updateTracking();
    updateConducting();
    if (showHelp && helpUntil && nowMs() > helpUntil) { showHelp = false; helpUntil = 0; }
    // if the page is struggling after the first few seconds, switch to lighter voices once
    if (!lite && !liteAuto && nowMs() - startedAt > 6000 && fpsSmooth < 28) { lite = true; liteAuto = true; }
  }
  updateVisualEvents();

  drawWedges();
  drawHalo();
  drawPlayers();
  drawPodium();
  drawParticles();
  drawRipples();
  drawCueBeam();
  drawBatonTrail();
  drawHandsViz();
  drawFlash();
  drawHUD();
}

// =====================================================================
// DRAWING
// =====================================================================
function drawBackground() {
  const c = drawingContext;
  const g = c.createLinearGradient(0, 0, 0, height);
  g.addColorStop(0, '#04050d');
  g.addColorStop(1, '#0c1233');
  c.fillStyle = g;
  c.fillRect(0, 0, width, height);

  // faint ghost of yourself in the hall
  if (showCam && video && camStatus === 'ready' && video.elt.videoWidth) {
    const T = viewTransform();
    c.save();
    if (mirror) { c.translate(width, 0); c.scale(-1, 1); }
    c.globalAlpha = 0.28;
    c.drawImage(video.elt, T.ox, T.oy, T.vw * T.s, T.vh * T.s);
    c.restore();
  }

  const rg = c.createRadialGradient(cx, cy, R * 0.2, cx, cy, Math.max(width, height) * 0.85);
  rg.addColorStop(0, 'rgba(10,14,40,0.25)');
  rg.addColorStop(1, 'rgba(2,3,10,0.7)');
  c.fillStyle = rg;
  c.fillRect(0, 0, width, height);
}

function ringSector(a0, a1, r0, r1) {
  const steps = 24;
  beginShape();
  for (let i = 0; i <= steps; i++) {
    const a = a0 + (a1 - a0) * i / steps;
    vertex(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
  }
  for (let i = steps; i >= 0; i--) {
    const a = a0 + (a1 - a0) * i / steps;
    vertex(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
  }
  endShape(CLOSE);
}

function drawWedges() {
  SECTIONS.forEach((s, i) => {
    push();
    noStroke();
    fill(s.hue, 60, 90, 0.04 + 0.07 * s.level + 0.12 * s.focus);
    ringSector(s.a0 + 0.008, s.a1 - 0.008, R * 0.30, R);
    if (s.focus > 0.02) {
      noFill();
      stroke(s.hue, 50, 100, 0.55 * s.focus);
      strokeWeight(2);
      arc(cx, cy, R * 2, R * 2, s.a0 + 0.008, s.a1 - 0.008);
    }
    noStroke();
    textAlign(CENTER, CENTER);
    textSize(12);
    textStyle(BOLD);
    fill(s.hue, 35, 100, 0.55 + 0.4 * Math.max(s.level, s.focus));
    const tag = (s.muted ? '  [MUTED]' : '') + (soloIdx === i ? '  [SOLO]' : '');
    text(s.name + tag, cx + Math.cos(s.am) * R * 1.035, cy + Math.sin(s.am) * R * 1.035);
    if (s.focus > 0.3) {
      textSize(10);
      textStyle(NORMAL);
      fill(s.hue, 25, 100, 0.8 * s.focus);
      text(s.inst, cx + Math.cos(s.am) * R * 1.035, cy + Math.sin(s.am) * R * 1.035 + 15);
    }
    pop();
  });

  push();
  noFill();
  stroke(220, 20, 100, 0.12);
  strokeWeight(1);
  arc(cx, cy, R * 0.6, R * 0.6, Math.PI, Math.PI * 2);
  arc(cx, cy, R * 2, R * 2, Math.PI, Math.PI * 2);
  pop();
}

function drawHalo() {
  const N = 72;
  const r0 = R * 0.215;
  if (analyser) analyser.getByteFrequencyData(freqData);
  const c = drawingContext;
  c.globalCompositeOperation = 'lighter';
  strokeCap(ROUND);
  strokeWeight(Math.max(2, R * 0.006));
  for (let i = 0; i < N; i++) {
    const a = Math.PI + 0.1 + (i / (N - 1)) * (Math.PI - 0.2);
    let v = 0;
    if (analyser) v = freqData[1 + Math.floor(Math.pow(i / N, 1.5) * 120)] / 255;
    const len = R * 0.012 + Math.pow(v, 1.2) * R * 0.08;
    stroke(30 + (i / N) * 170, 55, 100, 0.25 + 0.7 * v);
    line(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0, cx + Math.cos(a) * (r0 + len), cy + Math.sin(a) * (r0 + len));
  }
  c.globalCompositeOperation = 'source-over';
}

function drawPlayers() {
  const t = nowMs() / 1000;
  const base = Math.min(width, height) * 0.0105;
  const c = drawingContext;
  c.globalCompositeOperation = 'lighter';
  noStroke();
  SECTIONS.forEach((s) => {
    const act = clamp(s.level, 0, 1);
    const lit = act > 0.03;
    const gl = act * (0.5 + 0.8 * s.pulse);
    const sat = s.muted ? 15 : 45;
    s.players.forEach((p) => {
      const sway = Math.sin(t * (1.2 + 0.3 * p.row) + p.ph) * (2 + 6 * act * (0.4 + state.dyn));
      const x = p.x + sway * 0.6;
      const y = p.y - s.pulse * 4 + Math.cos(t * 1.7 + p.ph) * 2 * act;
      if (lit) {
        fill(s.hue, 55, 100, 0.10 * gl);
        circle(x, y, base * (5 + 4 * s.pulse));
        fill(s.hue, 40, 100, 0.20 * gl);
        circle(x, y, base * 2.6);
        fill(s.hue, sat, 100, 0.55 + 0.4 * s.pulse);
      } else {
        fill(s.hue, 5, 60, 0.22);
      }
      circle(x, y, base * (1.1 + 0.5 * s.pulse));
    });
  });
  c.globalCompositeOperation = 'source-over';
}

function drawPodium() {
  const pr = R * 0.05 * (1 + 0.35 * podiumPulse);
  const c = drawingContext;
  c.globalCompositeOperation = 'lighter';
  noStroke();
  fill(45, 60, 100, 0.10 + 0.25 * podiumPulse);
  circle(cx, cy, pr * 4.5);
  fill(45, 50, 100, 0.35 + 0.4 * podiumPulse);
  circle(cx, cy, pr * 1.6);
  c.globalCompositeOperation = 'source-over';
  podiumPulse *= 0.9;

  const n = PIECES[pieceIdx].meter;
  for (let i = 0; i < n; i++) {
    const a = Math.PI * 1.22 + Math.PI * 0.56 * (i / (n - 1));
    const x = cx + Math.cos(a) * R * 0.155;
    const y = cy + Math.sin(a) * R * 0.155;
    const on = i === state.curBeat;
    noStroke();
    fill(on ? 45 : 0, on ? 60 : 0, 100, on ? 1 : 0.25);
    circle(x, y, on ? R * 0.03 : R * 0.018);
    fill(0, 0, 100, on ? 0.95 : 0.4);
    textAlign(CENTER, CENTER);
    textSize(Math.max(9, R * 0.022));
    text(i + 1, x, y - R * 0.035);
  }

  textAlign(CENTER, CENTER);
  fill(0, 0, 100, 0.95);
  textStyle(BOLD);
  textSize(Math.max(16, R * 0.075));
  text(state.chordName, cx, cy - R * 0.07);
  textStyle(NORMAL);
}

function drawParticles() {
  const c = drawingContext;
  c.globalCompositeOperation = 'lighter';
  noStroke();
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    fill(p.hue, 45, 100, p.life * 0.8);
    circle(p.x, p.y, p.size * (0.6 + p.life));
    p.x += p.vx;
    p.y += p.vy;
    p.vy *= 0.995;
    p.life -= p.decay;
    if (p.life <= 0) particles.splice(i, 1);
  }
  c.globalCompositeOperation = 'source-over';
}

function drawRipples() {
  noFill();
  for (let i = ripples.length - 1; i >= 0; i--) {
    const r = ripples[i];
    stroke(r.hue, 40, 100, r.a);
    strokeWeight(2);
    circle(r.x, r.y, r.r * 2);
    r.r += r.speed;
    r.a *= 0.93;
    if (r.a < 0.02) ripples.splice(i, 1);
  }
}

function drawCueBeam() {
  if (!cue.active || cue.zone < 0) return;
  const s = SECTIONS[cue.zone];
  const c = drawingContext;
  c.globalCompositeOperation = 'lighter';
  stroke(s.hue, 40, 100, 0.22);
  strokeWeight(2);
  line(cx, cy, cue.x, cue.y);
  noStroke();
  fill(s.hue, 50, 100, 0.18);
  circle(cue.x, cue.y, 70);
  fill(s.hue, 40, 100, 0.5);
  circle(cue.x, cue.y, 16);
  c.globalCompositeOperation = 'source-over';
}

function drawBatonTrail() {
  const tr = baton.trail;
  if (tr.length < 2) return;
  const c = drawingContext;
  c.globalCompositeOperation = 'lighter';
  strokeCap(ROUND);
  // trail tint follows the tone colour: warm when bright, cool when dark
  const hue = 45 - state.color * 25 + (state.color < 0 ? 140 * -state.color * 0.6 : 0);
  for (let i = 1; i < tr.length; i++) {
    const k = i / tr.length;
    stroke(hue, 60, 100, k * 0.6);
    strokeWeight(1 + k * 7);
    line(tr[i - 1].x, tr[i - 1].y, tr[i].x, tr[i].y);
  }
  c.globalCompositeOperation = 'source-over';
}

function drawHandsViz() {
  const c = drawingContext;
  ['cue', 'baton'].forEach((role) => {
    const v = viz[role];
    if (v.tgt) {
      if (!v.pts || v.alpha < 0.05) v.pts = v.tgt.map((p) => ({ x: p.x, y: p.y }));
      else for (let i = 0; i < 21; i++) {
        v.pts[i].x += (v.tgt[i].x - v.pts[i].x) * 0.6;
        v.pts[i].y += (v.tgt[i].y - v.pts[i].y) * 0.6;
      }
      v.alpha += (1 - v.alpha) * 0.25;
    } else {
      v.alpha += (0 - v.alpha) * 0.15;
    }
    if (!v.pts || v.alpha < 0.03) return;

    const hue = role === 'baton' ? 45 : (cue.zone >= 0 ? SECTIONS[cue.zone].hue : 190);
    c.globalCompositeOperation = 'lighter';
    stroke(hue, 35, 100, 0.45 * v.alpha);
    strokeWeight(2.2);
    for (const [a, b] of BONES) line(v.pts[a].x, v.pts[a].y, v.pts[b].x, v.pts[b].y);
    noStroke();
    for (let i = 0; i < 21; i++) {
      const tip = TIPS.includes(i);
      fill(hue, tip ? 50 : 25, 100, (tip ? 0.9 : 0.5) * v.alpha);
      circle(v.pts[i].x, v.pts[i].y, tip ? 12 : 6);
    }
    c.globalCompositeOperation = 'source-over';

    const label = role === 'baton'
      ? 'BATON · ' + ARTN[artMode()]
      : (cue.zone >= 0 ? 'CUE · ' + SECTIONS[cue.zone].name + ' · ' + POSE_LABEL[cue.pose] : 'CUE');
    textAlign(CENTER, TOP);
    textSize(11);
    textStyle(BOLD);
    fill(hue, 25, 100, 0.9 * v.alpha);
    text(label, v.pts[0].x, v.pts[0].y + 22);
    textStyle(NORMAL);
  });
}

function drawFlash() {
  if (flash < 0.01) return;
  noStroke();
  fill(0, 0, 100, flash * 0.18);
  rect(0, 0, width, height);
  flash *= 0.9;
}

// =====================================================================
// HUD
// =====================================================================
function panel(x, y, w, h) {
  fill(230, 40, 14, 0.58);
  stroke(0, 0, 100, 0.08);
  strokeWeight(1);
  rect(x, y, w, h, 14);
  noStroke();
}

function marking(d) {
  return d < 0.12 ? 'pp' : d < 0.28 ? 'p' : d < 0.44 ? 'mp' : d < 0.6 ? 'mf' : d < 0.76 ? 'f' : d < 0.9 ? 'ff' : 'fff';
}

function statusRow(rx, y, label, value, hue) {
  textAlign(RIGHT, TOP);
  textSize(11);
  fill(0, 0, 100, 0.5);
  const vw = textWidth(value);
  text(label, rx - 20 - vw - 10, y);
  fill(0, 0, 100, 0.95);
  text(value, rx - 20, y);
  fill(hue, 70, 100, 0.95);
  circle(rx - 8, y + 6, 8);
}

function moodText() {
  if (state.mood < 0) return 'MINOR';
  if (state.mood > 0) return 'MAJOR';
  return state.color < -0.25 ? 'DARK' : state.color > 0.25 ? 'BRIGHT' : 'NEUTRAL';
}

function panText(s) {
  const p = clamp(s.pan0 + s.panOff, -1, 1);
  return Math.abs(p) < 0.05 ? 'C' : (p < 0 ? 'L' : 'R') + Math.round(Math.abs(p) * 100) + '%';
}

function drawHUD() {
  hitboxes = [];
  const pad = 22;
  noStroke();
  textStyle(NORMAL);

  // Title
  textAlign(LEFT, TOP);
  fill(0, 0, 100, 0.95);
  textSize(24);
  textStyle(BOLD);
  text('HANDS OF HARMONY', pad, pad);
  textStyle(NORMAL);
  textSize(12);
  fill(45, 40, 100, 0.9);
  text('MAESTRO EDITION  ·  ' + PIECES[pieceIdx].sub.toUpperCase(), pad, pad + 32);

  // Piece selector
  let px = pad;
  const py = pad + 58;
  PIECES.forEach((p, i) => {
    const label = (i + 1) + '  ' + p.name;
    textSize(13);
    const w = textWidth(label) + 24;
    const on = i === pieceIdx;
    fill(on ? 45 : 230, on ? 70 : 30, on ? 100 : 40, on ? 0.95 : 0.5);
    rect(px, py, w, 28, 14);
    fill(on ? 230 : 0, on ? 60 : 0, on ? 15 : 100, 0.95);
    textAlign(CENTER, CENTER);
    text(label, px + w / 2, py + 14);
    hitboxes.push({ x: px, y: py, w, h: 28, fn: () => setPiece(i) });
    px += w + 8;
  });

  // Status (top right)
  const rx = width - pad;
  const camTxt = { idle: '—', starting: 'STARTING…', ready: 'LIVE', timeout: 'NO SIGNAL', off: 'KEYBOARD MODE' }[camStatus];
  const camHue = { ready: 140, starting: 45, timeout: 0, off: 220, idle: 220 }[camStatus];
  const modelTxt = { loading: 'LOADING…', ready: 'READY', failed: 'FAILED' }[modelStatus];
  const modelHue = { ready: 140, loading: 45, failed: 0 }[modelStatus];
  statusRow(rx, pad, 'CAMERA', camTxt, camHue);
  statusRow(rx, pad + 20, 'HAND MODEL', modelTxt, modelHue);
  statusRow(rx, pad + 40, 'BATON HAND', baton.active ? 'TRACKED' : '—', baton.active ? 140 : 220);
  statusRow(rx, pad + 60, 'CUE HAND', cue.active ? 'TRACKED' : '—', cue.active ? 140 : 220);
  textAlign(RIGHT, TOP);
  textSize(11);
  fill(0, 0, 100, 0.4);
  text('MIRROR ' + (mirror ? 'ON' : 'OFF') + ' (M) · GHOST ' + (showCam ? 'ON' : 'OFF') + ' (C) · ' + Math.round(fpsSmooth) + ' FPS' + (lite ? ' · LITE AUDIO (L)' : ''), rx, pad + 86);

  // Bottom-left: tempo / dynamics / articulation / colour
  const bw = 260, bh = 236;
  const bx = pad, by = height - pad - bh;
  panel(bx, by, bw, bh);
  textAlign(LEFT, TOP);
  textSize(11);
  fill(0, 0, 100, 0.5);
  text('TEMPO', bx + 16, by + 14);
  text('DYNAMICS', bx + 16, by + 66);
  text('ARTICULATION', bx + 16, by + 124);
  text('COLOUR', bx + 16, by + 176);

  fill(0, 0, 100, 0.95);
  textSize(26);
  text(Math.round(bpm) + ' BPM', bx + 16, by + 28);

  textStyle(ITALIC);
  textSize(30);
  fill(45, 40, 100, 1);
  text(marking(state.dyn), bx + 16, by + 80);
  textStyle(NORMAL);
  fill(0, 0, 100, 0.12);
  rect(bx + 90, by + 94, bw - 106, 8, 4);
  fill(45, 70, 100, 0.95);
  rect(bx + 90, by + 94, (bw - 106) * state.dyn, 8, 4);

  fill(0, 0, 100, 0.95);
  textSize(16);
  text(ARTN[artMode()], bx + 16, by + 139);
  fill(0, 0, 100, 0.12);
  rect(bx + 120, by + 144, bw - 136, 8, 4);
  fill(160, 55, 100, 0.95);
  rect(bx + 120, by + 144, (bw - 136) * clamp(state.art, 0, 1), 8, 4);

  fill(0, 0, 100, 0.95);
  textSize(16);
  text(moodText(), bx + 16, by + 191);
  const cbx = bx + 120, cbw = bw - 136;
  fill(0, 0, 100, 0.12);
  rect(cbx, by + 196, cbw, 8, 4);
  fill(0, 0, 100, 0.35);
  rect(cbx + cbw / 2 - 1, by + 192, 2, 16);
  fill(state.color < 0 ? 215 : 30, 65, 100, 0.95);
  circle(cbx + cbw / 2 + state.color * (cbw / 2 - 5), by + 200, 12);

  // Bottom-right: section mixer
  const sw = 270, rowH = 28;
  const sh = 40 + SECTIONS.length * rowH;
  const sx = width - pad - sw, sy = height - pad - sh;
  panel(sx, sy, sw, sh);
  textAlign(LEFT, TOP);
  textSize(11);
  fill(0, 0, 100, 0.5);
  text('ORCHESTRA  (CLICK OR Q W E R T Y U)', sx + 16, sy + 12);
  SECTIONS.forEach((s, i) => {
    const y = sy + 34 + i * rowH;
    const focused = cue.active && cue.zone === i;
    if (focused) {
      noFill();
      stroke(s.hue, 50, 100, 0.8);
      strokeWeight(1.5);
      rect(sx + 8, y - 3, sw - 16, rowH - 2, 8);
      noStroke();
    }
    fill(s.hue, 40, 100, 0.95);
    textAlign(LEFT, TOP);
    textSize(11);
    text('[' + s.hint + ']', sx + 16, y + 3);
    fill(0, 0, 100, 0.85);
    text(s.name.length > 9 ? s.name.split(' ')[0] : s.name, sx + 44, y + 3);
    if (s.muted) { fill(25, 80, 100, 1); text('M', sx + 122, y + 3); }
    if (soloIdx === i) { fill(55, 80, 100, 1); text('S', sx + 134, y + 3); }
    fill(0, 0, 100, 0.12);
    rect(sx + 148, y + 5, sw - 166, 8, 4);
    fill(s.hue, s.muted ? 20 : 60, 100, 0.95);
    rect(sx + 148, y + 5, (sw - 166) * clamp(s.level, 0, 1), 8, 4);
    hitboxes.push({ x: sx + 8, y: y - 3, w: sw - 16, h: rowH - 2, fn: () => { s.target = s.target > 0.05 ? 0 : 0.7; } });
  });

  // Live gesture read-outs
  const moodTxt = moodText();
  const rTxt = baton.active
    ? 'RIGHT  ·  ' + ARTN[artMode()] + ' ' + Math.round(state.art * 100) + '%  ·  TILT ' + fmtSigned(baton.roll) + '°  ·  ' + moodTxt
    : 'RIGHT  ·  —';
  let lTxt = 'LEFT  ·  —';
  if (cue.active) {
    if (cue.zone >= 0) {
      const s = SECTIONS[cue.zone];
      lTxt = 'LEFT  ·  ' + POSE_LABEL[cue.pose] + '  ·  ' + s.name + '  ·  PAN ' + panText(s) + '  ·  REVERB ' + Math.round(s.wet * 100) + '%' + (s.muted ? '  ·  MUTED' : '');
    } else lTxt = 'LEFT  ·  …';
  }
  textAlign(CENTER, BOTTOM);
  textSize(12);
  fill(45, 40, 100, baton.active ? 0.9 : 0.35);
  text(rTxt, width / 2, height - 56);
  fill(190, 40, 100, cue.active ? 0.9 : 0.35);
  text(lTxt, width / 2, height - 38);

  // Rotating hint
  const hi = Math.floor(nowMs() / 6500) % HINTS.length;
  const ph = (nowMs() % 6500) / 6500;
  const fade = Math.min(1, ph * 8, (1 - ph) * 8);
  textSize(13);
  fill(0, 0, 100, 0.75 * fade);
  text(started ? HINTS[hi] : '', width / 2, height - 12);

  if (camStatus === 'timeout') {
    textAlign(CENTER, CENTER);
    textSize(16);
    fill(0, 70, 100, 0.95);
    text('Camera not responding — allow access in the browser, or use keyboard & mouse mode.', width / 2, height * 0.5);
  }

  if (showHelp) drawHelp();
}

function drawHelp() {
  const w = Math.min(680, width - 40), h = 410;
  const x = width / 2 - w / 2, y = Math.max(10, height * 0.5 - h / 2 - 30);
  panel(x, y, w, h);
  textAlign(LEFT, TOP);
  fill(45, 60, 100, 1);
  textSize(13);
  textStyle(BOLD);
  text('HOW TO CONDUCT', x + 22, y + 18);
  textStyle(NORMAL);
  const lines = [
    ['RIGHT HAND · BATON', 'Strike down and stop = a beat. Height = dynamics.'],
    ['', 'Finger spread: fist staccato · half open portato · open legato.'],
    ['', 'Tilt: darker / brighter tone. Tilt far: minor / major.'],
    ['LEFT HAND · CUES', 'Position picks a section · height = its volume · fist = cut off.'],
    ['', 'One finger = solo · pinch (OK sign) = mute with sordino.'],
    ['', 'Roll = pan left / right · push or pull = reverb.'],
    ['BOTH HANDS', 'Bring them together for a TUTTI and cymbal crash.'],
    ['KEYS', '1–4 piece · Q–U sections · Shift+Q–U mute · [ ] articulation'],
    ['', 'B mood · ↑ ↓ dynamics · Space tutti · M mirror · C ghost · F full · L lite · H help']
  ];
  let ly = y + 50;
  lines.forEach((l) => {
    if (l[0]) {
      ly += 6;
      textSize(11);
      fill(45, 40, 100, 0.9);
      text(l[0], x + 22, ly);
      ly += 14;
    }
    textSize(13);
    fill(0, 0, 100, 0.9);
    text(l[1], x + 22, ly);
    ly += 19;
  });
}

// =====================================================================
// INPUT
// =====================================================================
function mousePressed() {
  if (!started) return;
  for (const b of hitboxes) {
    if (mouseX >= b.x && mouseX <= b.x + b.w && mouseY >= b.y && mouseY <= b.y + b.h) {
      b.fn();
      return false;
    }
  }
}

function keyPressed() {
  if (!started) return;
  const k = (key || '').toLowerCase();

  if (k.length === 1 && k >= '1' && k <= '4') setPiece(parseInt(k, 10) - 1);
  else if (k.length === 1 && 'qwertyu'.indexOf(k) >= 0) {
    const s = SECTIONS['qwertyu'.indexOf(k)];
    if (keyIsDown(SHIFT)) s.muted = !s.muted;
    else s.target = s.target > 0.05 ? 0 : 0.7;
  }
  else if (k === 'm') mirror = !mirror;
  else if (k === 'c') showCam = !showCam;
  else if (k === 'h') { showHelp = !showHelp; helpUntil = 0; }
  else if (k === 'f') fullscreen(!fullscreen());
  else if (k === 'l') { lite = !lite; liteAuto = true; }
  else if (k === 'b') state.mood = state.mood === 0 ? 1 : state.mood === 1 ? -1 : 0;
  else if (k === '[') state.manualArt = clamp(state.manualArt - 0.2, 0, 1);
  else if (k === ']') state.manualArt = clamp(state.manualArt + 0.2, 0, 1);
  else if (k === ' ') { tutti(); return false; }
  else if (keyCode === UP_ARROW) { state.manualDyn = clamp(state.manualDyn + 0.08, 0.05, 1); return false; }
  else if (keyCode === DOWN_ARROW) { state.manualDyn = clamp(state.manualDyn - 0.08, 0.05, 1); return false; }
}
