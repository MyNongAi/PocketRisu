// HYPA-EMBED-DIRECT (2026-12-08): a provider that answers browsers itself
// (CORS open to any origin) is asked straight from this page; the server's
// /proxy2 is only the fallback. Through the server first, long-term memory
// failed whenever the laptop slept or its own connection broke, and the reply
// was written without it ("Similarity search failed").

export interface DirectFirstResult {
    ok: boolean
    data: unknown
}

/**
 * `fetcher` is globalFetch. A plain fetch that could not reach the provider
 * (blocked, offline, CORS) comes back with the thrown error as a string; a
 * provider's own answer, even an error, comes back as parsed JSON and is
 * returned as it is.
 */
export async function fetchDirectFirst<A extends { plainFetchForce?: boolean }, R extends DirectFirstResult>(
    fetcher: (url: string, args: A) => Promise<R>,
    url: string,
    args: NoInfer<A>,
): Promise<R> {
    const direct = await fetcher(url, { ...args, plainFetchForce: true })
    if (direct.ok || typeof direct.data !== 'string') return direct
    return fetcher(url, args)
}
