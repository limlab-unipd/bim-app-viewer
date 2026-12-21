import * as React from 'react';
import * as BUI from '@thatopen/ui';
import { useNavigate, useLocation } from 'react-router-dom';

const letterDelayMs = 40
const letterFadeMs = 120

function SidebarTitles({ page }: { page: string }) {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const [title, setTitle] = React.useState(page)
    const [visible, setVisible] = React.useState(0)
    const current = reducedMotion ? page : title
    const words = current === '' ? ['viewer', 'costs'] : [current]
    const letterCount = words[0].length

    React.useEffect(() => {
        const leaving = title !== page
        if (reducedMotion || (!leaving && visible === letterCount)) return

        // Keep the outgoing text mounted until its last letter finishes fading.
        const switching = leaving && visible === 0
        const delay = switching ? letterFadeMs : visible === 0 ? 0 : letterDelayMs
        let frame = 0
        const timer = window.setTimeout(() => {
            frame = requestAnimationFrame(() => {
                if (switching) setTitle(page)
                else setVisible(count => count + (leaving ? -1 : 1))
            })
        }, delay)
        return () => {
            window.clearTimeout(timer)
            cancelAnimationFrame(frame)
        }
    }, [page, title, visible, letterCount, reducedMotion])

    return (
        <div className="sidebar-titles">
            {words.map((word, position) => (
                <h1 key={position} className="sidebar-title" aria-label={word}>
                    {Array.from(word, (letter, index) => (
                        <span key={index} aria-hidden="true" style={{
                            opacity: reducedMotion || index < visible ? 1 : 0,
                            transitionDuration: reducedMotion ? '0ms' : letterFadeMs + 'ms',
                        }}>
                            {letter}
                        </span>
                    ))}
                </h1>
            ))}
        </div>
    )
}

export function MenuSidebar() {
    const navigate = useNavigate()
    const { pathname } = useLocation()
    const page = pathname.slice(1)
    const toolbarHost = React.useRef<HTMLDivElement>(null)

    React.useEffect(() => {
        const goTo = (path: string) => navigate(path, {
            viewTransition: !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
        })

        const toolbar = BUI.Component.create<BUI.Toolbar>(() => {
            return BUI.html`
                <bim-toolbar style="background-color:transparent; border:none; position:absolute; top:50%; left:50%; transform:translate(-50%, -50%)" vertical>
                    <bim-toolbar-section label="Sidebar">
                        <bim-button
                            id='Home'
                            icon="ic:round-home"
                            tooltip-title="Home"
                            style="display:flex; min-width:2.5rem; min-height:2.5rem; align-items:center; justify-content:center"
                            @click=${() => {
                                goTo('/home');
                            }}>
                        </bim-button>
                        <bim-button
                            id='Viewer'
                            icon="ph:cube-focus-bold"
                            tooltip-title="Costs Viewer"
                            style="display:flex; min-width:2.5rem; min-height:2.5rem; align-items:center; justify-content:center"
                            @click=${() => {
                                goTo('/');
                            }}>
                        </bim-button>
                        <bim-button
                            id='Urban-Viewer'
                            icon="fluent:city-24-regular"
                            tooltip-title="Urban Viewer"
                            style="display:flex; min-width:2.5rem; min-height:2.5rem; align-items:center; justify-content:center"
                            @click=${() => {
                                navigate('/urban-viewer');
                            }}>
                        </bim-button>
                        <bim-button
                            id='Survey'
                            icon="wpf:survey"
                            tooltip-title="Survey"
                            style="display:flex; min-width:2.5rem; min-height:2.5rem; align-items:center; justify-content:center"
                            @click=${() => {
                                goTo('/survey');
                            }}>
                        </bim-button>
                        <bim-button
                            id='Info'
                            icon="akar-icons:info-fill"
                            tooltip-title="Info"
                            style="display:flex; min-width:2.5rem; min-height:2.5rem; align-items:center; justify-content:center"
                            @click=${() => {
                                goTo('/info');
                            }}>
                        </bim-button>
                    </bim-toolbar-section>
                </bim-toolbar>
            `;
        });

        toolbarHost.current?.replaceChildren(toolbar)
        return () => toolbar.remove()
    }, [navigate])

    return (
        <div
            id="menu-sidebar-div"
            style={{
                height: '100%',
                width: '100%',
                margin: '0px',
                backgroundColor: pathname === '/' ? 'var(--background)'
                    : page === 'home' ? 'transparent' : 'var(--page-background)',
                position: 'relative',
                zIndex: 10,
            }}
        >
            <SidebarTitles page={page} />
            <div ref={toolbarHost} />
        </div>
    );
}
