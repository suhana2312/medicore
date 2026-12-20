import { sha256 } from '../lib.js';

export const EMBEDDING_DIM = 16;
export const EMBEDDING_VERSION = 'deterministic-v1';

/**
 * Deterministic 16-dimensional lexical hashing embedding for offline CI,
 * local development, and reproducible RAG evaluation without paid API calls.
 * When OPENAI_API_KEY + EMBEDDING_PROVIDER=openai_compatible are configured,
 * services can swap in external dense embeddings with the same cosine API.
 */
export function computeDeterministicEmbedding(text: string, dim = EMBEDDING_DIM): number[] {
  const vec = new Array<number>(dim).fill(0);
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);

  if (tokens.length === 0) return vec;

  for (const token of tokens) {
    const hash = sha256(token);
    for (let i = 0; i < dim; i++) {
      const byteVal = parseInt(hash.slice((i * 2) % 60, ((i * 2) % 60) + 2), 16);
      const signed = (byteVal / 127.5) - 1;
      vec[i] += signed;
    }
  }

  const norm = Math.sqrt(vec.reduce((sum, x) => sum + x * x, 0)) || 1;
  return vec.map((x) => Number((x / norm).toFixed(6)));
}

export function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

export function chunkText(text: string, maxChars = 280): string[] {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return [];
  if (normalized.length <= maxChars) return [normalized];
  const sentences = normalized.split(/(?<=[.!?])\s+/);
  const chunks: string[] = [];
  let buf = '';
  for (const sentence of sentences) {
    if ((buf + ' ' + sentence).trim().length > maxChars && buf.length > 0) {
      chunks.push(buf.trim());
      buf = sentence;
    } else {
      buf = (buf + ' ' + sentence).trim();
    }
  }
  if (buf.trim().length > 0) chunks.push(buf.trim());
  return chunks;
}
