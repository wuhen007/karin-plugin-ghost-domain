/** 规律揭示：逐条给线索，第 reveal_after 条后揭示。 */

export function observe(
  rule: Record<string, any>,
  progress: Record<string, any>,
  currentSan: number,
  alreadyKnown = false
): [string, boolean, number] {
  if (alreadyKnown || progress.discovered) {
    return [`你已掌握规律：${rule.counter_method ?? '结合线索应对其行为。'}`, false, currentSan]
  }
  const clues: string[] = Array.isArray(rule.clues) ? rule.clues : []
  if (!clues.length) return ['暂时没有发现新的线索。', false, currentSan]
  const index = Math.max(0, Number(progress.clue_index ?? 0))
  if (index >= clues.length) return ['没有新的线索；继续观察或尝试已知反制。', false, currentSan]
  const clue = String(clues[index])
  progress.clue_index = index + 1
  const revealAfter = Math.max(1, Number(rule.reveal_after ?? clues.length))
  const discovered = index + 1 >= revealAfter
  if (discovered) {
    progress.discovered = true
    currentSan = Math.max(0, currentSan - Number(rule.discovery_san_cost ?? 5))
  }
  return [clue, discovered, currentSan]
}

export function revealFromCounteraction(
  rule: Record<string, any>,
  progress: Record<string, any>,
  currentSan: number
): [boolean, number] {
  if (progress.discovered) return [false, currentSan]
  progress.discovered = true
  currentSan = Math.max(0, currentSan - Number(rule.discovery_san_cost ?? 5))
  return [true, currentSan]
}
