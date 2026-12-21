type SidePanel = 'left' | 'right' | 'down'
export type ViewerPanel = SidePanel | 'world'

function firstVisibleRow(table: HTMLElement) {
    const root = table.shadowRoot
    const header = root?.querySelector('bim-table-row[is-header]')?.parentElement
    if (!root || !header || typeof root.elementFromPoint !== 'function') return
    const rect = table.getBoundingClientRect()
    const x = rect.left + table.clientWidth / 2
    const y = Math.max(rect.top, header.getBoundingClientRect().bottom) + 1
    if (y >= rect.bottom) return

    // The row is nested inside the shadow roots of the table and its groups.
    let node = root.elementFromPoint(x, y)
    while (node && node !== table) {
        const row = node.closest<HTMLElement>('bim-table-row:not([is-header])')
        if (row) return row
        const shadow = node.shadowRoot
        const hit = shadow?.elementFromPoint?.(x, y)
        if (!hit || hit.getRootNode() !== shadow) return
        node = hit
    }
}

export function createViewerPanelLayout(
    panels: Record<ViewerPanel, HTMLElement>,
    toolbar: HTMLElement,
    onVisibilityChange: (isOpen: (panel: ViewerPanel) => boolean) => void,
) {
    const element = document.createElement('div')
    element.className = 'viewer-panel-layout'

    const open = new Set<SidePanel>()
    const positions = new WeakMap<HTMLElement, { top: number, left: number, row?: HTMLElement, rowOffset: number }>()
    const size = { left: 30, right: 25, down: 50 }
    let settingsOpen = false

    for (const [id, panel] of Object.entries(panels)) {
        panel.style.gridArea = id === 'world' ? 'right' : id
        element.append(panel)
    }
    toolbar.style.gridArea = 'toolbar'
    element.append(toolbar)

    function isOpen(panel: ViewerPanel) {
        return panel === 'world' ? settingsOpen : !settingsOpen && open.has(panel)
    }

    // Both the section and table hosts can scroll. Their instances stay mounted.
    function scrollers(panel: HTMLElement) {
        return [panel, ...panel.querySelectorAll<HTMLElement>('bim-panel, bim-panel-section, bim-table')]
    }

    function updateTracks() {
        const left = isOpen('left')
        const right = isOpen('right') || isOpen('world')
        const down = isOpen('down')
        const row = (middle: string) => [left && 'left', middle, right && 'right'].filter(Boolean).join(' ')
        const areas = [row('toolbar'), row('empty')]
        if (down) areas.push([left && 'left', 'down', right && (left ? 'down' : 'right')].filter(Boolean).join(' '))
        element.style.gridTemplateAreas = areas.map(area => '"' + area + '"').join(' ')
        element.style.gridTemplateColumns = [left && size.left + '%', 'minmax(0, 1fr)', right && size.right + '%'].filter(Boolean).join(' ')
        element.style.gridTemplateRows = 'auto minmax(0, 1fr)' + (down ? ' ' + size.down + '%' : '')
        for (const edge of ['left', 'right', 'down'] as const) {
            element.style.setProperty('--viewer-panel-' + edge, size[edge] + '%')
        }
    }

    const handles = new Map<SidePanel, HTMLElement>()
    for (const edge of ['left', 'right', 'down'] as const) {
        const handle = document.createElement('div')
        handle.className = 'viewer-panel-divider'
        handle.dataset.edge = edge
        handle.addEventListener('pointerdown', event => {
            if (event.button !== 0) return
            event.preventDefault()
            handle.setPointerCapture(event.pointerId)
        })
        handle.addEventListener('pointermove', event => {
            if (!handle.hasPointerCapture(event.pointerId)) return
            const rect = element.getBoundingClientRect()
            if (!rect.width || !rect.height) return
            const ratio = edge === 'down' ? (rect.bottom - event.clientY) / rect.height
                : edge === 'right' ? (rect.right - event.clientX) / rect.width
                : (event.clientX - rect.left) / rect.width
            size[edge] = Math.min(edge === 'down' ? 75 : 44, Math.max(12, ratio * 100))
            updateTracks()
        })
        handles.set(edge, handle)
        element.append(handle)
    }

    function updateVisibility() {
        updateTracks()
        for (const [id, panel] of Object.entries(panels)) panel.hidden = !isOpen(id as ViewerPanel)
        for (const [id, handle] of handles) handle.hidden = !isOpen(id) && !(id === 'right' && isOpen('world'))
        element.classList.toggle('has-left-panel', isOpen('left'))
        element.classList.toggle('has-right-panel', isOpen('right'))
        element.classList.toggle('has-bottom-panel', isOpen('down'))
        onVisibilityChange(isOpen)
        for (const panel of Object.values(panels)) {
            if (panel.hidden) continue
            for (const scroller of scrollers(panel)) {
                const position = positions.get(scroller)
                if (!position) continue
                scroller.scrollTop = position.top
                scroller.scrollLeft = position.left
                if (position.row?.isConnected && position.row.getClientRects().length) {
                    scroller.scrollTop += position.row.getBoundingClientRect().top
                        - scroller.getBoundingClientRect().top - position.rowOffset
                }
            }
        }
    }

    function changeVisibility(change: () => void) {
        for (const panel of Object.values(panels)) {
            if (panel.hidden) continue
            for (const scroller of scrollers(panel)) {
                const row = scroller.localName === 'bim-table' && scroller.scrollTop ? firstVisibleRow(scroller) : undefined
                positions.set(scroller, {
                    top: scroller.scrollTop,
                    left: scroller.scrollLeft,
                    row,
                    rowOffset: row ? row.getBoundingClientRect().top - scroller.getBoundingClientRect().top : 0,
                })
            }
        }
        change()
        updateVisibility()
    }

    updateVisibility()
    return {
        element,
        previewLeft() {
            const wasOpen = open.has('left')
            const wasSettings = settingsOpen
            if (isOpen('left')) return () => {}
            changeVisibility(() => {
                settingsOpen = false
                open.add('left')
            })
            return () => changeVisibility(() => {
                if (!wasOpen) open.delete('left')
                settingsOpen = wasSettings
            })
        },
        show(panel: SidePanel) {
            if (isOpen(panel)) return
            changeVisibility(() => {
                settingsOpen = false
                open.add(panel)
            })
        },
        toggle(panel: ViewerPanel) {
            changeVisibility(() => {
                if (panel === 'world') {
                    settingsOpen = !settingsOpen
                } else if (settingsOpen) {
                    settingsOpen = false
                    open.add(panel)
                } else if (!open.delete(panel)) {
                    open.add(panel)
                }
            })
        },
    }
}
