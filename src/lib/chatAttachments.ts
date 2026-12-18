import type { ChatAttachment } from '@/types'

export const MAX_CHAT_ATTACHMENTS = 4
export const MAX_CHAT_IMAGE_MB = 5
export const MAX_TEXT_ATTACHMENT_KB = 200

const MAX_IMAGE_BYTES = MAX_CHAT_IMAGE_MB * 1024 * 1024
const MAX_TEXT_BYTES = MAX_TEXT_ATTACHMENT_KB * 1024
// Vision models downscale larger inputs anyway; keeping images at or below this
// edge cuts upload size and token cost without hurting screenshot legibility.
const MAX_IMAGE_EDGE = 1568
const SUPPORTED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const TEXT_FILE_MIME_TYPES: Record<string, string> = {
  txt: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  json: 'application/json',
}

export type AttachmentErrorCode = 'unsupported' | 'too_large' | 'unreadable'
export type AttachmentKind = 'image' | 'text'

export class AttachmentError extends Error {
  code: AttachmentErrorCode
  /** File name shown in the error message. */
  name: string
  kind: AttachmentKind

  constructor(code: AttachmentErrorCode, name: string, kind: AttachmentKind) {
    super(`${code}: ${name}`)
    this.code = code
    this.name = name
    this.kind = kind
  }
}

export function attachmentKind(attachment: ChatAttachment): AttachmentKind {
  return attachment.mime.startsWith('image/') ? 'image' : 'text'
}

export function attachmentDataUrl(attachment: ChatAttachment): string {
  return `data:${attachment.mime};base64,${attachment.data}`
}

function base64Bytes(data: string): Uint8Array {
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/** Decode text bytes as UTF-8, falling back to GB18030 for legacy Chinese .txt files. */
function decodeTextBytes(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    try {
      return new TextDecoder('gb18030').decode(bytes)
    } catch {
      return new TextDecoder('utf-8').decode(bytes)
    }
  }
}

export function decodeAttachmentText(attachment: ChatAttachment): string {
  return decodeTextBytes(base64Bytes(attachment.data))
}

export type ModelContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }

/**
 * Build the message `content` sent to the server: plain text when there are
 * no attachments, otherwise the OpenAI-compatible multimodal part list. Text
 * files become labelled text parts; images become `image_url` parts, which the
 * server adapter converts to Claude's format when needed.
 */
export function toModelContent(text: string, attachments?: ChatAttachment[]): string | ModelContentPart[] {
  if (!attachments || attachments.length === 0) return text

  const textParts: string[] = []
  if (text.trim()) textParts.push(text)
  const images: ChatAttachment[] = []
  for (const attachment of attachments) {
    if (attachmentKind(attachment) === 'text') {
      textParts.push(`[${attachment.name}]\n${decodeAttachmentText(attachment)}`)
    } else {
      images.push(attachment)
    }
  }

  // Keep a plain string when there are no images: some OpenAI-compatible
  // providers reject content arrays for text-only requests.
  if (images.length === 0) return textParts.join('\n\n')

  const parts: ModelContentPart[] = textParts.map((part) => ({ type: 'text', text: part }))
  for (const attachment of images) {
    parts.push({ type: 'image_url', image_url: { url: attachmentDataUrl(attachment) } })
  }
  return parts
}

function readBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result || '')
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.onerror = () => reject(new Error('read failed'))
    reader.readAsDataURL(blob)
  })
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x4000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

function loadImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('decode failed'))
    }
    img.src = url
  })
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('encode failed'))), mime, quality)
  })
}

function drawScaled(img: HTMLImageElement, scale: number, mime: string): Promise<Blob> {
  const width = Math.max(1, Math.round(img.naturalWidth * scale))
  const height = Math.max(1, Math.round(img.naturalHeight * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('canvas unavailable')
  // JPEG has no alpha channel; fill white so transparent pixels do not go black.
  if (mime === 'image/jpeg') {
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, width, height)
  }
  ctx.drawImage(img, 0, 0, width, height)
  return canvasToBlob(canvas, mime, 0.88)
}

function extensionFor(mime: string): string {
  return mime === 'image/jpeg' ? 'jpg' : mime.split('/')[1] || 'png'
}

function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : ''
}

/**
 * Turn a pasted clipboard image into a chat attachment, downscaling or
 * re-encoding it when it exceeds the size limits.
 */
export async function prepareChatImage(file: File): Promise<ChatAttachment> {
  const name = file.name?.trim() || `pasted-image.${extensionFor(file.type)}`
  if (!SUPPORTED_MIME_TYPES.has(file.type)) {
    throw new AttachmentError('unsupported', name, 'image')
  }
  if (file.size > MAX_IMAGE_BYTES * 4) {
    throw new AttachmentError('too_large', name, 'image')
  }

  try {
    const img = await loadImage(file)
    const longestEdge = Math.max(img.naturalWidth, img.naturalHeight)
    const scale = Math.min(1, MAX_IMAGE_EDGE / longestEdge)

    // Keep the original bytes when it already fits — no needless re-encoding.
    if (scale === 1 && file.size <= MAX_IMAGE_BYTES) {
      return { name, mime: file.type, data: await readBase64(file) }
    }

    let outputMime = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png'
    let currentScale = scale
    let blob: Blob | null = null
    for (let attempt = 0; attempt < 5; attempt++) {
      blob = await drawScaled(img, currentScale, outputMime)
      if (blob.size <= MAX_IMAGE_BYTES) break
      if (outputMime === 'image/png') {
        outputMime = 'image/jpeg'
      } else {
        currentScale *= 0.75
      }
      blob = null
    }
    if (!blob) throw new AttachmentError('too_large', name, 'image')
    return { name, mime: outputMime, data: await readBase64(blob) }
  } catch (err) {
    if (err instanceof AttachmentError) throw err
    throw new AttachmentError('unreadable', name, 'image')
  }
}

/**
 * Turn a .txt / .md / .json file into a text attachment. The bytes are kept
 * as-is; they are decoded as UTF-8 (or GB18030) when sent to the model.
 */
export async function prepareChatTextFile(file: File): Promise<ChatAttachment> {
  const name = file.name?.trim() || 'attachment.txt'
  const mime = TEXT_FILE_MIME_TYPES[fileExtension(name)]
  if (!mime) {
    throw new AttachmentError('unsupported', name, 'text')
  }
  if (file.size > MAX_TEXT_BYTES) {
    throw new AttachmentError('too_large', name, 'text')
  }
  try {
    const bytes = new Uint8Array(await file.arrayBuffer())
    // Reject binary masquerading as text (e.g. a renamed image).
    if (bytes.includes(0)) throw new Error('binary content')
    return { name, mime, data: bytesToBase64(bytes) }
  } catch (err) {
    if (err instanceof AttachmentError) throw err
    throw new AttachmentError('unreadable', name, 'text')
  }
}

/** Prepare any supported file (images or text documents) as a chat attachment. */
export async function prepareChatAttachment(file: File): Promise<ChatAttachment> {
  if (file.type.startsWith('image/')) return prepareChatImage(file)
  return prepareChatTextFile(file)
}

/** Pull files out of a clipboard paste event (clipboard images, copied files). */
export function clipboardAttachmentFiles(data: DataTransfer | null): File[] {
  if (!data) return []
  const files: File[] = []
  for (const item of Array.from(data.items || [])) {
    if (item.kind !== 'file') continue
    const file = item.getAsFile()
    if (file) files.push(file)
  }
  if (files.length === 0) {
    for (const file of Array.from(data.files || [])) files.push(file)
  }
  return files
}
