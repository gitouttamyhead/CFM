/**
 * Shared detail-page controller for CFM insight views (insight-scripture.html,
 * insight-gospel.html, insight-other.html).
 *
 * Supports `status: 'draft' | 'published'`:
 * - Non-editors/admins cannot view drafts (and permission-denied renders as "Insight not found").
 * - Editors/admins see a Draft badge/banner with a quick Publish button, and views on drafts
 *   do not increment analytics counters.
 * - Create Related Insight modal offers both Publish and Save as Draft.
 *
 * Depends on: window.db, firebase, tinymce, window.ImageUpload, sanitize(),
 * requireAuth(), isEditorOrAdmin(), optional window.CFMAnalytics, and window.CFMSearchIndex.
 */
(function () {
    'use strict';

    function categoryForCollection(collectionName) {
        if (collectionName === 'gospelInsights') return 'Gospel Topics';
        if (collectionName === 'otherInsights') return 'Other';
        return 'Scripture';
    }

    function init() {
        var db = window.db;
        var container = document.querySelector('.container');
        var insightTitle = document.getElementById('insightTitle');
        var insightContent = document.getElementById('insightContent');
        var relatedModal = document.getElementById('relatedModal');
        var relatedForm = document.getElementById('relatedForm');
        var cancelRelatedBtn = document.getElementById('cancelRelatedModalBtn');
        var createRelatedBtn = document.getElementById('createRelatedBtn');
        var printBtn = document.getElementById('printBtn');

        var currentUserRole = null;
        var pendingRelatedStatus = 'published';

        function canEdit() {
            return currentUserRole === 'admin' || currentUserRole === 'editor';
        }

        function searchIndex() {
            if (!window.CFMSearchIndex) {
                throw new Error('Search index helper failed to load.');
            }
            return window.CFMSearchIndex;
        }

        // Inject Save as Draft button next to Publish in the Create Related modal.
        if (relatedForm) {
            var relatedPublishBtn = relatedForm.querySelector('button[type="submit"]');
            var relatedDraftBtn = document.createElement('button');
            relatedDraftBtn.type = 'button';
            relatedDraftBtn.id = 'saveRelatedDraftBtn';
            relatedDraftBtn.className = 'btn btn-secondary';
            relatedDraftBtn.textContent = 'Save as Draft';
            relatedDraftBtn.style.marginRight = '6px';
            if (relatedPublishBtn) {
                relatedPublishBtn.id = 'publishRelatedBtn';
                relatedPublishBtn.textContent = 'Publish';
                relatedPublishBtn.style.marginRight = '6px';
                relatedForm.insertBefore(relatedDraftBtn, cancelRelatedBtn);
                relatedPublishBtn.addEventListener('click', function () {
                    pendingRelatedStatus = 'published';
                });
            }
            relatedDraftBtn.addEventListener('click', function () {
                pendingRelatedStatus = 'draft';
                if (relatedForm.requestSubmit) relatedForm.requestSubmit();
                else relatedForm.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
            });
        }

        function removeDraftBanner() {
            var existing = document.getElementById('insightDraftBanner');
            if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
        }

        function showDraftBanner(id, collection) {
            removeDraftBanner();
            var banner = document.createElement('div');
            banner.id = 'insightDraftBanner';
            banner.className = 'draft-banner';
            banner.innerHTML =
                '<span><strong>Draft</strong> — only visible to editors and admins.</span>' +
                '<button type="button" class="btn" id="detailPublishBtn">Publish now</button>';
            insightTitle.parentNode.insertBefore(banner, insightTitle);
            var btn = document.getElementById('detailPublishBtn');
            if (btn) {
                btn.addEventListener('click', async function () {
                    try {
                        var now = firebase.firestore.FieldValue.serverTimestamp();
                        await db.collection(collection).doc(id).update({
                            status: 'published',
                            created: now,
                            updatedAt: now
                        });
                        try {
                            await searchIndex().syncInsight(db, collection, id);
                        } catch (searchErr) {
                            console.error('Error updating search index after publish:', searchErr);
                            alert('Insight published, but search index update failed. ' + searchErr.message);
                        }
                        fetchInsight(id, collection);
                    } catch (err) {
                        console.error('Error publishing insight:', err);
                        alert('Failed to publish insight. ' + err.message);
                    }
                });
            }
        }

        function showNotFound() {
            removeDraftBanner();
            insightTitle.textContent = 'Insight not found';
            insightContent.innerHTML =
                '<p>The requested insight could not be found. It may have been moved or deleted.</p>';
        }

        function openRelatedModal() {
            window.lastRelatedInsightContent = null;
            pendingRelatedStatus = 'published';
            if (window.tinymce && tinymce.get('relatedQuillEditor')) {
                tinymce.get('relatedQuillEditor').remove();
            }
            if (window.tinymce) {
                tinymce.init({
                    selector: '#relatedQuillEditor',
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
                            if (window.lastRelatedInsightContent) {
                                editor.setContent(window.lastRelatedInsightContent);
                            }
                        });
                    }
                });
            }
            if (relatedModal) relatedModal.style.display = 'block';
        }

        function closeRelatedModal() {
            if (relatedModal) relatedModal.style.display = 'none';
            if (relatedForm) relatedForm.reset();
            if (window.tinymce && tinymce.get('relatedQuillEditor')) {
                tinymce.get('relatedQuillEditor').remove();
            }
            pendingRelatedStatus = 'published';
        }

        if (cancelRelatedBtn) {
            cancelRelatedBtn.onclick = closeRelatedModal;
        }

        if (relatedForm) {
            relatedForm.addEventListener('submit', async function (e) {
                e.preventDefault();
                var urlParams = new URLSearchParams(window.location.search);
                var parentId = urlParams.get('id');
                var collectionName = urlParams.get('collection');
                var editor = window.tinymce && tinymce.get('relatedQuillEditor');
                var editorContent = editor ? editor.getContent() : '';
                if (!editorContent || editorContent.trim() === '') {
                    alert('Content cannot be empty.');
                    return;
                }
                window.lastRelatedInsightContent = editorContent;
                var rawTags = document.getElementById('relatedTags').value || '';
                var tags = rawTags
                    .split(',')
                    .map(function (t) { return t.trim(); })
                    .filter(Boolean);

                var status = pendingRelatedStatus === 'draft' ? 'draft' : 'published';
                var now = firebase.firestore.FieldValue.serverTimestamp();
                var insightData = {
                    title: document.getElementById('relatedTitle').value,
                    content: editorContent,
                    tags: tags,
                    status: status,
                    created: now,
                    updatedAt: now,
                    relatedTo: parentId,
                    category: categoryForCollection(collectionName)
                };

                try {
                    var docRef = await db.collection(collectionName).add(insightData);
                    await db.collection(collectionName).doc(parentId).update({
                        relatedInsights: firebase.firestore.FieldValue.arrayUnion(docRef.id)
                    });
                    try {
                        await searchIndex().syncInsight(db, collectionName, docRef.id);
                    } catch (searchErr) {
                        console.error('Error updating search index after related save:', searchErr);
                        alert('Related insight saved, but search index update failed. ' + searchErr.message);
                    }
                } catch (err) {
                    console.error('Error saving related insight:', err);
                    alert('Failed to save related insight. ' + err.message);
                    return;
                }
                closeRelatedModal();
                alert(status === 'draft' ? 'Related draft saved!' : 'Related insight created successfully!');
                fetchInsight(parentId, collectionName);
            });
        }

        async function fetchInsight(id, collection) {
            removeDraftBanner();
            insightTitle.textContent = '';
            insightContent.innerHTML = '<p class="loading-message">Loading...</p>';
            try {
                var docRef = db.collection(collection).doc(id);
                var doc = await docRef.get();
                if (!doc.exists) {
                    showNotFound();
                    return;
                }
                var insight = doc.data();
                var draft = insight.status === 'draft';
                if (draft && !canEdit()) {
                    showNotFound();
                    return;
                }
                if (!canEdit() && insight.relatedTo) {
                    try {
                        var parentDoc = await db.collection(collection).doc(insight.relatedTo).get();
                        if (!parentDoc.exists || parentDoc.data().status === 'draft') {
                            showNotFound();
                            return;
                        }
                    } catch (parentErr) {
                        if (parentErr && parentErr.code === 'permission-denied') {
                            showNotFound();
                            return;
                        }
                    }
                }
                insightTitle.textContent = insight.title;
                if (draft && canEdit()) {
                    var badge = document.createElement('span');
                    badge.className = 'draft-badge';
                    badge.textContent = 'Draft';
                    insightTitle.appendChild(badge);
                    showDraftBanner(id, collection);
                }
                insightContent.innerHTML = sanitize(insight.content);
                if (!draft && window.CFMAnalytics) {
                    window.CFMAnalytics.recordInsightView(collection, id);
                }
            } catch (err) {
                if (err && err.code === 'permission-denied') {
                    showNotFound();
                    return;
                }
                console.error('Error loading insight:', err);
                insightTitle.textContent = 'Something went wrong';
                insightContent.innerHTML =
                    '<p class="error-message">We couldn\'t load this insight. Check your connection and try again.</p>';
            }
        }

        if (printBtn) {
            printBtn.addEventListener('click', function () {
                window.print();
            });
        }

        container.style.display = 'none';
        requireAuth().then(function (authResult) {
            var role = authResult && authResult.role;
            currentUserRole = role || null;
            container.style.display = 'block';
            if (isEditorOrAdmin(role) && createRelatedBtn) {
                createRelatedBtn.style.display = 'block';
                createRelatedBtn.onclick = openRelatedModal;
            }
            var urlParams = new URLSearchParams(window.location.search);
            var insightId = urlParams.get('id');
            var collectionName = urlParams.get('collection');
            if (insightId && collectionName) {
                fetchInsight(insightId, collectionName);
            } else {
                insightTitle.textContent = 'No insight specified';
                insightContent.innerHTML = '<p>Please provide an insight ID in the URL.</p>';
            }
        });
    }

    window.CFMInsightDetail = { init: init };
})();
