import axios from 'axios'

// Relative by default so a phone that opens the laptop's address calls the same host (Vite proxies /api).
export const API_URL = import.meta.env.VITE_API_URL || '/api'

export function deviceKey() {
  try {
    let k = localStorage.getItem('deviceKey')
    if (!k) {
      k = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')
      localStorage.setItem('deviceKey', k)
    }
    return k
  } catch { return '' }
}

const api = axios.create({ baseURL: API_URL, headers: { 'Content-Type': 'application/json' }, timeout: 20000 })

api.interceptors.request.use(config => {
  const token = localStorage.getItem('token')
  if (token) config.headers.Authorization = `Bearer ${token}`
  const org = localStorage.getItem('orgId')
  if (org) config.headers['X-Org-Id'] = org
  config.headers['X-Device-Key'] = deviceKey()
  return config
})

api.interceptors.response.use(res => res, err => {
  if (err.code === 'ECONNABORTED') err.message = 'Request timed out. Check your connection.'
  const url = err.config?.url || ''
  if (err.response?.status === 401 && !url.startsWith('/auth/login') && !url.startsWith('/integrations')) {
    localStorage.removeItem('token')
    window.location.href = '/login'
  }
  if (err.response?.data?.code === 'REAUTH_REQUIRED') window.dispatchEvent(new Event('reauth-required'))
  if (!err.response && err.message === 'Network Error') err.message = 'Cannot reach the server. Check your connection.'
  return Promise.reject(err)
})

export const errorText = e => e?.response?.data?.message || e?.message || 'Something went wrong'

export async function download(path, name) {
  const res = await api.get(path, { responseType: 'blob' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(res.data)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

export default api
