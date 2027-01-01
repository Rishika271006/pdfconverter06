/**
 * Quick PDF Converter Shared Blog Store
 * Single source of truth for blog.html, blog/post.html, and admin.html.
 * Persists changes in localStorage and lets admins export a fresh copy
 * of this file to deploy static changes globally.
 */
(function (global) {
  'use strict';

  const STORAGE_KEY = 'pageloom-blog-posts-v1';
  const AUTH_KEY = 'pageloom-admin-passcode-v1';
  const SESSION_KEY = 'pageloom-admin-session';

  const DEFAULT_POSTS = [
    {
      id: 'post-jpg-private',
      slug: 'how-to-convert-jpg-to-pdf-privately',
      staticUrl: 'blog/how-to-convert-jpg-to-pdf-privately.html',
      title: 'How to Convert JPG to PDF Without Uploading Your Files (2026 Guide)',
      category: 'privacy',
      categoryLabel: 'Privacy & Security',
      date: '2026-12-30',
      readTime: '5 min read',
      author: 'Quick PDF Converter Editorial Team',
      status: 'published',
      featured: true,
      coverStyle: 'photo',
      coverLabel: 'Privacy Guide',
      coverDisplay: 'Zero Uploads',
      excerpt: 'Stop sending IDs, passports, and tax receipts to unknown cloud servers. Learn how client-side PDF conversion works, how to verify zero uploads yourself, and how to keep original JPEG sharpness intact.',
      content: `<h2>Quick Answer</h2>
<p>To convert JPG images into a PDF without uploading them, use a <strong>client-side browser converter</strong> like <a href="../index.html">Quick PDF Converter</a>. Your photos stay inside your device's RAM, standard JPEGs are embedded losslessly using PDF <code>/DCTDecode</code>, and the final document downloads straight from your browser.</p>

<h2>1. Why uploading photos to free converters is risky</h2>
<p>Most people convert images to PDF for their <strong>most sensitive paperwork</strong>: passport scans, driver's licenses, bank statements, medical bills, signed leases, and tax receipts. Traditional free converters send those files to a remote server for processing.</p>

<h2>2. How client-side JPG to PDF conversion works</h2>
<ul>
  <li><strong>File Reading:</strong> Your browser reads selected JPG bytes directly in local memory via <code>File.arrayBuffer()</code>.</li>
  <li><strong>EXIF Orientation Check:</strong> Smartphone photos often store rotation inside EXIF metadata rather than pixel order. A local parser fixes sideways portraits automatically.</li>
  <li><strong>Lossless Embedding:</strong> For unrotated baseline JPEGs, raw bytes are placed verbatim inside a PDF <code>/DCTDecode</code> stream.</li>
  <li><strong>Instant Download:</strong> The finished binary triggers an immediate local download with zero network upload.</li>
</ul>

<h2>3. Verify zero uploads in 15 seconds</h2>
<p>Press <strong>F12</strong> (or <strong>Cmd+Option+I</strong> on Mac), open the <strong>Network</strong> tab, drop your JPG images, and click <strong>Convert to PDF</strong>. You will see zero outgoing upload requests.</p>`
    },
    {
      id: 'post-pdf-vs-pdfa',
      slug: 'pdf-vs-pdfa-archiving-guide',
      staticUrl: 'blog/pdf-vs-pdfa-archiving-guide.html',
      title: 'PDF vs. PDF/A: Which Format Should You Use for Long-Term Archiving?',
      category: 'archiving',
      categoryLabel: 'PDF/A & Archiving',
      date: '2026-12-28',
      readTime: '4 min read',
      author: 'Quick PDF Converter Editorial Team',
      status: 'published',
      featured: false,
      coverStyle: 'forest',
      coverLabel: 'Archiving Guide',
      coverDisplay: 'PDF vs. PDF/A',
      excerpt: 'A clear comparison of standard PDF, PDF/A-1b, and PDF/A-2b — covering XMP metadata, sRGB color intent, and when legal or university portals require PDF/A.',
      content: `<h2>Quick Answer</h2>
<p>Use <strong>standard PDF</strong> for everyday emailing, sharing, and printing. Use <strong>PDF/A-2b</strong> (recommended) or <strong>PDF/A-1b</strong> whenever a document must look identical decades from now — such as court filings, theses, engineering records, and financial audits.</p>

<h2>Why portals reject ordinary PDFs</h2>
<p>Government, patent, and university submission systems reject PDFs containing unembedded fonts, embedded scripts, or password locks because future viewers may fail to display them accurately. Converting to PDF/A strips unsafe dynamic features, declares an <code>sRGB IEC61966-2.1</code> color profile intent, and embeds machine-readable XMP metadata.</p>

<h2>Choosing between PDF/A-1b and PDF/A-2b</h2>
<ul>
  <li><strong>PDF/A-1b:</strong> Strict legacy archival profile built on PDF 1.4. Ideal when older institutions specifically require 1b.</li>
  <li><strong>PDF/A-2b:</strong> Modern default built on PDF 1.7 with stronger compression and wider compatibility.</li>
</ul>`
    },
    {
      id: 'post-a4-vs-letter',
      slug: 'best-pdf-page-size-a4-vs-letter',
      staticUrl: 'blog/best-pdf-page-size-a4-vs-letter.html',
      title: 'A4 vs. US Letter vs. Fit to Image: Choosing the Best PDF Page Size',
      category: 'formatting',
      categoryLabel: 'Formatting & Sizes',
      date: '2026-12-22',
      readTime: '4 min read',
      author: 'Quick PDF Converter Editorial Team',
      status: 'published',
      featured: false,
      coverStyle: 'terracotta',
      coverLabel: 'Reference Guide',
      coverDisplay: 'A4 vs. US Letter',
      excerpt: 'Exact dimensions in millimeters, inches, and PDF points — plus practical rules for printing photos, shipping labels, portfolios, and phone screenshots cleanly.',
      content: `<h2>Quick Answer</h2>
<p>Pick <strong>A4</strong> (210 × 297 mm) if you print anywhere in Europe, Asia, India, Australia, or the UK. Pick <strong>US Letter</strong> (8.5 × 11 in) for the US and Canada. Pick <strong>Fit to Image</strong> for digital viewing, screenshots, and panoramas so no white bars appear.</p>

<h2>Why A4 slightly differs from US Letter</h2>
<p>A4 is <strong>6 mm narrower</strong> and <strong>17.6 mm taller</strong> than US Letter. Sending an A4 document to a US Letter printer without scaling can clip bottom footers or page numbers — always leave at least a <strong>Small margin</strong> (20 pt) on documents shared internationally.</p>

<h2>When "Fit to Image" wins</h2>
<p>Smartphone screenshots are tall while camera photos are 3:2 or 4:3. Forcing them onto A4 creates wide empty borders. <strong>Fit to Image</strong> sizes every PDF page to match the exact photo proportions.</p>`
    },
    {
      id: 'post-word-excel-pdf',
      slug: 'convert-excel-and-word-to-pdf-without-losing-formatting',
      staticUrl: 'blog/convert-excel-and-word-to-pdf-without-losing-formatting.html',
      title: 'How to Convert Word & Excel to PDF Without Breaking Wide Tables',
      category: 'office',
      categoryLabel: 'Word & Excel',
      date: '2026-12-18',
      readTime: '5 min read',
      author: 'Quick PDF Converter Editorial Team',
      status: 'published',
      featured: false,
      coverStyle: 'slate',
      coverLabel: 'Office Workflows',
      coverDisplay: 'Word & Excel to PDF',
      excerpt: 'Fix clipped spreadsheet columns, awkward page breaks, and missing table headers with landscape scaling, repeating headers, and clean vector PDF export.',
      content: `<h2>Quick Answer</h2>
<p>For wide Excel sheets, always export in <strong>Landscape</strong> mode with <strong>Repeat header row</strong> and <strong>Gridlines</strong> turned on (switch to <strong>A3</strong> for 10+ columns). For Word documents, use consistent heading styles and balanced margins so your exported PDF stays crisp and searchable.</p>

<h2>Checklist for clean Excel (.xlsx / CSV) PDFs</h2>
<ul>
  <li><strong>Use Landscape orientation:</strong> Gains ~40% more horizontal column space compared to Portrait A4.</li>
  <li><strong>Repeat the header row on every page:</strong> Keeps column labels visible on multi-page financial exports.</li>
  <li><strong>Switch to A3 for wide dashboards:</strong> Prevents cramped, unreadable numbers.</li>
</ul>

<h2>Checklist for sharp Word (.docx) PDFs</h2>
<ul>
  <li><strong>Prefer modern <code>.docx</code> over legacy <code>.doc</code>:</strong> XML-based <code>.docx</code> preserves structure accurately.</li>
  <li><strong>Turn on page numbers:</strong> Prevents printed packets from getting out of order.</li>
</ul>`
    }
  ];

  const CATEGORY_MAP = {
    privacy: 'Privacy & Security',
    formatting: 'Formatting & Sizes',
    archiving: 'PDF/A & Archiving',
    office: 'Word & Excel',
    tutorials: 'Tutorials'
  };

  function getPosts() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (_) {}
    return DEFAULT_POSTS.map((p) => ({ ...p }));
  }

  function savePosts(posts) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(posts));
  }

  function resetPosts() {
    localStorage.removeItem(STORAGE_KEY);
    return DEFAULT_POSTS.map((p) => ({ ...p }));
  }

  function getPostBySlug(slug) {
    return getPosts().find((p) => p.slug === slug) || null;
  }

  function getPostUrl(post, fromSubfolder) {
    const prefix = fromSubfolder ? '' : 'blog/';
    return `${prefix}post.html?slug=${encodeURIComponent(post.slug)}`;
  }

  function formatDisplayDate(iso) {
    if (!iso) return '';
    const d = new Date(iso + 'T12:00:00');
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function slugify(str) {
    return String(str || '')
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9\s-]/g, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '') || 'untitled-post';
  }

  function generateStoreSource(posts) {
    const json = JSON.stringify(posts, null, 2);
    return `/**\n * Quick PDF Converter Shared Blog Store (Exported ${new Date().toISOString().slice(0, 10)})\n */\n(function (global) {\n  'use strict';\n  const STORAGE_KEY = '${STORAGE_KEY}';\n  const AUTH_KEY = '${AUTH_KEY}';\n  const SESSION_KEY = '${SESSION_KEY}';\n  const DEFAULT_POSTS = ${json};\n  const CATEGORY_MAP = ${JSON.stringify(CATEGORY_MAP, null, 2)};\n  function getPosts() { try { const r = localStorage.getItem(STORAGE_KEY); if (r) { const p = JSON.parse(r); if (Array.isArray(p)) return p; } } catch (_) {} return DEFAULT_POSTS.map((p) => ({ ...p })); }\n  function savePosts(p) { localStorage.setItem(STORAGE_KEY, JSON.stringify(p)); }\n  function resetPosts() { localStorage.removeItem(STORAGE_KEY); return DEFAULT_POSTS.map((p) => ({ ...p })); }\n  function getPostBySlug(s) { return getPosts().find((p) => p.slug === s) || null; }\n  function getPostUrl(post, sub) { return (sub ? '' : 'blog/') + 'post.html?slug=' + encodeURIComponent(post.slug); }\n  function formatDisplayDate(iso) { if (!iso) return ''; const d = new Date(iso + 'T12:00:00'); return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); }\n  function slugify(s) { return String(s || '').toLowerCase().trim().replace(/[^a-z0-9\\s-]/g, '').replace(/\\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'untitled-post'; }\n  global.PageLoomBlog = { STORAGE_KEY, AUTH_KEY, SESSION_KEY, CATEGORY_MAP, DEFAULT_POSTS, getPosts, savePosts, resetPosts, getPostBySlug, getPostUrl, formatDisplayDate, slugify, generateStoreSource: ${generateStoreSource.toString()} };\n})(window);\n`;
  }

  global.PageLoomBlog = {
    STORAGE_KEY,
    AUTH_KEY,
    SESSION_KEY,
    CATEGORY_MAP,
    DEFAULT_POSTS,
    getPosts,
    savePosts,
    resetPosts,
    getPostBySlug,
    getPostUrl,
    formatDisplayDate,
    slugify,
    generateStoreSource
  };
})(window);
