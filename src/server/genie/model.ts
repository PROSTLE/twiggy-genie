import { createMeta } from '@ai-sdk/meta';
import type { LanguageModel } from 'ai';

/** Rupee-free list prices in US dollars per million tokens (dev.meta.ai/docs/pricing-rate-limits, read 23 Dec 2026). */
export const PRICES: Record<string, { input: number; cached: number; output: number }> = {
  'muse-spark-1.3': { input: 1.25, cached: 0.15, output: 4.25 },
  'muse-ember-1.1': { input: 0.07, cached: 0.002, output: 0.35 },
};
export interface Candidate {
  id: string;
  model: LanguageModel;
}
const testModels = globalThis as unknown as { __genieModels?: Candidate[] };
/** Tests inject scripted models here, so the whole path runs without a network. */
export const setTestModels = (models: Candidate[] | undefined) => { testModels.__genieModels = models; };

/** Tried in order. An empty list means Genie runs on rules only. */
export function modelChain(): Candidate[] {
  if (testModels.__genieModels) return testModels.__genieModels;
  const apiKey = process.env.META_API_KEY || process.env.MODEL_API_KEY;
  if (!apiKey) return [];
  const meta = createMeta({ apiKey, ...(process.env.META_BASE_URL ? { baseURL: process.env.META_BASE_URL } : {}) });
  const ids = (process.env.GENIE_MODELS ?? 'muse-spark-1.3,muse-ember-1.1').split(',').map((s) => s.trim()).filter(Boolean);
  return ids.map((id) => ({ id, model: meta(id) }));
}
/** Minimal: the hard decisions are made in code. Against "low" it passed the same 59 of 59 cases, a third faster (evals/results, 24 Dec). */
export const reasoningEffort = () => {
  const v = process.env.GENIE_REASONING ?? 'minimal';
  return (['minimal', 'low', 'medium', 'high'] as const).find((x) => x === v) ?? 'minimal';
};
export function costUsd(id: string, u: { input: number; cached: number; output: number }): number | null {
  const p = PRICES[id];
  return p ? ((u.input - u.cached) * p.input + u.cached * p.cached + u.output * p.output) / 1e6 : null;
}
