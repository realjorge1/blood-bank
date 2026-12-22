// Every fit gets only the observations preceding its seven-day origin.
// The seed makes the forest reproducible for exports and historical evaluation.
export function forest(y: number[]) {
  let seed = 54321;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const features = (i: number) => [
    i % 7,
    Number(y[i - 7]),
    Number(y[i - 14]),
    (Number(y[i - 7]) + Number(y[i - 14])) / 2,
    i,
  ];
  const x = Array.from({ length: y.length + 7 }, (_, i) => features(i));
  const value = (i: number, j: number) => Number(x[i]?.[j]);
  function tree(indices: number[], depth: number): (i: number) => number {
    const total = indices.reduce((s, i) => s + Number(y[i]), 0);
    const leaf = () => total / indices.length;
    if (depth === 0 || indices.length < 4) return leaf;
    let gain = 1e-8;
    let split: ((i: number) => boolean) | undefined;
    const pool = [0, 1, 2, 3, 4];
    for (let k = 0; k < 3; k++) {
      const j = Number(pool.splice(Math.floor(random() * pool.length), 1)[0]);
      const ordered = [...indices].sort((a, b) => value(a, j) - value(b, j));
      let left = 0;
      for (let n = 1; n < ordered.length; n++) {
        const i = Number(ordered[n - 1]);
        left += Number(y[i]);
        const threshold = value(i, j);
        if (threshold === value(Number(ordered[n]), j)) continue;
        const score =
          left ** 2 / n + (total - left) ** 2 / (indices.length - n) - total ** 2 / indices.length;
        if (score > gain) {
          gain = score;
          split = (row) => value(row, j) <= threshold;
        }
      }
    }
    if (!split) return leaf;
    const test = split;
    const a = tree(indices.filter(test), depth - 1);
    const b = tree(
      indices.filter((i) => !test(i)),
      depth - 1,
    );
    return (i) => (test(i) ? a(i) : b(i));
  }
  const trees = Array.from({ length: 24 }, () =>
    tree(
      Array.from({ length: y.length - 14 }, () => 14 + Math.floor(random() * (y.length - 14))),
      6,
    ),
  );
  return Array.from({ length: 7 }, (_, i) =>
    Math.round(trees.reduce((s, t) => s + t(y.length + i), 0) / trees.length),
  );
}

// Restricted SARIMAX(1,0,0)(1,0,0)[7]. A deterministic linear time regressor
// and intercept are fitted first. Fit stationary multiplicative AR coefficients
// on residuals by alternating conditional least squares. No MA terms.
export function sarimax(y: number[]) {
  const n = y.length;
  const center = (n - 1) / 2;
  const mean = y.reduce((a, b) => a + b, 0) / n;
  const slope = (y.reduce((s, v, i) => s + v * (i - center), 0) * 12) / (n * (n * n - 1));
  const trend = (i: number) => mean + slope * (i - center);
  const errors = y.map((v, i) => v - trend(i));
  const e = (i: number) => Number(errors[i]);
  function fit(lag: number, other: number, weight: number) {
    let numerator = 0,
      denominator = 0;
    for (let i = 8; i < n; i++) {
      const x = e(i - lag) - weight * e(i - 8);
      numerator += x * (e(i) - weight * e(i - other));
      denominator += x * x;
    }
    return denominator < 1e-10 ? 0 : Math.max(-0.999, Math.min(0.999, numerator / denominator));
  }
  let phi = 0,
    season = 0;
  for (let i = 0; i < 12; i++) {
    season = fit(7, 1, phi);
    phi = fit(1, 7, season);
  }
  return Array.from({ length: 7 }, (_, d) => {
    const i = n + d;
    const residual = phi * e(i - 1) + season * e(i - 7) - phi * season * e(i - 8);
    errors.push(residual);
    return Math.max(0, Math.round(trend(i) + residual));
  });
}
