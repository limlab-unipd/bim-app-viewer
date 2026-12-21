type CostColumn = 'Cost' | 'ResourceCost' | 'NormalizedCost'

export function finiteCost(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function addCost(first: number | null, second: number | null) {
    return first === null || second === null ? null : finiteCost(first + second)
}

export function costElementKey(modelId: string, itemId: number) {
    return JSON.stringify([modelId, itemId])
}

type TableGroup<Data> = { data: Data, children?: TableGroup<Data>[] }

export function firstCostLeaf<Data>(row: TableGroup<Data>): Data {
    return row.children?.length ? firstCostLeaf(row.children[0]) : row.data
}

type CostGroup<Row> = { first: Row, cost: number | null, elements: Set<string> }

export function collectCostGroups<Row extends { Model: string, ItemId: number }>(
    rows: readonly Row[],
    groupBy: (row: Row) => string,
    amountOf: (row: Row) => unknown,
) {
    const groups = new Map<string, CostGroup<Row>>()
    for (const data of rows) {
        const key = groupBy(data)
        const group = groups.get(key) ?? { first: data, cost: 0, elements: new Set<string>() }
        group.cost = addCost(group.cost, finiteCost(amountOf(data)))
        group.elements.add(costElementKey(data.Model, data.ItemId))
        groups.set(key, group)
    }
    return groups
}

type CostTableRow = {
    data: Partial<Record<CostColumn, unknown>> & { Currency?: string }
    children?: CostTableRow[]
}

export function createCostSubtotal(column: CostColumn) {
    const cache = new WeakMap<CostTableRow, ReadonlyMap<string, number> | null>()

    function subtotal(row: CostTableRow): ReadonlyMap<string, number> | null {
        if (cache.has(row)) return cache.get(row) ?? null
        const result = calculate(row)
        cache.set(row, result)
        return result
    }

    function calculate(row: CostTableRow) {
        const totals = new Map<string, number>()
        if (row.children?.length) {
            for (const child of row.children) {
                const amounts = subtotal(child)
                if (!amounts) return null
                for (const [currency, value] of amounts) {
                    const sum = addCost(totals.get(currency) ?? 0, value)
                    if (sum === null) return null
                    totals.set(currency, sum)
                }
            }
        } else {
            const value = finiteCost(row.data[column])
            if (value === null) return null
            totals.set(row.data.Currency ?? '', value)
        }
        return totals
    }

    return subtotal
}
