import * as React from 'react'
import { useBlocker, type BlockerFunction } from 'react-router-dom'
import type { ViewerState } from './ViewerStatus'
import { ViewerTour, type TourTargets } from './ViewerTour'
import * as OBC from '@thatopen/components'
import * as BUI from '@thatopen/ui'
import * as FRAGS from '@thatopen/fragments'
import * as BUIC from '@thatopen/ui-obc'
//import * as WEBIFC from 'web-ifc'
import * as THREE from "three"
import * as OBCF from '@thatopen/components-front'
import { getIFCClassNamesFromCodes } from '../custom-components/ifc-code-converter'
import { convertUnits, formatNumber_Cost } from '../custom-components/conversion'
import { normalizeAndMapToColor, groupIdsByNormalizedValuePerModel, getColorRangeKeyByColorValue, getNormalizedValueFromColor, getColorByColorRangeAndColorScale, noCostColor, costColorStyles, updateCostPalette, colorScaleLabels, colorScaleList } from '../custom-components/colors'
import { collectCostGroups, costElementKey, createCostSubtotal, finiteCost, firstCostLeaf } from '../custom-components/cost-table-totals'
import Stats from 'stats.js'
import { addOverlay } from '../custom-components/addOverlay'
import { createViewerPanelLayout } from './viewer-panel-layout'
import { setupViewerToolbar } from './viewer-toolbar'
import type { ViewerPanel } from './viewer-panel-layout'
import { createTableSearch } from './table-search'
import { waitForCostResultPaint, type ResultTable } from './cost-result-paint'
import { attributeValue, createCostReader, currencyOf, mapItemsByLocalId, readElementCostRows, relatedItems } from '../custom-components/viewer-cost-data'
import type { ElementCostIdentity, ElementCostRow } from '../custom-components/viewer-cost-data'
import { parseNormalizationNumber } from '../custom-components/cost-normalization'
import { collectCostAnalysis } from '../custom-components/cost-analysis'
import type { CostsByModel, NormalizedElementCostRow } from '../custom-components/cost-analysis'
import type { NormalizationParameter } from '../custom-components/cost-normalization'
import { CostHistory, costNames, formulaFor, type CostSettings, type HistoryEntry, type Selection } from '../custom-components/cost-history'
import { createCostHistoryPanel } from './cost-history-panel'

// These constants: 
// - are fundamental for the whole viewer to identify different IfcCostItem and IfcCostValue instances in the IFC model;
// - could be personalized to different uses but must be consistent with the values used in the IFC file;
// - define the labels of the dropdown menus for the cost analysis (so they are consistent with the IFC properties they refer to);
// - define the labels used in the ifc file to identify the different instances of IfcCostItem and IfcCostValue;
// - must be written in UPPPER CASE so the code automatically avoids problems with different capitalizations in the ifc files;
// - must be paid attention to their spelling, included special or space charecters
const IfcFileLabel_CostAssignment = 'COST ASSIGNMENT' // ObjectType value of IfcCostItem related (through IfcRelAssignsToControl) to model elements
const IfcFileLabel_TotalCost = 'TOTAL COST' // Category attribute value of IfcCostValue inserted within IfcCostItem instances
const IfcFileLabel_UnitCost = 'UNIT COST' // Category attribute value of IfcCostValue insert within IfcCostValue instances of total cost
const IfcFileLabel_PriceAnalysis_Material = 'MATERIAL' // Category attribute value of IfcCostValue insert within IfcCostValue instances of unit cost for materials resource
const IfcFileLabel_PriceAnalysis_Labor = 'LABOR' // Category attribute value of IfcCostValue insert within IfcCostValue instances of unit cost for labor resource
const IfcFileLabel_PriceAnalysis_Equipment = 'EQUIPMENT' // Category attribute value of IfcCostValue insert within IfcCostValue instances of unit cost for equipment resource

type ColorsByModel = Record<string, Record<string, string>>

type CostTableRow = Pick<ElementCostRow, 'Model' | 'ItemId' | 'ElementName' | 'Currency'>

type CostAnalysisView = {
    analysisKey: string
    settingsKey: string
    rangeKey: string
    palette: string
    scope: OBC.ModelIdMap
    table?: ResultTable
    updatePalette: (colors: ColorsByModel, palette: string) => void
}

// Both tables display element identifiers. CostItemId belongs to the source assignment.
function elementColumns(row: ElementCostIdentity) {
    const { Model, ItemId, GlobalId, ElementName, ElementObjectType, ElementIfcClass } = row
    return { Model, ItemId, GlobalId, ElementName, ElementObjectType, ElementIfcClass }
}

type ViewerProps = { onStatus: (state: ViewerState) => void }

function setupViewer(container: BUI.Viewport, onStatus: ViewerProps['onStatus'], onTourReady: (targets: TourTargets) => void) {
    const components = new OBC.Components()
    const fragments = components.get(OBC.FragmentsManager)
    const history = new CostHistory()
    const hasWork = () => history.entries.length > 0 || (fragments.initialized && fragments.list.size > 0)
    const ifcImporter = new FRAGS.IfcImporter()
    ifcImporter.addAllAttributes()
    ifcImporter.addAllRelations()
    const importedCategories = getIFCClassNamesFromCodes([...ifcImporter.classes.elements])
    importedCategories.push('ALL IFC CLASSES')
    importedCategories.sort()

    const setViewer = async (lifecycle: AbortSignal, devMode = false) => {
        // A registered world needs a camera even during disposal. Check WebGL first.
        let renderer: OBCF.PostproductionRenderer
        try {
            renderer = new OBCF.PostproductionRenderer(components, container)
        } catch (error) {
            if (!(error instanceof Error) || !/webgl/i.test(error.message)) throw error
            console.error('WebGL initialization failed', error)
            onStatus('webgl')
            return
        }

        //SETTING DEV MODE
        const devElementsVisibility = devMode ? '' : 'none' 
        //VIEWER COMPONENTS
        const finder = components.get(OBC.ItemsFinder)
        const highlighter = components.get(OBCF.Highlighter)
        const ifcLoader = components.get(OBC.IfcLoader)
        const hider = components.get(OBC.Hider)
        const clipper = components.get(OBC.Clipper)
        const casters = components.get(OBC.Raycasters)
        const marker = components.get(OBCF.Marker)
        marker.threshold = 20
        
        let previousSelection: OBC.ModelIdMap
        let modelRevision = 0
        let costAnalysisView: CostAnalysisView | undefined

        // #region SET THREE VIEWER
        //SINGLE VIEWER
        const worlds = components.get(OBC.Worlds)
        const world = worlds.create<
            OBC.SimpleScene,
            OBC.OrthoPerspectiveCamera,
            OBCF.PostproductionRenderer
        >()
        //SCENE
        world.scene = new OBC.SimpleScene(components)
        world.scene.setup()
        world.scene.three.background = new THREE.Color('rgb(53, 53, 70)')
        world.renderer = renderer
        //CAMERA
        world.camera = new OBC.OrthoPerspectiveCamera(components)
        await world.camera.controls.setLookAt(30,30,30,0,0,0) // convenient position for the model we will load
        if (lifecycle.aborted) return
        // #endregion

        // #region COPONENTS GENERAL SETUP
        //INITIALIZE ALL COMPONENTS
        BUIC.Manager.init()
        //BUI.Manager.init()
        components.init()
        casters.get(world)
        clipper.enabled = true
        container.addEventListener('dblclick', () => {
            if (clipper.enabled) clipper.create(world)
        }, { signal: lifecycle })

        const grids = components.get(OBC.Grids)
        const grid = grids.create(world)
        grid.config.color.set('rgba(28, 28, 28, 1)')
        
        world.renderer.postproduction.enabled = true
        world.dynamicAnchor = false

        //VIEW CUBE
        const viewCube = document.createElement("bim-view-cube") as BUIC.ViewCube
        viewCube.camera = world.camera.three
        container.append(viewCube)
        lifecycle.addEventListener('abort', () => viewCube.remove(), { once: true })
        world.camera.controls.addEventListener("update", () => viewCube.updateOrientation())
        viewCube.topText = "TOP"
        viewCube.bottomText = "BOTTOM"
        viewCube.leftText = "LEFT"
        viewCube.rightText = "RIGHT"
        viewCube.frontText = "FRONT"
        viewCube.backText = "BACK"
        const getModelsBoundingSphere = () => {
            const totalBox = new THREE.Box3()
            fragments.list.forEach((model) => {totalBox.union(model.box)})
            if (totalBox.isEmpty()) return null
            const sphere = new THREE.Sphere()
            totalBox.getBoundingSphere(sphere)
            return sphere
        }
        const lookAtModelFromDirection = (direction: THREE.Vector3) => {
            const sphere = getModelsBoundingSphere()
            if (!sphere) return
            const cameraPosition = sphere.center.clone().add(direction.clone().multiplyScalar(sphere.radius))
            world.camera.controls.setLookAt(cameraPosition.x,cameraPosition.y,cameraPosition.z,sphere.center.x,sphere.center.y,sphere.center.z,true)
        }
        viewCube.addEventListener("leftclick", () => {lookAtModelFromDirection(new THREE.Vector3(-1, 0, 0))})
        viewCube.addEventListener("rightclick", () => {lookAtModelFromDirection(new THREE.Vector3(1, 0, 0))})
        viewCube.addEventListener("topclick", () => {lookAtModelFromDirection(new THREE.Vector3(0, 1, 0))})
        viewCube.addEventListener("bottomclick", () => {lookAtModelFromDirection(new THREE.Vector3(0, -1, 0))})
        viewCube.addEventListener("frontclick", () => {lookAtModelFromDirection(new THREE.Vector3(0, 0, 1))})
        viewCube.addEventListener("backclick", () => {lookAtModelFromDirection(new THREE.Vector3(0, 0, -1))})
        viewCube.style.setProperty('--bim-view-cube_x--bgc', 'rgba(59, 60, 79, 0.9)')
        viewCube.style.setProperty('--bim-view-cube_y--bgc', 'rgba(69, 70, 89, 0.9)')
        viewCube.style.setProperty('--bim-view-cube_z--bgc', 'rgba(79, 80, 99, 0.9)')
        viewCube.style.zIndex = '0'
        //END VIEW CUBE

        //components.get(OBC.Raycasters).get(world);

        const axes = new THREE.AxesHelper(1);
        world.scene.three.add(axes);

        highlighter.zoomToSelection = true;
        highlighter.setup({
            world,
            selectMaterialDefinition: {
                // you can change this to define the color of your highligthing
                color: new THREE.Color("rgba(36, 241, 234, 1)"),
                opacity: 1,
                transparent: false,
                renderedFaces: 0,
            },
        })
        highlighter.events.select.onClear.add((modelIdMap) => {
            previousSelection = structuredClone(modelIdMap)
        })
        highlighter.styles.set('transparent', {
            // you can change this to define the color of your highligthing
            color: new THREE.Color("rgba(123, 123, 123, 1)"),
            opacity: 0.3,
            transparent: true,
            renderedFaces: 0, //render only front side
        })

        await ifcLoader.setup({
            autoSetWasm: false,
            wasm: {
                path: "https://unpkg.com/web-ifc@0.0.75/",
                absolute: true,
            },
        });
        if (lifecycle.aborted) return
        fragments.init('/Worker/worker.mjs')
    
        world.camera.controls?.addEventListener("rest", () =>
            fragments.core.update(true),
        );
    
        fragments.list.onItemSet.add(({ value: model }) => {
            modelRevision++
            history.invalidate()
            if (costAnalysisView || loadingLabel.isConnected) {
                onClearPanel(panelDown)
                updateCountLabel({ countItems: 0, countCostItems: 0, countResources: 0 })
            }
            model.useCamera(world.camera.three)
            world.scene.three.add(model.object)
            fragments.core.update(true)
        })
        fragments.core.models.materials.list.onItemSet.add(({ value: material }) => {
            const isLodMaterial = "isLodMaterial" in material && material.isLodMaterial
            if (isLodMaterial) {
                world.renderer!.postproduction.basePass.isolatedMaterials.push(material)
            }
            const isShadowMaterial = "isShadowMaterial" in material && material.isShadowMaterial
            if (isShadowMaterial) {
                world.renderer!.postproduction.basePass.isolatedMaterials.push(material)
            }
            // Remove z fighting
            if (!("isLodMaterial" in material && material.isLodMaterial)) {
                material.polygonOffset = true;
                material.polygonOffsetUnits = 1;
                material.polygonOffsetFactor = Math.random();
            }
        })
        // #endregion

        //postproduction parameters
        const { aoPass } = world.renderer.postproduction
        const aoParameters = {
            radius: 0.25,
            distanceExponent: 1,
            thickness: 1,
            scale: 1,
            samples: 16,
            distanceFallOff: 1,
            screenSpaceRadius: true,
        }
        const pdParameters = {
            lumaPhi: 10,
            depthPhi: 2,
            normalPhi: 3,
            radius: 4,
            radiusExponent: 1,
            rings: 2,
            samples: 16,
        }
        aoPass.updateGtaoMaterial(aoParameters)
        aoPass.updatePdMaterial(pdParameters)
        const setAmbientOcclusionParameters = (value:number) => {
            aoPass.blendIntensity = value
            aoParameters.radius = value
            aoParameters.distanceExponent = value*4
            aoParameters.thickness = value*10
            aoParameters.distanceFallOff = value
            aoParameters.scale = value*2
            aoParameters.samples = Math.floor(value*32)
            aoPass.updateGtaoMaterial(aoParameters)
        }

        //start the viewer with the postproduction set but not enabled
        world.renderer.postproduction.enabled = false
    
        // #region LOGIC FUNCTIONS
        const onLoadIfc = (event: Event) => {
            const button = event.currentTarget as BUI.Button
            if (button.loading) return
            const input = document.createElement('input')
            input.type = 'file'
            input.accept = '.ifc'
            input.onchange = async () => {
                const file = input.files?.[0]
                if (!file || lifecycle.aborted || button.loading) return
                const label = button.label
                button.loading = true
                button.label = 'Loading IFC...'
                try {
                    const buffer = new Uint8Array(await file.arrayBuffer())
                    if (lifecycle.aborted) return
                    if (!buffer.length) throw new Error('Empty IFC file')
                    const name = file.name.replace(/\.ifc$/i, '') || file.name
                    const start = performance.now()
                    await ifcLoader.load(buffer, true, name, {
                        instanceCallback(importer) {
                            // Include IFC cost entities and their relationships.
                            importer.addAllAttributes()
                            importer.addAllRelations()
                        },
                    })
                    if (lifecycle.aborted) return
                    const seconds = ((performance.now() - start) / 1000).toFixed(2)
                    addOverlay(BUI.html`<b>${name}</b> loaded in <b>${seconds}</b> seconds.`)
                } catch (error) {
                    if (lifecycle.aborted) return
                    console.error('IFC import failed', error)
                    addOverlay(BUI.html`Could not load <b>${file.name}</b>. Check that the IFC file is valid and try again.`, 'warning', 7000)
                } finally {
                    button.label = label
                    button.loading = false
                }
            }
            input.click()
        }

        const pendingModelIds = new Set<string>()
        const loadFragmentFile = async (source: File | string) => {
            const startTime = performance.now()
            const filename = typeof source === 'string' ? source.split('/').pop() ?? source : source.name
            const name = filename.replace(/\.frag$/i, '') || 'model'
            const baseId = Object.hasOwn(Object.prototype, name) ? 'model ' + name : name
            let modelId = baseId
            for (let suffix = 2; fragments.list.has(modelId) || pendingModelIds.has(modelId); suffix++) {
                modelId = baseId + ' (' + suffix + ')'
            }
            pendingModelIds.add(modelId)
            try {
                const file = typeof source === 'string' ? await fetch(source, { signal: lifecycle }) : source
                if (file instanceof Response && !file.ok) throw new Error('HTTP ' + file.status)
                const buffer = await file.arrayBuffer()
                if (lifecycle.aborted) return
                await fragments.core.load(buffer, { modelId })
                if (lifecycle.aborted) return
                const seconds = ((performance.now() - startTime) / 1000).toFixed(2)
                addOverlay(BUI.html`<b>${modelId}</b> loaded in <b>${seconds}</b> seconds.`)
            } catch (error) {
                if (lifecycle.aborted) return
                const message = error instanceof Error ? error.message : String(error)
                addOverlay(BUI.html`Could not load <b>${filename}</b>. ${message}`, 'warning')
            } finally {
                pendingModelIds.delete(modelId)
            }
        }
        const onFragmentsExport = async () => {
            for (const [, model] of fragments.list) {
                const fragsBuffer = await model.getBuffer(false);
                const file = new File([fragsBuffer], `${model.modelId}.frag`)
                const link = document.createElement("a")
                link.href = URL.createObjectURL(file)
                link.download = file.name
                link.click()
                URL.revokeObjectURL(link.href)
            }
        }
        const onFragmentsImport = (event: Event) => {
            const button = event.currentTarget as BUI.Button
            if (button.loading) return
            const input = document.createElement('input')
            input.type = 'file'
            input.multiple = true
            input.accept = '.frag'
            input.onchange = async () => {
                const files = Array.from(input.files ?? [])
                if (!files.length || lifecycle.aborted) return
                button.loading = true
                try {
                    // Preserve file order because the first model establishes the base coordinates.
                    for (const file of files) {
                        if (lifecycle.aborted) break
                        await loadFragmentFile(file)
                    }
                } finally {
                    button.loading = false
                }
            }
            input.click()
        }
        const onFragmentsPrint = async () => { //test function on fragments
            //it doesn't work with non geometric elements (IfcCostItem)
            const selection = highlighter.selection.select //modelIdMap -> association to exp id
            console.log("ModelIdMap: ", selection)
            const itemdata = await fragments.getData(selection,{
                    attributesDefault: true,
                    relationsDefault: {
                        attributes: true,
                        relations: true
                    }
                })
            console.log("ItemData: ", itemdata)
        }
        fragments.list.onItemSet.add(({value:model}) => {
            model.getClippingPlanesEvent = () => {
                return Array.from(world.renderer!.three.clippingPlanes) || [];
            }
        })

        //generic functions
        //Visibility
        const onHide = async () => {
            hider.set(false, highlighter.selection.select)
        }
        const onIsolate = () => {
            hider.isolate(highlighter.selection.select)
        }
        const onResetVisibility = () => {
            costAnalysisView = undefined
            history.deactivate()
            hider.set(true) //show all items
            fragments.resetHighlight() //reset colors or other overrides
            highlighter.clear()
        }
        const onInvertVisibility = async () => {
            for (const [,model] of fragments.list){
                const visible = await model.getItemsByVisibility(true)
                const hidden = await model.getItemsByVisibility(false)
                model.toggleVisible([...visible,...hidden])
            }
        }
        const onSetTransparency = (modelIdMap?:OBC.ModelIdMap|null) => {
            if (!modelIdMap) { modelIdMap = highlighter.selection.select }
            highlighter.highlightByID('transparent', modelIdMap, false, false)
        }
        const onSetTransparencyToNotSelectedElements = async () => {
            const allItems = await getAllItems()
            const selectedItems = highlighter.selection.select
            highlighter.highlightByID('transparent', allItems, true, false, selectedItems)
        }
        const selectionGhostStyle = 'cost-selection-ghost'
        let costGhostOpacity = 0.5
        let selectionGhostOwner: AbortSignal | undefined
        const setCostGhostStyles = (selected?: OBC.ModelIdMap) => {
            const selection = highlighter.selection
            const changes: Record<string, OBC.ModelIdMap> = {}
            for (const solid of costColorStyles) {
                const ghost = solid + '_transparent'
                const all = OBC.ModelIdMapUtils.join([selection[solid] ?? {}, selection[ghost] ?? {}])
                if (isModelIdMapEmpty(all)) continue
                const opaque = selected ? OBC.ModelIdMapUtils.intersect([all, selected]) : all
                if (selected) OBC.ModelIdMapUtils.remove(all, opaque)
                changes[solid] = opaque
                changes[ghost] = selected ? all : {}
            }
            Object.assign(selection, changes)
            return Object.keys(changes).length > 0
        }

        const clearSelectionGhost = () => {
            const current = highlighter.selection[selectionGhostStyle]
            if (!current || isModelIdMapEmpty(current)) return false
            highlighter.selection[selectionGhostStyle] = {}
            return true
        }

        const onSetTransparencyToCostColor = async (event: Event) => {
            const button = event.currentTarget as BUI.Button
            if (button.loading) return
            const reset = button.label === 'Reset'
            const recolored = setCostGhostStyles(reset ? undefined : highlighter.selection.select ?? {})
            const restored = reset && clearSelectionGhost()
            if (!recolored && !restored) return
            selectionGhostOwner = undefined
            button.loading = true
            try {
                // Clearing the selection applies all style changes together.
                await highlighter.clear('select')
                button.label = reset ? 'Ghost' : 'Reset'
            } finally {
                button.loading = false
            }
        }

        const onGhostOpacityChange = async ({ target }: { target: BUI.NumberInput }) => {
            costGhostOpacity = target.value
            for (const name of [selectionGhostStyle, ...costColorStyles.map(name => name + '_transparent')]) {
                const style = highlighter.styles.get(name)
                if (style) style.opacity = costGhostOpacity
            }
            await highlighter.updateColors()
        }

        const isModelIdMapEmpty = (modelIdMap: OBC.ModelIdMap): boolean => {
            return Object.values(modelIdMap).every(set => set.size === 0);
        }
        const getAllItems = async () => {
            const frMap: OBC.ModelIdMap = {}
            for (const [modelId, model] of fragments.list) {
                frMap[modelId] = new Set(await model.getLocalIds())
            }
            return frMap
        }
        const getAllCategories = async () => {
            const list: string[][] = []
            for (const model of fragments.list.values()) {
                const categories = await model.getCategories()
                list.push(categories)
            }
            return [...new Set(list.flat().sort())]
        }
        const onTogglePanel = (event: Event) => {
            panelLayout.toggle((event.currentTarget as BUI.Button).id as ViewerPanel)
        }
        const onExpandTable = (e: Event, table: Pick<BUI.Table, 'expanded'>) => {
            const button = e.target as BUI.Button;
            table.expanded = !table.expanded;
            button.tooltipTitle = table.expanded ? "Collapse" : "Expand";
            button.icon = table.expanded ? "si:expand-less-fill" : "si:expand-more-fill";
        }
        
        const displayAmount = (value: unknown, suffix = '', digits = 2) => {
            if (typeof value !== 'number' || !Number.isFinite(value)) return 'nd'
            const number = digits === 2 ? formatNumber_Cost(value) : String(Number(value.toFixed(digits)))
            return suffix ? number + ' ' + suffix : number
        }
        const unitCostLabel = (value: unknown, currency = '', unit = '') =>
            displayAmount(value, [currency, unit].filter(Boolean).join('/'))
        const isParentRow = (group: { data: { children?: readonly unknown[], _isComputedGroup?: boolean } }) =>
            Boolean(group.data._isComputedGroup || group.data.children?.length)
        const subtotalCost = createCostSubtotal('Cost')
        const subtotalResourceCost = createCostSubtotal('ResourceCost')
        const subtotalNormalizedCost = createCostSubtotal('NormalizedCost')
        const formatSubtotal = (totals: ReadonlyMap<string, number> | null) =>
            totals?.size ? [...totals].map(([currency, value]) => displayAmount(value, currency)).join(' / ') : 'nd'

        const renderCostCell = (
            value: unknown,
            row: { Currency?: string, ElementName?: string },
            group: { data: BUI.TableGroupData<CostTableRow> },
            subtotal: ReturnType<typeof createCostSubtotal>,
            colors?: ColorsByModel,
        ) => {
            if (!isParentRow(group)) return displayAmount(value, row.Currency)
            const total = formatSubtotal(subtotal(group.data))
            if (!colors || !row.ElementName) return total
            const item = firstCostLeaf(group.data)
            if (!item.Model || item.ItemId === undefined) return total
            const color = colors[item.Model]?.[item.ItemId] ?? noCostColor
            return BUI.html`
                <div style="display:flex; gap:1rem; align-items:center; min-width:100%">
                    <div style="height:1rem; width:1rem; margin-left:2rem; border-radius:5px; background-color:${color}"></div>
                    <bim-label>${total}</bim-label>
                </div>
            `
        }
        const renderCostElement = (value: string, group: { data: BUI.TableGroupData<CostTableRow> }) => {
            const { Model, ItemId, ElementName } = firstCostLeaf(group.data)
            if (!Model || typeof ItemId !== 'number') return value
            const selection: OBC.ModelIdMap = { [Model]: new Set([ItemId]) }
            return BUI.html`
                <bim-label
                    tooltip-text=${`${Model} ? #${ItemId}`}
                    @click=${async () => {
                        await highlighter.highlightByID('select', selection, false, true)
                        const [guid] = await fragments.modelIdMapToGuids(selection)
                        if (guid) await navigator.clipboard.writeText(guid)
                    }}
                    @mouseover=${({target}: {target: BUI.Label}) => { target.style.color = 'rgba(36, 241, 234, 1)' }}
                    @mouseleave=${({target}: {target: BUI.Label}) => { target.style.removeProperty('color') }}
                >${ElementName}</bim-label>
            `
        }

        const createCostChart = <Row extends { Model: string, ItemId: number },>(
            rows: readonly Row[],
            dataset: string,
            amountOf: (row: Row) => unknown,
            groupBy: (row: Row) => string,
            title: string,
            { rangePalette, showCount = false, elementLabel }: {
                rangePalette?: string
                showCount?: boolean
                elementLabel?: (row: Row) => string
            } = {},
        ) => {
            const groups = [...collectCostGroups(rows, groupBy, amountOf)]
            const elementNames = new Map<string, number>()
            if (elementLabel) {
                for (const [, { first }] of groups) {
                    const name = elementLabel(first)
                    elementNames.set(name, (elementNames.get(name) ?? 0) + 1)
                }
            }
            if (rangePalette) {
                const order = (color: string) => color === 'nd' ? -1 : getNormalizedValueFromColor(color, rangePalette) ?? 0
                groups.sort(([first], [second]) => order(second) - order(first))
            }
            const palette = rangePalette ? groups.map(([color]) => color === 'nd' ? noCostColor : color) : []
            const defaultColors = ['rgb(200, 200, 200)', 'rgb(138, 138, 138)']
            chartPrimary.colors = palette.length === 1 ? [palette[0], palette[0]] : palette.length ? palette : defaultColors
            chartPrimary.transparentBackground = true
            chartPrimary.borderColor = rangePalette ? 'rgba(0, 0, 0, 0.1)' : 'rgba(0, 0, 0, 0.1)'
            chartPrimary.label = title
            setChartPrimaryLabelsVisible(chartPrimaryLabelsVisible)
            chartPrimary.inputData = {
                labels: groups.map(([key, { first, cost }]) => {
                    let label = rangePalette && key !== 'nd' ? getColorRangeKeyByColorValue(key)?.slice(3) ?? key : key
                    if (elementLabel) {
                        label = elementLabel(first)
                        if ((elementNames.get(label) ?? 0) > 1) label += ` (${first.Model} #${first.ItemId})`
                    }
                    return cost === null && label !== 'nd' ? label + ' (nd)' : label
                }),
                datasets: {
                    [dataset]: groups.map(([, { cost }]) => ({
                        value: cost === null ? Number.NaN : Number(cost.toFixed(2)),
                    })),
                    ...(showCount ? { NumberOfItems: groups.map(([, group]) => ({ value: group.elements.size })) } : {}),
                },
            }
        }

        const onSortDynamicTable = <Row extends BUI.TableRowData & CostTableRow,>(table: BUI.Table<Row>, field: string, ascending = true, resource = false) => {
            function parseValue(value: unknown): number | string {
                return typeof value === 'number' ? value : String(value ?? '').toLowerCase()
            }

            function getSortSourceValue(row: BUI.TableGroupData<Row>) {
                const sortField = field === 'Cost' && resource ? 'ResourceCost' : field
                const subtotal = sortField === 'Cost' ? subtotalCost
                    : sortField === 'ResourceCost' ? subtotalResourceCost
                    : sortField === 'NormalizedCost' ? subtotalNormalizedCost : undefined
                if (row.children?.length && subtotal) {
                    const totals = subtotal(row)
                    return totals?.size === 1 ? totals.values().next().value ?? 'nd' : formatSubtotal(totals)
                }
                if (sortField === 'ElementName' && row.data.ElementName) return firstCostLeaf(row).ElementName
                if ([sortbyTotalCostDropdown_optionOne.label, sortbyResourceDropdown_optionOne.label].includes(`${sortField}Range`) && row.data[sortField] == '') {
                    return row.data[`${sortField}Range`] ?? ''
                }
                return row.data[sortField] ?? ''
            }

            const direction = ascending ? 1 : -1
            const sortValueCache = new WeakMap<BUI.TableGroupData<Row>, number | string>()

            const getComparableValue = (row: BUI.TableGroupData<Row>) => {
                const cached = sortValueCache.get(row)
                if (cached !== undefined) return cached
                const value = parseValue(getSortSourceValue(row))
                sortValueCache.set(row, value)
                return value
            }

            const compareRows = (a: BUI.TableGroupData<Row>, b: BUI.TableGroupData<Row>) => {
                const valA = getComparableValue(a)
                const valB = getComparableValue(b)
                if (typeof valA === 'number' && typeof valB === 'number') {
                    return (valA - valB) * direction
                }
                return valA.toString().localeCompare(valB.toString()) * direction
            }

            const sortRowsRecursively = (rows: BUI.TableGroupData<Row>[]) => {
                rows.sort(compareRows)
                for (const row of rows) {
                    if (!row.children?.length) continue
                    sortRowsRecursively(row.children)
                }
            }

            sortRowsRecursively(table.value)
            table.requestUpdate()
        }

        let costPanel = new AbortController()
        lifecycle.addEventListener('abort', () => costPanel.abort(), { once: true })
        const onClearPanel = (panel: BUI.Panel, title:string='Void Panel') => {
            if (panel === panelDown) {
                costAnalysisView = undefined
                history.deactivate()
                costPanel.abort()
                costPanel = new AbortController()
            }
            panel.innerHTML = ''
            panel.label = title
        }

        // #region
        //advanced functions
        const getVolume = async () => {
            const models = fragments.list.values()
            for (const model of models) {
                const selection = await model.getHighlightItemIds()
                if (!selection) continue
                const volumes = await model.getItemsVolume(selection)
                console.log(volumes)
            }
        }
        function takeScreenshot() {
            if (!world.renderer) return;
            world.renderer.three.render(world.scene.three, world.camera.three);
            const link = document.createElement("a");
            link.download = "screenshot.png";
            link.href = world.renderer.three.domElement.toDataURL();
            link.click();
        }
        const readNormalizationParameter = (kind: string, secondary = false): NormalizationParameter => {
            switch (kind) {
                case 'Volume': return { kind }
                case 'Number': {
                    const input = secondary ? normalizationThenByNumber : normalizationNumber
                    return { kind, value: parseNormalizationNumber(input.value) }
                }
                case 'Attribute': {
                    const input = secondary ? normalizationThenByAttributeName : normalizationAttributeName
                    return { kind, name: String(input.value ?? '') }
                }
                case 'Property': {
                    const set = secondary ? normalizationThenByPSetName : normalizationPSetName
                    const property = secondary ? normalizationThenByPropertyName : normalizationPropertyName
                    const choice = secondary ? normalizationThenByPropertyChoiceButton : normalizationPropertyChoiceButton
                    return { kind, source: choice.label ?? '', setName: String(set.value ?? ''), name: String(property.value ?? '') }
                }
                default: return { kind: 'None' }
            }
        }

        const applyAnalysisHighlights = (apply: () => Promise<void>) => {
            const autoUpdate = highlighter.config.autoUpdateFragments
            // The final scene refresh runs after the highlight requests have settled.
            highlighter.config.autoUpdateFragments = false
            try {
                return apply()
            } finally {
                highlighter.config.autoUpdateFragments = autoUpdate
            }
        }

        const refreshCostScene = async (isCurrent: () => boolean) => {
            if (!isCurrent()) return
            if (fragments.list.size) {
                const core = fragments.core
                const previousRate = core.settings.maxUpdateRate
                let refresh: Promise<void>
                // Even update(true) is rate-limited. Bypass that limit for this call only.
                core.settings.maxUpdateRate = 0
                try {
                    refresh = core.update(true)
                } finally {
                    core.settings.maxUpdateRate = previousRate
                }
                try {
                    await refresh
                } catch (error) {
                    if (isCurrent()) throw error
                }
            }
            const renderer = world.renderer
            if (isCurrent() && renderer) {
                renderer.needsUpdate = true
                renderer.update()
            }
        }

        const geometryIds = new WeakMap<FRAGS.FragmentsModel, Promise<number[]>>()
        const getModelGeometryIds = (model: FRAGS.FragmentsModel) => {
            let ids = geometryIds.get(model)
            if (!ids) {
                ids = model.getItemsIdsWithGeometry().catch(error => {
                    geometryIds.delete(model)
                    throw error
                })
                geometryIds.set(model, ids)
            }
            return ids
        }

        const applySelectionGhost = async (selected: OBC.ModelIdMap | undefined, signal: AbortSignal) => {
            const recolored = setCostGhostStyles(selected)
            const restored = (!selected || recolored) && clearSelectionGhost()
            try {
                if (selected && !recolored) {
                    const geometry = await Promise.all([...fragments.list].map(async ([modelId, model]) =>
                        [modelId, model, await getModelGeometryIds(model)] as const,
                    ))
                    if (signal.aborted) return false
                    const alreadyStyled = OBC.ModelIdMapUtils.join(Object.entries(highlighter.selection)
                        .filter(([name]) => name !== 'select' && name !== selectionGhostStyle).map(([, ids]) => ids))
                    const ghostItems: OBC.ModelIdMap = {}
                    for (const [modelId, model, ids] of geometry) {
                        if (fragments.list.get(modelId) !== model) continue
                        ghostItems[modelId] = new Set(ids.filter(id => !selected[modelId]?.has(id) && !alreadyStyled[modelId]?.has(id)))
                    }
                    const transparent = highlighter.styles.get('transparent')
                    if (transparent) {
                        highlighter.styles.set(selectionGhostStyle, { ...transparent, opacity: costGhostOpacity })
                        highlighter.selection[selectionGhostStyle] = ghostItems
                    }
                }
            } finally {
                if (!signal.aborted && (selected || recolored || restored)) {
                    // The filter and Ghost styles use a copy of the IDs.
                    await applyAnalysisHighlights(() => selected ? highlighter.clear('select') : highlighter.updateColors())
                    await refreshCostScene(() => !signal.aborted)
                }
            }
            return Boolean(selected)
        }

        const createCostSelectionFilter = <Row extends BUI.TableRowData & { Model: string, ItemId: number },>(
            table: BUI.Table<Row>,
            rows: { data: Row }[],
            subtotal: ReturnType<typeof createCostSubtotal>,
            updateChart: (visible: Row[]) => void,
            signal: AbortSignal,
        ) => {
            let search = ''
            const tableSearch = createTableSearch(table)
            const total = BUI.Component.create<BUI.Label>(() => BUI.html`
                <bim-label style="font-size:var(--bim-ui_size-sm); border-top:1px solid var(--bim-ui_bg-contrast-20); padding-left:0.5rem"></bim-label>
            `)
            const updateTotal = (visible: { data: Row }[]) => {
                total.textContent = 'TOTAL: ' + formatSubtotal(subtotal({ data: {}, children: visible }))
            }
            updateTotal(rows)
            signal.addEventListener('abort', () => {
                if (selectionGhostOwner !== signal || lifecycle.aborted) return
                selectionGhostOwner = undefined
                const recolored = setCostGhostStyles()
                const restored = clearSelectionGhost()
                if (recolored || restored) void highlighter.updateColors()
            }, { once: true })

            const onFilter = async (event: Event) => {
                const button = event.currentTarget as BUI.Button
                const ghostButton = panelDown.querySelector<BUI.Button>('#ghost-mode')
                if (button.loading || ghostButton?.loading || signal.aborted) return
                const current = highlighter.selection.select ?? {}
                const selected = isModelIdMapEmpty(current) ? undefined : OBC.ModelIdMapUtils.clone(current)
                const visible = selected ? rows.filter(({ data }) => selected[data.Model]?.has(data.ItemId)) : rows
                tableSearch.replaceRows(visible, search)
                updateTotal(visible)
                updateChart(visible.map(row => row.data))
                button.loading = true
                if (ghostButton) ghostButton.loading = true
                selectionGhostOwner = selected ? signal : undefined
                try {
                    const active = await applySelectionGhost(selected, signal)
                    if (ghostButton && !signal.aborted) ghostButton.label = active ? 'Reset' : 'Ghost'
                } catch (error) {
                    if (signal.aborted) return
                    console.error('Could not apply Ghost mode', error)
                    addOverlay(BUI.html`Could not apply Ghost mode to the selection.`, 'warning')
                } finally {
                    button.loading = false
                    if (ghostButton) ghostButton.loading = false
                }
            }
            const onSearch = (event: Event) => {
                search = (event.target as BUI.TextInput).value.trim()
                tableSearch.apply(search)
            }
            return { total, onFilter, onSearch }
        }

        const applyCostColors = async (
            normalized: Record<string, Record<string, number>>,
            costs: CostsByModel,
            scale: string,
            signal: AbortSignal,
        ) => {
            const geometry = await Promise.all(Object.keys(costs).map(async modelId => {
                const model = fragments.list.get(modelId)
                if (!model) return { modelId, model, ids: undefined }
                try {
                    return { modelId, model, ids: await getModelGeometryIds(model) }
                } catch (error) {
                    if (signal.aborted || fragments.list.get(modelId) !== model) return { modelId, model, ids: undefined }
                    throw error
                }
            }))
            if (signal.aborted) return
            const groups = groupIdsByNormalizedValuePerModel(components, normalized, costs, scale)
            await applyAnalysisHighlights(() => highlighter.clear())
            if (signal.aborted) return

            const styleMaps: Record<string, OBC.ModelIdMap> = { transparent: {} }
            for (const { modelId, model, ids } of geometry) {
                if (!ids || fragments.list.get(modelId) !== model) continue
                const transparent = new Set(ids)
                for (const [style, members] of Object.entries(groups[modelId])) {
                    if (!members.length) continue
                    const group = new Set(members.map(Number))
                    for (const id of group) transparent.delete(id)
                    const byModel = styleMaps[style] ??= {}
                    byModel[modelId] = group
                }
                styleMaps.transparent[modelId] = transparent
            }
            // The maps are mutually exclusive, so the highlighter can apply them in one pass.
            Object.assign(highlighter.selection, styleMaps)
            await applyAnalysisHighlights(() => highlighter.updateColors())
        }
        // #endregion


        let costRequest = 0
        let selectionRequest = 0
        let selectingAnalysis = 0
        const modelInstances = new WeakMap<FRAGS.FragmentsModel, number>()
        const saveSelection = async (scope: OBC.ModelIdMap): Promise<Selection> => {
            const groups: Selection = []
            for (const [model, ids] of Object.entries(scope)) {
                if (!ids.size) continue
                const loaded = fragments.list.get(model)
                if (!loaded) throw new Error('Model no longer loaded')
                const localIds = [...ids]
                const guids = await loaded.getGuidsByLocalIds(localIds).catch(() => undefined)
                if (guids && guids.length === ids.size && guids.every((id): id is string => Boolean(id))
                    && new Set(guids).size === ids.size) {
                    groups.push({ model, guids })
                } else {
                    const instance = modelInstances.get(loaded) ?? modelRevision
                    modelInstances.set(loaded, instance)
                    groups.push({ model, instance, localIds })
                }
            }
            return groups
        }
        const resolveSelection = async (selection: Selection): Promise<OBC.ModelIdMap | undefined> => {
            const scope: OBC.ModelIdMap = Object.create(null)
            for (const group of selection) {
                const { model } = group
                const loaded = fragments.list.get(model)
                if (!loaded) return
                if ('localIds' in group) {
                    if (modelInstances.get(loaded) !== group.instance) return
                    scope[model] = new Set(group.localIds)
                    continue
                }
                const { guids } = group
                const ids = await loaded.getLocalIdsByGuids(guids)
                if (!ids || ids.length !== guids.length || !ids.every((id): id is number => typeof id === 'number')
                    || new Set(ids).size !== guids.length) return
                scope[model] = new Set(ids)
            }
            return scope
        }
        const onColorByCost = (event: Event) => runAnalysis(
            (event.currentTarget as BUI.Button).label?.toUpperCase() === 'SELECT', undefined, event.timeStamp,
        )
        const runAnalysis = async (selectOnly: boolean, restored?: HistoryEntry, timestamp = performance.now()) => {
            if (!fragments.list.size) {
                addOverlay(BUI.html`Load a model before running a cost analysis.`, 'warning')
                return
            }
            const request = selectOnly ? ++selectionRequest : ++costRequest
            const revision = modelRevision
            const handlerStart = performance.now()
            const startTime = timestamp > 0 && timestamp <= handlerStart ? timestamp : handlerStart
            if (!selectOnly) historyPanel.setBusy(true)
            try {
                const settings = restored?.config ?? readCostSettings()
                const limitSelection = restored ? Boolean(restored.config.selection) : limitToSelection.checked
                const savedScope = restored?.calculation?.scope ?? (restored?.config.selection
                    ? await resolveSelection(restored.config.selection) : undefined)
                if (revision !== modelRevision || lifecycle.aborted || request !== (selectOnly ? selectionRequest : costRequest)) return
                if (restored?.config.selection && !savedScope) {
                    addOverlay(BUI.html`Cannot restore this selection. Load the original models with matching names and IFC GlobalIds.`, 'warning')
                    return
                }
                if (restored) applyCostSettings(settings, limitSelection)
                const { resource, classes, exclude, removeNulls, palette: colorscale, range } = settings
                const { min: rangeMin, max: rangeMax, interval: rangeIntervalInOut, mode: rangeNormalOrCost } = range
                const availableClasses = importedCategories.filter(category => category !== 'ALL IFC CLASSES')
                const selectedClasses = classes.includes('ALL IFC CLASSES') ? availableClasses : classes
                const category = exclude ? availableClasses.filter(name => !selectedClasses.includes(name))
                    : selectedClasses.length ? selectedClasses : availableClasses
                const formula = formulaFor(settings)
                const normalized = formula.first.kind !== 'None'
                if ([formula.first, formula.second].some(parameter => parameter.kind === 'Number' && parameter.value === undefined)) {
                    addOverlay(BUI.html`Enter a valid number for the cost normalization formula.`, 'warning')
                    return
                }
                const issues = new Set<string>()
                const report = (message: string) => issues.add(message)
                const readCostData = createCostReader(fragments, report)
                const names = new Set(costNames(settings.names))
                const numericCostsForColorScale = (costsByModel: CostsByModel) => Object.fromEntries(
                    Object.entries(costsByModel).map(([model, costs]) =>
                        [model, Object.fromEntries(Object.entries(costs).filter((entry): entry is [string, number] => entry[1] !== null))],
                    ),
                )

                const settingsKey = JSON.stringify([
                    revision, resource, limitSelection ? [] : [...category].sort(),
                    normalized ? formula : null, Boolean(limitSelection), normalized && Boolean(removeNulls),
                    [...names].sort(),
                ])
                const rangeKey = JSON.stringify([rangeMin, rangeMax, rangeIntervalInOut, rangeNormalOrCost])
                const currentView = costAnalysisView
                const displayChanged = currentView && (currentView.rangeKey !== rangeKey || currentView.palette !== colorscale)
                const selected = highlighter.selection.select ?? {}
                const scope = savedScope ?? (!limitSelection ? {} : OBC.ModelIdMapUtils.clone(
                    !selectOnly && currentView && isModelIdMapEmpty(selected)
                        ? currentView.scope : selected,
                ))
                const analysisKey = JSON.stringify([settingsKey, Object.keys(scope).sort()
                    .map(model => [model, [...scope[model]].sort((a, b) => a - b)])])
                const cached = history.findResult(analysisKey)
                const isPresentationUpdate = Boolean(cached && currentView?.analysisKey === analysisKey && displayChanged)
                const reportColorResult = async (table?: ResultTable) => {
                    if (selectOnly) return
                    const signal = costPanel.signal
                    const isCurrent = () =>
                        request === costRequest && revision === modelRevision && !signal.aborted && !lifecycle.aborted
                    await refreshCostScene(isCurrent)
                    const end = await waitForCostResultPaint(panelDown, table, chartPrimary, isCurrent)
                    if (end === undefined) return
                    const seconds = ((end - startTime) / 1000).toFixed(2)
                    const action = restored && cached ? 'restored' : isPresentationUpdate ? 'updated' : 'completed'
                    addOverlay(BUI.html`Cost Analysis ${action} in <b>${seconds}</b> seconds.`)
                    return true
                }
                const getColors = (costs: CostsByModel) => normalizeAndMapToColor(
                    numericCostsForColorScale(costs), colorscale, rangeMin, rangeMax, rangeIntervalInOut, rangeNormalOrCost,
                )

                const active = history.active
                if (!selectOnly && !restored && active?.calculation && cached && currentView?.analysisKey === analysisKey
                    && currentView.rangeKey === rangeKey && currentView.palette !== colorscale) {
                    const [colors] = getColors(cached.costs)
                    updateCostPalette(highlighter, colorscale)
                    currentView.palette = colorscale
                    currentView.updatePalette(colors, colorscale)
                    panelLayout.show('down')
                    await applyAnalysisHighlights(() => highlighter.updateColors())
                    if (await reportColorResult(currentView.table)) {
                        history.record({ ...settings, selection: active.config.selection }, active.calculation)
                    }
                    return
                }

                if (!selectOnly) {
                    updateCountLabel({ countItems: 'loading...', countCostItems: 'loading...', countResources: 'loading...' })
                    const title = resource === IfcFileLabel_TotalCost ? 'Elements Total Cost' : resource + ' Resource Cost'
                    onClearPanel(panelDown, title)
                    if (currentView?.settingsKey !== settingsKey) onClearPanel(panelRight)
                    panelDown.appendChild(loadingLabel)
                    panelLayout.show('down')
                }

                const signal = selectOnly ? lifecycle : costPanel.signal
                const canceled = () => signal.aborted || revision !== modelRevision
                    || request !== (selectOnly ? selectionRequest : costRequest)
                let resultTable: ResultTable | undefined
                const setView = (table: ResultTable | undefined, updatePalette: CostAnalysisView['updatePalette']) => {
                    if (canceled()) return
                    resultTable = table
                    costAnalysisView = { analysisKey, settingsKey, rangeKey, palette: colorscale, scope, table, updatePalette }
                }

                const allClasses = category.length === availableClasses.length
                const findCostItems = async () => {
                    let found: OBC.ModelIdMap = {}
                    if (limitSelection || allClasses) {
                        const modelEntries = limitSelection ? Object.keys(scope) : [...fragments.list.keys()]
                        for (const modelId of modelEntries) {
                            if (canceled()) break
                            const model = fragments.list.get(modelId)
                            const reader = readCostData(modelId)
                            const ids = scope[modelId]
                            if (!model || !reader || (limitSelection && !ids?.size)) continue
                            const costIds = (await model.getItemsOfCategories([/^IFCCOSTITEM$/])).IFCCOSTITEM ?? []
                            if (!limitSelection) {
                                found[modelId] = new Set(costIds)
                                continue
                            }
                            const candidates = new Set(costIds)
                            const relations = await reader.readRelations([...ids])
                            const assigned = new Set<number>()
                            for (const { data } of relations.values()) {
                                for (const id of data.HasAssignments ?? []) {
                                    if (candidates.has(id)) assigned.add(id)
                                }
                            }
                            found[modelId] = assigned
                        }
                    } else if (category.length) {
                        const query = finder.create('COSTITEM_REL_CATEGORY', [{
                            categories: [/^IFCCOSTITEM$/],
                            relation: { name: 'Controls', query: { categories: category.map(name => new RegExp(`^${name}$`)) } },
                        }])
                        found = await query.test()
                    }
                    if (!names.size) return found
                    for (const [modelId, ids] of Object.entries(found)) {
                        const items = await readCostData(modelId)?.readCostItems(ids)
                        found[modelId] = new Set([...items ?? []].filter(([, item]) => item && names.has(item.name)).map(([id]) => id))
                    }
                    return found
                }
                const result = cached ?? await collectCostAnalysis(
                    fragments, await findCostItems(), limitSelection ? scope : undefined, readCostData,
                    {
                        assignment: IfcFileLabel_CostAssignment, unitCost: IfcFileLabel_UnitCost,
                        elementClasses: !limitSelection && allClasses ? new Set(category) : undefined,
                        resource: resource === IfcFileLabel_TotalCost ? undefined : resource,
                    },
                    formula, Boolean(removeNulls), report, signal,
                )
                if (canceled()) return
                if (result.missingParameters) {
                    addOverlay(BUI.html`Some normalization values are missing. Check the property or attribute names and the loaded models.`, 'warning')
                }
                if (issues.size) {
                    console.warn('IFC cost data warnings', [...issues])
                    addOverlay(BUI.html`Cost Analysis found incomplete IFC data. See the console for details.`, 'warning')
                }
                const [modelTo_localIdToColor_map, modelTo_localIdToNormalizedValue_map] = getColors(result.costs)
                const matchingIds = Object.fromEntries(Object.entries(result.costs).map(([model, costs]) => [
                    model,
                    new Set(Object.keys(costs).map(Number).filter(id =>
                        costs[id] === null || Boolean(modelTo_localIdToColor_map[model]?.[id]))),
                ]))
                if (selectOnly) {
                    selectingAnalysis++
                    try {
                        await highlighter.highlightByID('select', matchingIds, true, false)
                    } finally {
                        selectingAnalysis--
                    }
                    return
                }

                const matchesRange = (row: { Model: string, ItemId: number }) => matchingIds[row.Model]?.has(row.ItemId)
                const visibleData = result.data.kind === 'resource'
                    ? { kind: 'resource' as const, rows: result.data.rows.filter(matchesRange) }
                    : { kind: 'total' as const, rows: result.data.rows.filter(matchesRange) }
                const rows = visibleData.rows
                const countCostItems = new Set(rows.map(row => costElementKey(row.Model, row.CostItemId))).size
                const countItems = Object.values(matchingIds).reduce((sum, ids) => sum + ids.size, 0)
                updateCountLabel({ countItems, countCostItems, countResources: visibleData.kind === 'resource' ? rows.length : 0 })
                await applyCostColors(modelTo_localIdToNormalizedValue_map, result.costs, colorscale, signal)
                if (canceled()) return
                if (limitSelection && isModelIdMapEmpty(scope)) {
                    panelDown.innerHTML = ''
                    panelDown.append(BUI.Component.create(() => BUI.html`
                        <bim-label style="padding:1rem">Select elements to run this analysis.</bim-label>
                    `))
                    await reportColorResult()
                    return
                }

                if (visibleData.kind === 'resource') {
                    const resourceRows = visibleData.rows
                    const normalizeResourceCost = normalized
                    let renderedPalette = colorscale
                    type ResourceChartGroup = 'IfcClass' | 'ElementObjectType' | 'Resource' | 'Cost range'
                    let activeChart: ResourceChartGroup = 'Cost range'

                    //step 5: RESOURCE TABLE CREATION
                    //table type for resource table
                    type dynamicResourceTableData = {
                        Model: string,
                        ItemId: number,
                        GlobalId?: string, //optional because it is not needed in the first row
                        ElementName: string,
                        ElementObjectType: string,
                        ElementIfcClass: string,
                        ResourceName: string,
                        ResourceDescription: string,
                        ResourceCost: number | 'nd',
                        Currency: string,
                        QuantityUnit: string,
                        ResourceCostRange?: string,
                        ResourceUnitCost: number | 'nd',
                        ElementQuantity: number | 'nd',
                        NormalizedCost: number | 'nd',
                        NormalizedValue: string,
                    }
                    //resource table
                    const dynamicResourceTable = document.createElement("bim-table") as BUI.Table<dynamicResourceTableData>
                    dynamicResourceTable.preserveStructureOnFilter = true
                    dynamicResourceTable.style.borderRadius = "var(--bim-text-input--bdrs, var(--bim-ui_size-4xs))"
                    const resourceNormalizationHiddenColumns: (keyof dynamicResourceTableData)[] = normalizeResourceCost ? [] : ['NormalizedCost']
                    dynamicResourceTable.hiddenColumns = ['Currency','QuantityUnit','Model','ItemId', 'GlobalId', ...resourceNormalizationHiddenColumns]
                    currentVisibleColumnsResourceDropdown = normalizeResourceCost ? visibleColumnsResourceDropdown_classicGroups_withNormalization : visibleColumnsResourceDropdown_classicGroups
                    //create the table:
                    //initialize also NormalizedValue column which will be populated after

                    const onVisibleColumnsResourceChange = (e: Event) => {
                        const dropdown = e.currentTarget as BUI.Dropdown
                        const checkedFields = [...dropdown.value]
                        dynamicResourceTable.visibleColumns = checkedFields
                        dynamicResourceTable.data = [...dynamicResourceTable.data]
                        dynamicResourceTable.requestUpdate()
                    }
                    for (const dropdown of [
                        visibleColumnsResourceDropdown_ResourceGroup,
                        visibleColumnsResourceDropdown_ResourceGroup_withNormalization,
                        visibleColumnsResourceDropdown_classicGroups,
                        visibleColumnsResourceDropdown_classicGroups_withNormalization,
                    ]) dropdown.addEventListener('change', onVisibleColumnsResourceChange, { signal })
                    
                    const resourceTableRows: { data: dynamicResourceTableData }[] = resourceRows.map(row => {
                        const color = modelTo_localIdToColor_map[row.Model]?.[row.ItemId]
                        return { data: {
                            ...elementColumns(row),
                            ResourceName: row.ResourceName,
                            ResourceDescription: row.ResourceDescription,
                            Currency: row.Currency,
                            QuantityUnit: row.QuantityUnit,
                            ResourceCost: row.ResourceCost ?? 'nd',
                            ResourceCostRange: color ? getColorRangeKeyByColorValue(color) ?? color : 'nd',
                            ResourceUnitCost: row.ResourceUnitCost ?? 'nd',
                            ElementQuantity: row.ElementQuantity ?? 'nd',
                            NormalizedCost: row.NormalizedCost ?? 'nd',
                            NormalizedValue: '',
                        } }
                    })
                    dynamicResourceTable.data = resourceTableRows
                    let displayedResources = resourceTableRows.map(row => row.data)

                    sortbyResourceDropdown.addEventListener('change', (e) => {
                        if (!e.target) return
                        const field = (e.target as BUI.Dropdown).value[0]
                        const ascending = sortbyDirectionResourceCost.icon=='meteor-icons:arrow-up' ? false : true
                        onSortDynamicTable(dynamicResourceTable, field, ascending, true)
                    }, { signal })
                    const sortbyDirectionResourceCost = BUI.Component.create<BUI.Dropdown>(
                        () => BUI.html`
                            <bim-button icon='meteor-icons:arrow-up' style="max-width:fit-content; z-index:100" tooltip-text='Ascending or descending order'
                                @click="${(e:Event) => {
                                    if (!e.target) return
                                    const button = e.target as BUI.Button
                                    button.icon = button.icon=='meteor-icons:arrow-up' ? 'meteor-icons:arrow-down' : 'meteor-icons:arrow-up'
                                    const ascending = button.icon=='meteor-icons:arrow-up' ? false : true
                                    onSortDynamicTable(dynamicResourceTable, sortbyResourceDropdown.value[0], ascending, true)}}">
                        </bim-button>`,
                    )
                    let resourceGroup = collectCostGroups(displayedResources, row => row.ResourceName, row => row.ResourceCost)
                    dynamicResourceTable.groupingTransform.ElementName = (_value, row) =>
                        [costElementKey(row.Model ?? '', row.ItemId ?? -1)]

                    dynamicResourceTable.dataTransform = {
                        ResourceUnitCost: (value, row, group) =>
                            isParentRow(group) ? '' : displayAmount(value, row.Currency),
                        ElementQuantity: (value, row, group) =>
                            isParentRow(group) ? '' : displayAmount(value, row.QuantityUnit, 3),
                        ResourceCost: (value, row, group) =>
                            renderCostCell(value, row, group, subtotalResourceCost,
                                normalizeResourceCost ? undefined : modelTo_localIdToColor_map),
                        ResourceCostRange: (value) => {
                            //if (value === 'nd') return 'nd'
                            const colorScale = renderedPalette
                            const color = getColorByColorRangeAndColorScale(value!, colorScale) ?? noCostColor
                            return BUI.html`
                                <div style="display: flex; flex-direction:row; gap:0.5rem; min-width:100%">
                                    <div style="height:1rem; width: 1rem; border-radius:5px; 
                                        background-color:${color};
                                        color:${color}">.</div>
                                    <bim-label>${value}</bim-label>
                                </div>
                            `
                        },
                        NormalizedCost: (value, row, group) =>
                            renderCostCell(value, row, group, subtotalNormalizedCost, modelTo_localIdToColor_map),
                        NormalizedValue: (value, rowData) => {
                            const { Model, ItemId } = rowData
                            if (!Model || !ItemId) return value
                            const normalizedValue = modelTo_localIdToNormalizedValue_map[Model]?.[ItemId]
                            return normalizedValue === undefined ? 'nd' : Math.round(normalizedValue*1000)/1000
                        },
                        ResourceDescription: (value, row, group) =>
                            isParentRow(group) && row.ResourceName
                                ? resourceGroup.get(row.ResourceName)?.first.ResourceDescription ?? value : value,
                        ElementName: (value, _row, group) => renderCostElement(value, group),
                        ResourceName: (value, _row, group) => {
                            const resourceRow = resourceGroup.get(value)?.first
                            if (isParentRow(group)) {
                                return BUI.html`
                                    <bim-label
                                        @mouseover=${({currentTarget}: {currentTarget: BUI.Label}) => {
                                            const label = currentTarget
                                            const contextMenu = label.querySelector<BUI.ContextMenu>('bim-context-menu')
                                            if (!contextMenu) return
                                            contextMenu.visible = true
                                            label.style.color = "rgba(36, 241, 234, 1)"
    
                                            const closeWhenPointerLeavesLabel = (event: PointerEvent) => {
                                                const rect = label.getBoundingClientRect()
                                                const isStillOverLabel =
                                                    event.clientX >= rect.left &&
                                                    event.clientX <= rect.right &&
                                                    event.clientY >= rect.top &&
                                                    event.clientY <= rect.bottom
    
                                                if (isStillOverLabel) return
    
                                                label.style.removeProperty('color')
                                                BUI.ContextMenu.removeMenus()
                                                document.removeEventListener('pointermove', closeWhenPointerLeavesLabel, true)
                                            }
    
                                            requestAnimationFrame(() => {
                                                document.addEventListener('pointermove', closeWhenPointerLeavesLabel, true)
                                            })
                                        }}>
                                        ${value}
                                        <bim-context-menu id="bim-context-menu-resource" style="max-width: 30rem; padding: 0.75rem;" class="blur-background-context-menu">
                                            <bim-label style="display: block; width:20rem; white-space: normal; overflow-wrap: break-word;">
                                                ${typeof resourceRow?.ResourceUnitCost === 'number' ? `Unit Cost: ${displayAmount(resourceRow.ResourceUnitCost, resourceRow.Currency)}` : 'No unit cost available'}
                                            </bim-label>
                                            <bim-label style="display: block; width:20rem; white-space: normal; overflow-wrap: break-word;">
                                                ${resourceRow?.ResourceDescription ? `Description: ${resourceRow.ResourceDescription}` : 'No description available'}
                                            </bim-label>
                                        </bim-context-menu>
                                    </bim-label>`
                            } else {
                                return value
                            }
                        }
                    }
    
                    dynamicResourceTable.groupedBy = ['ElementName']
                    dynamicResourceTable.columns = ['ElementName']
                    dynamicResourceTable.hiddenColumns = ['Currency','QuantityUnit','Model','ItemId','GlobalId','ElementIfcClass','ElementName','NormalizedValue', ...resourceNormalizationHiddenColumns]
                    
                    const setResourceColumns = (groupByResource: boolean) => {
                        const hidden: (keyof dynamicResourceTableData)[] = groupByResource
                            ? ['ResourceName', 'ResourceDescription', 'ResourceUnitCost']
                            : ['ElementIfcClass', 'ElementName']
                        dynamicResourceTable.hiddenColumns = [
                            'Currency', 'QuantityUnit', 'Model', 'ItemId', 'GlobalId', 'NormalizedValue',
                            'ResourceCostRange', ...hidden, ...resourceNormalizationHiddenColumns,
                        ]
                        const dropdown = groupByResource
                            ? (normalizeResourceCost ? visibleColumnsResourceDropdown_ResourceGroup_withNormalization : visibleColumnsResourceDropdown_ResourceGroup)
                            : (normalizeResourceCost ? visibleColumnsResourceDropdown_classicGroups_withNormalization : visibleColumnsResourceDropdown_classicGroups)
                        setVisibleColumnsResourceDropdown(dropdown)
                    }
                    const showResourceChart = (group: ResourceChartGroup) => {
                        activeChart = group
                        const byRange = group === 'Cost range'
                        const keys = {
                            IfcClass: (row: dynamicResourceTableData) => row.ElementIfcClass,
                            ElementObjectType: (row: dynamicResourceTableData) => row.ElementObjectType,
                            Resource: (row: dynamicResourceTableData) => row.ResourceName,
                            'Cost range': (row: dynamicResourceTableData) => modelTo_localIdToColor_map[row.Model]?.[row.ItemId] ?? 'nd',
                        }
                        createCostChart(displayedResources, 'ResourceCost', row => row.ResourceCost, keys[group],
                            `${resource} resource cost per ${group}`, {
                                rangePalette: byRange ? renderedPalette : undefined,
                                showCount: byRange,
                            })
                    }
                    const selectionFilter = createCostSelectionFilter(
                        dynamicResourceTable, resourceTableRows, subtotalResourceCost, visible => {
                            displayedResources = visible
                            resourceGroup = collectCostGroups(visible, row => row.ResourceName, row => row.ResourceCost)
                            showResourceChart(activeChart)
                        }, signal,
                    )

                    //step 7: create the panel component to show the table
                    const resourceCostPanelControls = BUI.Component.create<HTMLDivElement>(() => {
                        return BUI.html`
                            <div style=${BUI.styleMap({display:'flex', flexDirection:'column', gap:'10px', margin:'10px 10px 5px 10px'})}>
                                <div style="display: flex; gap: 0.5rem;">
                                    <bim-button @click=${(e:Event) => onExpandTable(e,dynamicResourceTable)} tooltip-title=${dynamicResourceTable.expanded ? "Collapse" : "Expand" } icon=${dynamicResourceTable.expanded ? "si:expand-less-fill" : "si:expand-more-fill"} style="max-width:fit-content"></bim-button>
                                    <bim-label>Group by:</bim-label>
                                    <bim-button @click=${({target}:{target:BUI.Button}) => {
                                        showResourceChart('IfcClass')
                                        target.style.backgroundColor = 'var(--background-200)';
                                        document.getElementById('resource_groupby_elementName')!.style.removeProperty('background-color');
                                        document.getElementById('resource_groupby_elementObjectType')!.style.removeProperty('background-color');
                                        document.getElementById('resource_groupby_resource')!.style.removeProperty('background-color');
                                        document.getElementById('resource_groupby_costrange')!.style.removeProperty('background-color');
                                        sortbyResourceDropdown_optionOne.label = 'ElementIfcClass'
                                        sortbyResourceDropdown.value = []
                                        dynamicResourceTable.groupedBy = ['ElementIfcClass','ElementName']
                                        dynamicResourceTable.columns = ['ElementIfcClass','ElementName']
                                        setResourceColumns(false)
                                        dynamicResourceTable.visibleColumns = currentVisibleColumnsResourceDropdown.value
                                    }} id="resource_groupby_ifcclass" label="IFC Class" style="max-width:fit-content"></bim-button>
                                    <bim-button @click=${({target}:{target:BUI.Button}) => {
                                        showResourceChart('Cost range')
                                        target.style.backgroundColor = 'var(--background-200)';
                                        document.getElementById('resource_groupby_ifcclass')!.style.removeProperty('background-color');
                                        document.getElementById('resource_groupby_resource')!.style.removeProperty('background-color');
                                        document.getElementById('resource_groupby_costrange')!.style.removeProperty('background-color');
                                        document.getElementById('resource_groupby_elementObjectType')!.style.removeProperty('background-color');
                                        sortbyResourceDropdown_optionOne.label = 'ElementName'
                                        sortbyResourceDropdown.value = []
                                        dynamicResourceTable.groupedBy = ['ElementName']
                                        dynamicResourceTable.columns = ['ElementName']
                                        setResourceColumns(false)
                                        dynamicResourceTable.visibleColumns = currentVisibleColumnsResourceDropdown.value
                                    }} id="resource_groupby_elementName"  label="Element" style="max-width:fit-content; background-color:var(--background-200)"></bim-button>
                                    <bim-button @click=${({target}:{target:BUI.Button}) => {
                                        showResourceChart('ElementObjectType')
                                        target.style.backgroundColor = 'var(--background-200)';
                                        document.getElementById('resource_groupby_ifcclass')!.style.removeProperty('background-color');
                                        document.getElementById('resource_groupby_resource')!.style.removeProperty('background-color');
                                        document.getElementById('resource_groupby_costrange')!.style.removeProperty('background-color');
                                        document.getElementById('resource_groupby_elementName')!.style.removeProperty('background-color');
                                        sortbyResourceDropdown_optionOne.label = 'ElementName'
                                        sortbyResourceDropdown.value = []
                                        dynamicResourceTable.groupedBy = ['ElementObjectType','ElementName']
                                        dynamicResourceTable.columns = ['ElementName']
                                        setResourceColumns(false)
                                        dynamicResourceTable.visibleColumns = currentVisibleColumnsResourceDropdown.value
                                    }} id="resource_groupby_elementObjectType"  label="ElementObjectType" style="max-width:fit-content"></bim-button>
                                    <bim-button @click=${({target}:{target:BUI.Button}) => {
                                        showResourceChart('Cost range')
                                        target.style.backgroundColor = 'var(--background-200)';
                                        document.getElementById('resource_groupby_ifcclass')!.style.removeProperty('background-color');
                                        document.getElementById('resource_groupby_elementName')!.style.removeProperty('background-color');
                                        document.getElementById('resource_groupby_elementObjectType')!.style.removeProperty('background-color');
                                        document.getElementById('resource_groupby_resource')!.style.removeProperty('background-color');
                                        sortbyResourceDropdown_optionOne.label = 'ResourceCostRange'
                                        currentSortbyTotalCostDropdown.value = []
                                        dynamicResourceTable.groupedBy = ['ResourceCostRange','ElementName']
                                        dynamicResourceTable.columns = ['ElementName']
                                        setResourceColumns(false)
                                        dynamicResourceTable.visibleColumns = currentVisibleColumnsResourceDropdown.value
                                    }} id="resource_groupby_costrange"  label="Cost Range" style="max-width:fit-content"></bim-button>
                                    <bim-button @click=${({target}:{target:BUI.Button}) => {
                                        showResourceChart('Resource')
                                        target.style.backgroundColor = 'var(--background-200)';
                                        document.getElementById('resource_groupby_ifcclass')!.style.removeProperty('background-color');
                                        document.getElementById('resource_groupby_elementName')!.style.removeProperty('background-color');
                                        document.getElementById('resource_groupby_elementObjectType')!.style.removeProperty('background-color');
                                        document.getElementById('resource_groupby_costrange')!.style.removeProperty('background-color');
                                        sortbyResourceDropdown_optionOne.label = 'ResourceName'
                                        sortbyResourceDropdown.value = []
                                        dynamicResourceTable.groupedBy = ['ResourceName']
                                        dynamicResourceTable.columns = ['ResourceName']
                                        setResourceColumns(true)
                                        dynamicResourceTable.visibleColumns = currentVisibleColumnsResourceDropdown.value.length > 0 ? currentVisibleColumnsResourceDropdown.value : normalizeResourceCost ? ['ResourceName', 'ElementIfcClass', 'ResourceCost', 'ElementQuantity', 'NormalizedCost'] : ['ResourceName', 'ElementIfcClass', 'ResourceCost', 'ElementQuantity']
                                    }} id="resource_groupby_resource"  label="Resource" style="max-width:fit-content"></bim-button>
                                    <bim-label>Sort by:</bim-label>
                                    ${sortbyResourceDropdown}
                                    ${sortbyDirectionResourceCost}
                                    <bim-label>Columns:</bim-label>
                                    ${currentVisibleColumnsResourceDropdown}
                                    <bim-label>Filter:</bim-label>
                                    <bim-button 
                                        id='ghost-mode' 
                                        @click=${onSetTransparencyToCostColor}
                                        label="Ghost"
                                        tooltip-text="Set transparency to non-selected items. On the side, you can set their opacity. Ghost mode works only on cost analysis colored items."
                                        style="max-width:fit-content; z-index:100">
                                    </bim-button>
                                    <bim-number-input
                                        id='ghost-mode-opacity' slider step="0.01"value="0.5" min="0" max="1"
                                        style="max-width:fit-content; z-index:100"
                                        @change=${onGhostOpacityChange}>
                                    </bim-number-input>
                                    <bim-button
                                        id='filter-by-selection'
                                        @click=${selectionFilter.onFilter}
                                        style="max-width:fit-content; z-index:100"
                                        icon="bx:filter-alt"
                                        tooltip-text="Filter by the selected elements, then clear the selection. Click with no selection to reset the filter.">
                                    </bim-button>
                                    <bim-text-input placeholder="Search... (e.g.: value1,value2 || ColumnName1?value1,value2&ColumnName2?value3,value4)" @input=${selectionFilter.onSearch} debounce="300"></bim-text-input>
                                    <bim-button @click=${() => {onClearPanel(panelDown); onClearPanel(panelRight)}} tooltip-title='Clear Panel' icon='carbon:clean' style="max-width:fit-content; z-index:100"></bim-button>
                                </div>
                            </div>`
                    })
                    const resourceCostPanel = BUI.Component.create<BUI.Panel>(() => {
                        //return the UI of the component
                        return BUI.html`
                            <bim-panel style="background:none; height:100%; min-height:0;">
                                <div style="display:grid; grid-template-columns:80% 20%; gap:10px; margin:5px 15px 5px 15px; background-color:transparent; flex:1; height:100%; min-height:0;">
                                    <div style="display:grid; grid-template-rows:1fr 2rem; gap:2px; background-color:transparent; flex:1; height:100%; min-height:0;">
                                        ${dynamicResourceTable ? dynamicResourceTable : 'Any resource cost found for this cateogory.'}
                                        ${selectionFilter.total}
                                    </div>
                                    <div style="background:none; height:90%; min-height:0;">
                                        ${chartPrimary}
                                        <bim-checkbox
                                            label='Display labels'
                                            style="padding:0.5rem"
                                            ?checked=${chartPrimaryLabelsVisible}
                                            @change=${({ target }: { target: BUI.Checkbox }) => {
                                                setChartPrimaryLabelsVisible(target.value)
                                            }}>
                                        </bim-checkbox>
                                    </div>
                                </div>
                            </bim-panel>
                        `
                    })
                    //step 8: append the component to the down panel
                    panelDown.innerHTML=''
                    panelDown.appendChild(resourceCostPanelControls)
                    panelDown.appendChild(resourceCostPanel)
    
                    document.getElementById('resource_groupby_costrange')!.click() //trigger the default grouping and coloring
                    dynamicResourceTable.visibleColumns = currentVisibleColumnsResourceDropdown.value.length > 0 ? currentVisibleColumnsResourceDropdown.value : ['ResourceName','ResourceDescription','ResourceCost','ResourceUnitCost','ElementQuantity']
                    setView(dynamicResourceTable, (colors, palette) => {
                        Object.assign(modelTo_localIdToColor_map, colors)
                        renderedPalette = palette
                        dynamicResourceTable.requestUpdate()
                        if (activeChart === 'Cost range') showResourceChart(activeChart)
                    })
                } else {
                    const view = await onOpenElementXCostPanel({
                        selection: matchingIds,
                        normalization: normalized,
                        colors: modelTo_localIdToColor_map,
                        preparedRows: visibleData.rows,
                    })
                    if (!view || canceled()) return
                    setView(view.table, view.updatePalette)
                }

                let selection = restored?.config.selection
                if (limitSelection && !selection) {
                    selection = active?.calculation?.key === analysisKey ? active.config.selection : await saveSelection(scope)
                    if (canceled()) return
                }
                if (await reportColorResult(resultTable)) {
                    history.record({ ...settings, selection }, { key: analysisKey, result, scope, count: countItems }, restored)
                }
            } catch (error) {
                if (lifecycle.aborted || revision !== modelRevision
                    || request !== (selectOnly ? selectionRequest : costRequest)) return
                if (!selectOnly) {
                    loadingLabel.remove()
                    updateCountLabel({ countItems: 0, countCostItems: 0, countResources: 0 })
                }
                console.error('Cost analysis failed', error)
                addOverlay(BUI.html`Cost Analysis failed. See the console for details.`, 'warning')
            } finally {
                if (!selectOnly && request === costRequest && !lifecycle.aborted) historyPanel.setBusy(false)
            }
        }
        // #endregion

        // #region UI PANELS   
        const panelLeft = BUI.Component.create<BUI.Panel>(() => {
            return BUI.html`
            <bim-panel
                style="z-index: 50"
                class="blur-background-container">
            </bim-panel>
            `;
        })
        const panelRight = BUI.Component.create<BUI.Panel>(() => {
            return BUI.html`
            <bim-panel
                label="Right Panel"
                style="z-index: 50"
                class="blur-background-container">
            </bim-panel>
            `;
        })
        const panelDown = BUI.Component.create<BUI.Panel>(() => {
            return BUI.html`
            <bim-panel
                label="Down Panel"
                style="z-index: 50"
                class="blur-background-container">
            </bim-panel>
            `;
        })
        const panelWorldSettings = BUI.Component.create<BUI.Panel>(() => {
            return BUI.html`
                <bim-panel
                    label="Scene Visibility Settings"
                    style="z-index: 50"
                    class="blur-background-container">
                    <bim-panel-section label='Preset Styles'>
                        <bim-button label='Basic'
                            @click="${async () => {
                                const transparencyOpacity = document.getElementById('transparency-opacity') as BUI.NumberInput
                                const transparencyColor = document.getElementById('transparency-color') as BUI.ColorInput
                                const gridVisible = document.getElementById('grid-visible') as BUI.Checkbox
                                const gridColor = document.getElementById('grid-color') as BUI.ColorInput
                                const gridPrimarySize = document.getElementById('grid-primary-size') as BUI.NumberInput
                                const gridSecondarySize = document.getElementById('grid-secondary-size') as BUI.NumberInput
                                const ambientBackgroundColor = document.getElementById('ambient-background-color') as BUI.ColorInput
                                const ambientDirectionalLightsIntensity = document.getElementById('ambient-directional-lights-intensity') as BUI.NumberInput
                                const ambientAmbientLightsIntensity = document.getElementById('ambient-ambient-lights-intensity') as BUI.NumberInput
                                const postproductionEnable = document.getElementById('postproduction-enable') as BUI.Checkbox
                                const postproductionStyle = document.getElementById('postproduction-style') as BUI.Dropdown
                                const postproductionAmbientOcclusionIntensity = document.getElementById('postproduction-ambient-occlusion-intensity') as BUI.NumberInput

                                highlighter.styles.get('transparent')!.opacity = transparencyOpacity.value = 0.5
                                transparencyColor.color = "#7b7b7b"
                                highlighter.styles.get('transparent')!.color = new THREE.Color("#7b7b7b")
                                await highlighter.updateColors()

                                grid.visible = gridVisible.checked = true
                                gridColor.color = "#c1c1c1"
                                grid.config.color = new THREE.Color("#c1c1c1")
                                grid.config.primarySize = gridPrimarySize.value = 1
                                grid.config.secondarySize = gridSecondarySize.value = 10

                                ambientBackgroundColor.color = "#3b3c4f"
                                world.scene.config.backgroundColor = new THREE.Color("#3b3c4f")
                                world.scene.config.directionalLight.intensity = ambientDirectionalLightsIntensity.value = 1.5
                                world.scene.config.ambientLight.intensity = ambientAmbientLightsIntensity.value = 1

                                world.renderer!.postproduction.enabled = postproductionEnable.checked = false
                                postproductionStyle.value = ['Basic']
                                world.renderer!.postproduction.style = OBCF.PostproductionAspect.COLOR
                                
                                postproductionAmbientOcclusionIntensity.value = 0.5
                                setAmbientOcclusionParameters(0.5)
                            }}"
                        ></bim-button>
                        <bim-button label='Ambient Occlusion with Transparency'
                            @click="${async () => {
                                const transparencyOpacity = document.getElementById('transparency-opacity') as BUI.NumberInput
                                const transparencyColor = document.getElementById('transparency-color') as BUI.ColorInput
                                const gridVisible = document.getElementById('grid-visible') as BUI.Checkbox
                                const ambientDirectionalLightsIntensity = document.getElementById('ambient-directional-lights-intensity') as BUI.NumberInput
                                const ambientAmbientLightsIntensity = document.getElementById('ambient-ambient-lights-intensity') as BUI.NumberInput
                                const postproductionEnable = document.getElementById('postproduction-enable') as BUI.Checkbox
                                const postproductionStyle = document.getElementById('postproduction-style') as BUI.Dropdown
                                const postproductionAmbientOcclusionIntensity = document.getElementById('postproduction-ambient-occlusion-intensity') as BUI.NumberInput

                                highlighter.styles.get('transparent')!.opacity = transparencyOpacity.value = 0.06
                                transparencyColor.color = "#d6d6d6"
                                highlighter.styles.get('transparent')!.color = new THREE.Color("#d6d6d6")
                                await highlighter.updateColors()

                                grid.visible = gridVisible.checked = false

                                world.scene.config.directionalLight.intensity = ambientDirectionalLightsIntensity.value = 3.3
                                world.scene.config.ambientLight.intensity = ambientAmbientLightsIntensity.value = 1.1

                                world.renderer!.postproduction.enabled = postproductionEnable.checked = true
                                postproductionStyle.value = ['Color Shadows']
                                world.renderer!.postproduction.style = OBCF.PostproductionAspect.COLOR_SHADOWS
                                
                                postproductionAmbientOcclusionIntensity.value = 0.67
                                setAmbientOcclusionParameters(0.67)
                            }}"
                        ></bim-button>
                    </bim-panel-section>
                    <bim-panel-section label='Transparency'>
                        <bim-number-input 
                            id='transparency-opacity' slider step="0.01" label="Opacity" value="0.5" min="0" max="1"
                            @change="${async ({ target }: { target: BUI.NumberInput }) => {
                                const style = highlighter.styles.get('transparent')
                                if (!style) return
                                style.opacity = target.value
                                await highlighter.updateColors()
                            }}">
                        </bim-number-input>
                        <bim-color-input
                            id="transparency-color" label="Color" color="#7b7b7b" 
                            @input="${async ({ target }: { target: BUI.ColorInput }) => {
                                const style = highlighter.styles.get('transparent')
                                if (!style) return
                                style.color = new THREE.Color(target.color)
                                await highlighter.updateColors()
                            }}">
                        </bim-color-input>
                    </bim-panel-section>
                    <bim-panel-section label='Grid'>
                        <bim-checkbox
                            id="grid-visible" checked label="Visible"
                            @change="${({ target }: { target: BUI.Checkbox }) => {
                                grid.visible = target.value
                            }}">
                        </bim-checkbox>
                        <bim-color-input
                            id="grid-color" label="Color" color="#c1c1c1"
                            @input="${({ target }: { target: BUI.ColorInput }) => {
                                grid.config.color = new THREE.Color(target.color);
                            }}">
                        </bim-color-input>
                        <bim-number-input 
                            id="grid-primary-size" slider step="0.5" label="Primary size" value="1" min="0.5" max="10" style='min-width:100px'
                            @change="${({ target }: { target: BUI.NumberInput }) => {
                                grid.config.primarySize = target.value
                            }}">
                        </bim-number-input>
                        <bim-number-input 
                            id="grid-secondary-size" slider step="1" label="Secondary size" value="10" min="1" max="50"
                            @change="${({ target }: { target: BUI.NumberInput }) => {
                                grid.config.primarySize = target.value
                            }}">
                        </bim-number-input>
                    </bim-panel-section>
                    <bim-panel-section label='Ambient'>
                        <bim-color-input
                            id="ambient-background-color" label="Background Color" color="#3b3c4f" 
                            @input="${({ target }: { target: BUI.ColorInput }) => {
                                world.scene.config.backgroundColor = new THREE.Color(target.color)
                            }}">
                        </bim-color-input>
                        <bim-number-input 
                            id="ambient-directional-lights-intensity" slider step="0.1" label="Directional lights intensity" value="1.5" min="0.1" max="10"
                            @change="${({ target }: { target: BUI.NumberInput }) => {
                                world.scene.config.directionalLight.intensity = target.value;
                            }}">
                        </bim-number-input>
                        <bim-number-input 
                            id="ambient-ambient-lights-intensity" slider step="0.1" label="Ambient light intensity" value="1" min="0.1" max="5"
                            @change="${({ target }: { target: BUI.NumberInput }) => {
                                world.scene.config.ambientLight.intensity = target.value;
                            }}">
                        </bim-number-input>
                    </bim-panel-section>
                    <bim-panel-section label='Postproduction'>
                        <bim-checkbox label="Enable"
                            id="postproduction-enable" @change="${({ target }: { target: BUI.Checkbox }) => {
                                world.renderer!.postproduction.enabled = target.value
                            }}">
                        </bim-checkbox>
                        <bim-dropdown id="postproduction-style" required label="Style"
                                @change="${({ target }: { target: BUI.Dropdown }) => {
                                const result = target.value[0] as OBCF.PostproductionAspect;
                                world.renderer!.postproduction.style = result;
                            }}">
                            <bim-option id="postproduction-style-basic" style="padding:0 0.5rem 0 0.5rem" checked label="Basic" value="${OBCF.PostproductionAspect.COLOR}"></bim-option>
                            <bim-option id="postproduction-style-pen" style="padding:0 0.5rem 0 0.5rem" label="Pen" value="${OBCF.PostproductionAspect.PEN}"></bim-option>
                            <bim-option id="postproduction-style-shadowed-pen" style="padding:0 0.5rem 0 0.5rem" label="Shadowed Pen" value="${OBCF.PostproductionAspect.PEN_SHADOWS}"></bim-option>
                            <bim-option id="postproduction-style-color-pen" style="padding:0 0.5rem 0 0.5rem" label="Color Pen" value="${OBCF.PostproductionAspect.COLOR_PEN}"></bim-option>
                            <bim-option id="postproduction-style-color-shadows" style="padding:0 0.5rem 0 0.5rem" label="Color Shadows" value="${OBCF.PostproductionAspect.COLOR_SHADOWS}"></bim-option>
                            <bim-option id="postproduction-style-color-pen-shadows" style="padding:0 0.5rem 0 0.5rem" label="Color Pen Shadows" value="${OBCF.PostproductionAspect.COLOR_PEN_SHADOWS}"></bim-option>
                        </bim-dropdown>
                        <bim-number-input
                            id="postproduction-ambient-occlusion-intensity" slider step="0.01" label="Ambient occlusion intensity"
                            value="0.5" min="0.1" max="1"
                            @change="${({ target }: { target: BUI.NumberInput }) => {
                                setAmbientOcclusionParameters(target.value)
                        }}">
                        </bim-number-input>
                    </bim-panel-section>
                    <bim-panel-section label="Panels Visibility">
                        <bim-number-input id="panels-blur" slider label="Blur" suffix="px"
                            value="10" min="0" max="30" step="1" sensitivity="0.25"
                            @change=${({ target }: { target: BUI.NumberInput }) => {
                                container.style.setProperty('--panel-blur', target.value + 'px')
                            }}>
                        </bim-number-input>
                        <bim-number-input id="panels-transparency" slider label="Transparency" suffix="%"
                            value="60" min="0" max="100" step="1" sensitivity="0.5"
                            @change=${({ target }: { target: BUI.NumberInput }) => {
                                container.style.setProperty('--panel-opacity', (100 - target.value) + '%')
                            }}>
                        </bim-number-input>
                        <bim-color-input id="panels-background" label="Background Color" color="#000000"
                            @input=${({ target }: { target: BUI.ColorInput }) => {
                                container.style.setProperty('--panel-background', target.color)
                            }}>
                        </bim-color-input>
                    </bim-panel-section>
                </bim-panel>
            `
        })
        // #endregion

        // #region ADVANCED COMPONENTS
        fragments.list.onItemDeleted.add(() => {
            modelRevision++
            history.invalidate()
            onClearPanel(panelDown) //clear down panel
            onClearPanel(panelRight)
            updateCountLabel({countItems:0, countCostItems:0, countResources:0})
        })
        const loadingLabel = BUI.Component.create<BUI.Label>(()=>{
            return BUI.html`
                <bim-label style='padding:20px'>Loading...</bim-label>
            `
        })
        interface countLabelUI {
            countItems: number | 'loading...',
            countCostItems: number | 'loading...',
            countResources: number | 'loading...',
        }
        const [countLabel, updateCountLabel] = BUI.Component.create<HTMLDivElement, countLabelUI>((state: countLabelUI) => {
            const { countItems, countResources, countCostItems } = state
            const resDisplay: string = (countResources==0||countResources=='loading...') ? 'none' : ''
            const colorRangeDisplay : string = (Number(countItems)<100||countItems=='loading...') ? 'none' : ''
            return BUI.html`
                <div>
                    <bim-label>Elements count: ${countItems}</bim-label>
                    <bim-label>Cost Items count: ${countCostItems}</bim-label>
                    <bim-label style="display:${resDisplay}">Resources count: ${countResources}</bim-label>
                    <!-- <bim-label style="display:${colorRangeDisplay}; margin-top: 10px" icon="ion:warning-outline">More than 100 elements: geometries colors remapped in five ranges.</bim-label> -->
                </div>
            `;
            },
            { countItems: 0, countResources: 0, countCostItems: 0},
        );
        const noCostItemsLabel = BUI.Component.create<BUI.Label>(() => {
            return BUI.html`
                <bim-label style="padding:15px">Any COST ITEM available for the selected elements!</bim-label>
            `;
            }
        );
        const modelsListPanelSection = BUI.Component.create<BUI.PanelSection>(() => {
            const [modelsList] = BUIC.tables.modelsList({
                components,
                metaDataTags: ["schema"],
                actions: { download: false },
            });
            return BUI.html`
                <bim-panel-section collapsed label="Loaded Models" icon="material-symbols:upload-rounded">
                    ${modelsList}
                </bim-panel-section>
            `
        })
        const spatialTreePanelSection = BUI.Component.create<BUI.PanelSection>(() => {
            const [spatialTree] = BUIC.tables.spatialTree({
                components,
                models: []
            });
            spatialTree.preserveStructureOnFilter = true
            const spatialSearch = createTableSearch(spatialTree)
            return BUI.html`
                <bim-panel-section collapsed label='Spatial Structure' icon="ri:node-tree">
                    <bim-text-input @input=${spatialSearch.onInput} placeholder="Search... (e.g.: value1,value2 || ColumnName1?value1,value2&ColumnName2?value3,value4)" debounce="300"></bim-text-input>
                    ${spatialTree}
                </bim-panel-section>
            `
        })
        const [selectedItemsCount, updateSelectedItemsCount] = BUI.Component.create<BUI.Label,{count:number}>((state:{count:number}) => {
            let loadStatement: string = ''
            if (state.count < 6){
                loadStatement = ''
            } else {
                loadStatement = '→ Click any button below here to show information'
            }
            return BUI.html`
                <bim-label>Selected items count: ${state.count} ${loadStatement}</bim-label>
            `},
            { count: 0 },
        )
        
        type dynamicPropertiesTableData = {
            itemName: string,
            itemId: number,
            modelId: string,
            propertySetName?: string,
            propertyType?: string,
            propertyName?: string,
            propertyValue?: string,
            instanceOrType?: string,
        }
        //tables
        const dynamicPropertiesTable = document.createElement("bim-table") as BUI.Table<dynamicPropertiesTableData>
        const propertiesSearch = createTableSearch(dynamicPropertiesTable)
        dynamicPropertiesTable.id = 'dynamicPropertiesTable'
        dynamicPropertiesTable.data = [{
                data: {
                    itemName: '',
                    itemId: 0,
                    modelId: '',
                    propertySetName: '',
                    propertyType: '',
                    propertyName: '',
                    propertyValue: '',
                    instanceOrType: '',
                }}]
        dynamicPropertiesTable.data = []
        dynamicPropertiesTable.preserveStructureOnFilter = true
        dynamicPropertiesTable.style.borderRadius = "var(--bim-text-input--bdrs, var(--bim-ui_size-4xs))"
        dynamicPropertiesTable.headersHidden = true
        const convertDataName: {[key:string]:string} = {
            '_category': 'IFC Class',
            '_guid': 'GlobalId',
            '_localId': 'StepId',
        }
        let loadingLabelProps: BUI.Label
        const onLoadAttributesTable = async () => {
            loadingLabelProps.style.display = ''
            dynamicPropertiesTable.data = []
            const selection = highlighter.selection.select
            const itemsData = await fragments.getData(selection, {attributesDefault: true, relationsDefault: { attributes: false, relations: false }}) //questi sono gli attributi
            for (const [modelId, itemIdSet] of Object.entries(selection)){
                const itemsById = mapItemsByLocalId(itemsData[modelId])
                for (const itemId of itemIdSet){
                    const itemData = itemsById[itemId]
                    if (!itemData) continue
                    for (const [itemDataEntryName,itemDataEntry] of Object.entries(itemData)){
                        if (Array.isArray(itemDataEntry)) continue
                        const rowData: BUI.TableGroupData<dynamicPropertiesTableData> = {
                            data: {},
                        }
                        rowData.data.itemName = (itemData['Name'] as FRAGS.ItemAttribute)?.value || ''
                        rowData.data.itemId = itemId
                        rowData.data.modelId = modelId
                        rowData.data.propertyName = convertDataName[itemDataEntryName] ? convertDataName[itemDataEntryName] : itemDataEntryName
                        rowData.data.propertySetName = 'Attributes'
                        rowData.data.propertyType = 'Attribute'
                        const value = itemDataEntryName=='_localId' ?
                            '#'+itemDataEntry.value :
                            Number(itemDataEntry.value) ?
                                Math.round(Number(itemDataEntry.value)*100)/100 :
                                itemDataEntry.value
                        rowData.data.propertyValue = value
                        rowData.data.instanceOrType = 'none'
                        if (!rowData.data.propertyName) continue
                        dynamicPropertiesTable.data.push(rowData)
                    }
                }
            }
            dynamicPropertiesTable.groupedBy = ['itemName']
            dynamicPropertiesTable.hiddenColumns = ['itemId','itemName','modelId','propertySetName','propertyType','instanceOrType']
            loadingLabelProps.style.display = 'none'
        }
        const onLoadRelationsTable = async () => {
            loadingLabelProps.style.display = ''
            dynamicPropertiesTable.data = []
            const selection = highlighter.selection.select
            const itemsData = await fragments.getData(selection, {attributesDefault: true, relationsDefault: { attributes: true, relations: false }}) //questi sono gli attributi
            for (const [modelId, itemIdSet] of Object.entries(selection)){
                const itemsById = mapItemsByLocalId(itemsData[modelId])
                for (const itemId of itemIdSet){
                    const itemData = itemsById[itemId]
                    if (!itemData) continue
                    for (const [itemDataEntryName,itemDataEntry] of Object.entries(itemData)){
                        if (['IsDefinedBy'].includes(itemDataEntryName)) continue
                        if (!Array.isArray(itemDataEntry)) continue
                        for (const [,relItemData] of Object.entries(itemDataEntry)){
                            const rowData: BUI.TableGroupData<dynamicPropertiesTableData> = {
                                data: {},
                            }
                            rowData.data.itemName = (itemData['Name'] as FRAGS.ItemAttribute)?.value || ''
                            rowData.data.itemId = itemId
                            rowData.data.modelId = modelId
                            rowData.data.propertyType = 'Relation'
                            rowData.data.propertySetName = itemDataEntryName
                            rowData.data.propertyName = (relItemData._category as FRAGS.ItemAttribute).value
                            rowData.data.propertyValue = relItemData.Name ? (relItemData.Name as FRAGS.ItemAttribute).value : ''
                            rowData.data.instanceOrType = 'none'
                            if (!rowData.data.propertyName) continue
                            dynamicPropertiesTable.data.push(rowData)
                        }
                    }
                }
            }
            dynamicPropertiesTable.groupedBy = ['itemName','propertySetName']
            dynamicPropertiesTable.hiddenColumns = ['itemId','itemName','modelId','propertySetName','propertyType','instanceOrType']
            loadingLabelProps.style.display = 'none'
        }
        const onLoadMaterialsTable = async () => {
            loadingLabelProps.style.display = ''
            dynamicPropertiesTable.data = []
            const selection = highlighter.selection.select
            const itemsData = await fragments.getData(selection, {attributesDefault: true, relations: {'HasAssociations': { attributes: true, relations: false }}}) //mettendo false su relations è molto più veloce ma poi bisogna riusare getData per ottenere quelle relations
            for (const [modelId, itemIdSet] of Object.entries(selection)){
                const itemsById = mapItemsByLocalId(itemsData[modelId])
                for (const itemId of itemIdSet){
                    const itemData = itemsById[itemId]
                    if (!itemData) continue
                    for (const [itemDataEntryName,itemDataEntry] of Object.entries(itemData)){
                        if (!Array.isArray(itemDataEntry)) continue
                        for (const [,relItemData] of Object.entries(itemDataEntry)){
                            const itemCategory = (relItemData._category as FRAGS.ItemAttribute).value
                            if (itemCategory == 'IFCMATERIALLAYERSETUSAGE'){
                                const localId = (relItemData._localId as FRAGS.ItemAttribute).value as number
                                const associations = await fragments.getData({[modelId]:new Set<number>([localId])}, {attributesDefault:true, relations: {'ForLayerSet': { attributes: true, relations: true }}})
                                const materialsLayers = (associations[modelId][0].ForLayerSet as FRAGS.ItemData[])[0].MaterialLayers as FRAGS.ItemData[]
                                for (const layer of materialsLayers) {
                                    const rowData: BUI.TableGroupData<dynamicPropertiesTableData> = {
                                        data: {},
                                    }
                                    const materialId = (layer._localId as FRAGS.ItemAttribute).value
                                    const material = await fragments.getData({[modelId]:new Set<number>([materialId])}, {attributesDefault:true, relationsDefault: { attributes: true, relations: true }})
                                    const materialName = (((material[modelId] as FRAGS.ItemData[])[0].Material as FRAGS.ItemData[])[0].Name as FRAGS.ItemAttribute).value
                                    const layerThickness = (layer.LayerThickness as FRAGS.ItemAttribute).value
                                    rowData.data.itemName = (itemData['Name'] as FRAGS.ItemAttribute)?.value || ''
                                    rowData.data.itemId = itemId
                                    rowData.data.modelId = modelId
                                    rowData.data.propertyType = 'Relation'
                                    rowData.data.propertySetName = itemDataEntryName
                                    rowData.data.propertyName = materialName
                                    rowData.data.propertyValue = layerThickness
                                    rowData.data.instanceOrType = 'none'
                                    if (!rowData.data.propertyName) continue
                                    dynamicPropertiesTable.data.push(rowData)
                                }
                            } else if (itemCategory == 'IFCMATERIALLAYERSET'){
                                const localId = (relItemData._localId as FRAGS.ItemAttribute).value as number
                                const associations = await fragments.getData({[modelId]:new Set<number>([localId])}, {attributesDefault:true, relations: {'MaterialLayers': { attributes: true, relations: false }}})
                                for (const layer of ((associations[modelId] as FRAGS.ItemData[])[0].MaterialLayers as FRAGS.ItemData[])){
                                    const rowData: BUI.TableGroupData<dynamicPropertiesTableData> = {
                                        data: {},
                                    }
                                    const materialId = (layer._localId as FRAGS.ItemAttribute).value
                                    const material = await fragments.getData({[modelId]:new Set<number>([materialId])}, {attributesDefault:true, relationsDefault: { attributes: true, relations: true }})
                                    const materialName = (((material[modelId] as FRAGS.ItemData[])[0].Material as FRAGS.ItemData[])[0].Name as FRAGS.ItemAttribute).value
                                    const layerThickness = (layer.LayerThickness as FRAGS.ItemAttribute).value
                                    rowData.data.itemName = (itemData['Name'] as FRAGS.ItemAttribute)?.value || ''
                                    rowData.data.itemId = itemId
                                    rowData.data.modelId = modelId
                                    rowData.data.propertyType = 'Relation'
                                    rowData.data.propertySetName = itemDataEntryName
                                    rowData.data.propertyName = materialName
                                    rowData.data.propertyValue = layerThickness
                                    rowData.data.instanceOrType = 'none'
                                    if (!rowData.data.propertyName) continue
                                    dynamicPropertiesTable.data.push(rowData)
                                }
                            } else if (itemCategory == 'IFCMATERIALLIST'){
                                const localId = (relItemData._localId as FRAGS.ItemAttribute).value as number
                                const associations = await fragments.getData({[modelId]:new Set<number>([localId])}, {attributesDefault:true,relationsDefault:{ attributes: true, relations: false }})
                                for (const material of ((associations[modelId] as FRAGS.ItemData[])[0].Materials as FRAGS.ItemData[])){
                                    const rowData: BUI.TableGroupData<dynamicPropertiesTableData> = {
                                        data: {},
                                    }
                                    const materialName = (material.Name as FRAGS.ItemAttribute).value
                                    rowData.data.itemName = (itemData['Name'] as FRAGS.ItemAttribute)?.value || ''
                                    rowData.data.itemId = itemId
                                    rowData.data.modelId = modelId
                                    rowData.data.propertyType = 'Relation'
                                    rowData.data.propertySetName = itemDataEntryName
                                    rowData.data.propertyName = materialName
                                    rowData.data.propertyValue = ''
                                    rowData.data.instanceOrType = 'none'
                                    if (!rowData.data.propertyName) continue
                                    dynamicPropertiesTable.data.push(rowData)
                                }
                            } else if (itemCategory == 'IFCMATERIALCONSTITUENTSET'){
                                const localId = (relItemData._localId as FRAGS.ItemAttribute).value as number
                                const associations = await fragments.getData({[modelId]:new Set<number>([localId])}, {attributesDefault:true, relations: {'MaterialConstituents': { attributes: true, relations: false }}})
                                for (const material of ((associations[modelId] as FRAGS.ItemData[])[0].MaterialConstituents as FRAGS.ItemData[])){
                                    const rowData: BUI.TableGroupData<dynamicPropertiesTableData> = {
                                        data: {},
                                    }
                                    const materialName = (material.Name as FRAGS.ItemAttribute).value
                                    rowData.data.itemName = (itemData['Name'] as FRAGS.ItemAttribute)?.value || ''
                                    rowData.data.itemId = itemId
                                    rowData.data.modelId = modelId
                                    rowData.data.propertyType = 'Relation'
                                    rowData.data.propertySetName = itemDataEntryName
                                    rowData.data.propertyName = materialName
                                    rowData.data.propertyValue = ''
                                    rowData.data.instanceOrType = 'none'
                                    if (!rowData.data.propertyName) continue
                                    dynamicPropertiesTable.data.push(rowData)                                    
                                }
                            } else if (itemCategory == 'IFCMATERIALPROFILESET'){
                                const localId = (relItemData._localId as FRAGS.ItemAttribute).value as number
                                const associations = await fragments.getData({[modelId]:new Set<number>([localId])}, {attributesDefault:true, relations: {'MaterialProfiles': { attributes: true, relations: false }}})
                                for (const material of ((associations[modelId] as FRAGS.ItemData[])[0].MaterialProfiles as FRAGS.ItemData[])){
                                    const rowData: BUI.TableGroupData<dynamicPropertiesTableData> = {
                                        data: {},
                                    }
                                    const materialName = (material.Name as FRAGS.ItemAttribute).value
                                    rowData.data.itemName = (itemData['Name'] as FRAGS.ItemAttribute)?.value || ''
                                    rowData.data.itemId = itemId
                                    rowData.data.modelId = modelId
                                    rowData.data.propertyType = 'Relation'
                                    rowData.data.propertySetName = itemDataEntryName
                                    rowData.data.propertyName = materialName
                                    rowData.data.propertyValue = ''
                                    rowData.data.instanceOrType = 'none'
                                    if (!rowData.data.propertyName) continue
                                    dynamicPropertiesTable.data.push(rowData)                                    
                                }
                            } else if (itemCategory == 'IFCMATERIAL'){
                                const rowData: BUI.TableGroupData<dynamicPropertiesTableData> = {
                                    data: {},
                                }
                                const materialName = (relItemData.Name as FRAGS.ItemAttribute).value
                                rowData.data.itemName = (itemData['Name'] as FRAGS.ItemAttribute)?.value || ''
                                rowData.data.itemId = itemId
                                rowData.data.modelId = modelId
                                rowData.data.propertyType = 'Relation'
                                rowData.data.propertySetName = itemDataEntryName
                                rowData.data.propertyName = materialName
                                rowData.data.propertyValue = ''
                                rowData.data.instanceOrType = 'none'
                                if (!rowData.data.propertyName) continue
                                dynamicPropertiesTable.data.push(rowData)      
                            }
                        }
                    }
                }
            }
            dynamicPropertiesTable.groupedBy = ['itemName']
            dynamicPropertiesTable.hiddenColumns = ['itemId','itemName','modelId','propertySetName','propertyType','instanceOrType']
            loadingLabelProps.style.display = 'none'
        }
        const onLoadPropertiesTable = async () => {
            loadingLabelProps.style.display = ''
            dynamicPropertiesTable.data = []
            const selection = highlighter.selection.select
            const itemsData = await fragments.getData(selection, {attributesDefault: true, relations: {
                'IsDefinedBy': {attributes: true, relations: true},
                'IsTypedBy': {attributes: true, relations: true}
            }})
            for (const [modelId, itemIdSet] of Object.entries(selection)){
                const itemsById = mapItemsByLocalId(itemsData[modelId])
                for (const itemId of itemIdSet){
                    const itemData = itemsById[itemId]
                    if (!itemData) continue
                    for (const [itemDataEntryName,itemDataEntry] of Object.entries(itemData)){
                        if (itemDataEntryName == 'IsDefinedBy') {
                            if (!Array.isArray(itemDataEntry)) continue
                            for (const [,relItemData] of Object.entries(itemDataEntry)){
                                if (!relItemData.HasProperties) continue
                                for (const [, relPropertyData] of Object.entries(relItemData.HasProperties)){
                                    const rowData: BUI.TableGroupData<dynamicPropertiesTableData> = {
                                        data: {},
                                    }
                                    rowData.data.itemName = (itemData['Name'] as FRAGS.ItemAttribute)?.value || ''
                                    rowData.data.itemId = itemId
                                    rowData.data.modelId = modelId
                                    rowData.data.propertyType = 'Relation'
                                    rowData.data.instanceOrType = 'Instance Properties'
                                    rowData.data.propertySetName = (relItemData.Name as FRAGS.ItemAttribute).value
                                    rowData.data.propertyName = (relPropertyData.Name as FRAGS.ItemAttribute).value
                                    rowData.data.propertyValue = (relPropertyData.NominalValue as FRAGS.ItemAttribute).value
                                    if (!rowData.data.propertyName) continue
                                    dynamicPropertiesTable.data.push(rowData)
                                }
                            }
                        } else if (itemDataEntryName == 'IsTypedBy'){
                            if (!Array.isArray(itemDataEntry)) continue //va bene lo stesso perchè anche se è un solo tipo è comunque dentro un array con un solo elemento
                            const itemDataEntryType = itemDataEntry[0] as FRAGS.ItemData
                            const itemDataEntryTypePsetList = itemDataEntryType.HasPropertySets as FRAGS.ItemData[]
                            if (!itemDataEntryTypePsetList) continue
                            for (const [,relItemData] of Object.entries(itemDataEntryTypePsetList)){
                                const pSetDataTemp = await fragments.getData({[modelId]:new Set<number>([(relItemData._localId as FRAGS.ItemAttribute).value])}, {attributesDefault:true, relations: {'HasProperties': { attributes: true, relations: false }}})
                                const pSetData = pSetDataTemp[modelId][0] as FRAGS.ItemData
                                if (!pSetData.HasProperties) continue
                                for (const [, relPropertyData] of Object.entries(pSetData.HasProperties)){
                                    const rowData: BUI.TableGroupData<dynamicPropertiesTableData> = {
                                        data: {},
                                    }
                                    rowData.data.itemName = (itemData['Name'] as FRAGS.ItemAttribute)?.value || ''
                                    rowData.data.itemId = itemId
                                    rowData.data.modelId = modelId
                                    rowData.data.propertyType = 'Relation'
                                    rowData.data.instanceOrType = 'Type Properties'
                                    rowData.data.propertySetName = (relItemData.Name as FRAGS.ItemAttribute).value
                                    rowData.data.propertyName = (relPropertyData.Name as FRAGS.ItemAttribute).value
                                    rowData.data.propertyValue = (relPropertyData.NominalValue as FRAGS.ItemAttribute).value
                                    if (!rowData.data.propertyName) continue
                                    dynamicPropertiesTable.data.push(rowData)
                                }
                            }
                        } else continue
                    }
                }
            }
            dynamicPropertiesTable.groupedBy = ['itemName','instanceOrType','propertySetName']
            dynamicPropertiesTable.hiddenColumns = ['itemId','itemName','modelId','propertySetName','propertyType','instanceOrType']
            loadingLabelProps.style.display = 'none'
        }
        const onLoadQuantitiesTable = async () => {
            loadingLabelProps.style.display = ''
            dynamicPropertiesTable.data = []
            const selection = highlighter.selection.select
            const itemsData = await fragments.getData(selection, {attributesDefault: true, relations: {'IsDefinedBy': {attributes: true, relations: true}}}) //questi sono gli attributi
            const IfcPhisicalSimpleQuantitiesClassAndValue: Record<string, string> = {
                'IFCQUANTITYAREA': 'AreaValue',
                'IFCQUANTITYCOUNT': 'CountValue',
                'IFCQUANTITYLENGTH': 'LengthValue',
                'IFCQUANTITYNUMBER': 'NumberValue',
                'IFCQUANTITYTIME': 'TimeValue',
                'IFCQUANTITYVOLUME': 'VolumeValue',
                'IFCQUANTITYWEIGHT': 'WeightValue'
            }
            for (const [modelId, itemIdSet] of Object.entries(selection)){
                const itemsById = mapItemsByLocalId(itemsData[modelId])
                for (const itemId of itemIdSet){
                    const itemData = itemsById[itemId]
                    if (!itemData) continue
                    for (const [itemDataEntryName,itemDataEntry] of Object.entries(itemData)){
                        if (itemDataEntryName != 'IsDefinedBy') continue
                        if (!Array.isArray(itemDataEntry)) continue
                        for (const [,relItemData] of Object.entries(itemDataEntry)){
                            if (!(relItemData.Name as FRAGS.ItemAttribute).value.includes('BaseQuantities')) continue
                            for (const [, relPropertyData] of Object.entries(relItemData.Quantities)){
                                const rowData: BUI.TableGroupData<dynamicPropertiesTableData> = {
                                    data: {},
                                    children: []
                                }
                                rowData.children = []
                                rowData.data.itemName = (itemData['Name'] as FRAGS.ItemAttribute)?.value || ''
                                rowData.data.itemId = itemId
                                rowData.data.modelId = modelId
                                rowData.data.propertyType = 'Relation'
                                rowData.data.propertySetName = (relItemData.Name as FRAGS.ItemAttribute).value
                                rowData.data.propertyName = (relPropertyData.Name as FRAGS.ItemAttribute).value
                                if (relPropertyData._category.value == 'IFCPHYSICALCOMPLEXQUANTITY') {
                                    const complexQuantityData = await fragments.getData({[modelId]:new Set<number>([(relPropertyData._localId as FRAGS.ItemAttribute).value])}, {attributesDefault:true, relations: {'HasQuantities': { attributes: true, relations: true }}})
                                    const value = ((complexQuantityData[modelId][0].HasQuantities as FRAGS.ItemData[])[0].LengthValue as FRAGS.ItemAttribute)?.value
                                    const name = ((complexQuantityData[modelId][0].HasQuantities as FRAGS.ItemData[])[0].Name as FRAGS.ItemAttribute)?.value
                                    rowData.children.push(
                                        {
                                            data: {
                                                itemName: rowData.data.itemName,
                                                propertyName: name,
                                                propertyValue: value
                                            }
                                        }
                                    )
                                } else {
                                    const unit = relPropertyData.Unit ? (relPropertyData.Unit as FRAGS.ItemAttribute).value : null
                                    const value = Math.round((relPropertyData[IfcPhisicalSimpleQuantitiesClassAndValue[relPropertyData._category.value]] as FRAGS.ItemAttribute).value * 100) / 100
                                    rowData.data.propertyValue = unit ? `${value} ${unit}` : `${value}`
                                }
                                rowData.data.instanceOrType = 'none'
                                if (!rowData.data.propertyName) continue
                                dynamicPropertiesTable.data.push(rowData)
                            }
                        }
                    }
                }
            }
            // groupedBy flattens existing children in @thatopen/ui 3.3.3.
            // Group only root rows so complex quantities keep their children.
            const quantityGroups = new Map<string, BUI.TableGroupData<dynamicPropertiesTableData>>()
            for (const rowData of dynamicPropertiesTable.data) {
                const itemName = rowData.data.itemName || ''
                let group = quantityGroups.get(itemName)
                if (!group) {
                    group = {
                        data: { itemName, propertyName: itemName },
                        children: []
                    }
                    quantityGroups.set(itemName, group)
                }
                group.children!.push(rowData)
            }
            dynamicPropertiesTable.groupedBy = []
            dynamicPropertiesTable.data = [...quantityGroups.values()]
            dynamicPropertiesTable.hiddenColumns = ['itemId','itemName','modelId','propertySetName','propertyType','instanceOrType']
            loadingLabelProps.style.display = 'none'
        }

        const chartPrimary = BUI.Component.create<BUI.Chart>(() => {
            return BUI.html`<bim-chart type="doughnut"></bim-chart>`
        })
        let chartPrimaryLabelsVisible = true
        const setChartPrimaryLabelsVisible = (visible: boolean) => {
            chartPrimaryLabelsVisible = visible
            if (chartPrimary.displayLabels === visible) {
                chartPrimary.displayLabels = !visible
            }
            chartPrimary.displayLabels = visible
        }
        chartPrimary.inputData = {
            labels: [],
            datasets: {
                TotalCost: []
            }
        }
        chartPrimary.borderColor = 'rgba(0, 0, 0, 0.1)'
        setChartPrimaryLabelsVisible(true)

        const propertiesPanelSection = BUI.Component.create<BUI.PanelSection>(() => {
            // const [propertiesTable, updatePropertiesTable] = BUIC.tables.itemsData({
            //     components,
            //     modelIdMap: {},
            // });
            // propertiesTable.preserveStructureOnFilter = true;
            // propertiesTable.indentationInText = false;
            highlighter.events.select.onHighlight.add((modelIdMap) => {
                const count = Object.values(modelIdMap).reduce((sum, currentSet) => sum + currentSet.size, 0)
                updateSelectedItemsCount({ count })
                if (selectingAnalysis) return
                if (count < 6){
                    //updatePropertiesTable({ modelIdMap })
                    panelLayout.show('left')
                    onLoadAttributesTable()
                    onSetGroupingBtnColor(btn_Attributes)
                } else {
                    //updatePropertiesTable({ modelIdMap: {} })
                    dynamicPropertiesTable.data = []
                }
            });
            highlighter.events.select.onClear.add(() => {
                //updatePropertiesTable({ modelIdMap: {} })
                updateSelectedItemsCount({ count:0 })
                if (!selectingAnalysis) dynamicPropertiesTable.data = []
            });
            fragments.list.onItemDeleted.add(() => {
                //updatePropertiesTable({ modelIdMap: {} })
                updateSelectedItemsCount({ count:0 })
                dynamicPropertiesTable.data = []
            })
            const onSetGroupingBtnColor = (clickedBtn: BUI.Button) => {
                btn_Attributes.style.backgroundColor = ''
                btn_Properties.style.backgroundColor = ''
                btn_Quantities.style.backgroundColor = ''
                btn_Materials.style.backgroundColor = ''
                btn_Relations.style.backgroundColor = ''
                clickedBtn.style.backgroundColor = 'var(--background-200)'
            }
            let btn_Attributes: BUI.Button
            let btn_Properties: BUI.Button
            let btn_Quantities: BUI.Button
            let btn_Materials: BUI.Button
            let btn_Relations: BUI.Button
            return BUI.html`
                <bim-panel-section collapsed id='bim-panel-section-properties' label='Properties' icon="hugeicons:property-new">
                    ${selectedItemsCount}
                    <div style="display: flex; gap: 0.5rem; flex-wrap: wrap;">
                        <bim-button @click=${(e:Event) => {onLoadAttributesTable(); onSetGroupingBtnColor(e.target as BUI.Button)}} ${BUI.ref((el) => {btn_Attributes = el as BUI.Button})} id="groupingPropsBtn-Attributes" label="Attributes" icon="material-symbols:user-attributes-rounded" style="flex:1"></bim-button>
                        <bim-button @click=${(e:Event) => {onLoadPropertiesTable(); onSetGroupingBtnColor(e.target as BUI.Button)}} ${BUI.ref((el) => {btn_Properties = el as BUI.Button})} id="groupingPropsBtn-Properties" label="Properties" icon="ic:round-list" style="flex:1"></bim-button>
                        <bim-button @click=${(e:Event) => {onLoadQuantitiesTable(); onSetGroupingBtnColor(e.target as BUI.Button)}} ${BUI.ref((el) => {btn_Quantities = el as BUI.Button})} id="groupingPropsBtn-Quantities" label="Quantities" icon="tabler:ruler-measure" style="flex:1"></bim-button>
                        <bim-button @click=${(e:Event) => {onLoadMaterialsTable(); onSetGroupingBtnColor(e.target as BUI.Button)}} ${BUI.ref((el) => {btn_Materials = el as BUI.Button})} id="groupingPropsBtn-Materials" label="Materials" icon="game-icons:materials-science" style="flex:1"></bim-button>
                        <bim-button @click=${(e:Event) => {onLoadRelationsTable(); onSetGroupingBtnColor(e.target as BUI.Button)}} ${BUI.ref((el) => {btn_Relations = el as BUI.Button})} id="groupingPropsBtn-Relations" label="Relations" icon="flowbite:link-outline" style="flex:1"></bim-button>
                    </div>
                    <div style="display: flex; gap: 0.5rem; flex-wrap: wrap;">
                        <bim-button @click=${(e:Event) => onExpandTable(e,dynamicPropertiesTable)} tooltip-title=${dynamicPropertiesTable.expanded ? "Collapse" : "Expand"} icon=${dynamicPropertiesTable.expanded ? "si:expand-less-fill" : "si:expand-more-fill"} style="max-width:fit-content"></bim-button>
                        <bim-button @click=${async () => {
                            const guid = await fragments.modelIdMapToGuids(highlighter.selection.select)
                            if (guid.length==1){
                                await navigator.clipboard.writeText(guid[0])
                            } else {
                                await navigator.clipboard.writeText(guid.join(','))
                            }
                        }} icon='uil:copy' tooltip-text="Copy IfcGlobalIds of selected elements to clipboard" style="max-width:fit-content; z-index:100"></bim-button>
                        <bim-text-input @input=${propertiesSearch.onInput} placeholder="Search... (e.g.: value1,value2 || ColumnName1?value1,value2&ColumnName2?value3,value4)" debounce="300"></bim-text-input>
                    </div>\
                    <bim-label ${BUI.ref((el) => {loadingLabelProps = el as BUI.Label})} style="display:none; padding:20px">Loading...</bim-label>
                    ${dynamicPropertiesTable}
                </bim-panel-section>
            `
        })
        const selectElementByGuidPanelSection = BUI.Component.create<BUI.PanelSection>(() => {
            function parseCommaSeparatedString(input: string): string[] {
                // Rimuove eventuali spazi prima/dopo ogni elemento
                const trimmed = input.trim();
                // Verifica se ci sono virgole nella stringa
                if (trimmed.includes(',')) {
                    // Divide in base alla virgola ed elimina spazi extra da ogni elemento
                    return trimmed.split(',').map(item => item.trim());
                } else {
                    // Nessuna virgola: restituisce un array con la stringa intera
                    return [trimmed];
                }
            }
            const onSelectElementByGuid = async () => {
                const target = document.getElementById('search-by-guid') as BUI.TextInput
                const guids = parseCommaSeparatedString(target.value)
                if (guids.length === 0 || guids.every((guid) => guid === '')) {
                    const frMap = await getAllItems()
                    highlighter.highlightByID("select", frMap, true, true)
                    return
                }
                const frMap = await fragments.guidsToModelIdMap(guids)
                highlighter.highlightByID("select", frMap, true, true)
            }
            const onSelectElementByClass = async () => {
                const target = document.getElementById('search-by-class') as BUI.TextInput
                const ifcClasses = parseCommaSeparatedString(target.value)
                    .map((ifcClass) => ifcClass.toUpperCase())
                    .filter(Boolean)
                const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
                if (ifcClasses.length === 0 || ifcClasses.every((ifcClass) => ifcClass === '')) {
                    const frMap = await getAllItems()
                    highlighter.highlightByID("select", frMap, true, true)
                    return
                }
                finder.create('ELEMENTS_BY_CLASS', [
                    {
                        categories: ifcClasses.map((ifcClass) => new RegExp(`^${escapeRegExp(ifcClass)}$`)),
                    },
                ])
                const frMap = await finder.list.get('ELEMENTS_BY_CLASS')?.test()
                if (!frMap) return
                highlighter.highlightByID("select", frMap, true, true)
            }
            return BUI.html`
            <bim-panel-section
                collapsed label="Advanced Elements Selection"
                icon="material-symbols:highlight-mouse-cursor-rounded">
                <bim-label style="color:var(--bim-ui_bg-contrast-60)">Separate values with a comma ( , ) to select multiple elements at once</bim-label>
                <bim-label>Select by:</bim-label>
                <div style="display:flex; flex-direction:row; gap:0.5rem">
                    <bim-label style="min-width:3rem">GlobalId </bim-label>
                    <bim-text-input
                        id="search-by-guid",
                        placeholder="Type elements GlobalId...">
                    </bim-text-input>
                    <bim-button
                        label="Select",
                        @click=${onSelectElementByGuid}
                        style="max-width:fit-content">
                    </bim-button>
                </div>
                <div style="display:flex; flex-direction:row; gap:0.5rem">
                    <bim-label style="min-width:3rem">IfcClass </bim-label>
                    <bim-text-input
                        id="search-by-class",
                        placeholder="Type elements IfcClass...">
                    </bim-text-input>
                    <bim-button
                        label="Select",
                        @click=${onSelectElementByClass}
                        style="max-width:fit-content">
                    </bim-button>
                </div>
            </bim-panel-section>`;
        })

        // #region DROPDOWN MENUS
        //color scale dropdown
        const colorScaleDropdown = BUI.Component.create<BUI.Dropdown>(
            () => BUI.html`
            <bim-dropdown name="colorScale" label='Color Scale' icon='ic:outline-color-lens' style="min-width:100px">
                ${Object.entries(colorScaleLabels).map(([key, label]) => {
                    const gradient = colorScaleList[key].map(([, color]) => color).join(',')
                    return BUI.html`<bim-option label=${label} value=${key}
                        style="padding:0 10px; margin:0.25rem; color:${key === 'gnylrd' ? 'black' : 'inherit'}; background:linear-gradient(to right, ${gradient})">
                    </bim-option>`
                })}
            </bim-dropdown>`,
        )
        //sort by resources dropdown menu
        const sortbyResourceDropdown_optionOne = BUI.Component.create<BUI.Option>(
            () => BUI.html`<bim-option label='ElementName' style="padding:0 10px 0 10px" icon='qlementine-icons:rename-16'></bim-option>`
        )
        const sortbyResourceDropdown = BUI.Component.create<BUI.Dropdown>(
            () => BUI.html`<bim-dropdown name="sortbyResources" style="max-width:fit-content">
                ${sortbyResourceDropdown_optionOne}
                <bim-option id="sortbyResourceCostDropdown-cost" label='Cost' style="padding:0 10px 0 10px" icon='solar:dollar-linear'></bim-option>
                <bim-option id="sortbyResourceCostDropdown-normalizedCost" label='NormalizedCost' style="padding:0 10px 0 10px" icon='stash:hand-holding-dollar-light'></bim-option>
            </bim-dropdown>`,
        )
        //sort by total cost dropdown menu
        const sortbyTotalCostDropdown_optionOne = BUI.Component.create<BUI.Option>(
            () => BUI.html`<bim-option label='ElementName' style="padding:0 10px 0 10px" icon='qlementine-icons:rename-16'></bim-option>`
        )
        const sortbyTotalCostDropdownWithNormalization_optionOne = BUI.Component.create<BUI.Option>(
            () => BUI.html`<bim-option label='ElementName' style="padding:0 10px 0 10px" icon='qlementine-icons:rename-16'></bim-option>`
        )
        const sortbyTotalCostDropdown = BUI.Component.create<BUI.Dropdown>(
            () => BUI.html`
            <bim-dropdown name="sortbyTotalCost" style="max-width:fit-content">
                ${sortbyTotalCostDropdown_optionOne}
                <bim-option id="sortbyTotalCostDropdown-cost" label='Cost' style="padding:0 10px 0 10px" icon='solar:dollar-linear'></bim-option>
            </bim-dropdown>`,
        )
        const sortbyTotalCostDropdown_withNormalization = BUI.Component.create<BUI.Dropdown>(
            () => BUI.html`
            <bim-dropdown name="sortbyTotalCost" style="max-width:fit-content">
                ${sortbyTotalCostDropdownWithNormalization_optionOne}
                <bim-option id="sortbyTotalCostDropdown-cost-normalized" label='Cost' style="padding:0 10px 0 10px" icon='solar:dollar-linear'></bim-option>
                <bim-option id="sortbyTotalCostDropdown-normalizedCost" label='NormalizedCost' style="padding:0 10px 0 10px" icon='stash:hand-holding-dollar-light'></bim-option>
            </bim-dropdown>`,
        )
        let currentSortbyTotalCostDropdown = sortbyTotalCostDropdown
        const setSortbyTotalCostDropdownGroupLabel = (label: string) => {
            sortbyTotalCostDropdown_optionOne.label = label
            sortbyTotalCostDropdownWithNormalization_optionOne.label = label
        }
        const setSortbyTotalCostNormalizedOption = (visible: boolean) => {
            const nextDropdown = visible ? sortbyTotalCostDropdown_withNormalization : sortbyTotalCostDropdown
            if (currentSortbyTotalCostDropdown !== nextDropdown) {
                currentSortbyTotalCostDropdown.replaceWith(nextDropdown)
                currentSortbyTotalCostDropdown = nextDropdown
            }
            currentSortbyTotalCostDropdown.value = []
        }
        const visibleColumnsDropdown_classicGroups = BUI.Component.create<BUI.Dropdown>(
            () => BUI.html`
            <bim-dropdown name="visibleColumnsDropdown_classicGroups" style="max-width:fit-content" multiple>
                <bim-option checked id="visibleColumnsDropdown_classicGroups-CostItemName" label='CostItemName' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsDropdown_classicGroups-CostItemDescription" label='CostItemDescription' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsDropdown_classicGroups-Cost" label='Cost' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsDropdown_classicGroups-Quantity" label='Quantity' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsDropdown_classicGroups-CostItemUnitCost" label='CostItemUnitCost' style="padding:0 10px 0 10px"></bim-option>
            </bim-dropdown>`
        )
        const visibleColumnsDropdown_classicGroups_withNormalization = BUI.Component.create<BUI.Dropdown>(
            () => BUI.html`
            <bim-dropdown name="visibleColumnsDropdown_classicGroups" style="max-width:fit-content" multiple>
                <bim-option checked id="visibleColumnsDropdown_classicGroups-CostItemName" label='CostItemName' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsDropdown_classicGroups-CostItemDescription" label='CostItemDescription' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsDropdown_classicGroups-Cost" label='Cost' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsDropdown_classicGroups-Quantity" label='Quantity' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsDropdown_classicGroups-CostItemUnitCost" label='CostItemUnitCost' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsDropdown_classicGroups-NormalizedCost" label='NormalizedCost' style="padding:0 10px 0 10px"></bim-option>
            </bim-dropdown>`
        )
        const visibleColumnsDropdown_CostItemGroup = BUI.Component.create<BUI.Dropdown>(
            () => BUI.html`
            <bim-dropdown name="visibleColumnsDropdown_CostItemGroup" style="max-width:fit-content" multiple>
                <bim-option checked id="visibleColumnsDropdown_CostItemGroup-ElementName" label='ElementName' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsDropdown_CostItemGroup-ElementIfcClass" label='ElementIfcClass' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsDropdown_CostItemGroup-Cost" label='Cost' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsDropdown_CostItemGroup-Quantity" label='Quantity' style="padding:0 10px 0 10px"></bim-option>
            </bim-dropdown>`
        )
        const visibleColumnsDropdown_CostItemGroup_withNormalization = BUI.Component.create<BUI.Dropdown>(
            () => BUI.html`
            <bim-dropdown name="visibleColumnsDropdown_CostItemGroup" style="max-width:fit-content" multiple>
                <bim-option checked id="visibleColumnsDropdown_CostItemGroup-ElementName" label='ElementName' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsDropdown_CostItemGroup-ElementIfcClass" label='ElementIfcClass' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsDropdown_CostItemGroup-Cost" label='Cost' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsDropdown_CostItemGroup-Quantity" label='Quantity' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsDropdown_CostItemGroup-NormalizedCost" label='NormalizedCost' style="padding:0 10px 0 10px"></bim-option>
            </bim-dropdown>`
        )
        let currentVisibleColumnsDropdown = visibleColumnsDropdown_classicGroups
        const setVisibleColumnsDropdown = (nextDropdown: BUI.Dropdown) => {
            if (currentVisibleColumnsDropdown === nextDropdown) return
            currentVisibleColumnsDropdown.replaceWith(nextDropdown)
            currentVisibleColumnsDropdown = nextDropdown
        }
        const visibleColumnsResourceDropdown_classicGroups = BUI.Component.create<BUI.Dropdown>(
            () => BUI.html`
            <bim-dropdown name="visibleColumnsResourceDropdown_classicGroups" style="max-width:fit-content" multiple>
                <bim-option checked id="visibleColumnsResourceDropdown_classicGroups-ResourceName" label='ResourceName' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsResourceDropdown_classicGroups-ResourceDescription" label='ResourceDescription' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsResourceDropdown_classicGroups-ResourceCost" label='ResourceCost' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsResourceDropdown_classicGroups-ResourceUnitCost" label='ResourceUnitCost' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsResourceDropdown_classicGroups-ElementQuantity" label='ElementQuantity' style="padding:0 10px 0 10px"></bim-option>
            </bim-dropdown>`
        )
        const visibleColumnsResourceDropdown_classicGroups_withNormalization = BUI.Component.create<BUI.Dropdown>(
            () => BUI.html`
            <bim-dropdown name="visibleColumnsResourceDropdown_classicGroups" style="max-width:fit-content" multiple>
                <bim-option checked id="visibleColumnsResourceDropdown_classicGroups-ResourceName-normalized" label='ResourceName' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsResourceDropdown_classicGroups-ResourceDescription-normalized" label='ResourceDescription' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsResourceDropdown_classicGroups-ResourceCost-normalized" label='ResourceCost' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsResourceDropdown_classicGroups-ResourceUnitCost-normalized" label='ResourceUnitCost' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsResourceDropdown_classicGroups-ElementQuantity-normalized" label='ElementQuantity' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsResourceDropdown_classicGroups-NormalizedCost" label='NormalizedCost' style="padding:0 10px 0 10px"></bim-option>
            </bim-dropdown>`
        )
        const visibleColumnsResourceDropdown_ResourceGroup = BUI.Component.create<BUI.Dropdown>(
            () => BUI.html`
            <bim-dropdown name="visibleColumnsResourceDropdown_ResourceGroup" style="max-width:fit-content" multiple>
                <bim-option checked id="visibleColumnsResourceDropdown_ResourceGroup-ResourceName" label='ResourceName' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsResourceDropdown_ResourceGroup-ElementIfcClass" label='ElementIfcClass' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsResourceDropdown_ResourceGroup-ResourceCost" label='ResourceCost' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsResourceDropdown_ResourceGroup-ElementQuantity" label='ElementQuantity' style="padding:0 10px 0 10px"></bim-option>
            </bim-dropdown>`
        )
        const visibleColumnsResourceDropdown_ResourceGroup_withNormalization = BUI.Component.create<BUI.Dropdown>(
            () => BUI.html`
            <bim-dropdown name="visibleColumnsResourceDropdown_ResourceGroup" style="max-width:fit-content" multiple>
                <bim-option checked id="visibleColumnsResourceDropdown_ResourceGroup-ResourceName-normalized" label='ResourceName' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsResourceDropdown_ResourceGroup-ElementIfcClass-normalized" label='ElementIfcClass' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsResourceDropdown_ResourceGroup-ResourceCost-normalized" label='ResourceCost' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsResourceDropdown_ResourceGroup-ElementQuantity-normalized" label='ElementQuantity' style="padding:0 10px 0 10px"></bim-option>
                <bim-option checked id="visibleColumnsResourceDropdown_ResourceGroup-NormalizedCost" label='NormalizedCost' style="padding:0 10px 0 10px"></bim-option>
            </bim-dropdown>`
        )
        let currentVisibleColumnsResourceDropdown = visibleColumnsResourceDropdown_classicGroups
        const setVisibleColumnsResourceDropdown = (nextDropdown: BUI.Dropdown) => {
            if (currentVisibleColumnsResourceDropdown === nextDropdown) return
            currentVisibleColumnsResourceDropdown.replaceWith(nextDropdown)
            currentVisibleColumnsResourceDropdown = nextDropdown
        }
        //resources dropdown menu
        const resources: string[] = [IfcFileLabel_TotalCost, IfcFileLabel_PriceAnalysis_Labor, IfcFileLabel_PriceAnalysis_Equipment, IfcFileLabel_PriceAnalysis_Material]
        resources.sort() //sort resources
        const resourcesIcon: {[key:string]:string} = {
            [IfcFileLabel_TotalCost]: 'ic:round-monetization-on',
            [IfcFileLabel_PriceAnalysis_Labor]: 'hugeicons:labor',
            [IfcFileLabel_PriceAnalysis_Equipment]: 'fa-solid:tools',
            [IfcFileLabel_PriceAnalysis_Material]: 'game-icons:brick-pile',
        }
        const resourcesDropdown = BUI.Component.create<BUI.Dropdown>(
            () => BUI.html`<bim-dropdown name="resources" label='Resource' icon='clarity:resource-pool-outline-alerted'>
                ${resources.map(
                    (x) => BUI.html`<bim-option label=${x} style="padding:0 10px 0 10px" icon=${resourcesIcon[x]}></bim-option>`
                )}
            </bim-dropdown>`,
        );
        //categories dropdown menu
        //capire come aggiungere tutte le categorie
        //const categories = await model.getCategories();
        interface categoriesUI {
            listCategories: string[]
        }
        const [categoriesDropdown, updateCategoriesDropdown, categoriesState] = BUI.Component.create<BUI.Dropdown, categoriesUI>((state: categoriesUI) => {
            const { listCategories } = state
            return BUI.html`<bim-dropdown name="categories" multiple style="max-width:fit-content">
                ${listCategories.map((x) => {
                    if (x == 'ALL IFC CLASSES') {
                        return BUI.html`<bim-option label=${x} style="padding:0 10px 0 10px; border-bottom: 1px solid dimgray; border-radius: 0px"></bim-option>`
                    } else {
                        return BUI.html`<bim-option label=${x} style="padding:0 10px 0 10px"></bim-option>`
                    }
                }
                )}
            </bim-dropdown>`},
            { listCategories: importedCategories}
        )
        categoriesDropdown.searchBox = true
        let allClassesChecked = false
        categoriesDropdown.addEventListener('change', () => {
            const selected = categoriesDropdown.value
            const wasAll = allClassesChecked
            allClassesChecked = selected.length === categoriesState.getCurrentState().listCategories.length
            if (!wasAll || allClassesChecked || !categoriesDropdown.visible || !selected.includes('ALL IFC CLASSES')) return
            // After deselecting a single class, the ALL shortcut must no longer override the remaining checks.
            queueMicrotask(() => {
                categoriesDropdown.value = selected.filter(name => name !== 'ALL IFC CLASSES')
            })
        })
        // BUI moves this same menu into its dialog on each open. Keep the built-in search intact.
        void categoriesDropdown.updateComplete.then(() => {
            const search = categoriesDropdown.shadowRoot?.querySelector<BUI.TextInput>('bim-context-menu bim-text-input')
            if (!search || lifecycle.aborted) return
            const selectionButton = (select: boolean) => {
                const title = select ? 'Select all IFC classes' : 'Deselect all IFC classes'
                const apply = () => {
                    categoriesDropdown.value = select ? categoriesState.getCurrentState().listCategories : []
                    search.focus()
                }
                return BUI.html`
                    <bim-button icon=${select ? 'cost:select' : 'cost:deselect'} tooltip-title=${title}
                        aria-label=${title} role="button" tabindex="0" style="flex:none"
                        @click=${apply}
                        @keydown=${(event: KeyboardEvent) => {
                            if (event.key !== 'Enter' && event.key !== ' ') return
                            event.preventDefault()
                            apply()
                        }}></bim-button>`
            }
            const row = BUI.Component.create<HTMLDivElement>(() => BUI.html`
                <div style="display:flex; align-items:center; gap:0.5rem; margin-bottom:0.25rem">
                    ${selectionButton(true)}
                    ${selectionButton(false)}
                </div>`)
            search.before(row)
            row.prepend(search)
        })
        //normalization dropdown menu
        const normalizationPSetName = BUI.Component.create<BUI.TextInput>(() => {
            return BUI.html`<bim-text-input placeholder='Pset Name'></bim-text-input>`})
        const normalizationPropertyName = BUI.Component.create<BUI.TextInput>(() => {
            return BUI.html`<bim-text-input placeholder='Property Name'></bim-text-input>`})
        const normalizationAttributeName = BUI.Component.create<BUI.TextInput>(() => {
            return BUI.html`<bim-text-input placeholder='Attribute Name'></bim-text-input>`})
        const normalizationNumber = BUI.Component.create<BUI.TextInput>(() => {
            return BUI.html`<bim-text-input placeholder='e.g.: 123.456'></bim-text-input>`})
        const normalizationPropertyChoiceButton = BUI.Component.create<BUI.Button>(() => {
            return BUI.html`
                <bim-button
                    label='Instance'
                    tooltip-text='Choose an instance property, type property or quantity for NP1.'
                >
                </bim-button>
            `
        })

        const normalizationDropdown = BUI.Component.create<BUI.Dropdown>(
            () => BUI.html`
            <bim-dropdown name="normalizationOptions" label='Parameter one (NP1)' icon='ph:number-circle-one' style="min-width:fit-content; margin-left:1rem">
                <bim-option label='None' icon='mdi:denied' style="padding:0 10px 0 10px"></bim-option>
                <bim-option label='Number' icon='cuida:number-outline' style="padding:0 10px 0 10px"></bim-option>
                <bim-option label='Volume' icon='proicons:cube' style="padding:0 10px 0 10px"></bim-option>
                <bim-option label='Attribute' icon='material-symbols:user-attributes-rounded' style="padding:0 10px 0 10px"></bim-option>
                <bim-option label='Property' icon='ic:round-list' style="padding:0 10px 0 10px"></bim-option>
            </bim-dropdown>`,
        )
        //normalization "thenBy" dropdown menu
        const normalizationThenByPSetName = BUI.Component.create<BUI.TextInput>(() => {
            return BUI.html`<bim-text-input placeholder='Pset Name'></bim-text-input>`})
        const normalizationThenByPropertyName = BUI.Component.create<BUI.TextInput>(() => {
            return BUI.html`<bim-text-input placeholder='Property Name'></bim-text-input>`})
        const normalizationThenByAttributeName = BUI.Component.create<BUI.TextInput>(() => {
            return BUI.html`<bim-text-input placeholder='Attribute Name'></bim-text-input>`})
        const normalizationThenByNumber = BUI.Component.create<BUI.TextInput>(() => {
            return BUI.html`<bim-text-input placeholder='e.g.: 123.456'></bim-text-input>`})
        const normalizationThenByPropertyChoiceButton = BUI.Component.create<BUI.Button>(() => {
            return BUI.html`
                <bim-button
                    label='Instance'
                    tooltip-text='Choose an instance property, type property or quantity for NP2.'
                >
                </bim-button>
            `
        })
        const normalizationThenByDropdown = BUI.Component.create<BUI.Dropdown>(
            () => BUI.html`
            <bim-dropdown name="normalizationThenByOptions" label='Parameter two (NP2)' icon='ph:number-circle-two' style="min-width:fit-content; margin-left:1rem">
                <bim-option label='None' icon='mdi:denied' style="padding:0 10px 0 10px"></bim-option>
                <bim-option label='Number' icon='cuida:number-outline' style="padding:0 10px 0 10px"></bim-option>
                <bim-option label='Volume' icon='proicons:cube' style="padding:0 10px 0 10px"></bim-option>
                <bim-option label='Attribute' icon='material-symbols:user-attributes-rounded' style="padding:0 10px 0 10px"></bim-option>
                <bim-option label='Property' icon='ic:round-list' style="padding:0 10px 0 10px"></bim-option>
            </bim-dropdown>`,
        )

        const normalizationFormulaLabel = BUI.Component.create<BUI.Label>(() => {
            return BUI.html`<bim-label icon='fluent:math-formula-16-filled' style="min-width:fit-content; margin-left:1rem">Formula:</bim-label>`
        })
        const normalizationFormulaCostLabel = BUI.Component.create<BUI.Button>(() => {
            return BUI.html`<bim-button disabled label='Cost' style="max-width: fit-content"></bim-button>`
        })
        const normalizationFormula_OperatorOne = BUI.Component.create<BUI.Button>(() => {
            return BUI.html`
                <bim-button 
                icon='mdi:divide' 
                style='max-width: fit-content'
                @click=${(e:Event) => {
                    const btn = e.target as BUI.Button;
                    btn.icon = btn.icon=='mdi:divide'?'mdi:multiply':'mdi:divide';
                }}
                >
                </bim-button>
            `
        })
        const normalizationFormula_OperatorTwo = BUI.Component.create<BUI.Button>(() => {
            return BUI.html`
                <bim-button 
                icon='mdi:divide' 
                style='max-width: fit-content'
                @click=${(e:Event) => {
                    const btn = e.target as BUI.Button;
                    btn.icon = btn.icon=='mdi:divide'?'mdi:multiply':'mdi:divide';
                }}
                >
                </bim-button>
            `
        })
        const normalizationFormula_ParameterOne = BUI.Component.create<BUI.Button>(() => {
            return BUI.html`
                <bim-button 
                label='NP1'
                style='max-width: fit-content'
                @click=${(e:Event) => {
                    const btn = e.target as BUI.Button;
                    btn.label = btn.label=='NP1'?'NP2':'NP1';
                }}
                >
                </bim-button>
            `
        })
        const normalizationFormula_ParameterTwo = BUI.Component.create<BUI.Button>(() => {
            return BUI.html`
                <bim-button 
                label='NP2'
                style='max-width: fit-content'
                @click=${(e:Event) => {
                    const btn = e.target as BUI.Button;
                    btn.label = btn.label=='NP2'?'NP1':'NP2';
                }}
                >
                </bim-button>
            `
        })
        const normalizationDiv = BUI.Component.create<HTMLDivElement>(() => {
            return BUI.html`
                <div class="cost-analysis-controls" inert>
                    <div>
                        <div class="normalization-row">
                            ${normalizationDropdown}
                            ${normalizationPropertyChoiceButton}
                            ${normalizationPSetName}
                            ${normalizationPropertyName}
                            ${normalizationAttributeName}
                            ${normalizationNumber}
                        </div>
                        <div class="normalization-row">
                            ${normalizationThenByDropdown}
                            ${normalizationThenByPropertyChoiceButton}
                            ${normalizationThenByPSetName}
                            ${normalizationThenByPropertyName}
                            ${normalizationThenByAttributeName}
                            ${normalizationThenByNumber}
                        </div>
                        <div style="display:flex; gap: 0.5rem; align-items:center; justify-content:space-between">
                            <div style="display:flex; gap: 0.5rem; align-items:center">
                                ${normalizationFormulaLabel}
                            </div>
                            <div style="display:flex; gap: 0.5rem; align-items:center">
                                ${normalizationFormulaCostLabel}
                                ${normalizationFormula_OperatorOne}
                                ${normalizationFormula_ParameterOne}
                                ${normalizationFormula_OperatorTwo}
                                ${normalizationFormula_ParameterTwo}
                            </div>
                        </div>
                    </div>
                </div>`
        })
        const normalizationParametersCheckbox = BUI.Component.create<BUI.Checkbox>(() => {
            return BUI.html`
                <bim-checkbox
                    label='Normalization'
                    icon='gravity-ui:chart-area-stacked-normalized'
                    @change=${({ target }: { target: BUI.Checkbox }) => {
                        normalizationDiv.inert = !target.checked
                    }}>
                </bim-checkbox>`
            }
        )

        const bindNormalizationInputs = (
            dropdown: BUI.Dropdown, set: BUI.TextInput, property: BUI.TextInput, choice: BUI.Button,
            attribute: BUI.TextInput, number: BUI.TextInput,
        ) => {
            const syncFields = () => {
                const kind = dropdown.value[0]
                const quantity = choice.label === 'Quantity'
                property.placeholder = quantity ? 'Quantity Name' : 'Property Name'
                choice.inert = property.inert = kind !== 'Property'
                set.inert = kind !== 'Property' || quantity
                attribute.inert = kind !== 'Attribute'
                number.inert = kind !== 'Number'
            }
            choice.addEventListener('click', () => {
                choice.label = choice.label === 'Instance' ? 'Type' : choice.label === 'Type' ? 'Quantity' : 'Instance'
                syncFields()
            })
            dropdown.addEventListener('change', syncFields)
            syncFields()
            return syncFields
        }
        const syncNormalizationFields = [
            bindNormalizationInputs(
                normalizationDropdown, normalizationPSetName, normalizationPropertyName,
                normalizationPropertyChoiceButton, normalizationAttributeName, normalizationNumber,
            ),
            bindNormalizationInputs(
                normalizationThenByDropdown, normalizationThenByPSetName, normalizationThenByPropertyName,
                normalizationThenByPropertyChoiceButton, normalizationThenByAttributeName, normalizationThenByNumber,
            ),
        ]

        const rangeInputMin = BUI.Component.create<BUI.NumberInput>(() => {
            return BUI.html`
                <bim-number-input slider min='0' max='0.99' value='0' sensitivity='0.3' step='0.01' style='min-width:5rem; max-width:8.12rem;margin-left:0.75rem'/>
            `
        })
        rangeInputMin.addEventListener('change', () => {
            const minValue = rangeInputMin.value
            if (rangeInputMax.value < minValue) {
                rangeInputMax.value = minValue + 0.01
            }
        });
        const rangeInputMax = BUI.Component.create<BUI.NumberInput>(() => {
            return BUI.html`
                <bim-number-input slider min='0.01' max='1' value='1' sensitivity='0.3' step='0.01' style='min-width:5rem; max-width:8.12rem;margin-left:0.75rem'/>
            `
        })
        rangeInputMax.addEventListener('change', () => {
            const maxValue = rangeInputMax.value
            if (rangeInputMin.value > maxValue) {
                rangeInputMin.value = maxValue - 0.01
            }
        });
        const rangeInterval = BUI.Component.create<BUI.Button>(() => {
            return BUI.html`
                <bim-button 
                    @click=${(e:Event) => {
                        (e.target as BUI.Button).label = (e.target as BUI.Button).label=='Inside'?'Outside':'Inside';
                        (e.target as BUI.Button).icon = (e.target as BUI.Button).label=='Inside'?'iconoir:arrow-separate':'iconoir:arrow-union'
                    }} 
                    label='Inside'
                    tooltip-text='Click to filter elements inside or outside the chosen range'
                    icon='iconoir:arrow-separate'
                >
                </bim-button>
            `
        })
        const includeExcludeIfcClasses = BUI.Component.create<BUI.Button>(() => {
            return BUI.html`
                <bim-button 
                    @click=${(e:Event) => {
                        (e.target as BUI.Button).label = (e.target as BUI.Button).label=='Include'?'Exclude':'Include';
                        (e.target as BUI.Button).icon = (e.target as BUI.Button).label=='Include'?'uil:check':'charm:cross'
                    }}
                    label='Include'
                    tooltip-text='Click to include or exclude the selected IFC classes from the analysis'
                    style='max-width:fit-content'
                    icon='uil:check'
                >
                </bim-button>
            `
        })
        const limitToSelection = BUI.Component.create<BUI.Checkbox>(() => {
            return BUI.html`
                <bim-checkbox
                    label='Limit to selected elements'
                    tooltip-text='Click to limit the filter to the currently selected elements'
                    icon='hugeicons:cursor-circle-selection-01'
                    @change=${({ target }: { target: BUI.Checkbox }) => {
                        ifcClassesDiv.inert = target.checked
                    }}
                >
                </bim-checkbox>
            `
        })
        const removeNullValues = BUI.Component.create<BUI.Checkbox>(() => {
            return BUI.html`
                <bim-checkbox
                    checked
                    label='Remove null values'
                    tooltip-text='Click to remove null values from the analysis'
                    icon='carbon:null-sign'
                >
                </bim-checkbox>
            `
        })
        const limitToCostItemName = BUI.Component.create<BUI.TextInput>(() => {
            return BUI.html`
                <bim-text-input
                    label='Limit to cost items (by Name attribute)'
                    tooltip-text='Type cost item names to limit the analysis to items with these cost items'
                    icon='fluent:rename-a-20-regular'
                    placeholder='Use comma to separate'
                >
                </bim-text-input>
            `
        })
        const costItemFilter = BUI.Component.create<HTMLDivElement>(() => BUI.html`
            <div class="cost-analysis-controls cost-item-filter">
                <div><div>${limitToCostItemName}</div></div>
            </div>
        `)
        resourcesDropdown.addEventListener('change', () => {
            const resource = resourcesDropdown.value[0] ?? IfcFileLabel_TotalCost
            const total = resource === IfcFileLabel_TotalCost
            costItemFilter.inert = !total
            if (!total) limitToCostItemName.value = ''
            normalizationFormulaCostLabel.label = total ? resource : resource + ' COST'
        })
        const ifcClassesDiv = BUI.Component.create<HTMLDivElement>(() => {
            return BUI.html`
                <div class="cost-analysis-controls">
                    <div>
                        <div style="display:flex; justify-content:space-between">
                            <bim-label icon='material-symbols:category-rounded'>IFC Classes</bim-label>
                            <div style="display:flex; gap: 0.5rem; align-items:center">
                                ${includeExcludeIfcClasses}
                                ${categoriesDropdown}
                            </div>
                        </div>
                    </div>
                </div>
            `
        })
        const setRangeMode = (mode: CostSettings['range']['mode']) => {
            const cost = mode === 'Cost'
            rangeCost.label = mode
            rangeCost.icon = cost ? 'mynaui:dollar-square' : 'ant-design:field-binary-outlined'
            rangeInputMax.max = cost ? 1000000 : 1
            rangeInputMin.max = cost ? 999999 : 0.99
            rangeInputMax.min = cost ? 1 : 0.01
            for (const input of [rangeInputMin, rangeInputMax]) {
                input.step = cost ? 10 : 0.01
                input.suffix = cost ? '$' : ''
                input.sensitivity = cost ? 100 : 0.3
            }
            rangeInputMax.value = rangeInputMax.max
        }
        const rangeCost = BUI.Component.create<BUI.Button>(() => {
            return BUI.html`
                <bim-button
                    @click=${() => setRangeMode(rangeCost.label === 'Relative' ? 'Cost' : 'Relative')}
                    label='Relative'
                    tooltip-text='Switch between Relative (0 = minimum, 1 = maximum) and Cost (actual amounts).'
                    icon='ant-design:field-binary-outlined'
                >
                </bim-button>
            `
        })

        const readCostSettings = (): CostSettings => ({
            resource: resourcesDropdown.value[0] ?? IfcFileLabel_TotalCost,
            palette: colorScaleDropdown.value[0] ?? 'gnylrd',
            classes: [...categoriesDropdown.value],
            exclude: includeExcludeIfcClasses.label === 'Exclude',
            names: limitToCostItemName.value ?? '',
            normalize: normalizationParametersCheckbox.checked,
            parameters: [
                readNormalizationParameter(normalizationDropdown.value[0] ?? 'None'),
                readNormalizationParameter(normalizationThenByDropdown.value[0] ?? 'None', true),
            ],
            slots: [normalizationFormula_ParameterOne.label === 'NP2' ? 1 : 0, normalizationFormula_ParameterTwo.label === 'NP2' ? 1 : 0],
            operators: [
                normalizationFormula_OperatorOne.icon === 'mdi:divide' ? 'Divide' : 'Multiply',
                normalizationFormula_OperatorTwo.icon === 'mdi:divide' ? 'Divide' : 'Multiply',
            ],
            removeNulls: removeNullValues.checked,
            range: {
                min: rangeInputMin.value, max: rangeInputMax.value,
                interval: rangeInterval.label === 'Outside' ? 'Outside' : 'Inside',
                mode: rangeCost.label === 'Cost' ? 'Cost' : 'Relative',
            },
        })

        const applyCostSettings = (settings: CostSettings, limited: boolean) => {
            const { parameters, operators, slots, range, exclude } = settings
            resourcesDropdown.value = [settings.resource]
            colorScaleDropdown.value = [settings.palette]
            categoriesDropdown.value = settings.classes
            includeExcludeIfcClasses.label = exclude ? 'Exclude' : 'Include'
            includeExcludeIfcClasses.icon = exclude ? 'charm:cross' : 'uil:check'
            limitToSelection.checked = ifcClassesDiv.inert = limited
            limitToCostItemName.value = settings.names
            removeNullValues.checked = settings.removeNulls
            normalizationParametersCheckbox.checked = settings.normalize
            normalizationDiv.inert = !settings.normalize
            parameters.forEach((parameter, index) => {
                const dropdown = index ? normalizationThenByDropdown : normalizationDropdown
                const number = index ? normalizationThenByNumber : normalizationNumber
                const attribute = index ? normalizationThenByAttributeName : normalizationAttributeName
                const property = index ? normalizationThenByPropertyName : normalizationPropertyName
                const set = index ? normalizationThenByPSetName : normalizationPSetName
                const choice = index ? normalizationThenByPropertyChoiceButton : normalizationPropertyChoiceButton
                dropdown.value = [parameter.kind]
                number.value = parameter.kind === 'Number' ? String(parameter.value ?? '') : ''
                attribute.value = parameter.kind === 'Attribute' ? parameter.name : ''
                property.value = parameter.kind === 'Property' ? parameter.name : ''
                set.value = parameter.kind === 'Property' ? parameter.setName : ''
                choice.label = parameter.kind === 'Property' ? parameter.source : 'Instance'
                syncNormalizationFields[index]()
                const button = index ? normalizationFormula_ParameterTwo : normalizationFormula_ParameterOne
                const operator = index ? normalizationFormula_OperatorTwo : normalizationFormula_OperatorOne
                button.label = slots[index] ? 'NP2' : 'NP1'
                operator.icon = operators[index] === 'Divide' ? 'mdi:divide' : 'mdi:multiply'
            })
            setRangeMode(range.mode)
            rangeInputMin.value = range.min
            rangeInputMax.value = range.max
            rangeInterval.label = range.interval
            rangeInterval.icon = range.interval === 'Inside' ? 'iconoir:arrow-separate' : 'iconoir:arrow-union'
        }

        const colorResourcesPanelSection = BUI.Component.create<BUI.PanelSection>(() => {
            return BUI.html`
                <bim-panel-section
                    label = "Cost Analysis"
                    icon = "ic:round-format-color-fill">
                    ${colorScaleDropdown}
                    ${resourcesDropdown}
                    ${limitToSelection}
                    <div class="cost-analysis-control-group">
                        ${costItemFilter}
                        ${ifcClassesDiv}
                    </div>
                    <div class="cost-analysis-control-group">
                        ${normalizationParametersCheckbox}
                        ${normalizationDiv}
                    </div>
                    <div style="display:flex; flex-direction:row; gap: 1rem; align-items:center; justify-content:space-between">
                        <div style="display:flex; gap: 0.5rem; align-items:center">
                            <bim-label icon='mdi:slider'>Range</bim-label>
                            <bim-button tooltip-text="Info: this range filters the items resulting from the above choices" icon='material-symbols-light:info-outline-rounded' style="max-width:fit-content; height:fit-content; z-index:100; background:none; background-color:transparent !important"></bim-button>
                        </div>
                        <div style="display:flex; gap: 1rem; align-items:center">
                            <div style="display:flex; flex-direction:row; gap:0.5rem; flex-grow:1; align-items:center">
                                ${rangeInterval}
                                ${rangeCost}
                            </div>
                            <div style="display:flex; flex-direction:column; gap:0.5rem; flex-grow:1">
                                <div style="display: flex; justify-content:end">
                                    <bim-label icon='material-symbols:line-start-circle-outline-rounded'>Min</bim-label>
                                    ${rangeInputMin}
                                </div>
                                <div style="display: flex; justify-content:end">
                                    <bim-label icon='material-symbols:line-end-circle-outline-rounded'>Max</bim-label>
                                    ${rangeInputMax}
                                </div>
                            </div>
                        </div>
                    </div>
                    ${removeNullValues}
                    <div style="display:flex; gap: 0.5rem; align-items:center; justify-content:space-between; border-top:1px solid var(--bim-ui_bg-contrast-20); margin-top:0rem; padding-top:0.5rem; padding-left:0.5rem; padding-right:0.5rem">
                        ${countLabel}
                        <div style="display: flex; gap: 0.5rem;">
                            <bim-button icon='ri:brush-ai-fill' label='COLOR' style="height: 2rem;" @click=${onColorByCost}></bim-button>
                            <bim-button icon='material-symbols:check-circle' label='SELECT' style="height: 2rem;" @click=${onColorByCost}></bim-button>
                        </div>
                    </div>
                </bim-panel-section>
            `
        })
        // #endregion

        //append components in panels
        const initiallyCollapsed = [modelsListPanelSection, selectElementByGuidPanelSection, spatialTreePanelSection, propertiesPanelSection]
        for (const section of initiallyCollapsed) {
            panelLeft.appendChild(section)
            // BUI normally removes flex after a collapse click. Initial collapse has no click.
            void section.updateComplete.then(() => {
                if (section.collapsed) section.shadowRoot?.querySelector<HTMLElement>('.components')?.style.removeProperty('flex')
            })
        }
        panelLeft.appendChild(colorResourcesPanelSection)
        const historyPanel = createCostHistoryPanel(history, entry => runAnalysis(false, entry), resources, importedCategories, lifecycle)
        panelLeft.appendChild(historyPanel.panel)

        //advanced costs functions and components
        const onOpenElementXCostPanel = async ({
            selection: selectedIds = highlighter.selection.select ?? {},
            normalization = false,
            colors: modelTo_localIdToColor_map,
            liveCostData = false,
            preparedRows,
        }: {
            selection?: OBC.ModelIdMap
            normalization?: boolean
            colors?: ColorsByModel
            liveCostData?: boolean
            preparedRows?: NormalizedElementCostRow[]
        } = {}) => {
            //clean panel
            if (!liveCostData) {
                if (!preparedRows) {
                    onClearPanel(panelDown, 'Element X Costs Panel')
                    panelDown.appendChild(loadingLabel)
                }
    
                currentVisibleColumnsDropdown = normalization ? visibleColumnsDropdown_classicGroups_withNormalization : visibleColumnsDropdown_classicGroups
                setSortbyTotalCostNormalizedOption(normalization)
                currentSortbyTotalCostDropdown.value = []
            }

            const signal = costPanel.signal
            const selection = Object.entries(selectedIds).filter(([, ids]) => ids.size)
            const startTime_6 = performance.now()
            let renderedPalette = colorScaleDropdown.value[0] ?? 'gnylrd'
            type TotalChartGroup = 'Element' | 'IfcClass' | 'ElementObjectType' | 'Cost item' | 'Cost range'
            const elementChart: TotalChartGroup = modelTo_localIdToColor_map ? 'Cost range' : 'Element'
            let activeChart: TotalChartGroup = elementChart
            type DynamicCostTableData = Omit<ElementCostRow, 'Cost' | 'CostItemId' | 'ComponentsCostValues' | 'Quantity' | 'CostItemUnitCost'> & {
                Cost: number | 'nd'
                RowKey: number
                CostRange: string
                NormalizedCost: number | 'nd'
                Quantity: number | 'nd'
                CostItemUnitCost: number | 'nd'
            }
            const dynamicCostTable = document.createElement('bim-table') as BUI.Table<DynamicCostTableData>
            dynamicCostTable.id = 'dynamicCostTable'
            dynamicCostTable.preserveStructureOnFilter = true
            dynamicCostTable.style.borderRadius = "var(--bim-text-input--bdrs, var(--bim-ui_size-4xs))"

            let records: NormalizedElementCostRow[]
            try {
                const report = (message: string) => console.warn(message)
                records = preparedRows ?? (await readElementCostRows(
                    fragments, selectedIds, [], createCostReader(fragments, report), IfcFileLabel_UnitCost,
                    !liveCostData, liveCostData ? lifecycle : signal, report,
                )).map(row => ({ ...row, NormalizedCost: null }))
            } catch (error) {
                if (lifecycle.aborted || (!liveCostData && signal.aborted)) return
                if (!liveCostData) loadingLabel.remove()
                console.error('Could not read the selected element costs', error)
                addOverlay(BUI.html`Could not read the selected element costs.`, 'warning')
                return
            }
            if ((!liveCostData && signal.aborted) || lifecycle.aborted) return

            const liveCostsByModel = new Map<string, Map<number, ElementCostRow[]>>()
            const rows: { data: DynamicCostTableData }[] = []
            const priceComponentsByRow = new Map<number, FRAGS.ItemData[]>()
            for (const row of records) {
                if (!selectedIds[row.Model]?.has(row.ItemId)) continue
                if (liveCostData) {
                    let modelCosts = liveCostsByModel.get(row.Model)
                    if (!modelCosts) {
                        modelCosts = new Map()
                        liveCostsByModel.set(row.Model, modelCosts)
                    }
                    const entries = modelCosts.get(row.ItemId) ?? []
                    entries.push(row)
                    modelCosts.set(row.ItemId, entries)
                } else {
                    const rowKey = rows.length
                    priceComponentsByRow.set(rowKey, row.ComponentsCostValues)
                    rows.push({ data: {
                        ...elementColumns(row),
                        RowKey: rowKey,
                        CostItemName: row.CostItemName,
                        CostItemDescription: row.CostItemDescription,
                        CostItemUnitCurrency: row.CostItemUnitCurrency,
                        Currency: row.Currency,
                        QuantityUnit: row.QuantityUnit,
                        Cost: row.Cost ?? 'nd',
                        CostRange: getColorRangeKeyByColorValue(modelTo_localIdToColor_map?.[row.Model]?.[row.ItemId] ?? '') ?? 'nd',
                        NormalizedCost: row.NormalizedCost ?? 'nd',
                        Quantity: row.Quantity ?? 'nd',
                        CostItemUnitCost: row.CostItemUnitCost ?? 'nd',
                    } })
                }
            }

            const onCreateMarker = async () => {
                for (const [modelId, ids] of selection) {
                    const model = fragments.list.get(modelId)
                    if (!model) continue
                    const itemIds = [...ids]
                    const boxes = await model.getBoxes(itemIds)
                    if (fragments.list.get(modelId) !== model) continue
                    for (const [index, itemId] of itemIds.entries()) {
                        const box = boxes.length === itemIds.length ? boxes[index] : (await model.getBoxes([itemId]))[0]
                        if (!box || box.isEmpty()) continue
                        const itemBBoxCenter = box.getCenter(new THREE.Vector3())
                        const liveCostLabel = BUI.Component.create(
                            () => BUI.html`<div style="z-index: -1000; background-color: rgba(0, 0, 0, 0.4); padding: 10px; border-radius: 5px; backdrop-filter: blur(10px)"></div>`,
                        )
                        const liveCosts = liveCostsByModel.get(modelId)?.get(itemId) ?? []
                        for (const liveCost of liveCosts) {
                            const liveCostSingleLabel = BUI.Component.create(
                                () => BUI.html`
                                    <div style="display: flex; justify-content: space-between; align-items: baseline; gap: 16px;">
                                        <bim-label style="font-size: 12px; text-align: left;">${liveCost.CostItemName}</bim-label>
                                        <bim-label style="font-size: 12px; flex-shrink: 0; white-space: nowrap;">${displayAmount(liveCost.Cost, liveCost.Currency)}</bim-label>
                                    </div>
                                `,
                            )
                            liveCostLabel.appendChild(liveCostSingleLabel)
                        }
                        const liveTotalCostLabel = BUI.Component.create(
                            () => BUI.html`
                                <div style="display: flex; justify-content: space-between; align-items: baseline; gap: 16px; border-top: 1px solid rgba(255, 255, 255, 0.5); margin-top: 0.25rem">
                                    <bim-label style="font-size: 12px; text-align: left;">Total</bim-label>
                                    <bim-label style="font-size: 12px; flex-shrink: 0; text-align: right; white-space: nowrap;">${formatSubtotal(subtotalCost({ data: {}, children: liveCosts.map(data => ({ data })) }))}</bim-label>
                                </div>
                            `,
                        )
                        liveCostLabel.appendChild(liveTotalCostLabel)
                        marker.create(world, liveCostLabel, itemBBoxCenter)
                    }
                }
            }
            if(liveCostData){
                await onCreateMarker()
                return
            }

            if (signal.aborted) return
            dynamicCostTable.data = rows
            const onSortbyTotalCostDropdownChange = (e: Event) => {
                if (!e.currentTarget) return
                const field = (e.currentTarget as BUI.Dropdown).value[0]
                const ascending = sortbyDirectionTotalCost.icon=='meteor-icons:arrow-up' ? false : true
                onSortDynamicTable(dynamicCostTable, field, ascending)
            }
            sortbyTotalCostDropdown.addEventListener('change', onSortbyTotalCostDropdownChange, { signal })
            sortbyTotalCostDropdown_withNormalization.addEventListener('change', onSortbyTotalCostDropdownChange, { signal })
            const onVisibleColumnsChange = (e: Event) => {
                const dropdown = e.currentTarget as BUI.Dropdown
                const checkedFields = [...dropdown.value]
                dynamicCostTable.visibleColumns = checkedFields
                dynamicCostTable.data = [...dynamicCostTable.data]
                dynamicCostTable.requestUpdate()
            }
            for (const dropdown of [
                visibleColumnsDropdown_classicGroups,
                visibleColumnsDropdown_classicGroups_withNormalization,
                visibleColumnsDropdown_CostItemGroup,
                visibleColumnsDropdown_CostItemGroup_withNormalization,
            ]) dropdown.addEventListener('change', onVisibleColumnsChange, { signal })
            const sortbyDirectionTotalCost = BUI.Component.create<BUI.Dropdown>(
                () => BUI.html`
                    <bim-button icon='meteor-icons:arrow-up' style="max-width:fit-content; z-index:100" tooltip-text='Ascending or descending order'
                        @click="${(e:Event) => {
                            if (!e.currentTarget) return
                            const button = e.currentTarget as BUI.Button
                            button.icon = button.icon=='meteor-icons:arrow-up' ? 'meteor-icons:arrow-down' : 'meteor-icons:arrow-up'
                            const ascending = button.icon=='meteor-icons:arrow-up' ? false : true
                            onSortDynamicTable(dynamicCostTable, currentSortbyTotalCostDropdown.value[0], ascending)
                        }}">
                    </bim-button>`,
            )

            let displayedCosts = rows.map(row => row.data)
            let costItemGroups = collectCostGroups(displayedCosts, row => row.CostItemName, row => row.Cost)
            dynamicCostTable.groupingTransform.ElementName = (_value, row) =>
                [costElementKey(row.Model ?? '', row.ItemId ?? -1)]

            dynamicCostTable.dataTransform = {
                Cost: (value, row, group) =>
                    renderCostCell(value, row, group, subtotalCost, normalization ? undefined : modelTo_localIdToColor_map),
                CostRange: (value) => {
                    //if (value === 'nd') return 'nd'
                    const colorScale = renderedPalette
                    const color = getColorByColorRangeAndColorScale(value!, colorScale) ?? noCostColor
                    return BUI.html`
                        <div style="display: flex; flex-direction:row; gap:0.5rem; min-width:100%">
                            <div style="height:1rem; width: 1rem; border-radius:5px; 
                                background-color:${color};
                                color:${color}">.</div>
                            <bim-label>${value}</bim-label>
                        </div>
                    `
                },
                NormalizedCost: (value, row, group) =>
                    renderCostCell(value, row, group, subtotalNormalizedCost, modelTo_localIdToColor_map),
                Quantity: (value, row, group) => isParentRow(group) ? '' : displayAmount(value, row.QuantityUnit, 3),
                CostItemUnitCost: (value, rowData, group) => {
                    if (isParentRow(group)) return ''
                    const { RowKey, CostItemName, CostItemDescription, CostItemUnitCost, CostItemUnitCurrency, QuantityUnit } = rowData
                    if (typeof CostItemUnitCost !== 'number') return displayAmount(value)
                    const label = unitCostLabel(CostItemUnitCost, CostItemUnitCurrency, QuantityUnit)
                    return BUI.html`
                    <bim-button
                        label=${label}
                        style="background-color:rgba(0,0,0,0.1)"
                        @click=${() => onOpenPriceAnalysis(priceComponentsByRow.get(RowKey ?? -1), CostItemName, CostItemDescription, label)}
                    ></bim-button>`
                },
                ElementName: (value, _row, group) => renderCostElement(value, group),
                CostItemName: (value, _row, group) => {
                    const costItem = costItemGroups.get(value)?.first
                    if (costItem && isParentRow(group)) {
                        return BUI.html`
                            <bim-button icon='famicons:open-outline' tooltip-text='Open Price Analysis' style='max-width:fit-content; margin-right:0.2rem; z-index:100'
                                @click=${() => {
                                    onOpenPriceAnalysis(priceComponentsByRow.get(costItem.RowKey), value, costItem.CostItemDescription, unitCostLabel(costItem.CostItemUnitCost, costItem.CostItemUnitCurrency, costItem.QuantityUnit))
                                }}
                            ></bim-button>
                            <bim-label
                                @mouseover=${({currentTarget}: {currentTarget: BUI.Label}) => {
                                    const label = currentTarget
                                    const contextMenu = label.querySelector<BUI.ContextMenu>('bim-context-menu')
                                    if (!contextMenu) return
                                    contextMenu.visible = true
                                    label.style.color = "rgba(36, 241, 234, 1)"

                                    const closeWhenPointerLeavesLabel = (event: PointerEvent) => {
                                        const rect = label.getBoundingClientRect()
                                        const isStillOverLabel =
                                            event.clientX >= rect.left &&
                                            event.clientX <= rect.right &&
                                            event.clientY >= rect.top &&
                                            event.clientY <= rect.bottom

                                        if (isStillOverLabel) return

                                        label.style.removeProperty('color')
                                        BUI.ContextMenu.removeMenus()
                                        document.removeEventListener('pointermove', closeWhenPointerLeavesLabel, true)
                                    }

                                    requestAnimationFrame(() => {
                                        document.addEventListener('pointermove', closeWhenPointerLeavesLabel, true)
                                    })
                                }}>
                                ${value}
                                <bim-context-menu id="bim-context-menu-resource" style="max-width: 30rem; padding: 0.75rem;">
                                    <bim-label style="display: block; width:20rem; white-space: normal; overflow-wrap: break-word;">
                                        ${typeof costItem.CostItemUnitCost === 'number' ? `Unit Cost: ${unitCostLabel(costItem.CostItemUnitCost, costItem.CostItemUnitCurrency, costItem.QuantityUnit)}` : 'No unit cost available'}
                                    </bim-label>
                                    <bim-label style="display: block; width:20rem; white-space: normal; overflow-wrap: break-word;">
                                        ${costItem.CostItemDescription ? `Description: ${costItem.CostItemDescription}` : 'No description available'}
                                    </bim-label>
                                </bim-context-menu>
                            </bim-label>`
                    } else {
                        return value
                    }
                }
            }
            
            dynamicCostTable.groupedBy = ['ElementName']
            dynamicCostTable.columns = ['ElementName']
            const setCostColumns = (groupByCostItem: boolean) => {
                const hidden: (keyof DynamicCostTableData)[] = groupByCostItem
                    ? ['CostItemDescription', 'CostItemUnitCost', 'CostItemName']
                    : ['ElementName', 'ElementIfcClass']
                if (!normalization) hidden.push('NormalizedCost')
                dynamicCostTable.hiddenColumns = [
                    'CostItemUnitCurrency', 'QuantityUnit', 'RowKey', 'Model', 'ItemId', 'GlobalId',
                    'Currency', 'CostRange', ...hidden,
                ]
                const dropdown = groupByCostItem
                    ? (normalization ? visibleColumnsDropdown_CostItemGroup_withNormalization : visibleColumnsDropdown_CostItemGroup)
                    : (normalization ? visibleColumnsDropdown_classicGroups_withNormalization : visibleColumnsDropdown_classicGroups)
                setVisibleColumnsDropdown(dropdown)
            }
            setCostColumns(false)
            const defaultColumns: (keyof DynamicCostTableData)[] = ['CostItemName', 'CostItemDescription', 'Cost', 'Quantity', 'CostItemUnitCost']
            if (normalization) defaultColumns.push('NormalizedCost')
            dynamicCostTable.visibleColumns = currentVisibleColumnsDropdown.value.length > 0
                ? currentVisibleColumnsDropdown.value : defaultColumns

            const showTotalChart = (group: TotalChartGroup) => {
                activeChart = group
                const byRange = group === 'Cost range'
                const keys = {
                    Element: (row: DynamicCostTableData) => costElementKey(row.Model, row.ItemId),
                    IfcClass: (row: DynamicCostTableData) => row.ElementIfcClass,
                    ElementObjectType: (row: DynamicCostTableData) => row.ElementObjectType,
                    'Cost item': (row: DynamicCostTableData) => row.CostItemName,
                    'Cost range': (row: DynamicCostTableData) => modelTo_localIdToColor_map?.[row.Model]?.[row.ItemId] ?? 'nd',
                }
                createCostChart(displayedCosts, 'TotalCost', row => row.Cost, keys[group],
                    `Total cost per ${group}`, {
                        rangePalette: byRange ? renderedPalette : undefined,
                        showCount: byRange || group === 'IfcClass',
                        elementLabel: group === 'Element' ? row => row.ElementName : undefined,
                    })
            }
            showTotalChart(activeChart)
            const selectionFilter = createCostSelectionFilter(dynamicCostTable, rows, subtotalCost, visible => {
                displayedCosts = visible
                costItemGroups = collectCostGroups(visible, row => row.CostItemName, row => row.Cost)
                showTotalChart(activeChart)
            }, signal)

            const elementXCostPanelControls = BUI.Component.create<HTMLDivElement>(() => {
                return BUI.html`
                    <div style=${BUI.styleMap({display:'flex', flexDirection:'column', gap:'10px', margin:'10px 10px 5px 10px'})}>
                        <div style="display: flex; gap: 0.5rem;">
                            <bim-button @click=${(e:Event) => onExpandTable(e,dynamicCostTable)} tooltip-title=${dynamicCostTable.expanded ? "Collapse" : "Expand"} icon=${dynamicCostTable.expanded ? "si:expand-less-fill" : "si:expand-more-fill"} style="max-width:fit-content; z-index:100"></bim-button>
                            <bim-label>Group by:</bim-label>
                            <bim-button @click=${({target}:{target:BUI.Button}) => {
                                showTotalChart('IfcClass')
                                target.style.backgroundColor = 'var(--background-200)';
                                document.getElementById('groupby_elementName')!.style.removeProperty('background-color');
                                document.getElementById('groupby_elementObjectType')!.style.removeProperty('background-color');
                                document.getElementById('groupby_costitem')!.style.removeProperty('background-color');
                                document.getElementById('groupby_costrange')!.style.removeProperty('background-color');
                                setSortbyTotalCostDropdownGroupLabel('ElementIfcClass')
                                setSortbyTotalCostNormalizedOption(normalization)
                                currentSortbyTotalCostDropdown.value = []
                                dynamicCostTable.groupedBy = ['ElementIfcClass','ElementName']
                                dynamicCostTable.columns = ['ElementIfcClass','ElementName']
                                setCostColumns(false)
                                dynamicCostTable.visibleColumns = currentVisibleColumnsDropdown.value
                            }} id="groupby_ifcclass" label="IFC Class" style="max-width:fit-content"></bim-button>
                            <bim-button @click=${({target}:{target:BUI.Button}) => {
                                showTotalChart(elementChart)
                                target.style.backgroundColor = 'var(--background-200)';
                                document.getElementById('groupby_ifcclass')!.style.removeProperty('background-color');
                                document.getElementById('groupby_elementObjectType')!.style.removeProperty('background-color');
                                document.getElementById('groupby_costitem')!.style.removeProperty('background-color');
                                document.getElementById('groupby_costrange')!.style.removeProperty('background-color');
                                setSortbyTotalCostDropdownGroupLabel('ElementName')
                                setSortbyTotalCostNormalizedOption(normalization)
                                currentSortbyTotalCostDropdown.value = []
                                dynamicCostTable.groupedBy = ['ElementName']
                                dynamicCostTable.columns = ['ElementName']
                                setCostColumns(false)
                                dynamicCostTable.visibleColumns = currentVisibleColumnsDropdown.value
                            }} id="groupby_elementName" label="Element" style="max-width:fit-content; background-color:var(--background-200)"></bim-button>
                            <bim-button @click=${({target}:{target:BUI.Button}) => {
                                showTotalChart('ElementObjectType')
                                target.style.backgroundColor = 'var(--background-200)';
                                document.getElementById('groupby_ifcclass')!.style.removeProperty('background-color');
                                document.getElementById('groupby_costitem')!.style.removeProperty('background-color');
                                document.getElementById('groupby_costrange')!.style.removeProperty('background-color');
                                document.getElementById('groupby_elementName')!.style.removeProperty('background-color');
                                setSortbyTotalCostDropdownGroupLabel('ElementName')
                                setSortbyTotalCostNormalizedOption(normalization)
                                currentSortbyTotalCostDropdown.value = []
                                dynamicCostTable.groupedBy = ['ElementObjectType','ElementName']
                                dynamicCostTable.columns = ['ElementName']
                                setCostColumns(false)
                                dynamicCostTable.visibleColumns = currentVisibleColumnsDropdown.value
                            }} id="groupby_elementObjectType" label="ElementObjectType" style="max-width:fit-content"></bim-button>
                            <bim-button @click=${({target}:{target:BUI.Button}) => {
                                showTotalChart('Cost range')
                                target.style.backgroundColor = 'var(--background-200)';
                                document.getElementById('groupby_ifcclass')!.style.removeProperty('background-color');
                                document.getElementById('groupby_costitem')!.style.removeProperty('background-color');
                                document.getElementById('groupby_elementObjectType')!.style.removeProperty('background-color');
                                document.getElementById('groupby_elementName')!.style.removeProperty('background-color');
                                setSortbyTotalCostDropdownGroupLabel('CostRange')
                                setSortbyTotalCostNormalizedOption(normalization)
                                currentSortbyTotalCostDropdown.value = []
                                dynamicCostTable.groupedBy = ['CostRange','ElementName']
                                dynamicCostTable.columns = ['ElementName']
                                setCostColumns(false)
                                dynamicCostTable.visibleColumns = currentVisibleColumnsDropdown.value
                            }} id="groupby_costrange" ?disabled=${!modelTo_localIdToColor_map} tooltip-text="Enabled only for cost analysis coloured panel" label="Cost Range" style="max-width:fit-content; z-index:100"></bim-button>
                            <bim-button @click=${({target}:{target:BUI.Button}) => {
                                showTotalChart('Cost item')
                                target.style.backgroundColor = 'var(--background-200)';
                                document.getElementById('groupby_ifcclass')!.style.removeProperty('background-color');
                                document.getElementById('groupby_elementName')!.style.removeProperty('background-color');
                                document.getElementById('groupby_elementObjectType')!.style.removeProperty('background-color');
                                document.getElementById('groupby_costrange')!.style.removeProperty('background-color');
                                setSortbyTotalCostDropdownGroupLabel('CostItemName')
                                setSortbyTotalCostNormalizedOption(normalization)
                                currentSortbyTotalCostDropdown.value = []
                                dynamicCostTable.groupedBy = ['CostItemName']
                                dynamicCostTable.columns = ['CostItemName']
                                setCostColumns(true)
                                dynamicCostTable.visibleColumns = currentVisibleColumnsDropdown.value.length > 0 ?
                                    currentVisibleColumnsDropdown.value :
                                    normalization ?
                                        ['ElementName','ElementIfcClass','Cost','Quantity','NormalizedCost'] :
                                        ['ElementName','ElementIfcClass','Cost','Quantity']
                                dynamicCostTable.data = [...dynamicCostTable.data]
                                dynamicCostTable.requestUpdate()
                            }} id="groupby_costitem" label="Cost Item" style="max-width:fit-content"></bim-button>
                            <bim-label>Sort by:</bim-label>
                            ${currentSortbyTotalCostDropdown}
                            ${sortbyDirectionTotalCost}
                            <bim-label>Columns:</bim-label>
                            ${currentVisibleColumnsDropdown}
                            <bim-label>Filter:</bim-label>
                            <bim-button 
                                id='ghost-mode' 
                                @click=${onSetTransparencyToCostColor}
                                label="Ghost"
                                tooltip-text="Set transparency to non-selected items. On the side, you can set their opacity. Ghost mode works only on cost analysis colored items."
                                style="max-width:fit-content; z-index:100">
                            </bim-button>
                            <bim-number-input
                                id='ghost-mode-opacity' slider step="0.01" value="0.5" min="0" max="1"
                                style="max-width:fit-content; z-index:100"
                                @change=${onGhostOpacityChange}>
                            </bim-number-input>
                            <bim-button
                                id='filter-by-selection'
                                @click=${selectionFilter.onFilter}
                                style="max-width:fit-content; z-index:100"
                                icon="bx:filter-alt"
                                tooltip-text="Filter by the selected elements, then clear the selection. Click with no selection to reset the filter.">
                            </bim-button>
                            <bim-text-input placeholder="Search... (e.g.: value1,value2 || ColumnName1?value1,value2&ColumnName2?value3,value4)" @input=${selectionFilter.onSearch} debounce="300"></bim-text-input>
                            <bim-button @click=${() => {onClearPanel(panelDown); onClearPanel(panelRight)}} tooltip-title='Clear Panel' icon='carbon:clean' style="max-width:fit-content; z-index:100"></bim-button>
                            <bim-button tooltip-text="Click on item's name to add it to the selection" icon='majesticons:lightbulb-shine' style="max-width:fit-content; z-index:100; background:none; background-color:transparent !important"></bim-button>
                        </div>
                    </div>
                `
            })
            const hasCostItemsCheck = dynamicCostTable.data.length > 0
            const elementXCostPanel = BUI.Component.create<BUI.Panel>(() => {
                return BUI.html`
                <bim-panel style="background:none; height:100%; min-height:0;">
                    <div style="display:grid; grid-template-columns:80% 20%; gap:10px; margin:5px 15px 5px 15px; background-color:transparent; flex:1; height:100%; min-height:0;">
                        <div style="display:grid; grid-template-rows:1fr 2rem; gap:2px; background-color:transparent; flex:1; height:100%; min-height:0;">
                            ${dynamicCostTable}
                            ${selectionFilter.total}
                        </div>
                        <div style="background:none; height:90%; min-height:0;">
                            ${chartPrimary}
                            <bim-checkbox
                                label='Display labels'
                                style="padding:0.5rem"
                                ?checked=${chartPrimaryLabelsVisible}
                                @change=${({ target }: { target: BUI.Checkbox }) => {
                                    setChartPrimaryLabelsVisible(target.value)
                                }}>
                            </bim-checkbox>
                        </div>
                    </div>
                </bim-panel>`
            })

            panelDown.innerHTML=''

            if (hasCostItemsCheck) {
                panelDown.append(elementXCostPanelControls, elementXCostPanel)
            } else {
                panelDown.appendChild(noCostItemsLabel)
            }
            panelLayout.show('down')

            const endTime_6 = performance.now(); // End timer
            const loadTime_6 = ((endTime_6 - startTime_6) / 1000).toFixed(2); // seconds
            console.log(`TIME ${loadTime_6} s: only create and append the cost table (within onOpenElementXCostPanel method)`);
            return {
                table: hasCostItemsCheck ? dynamicCostTable : undefined,
                updatePalette(colors: ColorsByModel, palette: string) {
                    if (modelTo_localIdToColor_map) Object.assign(modelTo_localIdToColor_map, colors)
                    renderedPalette = palette
                    dynamicCostTable.requestUpdate()
                    if (activeChart === 'Cost range') showTotalChart(activeChart)
                },
            }
        }

        const onOpenPriceAnalysis = (resourcesCostValues: FRAGS.ItemData[] | undefined, unitCostName: string | undefined,
            unitCostDescription: string | undefined, unitCost: string) => {
            //reset panel to update with new values
            panelRight.innerHTML = ''
            panelRight.label = 'Price Analysis'
            //table type
            type PriceAnalysisTableData = {
                Name: string
                Cost: number | 'nd'
                Currency: string
                Quantity: number | 'nd'
                Unit: string
                Category: string
            }
            //general unit cost info
            const unitCostInfo = BUI.Component.create<HTMLDivElement>(() => {
                return BUI.html`
                <div style=${BUI.styleMap({padding:'5px', fontSize:'var(--bim-ui_size-xs)', color:'var(--bim-ui_bg-contrast-60)'})}>
                    <div style=${BUI.styleMap({margin:'5px'})}>Name: ${unitCostName}</div>
                    <div style=${BUI.styleMap({margin:'5px'})}>Description: ${unitCostDescription}</div>
                    <div style=${BUI.styleMap({margin:'5px'})}>Unit cost: ${unitCost}</div>
                </div>
                `
            })
            panelRight.appendChild(unitCostInfo)

            //div if there is no price analysis
            const noPriceAnalysisDiv = BUI.Component.create<HTMLDivElement>(() => {
                return BUI.html`
                <div style=${BUI.styleMap({padding:'5px', fontSize:'var(--bim-ui_size-m)', color:'red'})}>
                    <div style=${BUI.styleMap({margin:'5px'})}>This item does not have price analysis related!</div>
                </div>
                `
            })
            //price analysis table creation
            if (Array.isArray(resourcesCostValues) && resourcesCostValues.length) {
                const priceAnalysisTable = document.createElement("bim-table") as BUI.Table<PriceAnalysisTableData>
                priceAnalysisTable.hiddenColumns = ['Currency', 'Unit']
                priceAnalysisTable.preserveStructureOnFilter = true
                priceAnalysisTable.style.borderRadius = "var(--bim-text-input--bdrs, var(--bim-ui_size-4xs))"
                priceAnalysisTable.style.padding = '5px'
                priceAnalysisTable.dataTransform = {
                    Cost: (value, row) => displayAmount(value, row.Currency, 3),
                    Quantity: (value, row) => displayAmount(value, row.Unit, 3),
                }
                priceAnalysisTable.data = resourcesCostValues.map(component => {
                    const applied = relatedItems(component, 'AppliedValue')[0]
                    const basis = relatedItems(component, 'UnitBasis')[0]
                    const cost = attributeValue(applied, 'ValueComponent')
                    const quantity = attributeValue(basis, 'ValueComponent')
                    return { data: {
                        Name: String(attributeValue(component, 'Name') || attributeValue(component, 'Description') || 'nd'),
                        Category: String(attributeValue(component, 'Category') || 'nd').toUpperCase(),
                        Cost: finiteCost(cost) ?? ('nd' as const),
                        Currency: currencyOf(applied),
                        Quantity: finiteCost(quantity) ?? ('nd' as const),
                        Unit: convertUnits(String(attributeValue(relatedItems(basis, 'UnitComponent')[0], 'Name') || '')),
                    } }
                })
                //append table to the panel
                panelRight.appendChild(priceAnalysisTable)
            } else {
                panelRight.appendChild(noPriceAnalysisDiv)
            }
            //update grid layout if panel is closed
            panelLayout.show('right')
        }
        
        //FLOATING GRID TO HOST THE TOOLBAR
        //TOOLBAR COMPONENT
        const toolbar = BUI.Component.create<BUI.Toolbar>(() => {
            return BUI.html`
            <bim-toolbar class="blur-background-container">
              <div class="toolbar-sections">
                <bim-toolbar-section id="test-section" label="TEST" style="display:${devElementsVisibility}">
                    <bim-button
                        label='Volume'
                        tooltip-title="Print volume of selected item"
                        @click=${getVolume}
                    ></bim-button>
                    <bim-button
                        label='Categories'
                        tooltip-title="Print all categories in loaded models"
                        @click=${async () => {
                            const categories = await getAllCategories()
                            const lC = new Set(categories)
                            const filteredCategories = [...new Set(importedCategories.filter(x => lC.has(x)))]
                            filteredCategories.push('ALL IFC CLASSES')
                            console.log(filteredCategories)
                            categoriesDropdown.innerHTML = ''
                            categoriesDropdown.innerHTML = `<bim-option label='ciao' style="padding:0 10px 0 10px"></bim-option>`
                            updateCategoriesDropdown({listCategories:filteredCategories})
                        }}
                    ></bim-button>
                </bim-toolbar-section>
                <bim-toolbar-section label="Scene">
                    <bim-button
                        id='world'
                        icon="tabler:world-cog"
                        tooltip-title="Scene Visibility Settings"
                        @click=${onTogglePanel}>
                    </bim-button>
                    <bim-button
                        id='screenshot'
                        icon="material-symbols:add-a-photo-outline-rounded"
                        tooltip-title="Screenshot"
                        @click=${takeScreenshot}>
                    </bim-button>
                    <bim-button
                        tooltip-title="Center View"
                        icon="mdi:image-filter-centre-focus"
                        @click=${async ()=>{
                            await world.camera.controls.setLookAt(30,30,30,0,0,0)
                        }}
                    ></bim-button>
                    <bim-button
                        class="viewer-tour-help"
                        icon="bi:question-circle"
                        tooltip-title="Viewer tutorial"
                        aria-label="Open viewer tutorial"
                        aria-haspopup="dialog"
                    ></bim-button>
                </bim-toolbar-section>
                <bim-toolbar-section label="Samples" data-tour="samples">
                    <bim-dropdown placeholder="Load..." style="align-items: flex-start;">
                        <bim-option
                            style="padding:0 10px 0 10px"
                            icon="boxicons:building-small"
                            label="Sample ARC Small"
                            @click=${async ({target}:{target:BUI.Option}) => {
                                    await loadFragmentFile("/FRAG/Sample_ARC_small.frag")
                                    target.checked = false
                                }}>
                        </bim-option>
                        <bim-option
                            style="padding:0 10px 0 10px"
                            icon="lucide:building"
                            label="Sample ARC Medium"
                            @click=${async ({target}:{target:BUI.Option}) => {
                                    await loadFragmentFile("/FRAG/Sample_ARC_medium.frag")
                                    target.checked = false
                                }}>
                        </bim-option>
                        <bim-option
                            style="padding:0 10px 0 10px"
                            icon="ph:pipe-light"
                            label="Sample MEP"
                            @click=${async ({target}:{target:BUI.Option}) => {
                                    await loadFragmentFile("/FRAG/Sample_MEP.frag")
                                    target.checked = false
                                }}>
                        </bim-option>
                    </bim-dropdown>
                </bim-toolbar-section>
                <bim-toolbar-section label="IFC">
                    <bim-button
                        icon="tabler:cube-plus"
                        tooltip-title="Load IFC model"
                        @click=${onLoadIfc}>
                    </bim-button>
                </bim-toolbar-section>
                <bim-toolbar-section label="Fragments">
                    <bim-button
                        tooltip-title="Import"
                        icon="lucide:upload"
                        @click=${onFragmentsImport}
                    ></bim-button>
                    <bim-button
                        style="display:${devElementsVisibility}"
                        tooltip-title="Export"
                        icon="lucide:download"
                        @click=${onFragmentsExport}
                    ></bim-button>
                    <bim-button
                        style="display:${devElementsVisibility}"
                        tooltip-title="Print on console selected element fragment"
                        icon="carbon:fragments"
                        @click=${onFragmentsPrint}
                    ></bim-button>
                    <bim-button
                        tooltip-title="Dispose all models"
                        icon="tabler:trash"
                        @click=${() => {
                            for (const [modelId] of fragments.list) {
                                fragments.core.disposeModel(modelId);
                            }
                        }}
                    ></bim-button>
                </bim-toolbar-section>
                <bim-toolbar-section label="Panels" data-tour="panels">
                    <bim-button
                        id="left"
                        icon="mynaui:panel-left-open"
                        tooltip-title="Open left panel"
                        @click=${onTogglePanel}>
                    </bim-button>
                    <bim-button
                        id="down"
                        icon="mynaui:panel-bottom-open"
                        tooltip-title="Open bottom panel"
                        @click=${onTogglePanel}>
                    </bim-button>
                    <bim-button
                        id="right"
                        icon="mynaui:panel-right-open"
                        tooltip-title="Open right panel"
                        @click=${onTogglePanel}>
                    </bim-button>
                </bim-toolbar-section>
                <bim-toolbar-section label="Selection">
                    <bim-button
                        icon="tabler:deselect"
                        tooltip-title="Clear Selection"
                        @click=${() => {highlighter.clear('select')}}>
                    </bim-button>
                    <bim-button
                        icon="weui:previous-filled"
                        tooltip-title="Select Previous"
                        @click=${() => {highlighter.highlightByID('select', previousSelection, true, true)}}>
                    </bim-button>
                </bim-toolbar-section>
                <bim-toolbar-section label="Visibility">
                    <bim-button
                        tooltip-title="Hide Selection"
                        icon="mdi:hide-outline"
                        @click=${onHide}
                    ></bim-button>
                    <bim-button
                        tooltip-title="Isolate Selection"
                        icon="mdi:show-outline"
                        @click=${onIsolate}
                    ></bim-button>
                    <bim-button
                        tooltip-title="Invert Visibility"
                        icon="material-symbols:change-circle-outline-rounded"
                        @click=${onInvertVisibility}
                    ></bim-button>
                    <bim-button
                        tooltip-title="Transparency Selection"
                        icon="mdi:arrange-send-backward"
                        @click=${() => {onSetTransparency()}}
                    ></bim-button>
                    <bim-button
                        tooltip-title="Transparency Non-Selection"
                        icon="mdi:arrange-bring-forward"
                        @click=${() => {onSetTransparencyToNotSelectedElements()}}
                    ></bim-button>
                    <bim-button
                        tooltip-title="Reset Visibility"
                        icon="tabler:sun-filled"
                        @click=${onResetVisibility}
                    ></bim-button>
                </bim-toolbar-section>
                <bim-toolbar-section label="Clipping">
                    <bim-button
                        id="disable-clipper"
                        tooltip-title="Disable clipping planes"
                        tooltip-text="Double-click on a surface to place a plane"
                        icon="bi:pause-btn"
                        @click=${({target}: { target: BUI.Button}) => { 
                            if (target.id === 'enable-clipper') {
                                clipper.enabled = true 
                                clipper.visible = true
                                target.id = 'disable-clipper'
                                target.tooltipTitle = "Disable clipping planes"
                                target.icon = "bi:pause-btn"
                            } else {
                                clipper.enabled = false
                                clipper.visible = false
                                target.id = 'enable-clipper'
                                target.tooltipTitle = "Enable clipping planes"
                                target.icon = "bi:play-btn"
                            }
                        }}
                    ></bim-button>
                    <bim-button
                        tooltip-title="Delete all clipping planes"
                        icon="streamline:delete-keyboard-remix"
                        @click=${() => {
                            clipper.deleteAll() 
                        }}
                    ></bim-button>
                </bim-toolbar-section>
                <bim-toolbar-section label="5D" data-tour="costs">
                    <bim-button
                        id='elementXCostButton'
                        tooltip-title="Show COSTS PANEL of selection"
                        icon="fontisto:dollar"
                        @click=${async ()=>{
                            await onOpenElementXCostPanel()
                        }}
                    ></bim-button>
                    <bim-button
                        id='liveCostButton'
                        tooltip-title="Show LIVE COSTS of selection"
                        icon="gravity-ui:tag-dollar"
                        @click=${async ()=>{
                            marker.getWorldMarkerList(world).forEach((markerId) => {
                                marker.delete(markerId.key)
                            });
                            await onOpenElementXCostPanel({ liveCostData: true })
                        }}
                    ></bim-button>
                </bim-toolbar-section>
              </div>
            </bim-toolbar>
            `;
        })

        const panelLayout = createViewerPanelLayout(
            { left: panelLeft, right: panelRight, down: panelDown, world: panelWorldSettings },
            setupViewerToolbar(toolbar, lifecycle),
            isOpen => {
                const icons = { left: 'left', right: 'right', down: 'bottom' }
                for (const [id, side] of Object.entries(icons)) {
                    const button = toolbar.querySelector<BUI.Button>('#' + id)
                    if (!button) continue
                    const shown = isOpen(id as ViewerPanel)
                    button.icon = 'mynaui:panel-' + side + (shown ? '-close' : '-open')
                    button.tooltipTitle = (shown ? 'Close ' : 'Open ') + side + ' panel'
                    button.setAttribute('aria-label', button.tooltipTitle)
                }
            },
        )
        container.appendChild(panelLayout.element)
        lifecycle.addEventListener('abort', () => panelLayout.element.remove(), { once: true })
        // #endregion
        
        //stats board
        if (devMode) {
            const stats = new Stats()
            stats.showPanel(2)
            document.body.append(stats.dom)
            Object.assign(stats.dom.style, { position: 'fixed', left: '0px', bottom: '0px', top: 'unset', right: 'unset', zIndex: '999' })
            world.renderer.onBeforeUpdate.add(() => stats.begin())
            world.renderer.onAfterUpdate.add(() => stats.end())
            lifecycle.addEventListener('abort', () => stats.dom.remove(), { once: true })
        }
        onStatus('ready')
        onTourReady({
            toolbar, panelLeft, analysis: colorResourcesPanelSection,
            history: historyPanel.panel, previewLeft: panelLayout.previewLeft,
        })
    }

    const lifecycle = new AbortController()
    window.addEventListener('beforeunload', event => {
        if (!hasWork()) return
        event.preventDefault()
        event.returnValue = true
    }, { signal: lifecycle.signal })

    void setViewer(lifecycle.signal).catch(error => {
        if (lifecycle.signal.aborted) return
        console.error('Viewer initialization failed', error)
        onStatus('failed')
    })
    return {
        hasWork,
        dispose() {
            lifecycle.abort()
            components.dispose()
        },
    }
}

export function MainViewer({ onStatus }: ViewerProps) {
    const viewport = React.useRef<BUI.Viewport>(null)
    const [tour, setTour] = React.useState<TourTargets>()
    const session = React.useRef<ReturnType<typeof setupViewer> | null>(null)
    const blocker = useBlocker(React.useCallback<BlockerFunction>(({ currentLocation, nextLocation }) =>
        currentLocation.pathname !== nextLocation.pathname && !!session.current?.hasWork(), []))

    React.useEffect(() => {
        if (blocker.state !== 'blocked') return
        const leave = window.confirm('Leave the viewer? Loaded models and analysis history will be cleared. To keep your analysis configurations, cancel and export the history first.')
        if (leave) blocker.proceed()
        else blocker.reset()
    }, [blocker])

    React.useEffect(() => {
        if (!viewport.current) return
        const viewer = setupViewer(viewport.current, onStatus, setTour)
        session.current = viewer
        return () => {
            session.current = null
            viewer.dispose()
        }
    }, [onStatus])

    return(
        <>
            <div
            id="overlay"
            style={{
                position: "absolute",
                top: "10%",
                left: "40%",
                width: "20%",
                zIndex: 1000,
                pointerEvents: "none"
            }}>
            </div>
            <bim-viewport
                ref={viewport}
                id="main-viewer"
                className="viewer"
            />
            {tour && <ViewerTour targets={tour} />}
        </>
    )
}
