/* What hour it is in the world, as a number that keeps moving between
   revisions.

   The server owns the clock (game/clock.py) and writes it down at most once a
   second while it is running, which is the right rate for a readout and far
   too coarse for a light that is supposed to drift across a day. So this
   takes each revision as an anchor -- the clock, the rate it is running at,
   and the moment it arrived -- and carries it forward locally in between. The
   next revision replaces the anchor, so the drift can never accumulate past
   one second of real time.

   Nothing here formats a time: the words ("Day 2, 14:20 (afternoon)") come
   from the server already written, because the system owns what a day is
   called and the start hour it counts from. */
import { store } from "../../store.js";

const SECONDS_PER_HOUR = 3600;
const HOURS_PER_DAY = 24;

export function createWorldClock() {
  let anchor = { seconds: 0, rate: 0, speed: "", text: "", start_hour: 0 };
  let anchoredAt = performance.now();
  const listeners = new Set();

  store.subscribe((mirror) => mirror?.clock ?? null, (clock) => {
    if (!clock) return;
    anchor = clock;
    anchoredAt = performance.now();
    for (const listener of listeners) listener(clock);
  });

  function seconds() {
    if (!(anchor.rate > 0)) return anchor.seconds;
    return anchor.seconds + (anchor.rate * (performance.now() - anchoredAt)) / 1000;
  }

  return {
    seconds,
    /* The hour of the day, fractional, 0 up to 24 -- the number a day/night
       cycle is drawn from. Day 1 starts at the system's start hour rather
       than at midnight, which is why the offset is here and not assumed. */
    hour() {
      const hours = seconds() / SECONDS_PER_HOUR + (anchor.start_hour || 0);
      return ((hours % HOURS_PER_DAY) + HOURS_PER_DAY) % HOURS_PER_DAY;
    },
    /* Already in words, from the server. */
    get text() { return anchor.text || ""; },
    get speed() { return anchor.speed || ""; },
    /* Whether time is passing by itself right now, which is what tells the
       frame loop to keep drawing when nothing else is moving. */
    get running() { return anchor.rate > 0; },
    /* Called whenever a revision moves the clock -- for the readout, which
       repaints on the server's beat rather than on the frame loop's. */
    onChange(listener) {
      listeners.add(listener);
      listener(anchor);
      return () => listeners.delete(listener);
    },
  };
}
