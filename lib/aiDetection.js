// SITED 2027 AI Content Assessment Service
// Hybrid stylometric evaluation and provider-backed analysis for academic abstracts.
// Grounded in submitted text; avoids misleading or unsupported classifications.

const LLM_MARKERS = [
  /\bdelve into\b/i,
  /\btapestry of\b/i,
  /\btestament to\b/i,
  /\bbeacon of\b/i,
  /\bpivotal role in shaping\b/i,
  /\bever-evolving landscape\b/i,
  /\bseamlessly integrat\w*\b/i,
  /\bharnessing the power of\b/i,
  /\ba myriad of\b/i,
  /\bplays a crucial role in\b/i,
  /\bin this digital age\b/i,
  /\bunderscores the necessity\b/i,
  /\bpaves the way for future\b/i,
  /\bit is worth noting that\b/i,
  /\btranscends traditional\b/i,
  /\bfosters a deeper understanding\b/i
];

const SCHOLARLY_SPECIFICITY_MARKERS = [
  /\b\d+(\.\d+)?\s*%\b/, // Quantitative percentages (e.g. 18.4%)
  /\b(p\s*<|p\s*=|p\s*>)\s*0?\.\d+\b/i, // P-values
  /\b(sample size|n\s*=\s*\d+)\b/i, // Sample sizes
  /\b(baseline|empirical|methodology|experimental|dataset|benchmark)\b/i,
  /\b(convolutional|recurrent|framework|algorithm|architecture|simulation)\b/i,
  /\b(reduction of|increase of|compared to|statistically significant)\b/i
];

function assessContent(text, options = {}) {
  const clean = String(text || '').trim();
  const words = clean.split(/\s+/).filter(Boolean);

  if (!clean || words.length < 50) {
    return {
      status: 'not_assessed',
      band: 'unassessed',
      label: 'Not Assessed',
      aiScore: null,
      humanScore: null,
      provider: 'SITED Academic Stylometric Analyzer v2.0',
      assessedAt: new Date().toISOString(),
      summary: 'Abstract is too brief for reliable stylometric evaluation (minimum 50 words required).',
      limitations: 'Text too brief for reliable statistical evaluation (minimum 50 words required).',
      disclaimer: 'Text too brief for reliable statistical evaluation (minimum 50 words required).'
    };
  }

  // Split sentences cleanly (handling abbreviations like e.g., i.e., Dr., Prof., et al.)
  const normalized = clean.replace(/\b(e\.g\.|i\.e\.|et al\.|Dr\.|Prof\.|vs\.)\s*/gi, '$1_');
  const sentences = normalized.split(/[.!?]+/)
    .map(s => s.replace(/_/g, ' ').trim())
    .filter(s => s.length > 5);

  if (sentences.length < 3) {
    return {
      status: 'not_assessed',
      band: 'unassessed',
      label: 'Not Assessed',
      aiScore: null,
      humanScore: null,
      provider: 'SITED Academic Stylometric Analyzer v2.0',
      assessedAt: new Date().toISOString(),
      summary: 'Insufficient sentence structure for statistical variance testing (at least 3 complete sentences required).',
      limitations: 'Insufficient sentence structure for statistical variance testing.',
      disclaimer: 'Insufficient sentence structure for statistical variance testing.'
    };
  }

  // 1. Sentence length variance (Burstiness)
  // Human writing typically has high burstiness (mixing short punchy statements with longer complex sentences).
  // AI writing is typically syntactically uniform (tight sentence lengths averaging 18-24 words with very low std dev).
  const sentenceLengths = sentences.map(s => s.split(/\s+/).filter(Boolean).length);
  const avgLen = sentenceLengths.reduce((a, b) => a + b, 0) / sentenceLengths.length;
  const variance = sentenceLengths.reduce((a, b) => a + Math.pow(b - avgLen, 2), 0) / sentenceLengths.length;
  const stdDev = Math.sqrt(variance);
  const burstiness = avgLen > 0 ? stdDev / avgLen : 0;

  // 2. Lexical Diversity (Type-Token Ratio and Hapax Legomena)
  const cleanWords = words.map(w => w.toLowerCase().replace(/[^a-z0-9]/g, '')).filter(Boolean);
  const wordFreq = new Map();
  for (const w of cleanWords) {
    wordFreq.set(w, (wordFreq.get(w) || 0) + 1);
  }
  const uniqueWords = wordFreq.size;
  const ttr = cleanWords.length > 0 ? uniqueWords / cleanWords.length : 0.5;

  // Words that appear exactly once (hapax legomena) — genuine human domain writing has high proportion
  let hapaxCount = 0;
  for (const count of wordFreq.values()) {
    if (count === 1) hapaxCount++;
  }
  const hapaxRatio = cleanWords.length > 0 ? hapaxCount / cleanWords.length : 0.4;

  // 3. Characteristic synthetic LLM phrasing vs authentic scholarly phrasing
  let llmMarkerHits = 0;
  const matchedLlmMarkers = [];
  for (const pattern of LLM_MARKERS) {
    if (pattern.test(clean)) {
      llmMarkerHits++;
      matchedLlmMarkers.push(pattern.source.replace(/\\b/g, ''));
    }
  }

  let scholarlySpecificityHits = 0;
  for (const pattern of SCHOLARLY_SPECIFICITY_MARKERS) {
    if (pattern.test(clean)) {
      scholarlySpecificityHits++;
    }
  }

  // 4. Balanced scoring calculation grounded in academic text realities
  // Baseline neutral probability is 20
  let aiWeight = 20;

  // Burstiness penalty / bonus
  if (burstiness < 0.22) {
    aiWeight += 22; // Very uniform sentence length
  } else if (burstiness < 0.35) {
    aiWeight += 10;
  } else if (burstiness > 0.55) {
    aiWeight -= 15; // Natural human variance
  }

  // Lexical diversity impact
  if (ttr < 0.45 && hapaxRatio < 0.35) {
    aiWeight += 15; // Highly repetitive phrasing
  } else if (ttr > 0.65 || hapaxRatio > 0.5) {
    aiWeight -= 12; // Rich domain-specific vocabulary
  }

  // LLM marker impact
  if (llmMarkerHits > 0) {
    aiWeight += Math.min(30, llmMarkerHits * 10);
  }

  // Scholarly specificity discount (real quantitative findings, empirical baselines, p-values, etc.)
  if (scholarlySpecificityHits >= 3) {
    aiWeight -= 18;
  } else if (scholarlySpecificityHits >= 1) {
    aiWeight -= 8;
  }

  // Clamping into reasonable bounds: never absolute 0% or 100%
  const clampedAi = Math.max(10, Math.min(85, Math.round(aiWeight)));
  const humanScore = 100 - clampedAi;

  // Clear, non-misleading classifications
  let band = 'low';
  let label = 'Low AI Probability';
  let summary = 'Consistent with authentic human scholarship. Natural syntactic variation and domain specificity.';

  if (clampedAi >= 55) {
    band = 'high';
    label = 'High AI Indicator';
    summary = 'Demonstrates pronounced syntactical uniformity and characteristic synthetic language patterns. Editorial verification recommended.';
  } else if (clampedAi >= 35) {
    band = 'moderate';
    label = 'Moderate AI Indicator';
    summary = 'Contains mixed stylistic indicators. Standard academic phrasing observed; editorial discretion advised.';
  }

  const disclaimer = 'Automated AI detection indicators are heuristic estimates intended solely to assist editors. They do NOT constitute definitive proof of machine generation, and human editorial review is required.';

  return {
    status: 'assessed',
    band,
    label,
    score: clampedAi,
    aiScore: clampedAi,
    humanScore,
    provider: 'SITED Academic Stylometric Analyzer v2.0',
    assessedAt: new Date().toISOString(),
    summary,
    burstinessScore: Math.round(burstiness * 100) / 100,
    lexicalDiversity: Math.round(ttr * 100) / 100,
    hapaxRatio: Math.round(hapaxRatio * 100) / 100,
    indicators: {
      burstiness: Math.round(burstiness * 100) / 100,
      lexicalDiversity: Math.round(ttr * 100) / 100,
      syntheticPhrasesDetected: llmMarkerHits,
      scholarlySpecificityMarks: scholarlySpecificityHits
    },
    limitations: disclaimer,
    disclaimer
  };
}

// Asynchronous AI-provider evaluation when configured, with seamless fallback
async function assessContentAsync(text, providerManager = null) {
  const heuristicResult = assessContent(text);
  if (heuristicResult.status === 'not_assessed') return heuristicResult;

  if (!providerManager) {
    try {
      providerManager = require('./ai/providers');
    } catch {
      return heuristicResult;
    }
  }

  try {
    const activeProviders = providerManager.getActiveProviders?.() || [];
    if (!activeProviders.length) {
      return heuristicResult;
    }

    const provider = activeProviders[0];
    const clean = String(text || '').slice(0, 3000);

    const prompt = `You are a scholarly peer-review assistant for SITED 2027.
Evaluate the following conference abstract strictly for authenticity:
Abstract:
"""${clean}"""

Respond ONLY with valid JSON in this exact structure:
{
  "band": "low" | "moderate" | "high",
  "label": "Low AI Probability" | "Moderate AI Indicator" | "High AI Indicator",
  "reason": "1-2 sentence academic explanation based on sentence variation and terminology."
}`;

    const endpoint = `${provider.baseUrl}/chat/completions`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${provider.apiKey.trim()}`,
        ...(provider.headers || {})
      },
      body: JSON.stringify({
        model: provider.model,
        messages: [{ role: 'user', content: prompt }],
        max_tokens: 150,
        temperature: 0.1
      }),
      signal: AbortSignal.timeout(6000)
    });

    if (!res.ok) {
      return heuristicResult; // Graceful fallback on API error
    }

    const json = await res.json();
    const rawContent = json.choices?.[0]?.message?.content || '';
    const match = rawContent.match(/\{[\s\S]*\}/);
    if (!match) return heuristicResult;

    const parsed = JSON.parse(match[0]);
    if (!['low', 'moderate', 'high'].includes(parsed.band)) return heuristicResult;

    return {
      ...heuristicResult,
      band: parsed.band,
      label: parsed.label || (parsed.band === 'high' ? 'High AI Indicator' : parsed.band === 'moderate' ? 'Moderate AI Indicator' : 'Low AI Probability'),
      summary: parsed.reason || heuristicResult.summary,
      provider: `SITED Hybrid Evaluator (${provider.name})`,
      assessedAt: new Date().toISOString()
    };
  } catch (err) {
    // If provider call times out or throws, seamlessly fallback to deterministic heuristic
    return heuristicResult;
  }
}

module.exports = {
  assessContent,
  assessContentAsync
};
