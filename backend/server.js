'use strict';

require('dotenv').config();

const crypto = require('crypto');
const express = require('express');
const http = require('http');
const cors = require('cors');
const { Server } = require('socket.io');

// ---------------------------------------------------------------------------
// Configuration (from environment variables with safe free-tier defaults)
// ---------------------------------------------------------------------------
const PORT = parseInt(process.env.PORT || '3000', 10);
const CORS_ORIGINS_RAW = process.env.CORS_ORIGINS || '*';

/**
 * Parse CORS_ORIGINS into exact origin strings or wildcard matchers
 * (e.g., https://camlu.vercel.app or https://*.vercel.app).
 */
function parseAllowedOrigins(raw) {
  if (!raw || raw.trim() === '*') return '*';

  return raw
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean)
    .map((pattern) => {
      if (!pattern.includes('*')) {
        return { type: 'exact', value: pattern };
      }
      const escaped = pattern
        .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '[^/]+');
      return { type: 'regex', regex: new RegExp(`^${escaped}$`) };
    });
}

const ALLOWED_ORIGINS = parseAllowedOrigins(CORS_ORIGINS_RAW);

function isOriginAllowed(origin) {
  if (!origin || ALLOWED_ORIGINS === '*') return true;
  const normalized = origin.replace(/\/+$/, '');
  return ALLOWED_ORIGINS.some((rule) =>
    rule.type === 'exact' ? rule.value === normalized : rule.regex.test(normalized)
  );
}

const BAN_THRESHOLD = parseInt(process.env.BAN_THRESHOLD || '3', 10);
const BAN_WINDOW_MS = parseInt(process.env.BAN_WINDOW_MINUTES || '30', 10) * 60 * 1000;
const BAN_DURATION_MS = parseInt(process.env.BAN_DURATION_MINUTES || '60', 10) * 60 * 1000;
const MATCH_RATE_LIMIT_MS = parseInt(process.env.MATCH_RATE_LIMIT_MS || '1200', 10);
const MAX_CONNECTIONS_PER_IP = parseInt(process.env.MAX_CONNECTIONS_PER_IP || '6', 10);
const CHAT_RATE_WINDOW_MS = 3000;
const CHAT_RATE_MAX_MSGS = 6;
const MAX_MESSAGE_LENGTH = 500;
const RECENT_PARTNER_COOLDOWN_MS = 3500;

const ALLOWED_MODES = new Set(['video', 'text']);
const ALLOWED_GENDERS = new Set(['any', 'male', 'female', 'other']);
const ALLOWED_REPORT_REASONS = new Set(['nudity', 'harassment', 'spam', 'underage', 'other']);

/**
 * Build WebRTC ICE server list from environment variables.
 * Defaults to Google's free public STUN servers, with optional TURN credentials.
 */
function buildIceServers() {
  const stunRaw =
    process.env.ICE_STUN_URLS ||
    'stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302';

  const iceServers = stunRaw
    .split(',')
    .map((url) => url.trim())
    .filter(Boolean)
    .map((urls) => ({ urls }));

  if (process.env.TURN_URL && process.env.TURN_USERNAME && process.env.TURN_CREDENTIAL) {
    iceServers.push({
      urls: process.env.TURN_URL.split(',')
        .map((u) => u.trim())
        .filter(Boolean),
      username: process.env.TURN_USERNAME,
      credential: process.env.TURN_CREDENTIAL,
    });
  }

  return iceServers;
}

const ICE_SERVERS = buildIceServers();

// ---------------------------------------------------------------------------
// Express + HTTP + Socket.io Setup
// ---------------------------------------------------------------------------
const app = express();
app.set('trust proxy', 1); // Required behind Render / reverse proxies for accurate IP

const corsOptions = {
  origin(origin, callback) {
    // Allow non-browser health checks / curl (no origin) or any configured Vercel/local origin
    if (isOriginAllowed(origin)) {
      return callback(null, true);
    }
    return callback(new Error(`Origin ${origin} not allowed by CORS`));
  },
  methods: ['GET', 'POST', 'OPTIONS'],
  credentials: true,
};

app.use(cors(corsOptions));
app.use(express.json({ limit: '16kb' }));

const server = http.createServer(app);
const io = new Server(server, {
  cors: corsOptions,
  pingTimeout: 20000,
  pingInterval: 25000,
  transports: ['websocket', 'polling'],
});

// ---------------------------------------------------------------------------
// In-Memory State (Matchmaking, Moderation, Rate Limits)
// ---------------------------------------------------------------------------
/** @type {Array<{socketId: string, mode: string, gender: string, preference: string, language: string, joinedAt: number}>} */
const waitingQueue = [];

/** @type {Map<string, Set<string>>} IP -> active socket IDs */
const ipConnections = new Map();

/** @type {Map<string, Array<{reporterIp: string, timestamp: number, reason: string}>>} */
const ipReports = new Map();

/** @type {Map<string, {expiresAt: number, reason: string}>} */
const bannedIps = new Map();

/** @type {Map<string, number[]>} IP -> timestamps of recent match requests */
const ipMatchBurst = new Map();

// ---------------------------------------------------------------------------
// Helper Functions
// ---------------------------------------------------------------------------

/**
 * Extract normalized client IP address, supporting reverse proxies like Render.
 */
function getClientIpFromHeaders(headers, fallbackAddress) {
  const forwarded = headers['x-forwarded-for'];
  let ip = '';

  if (typeof forwarded === 'string' && forwarded.length > 0) {
    ip = forwarded.split(',')[0].trim();
  } else if (Array.isArray(forwarded) && forwarded.length > 0) {
    ip = String(forwarded[0]).split(',')[0].trim();
  } else if (typeof headers['x-real-ip'] === 'string') {
    ip = headers['x-real-ip'].trim();
  } else {
    ip = fallbackAddress || 'unknown';
  }

  // Normalize IPv6-mapped IPv4 addresses (e.g., ::ffff:127.0.0.1 -> 127.0.0.1)
  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
  }
  if (ip === '::1') {
    ip = '127.0.0.1';
  }
  return ip;
}

function getSocketIp(socket) {
  return getClientIpFromHeaders(socket.handshake.headers || {}, socket.handshake.address);
}

/**
 * Check if an IP is currently banned. Cleans up expired bans automatically.
 */
function getBanInfo(ip) {
  const ban = bannedIps.get(ip);
  if (!ban) return null;
  if (Date.now() >= ban.expiresAt) {
    bannedIps.delete(ip);
    return null;
  }
  return ban;
}

function formatRemainingMinutes(expiresAt) {
  return Math.max(1, Math.ceil((expiresAt - Date.now()) / 60000));
}

/**
 * Disconnect every active socket belonging to a banned IP.
 */
function enforceBanOnActiveSockets(ip, ban) {
  const socketIds = ipConnections.get(ip);
  if (!socketIds) return;

  const remainingMinutes = formatRemainingMinutes(ban.expiresAt);
  for (const sid of Array.from(socketIds)) {
    const targetSocket = io.sockets.sockets.get(sid);
    if (targetSocket) {
      cleanupPartnerAndQueue(targetSocket, 'banned');
      targetSocket.emit('banned', {
        message: `Your IP has been temporarily blocked for ${remainingMinutes} minute(s) due to multiple safety reports.`,
        remainingMinutes,
      });
      targetSocket.disconnect(true);
    }
  }
}

/**
 * Record a safety report against targetIp from reporterIp.
 * Triggers a temporary IP ban if unique reports reach BAN_THRESHOLD within BAN_WINDOW_MS.
 */
function recordSafetyReport(targetIp, reporterIp, reason) {
  if (!targetIp || targetIp === 'unknown') return { banned: false };

  const now = Date.now();
  const existing = ipReports.get(targetIp) || [];

  // Keep only reports within the sliding window
  const recent = existing.filter((entry) => now - entry.timestamp < BAN_WINDOW_MS);

  // Deduplicate by reporterIp within the window so one user cannot spam reports
  const alreadyReportedByIp = recent.some((entry) => entry.reporterIp === reporterIp);
  if (!alreadyReportedByIp) {
    recent.push({ reporterIp, timestamp: now, reason });
  }

  ipReports.set(targetIp, recent);

  if (recent.length >= BAN_THRESHOLD) {
    const ban = {
      expiresAt: now + BAN_DURATION_MS,
      reason,
    };
    bannedIps.set(targetIp, ban);
    ipReports.delete(targetIp);
    enforceBanOnActiveSockets(targetIp, ban);
    return { banned: true, reportCount: recent.length };
  }

  return { banned: false, reportCount: recent.length };
}

// ---------------------------------------------------------------------------
// Content Filtering (Anti-Spam, Phishing URLs, Profanity Masking)
// ---------------------------------------------------------------------------
const URL_SPAM_REGEX =
  /(https?:\/\/\S+|www\.\S+|\b(?:bit\.ly|tinyurl\.com|t\.me|discord\.gg|wa\.me|goo\.gl|cutt\.ly|rb\.gy)\/\S*|\b[a-z0-9-]+\.(?:ru|xyz|top|click|tk|ml|ga|cf|gq)\b)/i;

// Lightweight profanity list using whole-word boundaries to avoid false positives
const PROFANITY_REGEX =
  /\b(f+u+c+k+(?:ing|ed|er|s)?|s+h+i+t+(?:ty|ting|s)?|b+i+t+c+h+(?:es|ing)?|c+u+n+t+s?|a+s+s+h+o+l+e+s?|w+h+o+r+e+s?|s+l+u+t+s?|n+i+g+g+(?:a|er)s?|f+a+g+g?(?:ot)?s?|r+e+t+a+r+d+(?:ed|s)?)\b/gi;

function sanitizeChatMessage(rawText) {
  if (typeof rawText !== 'string') {
    return { blocked: true, reason: 'Invalid message format.' };
  }

  const trimmed = rawText.trim();
  if (!trimmed) {
    return { blocked: true, reason: 'Empty message.' };
  }

  if (trimmed.length > MAX_MESSAGE_LENGTH) {
    return {
      blocked: true,
      reason: `Message exceeds ${MAX_MESSAGE_LENGTH} characters.`,
    };
  }

  if (URL_SPAM_REGEX.test(trimmed)) {
    return {
      blocked: true,
      reason: 'Links and promotional URLs are blocked for user safety.',
    };
  }

  // Mask severe profanity with asterisks
  const filtered = trimmed.replace(PROFANITY_REGEX, (match) => {
    if (match.length <= 2) return '*'.repeat(match.length);
    return match[0] + '*'.repeat(match.length - 2) + match[match.length - 1];
  });

  return { blocked: false, text: filtered };
}

// ---------------------------------------------------------------------------
// Matchmaking & Room Management
// ---------------------------------------------------------------------------
function removeFromQueue(socketId) {
  const index = waitingQueue.findIndex((item) => item.socketId === socketId);
  if (index !== -1) {
    waitingQueue.splice(index, 1);
    return true;
  }
  return false;
}

/**
 * Cleanly remove a socket from the queue and notify its current partner if paired.
 */
function cleanupPartnerAndQueue(socket, disconnectReason = 'left') {
  removeFromQueue(socket.id);

  const { roomId, partnerId } = socket.data;
  if (!roomId && !partnerId) return;

  if (roomId) {
    socket.leave(roomId);
  }

  if (partnerId) {
    const partnerSocket = io.sockets.sockets.get(partnerId);
    if (partnerSocket) {
      if (roomId) {
        partnerSocket.leave(roomId);
      }
      partnerSocket.data.roomId = null;
      partnerSocket.data.partnerId = null;
      partnerSocket.emit('peer-disconnected', { reason: disconnectReason });
    }
  }

  socket.data.roomId = null;
  socket.data.partnerId = null;
}

function isGenderCompatible(a, b) {
  const aAcceptsB = a.preference === 'any' || a.preference === b.gender;
  const bAcceptsA = b.preference === 'any' || b.preference === a.gender;
  return aAcceptsB && bAcceptsA;
}

function isLanguageCompatible(a, b) {
  return a.language === 'any' || b.language === 'any' || a.language === b.language;
}

function isRecentPartner(socket, candidateId) {
  if (!socket.data.lastPartner || socket.data.lastPartner.socketId !== candidateId) {
    return false;
  }
  return Date.now() - socket.data.lastPartner.endedAt < RECENT_PARTNER_COOLDOWN_MS;
}

function findMatchIndex(requester, allowRecentFallback = false) {
  for (let i = 0; i < waitingQueue.length; i += 1) {
    const candidate = waitingQueue[i];
    if (candidate.socketId === requester.socketId) continue;
    if (candidate.mode !== requester.mode) continue;
    if (!isGenderCompatible(requester, candidate)) continue;
    if (!isLanguageCompatible(requester, candidate)) continue;

    const candidateSocket = io.sockets.sockets.get(candidate.socketId);
    if (!candidateSocket || !candidateSocket.connected) continue;

    if (!allowRecentFallback) {
      const reqSocket = io.sockets.sockets.get(requester.socketId);
      if (reqSocket && isRecentPartner(reqSocket, candidate.socketId)) continue;
      if (isRecentPartner(candidateSocket, requester.socketId)) continue;
    }

    return i;
  }
  return -1;
}

function pairSockets(socketA, entryA, socketB, entryB) {
  const roomId = `room_${crypto.randomUUID()}`;
  const now = Date.now();

  socketA.join(roomId);
  socketB.join(roomId);

  socketA.data.roomId = roomId;
  socketA.data.partnerId = socketB.id;
  socketA.data.lastPartner = { socketId: socketB.id, ip: socketB.data.ip, endedAt: now };

  socketB.data.roomId = roomId;
  socketB.data.partnerId = socketA.id;
  socketB.data.lastPartner = { socketId: socketA.id, ip: socketA.data.ip, endedAt: now };

  // Designate the waiting peer (A or B) as WebRTC offer initiator so offers never collide
  socketA.emit('matched', {
    roomId,
    initiator: true,
    mode: entryA.mode,
    partnerLanguage: entryB.language,
    iceServers: ICE_SERVERS,
  });

  socketB.emit('matched', {
    roomId,
    initiator: false,
    mode: entryB.mode,
    partnerLanguage: entryA.language,
    iceServers: ICE_SERVERS,
  });
}

// ---------------------------------------------------------------------------
// Online Count Broadcast (Throttled + Periodic Heartbeat)
// ---------------------------------------------------------------------------
let broadcastTimer = null;

function getOnlineCount() {
  return io.engine.clientsCount;
}

function scheduleOnlineCountBroadcast() {
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    io.emit('online-count', { count: getOnlineCount() });
  }, 1000);
}

// Periodic broadcast & stale state cleanup
setInterval(() => {
  const now = Date.now();

  // Remove any disconnected sockets still sitting in queue
  for (let i = waitingQueue.length - 1; i >= 0; i -= 1) {
    const s = io.sockets.sockets.get(waitingQueue[i].socketId);
    if (!s || !s.connected) {
      waitingQueue.splice(i, 1);
    }
  }

  // Purge expired bans
  for (const [ip, ban] of bannedIps.entries()) {
    if (now >= ban.expiresAt) {
      bannedIps.delete(ip);
    }
  }

  // Purge stale report windows
  for (const [ip, entries] of ipReports.entries()) {
    const recent = entries.filter((e) => now - e.timestamp < BAN_WINDOW_MS);
    if (recent.length === 0) {
      ipReports.delete(ip);
    } else {
      ipReports.set(ip, recent);
    }
  }

  // Purge stale match burst timestamps
  for (const [ip, timestamps] of ipMatchBurst.entries()) {
    const recent = timestamps.filter((t) => now - t < 60000);
    if (recent.length === 0) {
      ipMatchBurst.delete(ip);
    } else {
      ipMatchBurst.set(ip, recent);
    }
  }

  io.emit('online-count', { count: getOnlineCount() });
}, 10000);

// ---------------------------------------------------------------------------
// HTTP Endpoints (Health Check & ICE Config)
// ---------------------------------------------------------------------------
app.get('/', (_req, res) => {
  res.json({
    name: 'Camlu Signaling Server',
    status: 'running',
    health: '/health',
  });
});

app.get('/health', (_req, res) => {
  res.status(200).json({
    status: 'ok',
    service: 'camlu-signaling',
    uptimeSeconds: Math.floor(process.uptime()),
    onlineUsers: getOnlineCount(),
    waitingUsers: waitingQueue.length,
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/ice-servers', (_req, res) => {
  res.status(200).json({ iceServers: ICE_SERVERS });
});

// ---------------------------------------------------------------------------
// Socket.io Middleware & Connection Handler
// ---------------------------------------------------------------------------
io.use((socket, next) => {
  const ip = getSocketIp(socket);

  // 1. Check IP ban status before allowing connection
  const ban = getBanInfo(ip);
  if (ban) {
    const remainingMinutes = formatRemainingMinutes(ban.expiresAt);
    const err = new Error(
      `Access temporarily blocked for ${remainingMinutes} minute(s) due to safety reports.`
    );
    err.data = { code: 'IP_BANNED', remainingMinutes };
    return next(err);
  }

  // 2. Enforce max concurrent connections per IP to deter bot flooding
  const activeSet = ipConnections.get(ip);
  if (activeSet && activeSet.size >= MAX_CONNECTIONS_PER_IP) {
    const err = new Error('Too many concurrent connections from your network.');
    err.data = { code: 'TOO_MANY_CONNECTIONS' };
    return next(err);
  }

  socket.data.ip = ip;
  return next();
});

io.on('connection', (socket) => {
  const ip = socket.data.ip;

  if (!ipConnections.has(ip)) {
    ipConnections.set(ip, new Set());
  }
  ipConnections.get(ip).add(socket.id);

  socket.data.roomId = null;
  socket.data.partnerId = null;
  socket.data.lastPartner = null;
  socket.data.lastMatchRequestAt = 0;
  socket.data.chatTimestamps = [];

  // Send immediate online count & ICE servers upon connection
  socket.emit('online-count', { count: getOnlineCount() });
  scheduleOnlineCountBroadcast();

  // -------------------------------------------------------------------------
  // Matchmaking: find-match (starts or skips to a new match)
  // -------------------------------------------------------------------------
  socket.on('find-match', (payload = {}) => {
    const ban = getBanInfo(ip);
    if (ban) {
      const remainingMinutes = formatRemainingMinutes(ban.expiresAt);
      socket.emit('banned', {
        message: `Your IP is temporarily blocked for ${remainingMinutes} minute(s).`,
        remainingMinutes,
      });
      socket.disconnect(true);
      return;
    }

    const now = Date.now();

    // Per-socket cooldown to prevent rapid spam clicking / bot loops
    if (now - socket.data.lastMatchRequestAt < MATCH_RATE_LIMIT_MS) {
      socket.emit('rate-limited', {
        message: 'Slow down! Please wait a moment before searching again.',
      });
      return;
    }

    // Per-IP burst protection (max 25 match requests per 60 seconds)
    const burstList = (ipMatchBurst.get(ip) || []).filter((t) => now - t < 60000);
    if (burstList.length >= 25) {
      socket.emit('rate-limited', {
        message: 'Too many matchmaking requests from your network. Please wait a few seconds.',
      });
      return;
    }
    burstList.push(now);
    ipMatchBurst.set(ip, burstList);
    socket.data.lastMatchRequestAt = now;

    // Clean up any existing room or queue position first
    cleanupPartnerAndQueue(socket, 'skipped');

    const mode = ALLOWED_MODES.has(payload.mode) ? payload.mode : 'video';
    const gender = ALLOWED_GENDERS.has(payload.gender) ? payload.gender : 'any';
    const preference = ALLOWED_GENDERS.has(payload.preference) ? payload.preference : 'any';
    const language =
      typeof payload.language === 'string' && payload.language.trim().length <= 16
        ? payload.language.trim().toLowerCase()
        : 'any';

    const requester = {
      socketId: socket.id,
      mode,
      gender,
      preference,
      language,
      joinedAt: now,
    };

    // Look for a fresh match first, then fallback to recent partner if queue has no one else
    let matchIdx = findMatchIndex(requester, false);
    if (matchIdx === -1 && waitingQueue.length > 0) {
      // Allow matching recent partner if they have already waited past cooldown
      const candidateIdx = findMatchIndex(requester, true);
      if (
        candidateIdx !== -1 &&
        now - waitingQueue[candidateIdx].joinedAt >= RECENT_PARTNER_COOLDOWN_MS
      ) {
        matchIdx = candidateIdx;
      }
    }

    if (matchIdx !== -1) {
      const partnerEntry = waitingQueue.splice(matchIdx, 1)[0];
      const partnerSocket = io.sockets.sockets.get(partnerEntry.socketId);

      if (partnerSocket && partnerSocket.connected) {
        pairSockets(partnerSocket, partnerEntry, socket, requester);
        return;
      }
    }

    // No compatible partner found yet -> enter queue
    waitingQueue.push(requester);
    socket.emit('searching', { mode });
  });

  // -------------------------------------------------------------------------
  // Leave chat / stop searching without re-queuing
  // -------------------------------------------------------------------------
  socket.on('leave-chat', () => {
    cleanupPartnerAndQueue(socket, 'left');
  });

  // -------------------------------------------------------------------------
  // WebRTC Signaling Relay
  // -------------------------------------------------------------------------
  socket.on('webrtc-offer', ({ sdp } = {}) => {
    if (!socket.data.partnerId || !sdp) return;
    const partner = io.sockets.sockets.get(socket.data.partnerId);
    if (partner && partner.data.partnerId === socket.id) {
      partner.emit('webrtc-offer', { sdp });
    }
  });

  socket.on('webrtc-answer', ({ sdp } = {}) => {
    if (!socket.data.partnerId || !sdp) return;
    const partner = io.sockets.sockets.get(socket.data.partnerId);
    if (partner && partner.data.partnerId === socket.id) {
      partner.emit('webrtc-answer', { sdp });
    }
  });

  socket.on('webrtc-ice-candidate', ({ candidate } = {}) => {
    if (!socket.data.partnerId || !candidate) return;
    const partner = io.sockets.sockets.get(socket.data.partnerId);
    if (partner && partner.data.partnerId === socket.id) {
      partner.emit('webrtc-ice-candidate', { candidate });
    }
  });

  // -------------------------------------------------------------------------
  // Text Chat & Typing Relay
  // -------------------------------------------------------------------------
  socket.on('chat-message', ({ text } = {}) => {
    if (!socket.data.partnerId) return;

    const now = Date.now();
    socket.data.chatTimestamps = socket.data.chatTimestamps.filter(
      (t) => now - t < CHAT_RATE_WINDOW_MS
    );

    if (socket.data.chatTimestamps.length >= CHAT_RATE_MAX_MSGS) {
      socket.emit('system-notice', {
        message: 'You are sending messages too fast. Please wait a moment.',
      });
      return;
    }

    const result = sanitizeChatMessage(text);
    if (result.blocked) {
      socket.emit('system-notice', { message: result.reason });
      return;
    }

    socket.data.chatTimestamps.push(now);

    const partner = io.sockets.sockets.get(socket.data.partnerId);
    if (partner && partner.data.partnerId === socket.id) {
      partner.emit('chat-message', {
        text: result.text,
        timestamp: now,
      });
      // Echo confirmed sanitized text back so sender sees the exact delivered message
      socket.emit('chat-sent', {
        text: result.text,
        timestamp: now,
      });
    }
  });

  socket.on('typing', () => {
    if (!socket.data.partnerId) return;
    const partner = io.sockets.sockets.get(socket.data.partnerId);
    if (partner && partner.data.partnerId === socket.id) {
      partner.emit('partner-typing');
    }
  });

  socket.on('stop-typing', () => {
    if (!socket.data.partnerId) return;
    const partner = io.sockets.sockets.get(socket.data.partnerId);
    if (partner && partner.data.partnerId === socket.id) {
      partner.emit('partner-stop-typing');
    }
  });

  // -------------------------------------------------------------------------
  // Safety Reporting & Auto-IP Ban
  // -------------------------------------------------------------------------
  socket.on('report-peer', ({ reason } = {}) => {
    const normalizedReason = ALLOWED_REPORT_REASONS.has(reason) ? reason : 'other';

    // Allow reporting current partner or the partner who disconnected within the last 60s
    let targetIp = null;
    if (socket.data.partnerId) {
      const partner = io.sockets.sockets.get(socket.data.partnerId);
      if (partner) {
        targetIp = partner.data.ip;
      }
    }
    if (
      !targetIp &&
      socket.data.lastPartner &&
      Date.now() - socket.data.lastPartner.endedAt <= 60000
    ) {
      targetIp = socket.data.lastPartner.ip;
    }

    // Immediately disconnect reporter from current match
    cleanupPartnerAndQueue(socket, 'reported');

    if (targetIp) {
      recordSafetyReport(targetIp, ip, normalizedReason);
    }

    // Clear lastPartner so the same match cannot be reported twice
    socket.data.lastPartner = null;

    socket.emit('report-confirmed', {
      message: 'Report submitted. Thank you for helping keep Camlu safe.',
    });
  });

  // -------------------------------------------------------------------------
  // Disconnect Cleanup
  // -------------------------------------------------------------------------
  socket.on('disconnect', () => {
    cleanupPartnerAndQueue(socket, 'disconnected');

    const activeSet = ipConnections.get(ip);
    if (activeSet) {
      activeSet.delete(socket.id);
      if (activeSet.size === 0) {
        ipConnections.delete(ip);
      }
    }

    scheduleOnlineCountBroadcast();
  });
});

// ---------------------------------------------------------------------------
// Start Server
// ---------------------------------------------------------------------------
server.listen(PORT, () => {
  console.log(`[Camlu] Signaling server listening on port ${PORT}`);
});
