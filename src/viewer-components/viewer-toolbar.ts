import './viewer-toolbar.css'

const groups = [
    ['Visibility', 'tabler:eye'],
    ['Scene', 'tabler:world-cog'],
    ['Panels', 'tabler:layout-sidebar'],
] as const

function createGroup(toolbar: HTMLElement, label: string, icon: string) {
    const section = toolbar.querySelector<HTMLElement>(`bim-toolbar-section[label="${label}"]`)!
    const trigger = document.createElement('bim-button')
    trigger.className = 'toolbar-trigger'
    trigger.setAttribute('icon', icon)
    trigger.setAttribute('role', 'button')
    trigger.setAttribute('aria-label', label)
    trigger.setAttribute('aria-expanded', 'false')
    trigger.tabIndex = 0

    // Keep the original BIM buttons and their listeners, including the tour shortcut.
    const actions = document.createElement('div')
    actions.className = 'toolbar-actions'
    actions.id = 'toolbar-' + label.toLowerCase()
    actions.setAttribute('role', 'group')
    actions.setAttribute('aria-label', label)
    trigger.setAttribute('aria-controls', actions.id)
    for (const button of section.querySelectorAll<HTMLElement>('bim-button')) {
        button.tabIndex = 0
        button.setAttribute('role', 'button')
        if (!button.hasAttribute('aria-label')) button.setAttribute('aria-label', button.getAttribute('tooltip-title')!)
    }
    actions.append(...section.children)
    section.append(trigger, actions)
    return { section, trigger, actions, motion: [] as Animation[] }
}

type Group = ReturnType<typeof createGroup>

const groupDuration = 300
const timing = { duration: groupDuration, easing: 'cubic-bezier(.35, 0, .2, 1)' }

function stopMotion({ actions, motion }: Group) {
    for (const animation of motion) animation.cancel()
    motion.length = 0
    actions.classList.remove('gathering')
    actions.inert = false
}

function animateGroup(group: Group, collapsing: boolean) {
    const { actions, trigger, motion } = group
    stopMotion(group)
    // Keep the outgoing row visible above the new trigger without affecting layout.
    actions.classList.toggle('gathering', collapsing)
    actions.inert = collapsing
    const center = actions.offsetWidth / 2
    for (const button of actions.querySelectorAll<HTMLElement>('bim-button')) {
        const dx = center - button.offsetLeft - button.offsetWidth / 2
        const spread = { transform: 'translateX(0) scale(1)', opacity: 1 }
        const stacked = { transform: `translateX(${dx}px) scale(.45)`, opacity: 0 }
        motion.push(button.animate(collapsing ? [spread, stacked] : [stacked, spread], { ...timing, fill: 'both' }))
    }
    if (collapsing) {
        motion.push(trigger.animate([
            { opacity: 0, transform: 'scale(.5)' },
            { opacity: 0, transform: 'scale(.5)', offset: .25 },
            { opacity: 1, transform: 'scale(1)' },
        ], timing))
    }
    const last = motion.at(-1)!
    last.onfinish = () => {
        if (motion.includes(last)) stopMotion(group)
    }
}

// Measure relative to the strip center so dragging a panel doesn't add its
// own displacement to the movement of the neighboring sections.
function sectionCenters(strip: HTMLElement, sections: Element[]) {
    const bounds = strip.getBoundingClientRect()
    return sections.map(section => {
        const rect = section.getBoundingClientRect()
        return rect.left + rect.width / 2 - bounds.left - bounds.width / 2
    })
}

function setupMenus(groups: Group[], toolbar: HTMLElement, signal: AbortSignal) {
    let current: Group | undefined
    let timeout: number | undefined

    function close() {
        clearTimeout(timeout)
        if (!current) return
        const { trigger, actions } = current
        current = undefined
        trigger.setAttribute('aria-expanded', 'false')
        if (actions.isConnected) actions.hidePopover()
    }

    function open(group: Group) {
        clearTimeout(timeout)
        if (group === current || !group.section.classList.contains('compact')) return
        close()
        current = group
        stopMotion(group)
        const { section, trigger, actions } = group
        section.getAnimations().find(animation => animation.id === 'toolbar-shift')?.cancel()
        const rect = section.getBoundingClientRect()
        actions.style.setProperty('--menu-top', rect.bottom + 'px')
        actions.style.setProperty('--menu-left', rect.left + rect.width / 2 + 'px')
        actions.classList.add('animated')
        actions.showPopover()
        actions.classList.toggle('scrollable', actions.scrollHeight > actions.clientHeight)
        trigger.setAttribute('aria-expanded', 'true')
    }

    for (const group of groups) {
        const { section, trigger, actions } = group
        section.addEventListener('pointerenter', event => {
            if (event.pointerType === 'mouse') open(group)
        })
        section.addEventListener('pointerleave', event => {
            if (event.pointerType === 'mouse' && group === current) timeout = window.setTimeout(close, 150)
        })
        trigger.addEventListener('click', event => {
            if (current === group && event.pointerType !== 'mouse') close()
            else open(group)
        })
        trigger.addEventListener('keydown', event => {
            if (!['Enter', ' ', 'ArrowDown'].includes(event.key)) return
            event.preventDefault()
            open(group)
            actions.querySelector<HTMLElement>('bim-button')?.focus()
        })
        actions.addEventListener('click', () => {
            if (current === group) close()
        })
        actions.addEventListener('keydown', event => {
            if (event.defaultPrevented || !['Enter', ' '].includes(event.key)) return
            event.preventDefault()
            if (event.target instanceof HTMLElement) event.target.click()
        })
        section.addEventListener('focusout', event => {
            if (current === group && !section.contains(event.relatedTarget as Node | null)) close()
        })
    }

    document.addEventListener('pointerdown', event => {
        if (current && !event.composedPath().includes(current.section)) close()
    }, { signal, capture: true })
    document.addEventListener('keydown', event => {
        if (current && event.key === 'Escape') {
            current.trigger.focus()
            close()
        }
    }, { signal })
    toolbar.addEventListener('scroll', close, { signal })
    window.addEventListener('resize', close, { signal })
    signal.addEventListener('abort', close, { once: true })
    return close
}

export function setupViewerToolbar(toolbar: HTMLElement, signal: AbortSignal) {
    const slot = document.createElement('div')
    slot.className = 'viewer-toolbar-slot'
    slot.append(toolbar)
    const strip = toolbar.querySelector<HTMLElement>('.toolbar-sections')!
    const sections = Array.from(strip.children)
    const menus = groups.map(([label, icon]) => createGroup(toolbar, label, icon))
    const close = setupMenus(menus, toolbar, signal)

    function compact(group: Group, value: boolean) {
        // A pending popover exit transition would distort the expanded width.
        group.actions.classList.remove('animated')
        group.section.classList.toggle('compact', value)
        group.actions.popover = value ? 'manual' : null
    }

    // Measure the actual controls once per content change, not on every drag frame.
    let thresholds: number[] = []
    let twoRows = 0
    function measure() {
        strip.style.width = ''
        menus.forEach(menu => compact(menu, false))
        thresholds = [strip.offsetWidth]
        if (typeof toolbar.showPopover === 'function') {
            for (const menu of menus) {
                compact(menu, true)
                thresholds.push(strip.offsetWidth)
            }
        }

        // Find the narrowest two rows that keep all sections in their original order.
        const widths = sections.map(section => section.getBoundingClientRect().width)
        const total = widths.reduce((a, b) => a + b, 0)
        let first = 0
        twoRows = total
        for (const width of widths) {
            first += width
            twoRows = Math.min(twoRows, Math.max(first, total - first))
        }
        twoRows = Math.ceil(twoRows)
    }

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let previousCount: number | undefined
    let previousWidth = 0
    function fit() {
        const available = slot.clientWidth
        if (!available || (available === previousWidth && thresholds.length)) return
        previousWidth = available
        close()
        if (!thresholds.length) measure()
        const count = thresholds.findIndex(width => width <= available)
        const collapsed = count < 0 ? thresholds.length - 1 : count
        const previous = previousCount ?? collapsed
        const changed = previous !== collapsed
        const animate = changed && !reducedMotion.matches && !document.querySelector('.viewer-tour[open]')
        const before = animate && count >= 0 && !strip.style.width ? sectionCenters(strip, sections) : null
        menus.forEach((menu, i) => compact(menu, i < collapsed))
        strip.style.width = count < 0 ? twoRows + 'px' : ''
        toolbar.classList.toggle('scrollable', count < 0 && twoRows > available)
        if (changed) {
            for (const section of sections) {
                section.getAnimations().find(animation => animation.id === 'toolbar-shift')?.cancel()
            }
            if (before) {
                sectionCenters(strip, sections).forEach((center, i) => {
                    const dx = before[i] - center
                    if (Math.abs(dx) < 1) return
                    sections[i].animate([{ translate: dx + 'px' }, { translate: '0px' }],
                        { ...timing, id: 'toolbar-shift' })
                })
            }
            menus.forEach((menu, i) => {
                if ((i < previous) === (i < collapsed)) return
                if (animate) animateGroup(menu, i < collapsed)
                else stopMotion(menu)
            })
        }
        previousCount = collapsed
    }

    // Changing rows also changes the grid's height. Defer writes out of the
    // observer's delivery cycle and coalesce resize events during panel drags.
    let frame = 0
    const observer = new ResizeObserver(entries => {
        if (entries.some(entry => entry.target !== slot)) thresholds = []
        cancelAnimationFrame(frame)
        frame = requestAnimationFrame(fit)
    })
    observer.observe(slot)
    // Group widths change as part of fit itself. Observing those would close
    // a menu opened while its buttons are still gathering.
    for (const section of sections) {
        if (!menus.some(menu => menu.section === section)) observer.observe(section)
    }
    signal.addEventListener('abort', () => {
        cancelAnimationFrame(frame)
        observer.disconnect()
        menus.forEach(stopMotion)
    }, { once: true })
    return slot
}
