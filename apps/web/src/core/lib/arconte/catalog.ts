export interface ModelEntry {
  id: string;
  label: string;
  group: 'china' | 'western';
  visionNative: boolean;
  fileNative: boolean;
  notes: string;
}

export const DEFAULT_MODEL_ID = 'google/gemini-3.1-flash-lite';

export const MODEL_CATALOG: ModelEntry[] = [
  { id: 'qwen/qwen3.5-flash-02-23', label: 'Qwen3.5 Flash', group: 'china', visionNative: true, fileNative: false, notes: 'Muy barato multimodal' },
  { id: 'qwen/qwen3-vl-8b-instruct', label: 'Qwen3 VL 8B', group: 'china', visionNative: true, fileNative: false, notes: 'Visión / OCR' },
  { id: 'qwen/qwen3-vl-32b-instruct', label: 'Qwen3 VL 32B', group: 'china', visionNative: true, fileNative: false, notes: 'OCR más fuerte' },
  { id: 'z-ai/glm-4.6v', label: 'GLM 4.6V', group: 'china', visionNative: true, fileNative: false, notes: 'Documentos / OCR' },
  { id: 'bytedance-seed/seed-1.6-flash', label: 'Seed 1.6 Flash', group: 'china', visionNative: true, fileNative: false, notes: 'Ultra barato' },
  { id: 'stepfun/step-3.7-flash', label: 'Step 3.7 Flash', group: 'china', visionNative: true, fileNative: false, notes: 'Alternativa china' },
  { id: 'xiaomi/mimo-v2.5', label: 'Xiaomi MiMo V2.5', group: 'china', visionNative: true, fileNative: false, notes: 'Multimodal de bajo costo' },
  { id: 'minimax/minimax-m3', label: 'MiniMax M3', group: 'china', visionNative: true, fileNative: false, notes: 'Visión de gama media' },
  { id: 'moonshotai/kimi-k2.5', label: 'Kimi K2.5', group: 'china', visionNative: true, fileNative: false, notes: 'Techo de calidad' },
  { id: 'deepseek/deepseek-v4-flash', label: 'DeepSeek V4 Flash', group: 'china', visionNative: false, fileNative: false, notes: 'PDF vía parser solamente' },
  { id: 'google/gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash Lite', group: 'western', visionNative: true, fileNative: true, notes: 'Predeterminado · PDF nativo' },
  { id: 'google/gemini-3-flash-preview', label: 'Gemini 3 Flash', group: 'western', visionNative: true, fileNative: true, notes: 'Más calidad' },
  { id: 'openai/gpt-4.1-mini', label: 'GPT-4.1 Mini', group: 'western', visionNative: true, fileNative: true, notes: 'Referencia de OpenAI' },
  { id: 'anthropic/claude-haiku-4.5', label: 'Claude Haiku 4.5', group: 'western', visionNative: true, fileNative: true, notes: 'Compacto' },
];

export function getModelEntry(id: string): ModelEntry | undefined {
  return MODEL_CATALOG.find((m) => m.id === id);
}
