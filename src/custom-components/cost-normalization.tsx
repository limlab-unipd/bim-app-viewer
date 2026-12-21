import type { FragmentsModel, ItemData } from '@thatopen/fragments'
import { attributeValue, mapItemsByLocalId, relatedItems } from './viewer-cost-data'
import { readIfcBatch } from './ifc-read'
import type { ReportIfcIssue } from './ifc-read'

export type NormalizationParameter =
    | { kind: 'None' | 'Volume' }
    | { kind: 'Number', value: number | undefined }
    | { kind: 'Attribute', name: string }
    | { kind: 'Property', source: string, setName: string, name: string }

export type Operator = 'Divide' | 'Multiply'

export function parseNormalizationNumber(input: unknown): number | undefined {
    if (typeof input === 'number') return Number.isFinite(input) ? input : undefined
    if (typeof input !== 'string') return
    const text = input.trim()
    if (!/^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:[eE][+-]?\d+)?$/.test(text)) return
    const value = Number(text.replace(',', '.'))
    return Number.isFinite(value) ? value : undefined
}

function readProperty(sets: ItemData[], setName: string, name: string, quantity = false) {
    for (const set of sets) {
        if (attributeValue(set, 'Name') !== setName) continue
        const property = relatedItems(set, quantity ? 'Quantities' : 'HasProperties')
            .find(item => attributeValue(item, 'Name') === name)
        if (!property) continue
        const category = String(attributeValue(property, '_category')).replace('IFCQUANTITY', '').toLowerCase()
        const attribute = quantity ? category.charAt(0).toUpperCase() + category.slice(1) + 'Value' : 'NominalValue'
        return parseNormalizationNumber(attributeValue(property, attribute))
    }
}

async function loadTypePropertySets(model: FragmentsModel, ids: number[], report: ReportIfcIssue) {
    const readRelations = (keys: number[]) => readIfcBatch(keys,
        async batch => [...await model.getRelations(batch)], `${model.modelId} type relations`, report)
    const itemLinks = await readRelations(ids)
    const typeByItem = new Map<number, number>()
    for (const [id, { data }] of itemLinks) {
        if (data.IsTypedBy?.length) typeByItem.set(id, data.IsTypedBy[0])
    }
    const typeIds = [...new Set(typeByItem.values())]
    if (!typeIds.length) return new Map<number, ItemData[]>()

    const typeLinks = await readRelations(typeIds)
    const setIds = new Set<number>()
    for (const [, { data }] of typeLinks) {
        for (const id of data.HasPropertySets ?? []) setIds.add(id)
    }
    if (!setIds.size) return new Map<number, ItemData[]>()

    const sets = mapItemsByLocalId(await readIfcBatch([...setIds], batch => model.getItemsData(batch, {
        attributesDefault: true,
        relations: { HasProperties: { attributes: true, relations: false } },
    }), `${model.modelId} property set`, report))
    const setsByType = new Map<number, ItemData[]>()
    for (const [id, { data }] of typeLinks) {
        setsByType.set(id, (data.HasPropertySets ?? []).map(setId => sets[setId]).filter(Boolean))
    }
    return new Map([...typeByItem].map(([id, type]) => [id, setsByType.get(type) ?? []]))
}

export async function resolveNormalization(
    model: FragmentsModel | undefined,
    itemIds: Set<number>,
    first: NormalizationParameter,
    second: NormalizationParameter,
    report: ReportIfcIssue = () => {},
) {
    const ids = [...itemIds]
    const parameters = [first, second]
    const byId: Record<number, ItemData> = {}
    const volumes = new Map<number, number>()
    let typeSets = new Map<number, ItemData[]>()

    if (model && ids.length && first.kind !== 'None') {
        const needsInstances = parameters.some(parameter => parameter.kind === 'Property' && parameter.source !== 'Type')
        const attributes = parameters.flatMap(parameter => parameter.kind === 'Attribute' ? [parameter.name] : [])
        if (needsInstances || attributes.length) {
            Object.assign(byId, mapItemsByLocalId(await readIfcBatch(ids, batch => model.getItemsData(batch, needsInstances ? {
                attributesDefault: true,
                relations: { IsDefinedBy: { attributes: true, relations: true } },
            } : { attributesDefault: false, attributes }), `${model.modelId} normalization data`, report)))
        }
        if (parameters.some(parameter => parameter.kind === 'Property' && parameter.source === 'Type')) {
            typeSets = await loadTypePropertySets(model, ids, report)
        }
        if (parameters.some(parameter => parameter.kind === 'Volume')) {
            // Fragments exposes only an aggregate volume, so request one volume per element.
            const batchSize = 64
            for (let start = 0; start < ids.length; start += batchSize) {
                const batch = ids.slice(start, start + batchSize)
                const values = await Promise.allSettled(batch.map(id => model.getItemsVolume([id])))
                values.forEach((result, index) => {
                    if (result.status === 'fulfilled' && Number.isFinite(result.value)) volumes.set(batch[index], result.value)
                    else report(`${model.modelId} volume #${batch[index]}`)
                })
            }
        }
    }

    function lookup(parameter: NormalizationParameter, id: number) {
        let value: number | undefined
        switch (parameter.kind) {
            case 'None': return 1
            case 'Number': value = parameter.value; break
            case 'Volume': value = volumes.get(id); break
            case 'Attribute': {
                const attribute = attributeValue(byId[id], parameter.name)
                value = parseNormalizationNumber(attribute)
                break
            }
            case 'Property': {
                const sets = parameter.source === 'Type' ? typeSets.get(id) ?? [] : relatedItems(byId[id], 'IsDefinedBy')
                const quantity = parameter.source === 'Quantity'
                value = readProperty(sets, quantity ? 'BaseQuantities' : parameter.setName, parameter.name, quantity)
                break
            }
        }
        return Number.isFinite(value) ? value : undefined
    }

    const resolved = new Map<number, [number | undefined, number | undefined]>()
    return (id: number) => {
        let values = resolved.get(id)
        if (!values) {
            values = [first.kind === 'None' ? undefined : lookup(first, id), lookup(second, id)]
            resolved.set(id, values)
        }
        return values
    }
}

export function normalizeCost(
    cost: number | null,
    first: number | undefined,
    second: number | undefined,
    operatorOne: Operator,
    operatorTwo?: Operator,
) {
    if (cost === null || !Number.isFinite(cost) || first === undefined || !Number.isFinite(first)) return null
    if (operatorOne === 'Divide' && first === 0) return null
    const intermediate = operatorOne === 'Divide' ? cost / first : cost * first
    if (!Number.isFinite(intermediate)) return null
    if (!operatorTwo) return intermediate
    if (second === undefined || !Number.isFinite(second) || (operatorTwo === 'Divide' && second === 0)) return null
    const normalized = operatorTwo === 'Divide' ? intermediate / second : intermediate * second
    return Number.isFinite(normalized) ? normalized : null
}
