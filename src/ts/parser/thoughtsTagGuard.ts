// THOUGHT-TAG-GUARD (2026-12-19): a display script matched a tag mentioned
// in the model's thinking all the way to the panel's closing tag in the reply
// (the user: "생각의 사슬에서 include <TowerDelta> 부분부터 디스플레이가 짤려보임").
// Hide only unpaired tags so presets can still style paired ones.
const placeholder = '\uE9C1'
const voidElements = new Set([
    'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr',
])

function guardUnpairedTags(content: string): string {
    const stacks = new Map<string, number[]>()
    const unpaired = new Set<number>()
    const tags = /<(\/?)([A-Za-z][A-Za-z0-9_:-]*)(?:\s(?:[^<>"']|"[^"]*"|'[^']*')*)?\/?>/g
    for (const match of content.matchAll(tags)) {
        const [tag, closing, name] = match
        const key = name.toLowerCase()
        if (tag === '<Thoughts>' || tag === '</Thoughts>' || tag.endsWith('/>') || voidElements.has(key)) continue

        if (closing) {
            const start = stacks.get(key)?.pop()
            if (start === undefined) unpaired.add(match.index)
            else unpaired.delete(start)
        } else {
            const stack = stacks.get(key) ?? []
            stack.push(match.index)
            stacks.set(key, stack)
            unpaired.add(match.index)
        }
    }
    if (!unpaired.size) return content
    return content.replace(/</g, (_, index) => unpaired.has(index) ? placeholder : '<')
}

export function guardThoughtTags(data: string): string {
    if (!data.includes('<Thoughts>') || data.includes(placeholder)) return data

    // Match the literal delimiters and nesting in parseThoughtsAndTools.
    let depth = 0, start = 0, offset = 0
    let result = ''
    for (const match of data.matchAll(/<\/?Thoughts>/g)) {
        if (match[0] === '<Thoughts>') {
            if (depth === 0) start = match.index + match[0].length
            depth++
        } else if (depth > 0) {
            depth--
            if (depth === 0) {
                result += data.slice(offset, start) + guardUnpairedTags(data.slice(start, match.index))
                offset = match.index
            }
        }
    }
    return result + data.slice(offset)
}

export function releaseThoughtTags(data: string): string {
    return data.includes(placeholder) ? data.replaceAll(placeholder, '&lt;') : data
}
