import * as React from 'react'
import * as ReactDOM from 'react-dom/client'
import * as Router from 'react-router-dom'

import { InfoPage } from './viewer-components/InfoPage'
import { MenuSidebar } from './viewer-components/MenuSidebar'
import { HomePage } from './viewer-components/HomePage'
import { SurveyPage } from './viewer-components/SurveyPage'
import * as BUI from '@thatopen/ui'
const MainViewer = React.lazy(() =>
    import('./viewer-components/MainViewer').then(({ MainViewer }) => ({ default: MainViewer }))
)

//#region REACT COMPONENTS
function UrbanViewerRedirect() {
    React.useEffect(() => {
        window.location.replace('https://bim-app-viewer-urban.vercel.app');
    }, [])
    return null
}

const rootElement = document.getElementById('app') as HTMLDivElement
const appRoot = ReactDOM.createRoot(rootElement)
BUI.Manager.init()
appRoot.render(
    <>
        <Router.BrowserRouter>
            <Router.Routes>
                <Router.Route
                    path="/home"
                    element={
                        <div className="home-shell">
                            <MenuSidebar />
                            <HomePage />
                        </div>
                    }
                />
                <Router.Route
                    path="/"
                    element={
                        <div className="app-layout">
                            <MenuSidebar />
                            <React.Suspense fallback={<div role="status">Loading viewer…</div>}>
                                <MainViewer />
                            </React.Suspense>
                        </div>
                    }
                />
                <Router.Route
                    path="/urban-viewer"
                    element={<UrbanViewerRedirect />}
                />
                <Router.Route
                    path="/survey"
                    element={
                        <div className="app-layout">
                            <MenuSidebar />
                            <SurveyPage />
                        </div>
                    }
                />
                <Router.Route
                    path="/info"
                    element={
                        <div className="app-layout">
                            <MenuSidebar />
                            <InfoPage />
                        </div>
                    }
                />
            </Router.Routes>
        </Router.BrowserRouter>
    </>
)
//#endregion
