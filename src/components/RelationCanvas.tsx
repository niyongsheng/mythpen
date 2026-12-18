import { Maximize2, PanelRightClose, PanelRightOpen, Pause, Play, Plus, Search, X, ZoomIn, ZoomOut } from 'lucide-react'
import {
  forwardRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useT } from '@/hooks/useT'
import { relationsApi } from '@/lib/api'
import {
  buildEdgeShapes,
  buildLinks,
  clamp,
  clearStoredLayout,
  computeForceLayout,
  createNode,
  type EdgeCategory,
  edgeCategory,
  estimateTextWidth,
  type GraphLink,
  type GraphNode,
  loadStoredLayout,
  type Point,
  type PositionMap,
  type RoleKey,
  saveStoredLayout,
} from '@/lib/relationGraph'
import type { Character, CharacterRelation } from '@/types'

const MIN_K = 0.25
const MAX_K = 2.4
const MINI_W = 156
const MINI_H = 96

const ROLE_COLORS: Record<RoleKey, { fill: string; text: string; mini: string }> = {
  major: { fill: 'var(--accent-gold)', text: 'var(--canvas)', mini: 'var(--accent-gold)' },
  minor: { fill: 'var(--accent-mist)', text: 'var(--ink)', mini: 'var(--accent-mist)' },
  extra: { fill: 'var(--canvas-mid)', text: 'var(--ink-secondary)', mini: 'var(--ink-mute)' },
}

const EDGE_COLORS: Record<EdgeCategory, string> = {
  pos: 'var(--accent-gold)',
  neg: 'var(--accent-ember)',
  neutral: 'var(--ink-tertiary)',
}

const SANS_FONT = "Inter, 'Noto Sans SC', system-ui, sans-serif"

interface Viewport {
  x: number
  y: number
  k: number
}

interface MiniInfo {
  scale: number
  ox: number
  oy: number
}

export interface RelationCanvasProps {
  chars: Character[]
  relations: CharacterRelation[]
  project: string
  layoutSeed: number
  chapterNums: number[]
  onEditRelation: (relation: CharacterRelation) => void
  onCreateRelation: (characterId: string) => void
  panelOpen: boolean
  onTogglePanel: () => void
}

export interface RelationCanvasHandle {
  focusCharacter: (id: string) => void
  highlightRelation: (id: string | null) => void
}

interface ToolButtonProps {
  title: string
  onClick: () => void
  children: ReactNode
}

function ToolButton({ title, onClick, children }: ToolButtonProps) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      className="w-7 h-7 flex items-center justify-center rounded-md border-none bg-transparent text-[var(--ink-secondary)] cursor-pointer hover:bg-[var(--canvas-mid)] hover:text-[var(--ink)] transition-colors"
    >
      {children}
    </button>
  )
}

export const RelationCanvas = forwardRef<RelationCanvasHandle, RelationCanvasProps>(function RelationCanvas(
  { chars, relations, project, layoutSeed, chapterNums, onEditRelation, onCreateRelation, panelOpen, onTogglePanel },
  ref,
) {
  const { t } = useT()

  const nodes = useMemo(() => chars.map(createNode), [chars])
  const allLinks = useMemo(() => buildLinks(chars, relations), [chars, relations])
  const nodeById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes])
  const charById = useMemo(() => new Map(chars.map((c) => [c.id, c])), [chars])
  const relationById = useMemo(() => new Map(relations.map((r) => [r.id, r])), [relations])
  const nodeKey = useMemo(
    () => nodes.map((node) => `${node.id}:${node.name}:${node.role}:${node.width}`).join('|'),
    [nodes],
  )

  const roleLabel = useCallback(
    (role?: string) => {
      if (role === 'major') return t('pages.roleMajor')
      if (role === 'minor') return t('pages.roleMinor')
      if (role === 'extra') return t('pages.roleExtra')
      return t('characters.roleUnset')
    },
    [t],
  )

  // ─── Canvas state ───

  const containerRef = useRef<HTMLDivElement | null>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const sizeRef = useRef(size)

  const [viewport, setViewport] = useState<Viewport>({ x: 0, y: 0, k: 1 })
  const viewportRef = useRef(viewport)

  const [positions, setPositions] = useState<PositionMap>({})
  const positionsRef = useRef<PositionMap>({})

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null)
  const [hoveredLinkId, setHoveredLinkId] = useState<string | null>(null)
  const [pinnedHighlightLinkId, setPinnedHighlightLinkId] = useState<string | null>(null)
  const [hiddenCategories, setHiddenCategories] = useState<Set<EdgeCategory>>(() => new Set())
  const [searchQuery, setSearchQuery] = useState('')
  const [searchFocused, setSearchFocused] = useState(false)
  const [panning, setPanning] = useState(false)
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null)
  const [timelineChapter, setTimelineChapter] = useState<number | null>(null)
  const [timelinePlaying, setTimelinePlaying] = useState(false)
  const [layoutProject, setLayoutProject] = useState<string | null>(null)
  const savedLayoutRef = useRef<PositionMap>({})

  const nodesRef = useRef(nodes)
  nodesRef.current = nodes
  const allLinksRef = useRef(allLinks)
  allLinksRef.current = allLinks

  const vpAnimRef = useRef(0)
  const posAnimRef = useRef(0)
  const pendingFitRef = useRef<PositionMap | null>(null)
  const prevLayoutRef = useRef<{ project: string; seed: number; key: string } | null>(null)
  const panRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    vpX: number
    vpY: number
    moved: boolean
  } | null>(null)
  const dragRef = useRef<{
    id: string
    pointerId: number
    startX: number
    startY: number
    origin: Point
    moved: boolean
  } | null>(null)
  const miniDragRef = useRef(false)

  // ─── Viewport helpers ───

  const applyViewport = useCallback((next: Viewport) => {
    viewportRef.current = next
    setViewport(next)
  }, [])

  const cancelVpAnim = useCallback(() => {
    if (vpAnimRef.current) {
      cancelAnimationFrame(vpAnimRef.current)
      vpAnimRef.current = 0
    }
  }, [])

  const animateViewportTo = useCallback(
    (target: Viewport, duration = 320) => {
      cancelVpAnim()
      if (duration <= 0) {
        applyViewport(target)
        return
      }
      const start = viewportRef.current
      const t0 = performance.now()
      const step = (now: number) => {
        const p = Math.min(1, (now - t0) / duration)
        const eased = 1 - (1 - p) ** 3
        applyViewport({
          x: start.x + (target.x - start.x) * eased,
          y: start.y + (target.y - start.y) * eased,
          k: start.k + (target.k - start.k) * eased,
        })
        if (p < 1) vpAnimRef.current = requestAnimationFrame(step)
        else vpAnimRef.current = 0
      }
      vpAnimRef.current = requestAnimationFrame(step)
    },
    [applyViewport, cancelVpAnim],
  )

  const fitBounds = useCallback(
    (w: number, h: number, pos: PositionMap, animate: boolean) => {
      const ns = nodesRef.current
      if (!ns.length || w <= 0 || h <= 0) return
      let minX = Infinity
      let maxX = -Infinity
      let minY = Infinity
      let maxY = -Infinity
      for (const node of ns) {
        const p = pos[node.id]
        if (!p) continue
        minX = Math.min(minX, p.x - node.width / 2)
        maxX = Math.max(maxX, p.x + node.width / 2)
        minY = Math.min(minY, p.y - node.height / 2)
        maxY = Math.max(maxY, p.y + node.height / 2)
      }
      if (!Number.isFinite(minX)) return
      const bw = Math.max(maxX - minX, 1)
      const bh = Math.max(maxY - minY, 1)
      const pad = 68
      const k = clamp(Math.min((w - pad * 2) / bw, (h - pad * 2) / bh), MIN_K, 1.05)
      const cx = (minX + maxX) / 2
      const cy = (minY + maxY) / 2
      const target = { x: w / 2 - cx * k, y: h / 2 - cy * k, k }
      if (animate) animateViewportTo(target, 360)
      else {
        cancelVpAnim()
        applyViewport(target)
      }
    },
    [animateViewportTo, applyViewport, cancelVpAnim],
  )

  const fitView = useCallback(
    (animate = true, pos?: PositionMap) => {
      const { w, h } = sizeRef.current
      const targetPos = pos ?? positionsRef.current
      if (w <= 0 || h <= 0) {
        pendingFitRef.current = targetPos
        return
      }
      fitBounds(w, h, targetPos, animate)
    },
    [fitBounds],
  )

  const zoomBy = useCallback(
    (factor: number) => {
      const { w, h } = sizeRef.current
      const vp = viewportRef.current
      const cx = w / 2
      const cy = h / 2
      const nk = clamp(vp.k * factor, MIN_K, MAX_K)
      const wx = (cx - vp.x) / vp.k
      const wy = (cy - vp.y) / vp.k
      animateViewportTo({ x: cx - wx * nk, y: cy - wy * nk, k: nk }, 220)
    },
    [animateViewportTo],
  )

  const resetZoom = useCallback(() => {
    const { w, h } = sizeRef.current
    const vp = viewportRef.current
    const cx = w / 2
    const cy = h / 2
    const wx = (cx - vp.x) / vp.k
    const wy = (cy - vp.y) / vp.k
    animateViewportTo({ x: cx - wx, y: cy - wy, k: 1 }, 260)
  }, [animateViewportTo])

  const centerOnNode = useCallback(
    (id: string, zoomTo?: number, animate = true) => {
      const pos = positionsRef.current[id]
      const { w, h } = sizeRef.current
      if (!pos || w <= 0 || h <= 0) return
      const vp = viewportRef.current
      const k = clamp(zoomTo ?? Math.max(vp.k, 0.95), MIN_K, MAX_K)
      const target = { x: w / 2 - pos.x * k, y: h / 2 - pos.y * k, k }
      if (animate) animateViewportTo(target, 320)
      else applyViewport(target)
    },
    [animateViewportTo, applyViewport],
  )

  // ─── Position helpers ───

  const setPositionsBoth = useCallback((next: PositionMap) => {
    positionsRef.current = next
    setPositions(next)
  }, [])

  const cancelPosAnim = useCallback(() => {
    if (posAnimRef.current) {
      cancelAnimationFrame(posAnimRef.current)
      posAnimRef.current = 0
    }
  }, [])

  const animatePositions = useCallback(
    (from: PositionMap, to: PositionMap, duration = 440) => {
      cancelPosAnim()
      const t0 = performance.now()
      const ids = Object.keys(to)
      const step = (now: number) => {
        const p = Math.min(1, (now - t0) / duration)
        const eased = 1 - (1 - p) ** 3
        const next: PositionMap = {}
        for (const id of ids) {
          const a = from[id] ?? to[id]
          const b = to[id]
          next[id] = { x: a.x + (b.x - a.x) * eased, y: a.y + (b.y - a.y) * eased }
        }
        setPositionsBoth(next)
        if (p < 1) posAnimRef.current = requestAnimationFrame(step)
        else posAnimRef.current = 0
      }
      posAnimRef.current = requestAnimationFrame(step)
    },
    [cancelPosAnim, setPositionsBoth],
  )

  const persistLayout = useCallback(
    (pos: PositionMap) => {
      relationsApi.saveLayout(project, pos).catch((err) => {
        console.error('Failed to save relation layout:', err)
        saveStoredLayout(project, pos)
      })
    },
    [project],
  )

  // ─── Container size ───

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const applySize = (w: number, h: number) => {
      sizeRef.current = { w, h }
      setSize({ w, h })
      if (w > 0 && h > 0 && pendingFitRef.current) {
        const pos = pendingFitRef.current
        pendingFitRef.current = null
        fitBounds(w, h, pos, false)
      }
    }
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (rect) applySize(rect.width, rect.height)
    })
    observer.observe(el)
    const rect = el.getBoundingClientRect()
    applySize(rect.width, rect.height)
    return () => observer.disconnect()
  }, [fitBounds])

  // ─── Load persisted node layout from the project DB ───

  useEffect(() => {
    let cancelled = false
    savedLayoutRef.current = {}
    setLayoutProject(null)
    prevLayoutRef.current = null
    cancelPosAnim()
    setPositionsBoth({})
    setSelectedId(null)
    setHoveredNodeId(null)
    setHoveredLinkId(null)
    setPinnedHighlightLinkId(null)
    setTimelineChapter(null)
    setTimelinePlaying(false)
    setSearchQuery('')
    setSearchFocused(false)
    pendingFitRef.current = null

    relationsApi
      .getLayout(project)
      .then((res) => {
        if (cancelled) return
        const loaded = res?.positions && typeof res.positions === 'object' ? res.positions : {}
        let restored: PositionMap = {}
        if (Object.keys(loaded).length > 0) {
          restored = loaded
        } else {
          // One-time migration from the earlier localStorage-backed layout.
          const legacy = loadStoredLayout(project)
          if (legacy && Object.keys(legacy).length > 0) {
            restored = legacy
            clearStoredLayout(project)
            relationsApi.saveLayout(project, legacy).catch(() => {})
          }
        }
        savedLayoutRef.current = restored
        setLayoutProject(project)
      })
      .catch(() => {
        if (cancelled) return
        const legacy = loadStoredLayout(project)
        savedLayoutRef.current = legacy || {}
        setLayoutProject(project)
      })
    return () => {
      cancelled = true
    }
  }, [project, cancelPosAnim, setPositionsBoth])

  // ─── Layout computation (on first load, project/character change, re-layout) ───

  useLayoutEffect(() => {
    if (layoutProject !== project) return
    const ns = nodesRef.current
    const ls = allLinksRef.current
    const prev = prevLayoutRef.current
    const projectChanged = !prev || prev.project !== project
    const seedChanged = Boolean(prev && prev.project === project && prev.seed !== layoutSeed)
    const keyChanged = Boolean(prev && prev.project === project && prev.key !== nodeKey)
    prevLayoutRef.current = { project, seed: layoutSeed, key: nodeKey }

    if (!ns.length) {
      cancelPosAnim()
      setPositionsBoth({})
      return
    }

    const hasNewNode = !projectChanged && keyChanged && ns.some((node) => !positionsRef.current[node.id])
    let next: PositionMap
    let animate = false
    let fit = false
    let shouldSave = false

    if (seedChanged) {
      next = computeForceLayout(ns, ls, { seed: layoutSeed })
      animate = true
      fit = true
      shouldSave = true
    } else {
      const stored = savedLayoutRef.current
      const validStored: PositionMap = {}
      let storedCount = 0
      for (const node of ns) {
        const p = stored[node.id]
        if (p) {
          validStored[node.id] = p
          storedCount++
        }
      }
      if (storedCount === ns.length) {
        next = validStored
        fit = projectChanged
      } else if (storedCount > 0) {
        next = computeForceLayout(ns, ls, { seed: 0, pinned: validStored })
        fit = projectChanged || hasNewNode
        shouldSave = true
      } else {
        next = computeForceLayout(ns, ls, { seed: 0 })
        fit = true
        shouldSave = true
      }
    }

    if (shouldSave) {
      savedLayoutRef.current = next
      persistLayout(next)
    }
    if (animate) {
      animatePositions(positionsRef.current, next, 440)
      fitView(true, next)
    } else {
      cancelPosAnim()
      setPositionsBoth(next)
      if (fit) fitView(!projectChanged, next)
    }
    // fitView/animatePositions/persistLayout are stable callbacks; layout only reruns on key/seed/project changes.
  }, [
    project,
    nodeKey,
    layoutSeed,
    layoutProject,
    cancelPosAnim,
    setPositionsBoth,
    animatePositions,
    fitView,
    persistLayout,
  ])

  // ─── Chapter timeline playback ───

  useEffect(() => {
    if (!timelinePlaying || !chapterNums.length) return
    const max = chapterNums[chapterNums.length - 1]
    if (timelineChapter === null) {
      setTimelineChapter(chapterNums[0])
      return
    }
    if (timelineChapter >= max) {
      setTimelinePlaying(false)
      return
    }
    const timer = window.setTimeout(() => {
      const next = chapterNums.find((n) => n > timelineChapter) ?? max
      setTimelineChapter(next)
    }, 1100)
    return () => window.clearTimeout(timer)
  }, [timelinePlaying, timelineChapter, chapterNums])

  // Clear selection when the selected character disappears.
  useEffect(() => {
    if (selectedId && !charById.has(selectedId)) setSelectedId(null)
  }, [charById, selectedId])

  // Cancel in-flight animations on unmount.
  useEffect(
    () => () => {
      cancelAnimationFrame(vpAnimRef.current)
      cancelAnimationFrame(posAnimRef.current)
    },
    [],
  )

  // ─── Wheel / trackpad zoom + pan (native non-passive listener) ───

  useEffect(() => {
    const el = containerRef.current
    if (!el) return

    const onWheel = (e: WheelEvent) => {
      const target = e.target as Element | null
      if (target?.closest?.('[data-canvas-overlay]')) return
      e.preventDefault()
      cancelVpAnim()
      const rect = el.getBoundingClientRect()
      const sx = e.clientX - rect.left
      const sy = e.clientY - rect.top
      const vp = viewportRef.current

      // Wheel always zooms around the cursor; one mouse notch (~100) scales by ~1.25x.
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? rect.height : 1
      const rawDelta = clamp(e.deltaY * unit, -140, 140)
      if (rawDelta === 0) return
      const factor = Math.exp(-rawDelta * 0.0022)
      const nk = clamp(vp.k * factor, MIN_K, MAX_K)
      const wx = (sx - vp.x) / vp.k
      const wy = (sy - vp.y) / vp.k
      applyViewport({ x: sx - wx * nk, y: sy - wy * nk, k: nk })
    }

    // Safari / WKWebView trackpad pinch arrives as gesture events.
    let gestureBase: { vp: Viewport; cx: number; cy: number } | null = null
    const onGestureStart = (e: Event) => {
      e.preventDefault()
      cancelVpAnim()
      const rect = el.getBoundingClientRect()
      gestureBase = { vp: viewportRef.current, cx: rect.width / 2, cy: rect.height / 2 }
    }
    const onGestureChange = (e: Event) => {
      e.preventDefault()
      if (!gestureBase) return
      const scale =
        typeof (e as Event & { scale?: number }).scale === 'number' ? (e as Event & { scale: number }).scale : 1
      const base = gestureBase
      const nk = clamp(base.vp.k * scale, MIN_K, MAX_K)
      const wx = (base.cx - base.vp.x) / base.vp.k
      const wy = (base.cy - base.vp.y) / base.vp.k
      applyViewport({ x: base.cx - wx * nk, y: base.cy - wy * nk, k: nk })
    }
    const onGestureEnd = (e: Event) => {
      e.preventDefault()
      gestureBase = null
    }

    el.addEventListener('wheel', onWheel, { passive: false })
    el.addEventListener('gesturestart', onGestureStart, { passive: false })
    el.addEventListener('gesturechange', onGestureChange, { passive: false })
    el.addEventListener('gestureend', onGestureEnd, { passive: false })
    return () => {
      el.removeEventListener('wheel', onWheel)
      el.removeEventListener('gesturestart', onGestureStart)
      el.removeEventListener('gesturechange', onGestureChange)
      el.removeEventListener('gestureend', onGestureEnd)
    }
  }, [applyViewport, cancelVpAnim])

  // ─── Pointer interactions ───

  const handleBackgroundPointerDown = (e: ReactPointerEvent<SVGRectElement>) => {
    if (e.button !== 0 && e.button !== 1) return
    cancelVpAnim()
    e.currentTarget.setPointerCapture(e.pointerId)
    panRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      vpX: viewportRef.current.x,
      vpY: viewportRef.current.y,
      moved: false,
    }
    setPanning(true)
    containerRef.current?.focus({ preventScroll: true })
  }

  const handleBackgroundPointerMove = (e: ReactPointerEvent<SVGRectElement>) => {
    const pan = panRef.current
    if (!pan || pan.pointerId !== e.pointerId) return
    const dx = e.clientX - pan.startX
    const dy = e.clientY - pan.startY
    if (!pan.moved && Math.hypot(dx, dy) > 3) pan.moved = true
    if (pan.moved) {
      applyViewport({ x: pan.vpX + dx, y: pan.vpY + dy, k: viewportRef.current.k })
    }
  }

  const endBackgroundPan = (e: ReactPointerEvent<SVGRectElement>, clearSelectionOnClick: boolean) => {
    const pan = panRef.current
    if (!pan || pan.pointerId !== e.pointerId) return
    panRef.current = null
    setPanning(false)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    if (clearSelectionOnClick && !pan.moved) {
      setSelectedId(null)
      setPinnedHighlightLinkId(null)
    }
  }

  const handleNodePointerDown = (e: ReactPointerEvent<SVGGElement>, id: string) => {
    if (e.button !== 0) return
    e.stopPropagation()
    cancelPosAnim()
    const pos = positionsRef.current[id]
    if (!pos) return
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = {
      id,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origin: { x: pos.x, y: pos.y },
      moved: false,
    }
    setDraggingNodeId(id)
    containerRef.current?.focus({ preventScroll: true })
  }

  const handleNodePointerMove = (e: ReactPointerEvent<SVGGElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    const dx = e.clientX - drag.startX
    const dy = e.clientY - drag.startY
    if (!drag.moved && Math.hypot(dx, dy) > 3) drag.moved = true
    if (!drag.moved) return
    const k = viewportRef.current.k || 1
    setPositionsBoth({
      ...positionsRef.current,
      [drag.id]: { x: drag.origin.x + dx / k, y: drag.origin.y + dy / k },
    })
  }

  const endNodeDrag = (e: ReactPointerEvent<SVGGElement>, selectOnClick: boolean) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    dragRef.current = null
    setDraggingNodeId(null)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    if (drag.moved) {
      persistLayout(positionsRef.current)
    } else if (selectOnClick) {
      setSelectedId(drag.id)
      setPinnedHighlightLinkId(null)
    }
  }

  // ─── Minimap ───

  const miniInfo = useMemo<MiniInfo | null>(() => {
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (const node of nodes) {
      const p = positions[node.id]
      if (!p) continue
      minX = Math.min(minX, p.x - node.width / 2)
      maxX = Math.max(maxX, p.x + node.width / 2)
      minY = Math.min(minY, p.y - node.height / 2)
      maxY = Math.max(maxY, p.y + node.height / 2)
    }
    if (!Number.isFinite(minX)) return null
    const pad = 180
    const worldW = Math.max(maxX - minX + pad, 320)
    const worldH = Math.max(maxY - minY + pad, 240)
    const cx = (minX + maxX) / 2
    const cy = (minY + maxY) / 2
    const scale = Math.min(MINI_W / worldW, MINI_H / worldH)
    return { scale, ox: MINI_W / 2 - cx * scale, oy: MINI_H / 2 - cy * scale }
  }, [nodes, positions])
  const miniInfoRef = useRef<MiniInfo | null>(miniInfo)
  miniInfoRef.current = miniInfo

  const miniApply = (e: ReactPointerEvent<SVGSVGElement>) => {
    const info = miniInfoRef.current
    const { w, h } = sizeRef.current
    if (!info || !w || !h) return
    const rect = e.currentTarget.getBoundingClientRect()
    const mx = clamp(e.clientX - rect.left, 0, MINI_W)
    const my = clamp(e.clientY - rect.top, 0, MINI_H)
    const wx = (mx - info.ox) / info.scale
    const wy = (my - info.oy) / info.scale
    const vp = viewportRef.current
    cancelVpAnim()
    applyViewport({ x: w / 2 - wx * vp.k, y: h / 2 - wy * vp.k, k: vp.k })
  }

  const handleMiniPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    e.stopPropagation()
    e.preventDefault()
    cancelVpAnim()
    e.currentTarget.setPointerCapture(e.pointerId)
    miniDragRef.current = true
    miniApply(e)
  }

  const handleMiniPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!miniDragRef.current) return
    miniApply(e)
  }

  const handleMiniPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!miniDragRef.current) return
    miniDragRef.current = false
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
  }

  // ─── Imperative API (side panel interactions) ───

  useImperativeHandle(
    ref,
    () => ({
      focusCharacter: (id: string) => {
        if (!nodeByIdHas(nodesRef.current, id)) return
        setSelectedId(id)
        setPinnedHighlightLinkId(null)
        centerOnNode(id, undefined, true)
      },
      highlightRelation: (id: string | null) => setPinnedHighlightLinkId(id),
    }),
    [centerOnNode],
  )

  // ─── Derived interaction state ───

  const hasChapters = chapterNums.length > 0
  const chapterMin = hasChapters ? chapterNums[0] : 1
  const chapterMax = hasChapters ? chapterNums[chapterNums.length - 1] : 1

  const links = useMemo(
    () =>
      allLinks.filter((link) => {
        if (hiddenCategories.has(link.category)) return false
        if (timelineChapter !== null) {
          if (link.startChapter != null && link.startChapter > timelineChapter) return false
          if (link.endChapter != null && link.endChapter < timelineChapter) return false
        }
        return true
      }),
    [allLinks, hiddenCategories, timelineChapter],
  )
  const linkShapes = useMemo(() => buildEdgeShapes(nodes, positions, links), [nodes, positions, links])

  const adjacency = useMemo(() => {
    const map = new Map<string, Set<string>>()
    for (const link of allLinks) {
      let fromSet = map.get(link.source)
      if (!fromSet) {
        fromSet = new Set()
        map.set(link.source, fromSet)
      }
      fromSet.add(link.target)
      let toSet = map.get(link.target)
      if (!toSet) {
        toSet = new Set()
        map.set(link.target, toSet)
      }
      toSet.add(link.source)
    }
    return map
  }, [allLinks])

  const trimmedQuery = searchQuery.trim()
  const queryLower = trimmedQuery.toLowerCase()
  const searchMatches = useMemo(() => {
    if (!queryLower) return null
    const set = new Set<string>()
    for (const node of nodes) {
      if (node.name.toLowerCase().includes(queryLower)) set.add(node.id)
    }
    return set
  }, [nodes, queryLower])

  const searchResults = useMemo(() => {
    if (!queryLower) return []
    return nodes
      .filter((node) => node.name.toLowerCase().includes(queryLower))
      .sort((a, b) => {
        const aStart = a.name.toLowerCase().startsWith(queryLower) ? 0 : 1
        const bStart = b.name.toLowerCase().startsWith(queryLower) ? 0 : 1
        return aStart - bStart || a.name.localeCompare(b.name)
      })
      .slice(0, 8)
  }, [nodes, queryLower])

  const focusNodeId = hoveredNodeId ?? selectedId
  const highlightLinkId = hoveredLinkId ?? pinnedHighlightLinkId
  const highlightLink = highlightLinkId ? allLinks.find((link) => link.id === highlightLinkId) : undefined

  const activeNodeIds = useMemo<Set<string> | null>(() => {
    if (focusNodeId && nodeById.has(focusNodeId)) {
      const set = new Set<string>([focusNodeId])
      const neighbors = adjacency.get(focusNodeId)
      if (neighbors) for (const id of neighbors) set.add(id)
      if (highlightLink) {
        set.add(highlightLink.source)
        set.add(highlightLink.target)
      }
      return set
    }
    if (searchMatches) return searchMatches
    if (highlightLink) return new Set([highlightLink.source, highlightLink.target])
    return null
  }, [focusNodeId, nodeById, adjacency, highlightLink, searchMatches])

  const isLinkActive = (link: GraphLink): boolean => {
    if (highlightLinkId === link.id) return true
    if (focusNodeId && nodeById.has(focusNodeId)) {
      return link.source === focusNodeId || link.target === focusNodeId
    }
    if (searchMatches) return searchMatches.has(link.source) && searchMatches.has(link.target)
    if (activeNodeIds) return activeNodeIds.has(link.source) && activeNodeIds.has(link.target)
    return true
  }

  const labelsVisibleAtZoom = viewport.k >= 0.55
  const showLabel = (link: GraphLink): boolean => {
    if (highlightLinkId === link.id) return true
    if (activeNodeIds) return isLinkActive(link)
    return labelsVisibleAtZoom
  }

  const selectedChar = selectedId ? (charById.get(selectedId) ?? null) : null
  const selectedNode = selectedId ? nodeById.get(selectedId) : undefined
  const selectedRelations = useMemo(() => {
    if (!selectedId) return []
    return relations
      .filter((r) => r.characterAId === selectedId || r.characterBId === selectedId)
      .sort((a, b) => (b.intensity || 0) - (a.intensity || 0))
  }, [relations, selectedId])

  // ─── Handlers ───

  const openRelation = (relationId: string) => {
    const relation = relationById.get(relationId)
    if (!relation) return
    setPinnedHighlightLinkId(null)
    onEditRelation(relation)
  }

  const pickSearchResult = (id: string) => {
    setSelectedId(id)
    setPinnedHighlightLinkId(null)
    setSearchQuery('')
    setSearchFocused(false)
    centerOnNode(id, undefined, true)
  }

  const toggleCategory = (category: EdgeCategory) => {
    setHiddenCategories((prev) => {
      const next = new Set(prev)
      if (next.has(category)) next.delete(category)
      else next.add(category)
      return next
    })
  }

  const toggleTimelinePlay = () => {
    if (timelinePlaying) {
      setTimelinePlaying(false)
      return
    }
    if (!hasChapters) return
    if (timelineChapter === null || timelineChapter >= chapterMax) setTimelineChapter(chapterMin)
    setTimelinePlaying(true)
  }

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement
    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') return
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (e.key === '+' || e.key === '=') {
      e.preventDefault()
      zoomBy(1.2)
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault()
      zoomBy(1 / 1.2)
    } else if (e.key === '0') {
      e.preventDefault()
      resetZoom()
    } else if (e.key === 'f' || e.key === 'F') {
      e.preventDefault()
      fitView(true)
    } else if (e.key === 'Escape') {
      setSelectedId(null)
      setSearchQuery('')
      setPinnedHighlightLinkId(null)
    }
  }

  const selectedRoleColors =
    selectedChar?.role === 'major'
      ? { bg: 'var(--accent-gold)', fg: 'var(--canvas)' }
      : selectedChar?.role === 'minor'
        ? { bg: 'var(--accent-mist)', fg: 'var(--ink)' }
        : { bg: 'var(--canvas-mid)', fg: 'var(--ink-secondary)' }

  const selectedMeta = selectedChar
    ? [
        selectedChar.species?.trim(),
        selectedChar.gender?.trim(),
        t('outline.chapterCount', { n: selectedChar.chapterCount || 0 }),
      ]
        .filter(Boolean)
        .join(' · ')
    : ''

  const selectedDescription = selectedChar
    ? selectedChar.personality || selectedChar.background || selectedChar.motivation || ''
    : ''

  // Background dot grid follows the viewport with adaptive density.
  let gridGap = 26 * viewport.k
  while (gridGap < 16) gridGap *= 2
  while (gridGap > 72) gridGap /= 2
  const showSearchDropdown = searchFocused && queryLower.length > 0

  return (
    <div
      ref={containerRef}
      role="application"
      aria-label={t('pages.relationGraph')}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      className="relative flex-1 min-h-0 min-w-0 overflow-hidden bg-[var(--canvas)] outline-none select-none"
      style={{ touchAction: 'none' }}
    >
      {/* Infinite dot grid */}
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          backgroundImage: 'radial-gradient(circle, var(--hairline-light) 1px, transparent 1.2px)',
          backgroundSize: `${gridGap}px ${gridGap}px`,
          backgroundPosition: `${viewport.x}px ${viewport.y}px`,
        }}
      />

      <svg className="absolute inset-0 w-full h-full" style={{ display: 'block', touchAction: 'none' }}>
        <title>{t('pages.relationGraph')}</title>
        <defs>
          {(Object.keys(EDGE_COLORS) as EdgeCategory[]).map((category) => (
            <marker
              key={category}
              id={`rel-arrow-${category}`}
              viewBox="0 0 8 8"
              refX="7.2"
              refY="4"
              markerWidth="8"
              markerHeight="8"
              markerUnits="userSpaceOnUse"
              orient="auto"
            >
              <path d="M0.5,0.9 L7.4,4 L0.5,7.1 L2.2,4 Z" fill={EDGE_COLORS[category]} />
            </marker>
          ))}
          {(Object.keys(EDGE_COLORS) as EdgeCategory[]).map((category) => (
            <marker
              key={`${category}-start`}
              id={`rel-arrow-start-${category}`}
              viewBox="0 0 8 8"
              refX="0.5"
              refY="4"
              markerWidth="8"
              markerHeight="8"
              markerUnits="userSpaceOnUse"
              orient="auto"
            >
              <path d="M7.4,0.9 L0.4,4 L7.4,7.1 L5.7,4 Z" fill={EDGE_COLORS[category]} />
            </marker>
          ))}
        </defs>

        {/* Background hit area: pan + click-to-dismiss */}
        <rect
          x={0}
          y={0}
          width="100%"
          height="100%"
          fill="transparent"
          style={{ cursor: panning ? 'grabbing' : 'grab' }}
          onPointerDown={handleBackgroundPointerDown}
          onPointerMove={handleBackgroundPointerMove}
          onPointerUp={(e) => endBackgroundPan(e, true)}
          onPointerCancel={(e) => endBackgroundPan(e, false)}
        />

        <g transform={`translate(${viewport.x} ${viewport.y}) scale(${viewport.k})`}>
          {/* Edges */}
          <g>
            {links.map((link) => {
              const shape = linkShapes.get(link.id)
              if (!shape) return null
              const active = isLinkActive(link)
              const highlighted = highlightLinkId === link.id
              const opacity = activeNodeIds ? (active ? 1 : 0.08) : highlighted ? 1 : 0.72
              const width = 1.2 + link.intensity * 0.55 + (highlighted ? 0.9 : 0)
              const showStartArrow = link.direction === 'both' || link.direction === 'b_to_a'
              const showEndArrow = link.direction === 'both' || link.direction === 'a_to_b'
              return (
                // biome-ignore lint/a11y/noStaticElementInteractions: SVG edge group handles pointer clicks
                <g
                  key={link.id}
                  opacity={opacity}
                  style={{ cursor: 'pointer', transition: 'opacity 160ms ease' }}
                  onPointerEnter={() => setHoveredLinkId(link.id)}
                  onPointerLeave={() => setHoveredLinkId((prev) => (prev === link.id ? null : prev))}
                  onClick={(e) => {
                    e.stopPropagation()
                    openRelation(link.id)
                  }}
                >
                  <path d={shape.path} fill="none" stroke="transparent" strokeWidth={16} pointerEvents="stroke" />
                  <path
                    d={shape.path}
                    fill="none"
                    stroke={EDGE_COLORS[link.category]}
                    strokeWidth={width}
                    strokeLinecap="round"
                    strokeDasharray={link.dashed ? '7 5' : undefined}
                    markerStart={showStartArrow ? `url(#rel-arrow-start-${link.category})` : undefined}
                    markerEnd={showEndArrow ? `url(#rel-arrow-${link.category})` : undefined}
                    pointerEvents="none"
                    style={{ transition: 'stroke-width 120ms ease' }}
                  />
                </g>
              )
            })}
          </g>

          {/* Nodes */}
          <g>
            {nodes.map((node) => {
              const pos = positions[node.id]
              if (!pos) return null
              const selected = selectedId === node.id
              const active = activeNodeIds ? activeNodeIds.has(node.id) : true
              const opacity = activeNodeIds ? (active ? 1 : 0.18) : 1
              const colors = ROLE_COLORS[node.role]
              const borderColor = selected
                ? 'var(--accent-gold)'
                : node.role === 'major'
                  ? 'var(--accent-gold)'
                  : node.role === 'minor'
                    ? 'var(--accent-mist)'
                    : 'var(--hairline-light)'
              const borderOpacity = selected ? 1 : node.role === 'major' ? 0.55 : node.role === 'minor' ? 0.4 : 1
              const borderWidth = selected ? 1.8 : hoveredNodeId === node.id ? 1.5 : 1
              const avatarX = -node.width / 2 + 12 + 14
              const nameX = -node.width / 2 + 12 + 28 + 8
              const char = charById.get(node.id)
              return (
                // biome-ignore lint/a11y/useSemanticElements: SVG node group cannot be a <button>
                <g
                  key={node.id}
                  transform={`translate(${pos.x} ${pos.y})`}
                  opacity={opacity}
                  tabIndex={0}
                  role="button"
                  aria-label={node.name}
                  style={{
                    cursor: draggingNodeId === node.id ? 'grabbing' : 'grab',
                    transition: 'opacity 160ms ease',
                    filter: 'drop-shadow(0 3px 8px rgba(0, 0, 0, 0.2))',
                    outline: 'none',
                  }}
                  onPointerDown={(e) => handleNodePointerDown(e, node.id)}
                  onPointerMove={handleNodePointerMove}
                  onPointerUp={(e) => endNodeDrag(e, true)}
                  onPointerCancel={(e) => endNodeDrag(e, false)}
                  onPointerEnter={() => setHoveredNodeId(node.id)}
                  onPointerLeave={() => setHoveredNodeId((prev) => (prev === node.id ? null : prev))}
                  onDoubleClick={(e) => {
                    e.stopPropagation()
                    setSelectedId(node.id)
                    centerOnNode(node.id)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      e.stopPropagation()
                      setSelectedId(node.id)
                    }
                  }}
                >
                  <title>{`${node.name} · ${roleLabel(char?.role)} · ${t('outline.chapterCount', { n: node.chapterCount })}`}</title>
                  {selected && (
                    <rect
                      x={-node.width / 2 - 4}
                      y={-node.height / 2 - 4}
                      width={node.width + 8}
                      height={node.height + 8}
                      rx={13}
                      fill="none"
                      stroke="var(--accent-gold)"
                      strokeWidth={1.4}
                      opacity={0.85}
                    />
                  )}
                  <rect
                    x={-node.width / 2}
                    y={-node.height / 2}
                    width={node.width}
                    height={node.height}
                    rx={10}
                    fill="var(--canvas-elevated)"
                    stroke={borderColor}
                    strokeOpacity={borderOpacity}
                    strokeWidth={borderWidth}
                  />
                  <circle cx={avatarX} cy={0} r={14} fill={colors.fill} />
                  <text
                    x={avatarX}
                    y={0.5}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize={12}
                    fontWeight={600}
                    fill={colors.text}
                    fontFamily={SANS_FONT}
                    style={{ pointerEvents: 'none', userSelect: 'none' }}
                  >
                    {node.initial}
                  </text>
                  <text
                    x={nameX}
                    y={0.5}
                    dominantBaseline="central"
                    fontSize={13}
                    fontWeight={500}
                    fill="var(--ink)"
                    fontFamily={SANS_FONT}
                    style={{ pointerEvents: 'none', userSelect: 'none' }}
                  >
                    {node.displayName}
                  </text>
                </g>
              )
            })}
          </g>

          {/* Relation labels (above nodes so they stay readable) */}
          <g>
            {links.map((link) => {
              if (!showLabel(link)) return null
              const shape = linkShapes.get(link.id)
              if (!shape) return null
              const active = isLinkActive(link)
              const highlighted = highlightLinkId === link.id
              const opacity = activeNodeIds ? (active ? 1 : 0.12) : highlighted ? 1 : 0.9
              const label = link.relationType || '?'
              const pillW = estimateTextWidth(label, 10.5) + 16
              const pillH = 18
              return (
                // biome-ignore lint/a11y/noStaticElementInteractions: SVG label group handles pointer clicks
                <g
                  key={link.id}
                  transform={`translate(${shape.labelX} ${shape.labelY})`}
                  opacity={opacity}
                  style={{ cursor: 'pointer', transition: 'opacity 160ms ease' }}
                  onPointerEnter={() => setHoveredLinkId(link.id)}
                  onPointerLeave={() => setHoveredLinkId((prev) => (prev === link.id ? null : prev))}
                  onClick={(e) => {
                    e.stopPropagation()
                    openRelation(link.id)
                  }}
                >
                  <rect
                    x={-pillW / 2}
                    y={-pillH / 2}
                    width={pillW}
                    height={pillH}
                    rx={9}
                    fill="var(--canvas-card)"
                    stroke={highlighted ? EDGE_COLORS[link.category] : 'var(--hairline)'}
                    strokeWidth={highlighted ? 1.1 : 0.8}
                  />
                  <text
                    x={0}
                    y={0.5}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize={10.5}
                    fill={highlighted ? 'var(--ink)' : 'var(--ink-secondary)'}
                    fontFamily={SANS_FONT}
                    style={{ userSelect: 'none', pointerEvents: 'none' }}
                  >
                    {label}
                  </text>
                </g>
              )
            })}
          </g>
        </g>
      </svg>

      {/* Empty relations hint */}
      {relations.length === 0 && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none px-6">
          <div className="max-w-[380px] text-center text-[13px] leading-relaxed text-[var(--ink-mute)]">
            {t('relations.noRelations')}
          </div>
        </div>
      )}

      {/* Search + selected character detail */}
      <div data-canvas-overlay className="absolute top-3 left-3 w-[232px] flex flex-col gap-2 items-start">
        <div className="relative w-full">
          <div
            className="flex items-center gap-2 h-[34px] px-2.5 rounded-lg border border-[var(--hairline)] bg-[var(--canvas-card)] focus-within:border-[var(--accent-gold)] transition-colors"
            style={{ boxShadow: 'var(--shadow-pop)' }}
          >
            <Search className="w-3.5 h-3.5 text-[var(--ink-mute)] shrink-0" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setSearchFocused(false)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation()
                  setSearchQuery('')
                  e.currentTarget.blur()
                } else if (e.key === 'Enter') {
                  const first = searchResults[0]
                  if (first) pickSearchResult(first.id)
                }
              }}
              placeholder={t('relations.searchPlaceholder')}
              aria-label={t('relations.searchPlaceholder')}
              className="flex-1 min-w-0 bg-transparent border-none outline-none text-[12px] text-[var(--ink)] placeholder:text-[var(--ink-mute)] select-text"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label={t('common.dismiss')}
                className="w-4 h-4 flex items-center justify-center rounded border-none bg-transparent text-[var(--ink-mute)] cursor-pointer hover:text-[var(--ink)] p-0"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setSearchQuery('')}
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
          {showSearchDropdown && (
            <div
              className="absolute left-0 right-0 top-[38px] rounded-lg border border-[var(--hairline)] bg-[var(--canvas-card)] py-1 max-h-[224px] overflow-y-auto custom-scrollbar"
              style={{ boxShadow: 'var(--shadow-pop)' }}
            >
              {searchResults.length === 0 ? (
                <div className="px-3 py-2 text-[12px] text-[var(--ink-tertiary)]">{t('relations.searchNoMatch')}</div>
              ) : (
                searchResults.map((node) => {
                  const char = charById.get(node.id)
                  return (
                    <button
                      type="button"
                      key={node.id}
                      className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left bg-transparent border-none cursor-pointer hover:bg-[var(--canvas-mid)]"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => pickSearchResult(node.id)}
                    >
                      <span
                        className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-semibold shrink-0"
                        style={{ background: ROLE_COLORS[node.role].fill, color: ROLE_COLORS[node.role].text }}
                      >
                        {node.initial}
                      </span>
                      <span className="text-[12px] text-[var(--ink-secondary)] truncate flex-1">{node.name}</span>
                      <span className="text-[10px] text-[var(--ink-mute)] shrink-0">{roleLabel(char?.role)}</span>
                    </button>
                  )
                })
              )}
            </div>
          )}
        </div>

        {selectedChar && (
          <div
            className="w-full rounded-xl border border-[var(--hairline)] bg-[var(--canvas-card)] overflow-hidden select-text"
            style={{ boxShadow: 'var(--shadow-pop)' }}
          >
            <div className="p-3 pb-2.5">
              <div className="flex items-start gap-2.5">
                <span
                  className="w-9 h-9 rounded-full flex items-center justify-center text-[14px] font-semibold shrink-0"
                  style={{ background: selectedRoleColors.bg, color: selectedRoleColors.fg }}
                >
                  {selectedNode?.initial ?? Array.from(selectedChar.name || '?')[0]}
                </span>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[13.5px] font-medium text-[var(--ink)] truncate">{selectedChar.name}</span>
                    <span className="text-[9.5px] px-1.5 py-[1px] rounded-full shrink-0 bg-[var(--canvas-mid)] text-[var(--ink-secondary)]">
                      {roleLabel(selectedChar.role)}
                    </span>
                  </div>
                  <div className="text-[10.5px] text-[var(--ink-tertiary)] mt-0.5 truncate">{selectedMeta}</div>
                </div>
                <button
                  type="button"
                  aria-label={t('common.dismiss')}
                  onClick={() => setSelectedId(null)}
                  className="w-5 h-5 -mt-0.5 -mr-0.5 flex items-center justify-center rounded cursor-pointer border-none bg-transparent text-[var(--ink-mute)] hover:text-[var(--ink)] hover:bg-[var(--canvas-mid)] p-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              {selectedDescription && (
                <div
                  className="mt-2 text-[11.5px] leading-[1.55] text-[var(--ink-tertiary)]"
                  style={{
                    display: '-webkit-box',
                    WebkitLineClamp: 3,
                    WebkitBoxOrient: 'vertical',
                    overflow: 'hidden',
                  }}
                >
                  {selectedDescription}
                </div>
              )}
            </div>
            <div className="border-t border-[var(--hairline)] px-3 py-2.5">
              <div className="text-[10px] font-medium text-[var(--ink-mute)] tracking-[0.06em] uppercase mb-1.5">
                {t('relations.detailRelations')} · {selectedRelations.length}
              </div>
              {selectedRelations.length > 0 ? (
                <div className="flex flex-col gap-0.5 max-h-[168px] overflow-y-auto custom-scrollbar -mx-1 px-1">
                  {selectedRelations.map((relation) => {
                    const otherId =
                      relation.characterAId === selectedChar.id ? relation.characterBId : relation.characterAId
                    const other = charById.get(otherId)
                    const category = edgeCategory(relation.relationType)
                    const color = EDGE_COLORS[category]
                    const intensity = clamp(Math.round(relation.intensity || 3), 1, 5)
                    const direction = relation.direction || 'both'
                    const isSource = relation.characterAId === selectedChar.id
                    const arrow = direction === 'both' ? '↔' : (direction === 'a_to_b') === isSource ? '→' : '←'
                    const span =
                      relation.startChapter != null && relation.endChapter != null
                        ? t('relations.chapterRange', { a: relation.startChapter, b: relation.endChapter })
                        : relation.startChapter != null
                          ? t('relations.chapterFrom', { n: relation.startChapter })
                          : relation.endChapter != null
                            ? t('relations.chapterUntil', { n: relation.endChapter })
                            : ''
                    return (
                      <button
                        type="button"
                        key={relation.id}
                        className="flex items-center gap-2 px-1.5 py-1 rounded-md border-none bg-transparent cursor-pointer text-left hover:bg-[var(--canvas-mid)] transition-colors"
                        onMouseEnter={() => setPinnedHighlightLinkId(relation.id)}
                        onMouseLeave={() => setPinnedHighlightLinkId((prev) => (prev === relation.id ? null : prev))}
                        onClick={() => openRelation(relation.id)}
                      >
                        <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: color }} />
                        <span className="min-w-0 flex-1">
                          <span className="block text-[12px] text-[var(--ink-secondary)] truncate">
                            {arrow} {other?.name || otherId}
                          </span>
                          <span className="block text-[10px] text-[var(--ink-mute)] truncate">
                            {span ? `${relation.relationType} · ${span}` : relation.relationType}
                          </span>
                        </span>
                        <span className="flex items-center gap-[2px] shrink-0">
                          {[0, 1, 2, 3, 4].map((i) => (
                            <span
                              key={i}
                              className="w-[4px] h-[4px] rounded-full"
                              style={{ background: i < intensity ? color : 'var(--canvas-pop)' }}
                            />
                          ))}
                        </span>
                      </button>
                    )
                  })}
                </div>
              ) : (
                <div className="text-[11.5px] text-[var(--ink-mute)] py-1">{t('relations.listEmpty')}</div>
              )}
              <button
                type="button"
                onClick={() => onCreateRelation(selectedChar.id)}
                className="mt-2 w-full h-[28px] flex items-center justify-center gap-1 rounded-lg border border-dashed border-[var(--hairline-light)] bg-transparent text-[11.5px] text-[var(--ink-secondary)] cursor-pointer hover:border-[var(--accent-gold)] hover:text-[var(--accent-gold)] transition-colors"
              >
                <Plus className="w-3 h-3" /> {t('pages.newRelation')}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Minimap */}
      {miniInfo && nodes.length > 0 && (
        <div
          data-canvas-overlay
          className="absolute top-3 right-3 rounded-lg border border-[var(--hairline)] bg-[var(--canvas-card)] p-1.5"
          style={{ boxShadow: 'var(--shadow-pop)' }}
        >
          <svg
            width={MINI_W}
            height={MINI_H}
            role="img"
            aria-label={t('relations.minimap')}
            style={{ display: 'block', cursor: 'crosshair', touchAction: 'none' }}
            onPointerDown={handleMiniPointerDown}
            onPointerMove={handleMiniPointerMove}
            onPointerUp={handleMiniPointerUp}
            onPointerCancel={handleMiniPointerUp}
          >
            <defs>
              <clipPath id="rel-minimap-clip">
                <rect x={0} y={0} width={MINI_W} height={MINI_H} rx={4} />
              </clipPath>
            </defs>
            <g clipPath="url(#rel-minimap-clip)">
              {links.map((link) => {
                const from = positions[link.source]
                const to = positions[link.target]
                if (!from || !to) return null
                return (
                  <line
                    key={link.id}
                    x1={from.x * miniInfo.scale + miniInfo.ox}
                    y1={from.y * miniInfo.scale + miniInfo.oy}
                    x2={to.x * miniInfo.scale + miniInfo.ox}
                    y2={to.y * miniInfo.scale + miniInfo.oy}
                    stroke="var(--ink-mute)"
                    strokeWidth={0.6}
                    opacity={0.45}
                  />
                )
              })}
              {nodes.map((node) => {
                const p = positions[node.id]
                if (!p) return null
                const w = Math.max(3, node.width * miniInfo.scale)
                const h = Math.max(2.5, node.height * miniInfo.scale)
                const active = activeNodeIds ? activeNodeIds.has(node.id) : true
                return (
                  <rect
                    key={node.id}
                    x={p.x * miniInfo.scale + miniInfo.ox - w / 2}
                    y={p.y * miniInfo.scale + miniInfo.oy - h / 2}
                    width={w}
                    height={h}
                    rx={1.5}
                    fill={ROLE_COLORS[node.role].mini}
                    opacity={active ? 0.95 : 0.3}
                  />
                )
              })}
              {size.w > 0 && size.h > 0 && (
                <rect
                  x={(-viewport.x / viewport.k) * miniInfo.scale + miniInfo.ox}
                  y={(-viewport.y / viewport.k) * miniInfo.scale + miniInfo.oy}
                  width={(size.w / viewport.k) * miniInfo.scale}
                  height={(size.h / viewport.k) * miniInfo.scale}
                  fill="var(--accent-gold-soft-bg)"
                  stroke="var(--accent-gold)"
                  strokeWidth={1}
                  rx={2}
                />
              )}
            </g>
          </svg>
        </div>
      )}

      {/* Zoom toolbar */}
      <div
        data-canvas-overlay
        className="absolute bottom-3 left-3 flex items-center gap-0.5 p-1 rounded-lg border border-[var(--hairline)] bg-[var(--canvas-card)]"
        style={{ boxShadow: 'var(--shadow-pop)' }}
      >
        <ToolButton title={t('relations.zoomOut')} onClick={() => zoomBy(1 / 1.25)}>
          <ZoomOut className="w-4 h-4" />
        </ToolButton>
        <button
          type="button"
          title={t('relations.resetZoom')}
          onClick={resetZoom}
          className="min-w-[46px] h-7 px-1 rounded-md border-none bg-transparent text-[var(--ink-secondary)] text-[11px] font-mono cursor-pointer hover:bg-[var(--canvas-mid)] hover:text-[var(--ink)] transition-colors"
        >
          {Math.round(viewport.k * 100)}%
        </button>
        <ToolButton title={t('relations.zoomIn')} onClick={() => zoomBy(1.25)}>
          <ZoomIn className="w-4 h-4" />
        </ToolButton>
        <span className="w-px h-4 bg-[var(--hairline)] mx-0.5" />
        <ToolButton title={t('relations.fitView')} onClick={() => fitView(true)}>
          <Maximize2 className="w-3.5 h-3.5" />
        </ToolButton>
        <ToolButton title={panelOpen ? t('relations.hidePanel') : t('relations.showPanel')} onClick={onTogglePanel}>
          {panelOpen ? <PanelRightClose className="w-4 h-4" /> : <PanelRightOpen className="w-4 h-4" />}
        </ToolButton>
      </div>

      {/* Chapter timeline scrubber */}
      {hasChapters && (
        <div
          data-canvas-overlay
          className="absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-[var(--hairline)] bg-[var(--canvas-card)]"
          style={{ boxShadow: 'var(--shadow-pop)' }}
        >
          <button
            type="button"
            title={timelinePlaying ? t('relations.pauseTimeline') : t('relations.playTimeline')}
            aria-label={timelinePlaying ? t('relations.pauseTimeline') : t('relations.playTimeline')}
            onClick={toggleTimelinePlay}
            className="w-6 h-6 flex items-center justify-center rounded-md border-none bg-transparent text-[var(--ink-secondary)] cursor-pointer hover:bg-[var(--canvas-mid)] hover:text-[var(--ink)] transition-colors"
          >
            {timelinePlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
          </button>
          <span className="text-[11px] text-[var(--ink-secondary)] min-w-[58px] whitespace-nowrap font-mono">
            {timelineChapter === null
              ? t('relations.timelineAllChapters')
              : t('relations.timelineChapter', { n: timelineChapter })}
          </span>
          <input
            type="range"
            min={chapterMin}
            max={chapterMax}
            step={1}
            value={timelineChapter ?? chapterMax}
            aria-label={t('relations.timelineLabel')}
            onChange={(e) => {
              setTimelinePlaying(false)
              setTimelineChapter(parseInt(e.target.value, 10))
            }}
            className="range-slider w-[130px]"
          />
          <button
            type="button"
            onClick={() => {
              setTimelinePlaying(false)
              setTimelineChapter(null)
            }}
            className={`h-6 px-2 rounded-md border-none cursor-pointer text-[11px] transition-colors ${
              timelineChapter === null
                ? 'bg-[var(--accent-gold-soft-bg)] text-[var(--accent-gold)]'
                : 'bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--canvas-mid)] hover:text-[var(--ink)]'
            }`}
          >
            {t('relations.timelineAll')}
          </button>
        </div>
      )}

      {/* Interaction hint */}
      <div className="absolute top-3 left-1/2 -translate-x-1/2 pointer-events-none hidden xl:flex items-center px-2.5 py-1 rounded-full border border-[var(--hairline)] bg-[var(--canvas-soft)] text-[10px] text-[var(--ink-mute)] whitespace-nowrap opacity-80">
        {t('relations.canvasHint')}
      </div>

      {/* Legend with edge category filters */}
      <div
        data-canvas-overlay
        className="absolute bottom-3 right-3 bg-[var(--canvas-card)] border border-[var(--hairline)] rounded-lg p-2.5 text-[11px]"
        style={{ boxShadow: 'var(--shadow-pop)' }}
      >
        <div className="flex items-center gap-1.5 py-0.5 text-[var(--ink-secondary)]">
          <span className="w-2 h-2 rounded-full shrink-0" style={{ background: ROLE_COLORS.major.fill }} />
          {t('pages.roleMajor')}
        </div>
        <div className="flex items-center gap-1.5 py-0.5 text-[var(--ink-secondary)]">
          <span className="w-2 h-2 rounded-full shrink-0" style={{ background: ROLE_COLORS.minor.fill }} />
          {t('pages.roleMinor')}
        </div>
        <div className="flex items-center gap-1.5 py-0.5 text-[var(--ink-secondary)]">
          <span className="w-2 h-2 rounded-full shrink-0" style={{ background: ROLE_COLORS.extra.fill }} />
          {t('pages.roleExtra')}
        </div>
        <div className="my-1.5 h-px bg-[var(--hairline)]" />
        {(['pos', 'neg', 'neutral'] as const).map((category) => {
          const label =
            category === 'pos'
              ? t('pages.legendRelationPos')
              : category === 'neg'
                ? t('pages.legendRelationNeg')
                : t('pages.legendRelationNeutral')
          const off = hiddenCategories.has(category)
          return (
            <button
              key={category}
              type="button"
              aria-pressed={!off}
              onClick={() => toggleCategory(category)}
              className={`w-full flex items-center gap-1.5 py-0.5 bg-transparent border-none cursor-pointer text-left px-0 hover:text-[var(--ink)] ${
                off ? 'text-[var(--ink-mute)]' : 'text-[var(--ink-secondary)]'
              }`}
            >
              <span
                className="w-3 h-[2px] shrink-0 rounded-full"
                style={{ background: EDGE_COLORS[category], opacity: off ? 0.25 : 1 }}
              />
              <span className={off ? 'line-through' : undefined}>{label}</span>
            </button>
          )
        })}
        <div className="text-[10px] text-[var(--ink-mute)] mt-1 pt-1 border-t border-[var(--hairline)]">
          {t('pages.legendWeight')}
        </div>
      </div>
    </div>
  )
})

function nodeByIdHas(nodes: GraphNode[], id: string): boolean {
  return nodes.some((node) => node.id === id)
}
