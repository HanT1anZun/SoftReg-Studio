export function matchCodeRecommendations(raw: unknown, candidateFiles: ReadonlyMap<string, unknown>) {
  const reasons = new Map<string, string>();
  if (!Array.isArray(raw)) return reasons;

  for (const entry of raw) {
    if (!entry || typeof entry.path !== 'string' || typeof entry.reason !== 'string') continue;
    const reason = entry.reason.trim();
    if (reason && candidateFiles.has(entry.path) && !reasons.has(entry.path)) {
      reasons.set(entry.path, reason);
    }
  }
  return reasons;
}
