// Index the concatenated *text blocks*, just as the host does. A code point
// belongs to the output line it terminates. CRLF is a single break at the LF,
// even across blocks. Count a lone CR at its own position.
function measure(blocks, start, end) {
  let offset = 0
  let first = 1
  let last = 1
  let breaks = 0
  let cr = false
  function newline(index) {
    if (index < start) first++
    else if (index < end) breaks++
    if (index < end - 1) last++
  }
  for (const block of blocks) {
    if (block.type !== 'text') continue
    for (const char of block.text) {
      if (cr && char !== '\n') newline(offset - 1)
      if (char === '\n') newline(offset)
      cr = char === '\r'
      offset++
      if (offset > end) return { first, last, breaks }
    }
  }
  if (cr) newline(offset - 1)
  return { first, last, breaks }
}

// Prefer a descriptive marker. The host guarantees room for the original
// marker; tightly configured profiles can still get a short, exact count.
function describe(original, config, total, fallback) {
  const { headChars, tailChars, thresholdChars } = config
  const end = total - tailChars
  const removed = end - headChars
  const budget = thresholdChars - headChars - tailChars
  const { first, last, breaks } = measure(original, headChars, end)
  const counts = removed + '/' + total + ' code points omitted'
  const lines = breaks ? ', ' + breaks + ' line break' + (breaks === 1 ? '' : 's') +
    ' (output lines ' + first + '-' + last + ' touched)' : ''
  const options = [
    '\n\n[... tool result middle pruned: ' + counts + lines + ' ...]\n\n',
    '\n\n[... ' + counts + ' ...]\n\n',
    '\n[omitted ' + removed + ' code points]\n',
  ]
  return options.find(text => text.length <= budget) ?? fallback
}

export function annotate(original, pruned, config, stockMarker) {
  // Locate the inserted marker by its global code-point offset, never by
  // searching for a string that the tool may itself have printed.
  let skip = config.headChars
  for (const [index, block] of pruned.entries()) {
    if (block.type !== 'text') continue
    let position = 0
    for (const char of block.text) {
      if (skip === 0) break
      skip--
      position += char.length
    }
    if (position === block.text.length) continue
    if (!block.text.startsWith(stockMarker, position)) return pruned
    let total = 0
    for (const item of original) {
      if (item.type === 'text') for (const _ of item.text) total++
    }
    const marker = describe(original, config, total, stockMarker)
    const text = block.text.slice(0, position) + marker + block.text.slice(position + stockMarker.length)
    return pruned.with(index, { ...block, text })
  }
  return pruned
}
