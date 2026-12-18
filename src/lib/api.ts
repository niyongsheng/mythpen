// API client for Mythpen backend
// Dev: /api is proxied by Vite to localhost:3001
// Tauri production: sidecar server runs on 127.0.0.1:3001

import { t } from '@/i18n'
import type { ChapterVersion, ProjectBackup } from '@/types'
import {
  toChapter,
  toChapterVersion,
  toCharacter,
  toClue,
  toForeshadow,
  toMemory,
  toPayoffPoint,
  toRelation,
  toScienceEntry,
  toStats,
} from './dto'
import { isTauri } from './runtime'

const API_BASE = isTauri ? 'http://127.0.0.1:3001/api' : '/api'

// Normalize double slashes (e.g. /api//stats → /api/stats) that happen
// when a project name is empty. Skip the protocol colon so http:// stays.
export const apiUrl = (path: string) => `${API_BASE}${path}`.replace(/([^:]\/)\/+/g, '$1')

function requestConfig(options: any = {}) {
  const config: any = {
    headers: { 'Content-Type': 'application/json', ...options.headers },
    ...options,
  }
  if (config.body && typeof config.body === 'object') {
    config.body = JSON.stringify(config.body)
  }
  return config
}

async function request(path: string, options: any = {}) {
  const res = await fetch(apiUrl(path), requestConfig(options))
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: { message: res.statusText } }))
    const error = new Error(err.error?.message || err.message || `HTTP ${res.status}`)
    // Preserve the server error code so callers can map feature-gated errors.
    ;(error as any).code = err.error?.code
    ;(error as any).status = res.status
    throw error
  }
  return res.json()
}

// ─── Projects ───

export interface ImportSseHandlers {
  onStage?: (payload: any) => void
  onProgress?: (payload: any) => void
  onWarning?: (payload: any) => void
  onDone?: (payload: any) => void
  onError?: (error: Error) => void
}

export const projectsApi = {
  list: () => request('/projects'),
  get: (name: string) => request(`/projects/${encodeURIComponent(name)}`),
  create: (data: any) => request('/projects', { method: 'POST', body: data }),
  importWithAI: (data: any, handlers: ImportSseHandlers = {}, signal?: AbortSignal): Promise<any> =>
    new Promise((resolve, reject) => {
      let finished = false
      fetch(apiUrl('/projects/import-ai'), requestConfig({ method: 'POST', body: data, signal }))
        .then(async (response) => {
          if (!response.ok) {
            const payload = await response.json().catch(() => ({}))
            const error = new Error(payload.error?.message || `HTTP ${response.status}`)
            ;(error as any).code = payload.error?.code
            handlers.onError?.(error)
            reject(error)
            return
          }
          await readSSEStream(response, {
            stage: (payload) => handlers.onStage?.(payload),
            progress: (payload) => handlers.onProgress?.(payload),
            warning: (payload) => handlers.onWarning?.(payload),
            done: (payload) => {
              finished = true
              handlers.onDone?.(payload)
              resolve(payload)
            },
            error: (payload) => {
              finished = true
              const error = new Error(payload?.message || t('project.import.importFailed'))
              ;(error as any).code = payload?.code
              handlers.onError?.(error)
              reject(error)
            },
          })
          if (!finished) {
            const error = new Error(t('project.import.connectionInterrupted'))
            ;(error as any).code = 'IMPORT_STREAM_CLOSED'
            handlers.onError?.(error)
            reject(error)
          }
        })
        .catch((error) => {
          // A user-initiated cancel is not an AI failure.
          if (error?.name === 'AbortError') {
            reject(error)
            return
          }
          handlers.onError?.(error)
          reject(error)
        })
    }),
  rename: (name: string, newName: string) =>
    request(`/projects/${encodeURIComponent(name)}`, { method: 'PUT', body: { name: newName } }),
  delete: (name: string) => request(`/projects/${encodeURIComponent(name)}`, { method: 'DELETE' }),
  getMeta: (name: string) => request(`/${encodeURIComponent(name)}/meta`),
  updateAuthorNotes: (name: string, authorNotes: string) =>
    request(`/${encodeURIComponent(name)}/author-notes`, { method: 'PUT', body: { authorNotes } }),
  getPhase: (name: string) => request(`/${encodeURIComponent(name)}/workflow/phase`),
  setPhase: (name: string, phase: string) =>
    request(`/${encodeURIComponent(name)}/workflow/phase`, { method: 'PUT', body: { phase } }),
  uploadCover: (name: string, data: string, mime: string) =>
    request(`/${encodeURIComponent(name)}/cover`, { method: 'POST', body: { data, mime } }),
  deleteCover: (name: string) => request(`/${encodeURIComponent(name)}/cover`, { method: 'DELETE' }),
  getCoverUrl: (name: string) => apiUrl(`/${encodeURIComponent(name)}/cover`),
}

// ─── Chapters ───

export const chaptersApi = {
  list: async (project: string, slim = false) =>
    ((await request(`/${encodeURIComponent(project)}/chapters${slim ? '?slim=1' : ''}`)) as any[]).map(toChapter),
  get: async (project: string, num: number, volumeId?: number, previewChars?: number) => {
    const params = new URLSearchParams()
    if (volumeId) params.set('volume_id', String(volumeId))
    if (previewChars) params.set('preview', String(previewChars))
    const query = params.toString()
    return toChapter(await request(`/${encodeURIComponent(project)}/chapters/${num}${query ? `?${query}` : ''}`))
  },
  update: async (project: string, num: number, data: any) =>
    toChapter(await request(`/${encodeURIComponent(project)}/chapters/${num}`, { method: 'PUT', body: data })),
  create: (project: string, data: any) =>
    request(`/${encodeURIComponent(project)}/chapters`, { method: 'POST', body: data }),
  remove: (project: string, num: number) =>
    request(`/${encodeURIComponent(project)}/chapters/${num}`, { method: 'DELETE' }),
}

export const chapterVersionsApi = {
  list: async (project: string, num: number): Promise<ChapterVersion[]> =>
    ((await request(`/${encodeURIComponent(project)}/chapters/${num}/versions`)) as any[]).map(toChapterVersion),
  create: async (project: string, num: number): Promise<ChapterVersion> =>
    toChapterVersion(
      await request(`/${encodeURIComponent(project)}/chapters/${num}/versions`, { method: 'POST', body: {} }),
    ),
  get: async (project: string, id: string): Promise<ChapterVersion> =>
    toChapterVersion(await request(`/${encodeURIComponent(project)}/chapter-versions/${encodeURIComponent(id)}`)),
  restore: (project: string, id: string) =>
    request(`/${encodeURIComponent(project)}/chapter-versions/${encodeURIComponent(id)}/restore`, {
      method: 'POST',
      body: {},
    }),
}

// ─── Volumes ───

export const volumesApi = {
  list: (project: string, slim = false) => request(`/${encodeURIComponent(project)}/volumes${slim ? '?slim=1' : ''}`),
  update: (project: string, id: number, data: { title?: string; summary?: string }) =>
    request(`/${encodeURIComponent(project)}/volumes/${id}`, { method: 'PUT', body: data }),
}

// ─── Characters ───

export const charactersApi = {
  list: async (project: string) =>
    ((await request(`/${encodeURIComponent(project)}/characters`)) as any[]).map(toCharacter),
  create: (project: string, data: any) =>
    request(`/${encodeURIComponent(project)}/characters`, { method: 'POST', body: data }),
  update: (project: string, id: string, data: any) =>
    request(`/${encodeURIComponent(project)}/characters/${encodeURIComponent(id)}`, { method: 'PUT', body: data }),
  remove: (project: string, id: string) =>
    request(`/${encodeURIComponent(project)}/characters/${encodeURIComponent(id)}`, { method: 'DELETE' }),
}

// ─── World ───

export const worldApi = {
  list: (project: string) => request(`/${encodeURIComponent(project)}/world`),
  create: (project: string, data: any) =>
    request(`/${encodeURIComponent(project)}/world`, { method: 'POST', body: data }),
  update: (project: string, id: string, data: any) =>
    request(`/${encodeURIComponent(project)}/world/${encodeURIComponent(id)}`, { method: 'PUT', body: data }),
  remove: (project: string, id: string) =>
    request(`/${encodeURIComponent(project)}/world/${encodeURIComponent(id)}`, { method: 'DELETE' }),
}

// ─── Science ───

export const scienceApi = {
  list: async (project: string) =>
    ((await request(`/${encodeURIComponent(project)}/science`)) as any[]).map(toScienceEntry),
  create: (project: string, data: any) =>
    request(`/${encodeURIComponent(project)}/science`, { method: 'POST', body: data }),
  update: (project: string, id: string, data: any) =>
    request(`/${encodeURIComponent(project)}/science/${encodeURIComponent(id)}`, { method: 'PUT', body: data }),
  remove: (project: string, id: string) =>
    request(`/${encodeURIComponent(project)}/science/${encodeURIComponent(id)}`, { method: 'DELETE' }),
}

// ─── Clue Board (线索板) ───

export const cluesApi = {
  list: async (project: string, status?: string) => {
    const qs = status ? `?status=${encodeURIComponent(status)}` : ''
    return ((await request(`/${encodeURIComponent(project)}/clues${qs}`)) as any[]).map(toClue)
  },
  create: (project: string, data: any) =>
    request(`/${encodeURIComponent(project)}/clues`, { method: 'POST', body: data }),
  update: (project: string, id: string, data: any) =>
    request(`/${encodeURIComponent(project)}/clues/${encodeURIComponent(id)}`, { method: 'PUT', body: data }),
  remove: (project: string, id: string) =>
    request(`/${encodeURIComponent(project)}/clues/${encodeURIComponent(id)}`, { method: 'DELETE' }),
}

// ─── Foreshadows ───

export const foreshadowsApi = {
  list: async (project: string, status?: string) => {
    const qs = status ? `?status=${encodeURIComponent(status)}` : ''
    return ((await request(`/${encodeURIComponent(project)}/foreshadows${qs}`)) as any[]).map(toForeshadow)
  },
  create: (project: string, data: any) =>
    request(`/${encodeURIComponent(project)}/foreshadows`, { method: 'POST', body: data }),
  update: (project: string, id: string, data: any) =>
    request(`/${encodeURIComponent(project)}/foreshadows/${encodeURIComponent(id)}`, { method: 'PUT', body: data }),
  remove: (project: string, id: string) =>
    request(`/${encodeURIComponent(project)}/foreshadows/${encodeURIComponent(id)}`, { method: 'DELETE' }),
}

// ─── Payoffs (爽点) ───

export const payoffsApi = {
  list: async (project: string, status?: string) => {
    const qs = status ? `?status=${encodeURIComponent(status)}` : ''
    return ((await request(`/${encodeURIComponent(project)}/payoffs${qs}`)) as any[]).map(toPayoffPoint)
  },
  create: (project: string, data: any) =>
    request(`/${encodeURIComponent(project)}/payoffs`, { method: 'POST', body: data }),
  update: (project: string, id: string, data: any) =>
    request(`/${encodeURIComponent(project)}/payoffs/${encodeURIComponent(id)}`, { method: 'PUT', body: data }),
  remove: (project: string, id: string) =>
    request(`/${encodeURIComponent(project)}/payoffs/${encodeURIComponent(id)}`, { method: 'DELETE' }),
}

// ─── Relations ───

export const backupsApi = {
  list: (project: string) =>
    request(`/${encodeURIComponent(project)}/backups`) as Promise<{
      trigger: 'auto' | 'manual'
      backups: ProjectBackup[]
    }>,
  create: (project: string) =>
    request(`/${encodeURIComponent(project)}/backups`, { method: 'POST', body: {} }) as Promise<{
      skipped: boolean
      backup: ProjectBackup
    }>,
  restore: (project: string, id: string) =>
    request(`/${encodeURIComponent(project)}/backups/${encodeURIComponent(id)}/restore`, {
      method: 'POST',
      body: {},
    }),
  remove: (project: string, id: string) =>
    request(`/${encodeURIComponent(project)}/backups/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  downloadUrl: (project: string, id: string) =>
    apiUrl(`/${encodeURIComponent(project)}/backups/${encodeURIComponent(id)}/download`),
}

export const relationsApi = {
  list: async (project: string) =>
    ((await request(`/${encodeURIComponent(project)}/relations`)) as any[]).map(toRelation),
  create: (project: string, data: any) =>
    request(`/${encodeURIComponent(project)}/relations`, { method: 'POST', body: data }),
  update: (project: string, id: string, data: any) =>
    request(`/${encodeURIComponent(project)}/relations/${encodeURIComponent(id)}`, { method: 'PUT', body: data }),
  remove: (project: string, id: string) =>
    request(`/${encodeURIComponent(project)}/relations/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  getLayout: (project: string) =>
    request(`/${encodeURIComponent(project)}/relations/layout`) as Promise<{
      positions: Record<string, { x: number; y: number }>
    }>,
  saveLayout: (project: string, positions: Record<string, { x: number; y: number }>) =>
    request(`/${encodeURIComponent(project)}/relations/layout`, { method: 'PUT', body: { positions } }),
}

// ─── Memories ───

export const memoriesApi = {
  list: async (project: string) => ((await request(`/${encodeURIComponent(project)}/memories`)) as any[]).map(toMemory),
  create: (project: string, data: any) =>
    request(`/${encodeURIComponent(project)}/memories`, { method: 'POST', body: data }),
  update: (project: string, id: string, data: any) =>
    request(`/${encodeURIComponent(project)}/memories/${encodeURIComponent(id)}`, { method: 'PUT', body: data }),
  remove: (project: string, id: string) =>
    request(`/${encodeURIComponent(project)}/memories/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  search: async (project: string, query: string) =>
    (
      (await request(`/${encodeURIComponent(project)}/memories/search`, { method: 'POST', body: { query } })) as any[]
    ).map(toMemory),
}

// ─── Timeline ───

export const timelineApi = {
  list: (project: string) => request(`/${encodeURIComponent(project)}/timeline`),
  create: (project: string, data: any) =>
    request(`/${encodeURIComponent(project)}/timeline`, { method: 'POST', body: data }),
  update: (project: string, id: string, data: any) =>
    request(`/${encodeURIComponent(project)}/timeline/${encodeURIComponent(id)}`, { method: 'PUT', body: data }),
  remove: (project: string, id: string) =>
    request(`/${encodeURIComponent(project)}/timeline/${encodeURIComponent(id)}`, { method: 'DELETE' }),
}

// ─── Stats ───

export const statsApi = {
  get: async (project: string) => toStats(await request(`/${encodeURIComponent(project)}/stats`)),
  updateTargetWords: (project: string, targetWords: number) =>
    request(`/${encodeURIComponent(project)}/target-words`, { method: 'PUT', body: { targetWords } }),
  resetTargetWords: (project: string) => request(`/${encodeURIComponent(project)}/target-words`, { method: 'DELETE' }),
}

// ─── Settings ───

export const settingsApi = {
  get: () => request('/settings'),
  update: (key: string, value: string) => request('/settings', { method: 'PUT', body: { key, value } }),
}

// ─── Chat / AI (always uses HTTP) ───

function aiRequest(path: string, options: any = {}) {
  return fetch(apiUrl(path), requestConfig(options))
}

// Shared SSE stream reader — handles buffering, line splitting, event dispatch
async function readSSEStream(response: Response, handlers: Record<string, (payload: any) => void>): Promise<void> {
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let currentEvent = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() || ''
    for (const line of lines) {
      if (line.startsWith('event: ')) {
        currentEvent = line.slice(7).trim()
        continue
      }
      if (!line.startsWith('data: ')) continue
      const payload = line.slice(6).trim()
      if (payload === '[DONE]') continue
      try {
        const handler = handlers[currentEvent]
        if (handler) handler(JSON.parse(payload))
      } catch {
        /* ignore parse errors */
      }
    }
  }
}

// Server errors arrive as `{ error: { code, message } }`; turn them into an
// Error whose message the caller can show verbatim (e.g. missing API key).
async function aiErrorFromResponse(response: Response): Promise<Error> {
  const body = await response.json().catch(() => null)
  const message = typeof body?.error === 'string' ? body.error : body?.error?.message || `HTTP ${response.status}`
  const error = new Error(message)
  ;(error as any).code = body?.error?.code
  ;(error as any).status = response.status
  return error
}

export const aiApi = {
  chat: async (messages: any[], project: string) => {
    const response = await aiRequest('/ai/chat', { method: 'POST', body: { messages, project } })
    if (!response.ok) throw await aiErrorFromResponse(response)
    return response.json()
  },

  chatStream: (
    messages: any[],
    project: string,
    onChunk: (t: string) => void,
    onEnd: (data?: any) => void,
    onError: (e: any) => void,
    mode = 'writing',
    onToolCall?: (tc: any) => void,
    onToolResult?: (tr: any) => void,
    onThinking?: (text: string) => void,
    onThinkingReset?: (keep: number) => void,
  ) => {
    const controller = new AbortController()
    aiRequest('/ai/chat/stream', {
      method: 'POST',
      body: { messages, project, mode },
      signal: controller.signal,
    })
      .then(async (response) => {
        // A pre-stream rejection (missing API key, bad params) is JSON, not
        // SSE — surface it instead of silently ending the run.
        if (!response.ok) {
          const error = await aiErrorFromResponse(response)
          onError({ error: error.message })
          return
        }
        let gotError = false
        let endData: any
        await readSSEStream(response, {
          content_chunk: (data) => onChunk(data.text || ''),
          tool_call: (data) => onToolCall?.(data),
          tool_result: (data) => onToolResult?.(data),
          thinking_chunk: (data) => onThinking?.(data.text || ''),
          // A retried round must drop only that round's reasoning; `keep` is
          // the length of the text produced by earlier rounds.
          thinking_reset: (data) => onThinkingReset?.(Number(data?.keep) || 0),
          task_end: (data) => {
            endData = data
          },
          error: (data) => {
            gotError = true
            onError(data)
          },
          task_error: (data) => {
            gotError = true
            onError(data)
          },
        })
        if (!gotError) onEnd(endData)
      })
      .catch((e) => {
        // A user-initiated stop aborts the fetch; that is not an AI failure.
        // WebKit reports an aborted stream read as `TypeError: network error`
        // rather than AbortError, so check the controller as well.
        if (controller.signal.aborted || e?.name === 'AbortError') return
        onError(e)
      })
    return controller
  },

  continueWriting: (
    chapterNum: number,
    context: string,
    project: string,
    onChunk: (t: string) => void,
    onEnd: (data?: any) => void,
    onError: (e: any) => void,
    mode: 'continue' | 'polish' = 'continue',
  ) => {
    const controller = new AbortController()
    let finished = false
    aiRequest('/ai/continue', {
      method: 'POST',
      body: { chapterNum, context, project, mode },
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) {
          const error = await aiErrorFromResponse(response)
          finished = true
          onError({ error: error.message })
          return
        }
        await readSSEStream(response, {
          content_chunk: (data) => onChunk(data.text || ''),
          task_end: (data) => {
            finished = true
            onEnd(data)
          },
          error: (data) => {
            finished = true
            onError(data)
          },
          task_error: (data) => {
            finished = true
            onError(data)
          },
        })
        if (!finished) onEnd()
      })
      .catch((e) => {
        // Stopping a run aborts the request; see chatStream for why the
        // controller has to be checked in addition to AbortError.
        if (controller.signal.aborted || e?.name === 'AbortError') return
        onError(e)
      })
    return controller
  },
}

// ─── Chat sessions ───

export const chatApi = {
  listSessions: (project: string) => request(`/${encodeURIComponent(project)}/chat/sessions`),
  createSession: (project: string, title?: string) =>
    request(`/${encodeURIComponent(project)}/chat/sessions`, { method: 'POST', body: { title } }),
  deleteSession: (project: string, sessionId: string) =>
    request(`/${encodeURIComponent(project)}/chat/sessions/${sessionId}`, { method: 'DELETE' }),
  updateSession: (project: string, sessionId: string, title: string) =>
    request(`/${encodeURIComponent(project)}/chat/sessions/${sessionId}`, { method: 'PUT', body: { title } }),
  list: (project: string, sessionId?: string) => {
    const qs = sessionId ? `?session_id=${encodeURIComponent(sessionId)}` : ''
    return request(`/${encodeURIComponent(project)}/chat/messages${qs}`)
  },
  save: (project: string, data: any) =>
    request(`/${encodeURIComponent(project)}/chat/messages`, { method: 'POST', body: data }),
}

// ─── AI Response JSON extraction utilities ───
// Common pattern across pages: extract JSON array/object from AI chat response text
export function extractAIJsonArray(text: string | null | undefined): any[] | null {
  if (!text) return null
  const m = text.match(/\[[\s\S]*\]/)
  return m ? tryParseJSON(m[0]) : null
}

export function extractAIJsonObject(text: string | null | undefined): Record<string, any> | null {
  if (!text) return null
  const m = text.match(/\{[\s\S]*\}/)
  return m ? tryParseJSON(m[0]) : null
}

function tryParseJSON(s: string): any | null {
  try {
    return JSON.parse(s)
  } catch {
    return null
  }
}

export function getAIResponseText(res: any): string {
  return res?.choices?.[0]?.message?.content?.trim() || ''
}

export function getCoverUrl(name: string): string {
  return `${API_BASE}/${encodeURIComponent(name)}/cover`
}
