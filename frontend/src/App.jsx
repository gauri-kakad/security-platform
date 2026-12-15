import React from 'react'
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { Toaster } from 'react-hot-toast'
import { AuthProvider, useAuth } from './context/AuthContext'
import Shell from './components/Shell'
import { Loading, ErrorState } from './components/ui'
import { Login, Register, Join } from './pages/Auth'
import Overview from './pages/Overview'
import { Attendance, SessionRoom } from './pages/Attendance'
import Verify from './pages/Verify'
import { History, Roster, Privacy } from './pages/Personal'
import { Observatory, Threats } from './pages/Security'
import { Incidents, Incident } from './pages/Incidents'
import Research from './pages/Research'
import Reports from './pages/Reports'
import Admin from './pages/Admin'

function Private({ children, roles }) {
  const { user, membership, role, loading, error } = useAuth()
  const location = useLocation()
  if (loading) return <Loading />
  if (error) return <ErrorState message={error} retry={() => window.location.reload()} />
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />
  if (!membership) return <Join />
  if (roles && !roles.includes(role)) return <Navigate to="/" replace />
  return <Shell>{children}</Shell>
}

function Public({ children }) {
  const { user, loading } = useAuth()
  const location = useLocation()
  if (loading) return <Loading />
  return user ? <Navigate to={location.state?.from || '/'} replace /> : children
}

const MANAGE = ['admin', 'creator']
const SECURITY = ['admin', 'analyst']
const page = (path, el, roles) => <Route key={path} path={path} element={<Private roles={roles}>{el}</Private>} />

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Toaster position="bottom-right" toastOptions={{ style: { background: '#fffdf9', color: '#26333f', border: '1px solid #e6e0d4', fontSize: 14 } }} />
        <Routes>
          <Route path="/login" element={<Public><Login /></Public>} />
          <Route path="/register" element={<Public><Register /></Public>} />
          <Route path="/join" element={<Private><Join /></Private>} />
          <Route path="/join/:code" element={<Private><Join /></Private>} />
          {page('/', <Overview />)}
          {page('/attendance', <Attendance />, ['admin', 'creator', 'participant'])}
          {page('/attendance/verify/:sessionId', <Verify />)}
          {page('/attendance/:sessionId', <SessionRoom />, MANAGE)}
          {page('/history', <History />)}
          {page('/roster', <Roster />, ['creator'])}
          {page('/privacy', <Privacy />)}
          {page('/devices', <Observatory />, SECURITY)}
          {page('/threats', <Threats />, SECURITY)}
          {page('/incidents', <Incidents />, SECURITY)}
          {page('/incidents/:id', <Incident />, SECURITY)}
          {page('/research', <Research />, ['admin', 'analyst', 'creator'])}
          {page('/reports', <Reports />, ['admin', 'analyst', 'creator'])}
          {page('/admin', <Admin />, ['admin'])}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  )
}
