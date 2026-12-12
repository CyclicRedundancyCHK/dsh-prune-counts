import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const cli = resolve(process.argv[2] ?? 'node_modules/@deepseek-ai/dsh/lib/bin.js')
const spec = resolve(process.argv[3] ?? 'dsh-prune-counts-1.0.0.tgz')
const root = await mkdtemp(join(tmpdir(), 'dsh-counts-'))
const cwd = join(root, 'workspace')
const patch = join(root, 'test.yml')
const enable = await readFile(new URL('../examples/enable.yml', import.meta.url), 'utf8')
let calls
let observed
let failure

// Only the assistant stream is synthetic. The tool, session, token meter,
// compaction pass and following model request are provided by the actual CLI.
const server = createServer(async (req, res) => {
  try {
    assert.equal(req.url, '/v1/messages')
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks))
    assert.ok(body.tools?.some(tool => tool.name === 'read'), 'Expected normal read-capable model call')
    assert.ok(++calls <= 2, 'Unexpected additional model request')
    const read = calls === 1
    if (!read) {
      const result = body.messages.flatMap(m => m.content)
        .find(b => b.type === 'tool_result' && b.tool_use_id === 'read_409')
      assert.ok(result && !result.is_error, 'Read failed: ' + JSON.stringify(result)?.slice(0, 250))
      observed = typeof result.content === 'string' ? result.content : result.content.map(b => b.text).join('')
    }
    const block = read
      ? { type: 'tool_use', name: 'read', id: 'read_409', input: {} }
      : { type: 'text', text: '' }
    const delta = read
      ? { type: 'input_json_delta', partial_json: JSON.stringify({ file_path: 'fixture.txt', limit: 409 }) }
      : { type: 'text_delta', text: 'finished' }
    const stream = [
      { type: 'message_start', message: { id: 'msg_' + calls, type: 'message', role: 'assistant',
        model: body.model, content: [], usage: { input_tokens: 8, output_tokens: 0 } } },
      { type: 'content_block_start', index: 0, content_block: block },
      { type: 'content_block_delta', index: 0, delta },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: read ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 8 } },
      { type: 'message_stop' },
    ]
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const event of stream) res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n')
    res.end()
  } catch (error) {
    failure ??= error
    res.writeHead(400).end()
  }
})

async function dsh(...args) {
  const child = spawn(process.execPath, [cli, ...args], {
    cwd, windowsHide: true, timeout: 90_000, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, DSH_HOME: join(root, 'home'), DSH_TELEMETRY_DISABLED: '1',
      DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + server.address().port, DEEPSEEK_API_KEY: 'test-only' },
  })
  let out = ''
  let err = ''
  child.stdout.on('data', b => { out += b })
  child.stderr.on('data', b => { err += b })
  const [code] = await once(child, 'close')
  if (failure) throw failure
  assert.equal(code, 0, err.slice(-2200) + out.slice(-800))
  return out
}

async function run(enabled, pressure = true) {
  calls = 0
  observed = undefined
  // Leave headroom for different shell/tool schemas in the Windows and Linux profiles.
  await writeFile(patch, '- id: session-title-llm\n  disabled: true\n' +
    '- id: session-persistence-jsonl\n  config:\n    root: ' + JSON.stringify(join(root, 'sessions')) +
    '\n    compression: none\n' +
    (pressure ? '- id: compaction-basic\n  config:\n    thresholdRatio: 0.012\n    retainTokens: 0\n' : '') +
    (enabled ? enable : ''))
  const output = await dsh('--profile', 'headless', '--patch', patch,
    '--permission-mode', 'read-only', '--json', 'Read fixture.txt.')
  assert.match(output, /finished/)
  assert.equal(calls, 2)
  assert.ok(observed.isWellFormed())
  return observed
}

function compare(full, stock, counted) {
  const points = Array.from(full)
  assert.ok(full.includes('row-409 🐋'))
  assert.ok(points.length > 8192)
  const head = points.slice(0, 4096).join('')
  const tail = points.slice(-1024).join('')
  const middle = points.slice(4096, -1024)
  const first = head.split('\n').length
  const breaks = middle.filter(ch => ch === '\n').length
  const last = first + breaks - Number(middle.at(-1) === '\n')
  const marker = '\n\n[... tool result middle pruned: ' + middle.length + '/' + points.length +
    ' code points omitted, ' + breaks + ' line breaks (output lines ' + first + '-' + last + ' touched) ...]\n\n'
  assert.equal(stock, head + '\n\n[... tool result middle pruned ...]\n\n' + tail)
  assert.equal(counted, head + marker + tail)
  assert.ok([...counted].length <= 8192)
  console.log('Full / stock / plugin (code points):', points.length, [...stock].length, [...counted].length)
  console.log(marker.trim())
}

// The plain JSONL setting applies only to this run's temporary synthetic data.
// Check the durable input, metering event and source reference separately
// from the model request, where the original result must no longer appear.
async function checkHistory(full, stock, counted) {
  const sessions = join(root, 'sessions')
  const expected = new Set([stock, counted])
  for (const file of await readdir(sessions, { recursive: true })) {
    if (!file.endsWith('.jsonl')) continue
    const lines = await readFile(join(sessions, file), 'utf8')
    const records = lines.trim().split('\n').map(line => JSON.parse(line))
    const index = records.findIndex(r => r.type === 'compaction/prune')
    if (index < 0) continue
    const price = records[index]
    const replacement = records[index + 1]
    assert.equal(replacement.type, 'tool/result')
    assert.ok(price.data.shadowedTokenCount > 0)
    assert.equal(price.data.shadowedSeqs.length, 1)
    assert.deepEqual(replacement.sourceEventSeqs, price.data.shadowedSeqs)
    const [seq] = replacement.sourceEventSeqs
    const original = records.find(r => r.seq === seq)
    assert.equal(original.type, 'tool/result')
    assert.equal(original.data.message.content[0].text, full)
    assert.deepEqual(replacement.surfaceOp, { op: 'replace', startSeq: seq, endSeq: seq })
    assert.ok(expected.delete(replacement.data.message.content[0].text))
  }
  assert.equal(expected.size, 0)
}

try {
  await mkdir(cwd)
  const rows = Array.from({ length: 409 }, (_, i) => 'row-' + (i + 1) + ' 🐋 ' + 'a'.repeat(85))
  await writeFile(join(cwd, 'fixture.txt'), rows.join('\r\n'))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  console.log('DSH', (await dsh('--version')).trim())
  const full = await run(false, false)
  const stock = await run(false)
  await dsh('plugin', '--profile', 'headless', 'add', spec)
  const dump = await dsh('--profile', 'headless', '--dump-config')
  assert.match(dump, /name: ['"]?dsh-prune-counts['"]?\s+disabled: true/)
  const counted = await run(true)
  compare(full, stock, counted)
  await checkHistory(full, stock, counted)
  assert.equal(await run(false), stock, 'Omitting the activation patch must restore the stock marker')
  await dsh('plugin', '--profile', 'headless', 'remove', 'dsh-prune-counts')
  assert.doesNotMatch(await dsh('--profile', 'headless', '--dump-config'), /name: ['"]?dsh-prune-counts/)
  console.log('Verified history, source references, opt-in activation and removal.')
} finally {
  server.close()
  server.closeAllConnections()
  await rm(root, { recursive: true, force: true, maxRetries: 4 })
}
