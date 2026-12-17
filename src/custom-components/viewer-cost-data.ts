import type { FragmentsManager, ModelIdMap } from '@thatopen/components'
import type { FragmentsModel, ItemAttribute, ItemData } from '@thatopen/fragments'
import { convertCurrency, convertUnits } from './conversion'
import { finiteCost } from './cost-table-totals'
import { readIfcBatch } from './ifc-read'
import type { ReportIfcIssue } from './ifc-read'

export function getLocalId(item?: ItemData): number | undefined {
    const id = (item?._localId as ItemAttribute | undefined)?.value
    return typeof id === 'number' ? id : undefined
}

export function mapItemsByLocalId(items: ItemData[] = []): Record<number, ItemData> {
    const indexed: Record<number, ItemData> = {}
    for (const item of items) {
        const id = getLocalId(item)
        if (id !== undefined) indexed[id] = item
    }
    return indexed
}

export function attributeValue(item: ItemData | undefined, name: string) {
    return (item?.[name] as ItemAttribute | undefined)?.value
}

export function relatedItems(item: ItemData | undefined, name: string): ItemData[] {
    const relation = item?.[name]
    return Array.isArray(relation) ? relation : []
}

type CostItem = {
    name: string
    description: string
    objectType: string
    controlledIds: number[]
    costValueIds: number[]
}

type CostValueDetails = {
    appliedValue: ItemData | undefined
    unitBasis: ItemData | undefined
    components: ItemData[]
}

function createModelCostReader(model: FragmentsModel, report: ReportIfcIssue) {
    const costItems = new Map<number, CostItem | undefined>()
    const appliedValues = new Map<number, ItemData | undefined>()
    const readItems = (ids: number[], config: Parameters<FragmentsModel['getItemsData']>[1], description: string, required = false) =>
        readIfcBatch(ids, batch => model.getItemsData(batch, config), `${model.modelId} ${description}`, report, required)
    const readRelations = async (ids: number[], required = true) =>
        new Map(await readIfcBatch(ids, async batch => [...await model.getRelations(batch)], `${model.modelId} relations`, report, required))

    async function readCostItems(ids: Iterable<number>) {
        const requested = [...new Set(ids)]
        const missing = requested.filter(id => !costItems.has(id))
        if (missing.length) {
            const [items, relations] = await Promise.all([
                readItems(missing, { attributesDefault: false, attributes: ['Name', 'Description', 'ObjectType'] }, 'cost item', true),
                readRelations(missing),
            ])
            const byId = mapItemsByLocalId(items)
            for (const id of missing) {
                const item = byId[id]
                const links = relations.get(id)?.data
                const costItem = attributeValue(item, '_category') === 'IFCCOSTITEM' ? {
                    name: String(attributeValue(item, 'Name') || 'nd'),
                    description: String(attributeValue(item, 'Description') || 'nd'),
                    objectType: String(attributeValue(item, 'ObjectType') || '').trim().toUpperCase(),
                    controlledIds: links?.Controls ?? [],
                    costValueIds: links?.CostValues ?? [],
                } : undefined
                costItems.set(id, costItem)
            }
        }
        return new Map(requested.map(id => [id, costItems.get(id)]))
    }

    async function readAppliedValues(ids: Iterable<number>) {
        const requested = [...new Set(ids)]
        const missing = requested.filter(id => !appliedValues.has(id))
        if (missing.length) {
            const values = mapItemsByLocalId(await readItems(missing, {
                attributesDefault: false,
                attributes: ['ValueComponent', 'Currency'],
                relations: {
                    AppliedValue: { attributes: true, relations: true },
                    UnitComponent: { attributes: true, relations: false },
                },
            }, 'applied cost value'))
            for (const id of missing) appliedValues.set(id, relatedItems(values[id], 'AppliedValue')[0])
        }
        return new Map(requested.map(id => [id, appliedValues.get(id)]))
    }

    async function readCostValueDetails(ids: Iterable<number>) {
        const requested = [...new Set(ids)]
        if (!requested.length) return new Map<number, CostValueDetails>()
        const [values, relations] = await Promise.all([
            readAppliedValues(requested),
            readRelations(requested, false),
        ])
        const detailIds = new Set<number>()
        for (const { data } of relations.values()) {
            if (data.UnitBasis?.length) detailIds.add(data.UnitBasis[0])
            for (const id of data.Components ?? []) detailIds.add(id)
        }
        const details = mapItemsByLocalId(await readItems([...detailIds], {
            attributesDefault: true,
            relationsDefault: { attributes: true, relations: true },
        }, 'unit basis or price component'))
        return new Map<number, CostValueDetails>(requested.map(id => {
            const data = relations.get(id)?.data
            return [id, {
                appliedValue: values.get(id),
                unitBasis: details[data?.UnitBasis?.[0] ?? -1],
                components: (data?.Components ?? []).map(componentId => details[componentId]).filter(Boolean),
            }]
        }))
    }

    return { readCostItems, readAppliedValues, readCostValueDetails, readItems, readRelations }
}

// The caller scopes each reader to one analysis or inspection.
export function createCostReader(fragments: FragmentsManager, report: ReportIfcIssue = () => {}) {
    const readers = new WeakMap<FragmentsModel, ReturnType<typeof createModelCostReader>>()
    return (modelId: string) => {
        const model = fragments.list.get(modelId)
        if (!model) return
        let reader = readers.get(model)
        if (!reader) {
            reader = createModelCostReader(model, report)
            readers.set(model, reader)
        }
        return reader
    }
}

export type ReadCostModel = NonNullable<ReturnType<ReturnType<typeof createCostReader>>>
export type ReadCostData = ReturnType<typeof createCostReader>
export type CostAssignment = { elementId: number, costItemId: number, item: CostItem, valueId?: number }

export async function readAnalysisAssignments(
    idsByModel: ModelIdMap,
    getReader: ReadCostData,
    costAssignmentType: string,
    scope: ModelIdMap | undefined,
    report: ReportIfcIssue,
    signal?: AbortSignal,
) {
    const assignments = new Map<string, CostAssignment[]>()
    for (const [modelId, ids] of Object.entries(idsByModel)) {
        if (signal?.aborted) break
        const reader = getReader(modelId)
        if (!reader) continue
        const records: CostAssignment[] = []
        for (const [costItemId, item] of await reader.readCostItems(ids)) {
            if (!item) {
                report(`${modelId} unreadable cost item #${costItemId}`)
                continue
            }
            if (item.objectType !== costAssignmentType) continue
            if (item.controlledIds.length !== 1) {
                report(`${modelId} cost item #${costItemId} has ${item.controlledIds.length} Controls`)
                continue
            }
            const [elementId] = item.controlledIds
            if (scope && !scope[modelId]?.has(elementId)) continue
            if (item.costValueIds.length !== 1) {
                report(`${modelId} cost item #${costItemId} has ${item.costValueIds.length} CostValues`)
            }
            records.push({ elementId, costItemId, item, valueId: item.costValueIds.length === 1 ? item.costValueIds[0] : undefined })
        }
        if (records.length) assignments.set(modelId, records)
    }
    return assignments
}

export type ElementCostIdentity = {
    Model: string
    ItemId: number
    GlobalId: string
    ElementName: string
    ElementObjectType: string
    ElementIfcClass: string
}

export function costElementIdentity(modelId: string, itemId: number, item?: ItemData): ElementCostIdentity {
    return {
        Model: modelId,
        ItemId: itemId,
        GlobalId: String(attributeValue(item, '_guid') || 'nd'),
        ElementName: String(attributeValue(item, 'Name') || 'nd'),
        ElementObjectType: String(attributeValue(item, 'ObjectType') || 'nd'),
        ElementIfcClass: String(attributeValue(item, '_category') || 'nd'),
    }
}

export async function readCostElements(reader: ReadCostModel, ids: number[]) {
    return mapItemsByLocalId(await reader.readItems(ids, {
        attributesDefault: false, attributes: ['Name', 'ObjectType'],
    }, 'controlled element'))
}

export type ElementCostRow = ElementCostIdentity & {
    CostItemId: number
    CostItemName: string
    CostItemDescription: string
    Cost: number | null
    Currency: string
    Quantity?: number
    QuantityUnit: string
    CostItemUnitCost?: number
    CostItemUnitCurrency: string
    ComponentsCostValues: ItemData[]
}

export async function readAssignedCostRows(
    modelId: string,
    reader: ReadCostModel,
    assignments: CostAssignment[],
    unitCostCategory: string,
    includeDetails = true,
) {
    const ids = [...new Set(assignments.map(assignment => assignment.elementId))]
    const valueIds = assignments.flatMap(({ valueId }) => valueId === undefined ? [] : [valueId])
    const [items, appliedValues, details] = await Promise.all([
        readCostElements(reader, ids),
        includeDetails ? undefined : reader.readAppliedValues(valueIds),
        includeDetails ? reader.readCostValueDetails(valueIds) : undefined,
    ])
    return assignments.map(({ elementId, costItemId, item, valueId }): ElementCostRow => {
        const detail = valueId === undefined ? undefined : details?.get(valueId)
        const applied = valueId === undefined ? undefined : detail?.appliedValue ?? appliedValues?.get(valueId)
        const amount = attributeValue(applied, 'ValueComponent')
        const unitBasis = detail?.unitBasis
        const quantity = attributeValue(unitBasis, 'ValueComponent')
        const unitCost = detail?.components.find(component =>
            String(attributeValue(component, 'Category') ?? '').trim().toUpperCase() === unitCostCategory)
        const unitApplied = relatedItems(unitCost, 'AppliedValue')[0]
        const unitValue = attributeValue(unitApplied, 'ValueComponent')
        return {
            ...costElementIdentity(modelId, elementId, items[elementId]),
            CostItemId: costItemId,
            CostItemName: item.name,
            CostItemDescription: item.description,
            Cost: finiteCost(amount),
            Currency: currencyOf(applied),
            Quantity: finiteCost(quantity) ?? undefined,
            QuantityUnit: convertUnits(String(attributeValue(relatedItems(unitBasis, 'UnitComponent')[0], 'Name') || '')),
            CostItemUnitCost: finiteCost(unitValue) ?? undefined,
            CostItemUnitCurrency: currencyOf(unitApplied),
            ComponentsCostValues: relatedItems(unitCost, 'Components'),
        }
    })
}

export async function readElementCostRows(
    fragments: FragmentsManager,
    selection: ModelIdMap,
    names: string[],
    getReader: ReturnType<typeof createCostReader>,
    unitCostCategory: string,
    includeDetails = true,
    signal?: AbortSignal,
    report: ReportIfcIssue = () => {},
) {
    const records: ElementCostRow[] = []
    const nameFilter = new Set(names)
    const matches = (item: CostItem | undefined): item is CostItem =>
        Boolean(item && (!nameFilter.size || nameFilter.has(item.name)))

    for (const [modelId, ids] of Object.entries(selection)) {
        if (signal?.aborted) return []
        const model = fragments.list.get(modelId)
        const reader = getReader(modelId)
        if (!model || !reader || !ids.size) continue
        const itemIds = [...ids]
        const relations = await reader.readRelations(itemIds)
        const assignments = new Set<number>()
        for (const { data } of relations.values()) {
            for (const id of data.HasAssignments ?? []) assignments.add(id)
        }
        const costItems = await reader.readCostItems(assignments)
        const selectedAssignments: CostAssignment[] = []
        for (const elementId of itemIds) {
            for (const costItemId of new Set(relations.get(elementId)?.data.HasAssignments ?? [])) {
                const item = costItems.get(costItemId)
                if (!matches(item)) continue
                const valid = item.controlledIds.length === 1 && item.controlledIds[0] === elementId && item.costValueIds.length === 1
                if (!valid) report(`${modelId} cost item #${costItemId} has an invalid Controls or CostValues relation`)
                selectedAssignments.push({ elementId, costItemId, item, valueId: valid ? item.costValueIds[0] : undefined })
            }
        }
        const rows = await readAssignedCostRows(modelId, reader, selectedAssignments, unitCostCategory, includeDetails)
        if (signal?.aborted || fragments.list.get(modelId) !== model) return []
        for (const row of rows) records.push(row)
    }
    return records
}

export function currencyOf(applied: ItemData | undefined) {
    return convertCurrency(String(attributeValue(relatedItems(applied, 'UnitComponent')[0], 'Currency') || 'nd'))
}
