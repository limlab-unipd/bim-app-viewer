import { useLayoutEffect, useRef, useState } from 'react'
import type { Button, PanelSection } from '@thatopen/ui'
import './ViewerTour.css'

export type TourTargets = {
    toolbar: HTMLElement
    panelLeft: HTMLElement
    analysis: PanelSection
    history: PanelSection
    previewLeft: () => () => void
}

const steps = [
    {
        target: 'panels',
        title: 'Open and close panels',
        body: <p>If <strong>Panels</strong> is collapsed, hover over it or tap to expand. Use the <strong>left</strong> button for models and Cost Analysis, the <strong>bottom</strong> button for tables and charts, and the <strong>right</strong> button for Price Analysis.</p>,
    },
    {
        target: 'samples',
        title: 'Load a sample model',
        body: <p>Choose <strong>Samples → Load… → Sample ARC Small</strong> to explore a building with built-in cost data.</p>,
    },
    {
        target: 'costs',
        title: 'Inspect costs in 5D',
        body: <>
            <p>Select an element. Click <strong>$</strong> to list its cost items, then a unit cost to see its breakdown.</p>
            <p>The <strong>price tag</strong> shows costs on the model.</p>
        </>,
    },
    {
        target: 'analysis',
        title: 'Analyze and compare costs',
        body: <>
            <p>Choose a resource, IFC classes and a range. Try <strong>Normalization → Volume</strong> for cost per unit of volume.</p>
            <p><strong>COLOR</strong> maps costs and saves the analysis. <strong>SELECT</strong> only selects matching elements.</p>
            <p>Use <strong>Cost Analyses History</strong> to revisit results or export settings for later.</p>
        </>,
    },
]

const storageKey = 'bim-viewer.tourSeen'
let dismissed = false

function firstVisit() {
    if (dismissed) return false
    try {
        return !localStorage.getItem(storageKey)
    } catch {
        return true
    }
}

function previewAnalysis({ previewLeft, panelLeft, analysis, history }: TourTargets) {
    const restorePanels = previewLeft()
    panelLeft.classList.add('tour-analysis')
    const scroller = panelLeft.shadowRoot?.querySelector('.sections') ?? panelLeft
    const scrollTop = scroller.scrollTop
    const collapsed = [analysis, history].filter(section => section.collapsed)
    // Let the BIM components manage their own expand/collapse transitions.
    const toggle = (section: PanelSection) => section.shadowRoot?.querySelector<HTMLElement>('.header')?.click()
    collapsed.forEach(toggle)
    return () => {
        panelLeft.classList.remove('tour-analysis')
        collapsed.forEach(toggle)
        scroller.scrollTop = scrollTop
        restorePanels()
    }
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max))

function positionStep(dialog: HTMLDialogElement, targets: TourTargets, name: string) {
    const { toolbar, panelLeft, analysis, history } = targets
    const last = name === 'analysis'
    const target = last ? analysis : toolbar.querySelector<HTMLElement>(`[data-tour="${name}"]`)!
    const card = dialog.querySelector<HTMLElement>('.tour-card')!
    const spot = dialog.querySelector<HTMLElement>('.tour-spot')!
    const restore = last ? previewAnalysis(targets) : undefined

    function position() {
        const width = dialog.clientWidth
        const height = dialog.clientHeight
        const boundary = (last ? panelLeft : toolbar).getBoundingClientRect()
        if (last) {
            const scroller = panelLeft.shadowRoot?.querySelector('.sections') ?? panelLeft
            scroller.scrollTop += analysis.getBoundingClientRect().top - scroller.getBoundingClientRect().top
        } else if (toolbar.scrollWidth > toolbar.clientWidth) {
            const rect = target.getBoundingClientRect()
            toolbar.scrollLeft += rect.left + rect.width / 2 - boundary.left - boundary.width / 2
        }
        const rect = target.getBoundingClientRect()
        const left = Math.max(4, boundary.left - 2, rect.left - 3)
        const top = Math.max(4, boundary.top - 2, rect.top - 3)
        const right = Math.min(width - 4, boundary.right + 2, rect.right + 3)
        const beside = last && right + card.offsetWidth + 32 <= width
        const bottom = Math.min(beside ? height - 4 : height - card.offsetHeight - 30,
            boundary.bottom + 2, (last ? history.getBoundingClientRect().bottom : rect.bottom) + 3)
        const centerX = (left + right) / 2
        const centerY = (top + bottom) / 2
        const x = beside ? right + 18 : clamp(centerX - card.offsetWidth / 2, 12, width - card.offsetWidth - 12)
        const y = clamp(beside ? centerY - card.offsetHeight / 2 : bottom + 18, 12, height - card.offsetHeight - 12)
        if (right <= left || bottom <= top) return
        Object.assign(spot.style, { left: left + 'px', top: top + 'px', width: right - left + 'px', height: bottom - top + 'px' })
        card.style.left = x + 'px'
        card.style.top = y + 'px'
        card.dataset.side = beside ? 'left' : 'top'
        const arrow = beside ? clamp(centerY - y, 22, card.offsetHeight - 22) : clamp(centerX - x, 22, card.offsetWidth - 22)
        card.style.setProperty('--arrow', arrow + 'px')
    }
    position()
    const observer = new ResizeObserver(position)
    for (const element of [dialog, card, toolbar, target, panelLeft, history]) observer.observe(element)
    return () => {
        observer.disconnect()
        restore?.()
    }
}

export function ViewerTour({ targets }: { targets: TourTargets }) {
    const [index, setIndex] = useState(() => firstVisit() ? 0 : -1)
    const dialog = useRef<HTMLDialogElement>(null)
    const open = index >= 0
    const last = index === steps.length - 1
    const step = steps[index]

    async function close() {
        const modal = dialog.current
        if (!modal || modal.inert) return
        modal.inert = true
        dismissed = true
        try {
            localStorage.setItem(storageKey, '1')
        } catch {
            // Keep the in-memory flag when browser storage is unavailable.
        }
        // Keep the spotlight and panel layout in place until the fade ends.
        await Promise.allSettled(modal.getAnimations().map(animation => animation.finished))
        if (dialog.current === modal) setIndex(-1)
    }

    useLayoutEffect(() => {
        const help = targets.toolbar.querySelector<Button>('.viewer-tour-help')!
        const start = () => setIndex(0)
        help.addEventListener('click', start)
        return () => help.removeEventListener('click', start)
    }, [targets])

    useLayoutEffect(() => {
        const modal = dialog.current
        if (!open || !modal) return
        const { toolbar } = targets
        const scrollLeft = toolbar.scrollLeft
        modal.showModal()
        modal.querySelector<HTMLButtonElement>('.tour-next')?.focus()
        return () => {
            modal.close()
            toolbar.scrollLeft = scrollLeft
        }
    }, [open, targets])

    useLayoutEffect(() => {
        if (dialog.current && step) return positionStep(dialog.current, targets, step.target)
    }, [step, targets])

    if (!open) return null
    return (
        <dialog ref={dialog} className="viewer-tour" aria-labelledby="tour-heading" onCancel={event => {
            event.preventDefault()
            void close()
        }}>
            <div className="tour-spot" aria-hidden="true" />
            <div className="tour-card">
                <div className="tour-content">
                    <header>
                        <span>Viewer tutorial · {index + 1} / {steps.length}</span>
                        <button type="button" aria-label="Close tutorial" onClick={close}>×</button>
                    </header>
                    <div key={step.target} className="tour-copy" aria-live="polite">
                        <h2 id="tour-heading">{step.title}</h2>
                        {step.body}
                    </div>
                    <div className="tour-progress" aria-hidden="true">
                        {steps.map(({ target }, i) => <span key={target} className={index === i ? 'current' : ''} />)}
                    </div>
                    <footer>
                        {!last && <button type="button" onClick={close}>Skip tutorial</button>}
                        {index > 0 && <button type="button" onClick={() => setIndex(index - 1)}>Back</button>}
                        <button type="button" className="tour-next" onClick={last ? close : () => setIndex(index + 1)}>
                            {last ? 'Start exploring' : 'Next →'}
                        </button>
                    </footer>
                </div>
            </div>
        </dialog>
    )
}
