import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { runnerImport } from 'vite'

const searchPath = fileURLToPath(new URL('../src/viewer-components/table-search.tsx', import.meta.url))
const { module: { createTableSearch } } = await runnerImport(searchPath, { configFile: false })

const wall = { data: { Name: 'Wall', Storey: 1 } }
const slab = { data: { Name: 'Slab', Storey: 2 } }
const door = { data: { Name: 'Door', Storey: 1 } }
const windowRow = { data: { Name: 'WINDOW', Storey: 2 } }

test('multi-value searches ignore case in free text and column values', () => {
    const table = { data: [wall, windowRow, door] }
    const search = createTableSearch(table)
    for (const query of ['wall,window', 'WALL,WINDOW', 'WaLl, WiNdOw', 'Name?WALL,window']) {
        search.apply(query)
        assert.deepEqual(table.data, [wall, windowRow])
    }
    search.apply('Name?wall,WiNdOw&Storey?2')
    assert.deepEqual(table.data, [windowRow])
})

test('no matches keep the source columns and clear like a native single-value search', () => {
    const data = [wall, windowRow, door]
    const table = {
        data,
        // BUI computes column visibility from the source, independently of filtered rows.
        get hiddenColumns() {
            return this.data.some(row => 'Storey' in row.data) ? ['Storey'] : []
        },
        get value() {
            const query = this.queryString?.toLowerCase()
            return query ? this.data.filter(row => row.data.Name.toLowerCase().includes(query)) : this.data
        },
    }
    const search = createTableSearch(table)
    for (const query of ['missing', 'missing,unknown']) {
        search.apply('wall,window')
        search.apply(query)
        assert.deepEqual(table.value, [])
        assert.deepEqual(table.hiddenColumns, ['Storey'])
        assert.equal(table.data, data)
    }
    search.apply('window,door')
    assert.deepEqual(table.value, [windowRow, door])
    search.apply('')
    assert.equal(table.value, data)
})

test('multi-value searches keep matching children and restore the full tree for native search', () => {
    const data = [{ data: { Name: 'Building' }, children: [wall, slab, door] }]
    const table = { data, queryString: 'Wall' }
    const search = createTableSearch(table)
    search.apply('Name?Wall,Slab&Storey?1')
    assert.equal(table.queryString, null)
    assert.deepEqual(table.data[0].children, [wall])
    search.apply('Slab,Door')
    assert.deepEqual(table.data[0].children, [slab, door])
    search.apply('Wall')
    assert.equal(table.data, data)
    assert.equal(table.queryString, 'Wall')
})

test('changing selection replaces the search scope without affecting another table', () => {
    const table = { data: [wall, slab, door] }
    const other = { data: [door, wall] }
    const search = createTableSearch(table)
    const otherSearch = createTableSearch(other)
    search.apply('Wall,Door')
    otherSearch.onInput({ target: { value: ' Wall,Slab ' } })
    search.replaceRows([slab, door], 'Wall,Door')
    assert.deepEqual(table.data, [door])
    search.apply('')
    assert.deepEqual(table.data, [slab, door])
    assert.equal(table.queryString, null)
    assert.deepEqual(other.data, [wall])
})
