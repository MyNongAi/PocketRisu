import { describe, expect, it, vi } from "vitest";
import { fetchDirectFirst } from "./directFirstFetch";

type Args = { body: string, plainFetchForce?: boolean }
type Result = { ok: boolean, data: unknown }

describe("fetchDirectFirst", () => {
    it("asks the provider directly and stops there when it answers", async () => {
        const fetcher = vi.fn(async (_url: string, _args: Args): Promise<Result> => ({ ok: true, data: { data: [1] } }))
        const result = await fetchDirectFirst(fetcher, "https://api.example/v1", { body: "x" })
        expect(result).toEqual({ ok: true, data: { data: [1] } })
        expect(fetcher).toHaveBeenCalledTimes(1)
        expect(fetcher.mock.calls[0][1]).toEqual({ body: "x", plainFetchForce: true })
    })

    it("keeps a provider's own error instead of asking again through the server", async () => {
        const fetcher = vi.fn(async (_url: string, _args: Args): Promise<Result> => ({ ok: false, data: { detail: "invalid key" } }))
        const result = await fetchDirectFirst(fetcher, "https://api.example/v1", { body: "x" })
        expect(result.data).toEqual({ detail: "invalid key" })
        expect(fetcher).toHaveBeenCalledTimes(1)
    })

    it("falls back to the server when the provider could not be reached", async () => {
        const fetcher = vi.fn(async (_url: string, args: Args): Promise<Result> => args.plainFetchForce
            ? { ok: false, data: "TypeError: Failed to fetch" }
            : { ok: true, data: { data: [2] } })
        const result = await fetchDirectFirst(fetcher, "https://api.example/v1", { body: "x" })
        expect(result).toEqual({ ok: true, data: { data: [2] } })
        expect(fetcher).toHaveBeenCalledTimes(2)
        expect(fetcher.mock.calls[1][1]).toEqual({ body: "x" })
    })
})
