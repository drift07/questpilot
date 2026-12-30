export type ProviderId =
  | 'qwen'
  | 'kimi'
  | 'nemotron'
  | 'ollama'
  | 'openrouter'
  | 'custom'
  | 'gemini';

export type CpuProfile = 'eco' | 'balanced' | 'manual_only';

export interface ProviderPreset {
  id: ProviderId;
  name: string;
  shortName: string;
  baseUrl: string;
  defaultVisionModel: string;
  /** Answers while the default model is overloaded or out of free requests. */
  fallbackModel?: string;
  suggestedModels: string[];
  requiresApiKey: boolean;
  keyEnvVars: string[];
  keyHelpUrl: string;
  keyHelpLabel: string;
  notes: string;
}

export interface ProviderConfig {
  providerId: ProviderId;
  baseUrl: string;
  model: string;
  apiKey: string;
}

export type MilestoneCategory =
  | 'main_quest'
  | 'side_quest'
  | 'collectible'
  | 'missable'
  | 'achievement'
  | 'secret';

export type ObjectiveStatus = 'pending' | 'in_progress' | 'completed' | 'missed';

export interface WalkthroughMilestone {
  id: string;
  timestamp_sec: number;
  timestamp_label: string;
  title: string;
  category: MilestoneCategory;
  is_missable: boolean;
  point_of_no_return_warning?: string;
  location: string;
  visual_cues: string;
  action_steps: string;
  status: ObjectiveStatus;
  completed_note?: string;
}

export interface WalkthroughRoadmap {
  id: string;
  game_title: string;
  region_or_chapter: string;
  overview: string;
  completion_tips: string[];
  source_type: 'youtube' | 'local_video' | 'notes' | 'preset';
  source_url?: string;
  source_filename?: string;
  milestones: WalkthroughMilestone[];
  analyzed_at: string;
}

export interface HudAlert {
  id: string;
  milestoneId?: string;
  urgency: 'info' | 'tactical' | 'critical_missable';
  title: string;
  message: string;
  timestampSec?: number;
  createdAt: number;
}

export interface TranscriptEntry {
  id: string;
  source: 'user' | 'model' | 'system';
  text: string;
  isFinal: boolean;
  updatedAt: number;
}
