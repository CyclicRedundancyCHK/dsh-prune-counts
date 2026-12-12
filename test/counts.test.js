import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { DEFAULTS, PRUNE_MARKER, ToolResultPruner } from '@deepseek-ai/dsh-compaction-tool-result-pruner'
import PruneCounts from '../src/index.js'
import { annotate } from '../src/counts.js'

const text = value => ({ type: 'text', text: value })
const output = blocks => blocks.filter(b => b.type === 'text').map(b => b.text).join('')
const service = (headChars = 1, tailChars = 1, thresholdChars = 160) =>
  new PruneCounts(new Context(), { headChars, tailChars, thresholdChars })
const run = (pruner, input) => output(pruner.pruneContent([text(input)]))

test('inherits the host defaults and entire replay and metering implementation', () => {
  const plugin = new PruneCounts(new Context())
  assert.deepEqual(plugin.config, DEFAULTS)
  assert.equal(plugin.pruneSession, ToolResultPruner.prototype.pruneSession)
  assert.equal(plugin.measureContent, ToolResultPruner.prototype.measureContent)
  assert.equal(plugin.pruneContent([text('🐋'.repeat(8192))]), null)
  const value = run(plugin, '🐋'.repeat(8193))
  assert.ok(value.startsWith('🐋'.repeat(4096) + '\n'))
  assert.match(value, /3073\/8193 code points omitted/)
  assert.ok(value.endsWith('\n' + '🐋'.repeat(1024)))
  assert.equal(plugin.pruneContent([text(value)]), null)
})

test('leaves empty results and non-text payloads alone', () => {
  const plugin = service()
  assert.equal(plugin.pruneContent([]), null)
  assert.equal(plugin.pruneContent([{ type: 'reasoning', text: 'a'.repeat(5000) }]), null)
})

test('accepts only valid host configurations', () => {
  assert.throws(() => service(-2, 0), /headChars/)
  assert.throws(() => service(0, 0.5), /tailChars/)
  assert.throws(() => service(2, 1, PRUNE_MARKER.length + 2), /headChars \+ marker/)
})

test('reports code points for single-line text without inventing line numbers', () => {
  const result = run(service(), '我' + '📝e\u0301'.repeat(100) + '🐋')
  assert.equal(result, '我\n\n[... tool result middle pruned: 300/302 code points omitted ...]\n\n🐋')
})

test('counts line breaks and the output lines touched, including partial lines', () => {
  const result = run(service(2, 1), '1\n' + 'z'.repeat(160) + '\nabc\r\ndef\rx!')
  assert.match(result, /3 line breaks \(output lines 2-5 touched\)/)
})

test('a final omitted newline belongs to the preceding line', () => {
  const result = run(service(), 'A' + 'x'.repeat(200) + '\nB')
  assert.match(result, /1 line break \(output lines 1-1 touched\)/)
})

test('keeps non-text blocks and metadata, including across a split CRLF', () => {
  const a = { type: 'reasoning', text: '\n'.repeat(200) }
  const b = { type: 'image', attachment: { attachmentId: 'sample' } }
  const input = [
    { ...text('A\n' + 'x'.repeat(80) + '\r'), label: 'first' }, a,
    text(''), text('\ny\r'), b, text('z'.repeat(80) + '🐋'),
  ]
  const saved = structuredClone(input)
  const plugin = service(2, 1)
  const result = plugin.pruneContent(input)
  assert.deepEqual(saved, input)
  assert.equal(result.length, 4)
  assert.equal(result[0].label, 'first')
  assert.equal(result[1], a)
  assert.equal(result[2], b)
  assert.deepEqual(result[3], text('🐋'))
  assert.match(result[0].text, /164\/167 code points omitted, 2 line breaks \(output lines 2-4 touched\)/)
})

test('handles cuts inside CRLF at both ends without double counting', () => {
  const value = run(service(2, 2), 'a\r\n' + '1'.repeat(200) + '\r\nb')
  assert.match(value, /202\/206 code points omitted, 1 line break \(output lines 1-2 touched\)/)
})

test('handles zero retained characters and a final lone CR', () => {
  const value = run(service(0, 0), 'b'.repeat(200) + '\r')
  assert.match(value, /201\/201 code points omitted, 1 line break \(output lines 1-1 touched\)/)
})

test('retains literal markers at both boundaries and replaces only the host insertion', () => {
  const edge = '🐋' + PRUNE_MARKER
  const n = [...edge].length
  const input = [text(edge), text('x'.repeat(300)), text(edge)]
  const result = service(n, n, 280).pruneContent(input)
  assert.equal(result[0].text, edge)
  assert.match(result[1].text, /300\/380 code points omitted/)
  assert.equal(result[2].text, edge)
})

test('uses a shorter count when the configured budget is tight', () => {
  const plugin = service(2, 2, PRUNE_MARKER.length + 4)
  const value = run(plugin, 'ab' + '😃\n'.repeat(5000) + 'cd')
  assert.equal(value, 'ab\n[omitted 10000 code points]\ncd')
  assert.ok([...value].length <= plugin.config.thresholdChars)
})

test('keeps both counts when only the line details do not fit', () => {
  const value = run(service(1, 1, 60), 'a\n'.repeat(100))
  assert.equal(value, 'a\n\n[... 198/200 code points omitted ...]\n\n\n')
})

test('returns the stock result unchanged on an unrecognized host layout', () => {
  const unexpected = [text('ABdifferent')]
  assert.equal(annotate([text('A'.repeat(200))], unexpected, service().config, PRUNE_MARKER), unexpected)
})

test('varied budgets and block boundaries retain the same head, tail and block order', () => {
  const tokens = ['猫', '🙂', 'a', '\n', '\r', '🌎', '\u0301']
  const middleBlock = { type: 'reasoning', text: 'not counted' }
  for (let n = 0; n < 200; n++) {
    const length = 200 + n
    const head = n % 16
    const tail = n % 21
    const threshold = PRUNE_MARKER.length + head + tail + n % 120
    const raw = Array.from({ length }, (_, i) => tokens[(n + i * i) % tokens.length])
    const split = (n * 47) % length
    const input = [text(raw.slice(0, split).join('')), middleBlock, text(raw.slice(split).join(''))]
    const plugin = service(head, tail, threshold)
    const result = plugin.pruneContent(input)
    const actual = output(result)
    const stock = new ToolResultPruner(new Context(), plugin.config).pruneContent(input)
    assert.ok(actual.isWellFormed())
    assert.ok([...actual].length <= threshold)
    assert.ok(actual.startsWith(raw.slice(0, head).join('')))
    assert.ok(actual.endsWith(raw.slice(length - tail).join('')))
    assert.equal(result.indexOf(middleBlock), stock.indexOf(middleBlock))
    assert.ok(actual.includes(String(length - head - tail)))
    assert.deepEqual(result, plugin.pruneContent(input))
  }
})
