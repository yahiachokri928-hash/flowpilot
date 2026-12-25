import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertCircle, ArrowRight, CheckCircle2, Loader2, ShieldAlert, Wand2, X } from 'lucide-react';
import type { AiDraftWorkflow, GraphValidationResult } from '../../shared/types.ts';
import { apiFetch, ApiError } from '../lib/api.ts';

const SAMPLE_PROMPTS = [
  'When a webhook receives a support ticket, summarize urgency with Gemini, email engineering if priority is high, and save all tickets to the database.',
  'When a lead.captured event fires, route enterprise leads to an HTTP CRM sync with retry, save them in the database, and alert ops on error.',
  'Every weekday morning, query priority orders from the database, transform them into a digest payload, and email leadership.',
];

const GENERATION_STAGES = [
  { label: 'Analyzing automation requirements', thresholdSec: 0 },
  { label: 'Designing trigger, logic, and action graph', thresholdSec: 4 },
  { label: 'Configuring node payloads & retry policies', thresholdSec: 12 },
  { label: 'Finalizing & validating DAG structure (complex prompts can take 30–90s)', thresholdSec: 25 },
];

export function AiAssistantModal({
  open,
  onClose,
  onApplyDraft,
}: {
  open: boolean;
  onClose: () => void;
  onApplyDraft: (draft: AiDraftWorkflow) => void;
}) {
  const [prompt, setPrompt] = useState('');
  const [loading, setLoading] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<AiDraftWorkflow | null>(null);
  const [validation, setValidation] = useState<GraphValidationResult | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!loading) {
      setElapsedSec(0);
      return;
    }
    const timer = setInterval(() => {
      setElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [loading]);

  useEffect(() => {
    if (!open && abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
      setLoading(false);
    }
  }, [open]);

  if (!open) return null;

  const activeStageIndex = GENERATION_STAGES.reduce(
    (acc, stage, idx) => (elapsedSec >= stage.thresholdSec ? idx : acc),
    0
  );

  const handleCancel = () => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setLoading(false);
    setError('Generation cancelled.');
  };

  const handleGenerate = async (e?: FormEvent) => {
    e?.preventDefault();
    if (prompt.trim().length < 10) {
      setError('Describe your automation in at least 10 characters.');
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setElapsedSec(0);
    setError(null);
    setDraft(null);
    setValidation(null);
    try {
      const res = await apiFetch<{ draft: AiDraftWorkflow; validation: GraphValidationResult }>(
        '/api/ai/generate-workflow',
        {
          method: 'POST',
          json: { prompt: prompt.trim() },
          signal: controller.signal,
        }
      );
      setDraft(res.draft);
      setValidation(res.validation);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setError(err instanceof ApiError ? err.message : 'Unable to generate workflow draft.');
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F172A]/45 backdrop-blur-[2px] p-3 sm:p-4">
      <div className="bg-white border border-slate-200 rounded-xl shadow-xl w-full max-w-3xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 sm:px-6 py-4 border-b border-slate-200">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#EFF6FF] text-[#1D4ED8] flex items-center justify-center shrink-0">
              <Wand2 className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-[#0F172A]">AI Workflow Assistant</h2>
              <p className="text-xs text-slate-500">
                Describe an automation in plain English to generate an editable draft graph.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-[#0F172A] rounded-lg hover:bg-slate-100 cursor-pointer"
            aria-label="Close AI assistant"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5 flow-scrollbar">
          <form onSubmit={handleGenerate} className="space-y-3">
            <label htmlFor="fp-ai-prompt" className="block text-xs font-medium text-slate-700">
              Automation Description
            </label>
            <textarea
              id="fp-ai-prompt"
              rows={3}
              value={prompt}
              disabled={loading}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Example: When an order webhook arrives, check if the amount is at least $1,000. If yes, transform the payload, save it to priority_orders, and notify finance by email."
              className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8] resize-none disabled:bg-slate-50 disabled:text-slate-500"
            />

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] text-slate-400">Examples:</span>
              {SAMPLE_PROMPTS.map((sp, idx) => (
                <button
                  key={idx}
                  type="button"
                  disabled={loading}
                  onClick={() => setPrompt(sp)}
                  className="text-[11px] text-[#1D4ED8] hover:underline cursor-pointer disabled:opacity-40"
                >
                  Template {idx + 1}
                </button>
              ))}
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
              <span className="inline-flex items-center gap-1.5 text-xs text-slate-500">
                <ShieldAlert className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                Drafts require your review and approval before saving or running.
              </span>
              <div className="flex items-center gap-2 self-end sm:self-auto">
                {loading && (
                  <button
                    type="button"
                    onClick={handleCancel}
                    className="px-3 py-2 text-xs font-medium text-slate-600 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
                  >
                    Cancel
                  </button>
                )}
                <button
                  type="submit"
                  disabled={loading || prompt.trim().length < 10}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-[#0F172A] hover:bg-[#1E293B] disabled:opacity-50 text-white rounded-lg cursor-pointer whitespace-nowrap"
                >
                  {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5" />}
                  <span>{loading ? `Generating (${elapsedSec}s)` : 'Generate Workflow'}</span>
                </button>
              </div>
            </div>
          </form>

          {loading && (
            <div className="border border-slate-200 bg-slate-50 rounded-lg p-4 space-y-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-[#0F172A]">Structured graph synthesis in progress</span>
                <span className="font-mono text-slate-500 tabular-nums">{elapsedSec}s elapsed</span>
              </div>
              <div className="h-1.5 w-full bg-slate-200 rounded-full overflow-hidden">
                <div
                  className="h-full bg-[#1D4ED8] transition-all duration-700"
                  style={{ width: `${Math.min(94, 15 + activeStageIndex * 24 + (elapsedSec % 10))}%` }}
                />
              </div>
              <ul className="space-y-1.5 text-xs">
                {GENERATION_STAGES.map((stage, idx) => {
                  const done = idx < activeStageIndex;
                  const active = idx === activeStageIndex;
                  return (
                    <li
                      key={stage.label}
                      className={`flex items-center gap-2 ${
                        done ? 'text-[#15803D]' : active ? 'text-[#0F172A] font-medium' : 'text-slate-400'
                      }`}
                    >
                      {done ? (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      ) : active ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-[#1D4ED8] shrink-0" />
                      ) : (
                        <span className="w-3.5 h-3.5 flex items-center justify-center shrink-0">
                          <span className="w-1.5 h-1.5 rounded-full bg-slate-300" />
                        </span>
                      )}
                      <span>{stage.label}</span>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2.5 p-3.5 bg-[#FEF2F2] border border-[#FECACA] rounded-lg text-xs text-[#991B1B]">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {draft && (
            <div className="border-t border-slate-200 pt-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                <div>
                  <h3 className="text-base font-semibold text-[#0F172A]">{draft.name}</h3>
                  <p className="text-xs text-slate-600 mt-1 leading-relaxed">{draft.summary || draft.description}</p>
                </div>
                {validation && (
                  <div
                    className={`inline-flex items-center gap-1.5 text-xs font-medium shrink-0 ${
                      validation.valid ? 'text-[#15803D]' : 'text-[#B91C1C]'
                    }`}
                  >
                    {validation.valid ? (
                      <CheckCircle2 className="w-3.5 h-3.5" />
                    ) : (
                      <AlertCircle className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {validation.valid ? 'Valid DAG structure' : `${validation.issues.filter((i) => i.severity === 'error').length} validation issue(s)`}
                    </span>
                  </div>
                )}
              </div>

              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-600">
                  Generated Nodes &amp; Explanations ({draft.nodes.length} nodes · {draft.edges.length} connections)
                </div>
                <ol className="divide-y divide-slate-100">
                  {draft.nodes.map((node, index) => (
                    <li key={node.id} className="px-4 py-3 flex items-start gap-3">
                      <span className="font-mono text-xs text-slate-400 tabular-nums mt-0.5 w-5 shrink-0">
                        {String(index + 1).padStart(2, '0')}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-medium text-[#0F172A]">{node.label}</span>
                          <span className="text-[11px] font-mono text-slate-500">
                            {node.category} / {node.type}
                          </span>
                        </div>
                        <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                          {node.explanation}
                        </p>
                      </div>
                    </li>
                  ))}
                </ol>
              </div>

              {draft.notes && draft.notes.length > 0 && (
                <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-1">
                  <div className="font-medium text-[#0F172A]">Review Notes</div>
                  <ul className="list-disc pl-4 space-y-0.5">
                    {draft.notes.map((note, idx) => (
                      <li key={idx}>{note}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        {draft && (
          <div className="px-5 sm:px-6 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <span className="text-xs text-slate-500">
              Loaded as an editable draft. Status stays <strong className="text-[#0F172A]">Draft</strong> until you publish.
            </span>
            <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
              >
                Discard
              </button>
              <button
                type="button"
                onClick={() => onApplyDraft(draft)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg cursor-pointer whitespace-nowrap"
              >
                <span>Load Draft into Editor</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
