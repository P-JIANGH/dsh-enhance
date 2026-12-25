/**
 * Advisor emission guard (architecture advisor). dsh has no built-in equivalent
 * to omp's emission guard, so this module installs a per-agent policy that:
 * 1. permits at most one emission per rolling window per agent (regardless of
 *    whether the wording changed), and
 * 2. enforces a per-session injected-character budget so advice cannot grow the
 *    main context without bound over a long session.
 *
 * Pure logic with an injectable clock, so it is directly unit-testable.
 * @module dsh-enhance/features/advisor/emission-guard
 */

/** Rolled-back window (ms) over which at most one emission may pass. */
export const DEFAULT_EMISSION_WINDOW_MS = 30_000

/** Maximum total suggestion-body characters injected per agent over its lifetime. */
export const DEFAULT_MAX_EMISSION_CHARS = 6000

/** Emission-guard state for one agent. Lives for the plugin lifetime. */
export interface EmissionGuardState {
  lastEmittedAt: number
  usedChars: number
}

/** A rolling de-dupe + rate-limit gate against per-agent emissions. */
export function createEmissionGuard(
  now: () => number = Date.now,
  windowMs = DEFAULT_EMISSION_WINDOW_MS,
  maxChars = DEFAULT_MAX_EMISSION_CHARS,
) {
  const perAgent = new Map<string, EmissionGuardState>()

  /**
   * Decide whether an emission with the given body may be surfaced for `agentId`.
   * - Suppressed when the window has not elapsed since the last emission, even
   *   when the wording/severity changed.
   * - Suppressed when the session's injected-character budget would be exceeded.
   * @param agentId - main-agent identity to key on.
   * @param body - advisor suggestion body (used for the de-dupe hash).
   * @returns true when the emission may be delivered.
   */
  function gate(agentId: string, body: string): boolean {
    if (!body) return false
    const t = now()
    const st = perAgent.get(agentId) ?? { lastEmittedAt: -Infinity, usedChars: 0 }
    if (t - st.lastEmittedAt < windowMs) return false
    if (st.usedChars + body.length > maxChars) return false
    perAgent.set(agentId, { lastEmittedAt: t, usedChars: st.usedChars + body.length })
    return true
  }

  /** Forget an agent's guard state (on agent disposal). */
  function clear(agentId: string): void {
    perAgent.delete(agentId)
  }

  return { gate, clear }
}
