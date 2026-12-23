// static/js/pixelfx/fx/lightning/stream-arc.js: Procedural Horizontal Ambient Lightning Arc for Odysseus Banner
// Built using pixelfx engine (Hugo Duprez's method)

import { fit, clamp, rng, cycle, TAU, WHITE, hex } from "../../core/index.js";
import { VOLT, PLASMA, zigzag, bowed, stroke, crackle, flight, spark } from "./_lib.js";

export const meta = {
  name: "Ambient Stream Arc",
  desc: "A horizontal electric arc streaming across the banner with branching fractal crackles, ozone sparks, and a gentle breathing hum.",
  tags: ["lightning", "electric", "arc", "ambient", "stream", "banner", "loop"],
  size: [180, 56],
  origin: [90, 28],
  duration: 3,
  loop: true,
  fps: 30,
  bg: "dark",
  options: { palette: VOLT, sparks: PLASMA, seed: 7 },
};

const FPS = 30, N = 90, P = 3;

export function draw(p, t, o) {
  const C = fit(o.palette, 8);
  const S = (o.sparks || PLASMA).map(hex);
  const f = Math.floor(t * FPS + 1e-6) % N;
  const r = rng(o.seed, 1, f);

  // Organic time cycle: ambient hum (75% time) + micro-tremor + periodic surge
  const cyclePhase = (t / P) % 1;
  const surge = (cyclePhase > 0.86 && cyclePhase < 0.93) || (cyclePhase > 0.38 && cyclePhase < 0.42);
  const k0 = surge ? 0.95 : 0.38 + 0.16 * Math.sin(t * 7.2) + 0.12 * r.range(-1, 1);
  const k = clamp(k0, 0.15, 1);

  // Horizontal trajectory endpoints
  const yWave = 5 * Math.sin(t * 3.5);
  const x0 = -76, y0 = yWave * 0.4 + r.range(-2, 2);
  const x1 = 76, y1 = -yWave * 0.4 + r.range(-2, 2);
  const bow = 7 * Math.sin(t * 4.2) + r.range(-3, 3);

  // 1. Ambient soft background glow along the path
  p.glow(0, 0, 48, C[3], 0.15 + 0.25 * k);
  p.glowLine(x0, y0, x1, y1, 14, C[4], 0.22 * k);

  // 2. Primary bowed lightning bolt
  const mainBolt = bowed(r, x0, y0, x1, y1, bow, 0.22, 0.35);
  stroke(p, mainBolt, k, C, surge ? 1.0 : 0.65, {
    hero: surge,
    light: 0.6 + 0.3 * k,
  });

  // 3. Secondary micro-crackles jumping above and below
  if (r.next() < 0.75) {
    const crackleX = r.range(-50, 50);
    const crackleY = bow * 0.5 + r.range(-6, 6);
    const crk = zigzag(r, crackleX, crackleY, crackleX + r.range(-18, 18), crackleY + r.range(-12, 12), 0.38, 0.25);
    crackle(p, crk, k * 0.75, C, 0.45);
  }

  // 4. Energy Spark Nodes at endpoints
  for (const [nx, ny] of [[x0, y0], [x1, y1]]) {
    p.circle(nx, ny, 1.6 + 0.5 * k, C[4]);
    p.px(nx, ny, WHITE);
    p.glow(nx, ny, 10, C[4], 0.35 * k);
  }

  // 5. Ozone sparks shed along the stream
  cycle(t, P, 24, o.seed + 12, (g) => g.range(0.3, 0.7), (age, life, q) => {
    const born = t - age;
    const fade = 1 - age / life;
    const sx0 = q.range(-60, 60);
    const sy0 = bow * 0.4 + q.range(-4, 4);
    const ang = q.range(0, TAU);
    const sp = q.range(8, 26);
    const [sx, sy, vx, vy] = flight(sx0, sy0, Math.cos(ang) * sp, Math.sin(ang) * sp, age, { floor: 26 });
    spark(p, sx, sy, vx, vy, fade, S);
  });
}
