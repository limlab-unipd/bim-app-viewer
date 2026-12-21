import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { runnerImport } from 'vite'

const historyPath = fileURLToPath(new URL('../src/custom-components/cost-history.tsx', import.meta.url))
const { module: { CostHistory, analysisName, formulaFor } } = await runnerImport(historyPath, { configFile: false })

const settings = (min = 0) => ({
    resource: 'TOTAL COST', classes: ['IFCWALL', 'IFCSLAB'], exclude: false, names: 'A,B',
    normalize: false, parameters: [{ kind: 'None' }, { kind: 'None' }],
    slots: [0, 1], operators: ['Divide', 'Multiply'], removeNulls: true,
    range: { min, max: 1, interval: 'Inside', mode: 'Relative' }, palette: 'blues',
})
const result = { costs: {}, data: { kind: 'total', rows: [] }, missingParameters: false }
const calculation = { key: 'total', result, scope: {}, count: 0 }
const options = [['TOTAL COST'], ['IFCWALL', 'IFCSLAB'], ['blues', 'viridis']]

test('palette edits preserve the active name, filters branch, and duplicates match across the history', () => {
    const h = new CostHistory()
    h.record(settings(), calculation)
    const original = h.active
    original.name = 'Walls'
    h.record({ ...settings(), palette: 'viridis' }, calculation)
    assert.equal(h.active, original)
    assert.equal(original.name, 'Walls')
    h.record(settings(0.5), calculation)
    assert.equal(h.entries.length, 2)
    assert.equal(h.findResult('total'), result)
    h.record({ ...settings(), classes: ['IFCSLAB', 'IFCWALL'], names: 'B, A', palette: 'viridis' }, calculation)
    assert.equal(h.active, original)
    assert.equal(h.entries.length, 2)
    assert.equal(h.entries[0].config.range.min, 0.5)
})

test('FIFO drops only results, even after restores, and invalidating models keeps every configuration', () => {
    const h = new CostHistory()
    for (let i = 0; i < 10; i++) h.record(settings(i / 100), { ...calculation, key: String(i) })
    const oldest = h.entries.at(-1)
    h.record(oldest.config, oldest.calculation, oldest)
    h.record(settings(0.1), calculation)
    assert.equal(h.entries.length, 11)
    assert.equal(h.findResult('0'), undefined)
    assert.equal(oldest.calculation, undefined)
    h.record(oldest.config, calculation, oldest)
    assert.equal(h.entries[0], oldest)
    assert.equal(h.findResult('1'), undefined)
    assert.equal(h.entries.filter(entry => entry.calculation).length, 10)
    h.invalidate()
    assert.equal(h.entries.length, 11)
    assert.ok(h.entries.every(entry => !entry.calculation))
    assert.equal(h.active, undefined)
})

test('imports more than ten configurations without results and rejects a malformed file atomically', () => {
    const h = new CostHistory()
    for (let i = 0; i < 15; i++) h.record(settings(i / 100), calculation)
    const text = h.exportFile()
    assert.ok(!text.includes('calculation'))
    const other = new CostHistory()
    assert.equal(other.importFile(text, ...options), 15)
    assert.equal(other.importFile(text, ...options), 0)
    assert.ok(other.entries.every(entry => !entry.calculation))
    const invalid = JSON.parse(text)
    invalid.analyses[0].config.range.min = 0.75
    invalid.analyses[1].config.palette = 'invalid'
    assert.throws(() => other.importFile(JSON.stringify(invalid), ...options))
    assert.equal(other.entries.length, 15)
})

test('legacy Percentile ranges import as Relative and deduplicate without changing the bounds', () => {
    const h = new CostHistory()
    const config = settings(0.35)
    config.range.mode = 'Percentile'
    const legacy = JSON.stringify({ version: 1, analyses: [{ config, time: 1 }] })
    assert.equal(h.importFile(legacy, ...options), 1)
    assert.deepEqual(h.entries[0].config.range, settings(0.35).range)
    assert.equal(JSON.parse(h.exportFile()).analyses[0].config.range.mode, 'Relative')
    assert.equal(h.importFile(legacy, ...options), 0)
    h.record(settings(0.35), calculation)
    assert.equal(h.entries.length, 1)
})

test('IFC selections match regardless of order, and explicit update merges into the named target', () => {
    const h = new CostHistory()
    const selected = guids => ({ ...settings(), selection: [{ model: 'Building', guids }] })
    h.record(selected(['a', 'b']), calculation)
    const target = h.active
    target.name = 'Selection'
    h.record(selected(['b', 'a']), calculation)
    assert.equal(h.active, target)
    h.record(selected(['c']), calculation)
    h.replaceWithActive(target)
    assert.equal(h.entries.length, 1)
    assert.equal(h.active.name, 'Selection')
    assert.deepEqual(h.active.config.selection, selected(['c']).selection)
    h.remove(target)
    assert.equal(h.findResult('total'), undefined)
    assert.equal(h.active, undefined)
})

test('model-local selections cannot leak into exported files or be injected on import', () => {
    const h = new CostHistory()
    const config = { ...settings(), selection: [{ model: 'Building', instance: 1, localIds: [17] }] }
    h.record(config, calculation)
    assert.equal(h.entries.length, 1)
    assert.equal(JSON.parse(h.exportFile()).analyses.length, 0)
    const file = JSON.stringify({ version: 1, analyses: [{ config, time: Date.now() }] })
    assert.throws(() => h.importFile(file, ...options))
})

test('normalization respects parameter order and both operators', () => {
    const config = { ...settings(), normalize: true, slots: [1, 0], parameters: [{ kind: 'Number', value: 2.5 }, { kind: 'Volume' }] }
    assert.equal(analysisName(config), 'Total Cost / Volume × 2.5')
    assert.equal(formulaFor(config).first.kind, 'Volume')
    assert.equal(formulaFor(config).second.value, 2.5)
})
