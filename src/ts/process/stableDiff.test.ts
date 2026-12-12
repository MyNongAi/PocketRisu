import { beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('../alert', () => ({ alertError: vi.fn(), notifyError: vi.fn() }))
vi.mock('../globalApi.svelte', () => ({ fetchNative: vi.fn(), globalFetch: vi.fn(), readImage: vi.fn() }))
vi.mock('../storage/database.svelte', () => ({ getDatabase: vi.fn() }))
vi.mock('../stores.svelte', () => ({ CharEmotion: { set: vi.fn() } }))
vi.mock('./processzip', () => ({ processZip: vi.fn() }))
vi.mock('./request/request', () => ({ requestChatData: vi.fn() }))
vi.mock('../requestLog', () => ({ recordRequestLog: vi.fn() }))

import { applyImageOrientation, generateAIImage } from './stableDiff'
import { globalFetch } from '../globalApi.svelte'
import { getDatabase } from '../storage/database.svelte'
import { processZip } from './processzip'

describe('applyImageOrientation', () => {
  test('keeps configured dimensions without an orientation', () => {
    expect(applyImageOrientation(1024, 640)).toEqual({ height: 640, width: 1024 })
  })

  test('places the longer edge on the width for landscape', () => {
    expect(applyImageOrientation(640, 1024, 'landscape')).toEqual({ height: 640, width: 1024 })
  })

  test('places the longer edge on the height for portrait', () => {
    expect(applyImageOrientation(1024, 640, 'portrait')).toEqual({ height: 1024, width: 640 })
  })
})

// A style preset may draw with its own model (the user's request, 2026-10-28).
describe("NovelAI with a preset own values", () => {
  beforeEach(() => {
    vi.mocked(globalFetch).mockClear()
    vi.mocked(getDatabase).mockReturnValue({
      sdProvider: 'novelai', NAIImgUrl: 'https://image.novelai.net/ai/generate-image', NAIApiKey: 'test',
      NAIImgModel: 'nai-diffusion-4-5-full',
      NAIImgConfig: { width: 832, height: 1216, sampler: 'k_euler_ancestral', noise_schedule: 'karras', steps: 28, scale: 5, cfg_rescale: 0, sm: true, sm_dyn: false, decrisp: false, variety_plus: false, legacy_uc: false },
    } as any)
    vi.mocked(globalFetch).mockResolvedValue({ ok: true, data: new Uint8Array() } as any)
    vi.mocked(processZip).mockResolvedValue('img')
  })

  test("sends the preset model and steps over the settings ones", async () => {
    await generateAIImage('1girl', {} as any, 'lowres', 'inlay', { nai: { model: 'nai-diffusion-3', steps: 20 } })
    const body = (vi.mocked(globalFetch).mock.calls[0][1] as any).body
    expect(body.model).toBe('nai-diffusion-3')
    expect(body.parameters.steps).toBe(20)
    // SMEA follows the model drawn with: the settings' V4.5 would drop it.
    expect(body.parameters.sm).toBe(true)
  })

  test('sends Lua character prompts and coordinates on V4.5', async () => {
    await generateAIImage('scene', {} as any, '', 'inlay', {
      characters: [{ prompt: '(smile)', negative: '(hat)', x: 0.3, y: 0.6 }],
    })
    const { parameters } = (vi.mocked(globalFetch).mock.calls[0][1] as any).body
    const center = { x: 0.3, y: 0.6 }
    expect(parameters.use_coords).toBe(true)
    expect(parameters.v4_prompt.use_coords).toBe(true)
    expect(parameters.v4_prompt.caption.char_captions).toEqual([{ char_caption: '{smile}', centers: [center] }])
    expect(parameters.v4_negative_prompt.caption.char_captions).toEqual([{ char_caption: '(hat)', centers: [center] }])
    expect(parameters.characterPrompts).toEqual([{ prompt: '{smile}', uc: '(hat)', center, enabled: true }])
  })

  test.each(['nai-diffusion-4-5-full', 'nai-diffusion-5-full-medium'])('keeps illustration captions centered on %s', async (model) => {
    await generateAIImage('scene', {} as any, '', 'inlay', {
      nai: { model }, characters: [{ positive: '(smile)', negative: '(hat)' }],
    })
    const { parameters } = (vi.mocked(globalFetch).mock.calls[0][1] as any).body
    const centers = [{ x: 0.5, y: 0.5 }]
    expect(parameters.use_coords).toBe(false)
    expect(parameters.characterPrompts).toBeUndefined()
    expect(parameters.v4_prompt.caption.char_captions).toEqual([{ char_caption: '{smile}', centers }])
    expect(parameters.v4_negative_prompt.caption.char_captions).toEqual([{ char_caption: '{hat}', centers }])
  })

  test('inlines only illustration tags when a preset selects V3', async () => {
    const nai = { model: 'nai-diffusion-3' }
    await generateAIImage('scene', {} as any, '', 'inlay', { nai, characters: [{ positive: '(smile)', negative: '' }] })
    await generateAIImage('scene', {} as any, '', 'inlay', { nai, characters: [{ prompt: '(smile)', x: 0.4 }] })
    const bodies = vi.mocked(globalFetch).mock.calls.map(call => (call[1] as any).body)
    expect(bodies.map(body => body.input)).toEqual(['scene, {smile}', 'scene'])
    for (const { parameters } of bodies) {
      expect(parameters.v4_prompt.caption.char_captions).toEqual([])
      expect(parameters.characterPrompts).toBeUndefined()
      expect(parameters.use_coords).toBe(false)
    }
  })
})
