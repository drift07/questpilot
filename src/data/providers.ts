import type { ProviderId, ProviderPreset } from '../types/roadmap.ts';

export const PROVIDER_PRESETS: Record<ProviderId, ProviderPreset> = {
  qwen: {
    id: 'qwen',
    name: 'Qwen (Alibaba Model Studio / DashScope)',
    shortName: 'Qwen VL',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    defaultVisionModel: 'qwen3.8-flash',
    suggestedModels: [
      'qwen3.8-flash',
      'qwen3.7-plus',
      'qwen-vl-max-latest',
      'qwen-vl-plus-latest',
    ],
    requiresApiKey: true,
    keyEnvVars: ['QWEN_API_KEY', 'DASHSCOPE_API_KEY'],
    keyHelpUrl: 'https://modelstudio.console.alibabacloud.com/',
    keyHelpLabel: 'Get Qwen API Key (Alibaba Model Studio)',
    notes:
      'International Singapore endpoint. For Mainland China keys, change Base URL to https://dashscope.aliyuncs.com/compatible-mode/v1.',
  },
  kimi: {
    id: 'kimi',
    name: 'Kimi (Moonshot AI)',
    shortName: 'Kimi Vision',
    baseUrl: 'https://api.moonshot.ai/v1',
    defaultVisionModel: 'kimi-k3.1-pro',
    suggestedModels: ['kimi-k3.1-pro', 'kimi-k2.6', 'kimi-k2.5'],
    requiresApiKey: true,
    keyEnvVars: ['KIMI_API_KEY', 'MOONSHOT_API_KEY'],
    keyHelpUrl: 'https://platform.kimi.ai/console/api-keys',
    keyHelpLabel: 'Get Kimi API Key (Moonshot Platform)',
    notes:
      'Global endpoint (api.moonshot.ai). K3 models always reason before answering, so kimi-k2.6 replies faster. For China-mainland keys, set Base URL to https://api.moonshot.cn/v1.',
  },
  nemotron: {
    id: 'nemotron',
    name: 'NVIDIA Nemotron (NVIDIA NIM)',
    shortName: 'Nemotron VL',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    defaultVisionModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    suggestedModels: [
      'nvidia/nemotron-3.5-super-vl-120b-a12b',
      'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
      'nvidia/nemotron-3.5-bolt-e4b',
    ],
    requiresApiKey: true,
    keyEnvVars: ['NVIDIA_API_KEY', 'NEMOTRON_API_KEY'],
    keyHelpUrl: 'https://build.nvidia.com/',
    keyHelpLabel: 'Get Free NVIDIA NIM API Key',
    notes:
      'Free trial access hosted by NVIDIA, with a limit on requests per minute. Nothing runs on your gaming PC.',
  },
  ollama: {
    id: 'ollama',
    name: 'Ollama / LM Studio (100% Localhost)',
    shortName: 'Local Ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultVisionModel: 'qwen2.5vl:3b',
    suggestedModels: ['qwen2.5vl:3b', 'qwen2.5vl:7b', 'qwen3-vl:4b', 'minicpm-v'],
    requiresApiKey: false,
    keyEnvVars: ['OLLAMA_API_KEY'],
    keyHelpUrl: 'https://ollama.com/library/qwen2.5vl',
    keyHelpLabel: 'Ollama Qwen-VL Models',
    notes:
      'Connects directly to localhost Ollama (11434) or LM Studio (http://127.0.0.1:1234/v1). No API key needed. For walkthrough indexing, raise the context length in the Ollama or LM Studio settings to at least 16k; the 4k default cuts long guides off.',
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter (Qwen / Kimi / Nemotron Free & Paid)',
    shortName: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    // Free models come and go: https://openrouter.ai/models?max_price=0&input_modalities=image
    defaultVisionModel: 'nvidia/nemotron-3.5-super-vl:free',
    suggestedModels: [
      'nvidia/nemotron-3.5-super-vl:free',
      'google/gemma-4-31b-it:free',
      'google/gemma-4-26b-a4b-it:free',
      'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
    ],
    requiresApiKey: true,
    keyEnvVars: ['OPENROUTER_API_KEY'],
    keyHelpUrl: 'https://openrouter.ai/keys',
    keyHelpLabel: 'Get OpenRouter API Key',
    notes:
      'Only models ending in :free cost nothing. Accounts that never bought credits get about 50 free requests a day, and free models may log what you send.',
  },
  custom: {
    id: 'custom',
    name: 'Custom OpenAI-Compatible Endpoint',
    shortName: 'Custom API',
    baseUrl: 'http://127.0.0.1:8000/v1',
    defaultVisionModel: 'Qwen/Qwen2.5-VL-7B-Instruct',
    suggestedModels: ['Qwen/Qwen2.5-VL-7B-Instruct', 'local-model'],
    requiresApiKey: false,
    keyEnvVars: ['LOCAL_OPENAI_API_KEY', 'OPENAI_API_KEY'],
    keyHelpUrl: 'https://github.com/vllm-project/vllm',
    keyHelpLabel: 'OpenAI-Compatible Server Docs',
    notes:
      'Point to any vLLM, SGLang, llama.cpp server, or custom OpenAI-compatible gateway on your LAN or PC.',
  },
  gemini: {
    id: 'gemini',
    name: 'Google Gemini (Free Tier Compatible)',
    shortName: 'Gemini Free',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultVisionModel: 'gemini-flash-latest',
    fallbackModel: 'gemini-3.5-flash-lite',
    suggestedModels: ['gemini-flash-latest', 'gemini-3.5-flash-lite', 'gemini-helium', 'gemini-4-hydrogen'],
    requiresApiKey: true,
    keyEnvVars: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    keyHelpUrl: 'https://aistudio.google.com/apikey',
    keyHelpLabel: 'Get Free Gemini API Key',
    notes:
      'When gemini-flash-latest is overloaded or out of free requests, QuestPilot switches to gemini-3.5-flash-lite for 10 minutes. On the free tier, Google may use what you send (including screenshots) to improve its products, so share only your game window.',
  },
};

export const DEFAULT_PROVIDER_ID: ProviderId = 'gemini';

export const PROVIDER_ORDER: ProviderId[] = [
  'gemini',
  'qwen',
  'kimi',
  'nemotron',
  'ollama',
  'openrouter',
  'custom',
];
