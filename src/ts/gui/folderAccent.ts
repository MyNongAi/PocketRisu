// FOLDER-OPEN-ACCENT (2026-12-08): the user asked "폴더의 우측상단 노랑색은 폴더색을
// 따라가자 / 열면 폴더 테두리도 그 색으로 빛나게 하자". An open folder's tab, its
// thumbnail border and the frame round its opened contents take the folder's
// colour and glow in it. Tailwind 400 for the fill, 700 for the tab's edge; a
// folder without a colour keeps the yellow the open tab always had.
export type FolderAccent = { fill: string; edge: string }

const ACCENTS: Record<string, FolderAccent> = {
    red: { fill: 'rgb(248 113 113)', edge: 'rgb(185 28 28)' },
    yellow: { fill: 'rgb(250 204 21)', edge: 'rgb(161 98 7)' },
    green: { fill: 'rgb(74 222 128)', edge: 'rgb(21 128 61)' },
    blue: { fill: 'rgb(96 165 250)', edge: 'rgb(29 78 216)' },
    indigo: { fill: 'rgb(129 140 248)', edge: 'rgb(67 56 202)' },
    purple: { fill: 'rgb(192 132 252)', edge: 'rgb(126 34 206)' },
    pink: { fill: 'rgb(244 114 182)', edge: 'rgb(190 24 93)' },
}

export function folderAccent(color: string | null | undefined): FolderAccent {
    return (color && Object.hasOwn(ACCENTS, color) ? ACCENTS[color] : undefined) ?? ACCENTS.yellow
}

/** Inline style for the frame round an open folder's contents. The inner glow
 *  stays visible where the narrow rail clips the outer one. */
export function openFolderFrameStyle(color: string | null | undefined): string {
    const { fill } = folderAccent(color)
    return `border-color: ${fill}; box-shadow: 0 0 6px 1px color-mix(in srgb, ${fill} 70%, transparent), inset 0 0 6px color-mix(in srgb, ${fill} 35%, transparent);`
}
