// @vitest-environment node

import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('../parser/parser.svelte', () => ({
  hasher: vi.fn(),
  risuChatParser: vi.fn(),
}))

vi.mock('../alert', () => ({
  alertConfirm: vi.fn(),
  alertError: vi.fn(),
  alertInput: vi.fn(),
  alertNormal: vi.fn(),
  alertSelect: vi.fn(),
}))

vi.mock('../globalApi.svelte', () => ({ fetchNative: vi.fn(), readImage: vi.fn() }))
vi.mock('../tokenizer', () => ({ tokenize: vi.fn() }))
vi.mock('../util', () => ({
  asBuffer: vi.fn(),
  getPersonaPrompt: vi.fn(),
  getUserIcon: vi.fn(),
  getUserName: vi.fn(),
  parseKeyValue: (template?: string) =>
    template ? template.split('\n').map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]) : [],
}))

vi.mock('../storage/database.svelte', () => ({
  getCurrentCharacter: vi.fn(() => ({})),
  getCurrentChat: vi.fn(() => ({ message: [] })),
  getDatabase: vi.fn(() => ({ characters: [] })),
  setDatabase: vi.fn(),
}))

vi.mock('../stores.svelte', () => ({
  DBState: { db: {} },
  ReloadChatPointer: { update: vi.fn() },
  ReloadGUIPointer: { update: vi.fn() },
  selectedCharID: { subscribe: (run: (value: number) => void) => (run(0), () => undefined) },
}))

vi.mock('./modules', () => ({
  getModuleLorebooks: vi.fn(() => []),
  getModuleTriggers: vi.fn(() => []),
}))

vi.mock('./files/inlays', () => ({ getInlayAsset: vi.fn(), writeInlayImage: vi.fn() }))
vi.mock('./lorebook.svelte', () => ({ loadLoreBookV3Prompt: vi.fn() }))
vi.mock('./memory/hypamemory', () => ({ HypaProcesser: vi.fn() }))
vi.mock('./request/request', () => ({ requestChatData: vi.fn(async () => ({ type: 'success', result: 'ok' })) }))
vi.mock('./stableDiff', () => ({ generateAIImage: vi.fn() }))
vi.mock('../parser/chatVar.svelte', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../parser/chatVar.svelte')>()),
  getGlobalChatVar: vi.fn(() => '1'),
}))

let runScripted: typeof import('./scriptings').runScripted
let runLuaInteractionTrigger: typeof import('./scriptings').runLuaInteractionTrigger

beforeAll(async () => {
  const jsonLua = await readFile(resolve(process.cwd(), 'public/lua/json.lua'), 'utf8')
  vi.stubGlobal('fetch', vi.fn(async () => new Response(jsonLua, { status: 200 })))
  const scriptings = await import('./scriptings')
  runScripted = scriptings.runScripted
  runLuaInteractionTrigger = scriptings.runLuaInteractionTrigger
})

test('does not stop generation when setStateChanged is a no-op', async () => {
  const result = await runScripted(
    `
      function onStart(id)
        return setStateChanged(id, "unchanged", "value")
      end
    `,
    {
      char: {} as never,
      chat: { message: [] } as never,
      setVar: () => false,
      getVar: () => 'null',
      mode: 'start',
    }
  )

  expect(result.stopSending).toBe(false)
  expect(result.res).toBeNull()
})

test('keeps explicit false as the generation stop signal', async () => {
  const result = await runScripted('function onStart() return false end', {
    char: {} as never,
    chat: { message: [] } as never,
    mode: 'start',
  })

  expect(result.res).toBe(false)
  expect(result.stopSending).toBe(true)
})

test.each(['editDisplay', 'editInput', 'editOutput', 'editRequest'])(
  'skips %s without listeners after initializing the script once',
  async (mode) => {
    const getVar = vi.fn(() => 'initialized')
    const code = `
      getChatVar('', 'initialization')
      json.decode = function() error('Unexpected listener dispatch') end
      json.encode = function() error('Unexpected listener dispatch') end
    `
    const data = mode === 'editRequest' ? [{ content: 'hello', role: 'user' as const }] : 'hello'

    for (let index = 0; index < 2; index++) {
      const result = await runScripted(code, {
        char: {} as never,
        chat: { message: [] } as never,
        data,
        getVar,
        meta: {},
        mode,
      })

      expect(result.res).toBe(data)
      expect(result.stopSending).toBe(false)
    }
    expect(getVar).toHaveBeenCalledExactlyOnceWith('initialization')
  }
)

test.each(['editDisplay', 'editInput', 'editOutput', 'editRequest'])(
  'executes registered %s listeners',
  async (mode) => {
    const result = await runScripted(
      `
        local event = '${mode}'
        listenEdit(event, function(id, value, meta)
          return value .. meta.suffix
        end)
      `,
      {
        char: {} as never,
        chat: { message: [] } as never,
        data: 'hello',
        meta: { suffix: ' world' },
        mode,
      }
    )

    expect(result.res).toBe('hello world')
  }
)

test('runs editDisplay without JSON-encoding its value or result', async () => {
  const data = '"quoted"\nline'
  const result = await runScripted(
    `
      listenEdit('editDisplay', function(id, value)
        json.encode = function() error('Unexpected JSON encoding') end
        return value .. ' edited'
      end)
    `,
    {
      char: {} as never,
      chat: { message: [] } as never,
      data,
      meta: {},
      mode: 'editDisplay',
    }
  )

  expect(result.res).toBe(`${data} edited`)
})

test('clears listener registration when script replacement recreates the engine', async () => {
  const options = {
    char: {} as never,
    chat: { message: [] } as never,
    data: 'original',
    mode: 'editDisplay',
  }
  const registered = await runScripted(
    `
      listenEdit('editDisplay', function() return 'edited' end)
    `,
    options
  )
  expect(registered.res).toBe('edited')

  const unregistered = await runScripted(
    `
      json.decode = function() error('Stale listener registration') end
    `,
    options
  )
  expect(unregistered.res).toBe('original')
})

test('tracks a listener registered after initialization', async () => {
  let register: () => void = () => {
    throw new Error('Missing registration callback')
  }
  const code = `
    getChatVar('', function()
      listenEdit('editDisplay', function(id, value) return value .. ' edited' end)
    end)
  `
  const options = {
    char: {} as never,
    chat: { message: [] } as never,
    data: 'original',
    getVar: vi.fn((callback: unknown) => {
      register = callback as () => void
      return ''
    }),
    mode: 'editDisplay',
  }

  const before = await runScripted(code, options)
  expect(before.res).toBe('original')
  register()
  const after = await runScripted(code, options)
  expect(after.res).toBe('original edited')
})

test("getGlobalVar reads the toggles of the script's own chat, as CBS getglobalvar does", async () => {
  const { getGlobalChatVar } = await import('../parser/chatVar.svelte')
  const chat = { id: 'side-chat', message: [] }
  const result = await runScripted(
    `
      listenEdit('editDisplay', function(id, value)
        return value .. getGlobalVar(id, 'toggle_hud')
      end)
    `,
    {
      char: {} as never,
      chat: chat as never,
      data: 'hud:',
      meta: {},
      mode: 'editDisplay',
    }
  )

  expect(result.res).toBe('hud:1')
  expect(getGlobalChatVar).toHaveBeenCalledWith('toggle_hud', { chat })
})

test('passes API results to Lua as plain tables without JS constructors', async () => {
  const result = await runScripted(
    `
      onStart = async(function(id)
        local response = simpleLLM(id, "prompt"):await()
        return { type = type(response), hasConstructor = response.constructor ~= nil }
      end)
    `,
    {
      char: { type: 'character' } as never,
      chat: { message: [] } as never,
      lowLevelAccess: true,
      mode: 'start',
    }
  )

  expect(result.res).toEqual({ type: 'table', hasConstructor: false })
})

// Chat variables belong to the script's chat, not the selected one: display
// Lua of the split's other pane, or a send after a pane switch, read and
// wrote the selected chat's variables.
describe("chat variables follow the script's chat", () => {
  const code = `
    function onStart(id)
      local mood = getChatVar(id, 'mood')
      setChatVar(id, 'mood', 'w-' .. mood)
    end
  `
  let selected: any
  beforeEach(async () => {
    const { DBState } = await import('../stores.svelte')
    selected = { id: 'selected', message: [], scriptstate: { $mood: 'sel' } }
    ;(DBState as any).db = {
      characters: [{ chaId: 'S', type: 'character', chatPage: 0, chats: [selected], defaultVariables: '' }],
      templateDefaultVariables: '',
    }
  })

  test('the chat a send runs for', async () => {
    const sendChat = { id: 'send', message: [], scriptstate: { $mood: 'send' } }
    const char = { chaId: 'B', type: 'character', chatPage: 0, chats: [sendChat], defaultVariables: '' }
    await runScripted(code, { char: char as never, chat: sendChat as never, mode: 'start' })
    expect(sendChat.scriptstate.$mood).toBe('w-send')
    expect(selected.scriptstate.$mood).toBe('sel')
  })

  test('the live chat when the send holds a copy of it', async () => {
    const live = { id: 'send', message: [], scriptstate: { $mood: 'live' } as Record<string, string> }
    const copy = { id: 'send', message: [], scriptstate: { $mood: 'live' } as Record<string, string> }
    const char = { chaId: 'B', type: 'character', chatPage: 0, chats: [live], defaultVariables: '' }
    await runScripted(code, { char: char as never, chat: copy as never, mode: 'start' })
    expect(live.scriptstate.$mood).toBe('w-live')
    expect(copy.scriptstate.$mood).toBe('live')
  })

  test('the pane chat a display script is given with its module context', async () => {
    const paneChat = { id: 'pane', message: [], scriptstate: { $mood: 'pane' } }
    const paneChar = { chaId: 'P', type: 'character', chatPage: 0, chats: [paneChat], defaultVariables: '' }
    await runScripted(code, {
      char: { type: 'simple' } as never,
      moduleContext: { character: paneChar, chat: paneChat } as never,
      mode: 'start',
    })
    expect(paneChat.scriptstate.$mood).toBe('w-pane')
    expect(selected.scriptstate.$mood).toBe('sel')
  })

  test('the selected chat when nothing else is given', async () => {
    const database = await import('../storage/database.svelte')
    const { DBState } = await import('../stores.svelte')
    const selectedCharacter = (DBState as any).db.characters[0]
    vi.mocked(database.getCurrentCharacter).mockReturnValueOnce(selectedCharacter)
    vi.mocked(database.getCurrentChat).mockReturnValueOnce(selected)
    await runScripted(code, { mode: 'start' })
    expect(selected.scriptstate.$mood).toBe('w-sel')
  })
})

// A button's Lua runs on the button's chat, every trigger of it, even when
// the selection has moved by the time a later trigger starts.
test('every Lua trigger of a button runs on the chat it was given', async () => {
  const database = await import('../storage/database.svelte')
  const owner = { id: 'owner', message: [] }
  const elsewhere = { id: 'elsewhere', message: [] }
  vi.mocked(database.getCurrentChat).mockReturnValue(elsewhere as never)
  const lua = (code: string) => ({ comment: '', type: 'manual', conditions: [], effect: [{ type: 'triggerlua', code }] })
  const char = {
    type: 'character',
    chaId: 'c',
    chats: [owner],
    chatPage: 0,
    triggerscript: [lua('function onButtonClick(id, data) end'), lua('function onButtonClick(id, data) end')],
  }
  try {
    const result = await runLuaInteractionTrigger('button', char as never, 'press', undefined, owner as never)
    expect(result?.chat).toBe(owner)
  } finally {
    vi.mocked(database.getCurrentChat).mockReset()
    vi.mocked(database.getCurrentChat).mockImplementation(() => ({ message: [] }) as never)
  }
})

test.each(['button', 'form'] as const)('keeps a %s script on the chat it started on', async (type) => {
  const started = { message: [], scriptstate: {} }
  const opened = { message: [], scriptstate: {} }
  const { getCurrentChat } = await import('../storage/database.svelte')
  vi.mocked(getCurrentChat).mockReturnValue(opened as never)
  const code = `
    function onButtonClick(id, data)
      setChatVar(id, 'picked', data .. ':' .. getChatVar(id, 'fallback'))
      addChat(id, 'char', 'clicked')
    end
    function onFormSubmit(id, data)
      onButtonClick(id, data)
    end
  `
  const char = {
    type: 'character',
    defaultVariables: 'fallback=default',
    triggerscript: [{ comment: '', type: 'manual', conditions: [], effect: [{ type: 'triggerlua', code }] }],
  }

  const result = await runLuaInteractionTrigger(type, char as never, 'A', undefined, started as never)

  expect(started.scriptstate).toEqual({ $picked: 'A:default' })
  expect(started.message).toEqual([{ role: 'char', data: 'clicked' }])
  expect(opened).toEqual({ message: [], scriptstate: {} })
  expect(result.chat).toBe(started)
})

// A display hands the bot over as a simple argument; its Lua still reads the
// bot's lorebook (월천킥 작가가 되자 drew "null" without it, 2026-10-28).
test('a simple character argument still reads its own bot', async () => {
  const database = await import('../storage/database.svelte')
  const bot = { chaId: 'B', type: 'character', chatPage: 0, chats: [{ id: 'c', message: [] }], globalLore: [{ comment: 'CHR', content: 'rows' }, { comment: 'other', content: 'x' }] }
  vi.mocked(database.getDatabase).mockReturnValue({ characters: [{ chaId: 'A', type: 'character', globalLore: [] }, bot] } as never)
  const set: Record<string, string> = {}
  await runScripted(
    `
      function onStart(id)
        local raw = getLoreBooksMain(id, 'CHR')
        setChatVar(id, 'got', type(raw) == 'string' and tostring(#json.decode(raw)) or 'nothing')
      end
    `,
    {
      char: { type: 'simple', chaId: 'B', customscript: [] } as never,
      chat: bot.chats[0] as never,
      setVar: (key: string, value: string) => { set[key] = value },
      getVar: () => 'null',
      mode: 'start',
    },
  )
  expect(set.got).toBe('1')
  vi.mocked(database.getDatabase).mockReturnValue({ characters: [] } as never)
})

// Each trigger code keeps its own engine, so a bot's Lua and the modules' Lua
// taking turns no longer rebuild the engine for every message on screen.
describe('an engine per trigger code', () => {
  const counter = (name: string) => `
    -- ${name}
    listenEdit('editDisplay', function() calls = (calls or 0) + 1 return tostring(calls) end)
  `
  const display = async (code: string) => (await runScripted(code, {
    char: {} as never,
    chat: { message: [] } as never,
    data: 'x',
    mode: 'editDisplay',
  })).res

  test('two codes taking turns each keep their globals, as a lone one does', async () => {
    const first = counter('turns first')
    const second = counter('turns second')
    expect([await display(first), await display(second), await display(first), await display(second)])
      .toEqual(['1', '1', '2', '2'])
  })

  test('the least recently used of more than six goes, and starts again when it comes back', async () => {
    const kept = Array.from({ length: 6 }, (_, index) => counter(`kept ${index}`))
    const oldest = counter('oldest')
    expect(await display(oldest)).toBe('1')
    for (const code of kept) expect(await display(code)).toBe('1')
    expect(await display(oldest)).toBe('1')
    // the code run last before it stays
    expect(await display(kept[5])).toBe('2')
  })

  test('stopChat stops every send, not only the first after the engine is made', async () => {
    const code = `function onStart(id) if getChatVar(id, 'stop') == '1' then stopChat(id) end end`
    const send = async (stop: string) => (await runScripted(code, {
      char: {} as never,
      chat: { message: [] } as never,
      getVar: () => stop,
      mode: 'start',
    })).stopSending
    expect([await send('1'), await send('1'), await send('0'), await send('1')]).toEqual([true, true, false, true])
  })

  test("generateImage draws for the running script's bot", async () => {
    const stableDiff = await import('./stableDiff')
    vi.mocked(stableDiff.generateAIImage).mockClear()
    const code = `
      onStart = async(function(id)
        generateImage(id, 'prompt'):await()
      end)
    `
    for (const chaId of ['first', 'second']) {
      await runScripted(code, {
        char: { type: 'character', chaId } as never,
        chat: { message: [] } as never,
        lowLevelAccess: true,
        mode: 'start',
      })
    }
    expect(vi.mocked(stableDiff.generateAIImage).mock.calls.map((call) => (call[1] as { chaId: string }).chaId))
      .toEqual(['first', 'second'])
  })
})

test('setFullChat preserves message metadata on an identity round-trip', async () => {
  const message = [
    {
      role: 'user',
      data: 'hello',
      chatId: 'id-user',
      time: 100,
      name: 'alice',
      otherUser: true,
    },
    {
      role: 'char',
      data: 'hi',
      chatId: 'id-char',
      time: 200,
      saying: 'char-a',
      generationInfo: { generationId: 'gen-1', model: 'model-x' },
      promptInfo: { promptText: [] },
    },
  ]

  const result = await runScripted(
    `
      function onStart(id)
        setFullChat(id, getFullChat(id))
      end
    `,
    {
      char: {} as never,
      chat: { message: structuredClone(message) } as never,
      mode: 'start',
    }
  )

  expect(result.chat.message).toEqual(message)
})

test('setFullChat matches messages by chatId and only overwrites role and data', async () => {
  const result = await runScripted(
    `
      function onStart(id)
        local chat = getFullChat(id)
        chat[1].data = "edited"
        chat[2].role = "user"
        chat[2].time = 999
        table.insert(chat, 1, { role = "char", data = "prepended" })
        setFullChat(id, chat)
      end
    `,
    {
      char: {} as never,
      chat: {
        message: [
          { role: 'user', data: 'first', chatId: 'id-1', time: 1 },
          { role: 'char', data: 'second', chatId: 'id-2', time: 2, generationInfo: { generationId: 'gen-2' } },
        ],
      } as never,
      mode: 'start',
    }
  )

  expect(result.chat.message).toEqual([
    { role: 'char', data: 'prepended' },
    { role: 'user', data: 'edited', chatId: 'id-1', time: 1 },
    { role: 'user', data: 'second', chatId: 'id-2', time: 2, generationInfo: { generationId: 'gen-2' } },
  ])
})

test('setFullChat drops messages that are no longer present and does not alias duplicated chatIds', async () => {
  const result = await runScripted(
    `
      function onStart(id)
        local chat = getFullChat(id)
        table.remove(chat, 1)
        table.insert(chat, { role = chat[1].role, data = "copy", chatId = chat[1].chatId })
        setFullChat(id, chat)
      end
    `,
    {
      char: {} as never,
      chat: {
        message: [
          { role: 'user', data: 'first', chatId: 'id-1', time: 1 },
          { role: 'char', data: 'second', chatId: 'id-2', time: 2 },
        ],
      } as never,
      mode: 'start',
    }
  )

  expect(result.chat.message).toEqual([
    { role: 'char', data: 'second', chatId: 'id-2', time: 2 },
    { role: 'char', data: 'copy' },
  ])
  expect(result.chat.message[0]).not.toBe(result.chat.message[1])
})

// PocketRisu: scripts written before getFullChat exposed chatId rebuild the
// table as { role, data }. Their metadata is kept by position while the length
// is unchanged (86f2fe41f); after an insert or a delete it is not guessed.
test('setFullChat keeps metadata by position for a same-length rebuild without chatId', async () => {
  const result = await runScripted(
    `
      function onStart(id)
        local chat = getFullChat(id)
        local rebuilt = {}
        for i, m in ipairs(chat) do
          rebuilt[i] = { role = m.role, data = m.data .. "!" }
        end
        setFullChat(id, rebuilt)
      end
    `,
    {
      char: {} as never,
      chat: {
        message: [
          { role: 'user', data: 'first', chatId: 'id-1', time: 1 },
          { role: 'char', data: 'second', chatId: 'id-2', time: 2, generationInfo: { generationId: 'gen-2' } },
        ],
      } as never,
      mode: 'start',
    }
  )

  expect(result.chat.message).toEqual([
    { role: 'user', data: 'first!', chatId: 'id-1', time: 1 },
    { role: 'char', data: 'second!', chatId: 'id-2', time: 2, generationInfo: { generationId: 'gen-2' } },
  ])
})

test('setFullChat does not guess metadata by position after an insert without chatId', async () => {
  const result = await runScripted(
    `
      function onStart(id)
        setFullChat(id, {
          { role = "char", data = "new" },
          { role = "user", data = "first" },
          { role = "char", data = "second" },
        })
      end
    `,
    {
      char: {} as never,
      chat: {
        message: [
          { role: 'user', data: 'first', chatId: 'id-1', time: 1 },
          { role: 'char', data: 'second', chatId: 'id-2', time: 2 },
        ],
      } as never,
      mode: 'start',
    }
  )

  expect(result.chat.message).toEqual([
    { role: 'char', data: 'new' },
    { role: 'user', data: 'first' },
    { role: 'char', data: 'second' },
  ])
})

test('setFullChat does not reuse a message already claimed by chatId for a position fallback', async () => {
  const result = await runScripted(
    `
      function onStart(id)
        local chat = getFullChat(id)
        setFullChat(id, {
          { role = "user", data = "a" },
          { role = chat[1].role, data = "moved", chatId = chat[1].chatId },
        })
      end
    `,
    {
      char: {} as never,
      chat: {
        message: [
          { role: 'user', data: 'first', chatId: 'id-1', time: 1 },
          { role: 'char', data: 'second', chatId: 'id-2', time: 2 },
        ],
      } as never,
      mode: 'start',
    }
  )

  expect(result.chat.message).toEqual([
    { role: 'user', data: 'a' },
    { role: 'user', data: 'moved', chatId: 'id-1', time: 1 },
  ])
})

test('setFullChat writes a changed text to the shown swipe page, as setChat does', async () => {
  const result = await runScripted(
    `
      function onStart(id)
        local chat = getFullChat(id)
        chat[2].data = "B, marked"
        setFullChat(id, chat)
      end
    `,
    {
      char: {} as never,
      chat: {
        message: [
          { role: 'char', data: 'X', chatId: 'id-1', swipes: ['W', 'X'], swipeId: 1 },
          { role: 'char', data: 'B', chatId: 'id-2', swipes: ['A', 'B', 'C'], swipeId: 1 },
        ],
      } as never,
      mode: 'start',
    }
  )

  expect(result.chat.message).toEqual([
    { role: 'char', data: 'X', chatId: 'id-1', swipes: ['W', 'X'], swipeId: 1 },
    { role: 'char', data: 'B, marked', chatId: 'id-2', swipes: ['A', 'B, marked', 'C'], swipeId: 1 },
  ])
})
