import type { Chart, Panel, Table, TableChildren, TableGroup, TableRowData } from '@thatopen/ui'

// Waiting for a paint only requires the viewport and column metadata, regardless of row shape.
export type ResultTable = Pick<Table,
    'isConnected' | 'getBoundingClientRect' | 'clientHeight' | 'shadowRoot' | 'updateComplete'> & {
    readonly value: readonly unknown[]
    readonly columns: readonly { name: string }[]
    readonly hiddenColumns: readonly string[]
}

function visibleRowsRendered(container: TableChildren<TableRowData>, top: number, bottom: number): boolean {
    const groups = container.shadowRoot?.querySelectorAll<TableGroup<TableRowData>>('bim-table-group')
    if (!groups?.length) return !container.data.length

    // Skip groups above the viewport without traversing the entire table.
    let first = 0
    let end = groups.length
    while (first < end) {
        const middle = Math.floor((first + end) / 2)
        if (groups[middle].getBoundingClientRect().bottom <= top) first = middle + 1
        else end = middle
    }

    for (let index = first; index < groups.length; index++) {
        const group = groups[index]
        if (group.getBoundingClientRect().top >= bottom) break
        const row = group.rowElement
        if (!row) return false
        const rowRect = row.getBoundingClientRect()
        if (rowRect.top < bottom && rowRect.bottom > top && !row.shadowRoot?.querySelector('bim-table-cell')) return false

        const children = group.childrenElement
        if (children && children.getBoundingClientRect().bottom > top && !visibleRowsRendered(children, top, bottom)) {
            return false
        }
    }
    return true
}

function visibleTableRendered(table?: ResultTable) {
    if (!table?.isConnected || !table.value.length) return true
    if (!table.columns.some(column => !table.hiddenColumns.includes(column.name))) return true
    const rect = table.getBoundingClientRect()
    if (!rect.width || rect.left >= window.innerWidth || rect.right <= 0) return true
    const bottom = Math.min(rect.top + table.clientHeight, window.innerHeight)
    if (bottom <= Math.max(0, rect.top)) return true

    const root = table.shadowRoot
    const header = root?.querySelector<HTMLElement>('bim-table-row[is-header]')
    const headerRect = header?.getBoundingClientRect()
    if (header && headerRect && headerRect.top < bottom && headerRect.bottom > Math.max(0, rect.top)
        && !header.shadowRoot?.querySelector('bim-table-cell')) return false
    const body = root?.querySelector<TableChildren<TableRowData>>('bim-table-children')
    if (!body) return false
    const top = Math.max(0, rect.top, header?.parentElement?.getBoundingClientRect().bottom ?? 0)
    return top >= bottom || visibleRowsRendered(body, top, bottom)
}

export async function waitForCostResultPaint(
    panel: Panel,
    table: ResultTable | undefined,
    chart: Chart,
    isCurrent: () => boolean,
) {
    if (!isCurrent()) return
    await Promise.all([
        panel.updateComplete,
        table?.isConnected ? table.updateComplete : undefined,
        chart.isConnected ? chart.updateComplete : undefined,
    ])
    const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    // BUI renders table cells lazily when their rows intersect the viewport.
    while (isCurrent()) {
        await nextFrame()
        if (!isCurrent()) return
        if (visibleTableRendered(table)) {
            // The following frame runs after the browser has painted the ready cells.
            await nextFrame()
            return isCurrent() ? performance.now() : undefined
        }
    }
}
