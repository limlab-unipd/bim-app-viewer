import * as React from 'react'
import * as Router from 'react-router-dom'

import { InfoPage } from './viewer-components/InfoPage'
import { MenuSidebar } from './viewer-components/MenuSidebar'
import { HomePage } from './viewer-components/HomePage'
import { SurveyPage } from './viewer-components/SurveyPage'
import { ViewerStatus, type ViewerState } from './viewer-components/ViewerStatus'

const MainViewer = React.lazy(() =>
    import('./viewer-components/MainViewer').then(({ MainViewer }) => ({ default: MainViewer }))
)

function ViewerPage() {
    const [state, setState] = React.useState<ViewerState>('loading')
    return (
        <>
            <ViewerStatus state={state} />
            <React.Suspense fallback={null}>
                <MainViewer onStatus={setState} />
            </React.Suspense>
        </>
    )
}

function UrbanViewerRedirect() {
    React.useEffect(() => {
        window.location.replace('https://bim-app-viewer-urban.vercel.app');
    }, [])
    return null
}

function PageLayout() {
    const { pathname } = Router.useLocation()
    return (
        <div className={pathname === '/home' ? 'home-shell' : 'app-layout'}>
            <MenuSidebar />
            <Router.Outlet />
        </div>
    )
}

const router = Router.createBrowserRouter([
    {
        element: <PageLayout />,
        children: [
            { path: '/home', element: <HomePage /> },
            {
                path: '/',
                errorElement: <ViewerStatus state="failed" />,
                element: <ViewerPage />,
            },
            { path: '/survey', element: <SurveyPage /> },
            { path: '/info', element: <InfoPage /> },
        ],
    },
    { path: '/urban-viewer', element: <UrbanViewerRedirect /> },
])

export function App() {
    return <Router.RouterProvider router={router} />
}
