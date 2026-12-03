const fs = require('fs');
const path = require('path');
const store = require('../store');

const STORE_FILE = path.join(store.DATA_DIR, 'vector_store.json');

// Stop words for token filtering
const STOP_WORDS = new Set([
  'a', 'about', 'above', 'after', 'again', 'against', 'all', 'am', 'an', 'and', 'any', 'are', 'aren',
  'as', 'at', 'be', 'because', 'been', 'before', 'being', 'below', 'between', 'both', 'but', 'by',
  'can', 'could', 'did', 'do', 'does', 'doing', 'down', 'during', 'each', 'few', 'for', 'from',
  'further', 'had', 'has', 'have', 'having', 'he', 'her', 'here', 'hers', 'herself', 'him', 'himself',
  'his', 'how', 'i', 'if', 'in', 'into', 'is', 'it', 'its', 'itself', 'just', 'me', 'more', 'most',
  'my', 'myself', 'no', 'nor', 'not', 'now', 'of', 'off', 'on', 'once', 'only', 'or', 'other', 'our',
  'ours', 'ourselves', 'out', 'over', 'own', 'same', 'she', 'should', 'so', 'some', 'such', 'than',
  'that', 'the', 'their', 'theirs', 'them', 'themselves', 'then', 'there', 'these', 'they', 'this',
  'those', 'through', 'to', 'too', 'under', 'until', 'up', 'very', 'was', 'we', 'were', 'what',
  'when', 'where', 'which', 'while', 'who', 'whom', 'why', 'with', 'would', 'you', 'your', 'yours'
]);

// Tokenize text into stemmed / normalized words
function tokenize(text) {
  if (!text) return [];
  return String(text)
    .toLowerCase()
    .replace(/[^\w\s-]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length > 1 && !STOP_WORDS.has(w));
}

// Cosine similarity between two dense float vectors
function cosineSimilarity(vecA, vecB) {
  if (!vecA || !vecB || vecA.length !== vecB.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    dot += vecA[i] * vecB[i];
    normA += vecA[i] * vecA[i];
    normB += vecB[i] * vecB[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

class VectorStore {
  constructor() {
    this.chunks = [];
    this.idf = {};
    this.avgDocLength = 0;
    this.lastLoadedMtime = 0;
    this.load();
  }

  checkReload() {
    try {
      if (fs.existsSync(STORE_FILE)) {
        const stat = fs.statSync(STORE_FILE);
        if (!this.lastLoadedMtime || stat.mtimeMs > this.lastLoadedMtime) {
          this.load();
        }
      }
    } catch (_) {}
  }

  load() {
    try {
      if (fs.existsSync(STORE_FILE)) {
        const stat = fs.statSync(STORE_FILE);
        this.lastLoadedMtime = stat.mtimeMs;
        const raw = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
        this.chunks = Array.isArray(raw.chunks) ? raw.chunks : [];
        this.rebuildIndex();
      }
    } catch (err) {
      console.warn('Vector store load warning:', err.message);
      this.chunks = [];
    }
  }

  save() {
    try {
      const tmp = `${STORE_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ chunks: this.chunks, updatedAt: new Date().toISOString() }, null, 2));
      fs.renameSync(tmp, STORE_FILE);
      if (fs.existsSync(STORE_FILE)) {
        this.lastLoadedMtime = fs.statSync(STORE_FILE).mtimeMs;
      }
    } catch (err) {
      console.error('Vector store save error:', err.message);
    }
  }

  rebuildIndex() {
    const N = this.chunks.length;
    if (N === 0) {
      this.idf = {};
      this.avgDocLength = 0;
      return;
    }

    const df = {};
    let totalLen = 0;

    for (const chunk of this.chunks) {
      totalLen += chunk.terms.length;
      const unique = new Set(chunk.terms);
      for (const term of unique) {
        df[term] = (df[term] || 0) + 1;
      }
    }

    this.avgDocLength = totalLen / N;
    this.idf = {};
    for (const [term, freq] of Object.entries(df)) {
      // Standard BM25 IDF
      this.idf[term] = Math.log(1 + (N - freq + 0.5) / (freq + 0.5));
    }
  }

  // Remove existing chunks for a document
  removeDocument(docId) {
    const initial = this.chunks.length;
    this.chunks = this.chunks.filter(c => c.docId !== docId);
    if (this.chunks.length !== initial) {
      this.rebuildIndex();
      this.save();
    }
  }

  // Add chunks for a document
  addChunks(docId, docMeta, chunkList) {
    this.removeDocument(docId);

    const newChunks = chunkList.map((ch, idx) => {
      const terms = tokenize(`${docMeta.title} ${ch.section} ${ch.text}`);
      const termFreq = {};
      for (const t of terms) termFreq[t] = (termFreq[t] || 0) + 1;

      return {
        id: `${docId}_${idx}`,
        docId,
        docTitle: docMeta.title || 'SITED Document',
        category: docMeta.category || 'General',
        url: docMeta.url || '',
        section: ch.section || 'General',
        text: ch.text,
        terms,
        termFreq,
        vector: ch.vector || null,
        priority: Number(docMeta.priority) || 5,
        enabled: docMeta.enabled !== false,
        updatedAt: new Date().toISOString()
      };
    });

    this.chunks.push(...newChunks);
    this.rebuildIndex();
    this.save();
    return newChunks.length;
  }

  setDocumentEnabled(docId, enabled) {
    let changed = false;
    for (const chunk of this.chunks) {
      if (chunk.docId === docId) {
        chunk.enabled = enabled;
        changed = true;
      }
    }
    if (changed) this.save();
  }

  // Search using hybrid BM25 + Vector Cosine + Metadata Priority
  search(query, options = {}) {
    this.checkReload();
    if (!query || this.chunks.length === 0) return [];

    const topK = options.topK || 4;
    const minThreshold = options.threshold !== undefined ? options.threshold : 0.15;
    const categoryFilter = options.category;
    const queryVector = options.vector;

    const queryTokens = tokenize(query);
    if (queryTokens.length === 0 && !queryVector) return [];

    const k1 = 1.2;
    const b = 0.75;
    const avgdl = this.avgDocLength || 50;

    const scored = [];

    for (const chunk of this.chunks) {
      if (!chunk.enabled) continue;
      if (categoryFilter && chunk.category !== categoryFilter) continue;

      // BM25 Score
      let bm25Score = 0;
      const docLen = chunk.terms.length;

      for (const token of queryTokens) {
        const tf = chunk.termFreq[token] || 0;
        if (tf > 0) {
          const idf = this.idf[token] || 0.5;
          const numerator = tf * (k1 + 1);
          const denominator = tf + k1 * (1 - b + b * (docLen / avgdl));
          bm25Score += idf * (numerator / denominator);

          // Boost if token matches document title or section
          const titleTokens = tokenize(chunk.docTitle);
          if (titleTokens.includes(token)) bm25Score += 0.8;
          const sectionTokens = tokenize(chunk.section);
          if (sectionTokens.includes(token)) bm25Score += 0.5;
        }
      }

      // Vector Cosine Similarity
      let vectorSim = 0;
      if (queryVector && chunk.vector) {
        vectorSim = cosineSimilarity(queryVector, chunk.vector);
      }

      // Hybrid combination
      let combinedScore = 0;
      if (queryVector && chunk.vector) {
        combinedScore = 0.6 * vectorSim + 0.4 * (bm25Score / (bm25Score + 5));
      } else {
        combinedScore = bm25Score / (bm25Score + 4);
      }

      // Priority multiplier (priority 1..10 maps to 0.95..1.15)
      const priorityBoost = 0.9 + (chunk.priority || 5) * 0.025;
      const finalScore = combinedScore * priorityBoost;

      if (finalScore >= minThreshold) {
        scored.push({
          chunkId: chunk.id,
          docId: chunk.docId,
          title: chunk.docTitle,
          category: chunk.category,
          section: chunk.section,
          url: chunk.url,
          text: chunk.text,
          score: Math.round(finalScore * 1000) / 1000
        });
      }
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK);
  }

  getStats() {
    const totalChunks = this.chunks.length;
    const activeChunks = this.chunks.filter(c => c.enabled).length;
    const docs = new Set(this.chunks.map(c => c.docId));
    return {
      totalChunks,
      activeChunks,
      totalDocuments: docs.size
    };
  }
}

const vectorStore = new VectorStore();
module.exports = vectorStore;

