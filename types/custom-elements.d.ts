import type { DetailedHTMLProps, HTMLAttributes } from 'react'
import type * as BUI from '@thatopen/ui'

type BIMElement<T extends HTMLElement> = DetailedHTMLProps<HTMLAttributes<T>, T>

declare module 'react' {
    namespace JSX {
        interface IntrinsicElements {
            'bim-grid': BIMElement<BUI.Grid>
            'bim-button': BIMElement<BUI.Button>
            'bim-label': BIMElement<BUI.Label>
            'bim-text-input': BIMElement<BUI.TextInput>
            'bim-icon': BIMElement<BUI.Icon> & Pick<BUI.Icon, 'icon'>
            'bim-input': BIMElement<BUI.Input>
            'bim-dropdown': BIMElement<BUI.Dropdown>
            'bim-option': BIMElement<BUI.Option>
            'bim-color-input': BIMElement<BUI.ColorInput>
            'bim-number-input': BIMElement<BUI.NumberInput>
            'bim-viewport': BIMElement<BUI.Viewport>
            'bim-toolbar': BIMElement<BUI.Toolbar>
            'bim-table': BIMElement<BUI.Table>
            'bim-checkbox': BIMElement<BUI.Checkbox>
        }
    }
}
