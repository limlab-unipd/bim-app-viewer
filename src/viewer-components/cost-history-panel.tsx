import * as BUI from '@thatopen/ui'
import { addOverlay } from '../custom-components/addOverlay'
import { colorScaleLabels, colorScaleList } from '../custom-components/colors'
import { analysisName, isSessionOnly, resultLimit, type CostHistory, type HistoryEntry } from '../custom-components/cost-history'

// Keep icon-only controls usable even if the Iconify service is offline.
const icon = (path: string) => ({
    body: `<path d="${path}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`,
})
BUI.Manager.addIconsCollection({
    import: icon('M12 15V3m-5 5 5-5 5 5M4 15v5h16v-5'),
    export: icon('M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5'),
    delete: icon('M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7'),
    select: icon('M10 5h10M10 10h10M10 15h3M4 5h1M4 10h1M4 15h1M15 18l2 2 5-6'),
    deselect: icon('M10 5h10M10 10h10M10 15h4M4 5h1M4 10h1M4 15h1M16 15l5 5m0-5-5 5'),
    rename: icon('M4 16 17 3l4 4L8 20l-5 1zM14 6l4 4'),
    update: icon('M20 5v6h-6M20 11a8 8 0 1 0-2 7'),
    history: icon('M3 4v6h6M3 10a9 9 0 1 1 2 8M12 7v5l3 2'),
}, { prefix: 'cost' })

export function createCostHistoryPanel(
    history: CostHistory, restore: (entry: HistoryEntry) => Promise<void>,
    resources: string[], classes: string[], lifecycle: AbortSignal,
) {
    const title = (entry: HistoryEntry) => entry.name || analysisName(entry.config)
    const importHistory = () => {
        const input = document.createElement('input')
        input.type = 'file'
        input.accept = '.json'
        input.onchange = async () => {
            const file = input.files?.[0]
            if (!file) return
            try {
                const text = await file.text()
                if (lifecycle.aborted) return
                const count = history.importFile(text, resources, classes, Object.keys(colorScaleList))
                addOverlay(BUI.html`Imported ${count} new configurations. Duplicates were skipped.`)
            } catch {
                addOverlay(BUI.html`Could not import this file. Choose a valid cost history JSON file.`, 'warning')
            }
        }
        input.click()
    }
    const exportHistory = () => {
        const skipped = history.entries.filter(entry => isSessionOnly(entry.config)).length
        if (skipped) {
            addOverlay(BUI.html`Skipped ${skipped} session-only selections without unique IFC GlobalIds.`, 'warning')
            if (skipped === history.entries.length) return
        }
        const link = document.createElement('a')
        link.href = URL.createObjectURL(new Blob([history.exportFile()], { type: 'application/json' }))
        link.download = 'analysis.costhistory.json'
        link.click()
        setTimeout(() => URL.revokeObjectURL(link.href), 1000)
    }
    let editing: HistoryEntry | undefined
    const rename = (entry: HistoryEntry) => {
        editing = entry
        render({})
        const input = panel.querySelector<HTMLInputElement>('.history-name-input')
        input?.focus()
        input?.select()
    }
    const finishRename = (entry: HistoryEntry, input: HTMLInputElement, save: boolean) => {
        if (editing !== entry) return
        editing = undefined
        if (save) entry.name = input.value.trim() || undefined
        render({})
    }
    const editName = (entry: HistoryEntry) => BUI.html`
        <input class="history-name-input" aria-label="Analysis name" .value=${title(entry)}
            @blur=${(event: FocusEvent) => finishRename(entry, event.currentTarget as HTMLInputElement, true)}
            @keydown=${(event: KeyboardEvent) => {
                event.stopPropagation()
                if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return
                event.preventDefault()
                finishRename(entry, event.currentTarget as HTMLInputElement, event.key === 'Enter')
            }}>
    `
    const action = (label: string, icon: string, click: () => void, disabled = false) => BUI.html`
        <bim-button icon=${'cost:' + icon} tooltip-title=${label} aria-label=${label} role="button"
            tabindex=${disabled ? -1 : 0} ?disabled=${disabled} @click=${click}
            @keydown=${(event: KeyboardEvent) => {
                if (event.key !== 'Enter' && event.key !== ' ') return
                event.preventDefault()
                ;(event.currentTarget as BUI.Button).click()
            }}></bim-button>
    `
    const search = (event: Event) => {
        const query = (event.currentTarget as BUI.TextInput).value.trim().toLowerCase()
        render({ query })
    }
    const update = (entry: HistoryEntry) => {
        if (history.active && window.confirm(`Replace “${title(entry)}” with the displayed analysis “${title(history.active)}”? The two entries will be merged.`)) {
            history.replaceWithActive(entry)
        }
    }
    const remove = (entry?: HistoryEntry) => {
        if (window.confirm(entry ? `Delete “${title(entry)}” from history?` : 'Delete all analyses from history?')) history.remove(entry)
    }
    const describe = (entry: HistoryEntry) => {
        const { config, time } = entry
        const { range, palette, selection } = config
        const scope = selection
            ? selection.map(item => item.model + ' (' + ('guids' in item ? item.guids : item.localIds).length + ')').join(', ')
            : (config.exclude ? 'Exclude ' : '') + (config.classes.includes('ALL IFC CLASSES')
                ? 'All IFC classes' : config.classes.join(', ') || 'All IFC classes')
        const filter = [scope, config.names, range.interval + ' ' + range.min + '–' + range.max + ' ' + range.mode].filter(Boolean)
        const params = config.normalize ? config.parameters.map((p, index) => {
            const value = p.kind === 'Property' ? [p.source, p.setName, p.name].filter(Boolean).join(' · ')
                : p.kind === 'Attribute' ? p.name : p.kind === 'Number' ? p.value : p.kind
            return 'NP' + (index + 1) + ' · ' + value
        }) : []
        const details = [title(entry), analysisName(config), ...params, ...filter, colorScaleLabels[palette],
            config.removeNulls ? 'Remove null values' : 'Keep null values']
        const tooltip = [...new Set(details), new Date(time).toLocaleString()].join('\n')
        return { entry, filter: filter.join(' · '), tooltip }
    }
    const card = ({ entry, filter, tooltip }: ReturnType<typeof describe>, index: number) => {
        const { config, calculation, time } = entry
        const date = new Date(time)
        const active = history.active === entry
        const gradient = colorScaleList[config.palette].map(([, color]) => color).join(',')
        return BUI.html`
            <div class="history-card" ?data-active=${active} style="--row-index: ${index}">
                <div class="history-header">
                    ${editing === entry ? editName(entry) : BUI.html`<strong>${title(entry)}</strong>`}
                    <div class="history-actions">
                        ${action('Rename', 'rename', () => rename(entry))}
                        ${action('Update', 'update', () => update(entry), !history.active || active)}
                        ${action('Delete', 'delete', () => remove(entry))}
                    </div>
                </div>
                <button class="history-restore" title=${tooltip} @click=${() => restore(entry)}
                    aria-label=${(calculation ? 'Restore ' : 'Calculate ') + title(entry)} aria-current=${active}>
                    <span class="history-settings">
                        <span>${filter}</span>
                        <span class="history-palette" style=${'background:linear-gradient(to right,' + gradient + ')'}></span>
                    </span>
                    ${isSessionOnly(config) ? BUI.html`<span>Session only · Missing unique IFC GlobalIds</span>` : null}
                    <span class="history-meta">
                        ${calculation ? (active ? 'Active · ' : '') + calculation.count + ' elements' : 'Click to calculate'}
                        <time datetime=${date.toISOString()}>${date.toLocaleDateString('it-IT')} · ${date.toLocaleTimeString('it-IT', { timeStyle: 'short' })}</time>
                    </span>
                </button>
            </div>`
    }
    const collapsed = new Set<string>()
    const group = (calculated: boolean, items: ReturnType<typeof describe>[]) => {
        const label = calculated ? 'Calculated' : 'Not calculated'
        const closed = collapsed.has(label)
        // Fit longer lists into the same animation window as the three normalization rows.
        const intervals = Math.max(2, items.length - 1)
        const toggle = () => {
            if (closed) collapsed.delete(label)
            else collapsed.add(label)
            render({})
        }
        return BUI.html`
            <div class="history-group">
                <button class="history-toggle" aria-expanded=${!closed} @click=${toggle}>
                    ${label} (${items.length}${calculated ? '/' + resultLimit : ''})
                </button>
                <div class="history-list" ?inert=${closed} style="--row-intervals: ${intervals}">
                    <div>${items.map(card)}</div>
                </div>
            </div>`
    }
    const results = (query: string) => {
        if (!history.entries.length) return BUI.html`<p>Run COLOR or import a history file to get started.</p>`
        const terms = query.split(',').map(term => term.trim()).filter(Boolean)
        const items = history.entries.map(describe).filter(({ tooltip }) => {
            if (!terms.length) return true
            const text = tooltip.toLowerCase()
            return terms.some(term => text.includes(term))
        })
        if (!items.length) return BUI.html`<p role="status">No matching analyses.</p>`
        return [group(true, items.filter(item => item.entry.calculation)),
            group(false, items.filter(item => !item.entry.calculation))]
    }
    const [panel, render] = BUI.Component.create<BUI.PanelSection, { query: string }>(({ query }) => BUI.html`
        <bim-panel-section label=${'Cost Analyses History (' + history.entries.length + ')'} icon="cost:history">
            <div class="cost-history" aria-busy="false">
                <p>Up to ${resultLimit} analysis results are cached for quick access. Older configurations are retained and can be recalculated.</p>
                <div class="history-toolbar">
                    ${action('Import', 'import', importHistory)}
                    ${action('Export', 'export', exportHistory, !history.entries.length)}
                    ${action('Clear history', 'delete', () => remove(), !history.entries.length)}
                    <bim-text-input name="Search cost analyses" placeholder="Search..." debounce="300"
                        @input=${search}></bim-text-input>
                </div>
                ${results(query)}
            </div>
        </bim-panel-section>`, { query: '' })
    const content = panel.querySelector<HTMLElement>('.cost-history')!
    history.onChange = () => render({})
    const setBusy = (busy: boolean) => {
        content.inert = busy
        content.setAttribute('aria-busy', String(busy))
    }
    return { panel, setBusy }
}
