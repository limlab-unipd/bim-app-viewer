# BIM App Viewer

**Version 1.3.1** · [Open the Costs Viewer](https://bim-app-viewer.vercel.app) · [Watch the video tutorial](https://www.youtube.com/watch?v=H27Z64oZJkk)

BIM App Viewer is a browser-based research prototype for inspecting and comparing costs embedded in IFC models. Select an element to trace its cost items, explore the resources behind a unit price, or map costs across a building using linked 3D views, tables, and charts.

The viewer supports downstream analysis of existing estimates. Use the [companion IFC integration workflow](https://github.com/limlab-unipd/5D-data_IFC-integration) to prepare a cost-enriched model from estimating data.

![BIM App Viewer showing doors and windows color-coded by cost, results grouped by cost range, and a unit price breakdown](public/PNG/readme_image.png)

## What's new in 1.3.1

- **Viewer tutorial** opens on your first visit. Four steps show you how to open panels, load a sample model, inspect costs in **5D**, and use **Cost Analysis** and its history. Select **?** in **Scene** to replay it at any time.
- **Adaptive toolbar** groups the buttons in **Visibility**, **Scene**, and **Panels**, in that order, as space gets tighter. Hover over a group or tap it to see its commands. The buttons slide back into place as more space becomes available.

## What's new in 1.3.0

- **Cost Analyses History** lets you revisit calculations, search and rename entries, and transfer configurations between sessions using JSON.
- **Exit confirmation** lets you cancel navigation when you have loaded models or saved analyses. Export your history before leaving to keep reusable configurations.
- **Viewer startup** shows a loading animation and explains what to do if WebGL 2 is unavailable. If an IFC import fails, you can retry without reloading the viewer.
- **IFC class filters** now include select-all and deselect-all controls beside the search field. After selecting all classes, you can uncheck individual classes to refine the list.
- **Normalization** warns when a model lacks values needed by the formula. Tooltips explain the property and quantity options for each parameter.
- **Color scales** have matching gradient previews in the palette menu and history cards.
- **Panel visibility** controls let you adjust blur, transparency, and background color under **Scene → Scene Visibility Settings → Panels Visibility**. Loaded Models, Advanced Elements Selection, Spatial Structure, and Properties start collapsed to leave room for analysis and history.
- **[Home](https://bim-app-viewer.vercel.app/home)** now shows an animated Three.js scene with a static fallback. The introduction, page transitions, and staggered Info panels respect your device's reduced motion setting.

## Try a cost analysis

1. Open the [viewer](https://bim-app-viewer.vercel.app) and choose **Samples → Load… → Sample ARC Small**.
2. Select an element in the 3D view. In the **5D** toolbar, use **Show COSTS PANEL of selection** to inspect its assignments or **Show LIVE COSTS of selection** to display cost markers on the model.
3. In **Cost Analysis**, choose **TOTAL COST** and click **COLOR**. Explore the table and chart alongside the color-coded model.
4. To compare costs per unit of volume, enable **Normalization**, set **NP1** to **Volume**, leave **NP2** at **None**, and set the formula to `Total Cost / Volume`. Click **COLOR** again.
5. Open **Cost Analyses History** and click either entry to switch between total cost and cost per unit of volume.

### Sample models and file formats

The **Samples** menu also offers **Sample ARC Medium** and **Sample MEP**. You can load your own model using **IFC → Load IFC model**, which converts the file to Fragments in the browser, or use **Fragments → Import** to open a pre-converted `.frag` file.

The repository includes a [small IFC example with costs](public/IFC/Sample_with%20costs.ifc) and [additional Fragments examples](public/FRAG/) for exploring total costs and price analysis.

## Model and cost inspection

- Navigate the spatial structure, inspect properties and relationships, and select elements by IFC class or `GlobalId`.
- Isolate, hide, or restore elements, cut sections with clipping planes, and capture screenshots.
- Review multiple cost items assigned to the same element. Each row can include the item name, description, quantity, unit of measure, unit cost, and total cost.
- Click a unit cost to open **Price Analysis**. When the model includes a breakdown, inspect the material, labor, and equipment contributions to that price.

## Cost analysis and visualization

**COLOR** applies the analysis to the model, updates the table and chart, and records the configuration in history. **SELECT** selects matching elements without adding a history entry.

| Control | How it affects the analysis |
| --- | --- |
| Resource | Analyze total cost or the contribution of material, labor, or equipment. |
| Scope | Include or exclude IFC classes, or use **Limit to selected elements** to analyze the current selection. |
| Cost item names | For total cost, enter one or more exact `IfcCostItem.Name` values separated by commas. |
| Normalization | Apply up to two parameters in the displayed order, choosing multiplication or division for each step. |
| Range | Keep values **Inside** or **Outside** an interval. **Cost** uses the calculated amounts. **Relative** uses a linear scale from 0 to 1 across the minimum and maximum amounts. |
| Color scale | Choose Green-Yellow-Red, Yellow-Green, Orange-Red, Blues, Viridis, or Cividis. |

In **Relative** mode, if costs span €100 to €500, a lower bound of 0.75 corresponds to €400, regardless of how many elements fall below that amount. Imported histories keep their original range settings.

### Normalization and missing values

Each parameter (**NP1** or **NP2**) can use a number, geometric volume, a numeric IFC attribute, an instance or type property, or a quantity from `BaseQuantities`. For example, `Total Cost / Volume × 100` gives the cost per 100 units of volume.

A missing parameter or division by zero produces a null result. **Remove null values** excludes these elements from a normalized analysis. Retained nulls appear in gray and do not affect the numeric color range. If a warning appears, check the property set, attribute or quantity name, and the data available on the selected elements.

### Working with results

Group rows by IFC class, element, object type, or cost range. Total cost analyses also support grouping by cost item, and resource analyses support grouping by resource. Sort the table, choose visible columns, and use the selection filter to focus on specific elements. **Ghost** adjusts the opacity of unselected elements within the color-coded result.

## Cost Analyses History

Each card shows the analysis name, filters, palette, and timestamp. The active card is highlighted. Expand or collapse either group, or search across names and settings. Separate search terms with commas to match any term.

| Group | What happens when you click a card |
| --- | --- |
| **Calculated** | Restores the settings and reuses a cached result. The viewer keeps up to 10 results, with element counts shown on the cards. |
| **Not calculated** | Applies the saved configuration and calculates it against the loaded models. This group includes imported configurations and older entries whose results have left the cache. |

Adding or removing a model clears cached results and keeps the configurations. Reopening a cached result leaves its place in the cache unchanged. Changing only the palette updates the active entry. Repeating an existing configuration reuses its entry.

Use **Rename** to give an analysis a descriptive name. **Update** replaces a saved entry with the displayed analysis and merges the two entries after confirmation. **Delete** removes one entry and **Clear history** removes all entries.

### Reuse an analysis in another session

1. Before leaving or reloading the viewer, choose **Export** in the history panel. The file `analysis.costhistory.json` contains configurations, names, and timestamps. Models and calculated results stay out of the file.
2. Load the models you want to analyze and choose **Import**. The viewer validates the file and skips duplicate configurations.
3. Click an imported card to calculate the result. For selection-based analyses, load models with the original names and matching IFC `GlobalId` values.

Selections without unique IFC identifiers are marked **Session only**. They can be restored only while the same model instance remains open and are skipped during export.

## IFC cost data requirements

The viewer reads IFC-native cost assignments. Geometry and element properties can be inspected independently of cost data. For cost analysis, a pre-converted Fragments file must retain the relevant IFC entities, attributes, and relationships.

The [5D-data_IFC-integration workflow](https://github.com/limlab-unipd/5D-data_IFC-integration) matches estimate rows to model elements by `GlobalId`. Its [IFC structure diagram and STEP example](https://github.com/limlab-unipd/5D-data_IFC-integration#workflow-diagrams-and-example-result) show how the following conventions fit together.

| Level | IFC representation | Convention used by this workflow |
| --- | --- | --- |
| Assignment | `IfcCostItem` linked through `IfcRelAssignsToControl` | `ObjectType = Cost assignment`. Each item controls one element. An element can have several items. |
| Total cost | One top-level `IfcCostValue` in `IfcCostItem.CostValues` | `Category = Total cost`. The amount comes from `AppliedValue` and the assigned quantity from `UnitBasis`. |
| Unit cost | A component of the total cost value | `Category = Unit cost`. The value represents the price per unit of the assigned quantity. |
| Price analysis | Optional components of the unit cost value | `Category = Material`, `Labor`, or `Equipment`. Each amount represents the resource contribution per unit of the element. |

The workflow uses `IfcMeasureWithUnit` for amounts and quantities. The viewer multiplies each resource contribution by the assigned element quantity to obtain its cost for that assignment. For example, a labor contribution of €12/m² applied to 20 m² gives €240 in labor costs.

The analysis skips assignments that do not control exactly one element. If an assignment has zero or multiple top-level cost values, the viewer treats its amount as missing. Check the browser console for details when the viewer reports incomplete IFC data.

## Technology stack

The application uses React, TypeScript, Vite, Three.js, and `web-ifc`. It integrates That Open Company's `@thatopen/components`, `@thatopen/components-front`, `@thatopen/fragments`, `@thatopen/ui`, and `@thatopen/ui-obc` libraries.

## Repository structure

| Location | Responsibility |
| --- | --- |
| [src/index.tsx](src/index.tsx) | Application entry point. [src/App.tsx](src/App.tsx) defines page routes and loads the viewer on demand. |
| [src/viewer-components/](src/viewer-components/) | `MainViewer.tsx` coordinates the 3D scene, selection, and analysis. `cost-history-panel.tsx`, `viewer-panel-layout.tsx`, and `cost-result-paint.tsx` handle history, layout, and result rendering. `table-search.tsx` filters table rows and nested groups. |
| [src/custom-components/](src/custom-components/) | `ifc-read.tsx` and `viewer-cost-data.tsx` read IFC data. `cost-analysis.tsx`, `cost-normalization.tsx`, and `cost-table-totals.tsx` calculate results. `colors.tsx` defines palettes and `cost-history.tsx` manages saved configurations and cached results. |
| [public/](public/) | Sample IFC and Fragments files and viewer workers |
| [style.css](style.css) | Viewer layout, panel appearance, and history cards |
| [tests/](tests/) | Tests for cost history, selection identity, JSON import and export, normalization order, and table searches |

## Research context

This prototype supports research at the University of Padua into how IFC-native cost data can be exchanged and analyzed in openBIM workflows. The [companion repository](https://github.com/limlab-unipd/5D-data_IFC-integration) documents the model enrichment process associated with the paper *Interoperable 5D openBIM: cost data integration workflow and IFC-based analysis challenges*. This repository covers the subsequent inspection and visualization of those data.

## Data and confidentiality

Users can open local models in the browser. Project-specific models and cost datasets may be confidential. Before sharing a history file, review its analysis names, model names, element identifiers, filters, and numeric parameters for project-sensitive information.

## Authors and contact

**Ygor Fasanella**, PhD candidate at the University of Padua, Department of Civil, Environmental and Architectural Engineering, developed the viewer. **Paolo Borin** provided research supervision and scientific contributions.

For questions about the viewer or the research, contact [Ygor Fasanella](mailto:ygor.fasanella@phd.unipd.it).

## License

This project is distributed under the [MIT License](LICENSE).
