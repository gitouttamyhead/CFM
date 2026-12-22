/**
 * Shared insightSearch helpers for CFM.
 *
 * Browser: load before insights-list.js / insight-detail.js. Exposes window.CFMSearchIndex.
 * Node: require('./search-index') from scripts/backfill-insight-search.js.
 *
 * Search docs live in insightSearch/{sourceCollection}_{sourceId}. Insight documents
 * themselves are never given a searchText field (some are already near Firestore's 1 MB cap).
 */
(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) {
        module.exports = api;
    }
    root.CFMSearchIndex = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    var SEARCH_COLLECTION = 'insightSearch';
    var MAX_SEARCH_DOC_BYTES = 1000000;

    function searchDocId(sourceCollection, sourceId) {
        return String(sourceCollection) + '_' + String(sourceId);
    }

    function decodeEntities(text) {
        return String(text || '')
            .replace(/&nbsp;/gi, ' ')
            .replace(/&#160;/g, ' ')
            .replace(/&lt;/gi, '<')
            .replace(/&gt;/gi, '>')
            .replace(/&quot;/gi, '"')
            .replace(/&#39;/g, "'")
            .replace(/&apos;/gi, "'")
            .replace(/&amp;/gi, '&');
    }

    function stripHtml(html) {
        var s = String(html || '');
        s = s.replace(/<script[\s\S]*?<\/script>/gi, ' ');
        s = s.replace(/<style[\s\S]*?<\/style>/gi, ' ');
        s = s.replace(/<[^>]+>/g, ' ');
        s = decodeEntities(s);
        return s.replace(/\s+/g, ' ').trim();
    }

    function utf8Bytes(str) {
        if (typeof Buffer !== 'undefined') return Buffer.byteLength(str, 'utf8');
        if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str).length;
        return unescape(encodeURIComponent(str)).length;
    }

    function estimateDocBytes(doc) {
        return utf8Bytes(JSON.stringify(doc));
    }

    function normalizeTags(tags) {
        if (Array.isArray(tags)) {
            return tags.map(function (t) { return String(t).trim(); }).filter(Boolean);
        }
        if (typeof tags === 'string' && tags.trim()) {
            return tags.split(',').map(function (t) { return t.trim(); }).filter(Boolean);
        }
        return [];
    }

    function buildSearchDoc(opts) {
        var data = (opts && opts.data) || {};
        var sourceCollection = opts.sourceCollection;
        var sourceId = opts.sourceId;
        if (!sourceCollection || !sourceId) {
            throw new Error('buildSearchDoc requires sourceCollection and sourceId');
        }
        var doc = {
            sourceCollection: sourceCollection,
            sourceId: sourceId,
            title: data.title || '',
            tags: normalizeTags(data.tags),
            summary: data.summary || '',
            searchText: stripHtml(data.content || ''),
            category: data.category || '',
            status: data.status === 'draft' ? 'draft' : 'published',
            relatedTo: data.relatedTo || null,
            created: data.created || null,
            updatedAt: data.updatedAt || data.created || null
        };
        var bytes = estimateDocBytes(doc);
        if (bytes > MAX_SEARCH_DOC_BYTES) {
            throw new Error(
                'Search doc ' + searchDocId(sourceCollection, sourceId) +
                ' is ' + bytes + ' bytes, over the ' + MAX_SEARCH_DOC_BYTES + ' byte safety cap'
            );
        }
        return doc;
    }

    function requireDb(db) {
        if (!db || typeof db.collection !== 'function') {
            throw new Error('Firestore db is required to sync the search index');
        }
    }

    async function syncInsight(db, sourceCollection, sourceId) {
        requireDb(db);
        var snap = await db.collection(sourceCollection).doc(sourceId).get();
        if (!snap.exists) {
            await removeInsight(db, sourceCollection, sourceId);
            return null;
        }
        var searchDoc = buildSearchDoc({
            sourceCollection: sourceCollection,
            sourceId: sourceId,
            data: snap.data() || {}
        });
        await db.collection(SEARCH_COLLECTION).doc(searchDocId(sourceCollection, sourceId)).set(searchDoc);
        return searchDoc;
    }

    async function removeInsight(db, sourceCollection, sourceId) {
        requireDb(db);
        await db.collection(SEARCH_COLLECTION).doc(searchDocId(sourceCollection, sourceId)).delete();
    }

    async function removeInsights(db, sourceCollection, sourceIds) {
        var ids = Array.isArray(sourceIds) ? sourceIds : [];
        for (var i = 0; i < ids.length; i++) {
            await removeInsight(db, sourceCollection, ids[i]);
        }
    }

    return {
        SEARCH_COLLECTION: SEARCH_COLLECTION,
        MAX_SEARCH_DOC_BYTES: MAX_SEARCH_DOC_BYTES,
        searchDocId: searchDocId,
        stripHtml: stripHtml,
        buildSearchDoc: buildSearchDoc,
        estimateDocBytes: estimateDocBytes,
        syncInsight: syncInsight,
        removeInsight: removeInsight,
        removeInsights: removeInsights
    };
});
