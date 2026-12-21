import { version } from '../../package.json'

const contacts = [
    { label: 'Mail', icon: 'andrsrxn:mail-at', href: 'mailto:ygor.fasanella@phd.unipd.it' },
    { label: 'LinkedIn', icon: 'akar-icons:linkedin-box-fill', href: 'https://www.linkedin.com/in/ygor-fasanella' },
    { label: 'GitHub', icon: 'mdi:github', href: 'https://github.com/limlab-unipd/bim-app-viewer' },
    { label: 'CV', icon: 'bi:person-fill-check', href: 'https://ygorfasanella.vercel.app' },
]

export function InfoPage() {
    return (
        <div
            style={{
                flex: 1,
                padding: "2rem",
                overflowY: "auto",
                fontFamily: "Arial, sans-serif",
                backgroundColor: 'var(--page-background)',
                color: "#333",
            }}
            >

        <header style={{ textAlign: "center", marginBottom: "2rem" }}>
            <h1 className="pages-header">INFO</h1>
            <p className="info-version">v{version}</p>
        </header>

        <div style={{display:'grid', gridTemplateColumns:'1.5fr 1fr', gap:'2rem'}}>
            <div style={{display:'flex', flexDirection:'column', gap:'2rem'}}>
                <section className="info-card" style={{ animationDelay: '90ms' }}>
                    <h2 className="info-card-title">The project</h2>
                    <p className="info-card-description">
                        The project focuses on the development of an interactive system for <b>advanced data visualization</b> in an <b>openBIM</b> (Building Information Modeling) environment.
                        Based on the open <b>IFC (Industry Foundation Classes)</b> standard and the libraries provided by <b>That Open Company</b>, the system enables the exploration and 
                        analysis of three-dimensional information models directly in the browser.
                    </p>
                    <p className="info-card-description">
                        <b>Visualization</b> represents the core of the project: it is not merely a tool for geometric representation, but a means to <b>interpret</b>, <b>understand</b>, 
                        and <b>communicate</b> the technical and semantic information embedded in the IFC model. The interface is designed to make complex data easily readable, 
                        allowing smooth navigation and direct interaction with the model’s elements.
                    </p>
                    <p className="info-card-description">
                        The main goal is to demonstrate how <b>visual representation</b> can become a channel for <b>knowledge</b> and <b>collaboration</b>, supporting more informed decision-making 
                        processes and ensuring greater transparency in the management of information throughout the lifecycle of a built asset.
                    </p>
                </section>
                <div style={{display:'grid', gridTemplateColumns:'1fr 1fr', gap:'2rem'}}>
                    <section className="info-card" style={{ animationDelay: '200ms' }}>
                        <h2 className="info-card-title">Costs viewer</h2>
                        <p className="info-card-description">
                            <b>Cost information</b> plays a decisive role throughout the entire lifecycle of an architectural or infrastructural project, influencing design decisions, 
                            construction planning, and long-term asset management. Yet, despite the spread of BIM workflows, the integration and distribution of cost data within IFC models remain limited: 
                            many platforms support only basic structures and offer few intuitive tools for visualizing economic information through charts or tables.
                        </p>
                        <p className="info-card-description">
                            The cost viewer addresses this gap by <b>combining numerical data with an interactive visual layer</b>. Users can explore model elements, analyze cost categories, 
                            and understand <b>economic impacts</b> through dynamic highlighting, filtering, and direct linkage between IFC objects and their associated cost attributes. 
                            This enhances clarity and supports decision-making more effectively than traditional 5D cost representations.
                        </p>
                    </section>
                    <section className="info-card" style={{ animationDelay: '310ms' }}>
                        <h2 className="info-card-title">Urban viewer</h2>
                        <p className="info-card-description">
                            <b>Environmental and GIS data</b> are increasingly central to understanding how cities evolve and how impacts are distributed across territory, infrastructure, and individual buildings. 
                            However, despite advances in digital urban analytics, these datasets often remain disconnected from BIM and IFC-based workflows.
                        </p>
                        <p className="info-card-description">
                            The <b>urban viewer</b> provides a coherent <b>multiscale framework</b> for examining environmental impacts and population indicators across different spatial resolutions. Its structure is built on 
                            a hierarchy of <b>Urban Visualization Levels</b>, enabling a smooth transition from the city as a whole down to the individual components of IFC-based building models.
                        </p>
                        <p className="info-card-description">
                            By integrating these scales into a unified system, the viewer creates a continuous workflow that links <b>macro</b>-level urban patterns with <b>micro</b>-level BIM semantics, allowing users to pinpoint 
                            where environmental burdens arise and how they relate to specific elements of the built environment.
                        </p>
                    </section>
                </div>
            </div>

            <div style={{display:'flex', flexDirection:'column', gap:'2rem'}}>
                <section className="info-card" style={{ animationDelay: '420ms' }}>
                    <h2 className="info-card-title">About me</h2>
                    <p className="info-card-description">
                        <b>Ygor Fasanella</b> is a Building Engineer and a PhD candidate at the University of Padua, Department of Civil, Environmental and Architectural Engineering (ICEA).
                        His research focuses on <b>data visualization</b> in the <b>Architecture, Engineering and Construction (AEC)</b> sector, with particular attention 
                        to <b>BIM-based methodologies</b>, <b>interoperability</b>, and <b>open standards</b>.
                    </p>
                    <p className="info-card-description">
                        He is particularly interested in <b>BIM</b>, <b>openBIM</b>, <b>IFC standards</b>, and <b>digital technologies for the built environment</b>.
                        His work also involves <b>Virtual Reality</b> and <b>Common Data Environments (CDE)</b>, focusing on making complex information 
                        more accessible, interactive, and collaborative.
                    </p>
                </section>
                <section className="info-card" style={{ animationDelay: '530ms' }}>
                    <h2 className="info-card-title">Contacts</h2>
                    <div id="contacts">
                        {contacts.map(({ label, icon, href }) => (
                            <a
                                key={href}
                                href={href}
                                title={href.replace(/^mailto:/, '')}
                                target={href.startsWith('https:') ? '_blank' : undefined}
                                rel="noopener noreferrer"
                            >
                                <bim-icon icon={icon} aria-hidden="true" />
                                {label}
                            </a>
                        ))}
                    </div>
                </section>
            </div>
        </div>


        </div>
    );
}
