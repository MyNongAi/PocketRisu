// FIREFOX-MODEL-REGISTRY (2026-12-08): converts Mozilla's models.json (the registry
// that replaced the archived firefox-translations-models repo) into the
// { from, to, files } list @browsermt/bergamot-translator reads, one released
// model per pair (the Android build on phones, the Desktop build elsewhere).
// The bucket sends no CORS headers, so bergamotTranslator.ts fetches it through
// the server relay; Remote Settings' attachment CDN answers Chrome with 406.
export const FIREFOX_MODEL_REGISTRY_URL =
    'https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/db/models.json';

type ModelFile = { name: string; expectedSha256Hash?: string };
type ModelEntry = { from: string; to: string; files: Record<string, ModelFile> };

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readFile(value: unknown, baseUrl: string): ModelFile | null {
    if (!isRecord(value) || typeof value.path !== 'string' || !value.path) return null;

    const path = value.path.replace(/^\/+/, '');
    if (!path) return null;
    const file: ModelFile = { name: `${baseUrl}/${path}` };
    if (typeof value.uncompressedHash === 'string' && /^[0-9a-fA-F]{64}$/.test(value.uncompressedHash)) {
        file.expectedSha256Hash = value.uncompressedHash.toLowerCase();
    }
    return file;
}

export function convertFirefoxModelRegistry(json: unknown, opts: { mobile: boolean }): ModelEntry[] {
    if (!isRecord(json) || typeof json.baseUrl !== 'string' || !isRecord(json.models)) return [];

    let baseUrl: URL;
    try {
        baseUrl = new URL(json.baseUrl);
    } catch {
        return [];
    }
    if (baseUrl.protocol !== 'https:') return [];

    const base = json.baseUrl.replace(/\/+$/, '');
    const statuses = opts.mobile
        ? ['Release', 'Release Android', 'Release Desktop']
        : ['Release', 'Release Desktop', 'Release Android'];
    const result: ModelEntry[] = [];

    for (const [pair, candidates] of Object.entries(json.models)) {
        if (!Array.isArray(candidates)) continue;
        const [pairFrom, pairTo] = pair.split('-');

        for (const status of statuses) {
            let selected: ModelEntry | null = null;
            for (const candidate of candidates) {
                if (!isRecord(candidate) || candidate.releaseStatus !== status || !isRecord(candidate.files)) continue;

                const from = typeof candidate.sourceLanguage === 'string' && candidate.sourceLanguage
                    ? candidate.sourceLanguage : pairFrom;
                const to = typeof candidate.targetLanguage === 'string' && candidate.targetLanguage
                    ? candidate.targetLanguage : pairTo;
                if (!from || !to) continue;

                const source = candidate.files;
                const model = readFile(source.model, base);
                const vocab = readFile(source.vocab, base);
                const srcvocab = readFile(source.srcVocab, base);
                const trgvocab = readFile(source.trgVocab, base);
                if (!model || (!vocab && !(srcvocab && trgvocab))) continue;

                const files: Record<string, ModelFile> = { model };
                const lex = readFile(source.lexicalShortlist, base);
                if (lex) files.lex = lex;
                if (vocab) files.vocab = vocab;
                else {
                    files.srcvocab = srcvocab;
                    files.trgvocab = trgvocab;
                }
                selected = { from, to, files };
                break;
            }
            if (selected) {
                result.push(selected);
                break;
            }
        }
    }

    return result;
}
