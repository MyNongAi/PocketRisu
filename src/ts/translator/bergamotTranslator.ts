import { LatencyOptimisedTranslator, TranslatorBacking } from "@browsermt/bergamot-translator";
import { gunzipSync } from 'fflate';
import { asBuffer } from "../util";
import { isMobile } from '../platform';
import { globalFetch } from '../globalApi.svelte';
import { convertFirefoxModelRegistry, FIREFOX_MODEL_REGISTRY_URL } from './firefoxModelRegistry';

// Cache Translations Models
class CacheDB {
    private readonly dbName: string;
    private readonly storeName: string = "cache";

    constructor(dbName: string = "cache") {
        this.dbName = dbName;
    }

    private async getDB(): Promise<IDBDatabase> {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(this.dbName, 1);

            request.onupgradeneeded = (event: IDBVersionChangeEvent) => {
                const db = (event.target as IDBOpenDBRequest).result;
                if (!db.objectStoreNames.contains(this.storeName)) {
                    db.createObjectStore(this.storeName, { keyPath: "url" });
                }
            };

            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    }

    async load(url: string, checksum: string): Promise<ArrayBuffer | null> {
        const db = await this.getDB();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction(this.storeName, "readonly");
            const store = transaction.objectStore(this.storeName);
            const request = store.get(url);

            request.onsuccess = () => {
                const result = request.result;
                if (result && result.checksum === checksum) {
                    resolve(result.buffer);
                } else {
                    resolve(null);
                }
            };

            request.onerror = () => reject(request.error);
        });
    }

    async save(url: string, checksum: string, buffer: ArrayBuffer): Promise<void> {
        const db = await this.getDB();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction(this.storeName, "readwrite");
            const store = transaction.objectStore(this.storeName);
            const request = store.put({ url, checksum, buffer });

            request.onsuccess = () => resolve();
            request.onerror = () => reject(request.error);
        });
    }

    async clear(): Promise<void> {
        const db = await this.getDB();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction(this.storeName, "readwrite");
            const store = transaction.objectStore(this.storeName);
            const request = store.clear();

            request.onsuccess = () => resolve();
            request.onerror = () => reject(request.error);
        });
    }
}

const REGISTRY_CACHE_KEY = 'registry';

// Mozilla Firefox Translations Models
class FirefoxBacking extends TranslatorBacking {
    private cache: CacheDB;
    downloadTimeout: number;
    // Set by TranslatorBacking's constructor; `declare` so no field resets it.
    declare registryUrl: string;

    constructor(options?) {
        options = options || {};
        options.registryUrl = options.registryUrl || FIREFOX_MODEL_REGISTRY_URL;
        super(options);
        this.cache = new CacheDB("firefox-translations-models");
    }

    // FIREFOX-MODEL-REGISTRY (2026-12-08): Mozilla's old GitHub registry is gone.
    // The new bucket sends no CORS headers, so the registry and the files come
    // through the server relay (globalFetch without logCategory: not logged).
    // A copy of the registry is kept so cached models still load offline.
    async loadModelRegistery() {
        let json: unknown;
        try {
            const res = await globalFetch(this.registryUrl, { method: 'GET', headers: {}, plainFetchDeforce: true });
            if (!res.ok || typeof res.data !== 'object' || res.data === null) {
                throw new Error(`Firefox model registry request failed: ${res.status}`);
            }
            json = res.data;
            const buffer = new TextEncoder().encode(JSON.stringify(json)).buffer;
            await this.cache.save(this.registryUrl, REGISTRY_CACHE_KEY, buffer).catch(() => {});
        } catch (error) {
            const cached = await this.cache.load(this.registryUrl, REGISTRY_CACHE_KEY).catch(() => null);
            if (!cached) throw error;
            json = JSON.parse(new TextDecoder().decode(cached));
        }
        return convertFirefoxModelRegistry(json, { mobile: isMobile });
    }

    async fetch(url, checksum, extra) {
        const cacheKey = checksum || '';
        const cacheBuffer = await this.cache.load(url, cacheKey);
        if (cacheBuffer) { return cacheBuffer; }
        const res = await globalFetch(url, { method: 'GET', headers: {}, rawResponse: true, plainFetchDeforce: true });
        if (!res.ok || !(res.data instanceof Uint8Array)) throw new Error(`Firefox model download failed: ${res.status}`);
        // The bucket stores every file gzipped; the hash is of the unpacked file.
        const decomp = await decompressGZip(asBuffer(res.data));
        if (checksum && globalThis.crypto?.subtle) {
            const digest = await globalThis.crypto.subtle.digest('SHA-256', asBuffer(decomp));
            const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
            if (hash !== checksum.toLowerCase()) throw new Error(`Firefox model checksum mismatch: ${url}`);
        }
        await this.cache.save(url, cacheKey, asBuffer(decomp));
        return decomp;
    }
}

async function decompressGZip(bytes: Uint8Array<ArrayBuffer>): Promise<ArrayBufferLike> {
    if (typeof DecompressionStream !== "undefined") {
        const decompressor = new DecompressionStream('gzip');
        const stream = new Response(bytes).body.pipeThrough(decompressor);
        return await new Response(stream).arrayBuffer();
    } else {    // GZip decompression fallback
        return gunzipSync(bytes).slice().buffer;
    }
}

let translator = null;
let translateTask = null;

// Translate
export async function bergamotTranslate(text:string, from:string, to:string, html:boolean|null) {
    const previousTask = translateTask;
    const task = translate();
    translateTask = task;
    const result = await task;
    return result.target.text;

    // Wait for previous tasks...
    async function translate() {
        try { await previousTask; } catch { /* A failed load can be retried. */ }
        translator ??= new LatencyOptimisedTranslator({}, new FirefoxBacking());
        const currentTranslator = translator;
        try {
            return await currentTranslator.translate({
                from: from, to: to,
                text: text, html: html,
            });
        } catch (error) {
            try { await currentTranslator.delete?.(); } catch { /* Preserve the translation error. */ }
            if (translator === currentTranslator) translator = null;
            throw error;
        }
    }
}

// Clear Cache
export async function clearCache() {
    await new CacheDB("firefox-translations-models").clear();
}
