/**
 * Shared listing + Add/Edit/Delete modal controller for CFM insight category pages.
 * Used by the 5 scripture listing pages (insights collection) plus gospel.html and other.html.
 *
 * Supports `status: 'draft' | 'published'`:
 * - Non-editors/admins only query and see `status == 'published'`.
 * - Editors/admins see drafts with a Draft badge and can Save as Draft, Publish, Update, or Move to Draft.
 * - `created` is set on creation and when a draft is published for the first time (so editing an
 *   already-published post does not bump it to the top of Recently Added).
 *
 * Depends on: window.db, firebase, tinymce, window.ImageUpload, sanitize(), requireAuth(), isEditorOrAdmin(),
 * and window.CFMSearchIndex (search-index.js) so saves stay in sync with insightSearch.
 */
(function () {
    'use strict';

    var EDIT_ICON_SVG =
        '<svg viewBox="0 0 24 24"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34c-.39-.39-1.02-.39-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"></path></svg>';
    var DELETE_ICON_SVG =
        '<svg viewBox="0 0 24 24"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"></path></svg>';

    function escapeAttr(val) {
        return String(val == null ? '' : val)
            .replace(/&/g, '&amp;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
    }

    function isDraft(item) {
        return item && item.status === 'draft';
    }

    function init(config) {
        var collectionName = config.collection;
        var category = config.category;
        var filterByCategory = Boolean(config.filterByCategory);
        var paginate = Boolean(config.paginate);
        var pageSize = config.pageSize || 20;
        var childMode = config.childMode || 'relatedInsights';
        var detailPage = config.detailPage || 'insight-scripture.html';

        var db = window.db;
        var container = document.querySelector('.container');
        var insightsList = document.getElementById('insights-list');
        var addInsightBtn = document.getElementById('addInsightBtn');
        var loadMoreWrap = document.getElementById('loadMoreWrap');
        var loadMoreBtn = document.getElementById('loadMoreBtn');
        var modal = document.getElementById('insightModal');
        var modalTitle = document.getElementById('modalTitle');
        var form = document.getElementById('insightForm');
        var cancelBtn = document.getElementById('cancelModalBtn');

        var currentUserRole = null;
        var allInsights = [];
        var lastDoc = null;
        var editorContentToSet = null;
        var editingOriginalStatus = null; // null = new, 'draft', or 'published'
        var pendingSaveStatus = 'published';

        // Wire Publish / Save as Draft buttons into the existing modal form without editing all 7 HTML files.
        var publishBtn = form.querySelector('button[type="submit"]');
        var draftBtn = document.createElement('button');
        draftBtn.type = 'button';
        draftBtn.id = 'saveDraftBtn';
        draftBtn.className = 'btn btn-secondary';
        draftBtn.textContent = 'Save as Draft';
        draftBtn.style.marginRight = '6px';
        if (publishBtn) {
            publishBtn.id = 'publishInsightBtn';
            publishBtn.textContent = 'Publish';
            publishBtn.style.marginRight = '6px';
            form.insertBefore(draftBtn, cancelBtn);
        }

        function updateModalButtons(originalStatus) {
            if (originalStatus === 'published') {
                if (publishBtn) publishBtn.textContent = 'Update';
                draftBtn.textContent = 'Move to Draft';
            } else {
                if (publishBtn) publishBtn.textContent = 'Publish';
                draftBtn.textContent = 'Save as Draft';
            }
        }

        draftBtn.addEventListener('click', function () {
            pendingSaveStatus = 'draft';
            if (form.requestSubmit) form.requestSubmit();
            else form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
        });

        if (publishBtn) {
            publishBtn.addEventListener('click', function () {
                pendingSaveStatus = 'published';
            });
        }

        function canEdit() {
            return currentUserRole === 'admin' || currentUserRole === 'editor';
        }

        function searchIndex() {
            if (!window.CFMSearchIndex) {
                throw new Error('Search index helper failed to load.');
            }
            return window.CFMSearchIndex;
        }

        async function syncSearchDoc(id) {
            await searchIndex().syncInsight(db, collectionName, id);
        }

        async function removeSearchDocs(ids) {
            await searchIndex().removeInsights(db, collectionName, ids);
        }

        function detailHref(id) {
            return (
                encodeURI(detailPage) +
                '?id=' +
                encodeURIComponent(id) +
                '&collection=' +
                encodeURIComponent(collectionName)
            );
        }

        // --- Modal / TinyMCE ---
        function openModal() {
            if (window.tinymce && tinymce.get('quillEditor')) {
                tinymce.get('quillEditor').remove();
            }

            if (window.tinymce) {
                tinymce.init({
                    selector: '#quillEditor',
                    height: 300,
                    menubar: false,
                    plugins: [
                        'advlist', 'autolink', 'lists', 'link', 'image', 'charmap', 'preview', 'anchor',
                        'searchreplace', 'visualblocks', 'code', 'fullscreen',
                        'insertdatetime', 'media', 'table', 'help', 'wordcount'
                    ],
                    toolbar: [
                        'undo redo | blocks | bold italic underline strikethrough | forecolor backcolor | alignleft aligncenter alignright alignjustify',
                        'bullist numlist outdent indent | link image table | removeformat | help'
                    ],
                    content_style: 'body { font-family:Helvetica,Arial,sans-serif; font-size:14px }',
                    automatic_uploads: true,
                    images_upload_handler: window.ImageUpload && window.ImageUpload.handler,
                    setup: function (editor) {
                        editor.on('init', function () {
                            if (editorContentToSet !== null) {
                                editor.setContent(editorContentToSet);
                                editorContentToSet = null;
                            }
                        });
                    }
                });
            }

            modal.style.display = 'block';
        }

        function closeModal() {
            modal.style.display = 'none';
            form.reset();
            if (window.tinymce && tinymce.get('quillEditor')) {
                tinymce.get('quillEditor').remove();
            }
            document.getElementById('insightId').value = '';
            document.getElementById('relatedToId').value = '';
            editorContentToSet = null;
            editingOriginalStatus = null;
            pendingSaveStatus = 'published';
            updateModalButtons(null);
        }

        cancelBtn.onclick = closeModal;

        // --- Rendering ---
        function getChildInsights(mainInsight, insights) {
            if (childMode === 'relatedTo') {
                return insights.filter(function (i) {
                    return i.relatedTo === mainInsight.id;
                });
            }
            var children = [];
            if (mainInsight.relatedInsights && Array.isArray(mainInsight.relatedInsights)) {
                mainInsight.relatedInsights.forEach(function (subId) {
                    var sub = insights.find(function (i) {
                        return i.id === subId;
                    });
                    if (sub) children.push(sub);
                });
            }
            return children;
        }

        function renderInsightsList(insights) {
            insightsList.innerHTML = '';
            var visible = canEdit()
                ? insights
                : insights.filter(function (i) { return !isDraft(i); });

            var mainInsights = visible.filter(function (i) {
                return childMode === 'relatedInsights' ? !i.relatedTo && !i.parentId : !i.relatedTo;
            });

            if (mainInsights.length === 0) {
                insightsList.innerHTML = '<p>No insights found for this category.</p>';
                return;
            }

            mainInsights.forEach(function (mainInsight) {
                var mainId = escapeAttr(mainInsight.id);
                var mainIsDraft = isDraft(mainInsight);
                var mainCard = document.createElement('div');
                mainCard.className = 'insight-card main-insight' + (mainIsDraft ? ' insight-card--draft' : '');
                var draftBadge = mainIsDraft ? '<span class="draft-badge">Draft</span>' : '';
                var adminControls = '';
                if (canEdit()) {
                    var quickPublish = mainIsDraft
                        ? '<button type="button" class="btn" data-action="publish" data-id="' + mainId + '">Publish</button>'
                        : '';
                    adminControls =
                        '<div class="insight-actions">' +
                        '<button type="button" class="btn" data-action="edit" data-id="' + mainId + '">Edit</button>' +
                        quickPublish +
                        '<button type="button" class="btn" data-action="delete" data-id="' + mainId + '">Delete</button>' +
                        '<button type="button" class="btn" data-action="add-related" data-id="' + mainId + '">Add Related Insight</button>' +
                        '</div>';
                }
                mainCard.innerHTML =
                    '<a href="' + escapeAttr(detailHref(mainInsight.id)) + '" class="insight-link">' +
                    '<div class="insight-title">' + sanitize(mainInsight.title) + draftBadge + '</div>' +
                    '</a>' +
                    adminControls;
                insightsList.appendChild(mainCard);

                var subInsights = getChildInsights(mainInsight, visible);
                if (subInsights.length > 0) {
                    var subContainer = document.createElement('div');
                    subContainer.className = 'sub-insights-list';
                    var subHTML = '<h4>Related Insights:</h4><ul>';
                    subInsights.forEach(function (sub) {
                        var subId = escapeAttr(sub.id);
                        var subDraftBadge = isDraft(sub) ? '<span class="draft-badge">Draft</span>' : '';
                        var subAdminControls = '';
                        if (canEdit()) {
                            subAdminControls =
                                '<span class="sub-insight-actions">' +
                                '<button type="button" class="icon-btn" data-action="edit" data-id="' + subId + '" title="Edit Insight">' + EDIT_ICON_SVG + '</button>' +
                                '<button type="button" class="icon-btn" data-action="delete" data-id="' + subId + '" title="Delete Insight">' + DELETE_ICON_SVG + '</button>' +
                                '</span>';
                        }
                        subHTML +=
                            '<li><a href="' + escapeAttr(detailHref(sub.id)) + '">' +
                            sanitize(sub.title) + subDraftBadge + '</a>' + subAdminControls + '</li>';
                    });
                    subHTML += '</ul>';
                    subContainer.innerHTML = subHTML;
                    mainCard.appendChild(subContainer);
                }
            });
        }

        // --- Fetching ---
        async function fetchMissingSubInsights() {
            if (childMode !== 'relatedInsights') return;
            var missing = [];
            allInsights.forEach(function (insight) {
                if (insight.relatedInsights && Array.isArray(insight.relatedInsights)) {
                    insight.relatedInsights.forEach(function (subId) {
                        if (!allInsights.some(function (i) { return i.id === subId; })) {
                            missing.push(subId);
                        }
                    });
                }
            });
            if (missing.length === 0) return;

            var uniqueIds = Array.from(new Set(missing));
            var CHUNK_SIZE = 10;
            for (var i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
                var chunk = uniqueIds.slice(i, i + CHUNK_SIZE);
                var subQuery = db
                    .collection(collectionName)
                    .where(firebase.firestore.FieldPath.documentId(), 'in', chunk);
                if (!canEdit()) {
                    subQuery = subQuery.where('status', '==', 'published');
                }
                var subSnap = await subQuery.get();
                subSnap.forEach(function (doc) {
                    if (!allInsights.some(function (item) { return item.id === doc.id; })) {
                        allInsights.push(Object.assign({ id: doc.id }, doc.data()));
                    }
                });
            }
        }

        async function fetchInsights(append) {
            if (!append) {
                allInsights = [];
                lastDoc = null;
                insightsList.innerHTML = 'Loading...';
                if (loadMoreWrap) loadMoreWrap.style.display = 'none';
            } else if (loadMoreBtn) {
                loadMoreBtn.disabled = true;
            }

            try {
                var query = db.collection(collectionName);
                if (filterByCategory) {
                    query = query.where('category', '==', category);
                }
                if (!canEdit()) {
                    query = query.where('status', '==', 'published');
                }
                query = query.orderBy('created', 'desc');
                if (paginate) {
                    query = query.limit(pageSize);
                    if (lastDoc) query = query.startAfter(lastDoc);
                }

                var snapshot = await query.get();
                snapshot.forEach(function (doc) {
                    if (!allInsights.some(function (item) { return item.id === doc.id; })) {
                        allInsights.push(Object.assign({ id: doc.id }, doc.data()));
                    }
                });
                if (paginate && snapshot.docs && snapshot.docs.length > 0) {
                    lastDoc = snapshot.docs[snapshot.docs.length - 1];
                }

                await fetchMissingSubInsights();

                if (allInsights.length === 0) {
                    insightsList.innerHTML = '<p>No insights found for this category.</p>';
                } else {
                    renderInsightsList(allInsights);
                }

                if (paginate && loadMoreWrap) {
                    var count = snapshot.docs ? snapshot.docs.length : 0;
                    loadMoreWrap.style.display = count >= pageSize ? 'block' : 'none';
                }
            } catch (error) {
                console.error('Error fetching insights:', error);
                insightsList.innerHTML = '<p>Error loading insights. Please try again later.</p>';
                if (loadMoreWrap) loadMoreWrap.style.display = 'none';
            } finally {
                if (loadMoreBtn) loadMoreBtn.disabled = false;
            }
        }

        // --- CRUD ---
        function openAddRelatedModal(parentId) {
            modalTitle.textContent = 'Add Related Insight';
            form.reset();
            document.getElementById('insightId').value = '';
            document.getElementById('relatedToId').value = parentId;
            editorContentToSet = '';
            editingOriginalStatus = null;
            pendingSaveStatus = 'published';
            updateModalButtons(null);
            openModal();
        }

        async function editInsight(id) {
            modalTitle.textContent = 'Edit Insight';
            var doc = await db.collection(collectionName).doc(id).get();
            if (doc.exists) {
                var data = doc.data();
                editorContentToSet = data.content || '';
                editingOriginalStatus = isDraft(data) ? 'draft' : 'published';
                pendingSaveStatus = editingOriginalStatus;
                updateModalButtons(editingOriginalStatus);
                openModal();
                document.getElementById('insightId').value = id;
                document.getElementById('relatedToId').value = data.relatedTo || '';
                document.getElementById('insightTitle').value = data.title || '';
                document.getElementById('insightSummary').value = data.summary || '';
                var tagsEl = document.getElementById('insightTags');
                if (tagsEl) {
                    tagsEl.value = Array.isArray(data.tags) ? data.tags.join(', ') : (data.tags || '');
                }
            }
        }

        async function publishInsight(id) {
            try {
                await db.collection(collectionName).doc(id).update({
                    status: 'published',
                    created: firebase.firestore.FieldValue.serverTimestamp(),
                    updatedAt: firebase.firestore.FieldValue.serverTimestamp()
                });
                try {
                    await syncSearchDoc(id);
                } catch (searchErr) {
                    console.error('Error updating search index after publish:', searchErr);
                    alert('Insight published, but search index update failed. ' + searchErr.message);
                }
                fetchInsights(false);
            } catch (err) {
                console.error('Error publishing insight:', err);
                alert('Failed to publish insight. ' + err.message);
            }
        }

        async function deleteInsight(id) {
            var doc = await db.collection(collectionName).doc(id).get();
            if (!doc.exists) return;
            var data = doc.data();

            var deletedIds = [];
            if (data.relatedTo) {
                if (!confirm('Delete this related insight?')) return;
                await db.collection(collectionName).doc(id).delete();
                deletedIds.push(id);
                await db
                    .collection(collectionName)
                    .doc(data.relatedTo)
                    .update({
                        relatedInsights: firebase.firestore.FieldValue.arrayRemove(id)
                    })
                    .catch(function () {});
            } else {
                var children =
                    data.relatedInsights && data.relatedInsights.length > 0 ? data.relatedInsights : [];
                var msg =
                    children.length > 0
                        ? 'This main insight has ' +
                          children.length +
                          ' related insight(s). Delete the main insight AND all related insights?'
                        : 'Delete this main insight?';
                if (!confirm(msg)) return;
                for (var i = 0; i < children.length; i++) {
                    await db.collection(collectionName).doc(children[i]).delete().catch(function () {});
                    deletedIds.push(children[i]);
                }
                await db.collection(collectionName).doc(id).delete();
                deletedIds.push(id);
            }
            try {
                await removeSearchDocs(deletedIds);
            } catch (searchErr) {
                console.error('Error deleting search index docs:', searchErr);
                alert('Insight deleted, but search index cleanup failed. ' + searchErr.message);
            }
            fetchInsights(false);
        }

        // Preserve global function names for backwards compatibility.
        window.openAddRelatedModal = openAddRelatedModal;
        window.editInsight = editInsight;
        window.deleteInsight = deleteInsight;
        window.publishInsight = publishInsight;

        if (loadMoreBtn) {
            loadMoreBtn.addEventListener('click', function () {
                fetchInsights(true);
            });
        }

        addInsightBtn.onclick = function () {
            modalTitle.textContent = 'Add Main Insight';
            form.reset();
            document.getElementById('insightId').value = '';
            document.getElementById('relatedToId').value = '';
            editorContentToSet = '';
            editingOriginalStatus = null;
            pendingSaveStatus = 'published';
            updateModalButtons(null);
            openModal();
        };

        insightsList.addEventListener('click', function (ev) {
            var btn = ev.target.closest('button[data-action][data-id]');
            if (!btn) return;
            var action = btn.getAttribute('data-action');
            var id = btn.getAttribute('data-id');
            if (action === 'edit') editInsight(id);
            else if (action === 'delete') deleteInsight(id);
            else if (action === 'add-related') openAddRelatedModal(id);
            else if (action === 'publish') publishInsight(id);
        });

        form.addEventListener('submit', async function (e) {
            e.preventDefault();
            var id = document.getElementById('insightId').value;
            var relatedToId = document.getElementById('relatedToId').value;
            var editor = window.tinymce && tinymce.get('quillEditor');
            var editorContent = editor ? editor.getContent() : '';
            if (!editorContent || editorContent.trim() === '') {
                alert('Content cannot be empty.');
                return;
            }
            var rawTags = document.getElementById('insightTags').value || '';
            var tags = rawTags
                .split(',')
                .map(function (t) { return t.trim(); })
                .filter(Boolean);

            var targetStatus = pendingSaveStatus === 'draft' ? 'draft' : 'published';
            var isNewInsight = !id;
            var now = firebase.firestore.FieldValue.serverTimestamp();

            var insightData = {
                title: document.getElementById('insightTitle').value,
                content: editorContent,
                summary: document.getElementById('insightSummary').value,
                tags: tags,
                status: targetStatus,
                updatedAt: now,
                relatedTo: relatedToId || null,
                category: category
            };

            // Stamp `created` only on new docs or when a draft is published, so editing
            // an already-published insight does not bump it to the top of Recently Added.
            if (isNewInsight || (editingOriginalStatus === 'draft' && targetStatus === 'published')) {
                insightData.created = now;
            }

            var insightId = id;

            try {
                if (id) {
                    await db.collection(collectionName).doc(id).update(insightData);
                } else {
                    var docRef = await db.collection(collectionName).add(insightData);
                    insightId = docRef.id;
                }

                if (isNewInsight && relatedToId) {
                    await db.collection(collectionName).doc(relatedToId).update({
                        relatedInsights: firebase.firestore.FieldValue.arrayUnion(insightId)
                    });
                }
            } catch (err) {
                console.error('Error saving insight:', err);
                alert('Failed to save insight. ' + err.message);
                return;
            }
            try {
                await syncSearchDoc(insightId);
            } catch (searchErr) {
                console.error('Error updating search index after save:', searchErr);
                alert('Insight saved, but search index update failed. ' + searchErr.message);
            }
            closeModal();
            fetchInsights(false);
        });

        // --- Auth Handling ---
        container.style.display = 'none';
        requireAuth().then(function (authResult) {
            var role = authResult && authResult.role;
            container.style.display = 'block';
            if (isEditorOrAdmin(role)) {
                currentUserRole = role;
                addInsightBtn.style.display = 'block';
            }
            fetchInsights(false);
        });
    }

    window.CFMInsightsList = { init: init };
})();
