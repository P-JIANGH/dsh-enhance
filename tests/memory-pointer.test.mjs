import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MEMORY_POINTER_ORDER, MEMORY_POINTER_SECTION, MEMORY_POINTER_TEXT, registerMemoryPointer,
} from '../lib/features/memory/pointer.js'

function fakeCtx() {
  const sections = []
  let effects = 0
  const ctx = {
    systemPrompt: {
      section(definition) {
        sections.push(definition)
        return () => {}
      },
    },
    effect(run) {
      effects++
      return run()
    },
  }
  return { ctx, sections, effects: () => effects }
}

test('[memory/pointer] disabled registers no system section and reads nothing', () => {
  const fake = fakeCtx()
  const dispose = registerMemoryPointer(fake.ctx, false)
  assert.equal(typeof dispose, 'function')
  assert.equal(fake.effects(), 0)
  assert.equal(fake.sections.length, 0)
})

test('[memory/pointer] enabled registers one static, non-interpolated section that names the pull tools', () => {
  const fake = fakeCtx()
  const dispose = registerMemoryPointer(fake.ctx, true)
  assert.equal(typeof dispose, 'function')
  assert.equal(fake.effects(), 1)
  assert.equal(fake.sections.length, 1)
  const section = fake.sections[0]
  assert.equal(section.name, MEMORY_POINTER_SECTION)
  assert.equal(section.order, MEMORY_POINTER_ORDER)
  assert.equal(section.text, MEMORY_POINTER_TEXT)
  assert.equal(section.interpolate, false)
  assert.equal('text' in section && typeof section.text, 'string')
  for (const tool of ['dsh_enhance_memory_overview', 'dsh_enhance_memory_read', 'dsh_enhance_memory_list']) {
    assert.ok(section.text.includes(tool), `pointer names ${tool}`)
  }
  assert.ok(section.text.includes('不会自动注入'), 'pointer states memory is pull-only')
  assert.equal(section.text.includes('revision'), false, 'no dynamic revision values in the static pointer')
})
