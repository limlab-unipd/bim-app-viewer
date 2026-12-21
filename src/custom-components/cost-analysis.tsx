import type { FragmentsManager, ModelIdMap } from '@thatopen/components'
import { convertUnits } from './conversion'
import { normalizeCost, resolveNormalization } from './cost-normalization'
import type { NormalizationParameter, Operator } from './cost-normalization'
import { addCost, finiteCost } from './cost-table-totals'
import type { ReportIfcIssue } from './ifc-read'
import {
    attributeValue, costElementIdentity, currencyOf, readAnalysisAssignments, readAssignedCostRows,
    readCostElements, relatedItems,
} from './viewer-cost-data'
import type { CostAssignment, ElementCostIdentity, ElementCostRow, ReadCostData, ReadCostModel } from './viewer-cost-data'

export type CostsByModel = Record<string, Record<number, number | null>>
export type NormalizationFormula = {
    first: NormalizationParameter
    second: NormalizationParameter
    operatorOne: Operator
    operatorTwo?: Operator
}

type ResourceCostRow = ElementCostIdentity & {
    CostItemId: number
    ResourceName: string
    ResourceDescription: string
    ResourceCost: number | null
    Currency: string
    QuantityUnit: string
    ResourceUnitCost: number | null
    ElementQuantity: number | null
}

export type NormalizedElementCostRow = ElementCostRow & { NormalizedCost: number | null }
type NormalizedResourceCostRow = ResourceCostRow & { NormalizedCost: number | null }
type AnalysisRows =
    | { kind: 'total', rows: NormalizedElementCostRow[] }
    | { kind: 'resource', rows: NormalizedResourceCostRow[] }

async function readResourceRows(
    modelId: string,
    reader: ReadCostModel,
    assignments: CostAssignment[],
    unitCostCategory: string,
    resourceCategory: string,
): Promise<ResourceCostRow[]> {
    const ids = [...new Set(assignments.map(assignment => assignment.elementId))]
    const [items, values] = await Promise.all([
        readCostElements(reader, ids),
        reader.readCostValueDetails(assignments.flatMap(({ valueId }) => valueId === undefined ? [] : [valueId])),
    ])
    const rows: ResourceCostRow[] = []
    const categoryOf = (item: Parameters<typeof attributeValue>[0]) =>
        String(attributeValue(item, 'Category') ?? '').trim().toUpperCase()
    for (const { elementId, costItemId, valueId } of assignments) {
        const detail = valueId === undefined ? undefined : values.get(valueId)
        const unit = detail?.components.find(component => categoryOf(component) === unitCostCategory)
        const components = relatedItems(unit, 'Components')
        // A missing breakdown leaves the resource contribution unknown.
        const resources = components.length
            ? components.filter(component => !categoryOf(component) || categoryOf(component) === resourceCategory)
            : [undefined]
        if (!resources.length) continue
        const quantity = finiteCost(attributeValue(detail?.unitBasis, 'ValueComponent'))
        const identity = costElementIdentity(modelId, elementId, items[elementId])
        const quantityUnit = convertUnits(String(attributeValue(relatedItems(detail?.unitBasis, 'UnitComponent')[0], 'Name') || ''))
        for (const component of resources) {
            const applied = relatedItems(component, 'AppliedValue')[0]
            const unitCost = finiteCost(attributeValue(applied, 'ValueComponent'))
            // AppliedValue already includes the amount of resource needed for one unit of the element.
            const amount = categoryOf(component) !== resourceCategory || unitCost === null || quantity === null
                ? null : finiteCost(unitCost * quantity)
            rows.push({
                ...identity,
                CostItemId: costItemId,
                ResourceName: String(attributeValue(component, 'Name') || 'nd'),
                ResourceDescription: String(attributeValue(component, 'Description') || 'nd'),
                ResourceCost: amount,
                Currency: currencyOf(applied),
                QuantityUnit: quantityUnit,
                ResourceUnitCost: unitCost,
                ElementQuantity: quantity,
            })
        }
    }
    return rows
}

export async function collectCostAnalysis(
    fragments: FragmentsManager,
    idsByModel: ModelIdMap,
    scope: ModelIdMap | undefined,
    reader: ReadCostData,
    categories: { assignment: string, unitCost: string, resource?: string, elementClasses?: ReadonlySet<string> },
    formula: NormalizationFormula,
    removeNulls: boolean,
    report: ReportIfcIssue,
    signal: AbortSignal,
) {
    const assignments = await readAnalysisAssignments(idsByModel, reader, categories.assignment, scope, report, signal)
    const data: AnalysisRows = categories.resource ? { kind: 'resource', rows: [] } : { kind: 'total', rows: [] }
    const costs: CostsByModel = Object.fromEntries([...fragments.list.keys()].map(modelId => [modelId, {}]))
    const { first, second, operatorOne, operatorTwo } = formula
    const normalized = first.kind !== 'None'
    let missingParameters = false
    for (const [modelId, records] of assignments) {
        if (signal.aborted) break
        const modelReader = reader(modelId)
        if (!modelReader) continue
        const amounts: Record<number, number | null> = costs[modelId]
        const addRows = async <Row extends ElementCostIdentity>(
            rows: Row[],
            amountOf: (row: Row) => number | null,
            target: (Row & { NormalizedCost: number | null })[],
        ) => {
            if (signal.aborted) return
            const eligibleRows = categories.elementClasses
                ? rows.filter(row => categories.elementClasses?.has(row.ElementIfcClass))
                : rows
            const lookup = normalized
                ? await resolveNormalization(fragments.list.get(modelId), new Set(eligibleRows.map(row => row.ItemId)), first, second, report)
                : undefined
            const calculated = eligibleRows.map(row => {
                const raw = amountOf(row)
                const parameters = lookup?.(row.ItemId)
                if (parameters?.includes(undefined)) missingParameters = true
                const normalizedCost = parameters ? normalizeCost(raw, ...parameters, operatorOne, operatorTwo) : null
                const amount = normalized ? normalizedCost : raw
                amounts[row.ItemId] = addCost(row.ItemId in amounts ? amounts[row.ItemId] : 0, amount)
                return { ...row, NormalizedCost: normalizedCost }
            })
            if (normalized && removeNulls) {
                for (const row of calculated) {
                    if (amounts[row.ItemId] !== null) target.push(row)
                }
                for (const id of Object.keys(amounts)) {
                    if (amounts[Number(id)] === null) delete amounts[Number(id)]
                }
            } else {
                for (const row of calculated) target.push(row)
            }
        }
        if (data.kind === 'resource' && categories.resource) {
            await addRows(await readResourceRows(modelId, modelReader, records, categories.unitCost, categories.resource),
                row => row.ResourceCost, data.rows)
        } else if (data.kind === 'total') {
            await addRows(await readAssignedCostRows(modelId, modelReader, records, categories.unitCost),
                row => row.Cost, data.rows)
        }
    }
    return { data, costs, missingParameters }
}
