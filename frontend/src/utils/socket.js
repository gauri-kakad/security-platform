import { io } from 'socket.io-client'
import { deviceKey } from './api'

let socket = null
// Empty means "same origin as the page"; Vite proxies /socket.io in development.
const SOCKET_URL = import.meta.env.VITE_SOCKET_URL || window.location.origin

export const connectSocket = token => {
  if (socket) { socket.disconnect(); socket = null }
  socket = io(SOCKET_URL, {
    auth: { token, deviceKey: deviceKey() },
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
    timeout: 20000,
  })
  socket.on('connect_error', err => console.error('[Socket] Connection error:', err.message))
  return socket
}

export const getSocket = () => socket
export const disconnectSocket = () => { socket?.disconnect(); socket = null }
export default { connectSocket, getSocket, disconnectSocket }
