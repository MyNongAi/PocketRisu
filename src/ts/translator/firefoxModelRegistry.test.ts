// FIREFOX-MODEL-REGISTRY: synthetic registries only.
import { describe, expect, it } from 'vitest';
import { convertFirefoxModelRegistry } from './firefoxModelRegistry';

const baseUrl = 'https://example.com/models';
const files = {
    model: { path: 'model.bin.gz' },
    vocab: { path: 'vocab.spm.gz' },
};

function registry(models: Record<string, unknown>, url = baseUrl) {
    return { baseUrl: url, models };
}

function entry(releaseStatus: string | null, overrides: Record<string, unknown> = {}) {
    return { releaseStatus, files, ...overrides };
}

describe('convertFirefoxModelRegistry', () => {
    it('prefers Release, then the platform release, and emits one entry per pair', () => {
        const marked = registry({
            'en-ko': [
                entry('Release Desktop', { files: { ...files, model: { path: 'desktop.gz' } } }),
                entry('Release Android', { files: { ...files, model: { path: 'android.gz' } } }),
                entry('Release', { files: { ...files, model: { path: 'release.gz' } } }),
            ],
            'ko-en': [
                entry('Release Desktop', { files: { ...files, model: { path: 'desktop.gz' } } }),
                entry('Release Android', { files: { ...files, model: { path: 'android.gz' } } }),
            ],
        });
        const desktop = convertFirefoxModelRegistry(marked, { mobile: false });
        const mobile = convertFirefoxModelRegistry(marked, { mobile: true });
        expect(desktop).toHaveLength(2);
        expect(mobile).toHaveLength(2);
        expect(desktop[0].files.model.name).toBe(`${baseUrl}/release.gz`);
        expect(mobile[0].files.model.name).toBe(`${baseUrl}/release.gz`);
        expect(desktop[1].files.model.name).toBe(`${baseUrl}/desktop.gz`);
        expect(mobile[1].files.model.name).toBe(`${baseUrl}/android.gz`);
        expect(desktop[1].from).toBe('ko');
        expect(desktop[1].to).toBe('en');
    });

    it('ignores Nightly, null, and pairs with no released entry', () => {
        const result = convertFirefoxModelRegistry(registry({
            'en-ko': [entry('Nightly'), entry(null)],
            'ko-en': [entry('Release Android')],
        }), { mobile: false });
        expect(result).toHaveLength(1);
        expect(result[0].from).toBe('ko');
    });

    it('maps split vocab and shortlist, joins slashes, and keeps only valid hashes', () => {
        const hash = 'AB'.repeat(32);
        const result = convertFirefoxModelRegistry(registry({
            'en-zh_hant': [entry('Release', {
                sourceLanguage: 'en', targetLanguage: 'zh_hant',
                files: {
                    model: { path: '/model.gz', uncompressedHash: hash },
                    lexicalShortlist: { path: '///lex.gz', uncompressedHash: 'bad' },
                    srcVocab: { path: '/src.gz' },
                    trgVocab: { path: '/trg.gz' },
                    unknown: { path: '/unknown.gz' },
                },
            })],
        }, `${baseUrl}///`), { mobile: false });

        expect(result).toEqual([{
            from: 'en', to: 'zh_hant', files: {
                model: { name: `${baseUrl}/model.gz`, expectedSha256Hash: hash.toLowerCase() },
                lex: { name: `${baseUrl}/lex.gz` },
                srcvocab: { name: `${baseUrl}/src.gz` },
                trgvocab: { name: `${baseUrl}/trg.gz` },
            },
        }]);
    });

    it('skips incomplete entries and uses another released candidate', () => {
        const result = convertFirefoxModelRegistry(registry({
            'en-ko': [
                entry('Release', { files: { vocab: files.vocab } }),
                entry('Release Desktop', { files: { model: files.model, srcVocab: { path: 'src.gz' } } }),
                entry('Release Android', { files: { model: { path: 'model.bin.gz', uncompressedHash: 'bad' }, vocab: files.vocab } }),
            ],
        }), { mobile: false });
        expect(result).toHaveLength(1);
        expect(result[0].files.vocab.name).toBe(`${baseUrl}/vocab.spm.gz`);
        expect(result[0].files.model).toEqual({ name: `${baseUrl}/model.bin.gz` });
    });

    it('returns an empty list for malformed registries and non-HTTPS bases', () => {
        for (const input of [null, [], {}, { baseUrl, models: [] }, registry({}, 'http://example.com')]) {
            expect(convertFirefoxModelRegistry(input, { mobile: false })).toEqual([]);
        }
    });
});
