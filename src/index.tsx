import { createRoot } from 'react-dom/client'
import * as BUI from '@thatopen/ui'
import { App } from './App'

BUI.Manager.init()
createRoot(document.getElementById('app')!).render(<App />)
