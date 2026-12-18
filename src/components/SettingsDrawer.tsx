import {
  Bot,
  DatabaseBackup,
  Download,
  Eye,
  EyeOff,
  FlaskConical,
  Globe,
  MessageSquare,
  Palette,
  Pen,
  Play,
  RotateCw,
  Shield,
  SwatchBook,
  Volume2,
  X,
  Zap,
} from 'lucide-react'
import { useState } from 'react'
import { LanguageSelect } from '@/components/LanguageSelect'
import { Select } from '@/components/Select'
import { useMountTransition } from '@/hooks/useMountTransition'
import { useT } from '@/hooks/useT'
import { AI_TOKEN_SAVING_LEVELS } from '@/lib/aiContext'
import { apiUrl } from '@/lib/api'
import { refreshAllData } from '@/lib/dataEvents'
import { playSound } from '@/lib/sound'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { useUIStore } from '@/stores/useUIStore'
import { useUpdateStore } from '@/stores/useUpdateStore'
import type { SoundEffect } from '@/types'

const ACCENT_COLORS = ['#c9a96e', '#e06c75', '#61afef', '#98c379', '#c678dd', '#d4a040', '#56b6c2']

const THEME_OPTIONS = [
  { value: 'dark', swatch: '#0e0e10', labelKey: 'settings.dark' },
  { value: 'light', swatch: '#f5f0e8', labelKey: 'settings.light' },
  { value: 'eyecare', swatch: '#cfe0bd', labelKey: 'settings.eyecare' },
] as const

/** Apply accent color to CSS custom property so the UI updates immediately. */
function applyAccentColor(color: string) {
  document.documentElement.style.setProperty('--accent-gold', color)
  // The soft variant: lighten by adjusting transparency
  document.documentElement.style.setProperty('--accent-gold-soft', color + 'cc')
}

export function SettingsDrawer() {
  const { settingsOpen, closeSettings } = useUIStore()
  const { settings, updateSetting } = useSettingsStore()
  const { t } = useT()
  const [showApiKey, setShowApiKey] = useState(false)
  const [testStatus, setTestStatus] = useState<'idle' | 'testing' | 'ok' | 'fail'>('idle')
  const [testTime, setTestTime] = useState(0)
  const [testError, setTestError] = useState('')
  const updateStatus = useUpdateStore((s) => s.status)
  const updateVersion = useUpdateStore((s) => s.version)
  const updateError = useUpdateStore((s) => s.error)
  const updateErrorContext = useUpdateStore((s) => s.errorContext)
  const updateProgress = useUpdateStore((s) => s.progress)
  const checkForUpdates = useUpdateStore((s) => s.check)
  const installUpdate = useUpdateStore((s) => s.install)
  const restartApp = useUpdateStore((s) => s.restart)
  // Keep the drawer mounted while the closing transition plays, then unmount.
  // Mirrors the 300ms ease-out used by the sidebar's writing-statistics fold.
  const { mounted, entered } = useMountTransition(settingsOpen)

  const handleTestConnection = async () => {
    setTestStatus('testing')
    setTestError('')
    const start = Date.now()
    try {
      const res = await fetch(apiUrl('/ai/chat'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [{ role: 'user', content: t('settings.testMessage') }],
          max_tokens: 10,
          apiKey: settings.apiKey,
          apiBaseUrl: settings.apiBaseUrl,
          apiModel: settings.apiModel,
        }),
      })
      const ms = Date.now() - start
      setTestTime(ms)
      if (res.ok) {
        setTestStatus('ok')
      } else {
        setTestStatus('fail')
        try {
          const body = await res.json()
          setTestError(typeof body.error === 'string' ? body.error : body.error?.message || `HTTP ${res.status}`)
        } catch {
          setTestError(`HTTP ${res.status}`)
        }
      }
    } catch (err: any) {
      setTestTime(Date.now() - start)
      setTestStatus('fail')
      setTestError(err.message || 'Network error')
    }
  }

  if (!mounted) return null

  const handleAccentChange = (color: string) => {
    updateSetting('accentColor', color)
    applyAccentColor(color)
  }

  const handleFontSizeChange = (size: number) => {
    updateSetting('editorFontSize', Math.max(14, Math.min(24, size)))
  }

  const handleFontFamilyChange = (family: string) => {
    updateSetting('editorFontFamily', family)
  }

  const handleMaxTokensChange = (value: number) => {
    updateSetting('maxOutputTokens', value)
  }

  return (
    <>
      <div
        className={`fixed inset-0 bg-black/50 z-[200] transition-opacity duration-300 ease-out ${
          entered ? 'opacity-100' : 'opacity-0'
        }`}
        onClick={closeSettings}
      />
      <div
        className={`fixed top-0 right-0 bottom-0 w-[380px] bg-[var(--canvas-card)] border-l border-[var(--hairline-light)] z-[210] flex flex-col shadow-2xl transition-[translate,opacity] duration-300 ease-out ${
          entered ? 'translate-x-0 opacity-100' : 'translate-x-full opacity-0'
        }`}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--hairline)] shrink-0">
          <h2 className="font-display text-[22px] font-medium text-[var(--ink)]">{t('settings.title')}</h2>
          <button
            className="w-7 h-7 flex items-center justify-center rounded-[var(--radius-sm)] border-none bg-none text-[var(--ink-tertiary)] text-xl cursor-pointer hover:bg-[var(--canvas-mid)] hover:text-[var(--ink)] transition-colors"
            onClick={closeSettings}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 custom-scrollbar">
          {/* ── UI Language ── */}
          <div className="mb-7 mt-5">
            <div className="text-[11px] font-medium text-[var(--ink-mute)] tracking-[0.06em] uppercase mb-3">
              <Globe className="w-3.5 h-3.5 inline-block mr-1" /> {t('settings.uiLanguage')}
            </div>
            <div className="text-[12px] text-[var(--ink-tertiary)] mb-2">{t('settings.uiLanguageDesc')}</div>
            <LanguageSelect value={settings.uiLanguage} onChange={(code) => updateSetting('uiLanguage', code)} />
          </div>

          {/* ── Theme ── */}
          <div className="mb-7">
            <div className="text-[11px] font-medium text-[var(--ink-mute)] tracking-[0.06em] uppercase mb-3">
              <Palette className="w-3.5 h-3.5 inline-block mr-1" /> {t('settings.theme')}
            </div>
            <div className="flex gap-3">
              {THEME_OPTIONS.map(({ value, swatch, labelKey }) => (
                <div key={value} className="text-center cursor-pointer" onClick={() => updateSetting('theme', value)}>
                  <div
                    className={`w-9 h-9 rounded-[var(--radius-sm)] border-2 transition-colors
                      ${settings.theme === value ? 'border-[var(--accent-gold)]' : 'border-[var(--hairline)] hover:border-[var(--ink-mute)]'}`}
                    style={{ background: swatch }}
                  />
                  <div className="text-[11px] text-[var(--ink-tertiary)] mt-1">{t(labelKey)}</div>
                </div>
              ))}
            </div>
          </div>

          {/* ── Accent Color ── */}
          <div className="mb-7">
            <div className="text-[11px] font-medium text-[var(--ink-mute)] tracking-[0.06em] uppercase mb-3">
              <SwatchBook className="w-3.5 h-3.5 inline-block mr-1" /> {t('settings.accentColor')}
            </div>
            <div className="flex gap-2 flex-wrap mb-2">
              {ACCENT_COLORS.map((c) => (
                <div
                  key={c}
                  className={`w-[30px] h-[30px] rounded-full border-2 cursor-pointer transition-all hover:scale-110 shrink-0
                    ${settings.accentColor === c ? 'border-[var(--ink)] shadow-[0_0_0_1px_var(--canvas)]' : 'border-transparent'}`}
                  style={{ background: c }}
                  onClick={() => handleAccentChange(c)}
                />
              ))}
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] text-[var(--ink-mute)]">{t('settings.customColor')}</span>
              <input
                type="color"
                className="w-8 h-7 p-0 border border-[var(--hairline)] rounded-[var(--radius-sm)] bg-none cursor-pointer"
                value={settings.accentColor}
                onChange={(e) => handleAccentChange(e.target.value)}
              />
            </div>
          </div>

          {/* ── Completion Sound ── */}
          <div className="mb-7">
            <div className="text-[11px] font-medium text-[var(--ink-mute)] tracking-[0.06em] uppercase mb-3">
              <Volume2 className="w-3.5 h-3.5 inline-block mr-1" /> {t('settings.sound')}
            </div>
            <div className="flex items-center gap-2">
              <Select<SoundEffect>
                ariaLabel={t('settings.sound')}
                className="flex-1"
                value={settings.soundEffect}
                options={[
                  { value: 'chime', label: t('settings.soundChime') },
                  { value: 'soft', label: t('settings.soundSoft') },
                  { value: 'piano', label: t('settings.soundPiano') },
                  { value: 'wood', label: t('settings.soundWood') },
                  { value: 'pulse', label: t('settings.soundPulse') },
                  { value: 'off', label: t('settings.soundOff') },
                ]}
                onChange={(value) => {
                  updateSetting('soundEffect', value)
                  // Preview immediately so the choice is audible.
                  playSound(value)
                }}
              />
              <button
                type="button"
                className="h-[30px] px-3 rounded-[var(--radius-sm)] border border-[var(--hairline-light)] bg-[var(--canvas-elevated)] text-[var(--ink-secondary)] text-[12px] cursor-pointer hover:bg-[var(--canvas-mid)] disabled:opacity-40 disabled:cursor-default flex items-center gap-1 shrink-0"
                onClick={() => playSound(settings.soundEffect)}
                disabled={settings.soundEffect === 'off'}
              >
                <Play className="w-3 h-3" />
                {t('settings.previewSound')}
              </button>
            </div>
          </div>

          {/* ── Editor ── */}
          <div className="mb-7">
            <div className="text-[11px] font-medium text-[var(--ink-mute)] tracking-[0.06em] uppercase mb-3">
              <Pen className="w-3.5 h-3.5 inline-block mr-1" /> {t('settings.editor')}
            </div>
            <SettingRow label={t('settings.fontSize')} desc={t('settings.fontSizeDesc')}>
              <div className="flex items-center gap-2">
                <button
                  className="px-2.5 py-[3px] rounded-[var(--radius-sm)] border border-[var(--hairline)] bg-[var(--canvas-elevated)] text-[var(--ink-secondary)] text-[13px] cursor-pointer hover:bg-[var(--canvas-mid)]"
                  onClick={() => handleFontSizeChange(settings.editorFontSize - 1)}
                >
                  −
                </button>
                <input
                  type="number"
                  className="w-[60px] h-[30px] text-center bg-[var(--canvas-elevated)] border border-[var(--hairline)] rounded-[var(--radius-sm)] text-[var(--ink)] text-[13px] outline-none focus:border-[var(--accent-gold)]"
                  value={settings.editorFontSize}
                  min={14}
                  max={24}
                  onChange={(e) => handleFontSizeChange(parseInt(e.target.value) || 17)}
                />
                <button
                  className="px-2.5 py-[3px] rounded-[var(--radius-sm)] border border-[var(--hairline)] bg-[var(--canvas-elevated)] text-[var(--ink-secondary)] text-[13px] cursor-pointer hover:bg-[var(--canvas-mid)]"
                  onClick={() => handleFontSizeChange(settings.editorFontSize + 1)}
                >
                  +
                </button>
                <span className="text-[11px] text-[var(--ink-mute)]">px</span>
              </div>
            </SettingRow>
            <SettingRow
              label={t('settings.autoSave')}
              desc={
                settings.autoSaveInterval > 0
                  ? t('settings.autoSaveEnabled', { seconds: settings.autoSaveInterval })
                  : t('settings.autoSaveDisabled')
              }
            >
              <Toggle
                checked={settings.autoSaveInterval > 0}
                onChange={() => updateSetting('autoSaveInterval', settings.autoSaveInterval > 0 ? 0 : 30)}
              />
            </SettingRow>
            <SettingRow label={t('settings.fontFamily')}>
              <Select
                ariaLabel={t('settings.fontFamily')}
                className="w-[150px]"
                value={settings.editorFontFamily}
                options={[
                  { value: "'Noto Serif SC', 'Source Han Serif SC', serif", label: t('settings.fontSong') },
                  { value: "'Noto Sans SC', 'Source Han Sans SC', sans-serif", label: t('settings.fontHei') },
                  { value: "Georgia, 'Noto Serif SC', serif", label: 'Georgia' },
                ]}
                onChange={handleFontFamilyChange}
              />
            </SettingRow>
          </div>

          {/* ── AI Chat ── */}
          <div className="mb-7">
            <div className="text-[11px] font-medium text-[var(--ink-mute)] tracking-[0.06em] uppercase mb-3">
              <MessageSquare className="w-3.5 h-3.5 inline-block mr-1" /> {t('settings.aiChat')}
            </div>
            <SettingRow label={t('settings.aiChatStyle')} desc={t('settings.aiChatStyleDesc')}>
              <Select<'float' | 'dock'>
                ariaLabel={t('settings.aiChatStyle')}
                className="w-[110px]"
                value={settings.aiChatStyle}
                options={[
                  { value: 'float', label: t('settings.aiChatStyleFloat') },
                  { value: 'dock', label: t('settings.aiChatStyleDock') },
                ]}
                onChange={(value) => updateSetting('aiChatStyle', value)}
              />
            </SettingRow>
            <SettingRow label={t('settings.aiFontSize')} desc={t('settings.aiFontSizeDesc')}>
              <div className="flex items-center gap-2">
                <input
                  type="range"
                  min={12}
                  max={20}
                  step={1}
                  aria-label={t('settings.aiFontSize')}
                  className="range-slider w-[100px]"
                  value={settings.aiFontSize}
                  onChange={(e) => updateSetting('aiFontSize', Number(e.target.value))}
                />
                <span className="w-[34px] text-right font-mono text-[12px] text-[var(--ink-tertiary)]">
                  {settings.aiFontSize}px
                </span>
              </div>
            </SettingRow>
            <SettingRow label={t('settings.aiTokenSaving')} desc={t('settings.aiTokenSavingDesc')}>
              <div className="flex flex-col items-end gap-1">
                <input
                  type="range"
                  min={0}
                  max={AI_TOKEN_SAVING_LEVELS.length - 1}
                  step={1}
                  aria-label={t('settings.aiTokenSaving')}
                  aria-valuetext={t(`settings.aiTokenSaving_${settings.aiTokenSaving}`)}
                  className="range-slider w-[140px]"
                  value={Math.max(0, AI_TOKEN_SAVING_LEVELS.indexOf(settings.aiTokenSaving))}
                  onChange={(e) =>
                    updateSetting('aiTokenSaving', AI_TOKEN_SAVING_LEVELS[Number(e.target.value)] ?? 'off')
                  }
                />
                <div className="flex w-[140px] justify-between text-[10px] text-[var(--ink-mute)]">
                  {AI_TOKEN_SAVING_LEVELS.map((level) => (
                    <span
                      key={level}
                      className={level === settings.aiTokenSaving ? 'text-[var(--accent-gold)]' : undefined}
                    >
                      {t(`settings.aiTokenSaving_${level}`)}
                    </span>
                  ))}
                </div>
              </div>
            </SettingRow>
          </div>

          {/* ── AI Service ── */}
          <div className="mb-7">
            <div className="text-[11px] font-medium text-[var(--ink-mute)] tracking-[0.06em] uppercase mb-3">
              <Bot className="w-3.5 h-3.5 inline-block mr-1" /> {t('settings.aiService')}
            </div>
            <SettingRow label={t('settings.apiType')} desc={t('settings.apiTypeDesc')}>
              <Select<'openai' | 'claude'>
                ariaLabel={t('settings.apiType')}
                className="w-[120px]"
                value={settings.apiType}
                options={[
                  { value: 'openai', label: 'OpenAI' },
                  { value: 'claude', label: 'Anthropic' },
                ]}
                onChange={(value) => updateSetting('apiType', value)}
              />
            </SettingRow>
            <SettingRow label={t('settings.apiBaseUrl')}>
              <input
                type="url"
                className="h-[30px] px-2 bg-[var(--canvas-elevated)] border border-[var(--hairline)] rounded-[var(--radius-sm)] text-[var(--ink)] text-[12px] font-mono outline-none focus:border-[var(--accent-gold)] w-[200px]"
                value={settings.apiBaseUrl}
                onChange={(e) => updateSetting('apiBaseUrl', e.target.value)}
                placeholder="https://api.deepseek.com"
              />
            </SettingRow>
            <SettingRow label={t('settings.model')}>
              <div className="flex gap-1.5 items-center">
                <input
                  type="text"
                  className="h-[30px] px-2 bg-[var(--canvas-elevated)] border border-[var(--hairline)] rounded-[var(--radius-sm)] text-[var(--ink)] text-[12px] font-mono outline-none focus:border-[var(--accent-gold)] w-[200px]"
                  value={settings.apiModel}
                  onChange={(e) => updateSetting('apiModel', e.target.value)}
                  placeholder="deepseek-flash"
                />
              </div>
            </SettingRow>
            <SettingRow label={t('settings.maxTokens')}>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  className="h-[30px] px-2 bg-[var(--canvas-elevated)] border border-[var(--hairline)] rounded-[var(--radius-sm)] text-[var(--ink)] text-[12px] font-mono outline-none focus:border-[var(--accent-gold)] w-[120px]"
                  value={Math.round(settings.maxOutputTokens / 1024)}
                  step={1}
                  onChange={(e) => {
                    const kilo = parseInt(e.target.value, 10)
                    if (Number.isFinite(kilo)) handleMaxTokensChange(kilo * 1024)
                  }}
                />
                <span className="text-[11px] text-[var(--ink-mute)]">K</span>
              </div>
            </SettingRow>
            <SettingRow label={t('settings.apiKey')}>
              <div className="flex gap-1 items-center">
                <input
                  type={showApiKey ? 'text' : 'password'}
                  className="h-[30px] px-2 bg-[var(--canvas-elevated)] border border-[var(--hairline)] rounded-[var(--radius-sm)] text-[var(--ink)] text-[12px] font-mono outline-none focus:border-[var(--accent-gold)] w-[180px]"
                  value={settings.apiKey}
                  onChange={(e) => updateSetting('apiKey', e.target.value)}
                />
                <button
                  className="w-7 h-7 flex items-center justify-center rounded-[var(--radius-sm)] border-none bg-none text-[var(--ink-tertiary)] cursor-pointer hover:text-[var(--ink)] transition-colors shrink-0"
                  onClick={() => setShowApiKey(!showApiKey)}
                  title={showApiKey ? t('settings.hideKey') : t('settings.showKey')}
                >
                  {showApiKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
            </SettingRow>
            <div className="pt-2.5 flex flex-col gap-1.5">
              <div className="flex items-center gap-2.5">
                <button
                  className="h-[30px] px-4 rounded-lg border border-[var(--hairline-light)] bg-[var(--canvas-elevated)] text-[var(--ink)] text-[13px] cursor-pointer transition-colors hover:bg-[var(--canvas-mid)] disabled:opacity-50 flex items-center gap-1.5"
                  onClick={handleTestConnection}
                  disabled={testStatus === 'testing'}
                >
                  <Zap className="w-3.5 h-3.5" />
                  {testStatus === 'testing' ? t('settings.testing') : t('settings.testConnection')}
                </button>
                <a
                  href={
                    settings.apiType === 'claude'
                      ? 'https://console.anthropic.com/'
                      : settings.apiBaseUrl.includes('openai')
                        ? 'https://platform.openai.com/api-keys'
                        : 'https://platform.deepseek.com/api_keys'
                  }
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ml-auto text-[12px] text-[var(--accent-gold)] no-underline hover:underline"
                >
                  {t('settings.getApiKey')}
                </a>
              </div>
              {testStatus === 'ok' && (
                <span className="text-[12px] text-[var(--success)] pl-1">
                  {t('settings.connectionSuccess', { time: testTime })}
                </span>
              )}
              {testStatus === 'fail' && (
                <div className="flex flex-col gap-0.5">
                  <span className="text-[12px] text-[var(--error)] pl-1">{t('settings.connectionFailed')}</span>
                  {testError && <span className="text-[11px] text-[var(--ink-mute)] pl-1">{testError}</span>}
                </div>
              )}
            </div>
          </div>

          {/* ── Experimental ──
              Hidden for now. The group stays in place so future experimental
              toggles have a home; add SettingRow entries inside it. */}
          <div className="mb-7 hidden" aria-hidden="true">
            <div className="text-[11px] font-medium text-[var(--ink-mute)] tracking-[0.06em] uppercase mb-3 flex items-center">
              <FlaskConical className="w-3.5 h-3.5 mr-1" />
              {t('settings.experimental')}
            </div>
          </div>

          {/* ── Backup ── */}
          <div className="mb-7">
            <div className="text-[11px] font-medium text-[var(--ink-mute)] tracking-[0.06em] uppercase mb-3">
              <DatabaseBackup className="w-3.5 h-3.5 inline-block mr-1" /> {t('settings.backup')}
            </div>
            <SettingRow label={t('settings.backupTrigger')} desc={t('settings.backupTriggerDesc')}>
              <Select<'auto' | 'manual'>
                ariaLabel={t('settings.backupTrigger')}
                className="w-[136px]"
                value={settings.backupTrigger ?? 'auto'}
                options={[
                  { value: 'auto', label: t('settings.backupTriggerAuto') },
                  { value: 'manual', label: t('settings.backupTriggerManual') },
                ]}
                onChange={(value) => updateSetting('backupTrigger', value)}
              />
            </SettingRow>
          </div>

          {/* ── Privacy ── */}
          <div className="mb-7">
            <div className="text-[11px] font-medium text-[var(--ink-mute)] tracking-[0.06em] uppercase mb-3">
              <Shield className="w-3.5 h-3.5 inline-block mr-1" /> {t('settings.privacy')}
            </div>
            <SettingRow label={t('settings.anonymousStats')} desc={t('settings.anonymousStatsDesc')}>
              <Toggle
                checked={settings.anonymousStats}
                onChange={() => updateSetting('anonymousStats', !settings.anonymousStats)}
              />
            </SettingRow>
          </div>

          {/* ── Check for Updates ── */}
          <div className="mb-7">
            <div className="text-[11px] font-medium text-[var(--ink-mute)] tracking-[0.06em] uppercase mb-3">
              <Download className="w-3.5 h-3.5 inline-block mr-1" /> {t('settings.checkUpdates')}
            </div>
            <SettingRow
              label={t('settings.checkForUpdates')}
              desc={t('settings.currentVersion', { version: __APP_VERSION__ })}
            >
              <button
                className="h-[32px] px-4 rounded-lg border border-[var(--hairline-light)] bg-[var(--canvas-elevated)] text-[var(--ink)] text-[13px] cursor-pointer transition-colors hover:bg-[var(--canvas-mid)] disabled:opacity-50 flex items-center gap-1.5"
                onClick={() => void checkForUpdates()}
                disabled={updateStatus === 'checking' || updateStatus === 'downloading' || updateStatus === 'ready'}
              >
                <Download className="w-3.5 h-3.5" />
                {updateStatus === 'checking' ? t('settings.checkingUpdates') : t('settings.checkForUpdates')}
              </button>
            </SettingRow>
            {updateStatus === 'upToDate' && (
              <div className="text-[12px] text-[var(--success)] mt-2 flex items-center gap-1">
                <span>{t('settings.upToDate')}</span>
              </div>
            )}
            {updateStatus === 'available' && (
              <div className="text-[12px] text-[var(--accent-gold)] mt-2 flex items-center gap-2">
                <span>{t('settings.updateAvailable', { version: updateVersion })}</span>
                <button
                  type="button"
                  className="border-none bg-transparent text-[var(--accent-gold)] text-[12px] cursor-pointer hover:underline p-0"
                  onClick={() => void installUpdate()}
                >
                  {t('update.download')}
                </button>
              </div>
            )}
            {updateStatus === 'downloading' && (
              <div className="mt-2">
                <div className="text-[12px] text-[var(--ink-tertiary)]">
                  {t('update.downloading', { percent: updateProgress })}
                </div>
                <div className="mt-1.5 h-1.5 rounded-full bg-[var(--canvas-mid)] overflow-hidden">
                  <div
                    className="h-full bg-[var(--accent-gold)] transition-[width] duration-300"
                    style={{ width: `${Math.max(2, updateProgress)}%` }}
                  />
                </div>
              </div>
            )}
            {updateStatus === 'ready' && (
              <div className="text-[12px] text-[var(--success)] mt-2 flex items-center gap-2">
                <span>{t('update.ready')}</span>
                <button
                  type="button"
                  className="border-none bg-transparent text-[var(--accent-gold)] text-[12px] cursor-pointer hover:underline p-0"
                  onClick={() => void restartApp()}
                >
                  {t('update.restart')}
                </button>
              </div>
            )}
            {updateStatus === 'error' && (
              <div className="text-[12px] text-[var(--error)] mt-2">
                {updateErrorContext === 'install'
                  ? t('update.installFailed', { message: updateError })
                  : updateError || t('settings.updateCheckFailed')}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-4 border-t border-[var(--hairline)] flex items-center shrink-0 gap-2">
          <button
            className="w-6 h-6 flex items-center justify-center rounded-[var(--radius-sm)] border-none text-[var(--ink-mute)] cursor-pointer hover:text-[var(--accent-ember)] hover:bg-[var(--canvas-mid)] transition-colors shrink-0"
            onClick={() => refreshAllData()}
            title={t('settings.forceRefreshDesc')}
          >
            <RotateCw className="w-3.5 h-3.5" />
          </button>
          <span className="text-[11px] text-[var(--ink-mute)] flex-1">{t('settings.footer')}</span>
          <button
            className="h-[34px] px-5 rounded-lg border-none bg-[var(--accent-gold)] text-[var(--canvas)] font-medium text-[13px] cursor-pointer transition-colors hover:bg-[var(--accent-gold-soft)]"
            onClick={closeSettings}
          >
            {t('settings.done')}
          </button>
        </div>
      </div>
    </>
  )
}

function Toggle({ checked, onChange }: { checked: boolean; onChange: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={checked}
      className={`w-9 h-5 rounded-full border-none cursor-pointer relative transition-colors shrink-0 ${
        checked ? 'bg-[var(--accent-gold)]' : 'bg-[var(--canvas-mid)]'
      }`}
      onClick={onChange}
    >
      <span
        className={`absolute top-[2px] left-[2px] w-4 h-4 rounded-full bg-[var(--ink)] transition-transform ${
          checked ? 'translate-x-4' : ''
        }`}
      />
    </button>
  )
}

function SettingRow({ label, desc, children }: { label: string; desc?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between py-2.5 border-t border-[var(--hairline)] first:border-t-0">
      <div className="flex-1">
        <div className="text-[13px] text-[var(--ink)]">{label}</div>
        {desc && <div className="text-[12px] text-[var(--ink-tertiary)] mt-0.5">{desc}</div>}
      </div>
      {children}
    </div>
  )
}
