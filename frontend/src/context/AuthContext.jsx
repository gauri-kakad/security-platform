import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react'
import api from '../utils/api'
import { connectSocket, disconnectSocket } from '../utils/socket'

const AuthContext = createContext(null)

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [memberships, setMemberships] = useState([])
  const [orgId, setOrgId] = useState(localStorage.getItem('orgId') || '')
  const [socket, setSocket] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const pickOrg = useCallback((list, preferred) => {
    const id = list.find(m => m.orgId === preferred)?.orgId || list[0]?.orgId || ''
    id ? localStorage.setItem('orgId', id) : localStorage.removeItem('orgId')
    setOrgId(id)
  }, [])

  const adopt = useCallback((data, token) => {
    if (token) localStorage.setItem('token', token)
    setUser(data.user)
    setMemberships(data.memberships || [])
    pickOrg(data.memberships || [], localStorage.getItem('orgId'))
    if (token) setSocket(connectSocket(token))
  }, [pickOrg])

  const refresh = useCallback(async () => adopt((await api.get('/auth/me')).data), [adopt])

  useEffect(() => {
    const token = localStorage.getItem('token')
    if (!token) { setLoading(false); return }
    api.get('/auth/me').then(r => adopt(r.data, token))
      .catch(e => { if (e.response?.status !== 401) setError(e.message) })
      .finally(() => setLoading(false))
  }, [adopt])

  const login = async (email, password) => { const { data } = await api.post('/auth/login', { email, password }); adopt(data, data.token) }
  const register = async body => { const { data } = await api.post('/auth/register', body); adopt(data, data.token) }
  const logout = async () => {
    await api.post('/auth/logout').catch(() => {})
    localStorage.removeItem('token'); localStorage.removeItem('orgId')
    disconnectSocket(); setSocket(null); setUser(null); setMemberships([]); setOrgId('')
  }
  const switchOrg = id => pickOrg(memberships, id)

  const membership = useMemo(() => memberships.find(m => m.orgId === orgId) || null, [memberships, orgId])

  return (
    <AuthContext.Provider value={{ user, memberships, membership, role: membership?.role, labels: membership?.labels || {}, socket, loading, error, login, register, logout, refresh, switchOrg }}>
      {children}
    </AuthContext.Provider>
  )
}

export const useAuth = () => useContext(AuthContext)
