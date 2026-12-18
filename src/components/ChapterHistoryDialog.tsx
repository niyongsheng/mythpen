import { History, Loader, RotateCcw, Save, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useT } from '@/hooks/useT'
import { useToast } from '@/hooks/useToast'
import { chaptersApi, chapterVersionsApi } from '@/lib/api'
import { formatChapterTitle } from '@/lib/chapterTitle'
import { flushEditorSave } from '@/lib/editorSave'
import { computeTextDiff, type DiffSegment } from '@/lib/textDiff'
import { useChapterStore } from '@/stores/useChapterStore'
import type { ChapterVersion } from '@/types'

interface ChapterHistoryDialogProps {
  project: string
  chapterNum: number
  chapterTitle: string
  volumeId?: number
  onClose: () => void
}

const SOURCE_BADGE: Record<string, { bg: string; fg: string }> = {
  manual: { bg: 'var(--accent-gold-soft-bg)', fg: 'var(--accent-gold)' },
  'ai-polish': { bg: 'var(--info-soft)', fg: 'var(--info)' },
  'ai-continue': { bg: 'var(--info-soft)', fg: 'var(--info)' },
  'ai-edit': { bg: 'var(--info-soft)', fg: 'var(--info)' },
  restore: { bg: 'var(--warning-soft)', fg: 'var(--warning)' },
}

function formatTimestamp(value: string): string {
  if (!value) return ''
  const iso = value.includes('T') ? value : `${value.replace(' ', 'T')}Z`
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return value
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function ChapterHistoryDialog({
  project,
  chapterNum,
  chapterTitle,
  volumeId,
  onClose,
}: ChapterHistoryDialogProps) {
  const { t } = useT()
  const showToast = useToast((s) => s.show)

  const [loading, setLoading] = useState(true)
  const [currentContent, setCurrentContent] = useState('')
  const [versions, setVersions] = useState<ChapterVersion[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<ChapterVersion | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [busy, setBusy] = useState<'snapshot' | 'restore' | null>(null)
  const [confirmRestore, setConfirmRestore] = useState(false)
  const [error, setError] = useState('')
  const detailCacheRef = useRef(new Map<string, ChapterVersion>())

  const sourceLabel = useCallback(
    (source: string) => {
      switch (source) {
        case 'manual':
          return t('history.sourceManual')
        case 'ai-polish':
          return t('history.sourceAiPolish')
        case 'ai-continue':
          return t('history.sourceAiContinue')
        case 'ai-edit':
          return t('history.sourceAiEdit')
        case 'restore':
          return t('history.sourceRestore')
        default:
          return t('history.sourceAuto')
      }
    },
    [t],
  )

  const fetchCurrent = useCallback(async () => {
    const chapter = await chaptersApi.get(project, chapterNum, volumeId)
    setCurrentContent(chapter.content || '')
    return chapter.content || ''
  }, [project, chapterNum, volumeId])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        // Make sure unsaved editor text becomes the current version first.
        await flushEditorSave()
        const [, list] = await Promise.all([fetchCurrent(), chapterVersionsApi.list(project, chapterNum)])
        if (cancelled) return
        setVersions(list)
        setSelectedId(list[0]?.id ?? null)
      } catch (e) {
        if (!cancelled) setError((e as Error).message || t('history.loadFailed'))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [project, chapterNum, fetchCurrent, t])

  useEffect(() => {
    if (!selectedId) {
      setDetail(null)
      return
    }
    const cached = detailCacheRef.current.get(selectedId)
    if (cached) {
      setDetail(cached)
      setDetailLoading(false)
      return
    }
    let cancelled = false
    setDetailLoading(true)
    chapterVersionsApi
      .get(project, selectedId)
      .then((version) => {
        if (cancelled) return
        detailCacheRef.current.set(version.id, version)
        setDetail(version)
        setDetailLoading(false)
      })
      .catch((e) => {
        if (cancelled) return
        setError((e as Error).message || t('history.loadFailed'))
        setDetailLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [selectedId, project, t])

  const diffRows = useMemo(() => {
    if (!detail || detail.content === undefined) return null
    return computeTextDiff(detail.content || '', currentContent)
  }, [detail, currentContent])

  const diffRowKeys = useMemo(() => {
    if (!diffRows) return []
    const seen = new Map<string, number>()
    return diffRows.map((row) => {
      const base = `${row.type}|${row.oldText ?? ''}|${row.newText ?? ''}`
      const count = seen.get(base) ?? 0
      seen.set(base, count + 1)
      return `${base}#${count}`
    })
  }, [diffRows])

  const isIdentical = detail?.content !== undefined && (detail.content || '') === currentContent

  const handleSnapshot = async () => {
    if (busy) return
    setBusy('snapshot')
    setError('')
    try {
      await flushEditorSave()
      const freshContent = await fetchCurrent()
      if (!freshContent.trim()) {
        setError(t('history.snapshotEmpty'))
        setBusy(null)
        return
      }
      const created = await chapterVersionsApi.create(project, chapterNum)
      const [list, full] = await Promise.all([
        chapterVersionsApi.list(project, chapterNum),
        chapterVersionsApi.get(project, created.id),
      ])
      detailCacheRef.current.set(full.id, full)
      setVersions(list)
      setSelectedId(created.id)
      setDetail(full)
      showToast(t('history.snapshotSaved'), 'success')
    } catch (e) {
      setError((e as Error).message || t('history.snapshotFailed'))
    }
    setBusy(null)
  }

  const handleRestore = async () => {
    if (!detail || busy) return
    setBusy('restore')
    setError('')
    try {
      await flushEditorSave()
      await chapterVersionsApi.restore(project, detail.id)
      await useChapterStore.getState().loadChapterContent(project, chapterNum, volumeId)
      showToast(t('history.restored'), 'success')
      onClose()
    } catch (e) {
      setError((e as Error).message || t('history.restoreFailed'))
      setBusy(null)
      setConfirmRestore(false)
    }
  }

  const renderSegments = (segments: DiffSegment[], side: 'old' | 'new') => {
    let offset = 0
    return segments.map((segment) => {
      const key = `${segment.type}:${offset}`
      offset += segment.text.length
      const visible = side === 'old' ? segment.type !== 'ins' : segment.type !== 'del'
      if (!visible) return null
      const marked = side === 'old' ? segment.type === 'del' : segment.type === 'ins'
      const bg = side === 'old' ? 'rgba(200, 74, 74, 0.26)' : 'rgba(76, 175, 125, 0.28)'
      return (
        <span
          key={key}
          style={marked ? { background: bg, borderRadius: 2 } : undefined}
          className={marked && side === 'old' ? 'line-through' : undefined}
        >
          {segment.text}
        </span>
      )
    })
  }

  const lineBase = {
    fontFamily: 'var(--font-editor)',
    fontSize: 13.5,
    lineHeight: 1.75,
  } as const

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: modal backdrop click closes the dialog
    <div
      className="fixed inset-0 z-[300] bg-black/60 flex items-center justify-center p-4"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="w-[960px] max-w-[95vw] h-[640px] max-h-[88vh] bg-[var(--canvas-card)] border border-[var(--hairline-light)] rounded-xl shadow-2xl flex flex-col overflow-hidden"
        role="dialog"
        aria-modal="true"
      >
        <div className="flex items-center gap-2.5 px-5 h-12 border-b border-[var(--hairline)] shrink-0">
          <History className="w-4 h-4 text-[var(--accent-gold)] shrink-0" />
          <h3 className="font-display text-[17px] font-semibold shrink-0">{t('history.title')}</h3>
          <span className="text-[12px] text-[var(--ink-tertiary)] truncate">
            {formatChapterTitle(chapterNum, chapterTitle, t)}
          </span>
          <button
            type="button"
            aria-label={t('common.dismiss')}
            onClick={onClose}
            className="ml-auto w-7 h-7 flex items-center justify-center rounded-md border-none bg-transparent text-[var(--ink-tertiary)] cursor-pointer hover:bg-[var(--canvas-mid)] hover:text-[var(--ink)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex flex-1 min-h-0">
          <aside className="w-[236px] shrink-0 border-r border-[var(--hairline)] p-3 flex flex-col min-h-0">
            <button
              type="button"
              onClick={handleSnapshot}
              disabled={busy !== null || loading}
              className="w-full h-[32px] shrink-0 flex items-center justify-center gap-1.5 rounded-lg border border-[var(--hairline-light)] bg-[var(--canvas-elevated)] text-[12px] text-[var(--ink)] cursor-pointer hover:bg-[var(--canvas-mid)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {busy === 'snapshot' ? <Loader className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              {t('history.snapshotNow')}
            </button>

            <div className="mt-2.5 flex-1 overflow-y-auto custom-scrollbar -mx-1 px-1">
              {loading ? (
                <div className="flex items-center justify-center py-8 text-[var(--ink-mute)]">
                  <Loader className="w-4 h-4 animate-spin" />
                </div>
              ) : versions.length === 0 ? (
                <div className="text-[11.5px] leading-relaxed text-[var(--ink-mute)] px-1 py-2">
                  {t('history.empty')}
                </div>
              ) : (
                <div className="flex flex-col gap-0.5">
                  {versions.map((version) => {
                    const selected = version.id === selectedId
                    const badge = SOURCE_BADGE[version.source] || SOURCE_BADGE.manual
                    return (
                      <button
                        type="button"
                        key={version.id}
                        onClick={() => {
                          setSelectedId(version.id)
                          setConfirmRestore(false)
                          setError('')
                        }}
                        className={`w-full text-left px-2 py-1.5 rounded-lg border-none cursor-pointer transition-colors ${
                          selected ? 'bg-[var(--canvas-mid)]' : 'bg-transparent hover:bg-[var(--canvas-elevated)]'
                        }`}
                      >
                        <div className="flex items-center gap-1.5">
                          <span
                            className="text-[9.5px] px-1.5 py-[1px] rounded-full shrink-0"
                            style={{ background: badge.bg, color: badge.fg }}
                          >
                            {sourceLabel(version.source)}
                          </span>
                        </div>
                        <div className="mt-1 text-[10px] font-mono text-[var(--ink-mute)] whitespace-nowrap">
                          {formatTimestamp(version.createdAt)} · {version.wordCount.toLocaleString()}{' '}
                          {t('editor.words')}
                        </div>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          </aside>

          <section className="flex-1 flex flex-col min-w-0 min-h-0">
            {versions.length === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center gap-2 text-[var(--ink-tertiary)] px-8 text-center">
                <History className="w-8 h-8 opacity-30" />
                <p className="text-[13px] leading-relaxed max-w-[340px]">{t('history.empty')}</p>
              </div>
            ) : (
              <>
                <div className="flex items-center gap-2 px-4 py-2.5 border-b border-[var(--hairline)] shrink-0">
                  <div className="flex items-center gap-3 text-[10.5px] text-[var(--ink-mute)] min-w-0">
                    <span className="inline-flex items-center gap-1 shrink-0">
                      <span
                        className="w-2.5 h-2.5 rounded-sm inline-block"
                        style={{ background: 'var(--error-soft)', border: '1px solid var(--error)' }}
                      />
                      {t('history.oldLabel')}
                    </span>
                    <span className="inline-flex items-center gap-1 shrink-0">
                      <span
                        className="w-2.5 h-2.5 rounded-sm inline-block"
                        style={{ background: 'var(--success-soft)', border: '1px solid var(--success)' }}
                      />
                      {t('history.newLabel')}
                    </span>
                  </div>
                  <div className="ml-auto flex items-center gap-2 shrink-0">
                    {isIdentical ? (
                      <span className="text-[11px] text-[var(--ink-mute)]">{t('history.identical')}</span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmRestore(true)}
                        disabled={busy !== null || detailLoading || !detail}
                        className="h-7 px-3 inline-flex items-center gap-1.5 rounded-lg border-none bg-[var(--accent-gold)] text-[var(--canvas)] text-[12px] font-medium cursor-pointer hover:bg-[var(--accent-gold-soft)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                      >
                        {busy === 'restore' ? (
                          <Loader className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <RotateCcw className="w-3.5 h-3.5" />
                        )}
                        {t('history.restore')}
                      </button>
                    )}
                  </div>
                </div>

                {confirmRestore && !isIdentical && (
                  <div className="flex items-center gap-2 px-4 py-2 bg-[var(--warning-soft)] border-b border-[var(--hairline)] shrink-0">
                    <span className="text-[11.5px] text-[var(--warning)] leading-snug">
                      {t('history.restoreConfirm')}
                    </span>
                    <div className="ml-auto flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => setConfirmRestore(false)}
                        disabled={busy === 'restore'}
                        className="h-6 px-2.5 rounded-md border border-[var(--hairline-light)] bg-transparent text-[var(--ink-secondary)] text-[11px] cursor-pointer hover:bg-[var(--canvas-mid)] disabled:opacity-50"
                      >
                        {t('common.cancel')}
                      </button>
                      <button
                        type="button"
                        onClick={handleRestore}
                        disabled={busy === 'restore'}
                        className="h-6 px-2.5 rounded-md border-none bg-[var(--error)] text-white text-[11px] font-medium cursor-pointer hover:opacity-90 disabled:opacity-50 inline-flex items-center gap-1"
                      >
                        {busy === 'restore' && <Loader className="w-3 h-3 animate-spin" />}
                        {t('history.restoreConfirmBtn')}
                      </button>
                    </div>
                  </div>
                )}

                {error && (
                  <div className="px-4 py-2 bg-[var(--error-soft)] text-[11.5px] text-[var(--error)] border-b border-[var(--hairline)] shrink-0">
                    {error}
                  </div>
                )}

                <div className="flex-1 overflow-y-auto custom-scrollbar p-3 bg-[var(--canvas)] min-h-0">
                  {detailLoading || !diffRows ? (
                    <div className="flex items-center justify-center py-10 text-[var(--ink-mute)]">
                      <Loader className="w-4 h-4 animate-spin" />
                    </div>
                  ) : (
                    <div className="flex flex-col gap-0.5">
                      {diffRows.map((row, index) => {
                        const rowKey = diffRowKeys[index]
                        if (row.type === 'equal') {
                          return (
                            <div
                              key={rowKey}
                              className="flex gap-2 px-2 py-[1px] text-[var(--ink-tertiary)]"
                              style={lineBase}
                            >
                              <span className="select-none shrink-0 w-3 text-center opacity-40">·</span>
                              <div className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                                {row.oldText || '\u00A0'}
                              </div>
                            </div>
                          )
                        }
                        if (row.type === 'delete') {
                          return (
                            <div
                              key={rowKey}
                              className="flex gap-2 px-2 py-[1px] rounded-sm"
                              style={{ ...lineBase, background: 'var(--error-soft)', color: 'var(--ink)' }}
                            >
                              <span className="select-none shrink-0 w-3 text-center text-[var(--error)]">-</span>
                              <div className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                                {row.oldText || '\u00A0'}
                              </div>
                            </div>
                          )
                        }
                        if (row.type === 'insert') {
                          return (
                            <div
                              key={rowKey}
                              className="flex gap-2 px-2 py-[1px] rounded-sm"
                              style={{ ...lineBase, background: 'var(--success-soft)', color: 'var(--ink)' }}
                            >
                              <span className="select-none shrink-0 w-3 text-center text-[var(--success)]">+</span>
                              <div className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                                {row.newText || '\u00A0'}
                              </div>
                            </div>
                          )
                        }
                        return (
                          <div key={rowKey} className="flex flex-col">
                            <div
                              className="flex gap-2 px-2 py-[1px] rounded-t-sm"
                              style={{ ...lineBase, background: 'var(--error-soft)', color: 'var(--ink)' }}
                            >
                              <span className="select-none shrink-0 w-3 text-center text-[var(--error)]">-</span>
                              <div className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                                {renderSegments(row.segments || [], 'old')}
                              </div>
                            </div>
                            <div
                              className="flex gap-2 px-2 py-[1px] rounded-b-sm"
                              style={{ ...lineBase, background: 'var(--success-soft)', color: 'var(--ink)' }}
                            >
                              <span className="select-none shrink-0 w-3 text-center text-[var(--success)]">+</span>
                              <div className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                                {renderSegments(row.segments || [], 'new')}
                              </div>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
