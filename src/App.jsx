// Every route. Who you are decides which app you get: office staff the full system, field employees the field app,
// crew leads the crew portal. Screens load the first time they're opened.
import { Suspense } from 'react'
import { Navigate, Route, Routes, useParams } from 'react-router-dom'
import { useSession } from './lib/session'
import { configured } from './lib/supabase'
import { lazyPage } from './lib/lazyPage'
import { APP_NAME } from './lib/constants'
import { OfficeShell, PortalShell } from './components/Shell'
import { Intelligence } from './pages/Intelligence'
import { MasterSchedule } from './pages/MasterSchedule'
import { ChangeOrdersAll, InspectionsAll } from './pages/Overviews'
import { Renewals } from './pages/Renewals'
import { Signatures } from './pages/Signatures'
import { History } from './pages/History'
import { OfflineBar } from './components/OfflineBar'
import { ScreenBoundary } from './components/ScreenBoundary'
import { Purchasing, PurchaseOrder } from './pages/Purchasing'
import { Service, ServiceCall } from './pages/Service'
import { Safety } from './pages/Safety'
import { BrandHead, Icon } from './components/ui'
import { AuthPage, Welcome, ResetPassword } from './pages/Auth'

const P = (load, name) => lazyPage(load, name)
const Dashboard = P(() => import('./pages/Dashboard'), 'Dashboard')
const Leads = P(() => import('./pages/Leads'), 'Leads')
const LeadDetail = P(() => import('./pages/LeadDetail'), 'LeadDetail')
const Customers = P(() => import('./pages/Customers'), 'Customers')
const CustomerDetail = P(() => import('./pages/Customers'), 'CustomerDetail')
const Estimates = P(() => import('./pages/Estimates'), 'Estimates')
const EstimateEditor = P(() => import('./pages/EstimateEditor'), 'EstimateEditor')
const Jobs = P(() => import('./pages/Jobs'), 'Jobs')
const JobDetail = P(() => import('./pages/JobDetail'), 'JobDetail')
const Board = P(() => import('./pages/Board'), 'Board')
const WorkOrders = P(() => import('./pages/WorkOrders'), 'WorkOrders')
const WorkOrderDetail = P(() => import('./pages/WorkOrderDetail'), 'WorkOrderDetail')
const Crews = P(() => import('./pages/Crews'), 'Crews')
const CrewDetail = P(() => import('./pages/CrewDetail'), 'CrewDetail')
const Payables = P(() => import('./pages/Payables'), 'Payables')
const Billing = P(() => import('./pages/Billing'), 'Billing')
const Financials = P(() => import('./pages/Financials'), 'Financials')
const PayApp = P(() => import('./pages/PayApp'), 'PayApp')
const Time = P(() => import('./pages/Time'), 'Time')
const Settings = P(() => import('./pages/Settings'), 'Settings')
const Sign = P(() => import('./pages/Sign'), 'Sign')
const Inventory = P(() => import('./pages/Inventory'), 'Inventory')
const Locations = P(() => import('./pages/Locations'), 'Locations')
const Messages = P(() => import('./pages/Messages'), 'Messages')
const Portal = P(() => import('./pages/Portal'), 'Portal')
const Select = P(() => import('./pages/Select'), 'Select')
const CrewHome = P(() => import('./pages/crew/CrewPortal'), 'CrewHome')
const CrewWorkOrder = P(() => import('./pages/crew/CrewWorkOrder'), 'CrewWorkOrder')
const CrewPay = P(() => import('./pages/crew/CrewPortal'), 'CrewPay')
const CrewCompliance = P(() => import('./pages/crew/CrewCompliance'), 'CrewCompliance')
const FieldHome = P(() => import('./pages/field/Field'), 'FieldHome')
const FieldTime = P(() => import('./pages/field/Field'), 'FieldTime')
const FieldJob = P(() => import('./pages/field/Field'), 'FieldJob')
const FieldService = P(() => import('./pages/field/Field'), 'FieldService')
const WalkPage = P(() => import('./pages/WalkPage'), 'WalkPage')
const Takeoff = P(() => import('./pages/Takeoff'), 'Takeoff')

const Wait = () => <div className="page"><p className="muted">Loading…</p></div>
// A screen opened for one record starts fresh when the record in the address changes (no state carried from the last one).
const ById = ({ C }) => { const { id } = useParams(); return <C key={id} /> }

export default function App() {
  return (
    <ScreenBoundary><Suspense fallback={<Wait />}>
      <Routes>
        <Route path="/sign/:token" element={<Sign />} />
        <Route path="/portal/:token" element={<Portal />} />
        <Route path="/select/:token" element={<Select />} />
        <Route path="/reset" element={<ResetPassword />} />
        <Route path="*" element={<Gate />} />
      </Routes>
    </Suspense></ScreenBoundary>
  )
}

function Gate() {
  const s = useSession()
  if (!configured) {
    return <div className="auth"><BrandHead /><div className="card"><h1>{APP_NAME}</h1><p className="muted">This build isn’t connected to a database yet. Set VITE_SUPABASE_URL and VITE_SUPABASE_KEY (see .env.example) and rebuild.</p></div></div>
  }
  if (s.loading) return <Wait />
  if (s.error && !s.user) return <div className="auth"><div className="card"><h2>Couldn’t load your account</h2><p className="muted">{s.error}</p><button className="btn" onClick={s.reload}>Try again</button></div></div>
  if (!s.user) return <AuthPage />
  if (!s.profile) return <Welcome />
  if (s.role === 'crew_lead') return <CrewApp />
  if (s.role === 'employee') return <FieldApp />
  return <OfficeApp />
}

// Wraps a screen so only the listed roles reach it (the database refuses the data anyway).
function Only({ roles, children }) {
  const s = useSession()
  return roles.includes(s.role) ? children : <div className="page"><div className="empty"><h2>Not available</h2><p>Your role doesn’t include this screen.</p></div></div>
}

function OfficeApp() {
  return (
    <OfficeShell>
      <ScreenBoundary><Suspense fallback={<Wait />}>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/leads" element={<Only roles={['owner', 'estimator', 'pm']}><Leads /></Only>} />
          <Route path="/leads/:id" element={<Only roles={['owner', 'estimator', 'pm']}><ById C={LeadDetail} /></Only>} />
          <Route path="/customers" element={<Customers />} />
          <Route path="/customers/:id" element={<ById C={CustomerDetail} />} />
          <Route path="/estimates" element={<Only roles={['owner', 'estimator', 'pm', 'accounting']}><Estimates /></Only>} />
          <Route path="/estimates/:id" element={<Only roles={['owner', 'estimator', 'pm', 'accounting']}><ById C={EstimateEditor} /></Only>} />
          <Route path="/jobs" element={<Jobs />} />
          <Route path="/jobs/:id" element={<ById C={JobDetail} />} />
          <Route path="/board" element={<Only roles={['owner', 'pm', 'scheduler', 'accounting']}><Board /></Only>} />
          <Route path="/work-orders" element={<Only roles={['owner', 'pm', 'scheduler', 'accounting']}><WorkOrders /></Only>} />
          <Route path="/work-orders/:id" element={<Only roles={['owner', 'pm', 'scheduler', 'accounting']}><ById C={WorkOrderDetail} /></Only>} />
          <Route path="/ask" element={<Intelligence />} />
          <Route path="/change-orders" element={<Only roles={['owner', 'estimator', 'pm', 'accounting']}><ChangeOrdersAll /></Only>} />
          <Route path="/inspections" element={<InspectionsAll />} />
          <Route path="/safety" element={<Only roles={['owner', 'pm', 'scheduler', 'accounting']}><Safety /></Only>} />
          <Route path="/service" element={<Only roles={['owner', 'pm', 'scheduler', 'accounting']}><Service /></Only>} />
          <Route path="/service/:id" element={<Only roles={['owner', 'pm', 'scheduler', 'accounting']}><ById C={ServiceCall} /></Only>} />
          <Route path="/purchasing" element={<Only roles={['owner', 'pm', 'scheduler', 'accounting']}><Purchasing /></Only>} />
          <Route path="/purchasing/:id" element={<Only roles={['owner', 'pm', 'scheduler', 'accounting']}><ById C={PurchaseOrder} /></Only>} />
          <Route path="/signatures" element={<Only roles={['owner', 'pm', 'estimator', 'accounting']}><Signatures /></Only>} />
          <Route path="/inventory" element={<Only roles={['owner', 'pm', 'scheduler', 'accounting']}><Inventory /></Only>} />
          <Route path="/locations" element={<Only roles={['owner', 'pm', 'scheduler']}><Locations /></Only>} />
          <Route path="/messages" element={<Only roles={['owner', 'pm', 'estimator', 'scheduler', 'accounting']}><Messages /></Only>} />
          <Route path="/history" element={<Only roles={['owner', 'accounting']}><History /></Only>} />
          <Route path="/renewals" element={<Only roles={['owner', 'pm', 'scheduler', 'accounting']}><Renewals /></Only>} />
          <Route path="/schedule" element={<Only roles={['owner', 'pm', 'scheduler', 'accounting']}><MasterSchedule /></Only>} />
          <Route path="/crews" element={<Only roles={['owner', 'pm', 'scheduler', 'accounting']}><Crews /></Only>} />
          <Route path="/crews/:id" element={<Only roles={['owner', 'pm', 'scheduler', 'accounting']}><ById C={CrewDetail} /></Only>} />
          <Route path="/payables" element={<Only roles={['owner', 'pm', 'accounting']}><Payables /></Only>} />
          <Route path="/financials" element={<Only roles={['owner', 'pm', 'accounting']}><Financials /></Only>} />
          <Route path="/billing" element={<Only roles={['owner', 'pm', 'accounting']}><Billing /></Only>} />
          <Route path="/pay-apps/:id" element={<Only roles={['owner', 'pm', 'accounting']}><ById C={PayApp} /></Only>} />
          <Route path="/takeoff/:id" element={<Only roles={['owner', 'estimator', 'pm', 'scheduler', 'accounting']}><ById C={Takeoff} /></Only>} />
          <Route path="/time" element={<Only roles={['owner', 'pm', 'scheduler', 'accounting']}><Time /></Only>} />
          <Route path="/settings" element={<Only roles={['owner']}><Settings /></Only>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense></ScreenBoundary>
    </OfficeShell>
  )
}

function CrewApp() {
  const tabs = [['/crew', 'Today', Icon.hardhat], ['/crew/pay', 'Earnings', Icon.fees], ['/crew/compliance', 'Documents', Icon.file]]
  return (
    <PortalShell tabs={tabs}>
      <ScreenBoundary><Suspense fallback={<Wait />}>
        <Routes>
          <Route path="/crew" element={<CrewHome />} />
          <Route path="/crew/work-orders/:id" element={<ById C={CrewWorkOrder} />} />
          <Route path="/crew/work-orders/:id/walk" element={<ById C={WalkPage} />} />
          <Route path="/crew/pay" element={<CrewPay />} />
          <Route path="/crew/compliance" element={<CrewCompliance />} />
          <Route path="/crew/takeoff/:id" element={<ById C={Takeoff} />} />
          <Route path="*" element={<Navigate to="/crew" replace />} />
        </Routes>
      </Suspense></ScreenBoundary>
    </PortalShell>
  )
}

function FieldApp() {
  const tabs = [['/field', 'Today', Icon.calendar], ['/field/time', 'Time', Icon.history]]
  return (
    <PortalShell tabs={tabs}>
      <OfflineBar />
      <ScreenBoundary><Suspense fallback={<Wait />}>
        <Routes>
          <Route path="/field" element={<FieldHome />} />
          <Route path="/field/time" element={<FieldTime />} />
          <Route path="/field/jobs/:id" element={<ById C={FieldJob} />} />
          <Route path="/field/service/:id" element={<ById C={FieldService} />} />
          <Route path="/field/jobs/:id/walk" element={<ById C={WalkPage} />} />
          <Route path="/field/takeoff/:id" element={<ById C={Takeoff} />} />
          <Route path="*" element={<Navigate to="/field" replace />} />
        </Routes>
      </Suspense></ScreenBoundary>
    </PortalShell>
  )
}
