/**
 * Quick PDF Converter Blog Admin Controller
 * Create, edit, change, publish/unpublish, feature, duplicate, delete,
 * backup/restore JSON, and export a deployable blog-store.js file.
 */
(function () {
  'use strict';

  const Store = window.PageLoomBlog;
  if (!Store) return;

  const DEFAULT_PASS = 'admin123';

  function getPasscode() {
    return localStorage.getItem(Store.AUTH_KEY) || DEFAULT_PASS;
  }

  function isUnlocked() {
    return sessionStorage.getItem(Store.SESSION_KEY) === '1';
  }

  function escapeHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function toast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('show'), 3200);
  }

  function downloadFile(content, filename, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  }

  // DOM
  const lockScreen = document.getElementById('adminLockScreen');
  const lockForm = document.getElementById('adminLockForm');
  const passInput = document.getElementById('adminPassInput');
  const lockError = document.getElementById('adminLockError');
  const adminShell = document.getElementById('adminShell');
  const listView = document.getElementById('adminListView');
  const editorView = document.getElementById('adminEditorView');
  const tableBody = document.getElementById('adminPostsBody');
  const searchInput = document.getElementById('adminSearch');
  const catFilter = document.getElementById('adminCatFilter');
  const statusFilter = document.getElementById('adminStatusFilter');

  // Editor inputs
  const edHeading = document.getElementById('editorHeading');
  const edId = document.getElementById('edId');
  const edTitle = document.getElementById('edTitle');
  const edSlug = document.getElementById('edSlug');
  const edCategory = document.getElementById('edCategory');
  const edStatus = document.getElementById('edStatus');
  const edFeatured = document.getElementById('edFeatured');
  const edDate = document.getElementById('edDate');
  const edReadTime = document.getElementById('edReadTime');
  const edAuthor = document.getElementById('edAuthor');
  const edCoverStyle = document.getElementById('edCoverStyle');
  const edCoverLabel = document.getElementById('edCoverLabel');
  const edCoverDisplay = document.getElementById('edCoverDisplay');
  const edExcerpt = document.getElementById('edExcerpt');
  const edExcerptCount = document.getElementById('edExcerptCount');
  const edContent = document.getElementById('edContent');
  const edPreview = document.getElementById('edPreview');
  const tabWrite = document.getElementById('tabWrite');
  const tabPreview = document.getElementById('tabPreview');

  let posts = Store.getPosts();
  let slugEditedManually = false;

  function showDashboard() {
    lockScreen.style.display = 'none';
    adminShell.classList.add('active');
    renderStats();
    renderTable();
  }

  function showLock() {
    sessionStorage.removeItem(Store.SESSION_KEY);
    adminShell.classList.remove('active');
    lockScreen.style.display = 'block';
    passInput.value = '';
    lockError.textContent = '';
  }

  if (isUnlocked()) showDashboard();

  lockForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    if (passInput.value === getPasscode()) {
      sessionStorage.setItem(Store.SESSION_KEY, '1');
      lockError.textContent = '';
      showDashboard();
    } else {
      lockError.textContent = 'Incorrect passcode. Please try again.';
      passInput.select();
    }
  });

  document.getElementById('lockBtn')?.addEventListener('click', () => {
    showLock();
    toast('Admin panel locked.');
  });

  function renderStats() {
    const total = posts.length;
    const published = posts.filter((p) => p.status === 'published').length;
    const drafts = total - published;
    const featured = posts.filter((p) => p.featured).length;
    document.getElementById('statTotal').textContent = total;
    document.getElementById('statPublished').textContent = published;
    document.getElementById('statDrafts').textContent = drafts;
    document.getElementById('statFeatured').textContent = featured;
  }

  function getFilteredPosts() {
    const q = (searchInput.value || '').trim().toLowerCase();
    const cat = catFilter.value;
    const st = statusFilter.value;
    return posts.filter((p) => {
      if (cat && p.category !== cat) return false;
      if (st && p.status !== st) return false;
      if (q && !`${p.title} ${p.slug} ${p.excerpt} ${p.categoryLabel}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }

  function renderTable() {
    const list = getFilteredPosts();
    if (!list.length) {
      tableBody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:32px;color:var(--ink-muted)">No blog posts match your filter.</td></tr>';
      return;
    }

    tableBody.innerHTML = list.map((p) => `
      <tr data-id="${escapeHtml(p.id)}">
        <td>
          <span class="admin-post-title">${p.featured ? '<span class="star-badge" title="Featured">★</span> ' : ''}${escapeHtml(p.title)}</span>
          <span class="admin-post-slug">/${escapeHtml(p.slug)}</span>
        </td>
        <td><span class="post-cat">${escapeHtml(p.categoryLabel || Store.CATEGORY_MAP[p.category] || p.category)}</span></td>
        <td>${escapeHtml(Store.formatDisplayDate(p.date))}</td>
        <td>
          <button type="button" class="status-pill ${p.status === 'published' ? 'status-published' : 'status-draft'}" data-act="toggle-status" title="Click to toggle Published / Draft">
            ${p.status === 'published' ? '● Published' : '○ Draft'}
          </button>
        </td>
        <td>
          <div class="admin-row-actions">
            <a href="${escapeHtml(Store.getPostUrl(p, false))}" target="_blank" class="btn btn-secondary btn-sm" title="View post">View</a>
            <button type="button" class="btn btn-primary btn-sm" data-act="edit">Edit</button>
            <button type="button" class="btn btn-secondary btn-sm" data-act="feature" title="Toggle Featured">${p.featured ? 'Unstar' : 'Star'}</button>
            <button type="button" class="btn btn-secondary btn-sm" data-act="duplicate" title="Duplicate post">Copy</button>
            <button type="button" class="btn btn-danger-ghost btn-sm" data-act="delete">Delete</button>
          </div>
        </td>
      </tr>
    `).join('');
  }

  function updateExcerptCounter() {
    const len = (edExcerpt.value || '').length;
    edExcerptCount.textContent = `${len} / 160 chars`;
    edExcerptCount.className = 'char-counter ' + (len >= 110 && len <= 165 ? 'good' : (len > 165 ? 'warn' : ''));
  }

  function openEditor(post) {
    listView.classList.add('hidden');
    editorView.classList.add('active');
    setEditorTab('write');

    if (post) {
      edHeading.textContent = 'Edit Blog Post';
      edId.value = post.id;
      edTitle.value = post.title;
      edSlug.value = post.slug;
      slugEditedManually = true;
      edCategory.value = post.category || 'privacy';
      edStatus.value = post.status || 'published';
      edFeatured.checked = !!post.featured;
      edDate.value = post.date || new Date().toISOString().slice(0, 10);
      edReadTime.value = post.readTime || '4 min read';
      edAuthor.value = post.author || 'Quick PDF Converter Editorial Team';
      edCoverStyle.value = post.coverStyle || 'emerald';
      edCoverLabel.value = post.coverLabel || 'Guide';
      edCoverDisplay.value = post.coverDisplay || '';
      edExcerpt.value = post.excerpt || '';
      edContent.value = post.content || '';
    } else {
      edHeading.textContent = 'Create New Blog Post';
      edId.value = '';
      edTitle.value = '';
      edSlug.value = '';
      slugEditedManually = false;
      edCategory.value = 'tutorials';
      edStatus.value = 'published';
      edFeatured.checked = false;
      edDate.value = new Date().toISOString().slice(0, 10);
      edReadTime.value = '4 min read';
      edAuthor.value = 'Quick PDF Converter Editorial Team';
      edCoverStyle.value = 'emerald';
      edCoverLabel.value = 'PDF Guide';
      edCoverDisplay.value = '';
      edExcerpt.value = '';
      edContent.value = '<h2>Quick Answer</h2>\n<p>Write a concise 40-word answer summarizing this guide for readers and AI search engines.</p>\n\n<h2>Step-by-step instructions</h2>\n<ul>\n  <li>First step goes here</li>\n  <li>Second step goes here</li>\n</ul>';
    }
    updateExcerptCounter();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    edTitle.focus();
  }

  function closeEditor() {
    editorView.classList.remove('active');
    listView.classList.remove('hidden');
    renderStats();
    renderTable();
  }

  function setEditorTab(mode) {
    const isPrev = mode === 'preview';
    tabWrite.classList.toggle('active', !isPrev);
    tabPreview.classList.toggle('active', isPrev);
    edContent.style.display = isPrev ? 'none' : 'block';
    edPreview.classList.toggle('active', isPrev);
    if (isPrev) edPreview.innerHTML = edContent.value || '<p><em>Nothing to preview yet.</em></p>';
  }

  tabWrite?.addEventListener('click', () => setEditorTab('write'));
  tabPreview?.addEventListener('click', () => setEditorTab('preview'));

  // Formatting toolbar helper
  document.getElementById('editorToolbar')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-insert]');
    if (!btn) return;
    setEditorTab('write');
    const snippets = {
      h2: '\n<h2>Section Heading</h2>\n',
      h3: '\n<h3>Subheading</h3>\n',
      p: '\n<p>Paragraph text here.</p>\n',
      b: '<strong>bold text</strong>',
      i: '<em>italic text</em>',
      ul: '\n<ul>\n  <li>Point one</li>\n  <li>Point two</li>\n</ul>\n',
      link: '<a href="../index.html">Link text</a>',
      code: '<code>/DCTDecode</code>',
      qa: '\n<div class="quick-answer-box">\n  <h2>Quick Answer</h2>\n  <p>Direct answer for search snippets and readers.</p>\n</div>\n'
    };
    const ins = snippets[btn.dataset.insert] || '';
    const start = edContent.selectionStart ?? edContent.value.length;
    const end = edContent.selectionEnd ?? start;
    const sel = edContent.value.slice(start, end);
    const out = sel && ['b', 'i', 'code'].includes(btn.dataset.insert)
      ? ins.replace(/bold text|italic text|\/DCTDecode/, sel)
      : ins;
    edContent.value = edContent.value.slice(0, start) + out + edContent.value.slice(end);
    edContent.focus();
  });

  edTitle?.addEventListener('input', () => {
    if (!slugEditedManually) edSlug.value = Store.slugify(edTitle.value);
  });
  edSlug?.addEventListener('input', () => { slugEditedManually = true; });
  edExcerpt?.addEventListener('input', updateExcerptCounter);

  document.getElementById('newPostBtn')?.addEventListener('click', () => openEditor(null));
  document.getElementById('cancelEditBtn')?.addEventListener('click', closeEditor);
  document.getElementById('backToListBtn')?.addEventListener('click', closeEditor);

  document.getElementById('blogEditorForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const title = edTitle.value.trim();
    if (!title) return toast('Please enter a post title.');

    const id = edId.value || `post-${Date.now()}`;
    const rawSlug = Store.slugify(edSlug.value || title);
    const collision = posts.some((p) => p.slug === rawSlug && p.id !== id);
    const slug = collision ? `${rawSlug}-${Date.now().toString().slice(-4)}` : rawSlug;
    const cat = edCategory.value;

    const record = {
      id,
      slug,
      title,
      category: cat,
      categoryLabel: Store.CATEGORY_MAP[cat] || cat,
      date: edDate.value || new Date().toISOString().slice(0, 10),
      readTime: edReadTime.value.trim() || '4 min read',
      author: edAuthor.value.trim() || 'Quick PDF Converter Editorial Team',
      status: edStatus.value,
      featured: edFeatured.checked,
      coverStyle: edCoverStyle.value,
      coverLabel: edCoverLabel.value.trim() || 'PDF Guide',
      coverDisplay: edCoverDisplay.value.trim() || title.slice(0, 26),
      excerpt: edExcerpt.value.trim(),
      content: edContent.value
    };

    if (record.featured) {
      posts.forEach((p) => { if (p.id !== id) p.featured = false; });
    }

    const idx = posts.findIndex((p) => p.id === id);
    if (idx >= 0) {
      posts[idx] = record;
      toast('Post updated and saved!');
    } else {
      posts.unshift(record);
      toast('New blog post published!');
    }
    Store.savePosts(posts);
    closeEditor();
  });

  // Table Row Actions
  tableBody?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const tr = btn.closest('tr');
    const id = tr?.dataset.id;
    const idx = posts.findIndex((p) => p.id === id);
    if (idx === -1) return;
    const act = btn.dataset.act;

    if (act === 'edit') {
      openEditor(posts[idx]);
    } else if (act === 'toggle-status') {
      posts[idx].status = posts[idx].status === 'published' ? 'draft' : 'published';
      Store.savePosts(posts);
      renderStats();
      renderTable();
      toast(`Post marked as ${posts[idx].status}.`);
    } else if (act === 'feature') {
      const next = !posts[idx].featured;
      posts.forEach((p) => { p.featured = false; });
      posts[idx].featured = next;
      Store.savePosts(posts);
      renderStats();
      renderTable();
      toast(next ? 'Marked as featured post.' : 'Removed from featured.');
    } else if (act === 'duplicate') {
      const copy = {
        ...posts[idx],
        id: `post-${Date.now()}`,
        title: `${posts[idx].title} (Copy)`,
        slug: `${posts[idx].slug}-copy-${Date.now().toString().slice(-3)}`,
        featured: false,
        status: 'draft'
      };
      posts.splice(idx + 1, 0, copy);
      Store.savePosts(posts);
      renderStats();
      renderTable();
      toast('Post duplicated as draft.');
    } else if (act === 'delete') {
      if (confirm(`Delete "${posts[idx].title}"?\n\nThis removes it from your blog immediately.`)) {
        posts.splice(idx, 1);
        Store.savePosts(posts);
        renderStats();
        renderTable();
        toast('Blog post deleted.');
      }
    }
  });

  searchInput?.addEventListener('input', renderTable);
  catFilter?.addEventListener('change', renderTable);
  statusFilter?.addEventListener('change', renderTable);

  // Sync / Backup / Deploy Controls
  document.getElementById('exportStoreBtn')?.addEventListener('click', () => {
    downloadFile(Store.generateStoreSource(posts), 'blog-store.js', 'application/javascript;charset=utf-8');
    toast('Downloaded blog-store.js — replace assets/js/blog-store.js to publish globally!');
  });

  document.getElementById('exportJsonBtn')?.addEventListener('click', () => {
    downloadFile(JSON.stringify(posts, null, 2), 'pageloom-blogs-backup.json', 'application/json;charset=utf-8');
    toast('Downloaded JSON backup.');
  });

  document.getElementById('importJsonInput')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!Array.isArray(parsed)) throw new Error('Invalid JSON format (expected an array of posts).');
      posts = parsed;
      Store.savePosts(posts);
      renderStats();
      renderTable();
      toast(`Imported ${posts.length} blog post(s).`);
    } catch (err) {
      toast('Import failed: ' + err.message);
    }
    e.target.value = '';
  });

  document.getElementById('resetDefaultsBtn')?.addEventListener('click', () => {
    if (confirm('Restore the 4 default Quick PDF Converter blog posts? Any unsaved local edits will be replaced.')) {
      posts = Store.resetPosts();
      renderStats();
      renderTable();
      toast('Default blog posts restored.');
    }
  });

  document.getElementById('changePassForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const np = document.getElementById('newPassInput').value.trim();
    if (np.length < 4) return toast('Passcode must be at least 4 characters.');
    localStorage.setItem(Store.AUTH_KEY, np);
    document.getElementById('newPassInput').value = '';
    toast('Admin passcode updated for this browser.');
  });
})();
