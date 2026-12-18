// Practice distributions and iPassed scoring weights chosen for this reviewer.
globalThis.CSE_RULES = {
  sizes: [
    { key: "full", label: "Full mock", items: 150, seconds: 11400 },
    { key: "half", label: "Half test", items: 75, seconds: 5700 },
    { key: "quick", label: "Quick test", items: 40, seconds: 3060 }
  ],
  countsFor(length) {
    // Preserve the existing English : Filipino practice ratio (35 : 20).
    const mix = {
      150: [29, 16, 45, 40, 20],
      75: [15, 8, 22, 20, 10],
      40: [8, 4, 12, 11, 5]
    }[length];
    if (!mix) throw new Error("Unsupported mock size: " + length);
    return Object.fromEntries(["verbal_en", "verbal_fil", "analytical", "numerical", "geninfo"].map((key, i) => [key, mix[i]]));
  },
  score(byArea) {
    const groups = [
      { keys: ["verbal_en", "verbal_fil"], weight: 30 },
      { keys: ["analytical"], weight: 35 },
      { keys: ["numerical"], weight: 30 },
      { keys: ["geninfo"], weight: 5 }
    ].map(group => ({
      weight: group.weight,
      correct: group.keys.reduce((sum, key) => sum + (byArea[key]?.c || 0), 0),
      total: group.keys.reduce((sum, key) => sum + (byArea[key]?.t || 0), 0)
    })).filter(group => group.total > 0);
    if (!groups.length) return 0;
    // A single-area Focus test (including combined Verbal) uses its accuracy.
    const weight = groups.reduce((sum, group) => sum + group.weight, 0);
    const percent = groups.reduce((sum, group) => sum + group.correct / group.total * group.weight, 0) / weight * 100;
    // Keep precision for the passing decision, removing floating-point noise only.
    return Math.round(percent * 1e10) / 1e10;
  }
};
