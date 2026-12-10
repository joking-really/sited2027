const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('../store');
const vectorStore = require('./vectorStore');
const textExtractor = require('./textExtractor');
const { getDefaultDocuments } = require('./defaultDocuments');

const KB_FILE = path.join(store.DATA_DIR, 'knowledge_base.json');
const KB_DOCS_DIR = path.join(store.DATA_DIR, 'kb_docs');
fs.mkdirSync(KB_DOCS_DIR, { recursive: true });

class KnowledgeBase {
  constructor() {
    this.documents = [];
    this.indexingJobs = [];
    this.load();
    this.initDefaults();
  }

  load() {
    try {
      if (fs.existsSync(KB_FILE)) {
        const raw = JSON.parse(fs.readFileSync(KB_FILE, 'utf8'));
        this.documents = Array.isArray(raw.documents) ? raw.documents : [];
        this.indexingJobs = Array.isArray(raw.indexingJobs) ? raw.indexingJobs : [];
      }
    } catch (err) {
      console.warn('Knowledge base load warning:', err.message);
      this.documents = [];
      this.indexingJobs = [];
    }
  }

  save() {
    try {
      const tmp = `${KB_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({
        documents: this.documents,
        indexingJobs: this.indexingJobs.slice(-50), // keep last 50 jobs
        updatedAt: new Date().toISOString()
      }, null, 2));
      fs.renameSync(tmp, KB_FILE);
    } catch (err) {
      console.error('Knowledge base save error:', err.message);
    }
  }

  // Seed default conference documents if none exist or when force is requested
  initDefaults(force = false) {
    const trackDocChunks = vectorStore.chunks.filter(c => c.docId === 'sited-tracks-summary');
    const needsReseed = force || this.documents.length === 0 || trackDocChunks.length !== 1;
    if (needsReseed) {
      this.reseedDefaults();
    }
  }

  reseedDefaults() {
    console.log('Seeding official SITED 2027 knowledge base documents...');
    const defaults = getDefaultDocuments();
    for (const d of defaults) {
      this.indexDocument({
        id: d.id,
        title: d.title,
        category: d.category,
        type: d.type || 'core_page',
        url: d.url || '/',
        priority: d.priority || 10,
        tags: d.tags || [],
        rawText: d.content,
        noSplit: Boolean(d.noSplit),
        enabled: true
      }, false);
    }
    this.save();
  }

  // Index or reindex a document
  indexDocument(doc, autoSave = true) {
    const existingIdx = this.documents.findIndex(d => d.id === doc.id);
    const existing = existingIdx >= 0 ? this.documents[existingIdx] : null;

    const docRecord = {
      id: doc.id || `doc_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
      title: doc.title || 'Untitled Document',
      category: doc.category || 'General',
      type: doc.type || 'text',
      url: doc.url || '',
      filePath: doc.filePath || existing?.filePath || null,
      priority: Number(doc.priority) || 5,
      tags: Array.isArray(doc.tags) ? doc.tags : [],
      noSplit: Boolean(doc.noSplit !== undefined ? doc.noSplit : existing?.noSplit),
      enabled: doc.enabled !== undefined ? doc.enabled : (existing?.enabled !== false),
      version: (existing?.version || 0) + 1,
      status: 'indexing',
      chunkCount: 0,
      error: null,
      createdAt: existing?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    if (existingIdx >= 0) {
      this.documents[existingIdx] = docRecord;
    } else {
      this.documents.push(docRecord);
    }

    const job = {
      id: `job_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      docId: docRecord.id,
      docTitle: docRecord.title,
      status: 'running',
      startedAt: new Date().toISOString()
    };
    this.indexingJobs.push(job);

    try {
      let text = doc.rawText || '';

      if (!text && docRecord.filePath && fs.existsSync(docRecord.filePath)) {
        const buffer = fs.readFileSync(docRecord.filePath);
        // Note: synchronous fallback or extraction
        text = textExtractor.extractDocxText(buffer) || textExtractor.extractHtmlText(buffer.toString('utf8')) || buffer.toString('utf8');
      }

      const chunks = textExtractor.chunkText(text, {
        chunkSize: 650,
        chunkOverlap: 120,
        noSplit: Boolean(doc.noSplit || docRecord.noSplit)
      });
      const addedCount = vectorStore.addChunks(docRecord.id, docRecord, chunks);

      docRecord.chunkCount = addedCount;
      docRecord.status = 'indexed';
      docRecord.error = null;

      job.status = 'completed';
      job.completedAt = new Date().toISOString();
      job.chunkCount = addedCount;
    } catch (err) {
      docRecord.status = 'error';
      docRecord.error = err.message;
      job.status = 'failed';
      job.error = err.message;
      job.completedAt = new Date().toISOString();
      console.error(`Indexing failed for ${docRecord.title}:`, err.message);
    }

    if (autoSave) this.save();
    return docRecord;
  }

  // Async ingestion from uploaded file buffer
  async ingestFile(file, metadata = {}) {
    const docId = `doc_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    const destPath = path.join(KB_DOCS_DIR, `${docId}_${safeName}`);
    fs.writeFileSync(destPath, file.buffer);

    let text = '';
    try {
      text = await textExtractor.extractTextFromFile(file.buffer, file.originalname);
    } catch (err) {
      throw new Error(`Failed to extract text from file: ${err.message}`);
    }

    if (!text || text.trim().length === 0) {
      throw new Error('The uploaded document appears to be empty or unreadable.');
    }

    return this.indexDocument({
      id: docId,
      title: metadata.title || file.originalname.replace(/\.[^/.]+$/, ''),
      category: metadata.category || 'Uploaded Documents',
      type: path.extname(file.originalname).replace('.', '').toLowerCase() || 'file',
      url: metadata.url || '',
      filePath: destPath,
      priority: Number(metadata.priority) || 5,
      tags: metadata.tags || ['upload', path.extname(file.originalname).replace('.', '')],
      rawText: text,
      enabled: true
    });
  }

  // Ingest from URL
  async ingestUrl(url, metadata = {}) {
    let text = '';
    try {
      text = await textExtractor.extractTextFromUrl(url);
    } catch (err) {
      throw new Error(`Failed to fetch URL: ${err.message}`);
    }

    if (!text || text.trim().length === 0) {
      throw new Error('No readable text content found at the provided URL.');
    }

    const docId = `url_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    return this.indexDocument({
      id: docId,
      title: metadata.title || url,
      category: metadata.category || 'Web Pages',
      type: 'url',
      url: url,
      priority: Number(metadata.priority) || 5,
      tags: metadata.tags || ['url', 'web'],
      rawText: text,
      enabled: true
    });
  }

  // Reindex a single document by ID
  async reindexDocument(docId) {
    const doc = this.documents.find(d => d.id === docId);
    if (!doc) throw new Error('Document not found');

    let text = '';
    if (doc.type === 'url' && doc.url) {
      text = await textExtractor.extractTextFromUrl(doc.url);
    } else if (doc.filePath && fs.existsSync(doc.filePath)) {
      const buffer = fs.readFileSync(doc.filePath);
      text = await textExtractor.extractTextFromFile(buffer, path.basename(doc.filePath));
    } else {
      // If core document, re-generate from defaults
      delete require.cache[require.resolve('./defaultDocuments')];
      delete require.cache[require.resolve('../tracks')];
      delete require.cache[require.resolve('../conference')];
      const { getDefaultDocuments: getFreshDocs } = require('./defaultDocuments');
      const defaults = getFreshDocs();
      const def = defaults.find(d => d.id === doc.id);
      if (def) text = def.content;
    }

    if (!text) throw new Error('No content available to reindex for this document.');
    return this.indexDocument({ ...doc, rawText: text });
  }

  // Reindex all documents
  async reindexAll() {
    const results = [];
    for (const doc of this.documents) {
      try {
        const updated = await this.reindexDocument(doc.id);
        results.push({ id: doc.id, title: doc.title, status: 'success', chunks: updated.chunkCount });
      } catch (err) {
        results.push({ id: doc.id, title: doc.title, status: 'failed', error: err.message });
      }
    }
    return results;
  }

  // Reindex core website pages & track specs
  reindexCorePages() {
    delete require.cache[require.resolve('./defaultDocuments')];
    delete require.cache[require.resolve('../tracks')];
    delete require.cache[require.resolve('../conference')];
    const { getDefaultDocuments: getFreshDocs } = require('./defaultDocuments');
    const defaults = getFreshDocs();
    for (const d of defaults) {
      this.indexDocument({
        id: d.id,
        title: d.title,
        category: d.category,
        type: d.type || 'core_page',
        url: d.url || '/',
        priority: d.priority || 10,
        tags: d.tags || [],
        rawText: d.content,
        noSplit: Boolean(d.noSplit),
        enabled: true
      }, false);
    }
    this.save();
    return { reindexed: defaults.length };
  }

  // Update metadata or enabled toggle
  updateDocument(docId, updates = {}) {
    const doc = this.documents.find(d => d.id === docId);
    if (!doc) throw new Error('Document not found');

    if (updates.title !== undefined) doc.title = updates.title;
    if (updates.category !== undefined) doc.category = updates.category;
    if (updates.url !== undefined) doc.url = updates.url;
    if (updates.priority !== undefined) doc.priority = Number(updates.priority) || 5;
    if (updates.tags !== undefined) doc.tags = Array.isArray(updates.tags) ? updates.tags : [];
    if (updates.enabled !== undefined) {
      doc.enabled = Boolean(updates.enabled);
      vectorStore.setDocumentEnabled(doc.id, doc.enabled);
    }

    doc.updatedAt = new Date().toISOString();
    this.save();
    return doc;
  }

  // Delete document
  deleteDocument(docId) {
    const idx = this.documents.findIndex(d => d.id === docId);
    if (idx === 0 && this.documents[idx].type === 'core_page' && this.documents.length <= 1) {
      throw new Error('Cannot delete the last core conference knowledge document.');
    }
    if (idx < 0) throw new Error('Document not found');

    const [doc] = this.documents.splice(idx, 1);
    vectorStore.removeDocument(docId);

    if (doc.filePath && fs.existsSync(doc.filePath)) {
      try {
        fs.unlinkSync(doc.filePath);
      } catch (err) {
        console.warn('Failed to delete file on disk:', err.message);
      }
    }

    this.save();
    return { deleted: true, id: docId, title: doc.title };
  }

  // Preview chunks for a document
  getDocumentChunks(docId) {
    const doc = this.documents.find(d => d.id === docId);
    if (!doc) throw new Error('Document not found');
    const chunks = vectorStore.chunks.filter(c => c.docId === docId);
    return {
      document: doc,
      chunks: chunks.map(c => ({
        id: c.id,
        section: c.section,
        text: c.text,
        termCount: c.terms.length,
        updatedAt: c.updatedAt
      }))
    };
  }

  getAllDocuments() {
    return this.documents.map(d => ({
      ...d,
      isCore: d.type === 'core_page' || d.type === 'track_detail'
    }));
  }

  getStats() {
    const totalDocs = this.documents.length;
    const indexedDocs = this.documents.filter(d => d.status === 'indexed').length;
    const failedDocs = this.documents.filter(d => d.status === 'error').length;
    const disabledDocs = this.documents.filter(d => !d.enabled).length;
    const vStats = vectorStore.getStats();

    return {
      totalDocs,
      indexedDocs,
      failedDocs,
      disabledDocs,
      totalChunks: vStats.totalChunks,
      activeChunks: vStats.activeChunks,
      recentJobs: this.indexingJobs.slice(-10)
    };
  }
}

const knowledgeBase = new KnowledgeBase();
module.exports = knowledgeBase;

