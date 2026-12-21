import type { ModelIdMap } from '@thatopen/components'
import type { collectCostAnalysis, NormalizationFormula } from './cost-analysis'
import type { NormalizationParameter, Operator } from './cost-normalization'

export const resultLimit = 10

export type CostSettings = {
    resource: string
    classes: string[]
    exclude: boolean
    names: string
    normalize: boolean
    parameters: [NormalizationParameter, NormalizationParameter]
    slots: [number, number]
    operators: [Operator, Operator]
    removeNulls: boolean
    range: { min: number, max: number, interval: 'Inside' | 'Outside', mode: 'Cost' | 'Relative' }
    palette: string
}

// Local IDs are safe only for the exact same instance of an open model.
export type Selection = ({ model: string } & (
    { guids: string[] } | { instance: number, localIds: number[] }
))[]
export type Configuration = CostSettings & { selection?: Selection }
export type Calculation = {
    key: string
    result: Awaited<ReturnType<typeof collectCostAnalysis>>
    scope: ModelIdMap
    count: number
}
export type HistoryEntry = {
    config: Configuration
    name?: string
    time: number
    calculation?: Calculation
}

export function formulaFor(settings: CostSettings): NormalizationFormula {
    const { parameters, slots, operators } = settings
    const first = settings.normalize ? parameters[slots[0]] : { kind: 'None' } as const
    const second = first.kind !== 'None' ? parameters[slots[1]] : { kind: 'None' } as const
    return { first, second, operatorOne: operators[0], operatorTwo: second.kind === 'None' ? undefined : operators[1] }
}

export function analysisName(config: CostSettings) {
    const { first, second, operatorOne, operatorTwo } = formulaFor(config)
    function term(parameter: NormalizationParameter, operator?: Operator) {
        if (parameter.kind === 'None') return ''
        const label = parameter.kind === 'Number' ? parameter.value
            : 'name' in parameter ? parameter.name || parameter.kind : parameter.kind
        return (operator === 'Divide' ? ' / ' : ' × ') + label
    }
    const name = config.resource.toLowerCase().replace(/\b\w/g, char => char.toUpperCase())
    return (name.endsWith(' Cost') ? name : name + ' Cost') + term(first, operatorOne) + term(second, operatorTwo)
}

export function costNames(names: string) {
    return [...new Set(names.split(',').map(name => name.trim()).filter(Boolean))].sort()
}

// Compare effective filters independent of selection order and JSON field order.
function identity(config: Configuration, includePalette = true) {
    const { range, selection, parameters, slots, operators } = config
    return JSON.stringify([
        config.resource, costNames(config.names),
        selection ? [...selection].sort((a, b) => a.model < b.model ? -1 : 1).map(group => 'guids' in group
            ? [group.model, [...group.guids].sort()] : [group.model, group.instance, [...group.localIds].sort((a, b) => a - b)])
            : [config.exclude, config.classes.includes('ALL IFC CLASSES') ? ['ALL IFC CLASSES'] : [...config.classes].sort()],
        config.normalize && [parameters.map(p => {
            if (p.kind === 'Property') return [p.kind, p.source, p.setName, p.name]
            if (p.kind === 'Attribute') return [p.kind, p.name]
            if (p.kind === 'Number') return [p.kind, p.value]
            return p.kind
        }), slots, operators],
        config.removeNulls, range.min, range.max, range.interval, range.mode, includePalette && config.palette,
    ])
}

export class CostHistory {
    // Newest calculations first. Restoring an existing result does not change FIFO order.
    entries: HistoryEntry[] = []
    active?: HistoryEntry
    onChange = () => {}

    findResult(key: string) {
        return this.entries.find(entry => entry.calculation?.key === key)?.calculation?.result
    }

    record(config: Configuration, calculation: Calculation, restored?: HistoryEntry) {
        const key = restored ? undefined : identity(config)
        const duplicate = restored ?? this.entries.find(entry => identity(entry.config) === key)
        const paletteOnly = !restored && this.active && this.active.config.palette !== config.palette
            && identity(this.active.config, false) === identity(config, false)
        const entry = restored ?? (paletteOnly ? this.active : duplicate) ?? { config, time: Date.now() }
        if (duplicate && duplicate !== entry) {
            entry.name ??= duplicate.name
            this.entries.splice(this.entries.indexOf(duplicate), 1)
        }
        if (!entry.calculation) {
            this.entries = [entry, ...this.entries.filter(other => other !== entry)]
            entry.time = Date.now()
        }
        entry.config = config
        entry.calculation = calculation
        this.active = entry
        let count = 0
        for (const other of this.entries) {
            if (other.calculation && ++count > resultLimit) delete other.calculation
        }
        this.onChange()
    }

    replaceWithActive(target: HistoryEntry) {
        const source = this.active
        if (!source?.calculation || target === source) return
        // Explicit update merges the two entries to keep configurations unique.
        target.name ??= source.name
        target.config = source.config
        target.calculation = source.calculation
        target.time = Date.now()
        this.entries = [target, ...this.entries.filter(entry => entry !== source && entry !== target)]
        this.active = target
        this.onChange()
    }

    remove(entry?: HistoryEntry) {
        this.entries = entry ? this.entries.filter(other => other !== entry) : []
        if (!entry || entry === this.active) this.active = undefined
        this.onChange()
    }

    deactivate() {
        if (!this.active) return
        this.active = undefined
        this.onChange()
    }

    invalidate() {
        for (const entry of this.entries) delete entry.calculation
        this.active = undefined
        this.onChange()
    }

    exportFile() {
        const analyses = this.entries.filter(entry => !isSessionOnly(entry.config))
            .map(({ config, name, time }) => ({ config, name, time }))
        return JSON.stringify({ version: 1, analyses })
    }

    importFile(text: string, resources: string[], classes: string[], palettes: string[]) {
        const file = JSON.parse(text)
        if (file?.version !== 1 || !Array.isArray(file.analyses)) throw new Error('Unsupported history format')
        const keys = new Set(this.entries.map(entry => identity(entry.config)))
        const added: HistoryEntry[] = []
        for (const item of file.analyses) {
            const config = item?.config
            // Earlier version 1 exports used this label for the same linear range.
            if (config?.range?.mode === 'Percentile') config.range.mode = 'Relative'
            if (!validSettings(config, resources, classes, palettes)
                || (item.name !== undefined && typeof item.name !== 'string')
                || !Number.isFinite(item.time) || !Number.isFinite(new Date(item.time).getTime())) {
                throw new Error('Invalid cost configuration')
            }
            const key = identity(config)
            if (keys.has(key)) continue
            keys.add(key)
            added.push({ config, name: item.name, time: item.time })
        }
        this.entries = this.entries.concat(added)
        this.onChange()
        return added.length
    }
}

export function isSessionOnly(config: Configuration) {
    return config.selection?.some(group => 'localIds' in group) ?? false
}

function validSettings(c: Configuration, resources: string[], classes: string[], palettes: string[]) {
    function validParameter(p: NormalizationParameter) {
        switch (p?.kind) {
            case 'None': case 'Volume': return true
            case 'Number': return p.value === undefined || Number.isFinite(p.value)
            case 'Attribute': return typeof p.name === 'string'
            case 'Property': return ['Instance', 'Type', 'Quantity'].includes(p.source)
                && typeof p.name === 'string' && typeof p.setName === 'string'
            default: return false
        }
    }
    const r = c?.range
    const s = c?.selection
    return r && resources.includes(c.resource) && palettes.includes(c.palette)
        && Array.isArray(c.classes) && c.classes.every(name => classes.includes(name))
        && typeof c.names === 'string' && [c.exclude, c.normalize, c.removeNulls].every(value => typeof value === 'boolean')
        && Array.isArray(c.parameters) && c.parameters.length === 2 && c.parameters.every(validParameter)
        && Array.isArray(c.slots) && c.slots.length === 2 && c.slots.every(i => i === 0 || i === 1)
        && Array.isArray(c.operators) && c.operators.length === 2 && c.operators.every(op => ['Divide', 'Multiply'].includes(op))
        && [formulaFor(c).first, formulaFor(c).second].every(p => p.kind !== 'Number' || p.value !== undefined)
        && ['Inside', 'Outside'].includes(r.interval) && ['Cost', 'Relative'].includes(r.mode)
        && Number.isFinite(r.min) && Number.isFinite(r.max) && r.min >= 0 && r.min <= r.max
        && (r.mode === 'Cost' ? r.min <= 999999 && r.max >= 1 && r.max <= 1000000 : r.min <= 0.99 && r.max >= 0.01 && r.max <= 1)
        && (s === undefined || (Array.isArray(s) && s.length > 0
            && s.every(group => typeof group?.model === 'string' && !('localIds' in group)
                && Array.isArray(group.guids) && group.guids.length > 0
                && group.guids.every(id => typeof id === 'string' && id.length > 0) && new Set(group.guids).size === group.guids.length)
            && new Set(s.map(group => group.model)).size === s.length))
}
