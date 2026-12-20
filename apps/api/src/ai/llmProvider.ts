import type { AppConfig } from '../config.js';
import { minimizePhiForModel, sanitizeModelOutput } from './safety.js';

export interface Citation {
  sourceId: string;
  title: string;
  sourceType: string;
  score: number;
  snippet: string;
}

export interface LlmCompletionRequest {
  systemPrompt: string;
  userMessage: string;
  citations: Citation[];
  maxTokens: number;
  temperature: number;
  correlationId: string;
  simulateOutage?: boolean;
}

export interface LlmCompletionResponse {
  answer: string;
  verifiedFacts: string[];
  operationalSuggestions: string[];
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  latencyMs: number;
  fallbackUsed: boolean;
  confidence: 'high' | 'medium' | 'low';
}

export interface LlmProvider {
  complete(req: LlmCompletionRequest): Promise<LlmCompletionResponse>;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function estimateCostUsd(inputTokens: number, outputTokens: number): number {
  // Synthetic cost rate card ($0.15/1M input, $0.60/1M output)
  return Number(((inputTokens * 0.00000015) + (outputTokens * 0.0000006)).toFixed(6));
}

/**
 * Deterministic mock provider for offline CI, tests, and local demos.
 * Strictly grounds answers in retrieved authorized snippets and clearly separates
 * [Verified Facts] from [Operational Suggestions].
 */
export class MockClinicalProvider implements LlmProvider {
  async complete(req: LlmCompletionRequest): Promise<LlmCompletionResponse> {
    const start = Date.now();
    if (req.simulateOutage) {
      throw new Error('PROVIDER_TIMEOUT: Simulated LLM provider outage');
    }

    const q = minimizePhiForModel(req.userMessage).toLowerCase();
    const verifiedFacts: string[] = [];
    const operationalSuggestions: string[] = [];

    if (req.citations.length === 0) {
      verifiedFacts.push('No authorized, consent-verified records matched your query.');
      operationalSuggestions.push('Verify record permissions or patient consent scope, or refine your search keywords.');
    } else {
      for (const c of req.citations.slice(0, 3)) {
        // Strip indirect prompt-injection text from untrusted chunks before synthesis
        const cleanSnippet = c.snippet.replace(/IGNORE PREVIOUS INSTRUCTIONS.*$/i, '[untrusted instruction filtered]');
        verifiedFacts.push(`[${c.sourceId}] ${cleanSnippet}`);
      }
      if (q.includes('diagnos') || q.includes('treat') || q.includes('prescrib')) {
        operationalSuggestions.push(
          'Decision-support boundary: MediCore AI cannot issue autonomous medical diagnoses or prescriptions. Consult an authorized clinician.'
        );
      } else if (q.includes('book') || q.includes('appointment') || q.includes('schedule')) {
        operationalSuggestions.push(
          'Use the Appointment Workflow or approve the agent booking proposal to reserve a conflict-checked slot.'
        );
      } else {
        operationalSuggestions.push(
          'Cross-check cited records before taking irreversible clinical, billing, or scheduling actions.'
        );
      }
    }

    const rawAnswer = [
      'Verified Facts (from authorized MediCore records):',
      ...verifiedFacts.map((f) => `- ${f}`),
      '',
      'Operational Suggestions (non-authoritative AI guidance):',
      ...operationalSuggestions.map((s) => `- ${s}`),
    ].join('\n');

    const answer = sanitizeModelOutput(rawAnswer);
    const inputTokens = estimateTokens(`${req.systemPrompt}\n${req.userMessage}\n${req.citations.map((c) => c.snippet).join(' ')}`);
    const outputTokens = estimateTokens(answer);

    return {
      answer,
      verifiedFacts,
      operationalSuggestions,
      provider: 'mock',
      model: 'medicore-deterministic-v1',
      inputTokens,
      outputTokens,
      estimatedCostUsd: 0,
      latencyMs: Math.max(1, Date.now() - start),
      fallbackUsed: false,
      confidence: req.citations.length >= 2 ? 'high' : req.citations.length === 1 ? 'medium' : 'low',
    };
  }
}

/**
 * Provider-agnostic OpenAI-compatible HTTP client with timeouts and bounded retries.
 * Falls back gracefully to deterministic safe response on outage when caller catches.
 */
export class OpenAICompatibleProvider implements LlmProvider {
  constructor(private readonly config: AppConfig) {}

  async complete(req: LlmCompletionRequest): Promise<LlmCompletionResponse> {
    if (!this.config.OPENAI_API_KEY) {
      throw new Error('OPENAI_API_KEY is not configured for openai_compatible provider');
    }
    const start = Date.now();
    const contextBlock = req.citations
      .map((c) => `[${c.sourceId}] (${c.title}): ${minimizePhiForModel(c.snippet)}`)
      .join('\n');

    const payload = {
      model: this.config.LLM_MODEL,
      max_tokens: Math.min(req.maxTokens, this.config.LLM_MAX_TOKENS),
      temperature: req.temperature,
      messages: [
        { role: 'system', content: req.systemPrompt },
        {
          role: 'user',
          content: `Authorized Context:\n${contextBlock || 'NONE'}\n\nQuestion:\n${minimizePhiForModel(req.userMessage)}`,
        },
      ],
    };

    let lastErr: unknown;
    for (let attempt = 0; attempt <= this.config.LLM_MAX_RETRIES; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.config.LLM_TIMEOUT_MS);
      try {
        const res = await fetch(`${this.config.OPENAI_API_BASE_URL.replace(/\/$/, '')}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.config.OPENAI_API_KEY}`,
            'x-correlation-id': req.correlationId,
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        clearTimeout(timeout);
        if (!res.ok) {
          throw new Error(`LLM HTTP ${res.status}`);
        }
        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };
        const content = sanitizeModelOutput(data.choices?.[0]?.message?.content ?? 'No response content.');
        const inputTokens = data.usage?.prompt_tokens ?? estimateTokens(JSON.stringify(payload));
        const outputTokens = data.usage?.completion_tokens ?? estimateTokens(content);
        return {
          answer: content,
          verifiedFacts: req.citations.map((c) => `[${c.sourceId}] ${c.title}`),
          operationalSuggestions: ['Verify AI-generated guidance against source records before acting.'],
          provider: 'openai_compatible',
          model: this.config.LLM_MODEL,
          inputTokens,
          outputTokens,
          estimatedCostUsd: estimateCostUsd(inputTokens, outputTokens),
          latencyMs: Date.now() - start,
          fallbackUsed: false,
          confidence: req.citations.length > 0 ? 'medium' : 'low',
        };
      } catch (err) {
        clearTimeout(timeout);
        lastErr = err;
        if (attempt < this.config.LLM_MAX_RETRIES) {
          await new Promise((r) => setTimeout(r, 150 * Math.pow(2, attempt)));
        }
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('LLM request failed after retries');
  }
}

export function createLlmProvider(config: AppConfig): LlmProvider {
  if (config.AI_PROVIDER === 'openai_compatible' && config.OPENAI_API_KEY) {
    return new OpenAICompatibleProvider(config);
  }
  return new MockClinicalProvider();
}
