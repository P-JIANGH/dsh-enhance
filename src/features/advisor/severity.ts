/**
 * Advisor severity parsing (architecture advisor). The advisor sub-model emits a
 * strict `ADVISOR: <severity>\n<body>` envelope (see prompts/modes/advisor.md).
 * This parser extracts the severity and suggestion body so the runtime can map
 * `concern`/`blocker` → `agent.steer()` and `nit` → `agent.inject()`, and lets
 * unit tests pin the contract independent of the live loop.
 * @module dsh-enhance/features/advisor/severity
 */

/** The three supported advisor severities. */
export type AdvisorSeverity = 'nit' | 'concern' | 'blocker'

/** Hard cap on the injected suggestion body so an overlong answer cannot flood the main context. */
export const MAX_EMISSION_BODY_CHARS = 800

/** A parsed advisor emission, or null when the text carries no emission (`NONE`). */
export interface AdvisorEmission {
  /** The severity the advisor wants. */
  severity: AdvisorSeverity
  /** The trimmed suggestion body following the marker line. */
  body: string
}

/** Severity order used for binding decisions: blocker most forceful. */
export const SEVERITY_ORDER: Record<AdvisorSeverity, number> = { nit: 0, concern: 1, blocker: 2 }

/** Parse the base marker; returns matched severity text or undefined. */
const MARKER = /^\s*ADVISOR:\s*(nit|concern|blocker|NONE)\s*$/im

/**
 * Parse an advisor output envelope.
 * - No marker or an explicit `NONE` marker → `null` (nothing to emit).
 * - A `nit|concern|blocker` marker yields an {@link AdvisorEmission}; the body is
 *   everything after the marker line, trimmed.
 * @param text - the advisor's raw review output.
 * @returns the parsed emission, or `null` when there is nothing to surface.
 */
export function parseAdvisorEmission(text: string): AdvisorEmission | null {
  if (!text) return null
  const m = MARKER.exec(text)
  if (!m) return null
  const sev = (m[1] ?? '').toLowerCase()
  if (sev === 'none') return null
  // Body = lines strictly after the marker line.
  const markerIndex = text.search(MARKER)
  const rest = text.slice(markerIndex)
  const nl = rest.indexOf('\n')
  const fullBody = (nl === -1 ? '' : rest.slice(nl + 1)).trim()
  const body = fullBody.length > MAX_EMISSION_BODY_CHARS
    ? fullBody.slice(0, MAX_EMISSION_BODY_CHARS - 1) + '…'
    : fullBody
  if (!body) return null // a marker with no body carries no actionable advice
  return { severity: sev as AdvisorSeverity, body }
}

/**
 * Whether the review declared *on purpose* that it has nothing to raise
 * (`ADVISOR: NONE` — the output contract's "on track" reply, see
 * `prompts/modes/advisor.md`).
 *
 * {@link parseAdvisorEmission} returns `null` for `NONE` **and** for text that
 * carries no marker at all, so a caller holding only the parsed value cannot
 * tell "the reviewer judged this turn clean" from "the reviewer ignored the
 * output contract". The diagnostic surface has to say which one happened —
 * that difference is the whole reason an outcome is reported.
 * @param text - the advisor's raw review output.
 * @returns true when the explicit `NONE` marker is present.
 */
export function declaresNoEmission(text: string): boolean {
  const m = MARKER.exec(text)
  return m !== null && (m[1] ?? '').toLowerCase() === 'none'
}
