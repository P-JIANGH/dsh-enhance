/**
 * Pure parser for the human `/memory` command (design-memory §7.2).
 * Supports double/single quotes and backslash escapes for free-text flags.
 *
 * @module dsh-enhance/features/memory/command-parse
 */

/** Parsed human memory command union. */
export type MemoryCommand =
  | { kind: 'list'; stream?: string }
  | { kind: 'show'; id: string }
  | { kind: 'approve'; id: string; expect: string }
  | { kind: 'reject'; id: string }
  | { kind: 'resolve'; id: string; action: 'keep-canon' | 'overwrite-canon'; expect: string }
  | { kind: 'decide'; target: 'project' | 'profile'; topic: string; text: string }
  | { kind: 'canon'; target: 'project' | 'profile'; op: 'add'; topics: string[]; text: string }
  | { kind: 'canon'; target: 'project' | 'profile'; op: 'edit'; clauseId: string; topics?: string[]; text?: string }
  | { kind: 'canon'; target: 'project' | 'profile'; op: 'remove'; clauseId: string }
  | { kind: 'handoff'; target: 'project' | 'profile'; summary: string; next: string; open?: string; stream?: string; conflictsWith?: string[] }
  | { kind: 'forget'; what: 'topic' | 'stream' | 'handoff'; name: string; target?: 'project' | 'profile' }

/** Parser result. */
export type ParseCommandResult = { ok: true; command: MemoryCommand } | { ok: false; error: string }

const VALUE_FLAGS = new Set(['expect', 'stream', 'text', 'topics', 'open', 'summary', 'next', 'conflicts'])
const BOOL_FLAGS = new Set(['profile'])

/** Split raw input on whitespace, honoring quotes and backslash escapes. */
export function tokenizeMemoryInput(input: string): { ok: true; tokens: string[] } | { ok: false; error: string } {
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let started = false
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!
    if (quote) {
      if (ch === '\\' && i + 1 < input.length) {
        current += input[++i]!
      } else if (ch === quote) {
        quote = null
      } else {
        current += ch
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      started = true
    } else if (ch === '\\' && i + 1 < input.length) {
      current += input[++i]!
      started = true
    } else if (/\s/.test(ch)) {
      if (started) { tokens.push(current); current = ''; started = false }
    } else {
      current += ch
      started = true
    }
  }
  if (quote) return { ok: false, error: 'unterminated quote' }
  if (started) tokens.push(current)
  return { ok: true, tokens }
}

interface ParsedFlags {
  words: string[]
  flags: Record<string, string | true>
}

function parseFlags(tokens: string[]): { ok: true; value: ParsedFlags } | { ok: false; error: string } {
  const words: string[] = []
  const flags: Record<string, string | true> = {}
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if (!token.startsWith('--')) { words.push(token); continue }
    const name = token.slice(2)
    if (Object.hasOwn(flags, name)) return { ok: false, error: `duplicate option --${name}` }
    if (BOOL_FLAGS.has(name)) {
      flags[name] = true
    } else if (VALUE_FLAGS.has(name)) {
      const next = tokens[i + 1]
      if (next === undefined) return { ok: false, error: `option --${name} requires a value` }
      flags[name] = next
      i++
    } else {
      return { ok: false, error: `unknown option --${name}` }
    }
  }
  return { ok: true, value: { words, flags } }
}

function rejectUnknownFlags(flags: Record<string, string | true>, allowed: readonly string[]): string | undefined {
  const bad = Object.keys(flags).find(name => !allowed.includes(name))
  return bad === undefined ? undefined : `unknown/forbidden option --${bad}`
}

function stringFlag(flags: Record<string, string | true>, name: string): string | undefined {
  const value = flags[name]
  return typeof value === 'string' ? value : undefined
}

function commaList(value: string): string[] | undefined {
  const parts = value.split(',').map(part => part.trim()).filter(Boolean)
  return parts.length > 0 ? parts : undefined
}

/**
 * Parse raw `/memory` input (everything after the command name, typically
 * invocation.rawInput). Return a structured command or an error message.
 */
export function parseMemoryCommand(rawInput: string): ParseCommandResult {
  const lexed = tokenizeMemoryInput(rawInput)
  if (!lexed.ok) return lexed
  const { tokens } = lexed
  if (tokens.length === 0 || tokens[0] === 'list') {
    const parsed = parseFlags(tokens[0] === 'list' ? tokens.slice(1) : tokens)
    if (!parsed.ok) return parsed
    const denied = rejectUnknownFlags(parsed.value.flags, ['stream'])
    if (denied) return { ok: false, error: denied }
    if (parsed.value.words.length > 0) return { ok: false, error: 'usage: /memory [list] [--stream <id>]' }
    return { ok: true, command: { kind: 'list', ...(stringFlag(parsed.value.flags, 'stream') ? { stream: stringFlag(parsed.value.flags, 'stream')! } : {}) } }
  }
  const sub = tokens[0]!
  const parsed = parseFlags(tokens)
  if (!parsed.ok) return parsed
  const { words, flags } = parsed.value
  if (sub === 'show') {
    const denied = rejectUnknownFlags(flags, [])
    if (denied) return { ok: false, error: denied }
    if (words.length !== 2) return { ok: false, error: 'usage: /memory show <id>' }
    return { ok: true, command: { kind: 'show', id: words[1]! } }
  }
  if (sub === 'approve') {
    const denied = rejectUnknownFlags(flags, ['expect'])
    if (denied) return { ok: false, error: denied }
    const expect = stringFlag(flags, 'expect')
    if (words.length !== 2 || !expect) return { ok: false, error: 'usage: /memory approve <id> --expect <token>' }
    return { ok: true, command: { kind: 'approve', id: words[1]!, expect } }
  }
  if (sub === 'reject') {
    const denied = rejectUnknownFlags(flags, [])
    if (denied) return { ok: false, error: denied }
    if (words.length !== 2) return { ok: false, error: 'usage: /memory reject <id>' }
    return { ok: true, command: { kind: 'reject', id: words[1]! } }
  }
  if (sub === 'resolve') {
    const denied = rejectUnknownFlags(flags, ['expect'])
    if (denied) return { ok: false, error: denied }
    const expect = stringFlag(flags, 'expect')
    if (words.length !== 3 || !expect || (words[2] !== 'keep-canon' && words[2] !== 'overwrite-canon')) {
      return { ok: false, error: 'usage: /memory resolve <id> <keep-canon|overwrite-canon> --expect <token>' }
    }
    return { ok: true, command: { kind: 'resolve', id: words[1]!, action: words[2], expect } }
  }
  if (sub === 'decide') {
    const denied = rejectUnknownFlags(flags, ['profile'])
    if (denied) return { ok: false, error: denied }
    if (words.length < 3) return { ok: false, error: 'usage: /memory decide [--profile] <topic> <text>' }
    const topic = words[1]!
    const text = words.slice(2).join(' ')
    if (!text) return { ok: false, error: 'text must be non-empty' }
    return { ok: true, command: { kind: 'decide', target: flags.profile ? 'profile' : 'project', topic, text } }
  }
  if (sub === 'canon') {
    const denied = rejectUnknownFlags(flags, ['profile', 'topics', 'text'])
    if (denied) return { ok: false, error: denied }
    const target = flags.profile ? 'profile' : 'project'
    const op = words[1]
    if (op === 'add') {
      if (words.length !== 2) return { ok: false, error: 'usage: /memory canon add [--profile] --topics a,b --text <text>' }
      const topicsFlag = stringFlag(flags, 'topics')
      const text = stringFlag(flags, 'text')
      const topics = topicsFlag ? commaList(topicsFlag) : undefined
      if (!topics || !text) return { ok: false, error: 'canon add requires --topics a,b and --text <text>' }
      return { ok: true, command: { kind: 'canon', target, op: 'add', topics, text } }
    }
    if (op === 'edit') {
      if (words.length !== 3) return { ok: false, error: 'usage: /memory canon edit [--profile] <clauseId> [--topics a,b] [--text <text>]' }
      const topicsFlag = stringFlag(flags, 'topics')
      const text = stringFlag(flags, 'text')
      if (topicsFlag === undefined && text === undefined) return { ok: false, error: 'canon edit needs --topics and/or --text' }
      const topics = topicsFlag !== undefined ? commaList(topicsFlag) : undefined
      if (topicsFlag !== undefined && !topics) return { ok: false, error: '--topics must be a non-empty comma list' }
      return { ok: true, command: { kind: 'canon', target, op: 'edit', clauseId: words[2]!, ...(topics ? { topics } : {}), ...(text !== undefined ? { text } : {}) } }
    }
    if (op === 'remove') {
      if (words.length !== 3 || flags.topics !== undefined || flags.text !== undefined) return { ok: false, error: 'usage: /memory canon remove [--profile] <clauseId>' }
      return { ok: true, command: { kind: 'canon', target, op: 'remove', clauseId: words[2]! } }
    }
    return { ok: false, error: 'usage: /memory canon <add|edit|remove> ...' }
  }
  if (sub === 'handoff') {
    const denied = rejectUnknownFlags(flags, ['profile', 'stream', 'summary', 'next', 'open', 'conflicts'])
    if (denied) return { ok: false, error: denied }
    if (words.length !== 1) return { ok: false, error: 'usage: /memory handoff [--profile] [--stream <id>] --summary <text> --next <text> [--open <text>] [--conflicts <ids>]' }
    const summary = stringFlag(flags, 'summary')
    const next = stringFlag(flags, 'next')
    if (!summary || !next) return { ok: false, error: 'handoff requires --summary and --next' }
    const target = flags.profile ? 'profile' : 'project'
    const stream = stringFlag(flags, 'stream')
    if (target === 'profile' && stream !== undefined) return { ok: false, error: 'Profile handoffs use the fixed main stream; do not pass --stream' }
    const conflictsFlag = stringFlag(flags, 'conflicts')
    const conflictsWith = conflictsFlag !== undefined ? commaList(conflictsFlag) : undefined
    if (conflictsFlag !== undefined && !conflictsWith) return { ok: false, error: '--conflicts must be a non-empty comma list' }
    const open = stringFlag(flags, 'open')
    return { ok: true, command: {
      kind: 'handoff', target, summary, next,
      ...(open !== undefined ? { open } : {}),
      ...(stream !== undefined ? { stream } : {}),
      ...(conflictsWith ? { conflictsWith } : {}),
    } }
  }
  if (sub === 'forget') {
    const denied = rejectUnknownFlags(flags, ['profile'])
    if (denied) return { ok: false, error: denied }
    if (words.length !== 3) return { ok: false, error: 'usage: /memory forget [--profile] <topic|stream|handoff> <name|id>' }
    const what = words[1]
    if (what !== 'topic' && what !== 'stream' && what !== 'handoff') return { ok: false, error: 'forget target must be topic, stream or handoff' }
    const target = flags.profile ? 'profile' : what === 'handoff' ? undefined : 'project'
    return { ok: true, command: { kind: 'forget', what, name: words[2]!, ...(target ? { target } : {}) } }
  }
  return { ok: false, error: `unknown subcommand: ${sub}` }
}
