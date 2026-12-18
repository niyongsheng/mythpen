import { HeartHandshake, Link2, Loader, Plus, RefreshCcw, Sparkles, Users } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { RelationCanvas, type RelationCanvasHandle } from '@/components/RelationCanvas'
import { SimpleCreateDialog } from '@/components/SimpleCreateDialog'
import { useDataRefresh } from '@/hooks/useDataRefresh'
import { useT } from '@/hooks/useT'
import { track } from '@/lib/analytics'
import { aiApi, chaptersApi, extractAIJsonArray, getAIResponseText, relationsApi } from '@/lib/api'
import { projectProps } from '@/lib/projectIdentity'
import { useCharacters, useProjectName, useRelations } from '@/lib/useProjectData'
import type { CharacterRelation } from '@/types'

const INTENSITY_RANGE = { type: 'range', min: 1, max: 5, step: 1 } as const

const ROLE_ORDER: Record<string, number> = { major: 0, minor: 1, extra: 2 }

export function Relations() {
  const { data: characters, loading: charsLoading } = useCharacters()
  const { data: relations, loading: relsLoading, reload: reloadRels } = useRelations()
  const { t } = useT()
  const project = useProjectName()
  const [chapterNums, setChapterNums] = useState<number[]>([])
  const loadChapterNums = useCallback(() => {
    if (!project) {
      setChapterNums([])
      return
    }
    chaptersApi
      .list(project, true)
      .then((list) => setChapterNums(list.map((c) => c.num).sort((a, b) => a - b)))
      .catch(() => {})
  }, [project])
  useEffect(() => {
    setChapterNums([])
    loadChapterNums()
  }, [loadChapterNums])
  useDataRefresh(['relation', 'chapter'], () => {
    reloadRels()
    loadChapterNums()
  })
  const [layoutSeed, setLayoutSeed] = useState(0)
  const [relayouting, setRelayouting] = useState(false)
  const [organizing, setOrganizing] = useState(false)
  const [orgMsg, setOrgMsg] = useState('')
  const [creatingRelation, setCreatingRelation] = useState(false)
  const [createPrefillCharId, setCreatePrefillCharId] = useState<string | null>(null)
  const [editingRelation, setEditingRelation] = useState<CharacterRelation | null>(null)
  const [panelOpen, setPanelOpen] = useState(true)
  const canvasRef = useRef<RelationCanvasHandle | null>(null)

  const loading = charsLoading || relsLoading
  const chars = characters || []
  const rels = relations || []

  const characterOptions = useMemo(
    () =>
      [...chars]
        .sort(
          (a, b) =>
            (ROLE_ORDER[a.role || 'extra'] ?? 3) - (ROLE_ORDER[b.role || 'extra'] ?? 3) || a.name.localeCompare(b.name),
        )
        .map((c) => ({ value: c.id, label: c.name })),
    [chars],
  )

  // Re-layout is synchronous — spin the icon briefly so the click gives feedback.
  useEffect(() => {
    if (!relayouting) return
    const frame = requestAnimationFrame(() => setLayoutSeed((s) => s + 1))
    const timer = window.setTimeout(() => setRelayouting(false), 500)
    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(timer)
    }
  }, [relayouting])

  const handleRelayout = useCallback(() => setRelayouting(true), [])

  const handleOrganize = async () => {
    if (!project) return
    setOrganizing(true)
    setOrgMsg('')
    try {
      const charList = chars
        .map((c: any) => {
          const role =
            c.role === 'major'
              ? t('pages.roleMajor')
              : c.role === 'minor'
                ? t('pages.roleMinor')
                : c.role === 'extra'
                  ? t('pages.roleExtra')
                  : t('characters.roleUnset')
          return `${c.name}（${role}）`
        })
        .join('、')
      const existingRels = rels
        .map((r: any) => {
          const a = chars.find((c: any) => c.id === r.characterAId)?.name || r.characterAId
          const b = chars.find((c: any) => c.id === r.characterBId)?.name || r.characterBId
          return `${a} → ${b}: ${r.relationType}`
        })
        .join('\n')

      const res = await aiApi.chat(
        [
          {
            role: 'system',
            content: t('relations.aiPrompt'),
          },
          {
            role: 'user',
            content: t('relations.userPrompt', {
              charList,
              existingRels: existingRels || t('relations.existingRelations'),
            }),
          },
        ],
        project,
      )
      const text = getAIResponseText(res)
      const suggestions = extractAIJsonArray(text)
      if (!suggestions) {
        setOrgMsg(t('relations.aiNoSuggestion'))
        setOrganizing(false)
        return
      }
      let created = 0

      const charMap = new Map(chars.map((c: any) => [c.name, c]))
      const existingPairs = new Set(rels.map((r: any) => [r.characterAId, r.characterBId].sort().join(':')))
      const createOps = []
      for (const s of suggestions) {
        // Accept the documented schema plus common model variants. The task
        // prompt can be localized, so relying on one field spelling made the
        // feature silently create nothing when the model answered differently.
        const aName = s.character_a_name ?? s.character_a ?? s.characterA ?? s.a
        const bName = s.character_b_name ?? s.character_b ?? s.characterB ?? s.b
        const relationType = s.relation_type ?? s.relationType ?? s.type
        const a = charMap.get(aName)
        const b = charMap.get(bName)
        if (!a || !b || !relationType) continue
        const pairKey = [a.id, b.id].sort().join(':')
        if (existingPairs.has(pairKey)) continue
        existingPairs.add(pairKey)
        createOps.push(
          relationsApi.create(project, {
            character_a_id: a.id,
            character_b_id: b.id,
            relation_type: String(relationType),
            description: s.description || '',
            intensity: Math.max(1, Math.min(5, parseInt(s.intensity, 10) || 3)),
          }),
        )
      }
      const results = await Promise.all(createOps)
      created = results.length
      if (created > 0) {
        track('entity_created', { entity_type: 'relation', source: 'ai', count: created, ...projectProps(project) })
      }
      await reloadRels()
      setOrgMsg(created > 0 ? t('relations.createdCount', { n: created }) : t('relations.aiNoNewRelations'))
    } catch (e) {
      console.error('AI organize failed:', e)
      setOrgMsg(t('relations.aiError'))
    }
    setOrganizing(false)
  }

  const directionOptions = [
    { value: 'both', label: t('relations.directionBoth') },
    { value: 'a_to_b', label: t('relations.directionAToB') },
    { value: 'b_to_a', label: t('relations.directionBToA') },
  ]

  const parseChapterValue = (raw?: string): number | null => {
    const trimmed = (raw || '').trim()
    if (!trimmed) return null
    const n = parseInt(trimmed, 10)
    if (!Number.isFinite(n) || n < 1 || String(n) !== trimmed.replace(/^0+(?=\d)/, '')) {
      throw new Error(t('relations.chapterNumberError'))
    }
    return n
  }

  const parseRelationTime = (vals: Record<string, string>) => {
    const startChapter = parseChapterValue(vals.start_chapter)
    const endChapter = parseChapterValue(vals.end_chapter)
    if (startChapter !== null && endChapter !== null && startChapter > endChapter) {
      throw new Error(t('relations.chapterRangeError'))
    }
    return {
      direction: vals.direction === 'a_to_b' || vals.direction === 'b_to_a' ? vals.direction : 'both',
      start_chapter: startChapter,
      end_chapter: endChapter,
    }
  }

  const relationArrow = (direction: string | undefined) =>
    direction === 'a_to_b' ? '→' : direction === 'b_to_a' ? '←' : '↔'

  if (loading) {
    return <div className="flex-1 flex items-center justify-center text-[var(--ink-mute)]">{t('common.loading')}</div>
  }

  if (chars.length === 0) {
    return (
      <>
        <div className="page-header">
          <h2 className="flex items-center gap-2">
            <HeartHandshake className="w-5 h-5" /> {t('pages.relationGraph')}
          </h2>
        </div>
        <div className="flex-1 flex flex-col items-center justify-center text-[var(--ink-tertiary)] gap-3">
          <Users className="w-12 h-12 opacity-30" />
          <p className="text-[15px]">{t('relations.noCharacters')}</p>
        </div>
      </>
    )
  }

  const relationName = (id: string) => chars.find((c) => c.id === id)?.name || id
  const sortedByChapter = [...chars].sort((a, b) => (b.chapterCount || 0) - (a.chapterCount || 0))
  const relTypeCount = new Map<string, number>()
  rels.forEach((r: any) => {
    relTypeCount.set(r.relationType, (relTypeCount.get(r.relationType) || 0) + 1)
  })
  const sortedRelTypes = [...relTypeCount.entries()].sort((a, b) => b[1] - a[1])

  return (
    <>
      <div className="page-header">
        <h2 className="flex items-center gap-2">
          <HeartHandshake className="w-5 h-5" /> {t('pages.relationGraph')}
        </h2>
        <div className="page-header-actions">
          <button
            type="button"
            className="btn-primary flex items-center gap-1.5"
            style={{ height: 30, padding: '0 14px' }}
            onClick={() => {
              setCreatePrefillCharId(null)
              setCreatingRelation(true)
            }}
          >
            <Plus className="w-3.5 h-3.5" /> {t('pages.newRelation')}
          </button>
          <button
            type="button"
            className="btn-secondary flex items-center gap-1.5 disabled:opacity-60 disabled:cursor-not-allowed"
            style={{ height: 30, padding: '0 14px' }}
            onClick={handleRelayout}
            disabled={relayouting}
          >
            <RefreshCcw className={`w-3.5 h-3.5 ${relayouting ? 'animate-spin' : ''}`} /> {t('pages.reLayout')}
          </button>
        </div>
      </div>

      {creatingRelation && (
        <SimpleCreateDialog
          title={`+ ${t('pages.newRelation')}`}
          fields={[
            {
              key: 'character_a_id',
              label: t('relations.characterA'),
              type: 'select',
              required: true,
              options: characterOptions,
            },
            {
              key: 'character_b_id',
              label: t('relations.characterB'),
              type: 'select',
              required: true,
              options: characterOptions,
            },
            {
              key: 'relation_type',
              label: t('relations.relationType'),
              required: true,
              placeholder: t('relations.relationTypePlaceholder'),
            },
            {
              key: 'direction',
              label: t('relations.directionField'),
              type: 'select',
              options: directionOptions,
            },
            {
              key: 'description',
              label: t('relations.descriptionField'),
              type: 'textarea',
            },
            {
              key: 'intensity',
              label: t('relations.intensityField'),
              ...INTENSITY_RANGE,
            },
            {
              key: 'start_chapter',
              label: t('relations.startChapterField'),
              type: 'number',
              placeholder: t('relations.chapterPlaceholder'),
            },
            {
              key: 'end_chapter',
              label: t('relations.endChapterField'),
              type: 'number',
              placeholder: t('relations.chapterPlaceholder'),
            },
          ]}
          initialValues={{
            intensity: '3',
            direction: 'both',
            ...(createPrefillCharId ? { character_a_id: createPrefillCharId } : {}),
          }}
          onSubmit={async (vals) => {
            if (vals.character_a_id === vals.character_b_id) {
              throw new Error(t('relations.sameCharacterError'))
            }
            await relationsApi.create(project, {
              character_a_id: vals.character_a_id,
              character_b_id: vals.character_b_id,
              relation_type: vals.relation_type.trim(),
              description: vals.description || '',
              intensity: parseInt(vals.intensity, 10) || 3,
              ...parseRelationTime(vals),
            })
            track('entity_created', { entity_type: 'relation', source: 'manual', ...projectProps(project) })
            await reloadRels()
          }}
          onClose={() => {
            setCreatingRelation(false)
            setCreatePrefillCharId(null)
          }}
        />
      )}

      {editingRelation && (
        <SimpleCreateDialog
          title={`${t('common.edit')}「${relationName(editingRelation.characterAId)} ${relationArrow(editingRelation.direction)} ${relationName(editingRelation.characterBId)}」`}
          fields={[
            {
              key: 'relation_type',
              label: t('relations.relationType'),
              required: true,
              placeholder: t('relations.relationType'),
            },
            {
              key: 'direction',
              label: t('relations.directionField'),
              type: 'select',
              options: directionOptions,
            },
            {
              key: 'description',
              label: t('relations.descriptionField'),
              type: 'textarea',
            },
            {
              key: 'intensity',
              label: t('relations.intensityField'),
              ...INTENSITY_RANGE,
            },
            {
              key: 'start_chapter',
              label: t('relations.startChapterField'),
              type: 'number',
              placeholder: t('relations.chapterPlaceholder'),
            },
            {
              key: 'end_chapter',
              label: t('relations.endChapterField'),
              type: 'number',
              placeholder: t('relations.chapterPlaceholder'),
            },
          ]}
          initialValues={{
            relation_type: editingRelation.relationType || '',
            direction: editingRelation.direction || 'both',
            description: editingRelation.description || '',
            intensity: String(editingRelation.intensity || 3),
            start_chapter: editingRelation.startChapter != null ? String(editingRelation.startChapter) : '',
            end_chapter: editingRelation.endChapter != null ? String(editingRelation.endChapter) : '',
          }}
          submitLabel={t('common.save')}
          onDelete={async () => {
            await relationsApi.remove(project, editingRelation.id)
            await reloadRels()
          }}
          deleteName={`${relationName(editingRelation.characterAId)} ↔ ${relationName(editingRelation.characterBId)}`}
          onSubmit={async (vals) => {
            await relationsApi.update(project, editingRelation.id, {
              relation_type: vals.relation_type,
              description: vals.description,
              intensity: parseInt(vals.intensity, 10) || 3,
              ...parseRelationTime(vals),
            })
            await reloadRels()
          }}
          onClose={() => setEditingRelation(null)}
        />
      )}

      <div className="flex flex-1 min-h-0">
        <RelationCanvas
          ref={canvasRef}
          chars={chars}
          relations={rels}
          project={project}
          layoutSeed={layoutSeed}
          chapterNums={chapterNums}
          onEditRelation={setEditingRelation}
          onCreateRelation={(charId) => {
            setCreatePrefillCharId(charId)
            setCreatingRelation(true)
          }}
          panelOpen={panelOpen}
          onTogglePanel={() => setPanelOpen((open) => !open)}
        />

        {/* Right panel */}
        {panelOpen && (
          <div className="w-[220px] shrink-0 border-l border-[var(--hairline)] p-3 overflow-y-auto custom-scrollbar flex flex-col gap-3">
            {/* AI Organize */}
            <div className="bg-[var(--canvas-card)] border border-[var(--hairline)] rounded-lg p-3">
              <button
                type="button"
                className="w-full h-[32px] rounded-lg bg-[var(--accent-gold)] text-[var(--canvas)] text-[12px] font-medium cursor-pointer border-none flex items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
                onClick={handleOrganize}
                disabled={organizing}
              >
                {organizing ? (
                  <>
                    <Loader className="w-3.5 h-3.5 animate-spin" /> {t('relations.analyzing')}
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3.5 h-3.5" /> {t('relations.aiOrganize')}
                  </>
                )}
              </button>
              {orgMsg && <div className="text-[11px] text-[var(--ink-tertiary)] mt-2 text-center">{orgMsg}</div>}
            </div>

            {/* Relation list — click to edit or delete */}
            <div className="bg-[var(--canvas-card)] border border-[var(--hairline)] rounded-lg p-3">
              <div className="text-[11px] font-medium text-[var(--ink-secondary)] tracking-[0.04em] uppercase mb-2 flex items-center gap-1.5">
                <Link2 className="w-3 h-3" /> {t('relations.relationList')}
              </div>
              <div className="max-h-[220px] overflow-y-auto custom-scrollbar">
                {rels.map((r: any) => (
                  <button
                    type="button"
                    key={r.id}
                    className="w-full text-left px-1 py-1.5 rounded cursor-pointer border-none bg-transparent hover:bg-[var(--canvas-mid)]"
                    onMouseEnter={() => canvasRef.current?.highlightRelation(r.id)}
                    onMouseLeave={() => canvasRef.current?.highlightRelation(null)}
                    onClick={() => setEditingRelation(r)}
                  >
                    <div className="text-[12px] text-[var(--ink-secondary)] truncate">
                      {relationName(r.characterAId)} {relationArrow(r.direction)} {relationName(r.characterBId)}
                    </div>
                    <div className="text-[10px] text-[var(--ink-mute)] flex justify-between gap-2">
                      <span className="truncate">{r.relationType}</span>
                      <span className="font-mono shrink-0">{r.intensity}/5</span>
                    </div>
                  </button>
                ))}
                {rels.length === 0 && (
                  <div className="text-[12px] text-[var(--ink-tertiary)] py-2 text-center">
                    {t('relations.listEmpty')}
                  </div>
                )}
              </div>
            </div>

            {/* Character stats — click to locate on canvas */}
            <div className="bg-[var(--canvas-card)] border border-[var(--hairline)] rounded-lg p-3">
              <div className="text-[11px] font-medium text-[var(--ink-secondary)] tracking-[0.04em] uppercase mb-2 flex items-center gap-1.5">
                <Users className="w-3 h-3" /> {t('relations.appearsIn')}
              </div>
              {sortedByChapter.slice(0, 8).map((c: any) => (
                <button
                  type="button"
                  key={c.id}
                  className="w-full flex justify-between items-center py-[2px] px-1 -mx-1 rounded border-none bg-transparent cursor-pointer hover:bg-[var(--canvas-mid)] group"
                  onClick={() => canvasRef.current?.focusCharacter(c.id)}
                >
                  <span className="text-[12px] text-[var(--ink-mute)] truncate max-w-[130px] group-hover:text-[var(--ink-secondary)]">
                    {c.name}
                  </span>
                  <span className="font-mono text-[11px] text-[var(--ink-tertiary)]">
                    {t('outline.chapterCount', { n: c.chapterCount || 0 })}
                  </span>
                </button>
              ))}
              {chars.length === 0 && (
                <div className="text-[12px] text-[var(--ink-tertiary)] py-2 text-center">{t('common.noData')}</div>
              )}
            </div>

            {/* Relation types */}
            <div className="bg-[var(--canvas-card)] border border-[var(--hairline)] rounded-lg p-3">
              <div className="text-[11px] font-medium text-[var(--ink-secondary)] tracking-[0.04em] uppercase mb-2 flex items-center gap-1.5">
                <Link2 className="w-3 h-3" /> {t('relations.relationType')}
              </div>
              {sortedRelTypes.map(([type, count]) => (
                <div key={type} className="flex justify-between items-center py-[2px] text-[12px]">
                  <span className="text-[var(--ink-mute)] truncate max-w-[130px]">{type}</span>
                  <span className="font-mono text-[11px] text-[var(--ink-tertiary)]">{count}</span>
                </div>
              ))}
              {rels.length === 0 && (
                <div className="text-[12px] text-[var(--ink-tertiary)] py-2 text-center">
                  {t('relations.listEmpty')}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </>
  )
}
