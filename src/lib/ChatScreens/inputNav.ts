// The chat's scroll buttons step between the user's inputs only, not every
// message (the user's request, 2026-12-11). Pure picking, so it can be tested
// without a DOM; DefaultChatScreen measures the inputs and scrolls.

export type NavDirection = 'prev' | 'next'

/** A loaded input: its message index and its top edge, relative to the top of the chat view. */
export interface NavInput {
    idx: number
    top: number
}

/**
 * The input a tap goes to, by message index, or null when there is none that way.
 * - `after`: the index the last tap went to, while its smooth scroll still runs.
 *   Steps on from it, so quick taps skip several inputs instead of landing on
 *   the same one again.
 * - Otherwise by position: the next input starting below the view's top edge,
 *   or the previous one starting above it. `threshold` keeps the input already
 *   sitting at the top (where the last tap put it) from counting as either.
 */
export function pickInputTarget(
    inputs: readonly NavInput[],
    direction: NavDirection,
    options: { threshold: number, after?: number | null },
): number | null {
    const sorted = [...inputs].sort((a, b) => a.idx - b.idx)
    const after = options.after
    if (after !== undefined && after !== null) {
        const found = direction === 'next'
            ? sorted.find((input) => input.idx > after)
            : sorted.findLast((input) => input.idx < after)
        return found?.idx ?? null
    }
    const found = direction === 'next'
        ? sorted.find((input) => input.top > options.threshold)
        : sorted.findLast((input) => input.top < -options.threshold)
    return found?.idx ?? null
}
