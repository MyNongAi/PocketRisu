import type { GenState } from '../process/generationState'
import type { RequestPhase } from '../status/requestStatus'

// CHAT-REPLY-STATUS (2026-11-29): one chat's pipeline and request decide its spinner colour.
export type ReplyIndicator = 'waiting' | 'thinking' | 'responding' | 'memory' | null

export function composerSpinnerClass(preparing: boolean, indicator: ReplyIndicator, stage: number): string {
    if (preparing) return 'reply-phase-waiting'
    return indicator ? `reply-phase-${indicator}` : `chat-process-stage-${stage}`
}

export function replyIndicator(
    generation: Pick<GenState, 'stage' | 'kind'> | undefined,
    mainPhase?: RequestPhase,
    remotePhase?: RequestPhase,
): ReplyIndicator {
    if (generation) {
        if (generation.kind === 'background') return 'waiting'
        if (generation.stage === 2) return 'memory'
        if (generation.stage === 4) return 'responding'
        if (generation.stage !== 3) return 'waiting'
        return mainPhase === 'thinking' ? 'thinking' : mainPhase === 'responding' ? 'responding' : 'waiting'
    }
    if (remotePhase === 'thinking') return 'thinking'
    if (remotePhase === 'responding') return 'responding'
    if (remotePhase === 'connecting' || remotePhase === 'retrying' || remotePhase === 'stalled' || remotePhase === 'background') return 'waiting'
    return null
}
