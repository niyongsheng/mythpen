import { attachmentKind, type ModelContentPart, toModelContent } from '@/lib/chatAttachments'
import type { AiTokenSavingLevel, ChatAttachment, ChatMessage } from '@/types'

export const AI_TOKEN_SAVING_LEVELS: AiTokenSavingLevel[] = ['off', 'light', 'balanced', 'aggressive']

interface HistoryProfile {
  /** Most recent messages kept in the history sent to the model. */
  maxMessages: number
  /** Character budget for the kept history (newest messages win). */
  maxChars: number
  /** How many of the newest attachment-bearing messages keep their files. */
  keptAttachmentMessages: number
  /** Per-message character cap for historical messages. */
  maxMessageChars: number
}

const PROFILES: Record<AiTokenSavingLevel, HistoryProfile> = {
  off: { maxMessages: Infinity, maxChars: Infinity, keptAttachmentMessages: Infinity, maxMessageChars: Infinity },
  light: { maxMessages: 24, maxChars: 12000, keptAttachmentMessages: 2, maxMessageChars: Infinity },
  balanced: { maxMessages: 12, maxChars: 6000, keptAttachmentMessages: 1, maxMessageChars: 2000 },
  aggressive: { maxMessages: 6, maxChars: 3000, keptAttachmentMessages: 1, maxMessageChars: 800 },
}

export function isAiTokenSavingLevel(value: unknown): value is AiTokenSavingLevel {
  return typeof value === 'string' && (AI_TOKEN_SAVING_LEVELS as string[]).includes(value)
}

/** Rough character-equivalent cost of an attachment (images cost ~1.5k tokens). */
function attachmentChars(attachment: ChatAttachment): number {
  return attachmentKind(attachment) === 'image' ? 1500 : Math.floor(attachment.data.length * 0.75)
}

function messageChars(msg: ChatMessage): number {
  let size = (msg.content || '').length
  for (const attachment of msg.attachments || []) size += attachmentChars(attachment)
  return size
}

function attachmentPlaceholder(attachments?: ChatAttachment[]): string {
  if (!attachments?.length) return '…'
  return attachments
    .map((att) => (attachmentKind(att) === 'image' ? `[图片：${att.name}]` : `[文件：${att.name}]`))
    .join(' ')
}

/**
 * Build the model-facing chat history, applying the configured token-saving
 * level. At `off` the complete history is sent unchanged; higher levels keep
 * only the most recent messages, drop attachments on older messages and cap
 * long historical messages.
 */
export function buildChatHistory(
  messages: ChatMessage[],
  level: AiTokenSavingLevel,
): { role: string; content: string | ModelContentPart[] }[] {
  const profile = PROFILES[level] || PROFILES.off

  if (profile.maxMessages === Infinity) {
    return messages.map((msg) => ({
      role: msg.role === 'ai' ? 'assistant' : msg.role,
      content: toModelContent(msg.content, msg.attachments),
    }))
  }

  const selected: ChatMessage[] = []
  let totalChars = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    if (selected.length >= profile.maxMessages) break
    const msg = messages[i]
    const size = messageChars(msg)
    // Always keep the newest message so the model sees the immediate context.
    if (selected.length > 0 && totalChars + size > profile.maxChars) break
    selected.push(msg)
    totalChars += size
  }
  selected.reverse()

  const keepAttachmentIds = new Set<string>()
  let remainingAttachmentMessages = profile.keptAttachmentMessages
  for (let i = selected.length - 1; i >= 0 && remainingAttachmentMessages > 0; i--) {
    if (selected[i].attachments?.length) {
      keepAttachmentIds.add(selected[i].id)
      remainingAttachmentMessages -= 1
    }
  }

  return selected.map((msg) => {
    const rawText = msg.content || ''
    const text =
      profile.maxMessageChars !== Infinity && rawText.length > profile.maxMessageChars
        ? `${rawText.slice(0, profile.maxMessageChars)}…（已截断）`
        : rawText
    const attachments = keepAttachmentIds.has(msg.id) ? msg.attachments : undefined
    let content = toModelContent(text, attachments)
    if (typeof content === 'string' && !content.trim()) {
      // The message was attachment-only and its files were dropped to save tokens.
      content = attachmentPlaceholder(msg.attachments)
    }
    return { role: msg.role === 'ai' ? 'assistant' : msg.role, content }
  })
}
