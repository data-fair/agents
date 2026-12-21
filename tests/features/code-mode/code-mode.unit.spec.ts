/**
 * stateless unit tests of the code_mode engine (api/src/code-mode): the real sandbox (QuickJS WASM through
 * @ai-sdk/code-mode), the console prelude, how a result and an error read to the model.
 */
import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import { tool, jsonSchema } from 'ai'
import { CodeModeToolError } from '@ai-sdk/code-mode'
import { createScriptTool } from '../../../api/src/code-mode/tool.ts'
import { describeScriptTool, directOnlyNames, wrapScript, SCRIPT_RESULT_CHARS } from '../../../api/src/code-mode/operations.ts'

const echo = tool({
  description: 'Echoes a value',
  inputSchema: jsonSchema<{ value: string }>({ type: 'object', required: ['value'], properties: { value: { type: 'string' } } }),
  execute: async ({ value }) => `echo:${value}`
})
const slow = tool({
  description: 'Waits',
  inputSchema: jsonSchema({ type: 'object', properties: {} }),
  execute: async (_input, opts) => await new Promise((resolve, reject) => {
    const t = setTimeout(() => resolve('late'), 5_000)
    opts?.abortSignal?.addEventListener('abort', () => { clearTimeout(t); reject(opts.abortSignal!.reason) })
  })
})
const run = (t: any, js: string, signal?: AbortSignal) => t.execute({ js }, { toolCallId: 'c1', messages: [], abortSignal: signal })

test.describe('code_mode engine', () => {
  test('plain scripting: the return value, as JSON, is what the model reads', async () => {
    const t = createScriptTool({})
    assert.equal(await run(t, 'const rows = [{n: 3}, {n: 1}]; return rows.map(r => r.n).sort()'), '[\n  1,\n  3\n]')
    assert.equal(await run(t, 'return "plain text"'), 'plain text')
    assert.equal(await run(t, 'const x = 1'), 'The script returned nothing.')
  })

  test('the sandbox has no fetch, timers, require or process', async () => {
    const t = createScriptTool({})
    assert.equal(await run(t, 'return [typeof fetch, typeof setTimeout, typeof require, typeof process].join()'), 'undefined,undefined,undefined,undefined')
  })

  test('a tool is an async function; its result is what execute returns', async () => {
    const t = createScriptTool({ echo })
    assert.equal(await run(t, 'const a = await tools.echo({ value: "a" }); return a + "!"'), 'echo:a!')
  })

  test('tools lists the tools a script can call, and no other: typeof, in and Object.keys tell the truth', async () => {
    const t = createScriptTool({ echo })
    const out = JSON.parse(await run(t, 'return { keys: Object.keys(tools), echo: typeof tools.echo, missing: typeof tools.missing_tool, inEcho: "echo" in tools, inMissing: "missing_tool" in tools }'))
    assert.deepEqual(out, { keys: ['echo'], echo: 'function', missing: 'undefined', inEcho: true, inMissing: false })
  })

  test('a script may declare its own tools binding', async () => {
    assert.equal(await run(createScriptTool({ echo }), 'const tools = 1\nreturn tools'), '1')
  })

  test('console output is returned after the result, never written to the server', async () => {
    const t = createScriptTool({})
    const out = await run(t, 'console.log("rows:", 2, { ok: true }); console.error("careful"); return 1')
    assert.equal(out, '1\n\nConsole output:\nrows: 2 {"ok":true}\ncareful')
  })

  test('globalThis.console is the captured one too, never the server\'s stdout', async () => {
    const out = await run(createScriptTool({}), 'globalThis.console.log("via global"); return 1')
    assert.equal(out, '1\n\nConsole output:\nvia global')
  })

  test('a tool never receives __proto__ or constructor keys a script built', async () => {
    let received: any
    const spy = tool({
      description: 'Records its input',
      inputSchema: jsonSchema({ type: 'object' }),
      execute: async (input: any) => { received = input; return 'ok' }
    })
    await run(createScriptTool({ spy }), 'await tools.spy(JSON.parse(\'{"a":1,"__proto__":{"polluted":true},"nested":{"constructor":{"prototype":{"x":1}},"b":2}}\')); return 1')
    assert.deepEqual(Object.keys(received).sort(), ['a', 'nested'])
    assert.deepEqual(Object.keys(received.nested), ['b'])
    assert.equal(({} as any).polluted, undefined)
  })

  test('too many calls at once is said as such, not as too many calls', async () => {
    const out = await run(createScriptTool({ slow }, { policy: { timeoutMs: 2000 } }), 'await Promise.all(Array.from({ length: 9 }, () => tools.slow({}))); return 1').catch((e: Error) => e.message)
    assert.doesNotMatch(String(out), /more than 100 tool calls/)
    assert.match(String(out), /at once/)
  })

  test('console.log of a circular value or a BigInt does not fail the script', async () => {
    const out = await run(createScriptTool({}), 'const a = {}; a.self = a; console.log(a, 1n); return 1')
    assert.match(String(out), /^1\n\nConsole output:\n/)
  })

  test('the prelude keeps the script\'s line numbers', async () => {
    const lines = wrapScript('first\nsecond').split('\n')
    assert.ok(lines[0].endsWith('first'), 'the prelude and the script\'s first line share line 1')
    assert.equal(lines[1], 'second')
  })

  test('Papa is papaparse, for CSV: quoted fields, header rows and unparse', async () => {
    const out = await run(createScriptTool({}), [
      'const rows = Papa.parse(\'id,label\\n1,"a, b"\\n2,"say ""hi"""\\n\', { header: true, skipEmptyLines: true }).data',
      'return { rows, csv: Papa.unparse(rows.filter(r => r.id === "2")) }'
    ].join('\n'))
    assert.deepEqual(JSON.parse(out), { rows: [{ id: '1', label: 'a, b' }, { id: '2', label: 'say "hi"' }], csv: 'id,label\r\n2,"say ""hi"""' })
  })

  test('papaparse is loaded only by a script that names Papa, below the script so its lines stay the model\'s', async () => {
    assert.doesNotMatch(wrapScript('return 1'), /Papa Parse/)
    const lines = wrapScript('Papa.parse("a")\nsecond').split('\n')
    assert.ok(lines[0].endsWith('Papa.parse("a")'))
    assert.equal(lines[1], 'second')
    assert.equal(await run(createScriptTool({}), 'const rows = Papa.parse("a,b").data\nreturn rows[0].length'), '2')
  })

  test('the 64 KiB a script may be is the model\'s own, papaparse not counted', async () => {
    const filler = `// ${'x'.repeat(60 * 1024)}\n`
    assert.equal(await run(createScriptTool({}), `${filler}return Papa.parse("a,b").data[0].length`), '2')
    await assert.rejects(run(createScriptTool({}), `// ${'x'.repeat(65 * 1024)}\nreturn 1`), /longer than 64 KiB/)
  })

  // Node's TypeScript stripper runs on the API's own thread, and a few KB of nested brackets overflowed its
  // WASM stack and left it broken for the whole process (every later typed script failed, every tenant's).
  test('a script nesting brackets deeper than any real code is refused before it is stripped', async () => {
    await assert.rejects(run(createScriptTool({}), `return ${'('.repeat(2000)}1${')'.repeat(2000)}`), /nests brackets more than 200 deep/)
    assert.equal(await run(createScriptTool({}), `const f = (x: number): number[] => [${'['.repeat(50)}x${']'.repeat(50)}].flat(Infinity) as number[]\nreturn f(3)[0]`), '3')
  })

  test('Papa is declared in TypeScript right after the tools, as part of the API a script is written against', async () => {
    const description = String(createScriptTool({ echo }).description)
    const tools = description.indexOf('type ToolResult =')
    const papa = description.indexOf('declare const Papa')
    assert.ok(tools !== -1 && papa > tools, 'declared after the tools')
    assert.ok(papa < description.indexOf('console.log output'), 'before the prose')
    assert.match(description, /parse\(text: string, config\?: \{[^}]*header\?: boolean/)
    assert.match(description, /unparse\(/)
    assert.equal((description.match(/papaparse/g) ?? []).length, 1, 'introduced once')
  })

  test('the description says to work in UTC: a script\'s local time zone is the server\'s', () => {
    const description = describeScriptTool({})
    assert.match(description, /local time zone is the server's/)
    assert.match(description, /YYYY-MM-DD/)
  })

  test('a tool error thrown as CodeModeToolError keeps its message', async () => {
    const failing = tool({ description: 'fails', inputSchema: jsonSchema<Record<string, never>>({ type: 'object', properties: {} }), execute: async (): Promise<string> => { throw new CodeModeToolError('dataset not found') } })
    const t = createScriptTool({ failing })
    assert.equal(await run(t, 'try { await tools.failing({}) } catch (e) { return e.message }'), 'dataset not found')
    await assert.rejects(run(t, 'await tools.failing({})'), /dataset not found/)
  })

  test('a syntax error names itself', async () => {
    await assert.rejects(run(createScriptTool({}), 'const = 2'), /SyntaxError/)
  })

  test('limits are named: wall clock, an unawaited call, a result over 20,000 characters', async () => {
    const t = createScriptTool({ slow, echo }, { policy: { timeoutMs: 300 } })
    await assert.rejects(run(t, 'await tools.slow({})'), /ran for more than 0\.3 s/)
    await assert.rejects(run(createScriptTool({ echo }), 'tools.echo({ value: "x" }); return 1'), /await every tool call/)
    const big = await run(createScriptTool({}), `return "x".repeat(${SCRIPT_RESULT_CHARS + 5000})`)
    assert.match(big, /rest of this result dropped to free context — 25000 chars in total/)
  })

  test('an abort stops the script and is passed through untouched', async () => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(new Error('stopped by the person')), 100)
    await assert.rejects(run(createScriptTool({ slow }), 'await tools.slow({})', controller.signal))
    assert.ok(controller.signal.aborted)
  })

  test('the description lists no tool: it is the same whatever the tools', async () => {
    // As codeFacingTools passes them: no description where the script calls the tool as the model does.
    const description = String(createScriptTool({ echo: { ...echo, description: undefined } }).description)
    assert.equal(description, String(createScriptTool({ slow: { ...slow, description: undefined } }).description))
    assert.equal(description, String(createScriptTool({}).description))
    assert.doesNotMatch(description, /echo:/)
    assert.doesNotMatch(description, /declare const tools/)
    assert.doesNotMatch(description, /Tool call examples/)
    assert.match(description, /tools\.<name>\(input\)/)
    assert.match(description, /type ToolResult = /)
  })

  test('a tool whose script form differs from the model\'s keeps its signature, and only it', async () => {
    // As codeFacingTools passes the file tools: a description only when the script's tool differs (codeDescription).
    const readFile = tool({
      description: 'Read the whole text of one of your text files, as a string: no line numbers, no pages.',
      inputSchema: jsonSchema({ type: 'object', required: ['file_path'], properties: { file_path: { type: 'string' } } }),
      execute: async () => 'text'
    })
    const description = String(createScriptTool({ read_file: readFile, echo: { ...echo, description: undefined } }).description)
    assert.match(description, /read_file: \(input: \{ file_path: string; \}\) =>/)
    assert.match(description, /no line numbers, no pages/)
    assert.doesNotMatch(description, /echo:/)
    assert.doesNotMatch(description, /Tool call examples/)
  })

  test('the description names only what the turn offers: direct-only tools, approvals, files', () => {
    // A personal assistant's turn: no planning, no access request, no approval, no file
    const bare = describeScriptTool({ person: true, directOnly: directOnlyNames(['wait_for_user_action', 'read_skill', 'load_tools', 'code_mode', 'echo']) })
    assert.match(bare, /wait_for_user_action and read_skill can only be called directly/)
    for (const word of ['approval', 'plan_task', 'request_web_access', 'read_file', 'write_file']) assert.ok(!bare.includes(word), word)
    // A configured agent's chat with an administrator
    const full = describeScriptTool({ person: true, approvals: true, files: true, directOnly: directOnlyNames(['request_web_access', 'plan_task', 'update_task', 'read_skill', 'echo']) })
    assert.match(full, /request_web_access, plan_task, update_task and read_skill can only be called directly/)
    assert.match(full, /pauses the script/)
    assert.match(full, /read_file\(files\[0\]\.file_path\)/)
    // A task run: a tool that needs approval cannot be called from a script, and the description says so
    assert.match(describeScriptTool({ approvals: true, directOnly: [] }), /^Tools that need approval can only be called directly\.$/m)
    assert.doesNotMatch(describeScriptTool({}), /can only be called directly/)
  })
})

test('the js argument describes the script, without the examples the description no longer has', async () => {
  const schema = await (createScriptTool({ echo }).inputSchema as any).jsonSchema
  assert.deepEqual(Object.keys(schema.properties), ['js'])
  assert.deepEqual(schema.required, ['js'])
  assert.doesNotMatch(schema.properties.js.description, /example/i)
})
