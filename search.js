/**
 * Ranked insight search for search.html.
 *
 * Primary path: load insightSearch, cache in IndexedDB, query with MiniSearch
 * (AND + stopwords, title > tags > summary > body).
 * Fallback: if insightSearch is empty, use the previous full-collection substring search.
 *
 * Depends on: window.db, MiniSearch, CFMSearchIndex, sanitizePlainText, requireAuth,
 * and optional CFMAnalytics.
 */
(function () {
    'use strict';

    var STOPWORDS = {
        a: 1, an: 1, the: 1, of: 1, and: 1, or: 1, to: 1, in: 1,
        on: 1, for: 1, with: 1, is: 1, as: 1, at: 1, by: 1, from: 1
    };

    var INSIGHT_COLLECTIONS = [
        { name: 'insights', categoryLabel: null },
        { name: 'gospelInsights', categoryLabel: 'Gospel Topics' },
        { name: 'otherInsights', categoryLabel: 'Other' }
    ];

    var DB_NAME = 'cfmInsightSearch';
    var DB_VERSION = 1;
    var STORE_DOCS = 'docs';
    var STORE_META = 'meta';
    var SNIPPET_LEN = 220;
    var TYPEAHEAD_MS = 160;

    var db = window.db;
    var container = document.querySelector('.container');
    var searchInput = document.getElementById('searchInput');
    var searchBtn = document.getElementById('searchBtn');
    var categoryFilter = document.getElementById('categoryFilter');
    var searchResults = document.getElementById('searchResults');
    var searchStatus = document.getElementById('searchStatus');
    var printBtn = document.getElementById('printBtn');

    var currentUserRole = null;
    var indexReady = false;
    var usingFallback = false;
    var miniSearch = null;
    var docsById = {};
    var parentLookup = {};
    var typeaheadTimer = null;
    var lastRecordedQuery = '';

    function canViewDrafts() {
        return currentUserRole === 'admin' || currentUserRole === 'editor';
    }

    function setStatus(text) {
        if (searchStatus) searchStatus.textContent = text || '';
    }

    function tsMillis(value) {
        if (value == null || value === '') return null;
        if (typeof value === 'number') return value;
        if (typeof value.toMillis === 'function') return value.toMillis();
        if (typeof value.toDate === 'function') return value.toDate().getTime();
        if (typeof value.seconds === 'number') return value.seconds * 1000;
        var parsed = new Date(value).getTime();
        return isNaN(parsed) ? null : parsed;
    }

    function escapeHtml(text) {
        return String(text == null ? '' : text)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function plain(text) {
        if (typeof sanitizePlainText === 'function') return sanitizePlainText(String(text || ''));
        return String(text || '');
    }

    function queryTerms(query) {
        return String(query || '')
            .toLowerCase()
            .split(/[^a-z0-9]+/i)
            .map(function (t) { return t.trim(); })
            .filter(function (t) { return t && !STOPWORDS[t]; });
    }

    function processTerm(term) {
        var t = String(term || '').toLowerCase();
        if (!t || STOPWORDS[t]) return null;
        return t;
    }

    function openCache() {
        return new Promise(function (resolve, reject) {
            if (!window.indexedDB) {
                resolve(null);
                return;
            }
            var req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = function () {
                var idb = req.result;
                if (!idb.objectStoreNames.contains(STORE_DOCS)) {
                    idb.createObjectStore(STORE_DOCS, { keyPath: 'id' });
                }
                if (!idb.objectStoreNames.contains(STORE_META)) {
                    idb.createObjectStore(STORE_META, { keyPath: 'key' });
                }
            };
            req.onsuccess = function () { resolve(req.result); };
            req.onerror = function () { reject(req.error); };
        });
    }

    function idbReq(req) {
        return new Promise(function (resolve, reject) {
            req.onsuccess = function () { resolve(req.result); };
            req.onerror = function () { reject(req.error); };
        });
    }

    async function readCache(role) {
        try {
            var idb = await openCache();
            if (!idb) return null;
            var tx = idb.transaction([STORE_DOCS, STORE_META], 'readonly');
            var meta = await idbReq(tx.objectStore(STORE_META).get('state'));
            if (!meta || meta.role !== role) {
                idb.close();
                return null;
            }
            var docs = await idbReq(tx.objectStore(STORE_DOCS).getAll());
            idb.close();
            return docs && docs.length ? docs : null;
        } catch (err) {
            console.warn('Search cache read failed', err);
            return null;
        }
    }

    async function writeCache(role, docs) {
        try {
            var idb = await openCache();
            if (!idb) return;
            var tx = idb.transaction([STORE_DOCS, STORE_META], 'readwrite');
            tx.objectStore(STORE_DOCS).clear();
            docs.forEach(function (doc) { tx.objectStore(STORE_DOCS).put(doc); });
            tx.objectStore(STORE_META).put({ key: 'state', role: role, savedAt: Date.now(), count: docs.length });
            await new Promise(function (resolve, reject) {
                tx.oncomplete = resolve;
                tx.onerror = function () { reject(tx.error); };
            });
            idb.close();
        } catch (err) {
            console.warn('Search cache write failed', err);
        }
    }

    function normalizeSearchDoc(id, data) {
        var tags = Array.isArray(data.tags) ? data.tags : [];
        return {
            id: id,
            sourceCollection: data.sourceCollection,
            sourceId: data.sourceId,
            title: data.title || '',
            tags: tags,
            tagsText: tags.join(' '),
            summary: data.summary || '',
            searchText: data.searchText || '',
            category: data.category || '',
            status: data.status === 'draft' ? 'draft' : 'published',
            relatedTo: data.relatedTo || null,
            created: tsMillis(data.created),
            updatedAt: tsMillis(data.updatedAt) || tsMillis(data.created)
        };
    }

    function hideDraftParentChildren(docs) {
        if (canViewDrafts()) return docs;
        var publishedIds = {};
        docs.forEach(function (doc) {
            if (doc.status === 'published') {
                publishedIds[doc.sourceCollection + ':' + doc.sourceId] = true;
            }
        });
        return docs.filter(function (doc) {
            if (doc.status === 'draft') return false;
            if (!doc.relatedTo) return true;
            return !!publishedIds[doc.sourceCollection + ':' + doc.relatedTo];
        });
    }

    function fingerprint(docs) {
        return docs.map(function (d) {
            return d.id + ':' + (d.updatedAt || 0) + ':' + d.status;
        }).sort().join('|');
    }

    function buildMiniSearch(docs) {
        var engine = new MiniSearch({
            fields: ['title', 'tagsText', 'summary', 'searchText'],
            storeFields: [
                'title', 'tags', 'summary', 'searchText', 'category', 'status',
                'relatedTo', 'sourceCollection', 'sourceId', 'created'
            ],
            processTerm: processTerm,
            searchOptions: {
                boost: { title: 5, tagsText: 3, summary: 2, searchText: 1 },
                prefix: function (term) { return term.length >= 4 && !/^\d+$/.test(term); },
                fuzzy: function (term) { return term.length >= 5 && !/^\d+$/.test(term) ? 0.2 : false; },
                maxFuzzy: 1,
                combineWith: 'AND'
            }
        });
        docsById = {};
        parentLookup = {};
        docs.forEach(function (doc) {
            docsById[doc.id] = doc;
            parentLookup[doc.sourceCollection + ':' + doc.sourceId] = doc;
        });
        if (docs.length) engine.addAll(docs);
        miniSearch = engine;
    }

    async function fetchSearchDocs() {
        var query = db.collection('insightSearch');
        if (!canViewDrafts()) query = query.where('status', '==', 'published');
        var snap = await query.get();
        var docs = [];
        snap.forEach(function (doc) {
            docs.push(normalizeSearchDoc(doc.id, doc.data() || {}));
        });
        return hideDraftParentChildren(docs);
    }

    async function prepareIndex() {
        setStatus('Preparing search…');
        var roleKey = canViewDrafts() ? 'editor' : 'user';
        var cached = await readCache(roleKey);
        if (cached && cached.length) {
            buildMiniSearch(hideDraftParentChildren(cached));
            indexReady = true;
            usingFallback = false;
            setStatus('');
            if (searchInput.value.trim()) performSearch(false);
        }

        try {
            var fresh = await fetchSearchDocs();
            if (!fresh.length) {
                console.warn('insightSearch is empty; falling back to collection scan');
                usingFallback = true;
                indexReady = true;
                setStatus('');
                if (searchInput.value.trim()) performSearch(false);
                return;
            }
            usingFallback = false;
            if (!cached || fingerprint(cached) !== fingerprint(fresh)) {
                buildMiniSearch(fresh);
                await writeCache(roleKey, fresh);
                if (searchInput.value.trim()) performSearch(false);
            } else if (!indexReady) {
                buildMiniSearch(fresh);
            }
            indexReady = true;
            setStatus('');
        } catch (err) {
            console.error('Error loading insightSearch:', err);
            if (!indexReady) {
                usingFallback = true;
                indexReady = true;
                setStatus('Search index unavailable; using basic search.');
                if (searchInput.value.trim()) performSearch(false);
            }
        }
    }

    function categoryMatches(doc, category) {
        if (!category) return true;
        if (category === 'Gospel Topics') return doc.sourceCollection === 'gospelInsights';
        if (category === 'Other') return doc.sourceCollection === 'otherInsights';
        return doc.sourceCollection === 'insights' && doc.category === category;
    }

    function phraseScore(doc, query) {
        var phrase = String(query || '').toLowerCase().replace(/\s+/g, ' ').trim();
        if (!phrase) return 0;
        var title = String(doc.title || '').toLowerCase();
        var body = String(doc.searchText || '').toLowerCase();
        if (title.indexOf(phrase) >= 0) return 1000;
        if (body.indexOf(phrase) >= 0) return 100;
        return 0;
    }

    function makeSnippet(text, terms) {
        var source = String(text || '');
        if (!source) return '';
        var lower = source.toLowerCase();
        var idx = -1;
        var hit = '';
        for (var i = 0; i < terms.length; i++) {
            var at = lower.indexOf(terms[i]);
            if (at >= 0 && (idx < 0 || at < idx)) {
                idx = at;
                hit = terms[i];
            }
        }
        var start = 0;
        if (idx >= 0) start = Math.max(0, idx - 70);
        var snippet = source.slice(start, start + SNIPPET_LEN).trim();
        if (start > 0) snippet = '…' + snippet;
        if (start + SNIPPET_LEN < source.length) snippet += '…';
        return highlightText(snippet, terms);
    }

    function highlightText(text, terms) {
        var safe = escapeHtml(plain(text));
        (terms || []).forEach(function (term) {
            if (!term) return;
            var re = new RegExp('(' + term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'gi');
            safe = safe.replace(re, '<span class="highlight">$1</span>');
        });
        return safe;
    }

    function getCategoryLabel(doc) {
        if (doc.sourceCollection === 'gospelInsights') return 'Gospel Topics';
        if (doc.sourceCollection === 'otherInsights') return 'Other';
        return doc.category || 'Scripture';
    }

    function getDetailPageUrl(doc) {
        var id = doc.sourceId || doc.id;
        if (doc.sourceCollection === 'gospelInsights') {
            return 'insight-gospel.html?id=' + encodeURIComponent(id) + '&collection=gospelInsights';
        }
        if (doc.sourceCollection === 'otherInsights') {
            return 'insight-other.html?id=' + encodeURIComponent(id) + '&collection=otherInsights';
        }
        return 'insight-scripture.html?id=' + encodeURIComponent(id) + '&collection=insights';
    }

    function parentMetaHtml(doc) {
        if (!doc.relatedTo) return '';
        var parent = parentLookup[doc.sourceCollection + ':' + doc.relatedTo];
        if (!parent || !parent.title) return '';
        return 'Related to: <a href="' + escapeHtml(getDetailPageUrl(parent)) + '">' +
            escapeHtml(plain(parent.title)) + '</a> · ';
    }

    function displaySearchResults(results, query, terms) {
        if (!results.length) {
            searchResults.innerHTML =
                '<div class="no-results">' +
                '<p>No insights found for "' + escapeHtml(query) + '"</p>' +
                '<div class="search-suggestions"><p>Try:</p><ul>' +
                '<li>Using different keywords</li>' +
                '<li>Checking your spelling</li>' +
                '<li>Using broader terms</li>' +
                '<li>Selecting a different category</li>' +
                '</ul></div></div>';
            updatePrintButton(false);
            return;
        }

        var html = '<div class="result-count">Found ' + results.length + ' insight' + (results.length !== 1 ? 's' : '') + '</div>';
        results.forEach(function (doc) {
            var title = highlightText(doc.title, terms);
            var snippetSource = doc.summary || doc.searchText || doc.content || '';
            if (window.CFMSearchIndex && doc.content && !doc.searchText) {
                snippetSource = doc.summary || window.CFMSearchIndex.stripHtml(doc.content);
            }
            var snippet = makeSnippet(snippetSource, terms);
            var tags = (doc.tags || []).map(function (tag) {
                return '<span class="result-tag">' + highlightText(tag, terms) + '</span>';
            }).join('');
            var createdDate = doc.created ? new Date(doc.created).toLocaleDateString() : 'Unknown date';
            var draftBadge = doc.status === 'draft' ? '<span class="draft-badge">Draft</span>' : '';
            html +=
                '<div class="search-result">' +
                '<a href="' + escapeHtml(getDetailPageUrl(doc)) + '" class="result-title">' + title + draftBadge + '</a>' +
                '<div class="result-category">' + escapeHtml(getCategoryLabel(doc)) + '</div>' +
                (snippet ? '<div class="result-snippet">' + snippet + '</div>' : '') +
                (tags ? '<div class="result-tags">' + tags + '</div>' : '') +
                '<div class="result-meta">' + parentMetaHtml(doc) + 'Created: ' + createdDate + '</div>' +
                '</div>';
        });
        searchResults.innerHTML = html;
        updatePrintButton(true);
    }

    async function fallbackSearch(query, category) {
        var collectionsToQuery = INSIGHT_COLLECTIONS;
        if (category === 'Gospel Topics') {
            collectionsToQuery = INSIGHT_COLLECTIONS.filter(function (c) { return c.name === 'gospelInsights'; });
        } else if (category === 'Other') {
            collectionsToQuery = INSIGHT_COLLECTIONS.filter(function (c) { return c.name === 'otherInsights'; });
        } else if (category) {
            collectionsToQuery = INSIGHT_COLLECTIONS.filter(function (c) { return c.name === 'insights'; });
        }

        var snapshots = await Promise.all(collectionsToQuery.map(function (col) {
            var q = db.collection(col.name);
            if (!canViewDrafts()) q = q.where('status', '==', 'published');
            return q.get();
        }));

        var insights = [];
        var publishedIdsByCol = {};
        parentLookup = {};
        collectionsToQuery.forEach(function (col, i) {
            var idSet = {};
            snapshots[i].forEach(function (doc) {
                var data = doc.data() || {};
                if (!canViewDrafts() && data.status === 'draft') return;
                idSet[doc.id] = true;
                var item = {
                    id: col.name + '_' + doc.id,
                    sourceId: doc.id,
                    sourceCollection: col.name,
                    title: data.title || '',
                    tags: data.tags || [],
                    summary: data.summary || '',
                    content: data.content || '',
                    searchText: window.CFMSearchIndex ? window.CFMSearchIndex.stripHtml(data.content || '') : (data.content || ''),
                    category: data.category || '',
                    status: data.status === 'draft' ? 'draft' : 'published',
                    relatedTo: data.relatedTo || null,
                    created: tsMillis(data.created)
                };
                insights.push(item);
                parentLookup[col.name + ':' + doc.id] = item;
            });
            publishedIdsByCol[col.name] = idSet;
        });

        var visible = canViewDrafts() ? insights : insights.filter(function (insight) {
            if (!insight.relatedTo) return true;
            return publishedIdsByCol[insight.sourceCollection] && publishedIdsByCol[insight.sourceCollection][insight.relatedTo];
        });

        if (category && category !== 'Gospel Topics' && category !== 'Other') {
            visible = visible.filter(function (insight) { return insight.category === category; });
        }

        var terms = query.toLowerCase().split(' ').filter(Boolean);
        return visible.filter(function (insight) {
            return terms.some(function (term) {
                return (insight.title && insight.title.toLowerCase().indexOf(term) >= 0) ||
                    (insight.content && insight.content.toLowerCase().indexOf(term) >= 0) ||
                    (insight.summary && insight.summary.toLowerCase().indexOf(term) >= 0) ||
                    (insight.tags && insight.tags.some(function (tag) { return String(tag).toLowerCase().indexOf(term) >= 0; }));
            });
        });
    }

    async function performSearch(recordAnalytics) {
        var query = searchInput.value.trim();
        var category = categoryFilter.value;
        if (!query) {
            searchResults.innerHTML = '<div class="no-results">Enter a search term to find insights</div>';
            updatePrintButton(false);
            return;
        }
        if (!indexReady) {
            searchResults.innerHTML = '<div class="loading">Preparing search…</div>';
            return;
        }

        var terms = queryTerms(query);
        if (!usingFallback && terms.length === 0) {
            searchResults.innerHTML = '<div class="no-results">Enter a more specific search term</div>';
            updatePrintButton(false);
            return;
        }

        try {
            var results;
            if (usingFallback) {
                results = await fallbackSearch(query, category);
            } else {
                results = miniSearch.search(terms.join(' ')).map(function (hit) {
                    var doc = docsById[hit.id] || hit;
                    doc._score = (hit.score || 0) + phraseScore(doc, query);
                    return doc;
                }).filter(function (doc) {
                    return categoryMatches(doc, category);
                }).sort(function (a, b) {
                    return (b._score || 0) - (a._score || 0);
                });
            }
            displaySearchResults(results, query, usingFallback ? query.toLowerCase().split(' ').filter(Boolean) : terms);
            if (recordAnalytics && window.CFMAnalytics && query !== lastRecordedQuery) {
                lastRecordedQuery = query;
                window.CFMAnalytics.recordSearch(results.length, !!category);
            }
        } catch (error) {
            console.error('Error searching insights:', error);
            searchResults.innerHTML = '<div class="no-results">Error searching insights. Please try again.</div>';
        }
    }

    function scheduleTypeahead() {
        clearTimeout(typeaheadTimer);
        typeaheadTimer = setTimeout(function () { performSearch(false); }, TYPEAHEAD_MS);
    }

    function updatePrintButton(hasResults) {
        if (printBtn) printBtn.style.display = hasResults ? 'block' : 'none';
    }

    searchBtn.addEventListener('click', function () { performSearch(true); });
    searchInput.addEventListener('input', scheduleTypeahead);
    searchInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
            e.preventDefault();
            performSearch(true);
        }
    });
    categoryFilter.addEventListener('change', function () {
        if (searchInput.value.trim()) performSearch(true);
    });
    if (printBtn) {
        printBtn.addEventListener('click', function () { window.print(); });
    }

    container.style.display = 'none';
    requireAuth().then(function (authResult) {
        currentUserRole = (authResult && authResult.role) || null;
        container.style.display = 'block';
        if (currentUserRole === 'admin') {
            var option = document.createElement('option');
            option.value = 'Gospel Topics';
            option.textContent = 'Gospel Topics';
            categoryFilter.appendChild(option);
        }
        prepareIndex();
    });
})();
