// FOLDER-FACE-RECENT (the user's request, 2026-12-09, "폴더의 썸네일은 항상
// 최근 봇이 얼굴이 되게 하자"): a folder without a cover of its own shows the
// face of the bot in it that was used or received last, counting the folders
// shown inside it, instead of whichever bot is listed first (a [유사 후보]
// folder lists its bots oldest first, so a new version never showed).

type Stamp = unknown

function finite(value: Stamp): number {
    const number = Number(value ?? 0)
    return Number.isFinite(number) ? number : 0
}

/**
 * When a bot was last opened or chatted with, or received if that is later;
 * 0 when neither is known. A bot received and not opened yet counts as recent.
 */
export function characterRecency(
    character: { lastInteraction?: Stamp, importedAt?: Stamp, sourceInfo?: { importedAt?: Stamp } } | null | undefined,
): number {
    return Math.max(
        finite(character?.lastInteraction),
        finite(character?.importedAt ?? character?.sourceInfo?.importedAt),
    )
}

export interface FaceCandidate {
    img: string
    recency: number
}

/**
 * The face each folder shows: the most recent of its own pictured members and
 * of the faces of the folders shown inside it (`children`, folderChildren of
 * folderNesting.ts). On a tie the one listed first wins, own members before
 * inner folders, so a folder of bots never opened keeps its first bot's face.
 * A folder with no pictured bot anywhere gets no entry.
 */
export function folderFaces(
    members: ReadonlyMap<string, readonly FaceCandidate[]>,
    children: ReadonlyMap<string, readonly string[]>,
): Map<string, FaceCandidate> {
    const known = new Map<string, FaceCandidate | null>()
    const visiting = new Set<string>()
    const faceOf = (folderId: string): FaceCandidate | null => {
        if (known.has(folderId)) return known.get(folderId) ?? null
        if (visiting.has(folderId)) return null
        visiting.add(folderId)
        let best: FaceCandidate | null = null
        for (const member of members.get(folderId) ?? []) {
            if (member.img && (!best || member.recency > best.recency)) best = member
        }
        for (const childId of children.get(folderId) ?? []) {
            const face = faceOf(childId)
            if (face && (!best || face.recency > best.recency)) best = face
        }
        visiting.delete(folderId)
        known.set(folderId, best)
        return best
    }
    const faces = new Map<string, FaceCandidate>()
    for (const folderId of members.keys()) {
        const face = faceOf(folderId)
        if (face) faces.set(folderId, face)
    }
    return faces
}
