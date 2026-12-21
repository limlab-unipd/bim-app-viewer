import type { Table, TableGroupData, TableRowData, TextInput } from '@thatopen/ui'

// Keep the unfiltered rows with their table so every search starts from the same data.
export function createTableSearch<Row extends TableRowData>(table: Table<Row>) {
    let originalData: TableGroupData<Row>[] | undefined

    function apply(searchString: string) {
        const restoreOriginalData = () => {
            if (!originalData) return
            table.queryString = null
            table.data = originalData
            originalData = undefined
        }

        if (!searchString.includes(',')) {
            restoreOriginalData()
            table.queryString = searchString || null
            return
        }

        const searchConditions = searchString
            .split("&")
            .map((conditionString) => {
                const trimmedCondition = conditionString.trim()
                const columnSeparatorIndex = trimmedCondition.indexOf("?")
                const hasColumnFilter = columnSeparatorIndex > 0
                const columnName = hasColumnFilter ? trimmedCondition.slice(0, columnSeparatorIndex).trim() : null
                const valuesString = hasColumnFilter ? trimmedCondition.slice(columnSeparatorIndex + 1) : trimmedCondition
                const values = valuesString
                    .split(",")
                    .map((value) => value.trim().toLowerCase())
                    .filter((value) => value !== "")
                return { columnName, values }
            })
            .filter(({ values }) => values.length > 0)

        if (searchConditions.length === 0 || searchConditions.every(({ values }) => values.length <= 1)) {
            restoreOriginalData()
            table.queryString = searchString !== "" ? searchString : null
            return
        }

        const rowMatchesSearch = (row: TableGroupData<Row>) => {
            return searchConditions.every(({ columnName, values }) => {
                const cells = columnName ? [row.data[columnName]] : Object.values(row.data)
                return cells.some(cell => {
                    const text = String(cell ?? "").toLowerCase()
                    return values.some(value => text.includes(value))
                })
            })
        }

        const filterRows = (rows: TableGroupData<Row>[]): TableGroupData<Row>[] => {
            const filteredRows: TableGroupData<Row>[] = []
            for (const row of rows) {
                const filteredChildren = row.children ? filterRows(row.children) : []
                if (rowMatchesSearch(row) || filteredChildren.length > 0) {
                    filteredRows.push({
                        data: row.data,
                        ...(filteredChildren.length > 0 ? { children: filteredChildren } : {}),
                    })
                }
            }
            return filteredRows
        }

        const source = originalData ?? table.data
        const matches = filterRows(source)
        if (!matches.length) {
            // BUI derives hidden columns from table.data. Its native search can show
            // an empty result without discarding the rows that define those columns.
            restoreOriginalData()
            table.queryString = searchString
            return
        }
        originalData = source
        table.queryString = null
        table.data = matches
    }

    return {
        apply,
        onInput(event: Event) {
            apply((event.target as TextInput).value.trim())
        },
        replaceRows(rows: TableGroupData<Row>[], searchString: string) {
            originalData = undefined
            table.data = rows
            apply(searchString)
        },
    }
}
