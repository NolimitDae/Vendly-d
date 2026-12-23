import { io, Socket } from 'socket.io-client';
import { freshToken } from './api';

const BASE_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:4000';

/** How long to wait before trying again when the server closes the connection (an expired login). */
const REOPEN_MS = 5000;

let socket: Socket | null = null;

/** The app's one live connection. It reconnects by itself for as long as someone is signed in. */
function getSocket(): Socket {
  // one socket until sign-out, connected or not: a second one would split listeners and joined rooms
  if (socket) return socket;
  const s = io(BASE_URL, {
    transports: ['websocket'],
    // asked again on every (re)connection, so a long session never reconnects with an expired token
    auth: (cb) => {
      freshToken().then((token) => cb({ token }), () => cb({}));
    },
    reconnectionDelay: 2000,
    reconnectionDelayMax: 15000,
  });
  // Socket.IO doesn't reconnect by itself when the server is the one that closed it
  s.on('disconnect', (reason) => {
    if (reason !== 'io server disconnect') return;
    setTimeout(async () => {
      if (socket === s && !s.connected && (await freshToken())) s.connect();
    }, REOPEN_MS);
  });
  socket = s;
  return s;
}

export const SocketService = {
  async joinRoom(conversationId: string) {
    const s = getSocket();
    s.emit('joinroom', { room_id: conversationId });
  },

  /** Leaving a chat (or the app going to the background): its new messages are pushed again. */
  leaveRoom(conversationId: string) {
    socket?.emit('leaveroom', { room_id: conversationId });
  },

  async onMessage(cb: (data: any) => void) {
    const s = getSocket();
    s.on('message', cb);
  },

  async offMessage(cb?: (data: any) => void) {
    if (!socket) return;
    if (cb) {
      socket.off('message', cb);
    } else {
      socket.off('message');
    }
  },

  /** Any other server event: conversationRead, userTyping, userStoppedTyping, pinned, quoteUpdated, connect. */
  async on(event: string, cb: (data: any) => void) {
    const s = getSocket();
    s.on(event, cb);
  },

  off(event: string, cb: (data: any) => void) {
    socket?.off(event, cb);
  },

  /** Typing indicator: the server checks we're in the conversation and tells the others. */
  async emitTyping(conversationId: string) {
    const s = getSocket();
    s.emit('typing', { conversation_id: conversationId });
  },

  async emitStopTyping(conversationId: string) {
    const s = getSocket();
    s.emit('stopTyping', { conversation_id: conversationId });
  },

  disconnect() {
    socket?.disconnect();
    socket = null;
  },
};
