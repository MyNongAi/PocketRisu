// FOLDER-OPEN-ACCENT
import { describe, expect, it } from 'vitest'
import { folderAccent, openFolderFrameStyle } from './folderAccent'

describe('folderAccent', () => {
    it('gives each folder colour its own fill and edge', () => {
        expect(folderAccent('red')).toEqual({ fill: 'rgb(248 113 113)', edge: 'rgb(185 28 28)' })
        expect(folderAccent('blue').fill).toBe('rgb(96 165 250)')
        const fills = ['red', 'yellow', 'green', 'blue', 'indigo', 'purple', 'pink'].map((c) => folderAccent(c).fill)
        expect(new Set(fills).size).toBe(7)
    })

    it('keeps the old yellow for a folder without a colour', () => {
        for (const color of ['', 'default', undefined, null, 'toString', '__proto__']) {
            expect(folderAccent(color)).toEqual(folderAccent('yellow'))
        }
    })

    it('styles the open frame with the folder colour', () => {
        const style = openFolderFrameStyle('green')
        expect(style).toContain('border-color: rgb(74 222 128);')
        expect(style).toContain('box-shadow:')
        expect(style).toContain('inset')
    })
})
