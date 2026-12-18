import { Archive, ArchiveRestore, DatabaseBackup, Download, Loader, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Select } from '@/components/Select'
import { useT } from '@/hooks/useT'
import { useToast } from '@/hooks/useToast'
import { backupsApi } from '@/lib/api'
import { flushEditorSave } from '@/lib/editorSave'
import { useSettingsStore } from '@/stores/useSettingsStore'
import type { ProjectBackup } from '@/types'

interface BackupDialogProps {
  project: string
  onClose: () => void
  onRestored?: () => void | Promise<void>
}

const REASON_BADGE: Record<string, { bg: string; fg: string }> = {
  manual: { bg: 'var(--accent-gold-soft-bg)', fg: 'var(--accent-gold)' },
  auto: { bg: 'var(--info-soft)', fg: 'var(--info)' },
  'pre-ai': { bg: 'var(--info-soft)', fg: 'var(--info)' },
  shutdown: { bg: 'var(--info-soft)', fg: 'var(--info)' },
  'pre-migration': { bg: 'var(--warning-soft)', fg: 'var(--warning)' },
  'before-restore': { bg: 'var(--warning-soft)', fg: 'var(--warning)' },
}

function formatTimestamp(value: string): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function BackupDialog({ project, onClose, onRestored }: BackupDialogProps) {
  const { t } = useT()
  const showToast = useToast((s) => s.show)
  const backupTrigger = useSettingsStore((s) => s.settings.backupTrigger ?? 'auto')
  const updateSetting = useSettingsStore((s) => s.updateSetting)

  const [loading, setLoading] = useState(true)
  const [backups, setBackups] = useState<ProjectBackup[]>([])
  const [busy, setBusy] = useState<'backup' | 'restore' | 'delete' | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [confirmRestoreId, setConfirmRestoreId] = useState<string | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)

  const reasonLabel = useCallback(
    (reason: string) => {
      switch (reason) {
        case 'manual':
          return t('backup.reasonManual')
        case 'auto':
          return t('backup.reasonAuto')
        case 'pre-ai':
          return t('backup.reasonPreAi')
        case 'pre-migration':
          return t('backup.reasonPreMigration')
        case 'before-restore':
          return t('backup.reasonBeforeRestore')
        case 'shutdown':
          return t('backup.reasonShutdown')
        default:
          return reason
      }
    },
    [t],
  )

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await backupsApi.list(project)
      setBackups(res.backups || [])
    } catch (e) {
      setError((e as Error).message || t('backup.errorLoad'))
    } finally {
      setLoading(false)
    }
  }, [project, t])

  useEffect(() => {
    void load()
  }, [load])

  const handleBackup = async () => {
    if (busy) return
    setBusy('backup')
    setError('')
    try {
      await backupsApi.create(project)
      await load()
      showToast(t('backup.backupCreated'), 'success')
    } catch (e) {
      setError((e as Error).message || t('backup.backupFailed'))
    }
    setBusy(null)
  }

  const handleRestore = async (backup: ProjectBackup) => {
    if (busy) return
    setBusy('restore')
    setBusyId(backup.id)
    setError('')
    try {
      // Persist any unsaved editor text first so the safety backup captures it.
      await flushEditorSave()
      await backupsApi.restore(project, backup.id)
      showToast(t('backup.restored', { time: formatTimestamp(backup.createdAt) }), 'success')
      await onRestored?.()
      onClose()
    } catch (e) {
      setError((e as Error).message || t('backup.restoreFailed'))
      setBusy(null)
      setBusyId(null)
      setConfirmRestoreId(null)
    }
  }

  const handleDelete = async (id: string) => {
    if (busy) return
    setBusy('delete')
    setBusyId(id)
    setError('')
    try {
      await backupsApi.remove(project, id)
      setConfirmDeleteId(null)
      await load()
      showToast(t('backup.deleted'), 'success')
    } catch (e) {
      setError((e as Error).message || t('backup.deleteFailed'))
    }
    setBusy(null)
    setBusyId(null)
  }

  const handleDownload = async (backup: ProjectBackup) => {
    setError('')
    try {
      const res = await fetch(backupsApi.downloadUrl(project, backup.id))
      if (!res.ok) {
        const payload = await res.json().catch(() => null)
        throw new Error(payload?.error?.message || `HTTP ${res.status}`)
      }
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${project}-${backup.id}.mythpen.db`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
    } catch (e) {
      setError((e as Error).message || t('backup.downloadFailed'))
    }
  }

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
        className="w-[760px] max-w-[94vw] max-h-[86vh] bg-[var(--canvas-card)] border border-[var(--hairline-light)] rounded-xl shadow-2xl flex flex-col overflow-hidden"
        role="dialog"
        aria-modal="true"
      >
        <div className="flex items-center gap-2.5 px-5 h-12 border-b border-[var(--hairline)] shrink-0">
          <DatabaseBackup className="w-4 h-4 text-[var(--accent-gold)] shrink-0" />
          <h3 className="font-display text-[17px] font-semibold shrink-0">{t('backup.title')}</h3>
          <span className="text-[12px] text-[var(--ink-tertiary)] truncate">{project}</span>
          <button
            type="button"
            aria-label={t('common.dismiss')}
            onClick={onClose}
            className="ml-auto w-7 h-7 flex items-center justify-center rounded-md border-none bg-transparent text-[var(--ink-tertiary)] cursor-pointer hover:bg-[var(--canvas-mid)] hover:text-[var(--ink)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center gap-2.5 px-5 py-3 border-b border-[var(--hairline)] bg-[var(--canvas-soft)] shrink-0 flex-wrap">
          <span className="text-[11.5px] text-[var(--ink-secondary)] shrink-0">{t('backup.triggerLabel')}</span>
          <Select<'auto' | 'manual'>
            ariaLabel={t('backup.triggerLabel')}
            className="w-[132px] shrink-0"
            value={backupTrigger}
            options={[
              { value: 'auto', label: t('backup.triggerAuto') },
              { value: 'manual', label: t('backup.triggerManual') },
            ]}
            onChange={(value) => updateSetting('backupTrigger', value)}
          />
          <span className="text-[11px] text-[var(--ink-mute)] truncate flex-1 min-w-[150px]">
            {backupTrigger === 'manual' ? t('backup.manualHint') : t('backup.autoHint')}
          </span>
          <button
            type="button"
            onClick={handleBackup}
            disabled={busy !== null || loading}
            className="ml-auto h-[30px] px-3 inline-flex items-center gap-1.5 rounded-lg border-none bg-[var(--accent-gold)] text-[var(--canvas)] text-[12px] font-medium cursor-pointer hover:bg-[var(--accent-gold-soft)] disabled:opacity-50 disabled:cursor-not-allowed shrink-0 transition-colors"
          >
            {busy === 'backup' ? <Loader className="w-3.5 h-3.5 animate-spin" /> : <Archive className="w-3.5 h-3.5" />}
            {busy === 'backup' ? t('backup.backingUp') : t('backup.backupNow')}
          </button>
        </div>

        {error && (
          <div className="px-5 py-2 bg-[var(--error-soft)] text-[11.5px] text-[var(--error)] border-b border-[var(--hairline)] shrink-0">
            {error}
          </div>
        )}

        <div className="flex-1 overflow-y-auto custom-scrollbar p-4 min-h-[220px]">
          {loading ? (
            <div className="flex items-center justify-center py-12 text-[var(--ink-mute)]">
              <Loader className="w-4 h-4 animate-spin" />
            </div>
          ) : backups.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-12 px-8 text-center text-[var(--ink-tertiary)]">
              <DatabaseBackup className="w-8 h-8 opacity-30" />
              <p className="text-[12.5px] leading-relaxed max-w-[380px]">{t('backup.empty')}</p>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {backups.map((backup) => {
                const badge = REASON_BADGE[backup.reason] || REASON_BADGE.auto
                const restoring = busy === 'restore' && busyId === backup.id
                const deleting = busy === 'delete' && busyId === backup.id
                const disabled = busy !== null
                return (
                  <div
                    key={backup.id}
                    className="rounded-lg border border-[var(--hairline)] bg-[var(--canvas-elevated)] p-3"
                  >
                    <div className="flex items-start gap-3">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span
                            className="text-[10px] px-1.5 py-[1px] rounded-full shrink-0"
                            style={{ background: badge.bg, color: badge.fg }}
                          >
                            {reasonLabel(backup.reason)}
                          </span>
                          <span className="text-[12px] font-mono text-[var(--ink-secondary)]">
                            {formatTimestamp(backup.createdAt)}
                          </span>
                        </div>
                        <div className="mt-1 text-[11px] font-mono text-[var(--ink-mute)]">
                          {backup.chapterCount} {t('project.chapterUnit')} · {backup.wordCount.toLocaleString()}{' '}
                          {t('editor.words')} · {formatSize(backup.size)}
                        </div>
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() => {
                            setConfirmDeleteId(null)
                            setConfirmRestoreId(confirmRestoreId === backup.id ? null : backup.id)
                          }}
                          className="h-7 px-2.5 inline-flex items-center gap-1 rounded-md border border-[var(--hairline-light)] bg-transparent text-[var(--ink-secondary)] text-[11.5px] cursor-pointer hover:bg-[var(--canvas-mid)] hover:text-[var(--ink)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                        >
                          {restoring ? (
                            <Loader className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <ArchiveRestore className="w-3.5 h-3.5" />
                          )}
                          {restoring ? t('backup.restoring') : t('backup.restore')}
                        </button>
                        <button
                          type="button"
                          title={t('backup.download')}
                          aria-label={t('backup.download')}
                          disabled={disabled}
                          onClick={() => void handleDownload(backup)}
                          className="w-7 h-7 flex items-center justify-center rounded-md border-none bg-transparent text-[var(--ink-tertiary)] cursor-pointer hover:bg-[var(--canvas-mid)] hover:text-[var(--ink)] disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          title={t('common.delete')}
                          aria-label={t('common.delete')}
                          disabled={disabled}
                          onClick={() => {
                            setConfirmRestoreId(null)
                            setConfirmDeleteId(confirmDeleteId === backup.id ? null : backup.id)
                          }}
                          className="w-7 h-7 flex items-center justify-center rounded-md border-none bg-transparent text-[var(--ink-tertiary)] cursor-pointer hover:bg-[var(--error-soft)] hover:text-[var(--error)] disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          {deleting ? (
                            <Loader className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>

                    {confirmRestoreId === backup.id && (
                      <div className="mt-2.5 flex items-center gap-2 px-2.5 py-2 rounded-md bg-[var(--warning-soft)]">
                        <span className="text-[11.5px] text-[var(--warning)] leading-snug">
                          {t('backup.restoreConfirm')}
                        </span>
                        <div className="ml-auto flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={disabled}
                            onClick={() => setConfirmRestoreId(null)}
                            className="h-6 px-2.5 rounded-md border border-[var(--hairline-light)] bg-transparent text-[var(--ink-secondary)] text-[11px] cursor-pointer hover:bg-[var(--canvas-mid)] disabled:opacity-50"
                          >
                            {t('common.cancel')}
                          </button>
                          <button
                            type="button"
                            disabled={disabled}
                            onClick={() => void handleRestore(backup)}
                            className="h-6 px-2.5 rounded-md border-none bg-[var(--accent-gold)] text-[var(--canvas)] text-[11px] font-medium cursor-pointer hover:bg-[var(--accent-gold-soft)] disabled:opacity-50 inline-flex items-center gap-1"
                          >
                            {restoring && <Loader className="w-3 h-3 animate-spin" />}
                            {t('backup.restoreConfirmBtn')}
                          </button>
                        </div>
                      </div>
                    )}

                    {confirmDeleteId === backup.id && (
                      <div className="mt-2.5 flex items-center gap-2 px-2.5 py-2 rounded-md bg-[var(--error-soft)]">
                        <span className="text-[11.5px] text-[var(--error)] leading-snug">
                          {t('backup.deleteConfirm')}
                        </span>
                        <div className="ml-auto flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={disabled}
                            onClick={() => setConfirmDeleteId(null)}
                            className="h-6 px-2.5 rounded-md border border-[var(--hairline-light)] bg-transparent text-[var(--ink-secondary)] text-[11px] cursor-pointer hover:bg-[var(--canvas-mid)] disabled:opacity-50"
                          >
                            {t('common.cancel')}
                          </button>
                          <button
                            type="button"
                            disabled={disabled}
                            onClick={() => void handleDelete(backup.id)}
                            className="h-6 px-2.5 rounded-md border-none bg-[var(--error)] text-white text-[11px] font-medium cursor-pointer hover:opacity-90 disabled:opacity-50 inline-flex items-center gap-1"
                          >
                            {deleting && <Loader className="w-3 h-3 animate-spin" />}
                            {t('common.delete')}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
