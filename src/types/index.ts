// ─── Chapters ───
export interface Chapter {
  id: number
  volumeId: number
  num: number
  title: string
  outline: string
  content: string
  summary: string
  wordCount: number
  status: 'pending' | 'writing' | 'review' | 'accepted'
  cognitiveFrame: string
  emotionalAnchor: string
  worldTexture: string
  concreteMystery: string
  interpersonalTension: string
  genreBeat: string
  createdAt: string
  updatedAt: string
}

export interface Volume {
  id: number
  sortOrder: number
  title: string
  summary: string
  chapters: Chapter[]
}

// ─── Characters ───
export interface Character {
  id: string
  name: string
  age: string
  gender: string
  species: string
  appearance: string
  personality: string
  background: string
  motivation: string
  arc: string
  extMarkers: string
  avatar: string
  notes: string
  chapterCount?: number
  role?: 'major' | 'minor' | 'extra'
}

// ─── World ───
export interface WorldEntry {
  id: string
  category: string
  name: string
  description: string
  tags: string
}

// ─── Science ───
export interface ScienceEntry {
  id: string
  label: 'known' | 'extrapolation' | 'hypothesis'
  category?: string
  sortOrder?: number
  name: string
  description: string
  references: string
}

// ─── Clue Board (线索板) ───
export type ClueKind = 'clue' | 'red-herring' | 'deduction' | 'question'

export interface Clue {
  id: string
  title: string
  description: string
  kind: ClueKind
  relatedChapterId?: number
  relatedChapterNum?: number
  resolved: boolean
  resolvedAt?: string
  createdAt?: string
}

// ─── Foreshadow ───
export interface Foreshadow {
  id: string
  title: string
  description: string
  status: 'planted' | 'progressing' | 'resolved' | 'abandoned'
  plantedChapterId?: number
  expectedResolveChapter: number
  resolvedChapterId?: number
  priority: 'low' | 'normal' | 'high'
}

// ─── Payoff Point (爽点) ───
export type PayoffType = 'face-slap' | 'flex' | 'comeback' | 'reveal' | 'reward' | 'revenge' | 'breakthrough' | 'other'

export type PayoffStatus = 'planned' | 'building' | 'released' | 'abandoned'

export interface PayoffPoint {
  id: string
  title: string
  type: PayoffType
  description: string
  status: PayoffStatus
  intensity: number
  setupChapter: number
  payoffChapter: number
}

// ─── Memory ───
export interface Memory {
  id: string
  category: 'character' | 'location' | 'item' | 'event' | 'promise' | 'other'
  content: string
  sourceChapterId?: number
  similarity?: number
}

// ─── Character Relation ───
export interface CharacterRelation {
  id: string
  characterAId: string
  characterBId: string
  relationType: string
  description: string
  intensity: number
  startedAt: string
  endedAt: string
  layoutX?: number
  layoutY?: number
}

// ─── Timeline ───
export interface TimelineEvent {
  id: string
  year: string
  title: string
  description: string
  importance: number
}

// ─── Workflow ───
export type WorkflowPhase = 'idea' | 'setting' | 'outline' | 'writing' | 'review' | 'consistency' | 'export'

// ─── Agent ───
export interface AgentTask {
  taskName: string
  chapterNum?: number
  status: 'idle' | 'running' | 'completed' | 'error' | 'cancelled'
  progress?: number
  inputTokens?: number
  outputTokens?: number
}

export interface ChatMessage {
  id: string
  role: 'user' | 'ai' | 'system'
  content: string
  toolCalls?: { id: string; name: string; arguments: any; status?: string; result?: any }[]
  /** Model thinking content, persisted for AI messages only. */
  reasoning?: string
}

// ─── Language ───
/** Languages supported by the system, for both the interface and project writing. */
export type LanguageCode = 'zh' | 'zh-TW' | 'en' | 'ja' | 'ko' | 'fr' | 'es' | 'ru' | 'de' | 'it' | 'pt'
export type UiLanguage = LanguageCode | 'system'
export type WritingLanguage = LanguageCode

// ─── Settings ───

/** Completion cue played after an AI reply finishes. */
export type SoundEffect = 'off' | 'chime' | 'soft' | 'piano' | 'wood' | 'pulse'

export interface AppSettings {
  apiKey: string
  apiKeyDeepseek: string
  apiKeyAnthropic: string
  apiKeyOpenai: string
  apiBaseUrl: string
  apiModel: string
  apiType: 'openai' | 'claude'
  uiLanguage: UiLanguage
  theme: 'dark' | 'light' | 'eyecare'
  editorFontSize: number
  editorFontFamily: string
  /** Font size of AI conversation content, in px. */
  aiFontSize: number
  /** How the AI panel takes space: float over the page or dock beside it. */
  aiChatStyle: 'float' | 'dock'
  autoSaveInterval: number
  soundEffect: SoundEffect
  backupEnabled: boolean
  anonymousStats: boolean
  accentColor: string
  maxOutputTokens: number
  httpTimeout: number
}

// ─── Statistics ───
export interface ProjectStats {
  totalWords: number
  chapterCount: number
  acceptedCount: number
  characterCount: number
  relationCount?: number
  foreshadowCount: number
  resolvedForeshadow: number
  overdueForeshadow: number
  worldCount: number
  sciCount: number
  memoryCount?: number
  timelineCount?: number
  volumeCount?: number
  volumes?: { id: number; title: string; sortOrder: number; chapterCount: number; wordCount: number }[]
  clueUnresolved?: number
  clueResolved?: number
  genres?: string[]
  styles?: string[]
  tokenInput: number
  tokenOutput: number
  chapters: { id: number; num: number; title: string; wordCount: number; status: string }[]
  dailyWords: number[]
  targetWords: number
}
