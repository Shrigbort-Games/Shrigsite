/* A short, synthesized button press for moving between rooms: a low sine
   thump pushed through soft saturation (so its overtones carry on small
   speakers that can't play the fundamental), under two detuned sawtooths
   whose lowpass snaps shut. Fixed pitch, a 2 ms attack, under a tenth of a
   second, no echo and no pitch glide -- a glide reads as a bounce. Synthesized rather than
   sampled, so there is no audio asset to ship or load. Built lazily on first
   use: constructing an AudioContext before any user gesture triggers a
   browser autoplay warning, and the click handler that calls this is itself
   the gesture. */
let ctx = null;
let drive = null;

function context() {
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === "suspended") ctx.resume();
  return ctx;
}

/* A tanh curve: rounds the thump's peaks off, adding the overtones that make
   a bass note audible on laptop speakers. */
function driveCurve() {
  if (drive) return drive;
  const n = 1024;
  drive = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    drive[i] = Math.tanh(x * 5) / Math.tanh(5);
  }
  return drive;
}

function envelope(audioCtx, start, peak, attack, duration) {
  const gain = audioCtx.createGain();
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(peak, start + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  return gain;
}

/* One press, at `level` of full volume, into `out`. */
function press(audioCtx, start, level, out) {
  const thump = audioCtx.createOscillator();
  const shaper = audioCtx.createWaveShaper();
  const thumpTone = audioCtx.createBiquadFilter();
  thump.type = "sine";
  thump.frequency.setValueAtTime(140, start);
  thump.frequency.exponentialRampToValueAtTime(70, start + 0.012);
  shaper.curve = driveCurve();
  thumpTone.type = "lowpass";
  thumpTone.frequency.value = 1400;
  thump.connect(shaper).connect(thumpTone)
    .connect(envelope(audioCtx, start, 0.34 * level, 0.002, 0.09)).connect(out);
  thump.start(start);
  thump.stop(start + 0.1);

  const padFilter = audioCtx.createBiquadFilter();
  padFilter.type = "lowpass";
  padFilter.Q.value = 3;
  padFilter.frequency.setValueAtTime(2000, start);
  padFilter.frequency.exponentialRampToValueAtTime(160, start + 0.05);
  padFilter.connect(envelope(audioCtx, start, 0.14 * level, 0.002, 0.08)).connect(out);
  for (const cents of [-10, 10]) {
    const saw = audioCtx.createOscillator();
    saw.type = "sawtooth";
    saw.detune.value = cents;
    saw.frequency.value = 73;
    saw.connect(padFilter);
    saw.start(start);
    saw.stop(start + 0.1);
  }
}

export function playClickSound() {
  try {
    const audioCtx = context();
    const now = audioCtx.currentTime;
    press(audioCtx, now, 1, audioCtx.destination);
  } catch {
    // Audio unavailable (autoplay policy, headless test run, etc.) -- the
    // click still does everything it needs to without the sound.
  }
}
