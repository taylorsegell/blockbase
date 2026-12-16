// Blockbase catalog inside Hermes Desktop: a sidebar page, plus a tab that can sit beside a chat.
// Loaded uncompiled by Hermes, so no JSX and no imports beyond the SDK and React.
import { Button, Codicon, CopyButton, EmptyState, host, PALETTE_AREA, ROUTES_AREA, SIDEBAR_NAV_AREA, useTheme } from '@hermes/plugin-sdk'
import { useCallback, useEffect, useRef, useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const ORIGIN = 'http://127.0.0.1:47821'
const PATH = '/blockbase'
const START_COMMAND = 'blockbase ui service install'
const RETRY_MS = 5000

/** The page sends no CORS headers, so an opaque response is the only sign it is up. */
async function catalogIsUp() {
  try {
    await fetch(`${ORIGIN}/`, { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(4000) })
    return true
  } catch {
    return false
  }
}

function CatalogFrame({ mode }) {
  const frame = useRef(null)
  // Later theme changes go by message, so switching themes never reloads the page.
  const [src] = useState(() => `${ORIGIN}/?embedded=1&theme=${mode}#home`)
  const sendTheme = useCallback(() => {
    frame.current?.contentWindow?.postMessage({ type: 'blockbase:theme', theme: mode }, ORIGIN)
  }, [mode])
  useEffect(sendTheme, [sendTheme])

  // SandboxedFrame gives an http: page an opaque origin, and the catalog server refuses module
  // scripts from one. This frame keeps the catalog's own loopback origin, which is never the app's,
  // and allows no popups, modals or top navigation.
  return jsx('iframe', {
    ref: frame,
    src,
    title: 'Blockbase catalog',
    sandbox: 'allow-scripts allow-same-origin allow-forms allow-downloads',
    allow: 'clipboard-write',
    referrerPolicy: 'no-referrer',
    onLoad: sendTheme,
    className: 'min-h-0 w-full flex-1 border-0'
  })
}

function Catalog({ ctx, onOpenTab }) {
  const { renderedMode } = useTheme()
  const [status, setStatus] = useState('checking')
  const [reloads, setReloads] = useState(0)

  useEffect(() => {
    if (status === 'up') return
    let live = true
    const check = async () => {
      const up = await catalogIsUp()
      if (live) setStatus(up ? 'up' : 'down')
    }
    void check()
    const timer = setInterval(check, RETRY_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [status, reloads])

  const reload = () => {
    setStatus('checking')
    setReloads((count) => count + 1)
  }
  const tool = (icon, label, onClick) =>
    jsx(Button, { variant: 'ghost', size: 'icon-sm', title: label, 'aria-label': label, onClick, children: jsx(Codicon, { name: icon }) })

  return jsxs('div', {
    className: 'flex h-full min-h-0 flex-col',
    children: [
      jsxs('div', {
        className: 'flex shrink-0 items-center justify-end gap-1 px-2 py-1',
        children: [
          onOpenTab && tool('split-horizontal', 'Open as a tab', onOpenTab),
          tool('refresh', 'Reload catalog', reload),
          tool('link-external', 'Open in browser', () => void ctx.os.openExternal(`${ORIGIN}/#home`))
        ]
      }),
      status === 'up' && jsx(CatalogFrame, { mode: renderedMode }, reloads),
      status === 'down' &&
        jsx(EmptyState, {
          className: 'flex-1',
          title: 'Your Blockbase catalog isn’t running',
          description: `Run “${START_COMMAND}” in a terminal. This page opens the catalog when it starts.`,
          action: jsx(CopyButton, { appearance: 'button', text: START_COMMAND, label: 'Copy command', showLabel: true })
        })
    ]
  })
}

export default {
  id: 'blockbase',
  name: 'Blockbase',
  register(ctx) {
    let closeTab
    const openTab = () => {
      closeTab = host.openWorkspace('blockbase-catalog', { title: 'Blockbase', minWidth: '360px', render: () => jsx(Catalog, { ctx }) })
    }
    const canOpenTab = typeof host.openWorkspace === 'function'
    ctx.onDispose(() => closeTab?.())

    ctx.registerMany([
      { id: 'page', area: ROUTES_AREA, data: { path: PATH }, render: () => jsx(Catalog, { ctx, onOpenTab: canOpenTab ? openTab : undefined }) },
      { id: 'nav', area: SIDEBAR_NAV_AREA, data: { path: PATH, label: 'Blockbase', codicon: 'library' } },
      {
        id: 'open',
        area: PALETTE_AREA,
        data: { id: 'blockbase.open', label: 'Open Blockbase', keywords: ['components', 'catalog', 'blocks', 'ui'], run: () => host.navigate(PATH) }
      },
      ...(canOpenTab
        ? [{ id: 'open-tab', area: PALETTE_AREA, data: { id: 'blockbase.openTab', label: 'Open Blockbase as a tab', keywords: ['components', 'catalog', 'panel'], run: openTab } }]
        : [])
    ])
  }
}
