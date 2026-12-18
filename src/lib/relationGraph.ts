import type { Character, CharacterRelation, RelationDirection } from '@/types'

export type RoleKey = 'major' | 'minor' | 'extra'
export type EdgeCategory = 'pos' | 'neg' | 'neutral'

export interface Point {
  x: number
  y: number
}

export type PositionMap = Record<string, Point>

export interface GraphNode {
  id: string
  name: string
  /** Name trimmed to fit the card width. */
  displayName: string
  initial: string
  role: RoleKey
  chapterCount: number
  avatar: string
  width: number
  height: number
}

export interface GraphLink {
  id: string
  source: string
  target: string
  relationType: string
  intensity: number
  category: EdgeCategory
  /** Relations that have ended are drawn dashed. */
  dashed: boolean
  direction: RelationDirection
  startChapter: number | null
  endChapter: number | null
}

export interface EdgeShape {
  path: string
  labelX: number
  labelY: number
}

// ─── Card metrics ───

export const CARD_HEIGHT = 46
const CARD_PAD_X = 12
const CARD_AVATAR = 28
const CARD_GAP = 8
const CARD_PAD_RIGHT = 14
const CARD_MIN_W = 88
const CARD_MAX_W = 216
const NAME_FONT_SIZE = 13
const MAX_NAME_W = CARD_MAX_W - CARD_PAD_X - CARD_AVATAR - CARD_GAP - CARD_PAD_RIGHT

const POS_WORDS = [
  '恋人',
  '情侣',
  '夫妻',
  '好友',
  '师徒',
  '兄妹',
  '亲人',
  '盟友',
  '朋友',
  '爱人',
  '兄弟',
  '姐妹',
  'love',
  'lover',
  'friend',
  'ally',
  'mentor',
  'sibling',
  'family',
  'partner',
  'romance',
  'married',
]

const NEG_WORDS = [
  '宿敌',
  '仇人',
  '敌人',
  '对手',
  '死对头',
  '竞争者',
  'enemy',
  'rival',
  'nemesis',
  'hate',
  'hostile',
  'opponent',
]

export function edgeCategory(type: string): EdgeCategory {
  const lower = (type || '').toLowerCase()
  if (POS_WORDS.some((word) => lower.includes(word))) return 'pos'
  if (NEG_WORDS.some((word) => lower.includes(word))) return 'neg'
  return 'neutral'
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function isWideChar(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x20000 && code <= 0x3fffd)
  )
}

/** Rough text width estimate; good enough for card sizing and label pills. */
export function estimateTextWidth(text: string, fontSize: number): number {
  let width = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    if (isWideChar(code)) width += fontSize
    else if (ch === ' ') width += fontSize * 0.3
    else if (code >= 65 && code <= 90) width += fontSize * 0.68
    else width += fontSize * 0.56
  }
  return width
}

function fitName(name: string): string {
  if (estimateTextWidth(name, NAME_FONT_SIZE) <= MAX_NAME_W) return name
  const ellipsisW = NAME_FONT_SIZE * 0.7
  let out = ''
  let used = 0
  for (const ch of name) {
    const w = estimateTextWidth(ch, NAME_FONT_SIZE)
    if (used + w + ellipsisW > MAX_NAME_W) break
    out += ch
    used += w
  }
  return `${out}…`
}

export function createNode(character: Character): GraphNode {
  const name = character.name?.trim() || '?'
  const displayName = fitName(name)
  const nameW = estimateTextWidth(displayName, NAME_FONT_SIZE)
  const width = clamp(CARD_PAD_X + CARD_AVATAR + CARD_GAP + nameW + CARD_PAD_RIGHT, CARD_MIN_W, CARD_MAX_W)
  const role: RoleKey = character.role === 'major' || character.role === 'minor' ? character.role : 'extra'
  return {
    id: character.id,
    name,
    displayName,
    initial: Array.from(name)[0]?.toUpperCase() || '?',
    role,
    chapterCount: character.chapterCount || 0,
    avatar: character.avatar || '',
    width,
    height: CARD_HEIGHT,
  }
}

export function buildLinks(chars: Character[], relations: CharacterRelation[]): GraphLink[] {
  const ids = new Set(chars.map((c) => c.id))
  const links: GraphLink[] = []
  for (const relation of relations) {
    const { characterAId, characterBId } = relation
    if (!ids.has(characterAId) || !ids.has(characterBId) || characterAId === characterBId) continue
    const direction: RelationDirection =
      relation.direction === 'a_to_b' || relation.direction === 'b_to_a' ? relation.direction : 'both'
    links.push({
      id: relation.id,
      source: characterAId,
      target: characterBId,
      relationType: relation.relationType || '',
      intensity: clamp(Math.round(relation.intensity || 3), 1, 5),
      category: edgeCategory(relation.relationType || ''),
      dashed: relation.endChapter != null || Boolean(relation.endedAt),
      direction,
      startChapter: relation.startChapter ?? null,
      endChapter: relation.endChapter ?? null,
    })
  }
  return links
}

// ─── Force-directed layout ───

export interface ForceLayoutOptions {
  seed?: number
  /** Nodes with a pinned position stay put; the rest settle around them. */
  pinned?: PositionMap
}

function hash01(seed: number, i: number): number {
  const x = Math.sin((seed + 1) * 127.1 + (i + 1) * 311.7) * 43758.5453123
  return x - Math.floor(x)
}

const COLLISION_PAD = 26
const CHARGE = 34000
const SPRING = 0.035
const GRAVITY = 0.016

export function computeForceLayout(
  nodes: GraphNode[],
  links: GraphLink[],
  options: ForceLayoutOptions = {},
): PositionMap {
  const n = nodes.length
  if (n === 0) return {}
  if (n === 1) return { [nodes[0].id]: { x: 0, y: 0 } }

  const seed = options.seed ?? 0
  const pinnedSrc = options.pinned || {}
  const pinned = nodes.map((node) => pinnedSrc[node.id] ?? null)

  let centroidX = 0
  let centroidY = 0
  let pinnedCount = 0
  for (let i = 0; i < n; i++) {
    const pin = pinned[i]
    if (pin) {
      centroidX += pin.x
      centroidY += pin.y
      pinnedCount++
    }
  }
  if (pinnedCount) {
    centroidX /= pinnedCount
    centroidY /= pinnedCount
  }

  // Deterministic starting ring so repeated layouts with the same seed match.
  const pos: Point[] = new Array(n)
  const freeCount = n - pinnedCount
  const baseRadius = Math.max(210, freeCount * 46)
  let freeIdx = 0
  for (let i = 0; i < n; i++) {
    const pin = pinned[i]
    if (pin) {
      pos[i] = { x: pin.x, y: pin.y }
      continue
    }
    const angle = (freeIdx / Math.max(1, freeCount)) * Math.PI * 2 + hash01(seed, i) * 0.9
    const spread = pinnedCount
      ? baseRadius * 0.45 + hash01(seed + 7, i) * 70
      : baseRadius * (0.55 + hash01(seed + 7, i) * 0.45)
    pos[i] = { x: centroidX + Math.cos(angle) * spread, y: centroidY + Math.sin(angle) * spread }
    freeIdx++
  }

  const index = new Map(nodes.map((node, i) => [node.id, i]))
  // Collapse parallel relations into one spring per character pair.
  const pairMap = new Map<string, { a: number; b: number; intensity: number }>()
  for (const link of links) {
    const a = index.get(link.source)
    const b = index.get(link.target)
    if (a === undefined || b === undefined || a === b) continue
    const lo = a < b ? a : b
    const hi = a < b ? b : a
    const key = `${lo}:${hi}`
    const existing = pairMap.get(key)
    if (existing) existing.intensity = Math.max(existing.intensity, link.intensity)
    else pairMap.set(key, { a: lo, b: hi, intensity: link.intensity })
  }
  const pairs = Array.from(pairMap.values())

  const iterations = n > 120 ? 120 : n > 70 ? 180 : 280
  const disp: Point[] = Array.from({ length: n }, () => ({ x: 0, y: 0 }))

  for (let iter = 0; iter < iterations; iter++) {
    for (let i = 0; i < n; i++) {
      disp[i].x = 0
      disp[i].y = 0
    }

    // Pairwise repulsion.
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let dx = pos[i].x - pos[j].x
        let dy = pos[i].y - pos[j].y
        let d2 = dx * dx + dy * dy
        if (d2 < 0.25) {
          const angle = hash01(seed + iter, i * 31 + j) * Math.PI * 2
          dx = Math.cos(angle) * 0.5
          dy = Math.sin(angle) * 0.5
          d2 = 0.25
        }
        const d = Math.sqrt(d2)
        const force = CHARGE / d2
        const fx = (dx / d) * force
        const fy = (dy / d) * force
        disp[i].x += fx
        disp[i].y += fy
        disp[j].x -= fx
        disp[j].y -= fy
      }
    }

    // Spring attraction along relations; stronger relations pull closer.
    for (const pair of pairs) {
      const { a, b } = pair
      const dx = pos[b].x - pos[a].x
      const dy = pos[b].y - pos[a].y
      const d = Math.max(0.001, Math.hypot(dx, dy))
      const avgWidth = (nodes[a].width + nodes[b].width) / 2
      const ideal = (150 + avgWidth * 0.55) * (1.12 - 0.05 * pair.intensity)
      const force = SPRING * (d - ideal)
      const fx = (dx / d) * force
      const fy = (dy / d) * force
      disp[a].x += fx
      disp[a].y += fy
      disp[b].x -= fx
      disp[b].y -= fy
    }

    // Gentle gravity keeps disconnected characters from drifting away.
    for (let i = 0; i < n; i++) {
      disp[i].x -= (pos[i].x - (pinnedCount ? centroidX : 0)) * GRAVITY
      disp[i].y -= (pos[i].y - (pinnedCount ? centroidY : 0)) * GRAVITY
    }

    // Integrate with a cooling step cap.
    const cooling = 1 - iter / iterations
    const maxStep = 26 * cooling + 1.2
    for (let i = 0; i < n; i++) {
      if (pinned[i]) continue
      const d = Math.hypot(disp[i].x, disp[i].y)
      if (d > 1e-6) {
        const step = Math.min(d, maxStep)
        pos[i].x += (disp[i].x / d) * step
        pos[i].y += (disp[i].y / d) * step
      }
    }

    // Rectangle collision resolution (cards never overlap).
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          const dx = pos[j].x - pos[i].x
          const dy = pos[j].y - pos[i].y
          const overlapX = (nodes[i].width + nodes[j].width) / 2 + COLLISION_PAD - Math.abs(dx)
          const overlapY = (nodes[i].height + nodes[j].height) / 2 + COLLISION_PAD - Math.abs(dy)
          if (overlapX <= 0 || overlapY <= 0) continue
          const pinI = Boolean(pinned[i])
          const pinJ = Boolean(pinned[j])
          if (pinI && pinJ) continue
          const shareI = pinI ? 0 : pinJ ? 1 : 0.5
          const shareJ = pinJ ? 0 : pinI ? 1 : 0.5
          if (overlapX < overlapY) {
            const dir = dx >= 0 ? 1 : -1
            pos[i].x -= dir * overlapX * shareI
            pos[j].x += dir * overlapX * shareJ
          } else {
            const dir = dy >= 0 ? 1 : -1
            pos[i].y -= dir * overlapY * shareI
            pos[j].y += dir * overlapY * shareJ
          }
        }
      }
    }
  }

  // Recenter free layouts around the origin.
  if (!pinnedCount) {
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (let i = 0; i < n; i++) {
      minX = Math.min(minX, pos[i].x - nodes[i].width / 2)
      maxX = Math.max(maxX, pos[i].x + nodes[i].width / 2)
      minY = Math.min(minY, pos[i].y - nodes[i].height / 2)
      maxY = Math.max(maxY, pos[i].y + nodes[i].height / 2)
    }
    const shiftX = (minX + maxX) / 2
    const shiftY = (minY + maxY) / 2
    for (let i = 0; i < n; i++) {
      pos[i].x -= shiftX
      pos[i].y -= shiftY
    }
  }

  const result: PositionMap = {}
  for (let i = 0; i < n; i++) {
    result[nodes[i].id] = {
      x: Math.round(pos[i].x * 10) / 10,
      y: Math.round(pos[i].y * 10) / 10,
    }
  }
  return result
}

// ─── Edge geometry ───

function clipToCard(center: Point, node: GraphNode, target: Point, gap: number): Point {
  const dx = target.x - center.x
  const dy = target.y - center.y
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return center
  const halfW = node.width / 2 + gap
  const halfH = node.height / 2 + gap
  const tx = Math.abs(dx) > 1e-6 ? halfW / Math.abs(dx) : Infinity
  const ty = Math.abs(dy) > 1e-6 ? halfH / Math.abs(dy) : Infinity
  const t = Math.min(tx, ty, 1)
  return { x: center.x + dx * t, y: center.y + dy * t }
}

const fmt = (value: number) => Math.round(value * 10) / 10

/**
 * Build one curved path per link. Parallel relations between the same pair of
 * characters fan out into separate arcs so their labels stay readable.
 */
export function buildEdgeShapes(
  nodes: GraphNode[],
  positions: PositionMap,
  links: GraphLink[],
): Map<string, EdgeShape> {
  const nodeById = new Map(nodes.map((node) => [node.id, node]))
  const groups = new Map<string, GraphLink[]>()
  for (const link of links) {
    const key = link.source < link.target ? `${link.source}|${link.target}` : `${link.target}|${link.source}`
    const group = groups.get(key)
    if (group) group.push(link)
    else groups.set(key, [link])
  }

  const shapes = new Map<string, EdgeShape>()
  for (const group of groups.values()) {
    const count = group.length
    group.forEach((link, idx) => {
      const from = nodeById.get(link.source)
      const to = nodeById.get(link.target)
      const fromPos = positions[link.source]
      const toPos = positions[link.target]
      if (!from || !to || !fromPos || !toPos) return

      // Canonical perpendicular (min id → max id) so both directions agree.
      const loPos = link.source < link.target ? fromPos : toPos
      const hiPos = link.source < link.target ? toPos : fromPos
      const cdx = hiPos.x - loPos.x
      const cdy = hiPos.y - loPos.y
      const cdist = Math.hypot(cdx, cdy) || 1
      const perpX = -cdy / cdist
      const perpY = cdx / cdist

      const bulge = count > 1 ? (idx - (count - 1) / 2) * 44 : 0
      const midX = (fromPos.x + toPos.x) / 2
      const midY = (fromPos.y + toPos.y) / 2
      // Quadratic control point is twice the visual bulge at t = 0.5.
      const ctrl = { x: midX + perpX * bulge * 2, y: midY + perpY * bulge * 2 }

      const start = clipToCard(fromPos, from, ctrl, 5)
      const end = clipToCard(toPos, to, ctrl, 5)
      const labelX = (start.x + 2 * ctrl.x + end.x) / 4
      const labelY = (start.y + 2 * ctrl.y + end.y) / 4

      shapes.set(link.id, {
        path: `M ${fmt(start.x)} ${fmt(start.y)} Q ${fmt(ctrl.x)} ${fmt(ctrl.y)} ${fmt(end.x)} ${fmt(end.y)}`,
        labelX,
        labelY,
      })
    })
  }
  return shapes
}

// ─── Persisted layout ───

function layoutStorageKey(project: string): string {
  return `mythpen-relations-layout:${encodeURIComponent(project)}`
}

export function loadStoredLayout(project: string): PositionMap | null {
  try {
    const raw = localStorage.getItem(layoutStorageKey(project))
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1 || !parsed.positions) return null
    const positions: PositionMap = {}
    for (const [id, point] of Object.entries(parsed.positions as Record<string, unknown>)) {
      if (!point || typeof point !== 'object') continue
      const x = (point as Point).x
      const y = (point as Point).y
      if (typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)) {
        positions[id] = { x, y }
      }
    }
    return positions
  } catch {
    return null
  }
}

export function saveStoredLayout(project: string, positions: PositionMap) {
  try {
    localStorage.setItem(layoutStorageKey(project), JSON.stringify({ version: 1, positions }))
  } catch {
    /* storage may be unavailable or full; layout still works in memory */
  }
}

/** Remove the legacy localStorage layout after migrating it to the project DB. */
export function clearStoredLayout(project: string) {
  try {
    localStorage.removeItem(layoutStorageKey(project))
  } catch {
    /* ignore */
  }
}
