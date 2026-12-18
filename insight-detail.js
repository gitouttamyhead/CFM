/**
 * Shared detail-page controller for CFM insight views (insight-scripture.html,
 * insight-gospel.html, insight-other.html).
 *
 * Depends on: window.db, firebase, tinymce, window.ImageUpload, sanitize(),
 * requireAuth(), isEditorOrAdmin(), and optional window.CFMAnalytics.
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

        function openRelatedModal() {
            window.lastRelatedInsightContent = null;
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

                var insightData = {
                    title: document.getElementById('relatedTitle').value,
                    content: editorContent,
                    tags: tags,
                    created: firebase.firestore.FieldValue.serverTimestamp(),
                    relatedTo: parentId,
                    category: categoryForCollection(collectionName)
                };

                try {
                    var docRef = await db.collection(collectionName).add(insightData);
                    await db.collection(collectionName).doc(parentId).update({
                        relatedInsights: firebase.firestore.FieldValue.arrayUnion(docRef.id)
                    });
                } catch (err) {
                    console.error('Error saving related insight:', err);
                    alert('Failed to save related insight. ' + err.message);
                    return;
                }
                closeRelatedModal();
                alert('Related insight created successfully!');
                fetchInsight(parentId, collectionName);
            });
        }

        async function fetchInsight(id, collection) {
            insightTitle.textContent = '';
            insightContent.innerHTML = '<p class="loading-message">Loading...</p>';
            try {
                var docRef = db.collection(collection).doc(id);
                var doc = await docRef.get();
                if (doc.exists) {
                    var insight = doc.data();
                    insightTitle.textContent = insight.title;
                    insightContent.innerHTML = sanitize(insight.content);
                    if (window.CFMAnalytics) {
                        window.CFMAnalytics.recordInsightView(collection, id);
                    }
                } else {
                    insightTitle.textContent = 'Insight not found';
                    insightContent.innerHTML =
                        '<p>The requested insight could not be found. It may have been moved or deleted.</p>';
                }
            } catch (err) {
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
