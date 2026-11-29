import { create } from 'zustand'
import { useSettingsStore } from '@/stores/useSettingsStore'

const MIN_RIGHT_PANEL_WIDTH = 240
/** Fallback when the DOM is unavailable (tests/SSR). */
const FALLBACK_PANEL_WIDTH = 720
/** A docked AI panel shares the row with the page, so it stays narrower. */
const MAX_DOCKED_PANEL_WIDTH = 600
const MIN_SIDEBAR_WIDTH = 200
const MAX_SIDEBAR_WIDTH = 400
/** Preferred width of the page area beside the sidebar. */
const MIN_CONTENT_WIDTH = 640
const DEFAULT_SIDEBAR_WIDTH = 260

/** Whether the AI panel currently floats above the page instead of docking. */
function isFloatingPanel(): boolean {
  return useSettingsStore.getState().settings.aiChatStyle !== 'dock'
}

/** Cap the AI panel according to its float/dock style. */
function maxRightPanelWidth(): number {
  if (typeof window === 'undefined' || typeof document === 'undefined') return FALLBACK_PANEL_WIDTH
  const sidebar =
    Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w')) ||
    DEFAULT_SIDEBAR_WIDTH
  if (!isFloatingPanel()) {
    return Math.max(
      MIN_RIGHT_PANEL_WIDTH,
      Math.min(MAX_DOCKED_PANEL_WIDTH, window.innerWidth - sidebar - MIN_CONTENT_WIDTH),
    )
  }
  // A floating panel may cover the whole content area up to the sidebar edge.
  return Math.max(MIN_RIGHT_PANEL_WIDTH, window.innerWidth - sidebar)
}

interface UIState {
  settingsOpen: boolean
  projectDialogOpen: boolean
  projectSwitcherOpen: boolean
  rightPanelVisible: boolean
  rightPanelWidth: number
  /** True while the user drags the AI panel resize handle; disables width transitions. */
  rightPanelResizing: boolean
  sidebarWidth: number
  toggleSettings: () => void
  closeSettings: () => void
  closeRightPanel: () => void
  setProjectDialogOpen: (open: boolean) => void
  setProjectSwitcherOpen: (open: boolean) => void
  toggleRightPanel: () => void
  setRightPanelWidth: (w: number) => void
  setRightPanelResizing: (resizing: boolean) => void
  setSidebarWidth: (w: number) => void
}

export const useUIStore = create<UIState>((set, get) => ({
  settingsOpen: false,
  projectDialogOpen: false,
  projectSwitcherOpen: false,
  rightPanelVisible: true,
  rightPanelWidth: 320,
  rightPanelResizing: false,
  sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
  toggleSettings: () => set((s) => ({ settingsOpen: !s.settingsOpen })),
  closeSettings: () => set({ settingsOpen: false }),
  closeRightPanel: () => set({ rightPanelVisible: false }),
  setProjectDialogOpen: (open) => set({ projectDialogOpen: open }),
  setProjectSwitcherOpen: (open) => set({ projectSwitcherOpen: open }),
  toggleRightPanel: () => {
    set((s) => ({ rightPanelVisible: !s.rightPanelVisible }))
    if (get().rightPanelVisible) {
      // The window may have shrunk while the panel was hidden; re-clamp.
      get().setRightPanelWidth(get().rightPanelWidth)
      get().setSidebarWidth(get().sidebarWidth)
    }
  },
  setRightPanelWidth: (w) => {
    const clamped = Math.max(MIN_RIGHT_PANEL_WIDTH, Math.min(maxRightPanelWidth(), w))
    set({ rightPanelWidth: clamped })
    document.documentElement.style.setProperty('--right-panel-w', `${clamped}px`)
    localStorage.setItem('mythpen-right-panel-width', String(clamped))
  },
  setRightPanelResizing: (resizing) => set({ rightPanelResizing: resizing }),
  setSidebarWidth: (w) => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return
    // Only a docked panel reserves layout space beside the page.
    const { rightPanelVisible, rightPanelWidth } = get()
    const reserved = !isFloatingPanel() && rightPanelVisible ? rightPanelWidth : 0
    const maxByViewport = window.innerWidth - reserved - MIN_CONTENT_WIDTH
    const max = Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, maxByViewport))
    const clamped = Math.max(MIN_SIDEBAR_WIDTH, Math.min(max, w))
    set({ sidebarWidth: clamped })
    document.documentElement.style.setProperty('--sidebar-w', `${clamped}px`)
    localStorage.setItem('mythpen-sidebar-width', String(clamped))
  },
}))
