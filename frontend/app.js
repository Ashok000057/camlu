/**
 * Camlu Frontend Application
 * ---------------------------------------------------------------------------
 * Handles Socket.io signaling, peer-to-peer WebRTC media, live text chat,
 * 2-second safety blur, keyboard shortcuts, and reporting modals.
 */
(function () {
  'use strict';

  const CONFIG = window.CAMLU_CONFIG || {
    SERVER_URL: 'http://localhost:3000',
    ICE_SERVERS: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
    ],
    AUTO_BLUR_MS: 2000,
  };

  // -------------------------------------------------------------------------
  // DOM Elements
  // -------------------------------------------------------------------------
  const landingScreen = document.getElementById('landing-screen');
  const chatScreen = document.getElementById('chat-screen');
  const chatWorkspace = document.getElementById('chat-workspace');

  const onlineCountEl = document.getElementById('online-count');
  const chatOnlineCountEl = document.getElementById('chat-online-count');

  const myGenderSelect = document.getElementById('my-gender-select');
  const genderFilterSelect = document.getElementById('gender-filter-select');
  const languageSelect = document.getElementById('language-select');
  const ageConfirmCheckbox = document.getElementById('age-confirm');
  const landingAlert = document.getElementById('landing-alert');

  const startVideoBtn = document.getElementById('start-video-btn');
  const startTextBtn = document.getElementById('start-text-btn');

  const backHomeBtn = document.getElementById('back-home-btn');
  const modeBadge = document.getElementById('mode-badge');
  const statusPill = document.getElementById('connection-status-pill');
  const statusText = document.getElementById('connection-status-text');

  const remoteVideo = document.getElementById('remote-video');
  const localVideo = document.getElementById('local-video');
  const localCamOff = document.getElementById('local-cam-off');
  const blurToggleBtn = document.getElementById('blur-toggle-btn');

  const videoOverlay = document.getElementById('video-overlay');
  const searchingState = document.getElementById('searching-state');
  const searchingTitle = document.getElementById('searching-title');
  const searchingSub = document.getElementById('searching-sub');
  const disconnectedState = document.getElementById('disconnected-state');
  const disconnectedTitle = document.getElementById('disconnected-title');
  const disconnectedSub = document.getElementById('disconnected-sub');
  const overlayNextBtn = document.getElementById('overlay-next-btn');
  const overlayHomeBtn = document.getElementById('overlay-home-btn');

  const textModeBanner = document.getElementById('text-mode-banner');
  const textModeStatus = document.getElementById('text-mode-status');
  const textModeNextBtn = document.getElementById('text-mode-next-btn');

  const chatMessages = document.getElementById('chat-messages');
  const typingIndicator = document.getElementById('typing-indicator');
  const chatForm = document.getElementById('chat-form');
  const chatInput = document.getElementById('chat-input');
  const sendBtn = document.getElementById('send-btn');

  const nextBtn = document.getElementById('next-btn');
  const stopBtn = document.getElementById('stop-btn');
  const muteBtn = document.getElementById('mute-btn');
  const muteBtnLabel = document.getElementById('mute-btn-label');
  const micOnIcon = document.getElementById('mic-on-icon');
  const micOffIcon = document.getElementById('mic-off-icon');

  const camBtn = document.getElementById('cam-btn');
  const camBtnLabel = document.getElementById('cam-btn-label');
  const camOnIcon = document.getElementById('cam-on-icon');
  const camOffIcon = document.getElementById('cam-off-icon');

  const reportBtn = document.getElementById('report-btn');
  const reportModal = document.getElementById('report-modal');
  const reportForm = document.getElementById('report-form');

  const legalModal = document.getElementById('legal-modal');
  const legalTabs = document.querySelectorAll('[data-legal-tab]');
  const legalPanels = {
    terms: document.getElementById('legal-panel-terms'),
    privacy: document.getElementById('legal-panel-privacy'),
    contact: document.getElementById('legal-panel-contact'),
  };

  // -------------------------------------------------------------------------
  // Application State
  // -------------------------------------------------------------------------
  const state = {
    socket: null,
    mode: 'video', // 'video' | 'text'
    inChatScreen: false,
    isSearchingStopped: true,
    matchStatus: 'idle', // 'idle' | 'searching' | 'connected' | 'disconnected'
    localStream: null,
    peerConnection: null,
    pendingIceCandidates: [],
    isMicMuted: false,
    isCamOff: false,
    isBlurred: false,
    manualBlurEnabled: false,
    autoNextTimer: null,
    typingTimer: null,
    isTypingSent: false,
    iceServers: CONFIG.ICE_SERVERS,
  };

  // Enforce strict local video muting on load to prevent microphone echo
  function enforceLocalVideoMute() {
    localVideo.muted = true;
    localVideo.defaultMuted = true;
    localVideo.volume = 0;
    localVideo.setAttribute('muted', '');
    localVideo.setAttribute('playsinline', '');
    localVideo.setAttribute('autoplay', '');
  }
  enforceLocalVideoMute();

  // -------------------------------------------------------------------------
  // Security & Text Filter Helpers
  // -------------------------------------------------------------------------
  const CLIENT_URL_SPAM_REGEX =
    /(https?:\/\/\S+|www\.\S+|\b(?:bit\.ly|tinyurl\.com|t\.me|discord\.gg|wa\.me|goo\.gl|cutt\.ly|rb\.gy)\/\S*)/i;

  const CLIENT_PROFANITY_REGEX =
    /\b(f+u+c+k+(?:ing|ed|er|s)?|s+h+i+t+(?:ty|ting|s)?|b+i+t+c+h+(?:es|ing)?|c+u+n+t+s?|a+s+s+h+o+l+e+s?|w+h+o+r+e+s?|s+l+u+t+s?|n+i+g+g+(?:a|er)s?|f+a+g+g?(?:ot)?s?|r+e+t+a+r+d+(?:ed|s)?)\b/gi;

  /**
   * Escape HTML special characters to strictly prevent XSS in rendered chat.
   */
  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function clientFilterText(raw) {
    const trimmed = raw.trim();
    if (!trimmed) return { blocked: true, reason: '' };
    if (CLIENT_URL_SPAM_REGEX.test(trimmed)) {
      return {
        blocked: true,
        reason: 'Links and promotional URLs are blocked for user safety.',
      };
    }
    const masked = trimmed.replace(CLIENT_PROFANITY_REGEX, (m) =>
      m.length <= 2 ? '*'.repeat(m.length) : m[0] + '*'.repeat(m.length - 2) + m[m.length - 1]
    );
    return { blocked: false, text: masked };
  }

  // -------------------------------------------------------------------------
  // UI Helpers
  // -------------------------------------------------------------------------
  function showLandingAlert(message) {
    landingAlert.textContent = message;
    landingAlert.classList.remove('hidden');
  }

  function clearLandingAlert() {
    landingAlert.textContent = '';
    landingAlert.classList.add('hidden');
  }

  function updateOnlineCounts(count) {
    const safeCount = Number.isFinite(count) ? count : 0;
    onlineCountEl.textContent = String(safeCount);
    chatOnlineCountEl.textContent = String(safeCount);
  }

  function setStatus(status, label) {
    state.matchStatus = status;
    statusPill.classList.remove('status-searching', 'status-connected', 'status-disconnected');

    if (status === 'searching') {
      statusPill.classList.add('status-searching');
    } else if (status === 'connected') {
      statusPill.classList.add('status-connected');
    } else {
      statusPill.classList.add('status-disconnected');
    }
    statusText.textContent = label;

    const isConnected = status === 'connected';
    chatInput.disabled = !isConnected;
    sendBtn.disabled = !isConnected;
    if (isConnected && window.innerWidth > 900) {
      chatInput.focus();
    }

    if (state.mode === 'text') {
      textModeStatus.textContent = label;
      textModeNextBtn.classList.toggle('hidden', status !== 'disconnected');
    }
  }

  function appendChatMessage(type, text) {
    const bubble = document.createElement('div');
    const safeText = escapeHtml(text);

    if (type === 'you') {
      bubble.className = 'msg msg-you';
      bubble.innerHTML = `<span class="msg-sender">You</span><span>${safeText}</span>`;
    } else if (type === 'stranger') {
      bubble.className = 'msg msg-stranger';
      bubble.innerHTML = `<span class="msg-sender">Stranger</span><span>${safeText}</span>`;
    } else {
      bubble.className = 'msg msg-system';
      bubble.innerHTML = `<span>${safeText}</span>`;
    }

    chatMessages.appendChild(bubble);
    chatMessages.scrollTop = chatMessages.scrollHeight;
  }

  function clearChatMessages() {
    chatMessages.innerHTML = '';
    typingIndicator.classList.add('hidden');
  }

  function showSearchingOverlay(
    title = 'Finding a match on Camlu...',
    subtitle = 'Connecting you peer-to-peer with someone new'
  ) {
    if (searchingTitle) searchingTitle.textContent = title;
    if (searchingSub) searchingSub.textContent = subtitle;
    videoOverlay.classList.remove('hidden');
    searchingState.classList.remove('hidden');
    disconnectedState.classList.add('hidden');
    blurToggleBtn.classList.add('hidden');
    state.manualBlurEnabled = false;
    setRemoteBlur(false);
  }

  function showDisconnectedOverlay(title, subtitle) {
    disconnectedTitle.textContent = title || 'Stranger disconnected';
    disconnectedSub.textContent = subtitle || 'Ready to meet someone else?';
    videoOverlay.classList.remove('hidden');
    searchingState.classList.add('hidden');
    disconnectedState.classList.remove('hidden');
    blurToggleBtn.classList.add('hidden');
    state.manualBlurEnabled = false;
    setRemoteBlur(false);
  }

  function hideVideoOverlay() {
    videoOverlay.classList.add('hidden');
  }

  function setRemoteBlur(blurred) {
    state.isBlurred = blurred;
    remoteVideo.classList.toggle('blurred', blurred);
    remoteVideo.style.filter = blurred ? 'blur(26px) brightness(0.75)' : 'none';
    blurToggleBtn.textContent = blurred ? 'Unblur Video' : 'Blur Video';
  }

  function clearRemoteBlurIfAllowed() {
    if (state.matchStatus === 'connected' && !state.manualBlurEnabled) {
      setRemoteBlur(false);
      hideVideoOverlay();
    }
  }

  function clearAutoNextTimer() {
    if (state.autoNextTimer) {
      clearTimeout(state.autoNextTimer);
      state.autoNextTimer = null;
    }
  }

  function scheduleAutoNext(
    delayMs = 1100,
    bannerMessage = 'Stranger disconnected. Finding a new match...'
  ) {
    if (state.isSearchingStopped || !state.inChatScreen) return;

    clearAutoNextTimer();
    closePeerConnection();
    typingIndicator.classList.add('hidden');
    setStatus('searching', bannerMessage);

    if (state.mode === 'video') {
      showSearchingOverlay(bannerMessage, 'Connecting you peer-to-peer with someone new');
    }

    state.autoNextTimer = setTimeout(() => {
      state.autoNextTimer = null;
      if (!state.isSearchingStopped && state.inChatScreen) {
        requestNextMatch();
      }
    }, delayMs);
  }

  function updateMediaControlUI() {
    muteBtn.classList.toggle('is-active', state.isMicMuted);
    muteBtn.setAttribute('aria-pressed', String(state.isMicMuted));
    muteBtnLabel.textContent = state.isMicMuted ? 'Unmute' : 'Mute';
    micOnIcon.classList.toggle('hidden', state.isMicMuted);
    micOffIcon.classList.toggle('hidden', !state.isMicMuted);

    camBtn.classList.toggle('is-active', state.isCamOff);
    camBtn.setAttribute('aria-pressed', String(state.isCamOff));
    camBtnLabel.textContent = state.isCamOff ? 'Cam On' : 'Cam Off';
    camOnIcon.classList.toggle('hidden', state.isCamOff);
    camOffIcon.classList.toggle('hidden', !state.isCamOff);
    localCamOff.classList.toggle('hidden', !state.isCamOff);

    const hideMediaButtons = state.mode === 'text';
    muteBtn.classList.toggle('hidden', hideMediaButtons);
    camBtn.classList.toggle('hidden', hideMediaButtons);
  }

  // -------------------------------------------------------------------------
  // Socket.io Initialization & Event Handlers
  // -------------------------------------------------------------------------
  function ensureSocket() {
    if (state.socket) return state.socket;

    if (typeof window.io !== 'function') {
      showLandingAlert('Realtime client failed to load. Please refresh the page.');
      return null;
    }

    const socket = window.io(CONFIG.SERVER_URL, {
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: 10,
      reconnectionDelay: 1200,
    });

    socket.on('connect', () => {
      clearLandingAlert();
      // Auto-requeue if socket reconnected while user is actively waiting for a match
      if (state.inChatScreen && !state.isSearchingStopped && state.matchStatus !== 'connected') {
        requestNextMatch();
      }
    });

    socket.on('disconnect', () => {
      if (state.inChatScreen && !state.isSearchingStopped) {
        closePeerConnection();
        typingIndicator.classList.add('hidden');
        setStatus('searching', 'Connection lost. Reconnecting...');
        if (state.mode === 'video') {
          showSearchingOverlay('Reconnecting to Camlu...', 'Resuming match search automatically');
        }
      }
    });

    socket.on('connect_error', (err) => {
      if (err && err.data && err.data.code === 'IP_BANNED') {
        exitToLanding(err.message);
        return;
      }
      if (!state.inChatScreen) {
        showLandingAlert(
          'Connecting to Camlu server... If this is a free Render server, cold start may take ~20 seconds.'
        );
      } else if (!state.isSearchingStopped) {
        setStatus('searching', 'Reconnecting to server...');
      }
    });

    socket.on('online-count', ({ count }) => {
      updateOnlineCounts(count);
    });

    socket.on('searching', () => {
      if (state.isSearchingStopped) return;
      setStatus('searching', 'Finding a match on Camlu...');
      clearChatMessages();
      appendChatMessage('system', 'Searching for a random stranger...');
      if (state.mode === 'video') {
        showSearchingOverlay();
      }
    });

    socket.on('matched', async ({ initiator, iceServers }) => {
      if (state.isSearchingStopped || !state.inChatScreen) {
        socket.emit('leave-chat');
        return;
      }

      clearAutoNextTimer();

      if (Array.isArray(iceServers) && iceServers.length > 0) {
        state.iceServers = iceServers;
      }

      clearChatMessages();
      setStatus('connected', 'Connected to Stranger');
      appendChatMessage(
        'system',
        'You are now chatting with a random stranger. Say hello!'
      );

      if (state.mode === 'video') {
        state.manualBlurEnabled = false;
        blurToggleBtn.classList.remove('hidden');
        setRemoteBlur(false);
        hideVideoOverlay();
        await startWebRTC(initiator);
      }
    });

    socket.on('webrtc-offer', async ({ sdp }) => {
      if (state.mode !== 'video') return;
      try {
        if (!state.peerConnection) {
          createPeerConnection();
        }
        await state.peerConnection.setRemoteDescription(new RTCSessionDescription(sdp));
        await flushPendingIceCandidates();
        const answer = await state.peerConnection.createAnswer();
        await state.peerConnection.setLocalDescription(answer);
        socket.emit('webrtc-answer', { sdp: state.peerConnection.localDescription });
      } catch (err) {
        console.error('[WebRTC] Error handling offer:', err);
      }
    });

    socket.on('webrtc-answer', async ({ sdp }) => {
      if (!state.peerConnection) return;
      try {
        await state.peerConnection.setRemoteDescription(new RTCSessionDescription(sdp));
        await flushPendingIceCandidates();
      } catch (err) {
        console.error('[WebRTC] Error handling answer:', err);
      }
    });

    socket.on('webrtc-ice-candidate', async ({ candidate }) => {
      if (!candidate) return;
      try {
        if (state.peerConnection && state.peerConnection.remoteDescription) {
          await state.peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
        } else {
          state.pendingIceCandidates.push(candidate);
        }
      } catch (err) {
        console.error('[WebRTC] Error adding ICE candidate:', err);
      }
    });

    socket.on('chat-message', ({ text }) => {
      typingIndicator.classList.add('hidden');
      appendChatMessage('stranger', text);
    });

    socket.on('chat-sent', ({ text }) => {
      appendChatMessage('you', text);
    });

    socket.on('partner-typing', () => {
      if (state.matchStatus === 'connected') {
        typingIndicator.classList.remove('hidden');
      }
    });

    socket.on('partner-stop-typing', () => {
      typingIndicator.classList.add('hidden');
    });

    socket.on('system-notice', ({ message }) => {
      if (message) {
        appendChatMessage('system', message);
      }
    });

    socket.on('rate-limited', ({ message }) => {
      appendChatMessage('system', message || 'Please wait a moment before skipping again.');
      if (!state.isSearchingStopped && state.inChatScreen && state.matchStatus === 'searching') {
        scheduleAutoNext(1300, 'Finding a match on Camlu...');
      }
    });

    socket.on('report-confirmed', ({ message }) => {
      appendChatMessage('system', message || 'Report submitted.');
      if (!state.isSearchingStopped && state.inChatScreen) {
        scheduleAutoNext(900, 'Report submitted. Finding a new match...');
      }
    });

    socket.on('peer-disconnected', ({ reason }) => {
      const label =
        reason === 'reported' ? 'Chat ended due to safety report' : 'Stranger disconnected';

      if (!state.isSearchingStopped && state.inChatScreen) {
        appendChatMessage('system', `${label}. Finding a new match...`);
        scheduleAutoNext(1100, `${label}. Finding a new match...`);
        return;
      }

      closePeerConnection();
      typingIndicator.classList.add('hidden');
      setStatus('disconnected', label);
      appendChatMessage('system', `${label}. Click Next (Esc) to meet someone new.`);

      if (state.mode === 'video') {
        showDisconnectedOverlay(label, 'Click Find Next Match or press Esc to continue.');
      }
    });

    socket.on('banned', ({ message }) => {
      exitToLanding(
        message || 'Your IP has been temporarily blocked due to safety reports.'
      );
    });

    state.socket = socket;
    return socket;
  }

  // -------------------------------------------------------------------------
  // WebRTC Peer Connection Management
  // -------------------------------------------------------------------------
  function createPeerConnection() {
    closePeerConnection();

    const pc = new RTCPeerConnection({
      iceServers: state.iceServers,
    });

    if (state.localStream) {
      state.localStream.getTracks().forEach((track) => {
        pc.addTrack(track, state.localStream);
      });
    }

    pc.ontrack = (event) => {
      if (event.streams && event.streams[0]) {
        const incomingStream = event.streams[0];
        if (remoteVideo.srcObject !== incomingStream) {
          remoteVideo.srcObject = incomingStream;
          remoteVideo.muted = false;
          remoteVideo.volume = 1;
          remoteVideo.play().catch(() => {});
        }
      } else {
        let stream = remoteVideo.srcObject;
        if (!(stream instanceof MediaStream)) {
          stream = new MediaStream();
          remoteVideo.srcObject = stream;
        }
        const alreadyAttached = stream.getTracks().some((t) => t.id === event.track.id);
        if (!alreadyAttached) {
          stream.addTrack(event.track);
        }
        remoteVideo.muted = false;
        remoteVideo.volume = 1;
        remoteVideo.play().catch(() => {});
      }
    };

    pc.onicecandidate = (event) => {
      if (event.candidate && state.socket) {
        state.socket.emit('webrtc-ice-candidate', {
          candidate: event.candidate,
        });
      }
    };

    const handlePeerDrop = () => {
      if (pc !== state.peerConnection) return;
      if (state.matchStatus === 'connected' && !state.isSearchingStopped && state.inChatScreen) {
        appendChatMessage('system', 'Connection with stranger lost. Finding a new match...');
        scheduleAutoNext(1100, 'Stranger disconnected. Finding a new match...');
      }
    };

    pc.onconnectionstatechange = () => {
      if (
        pc.connectionState === 'disconnected' ||
        pc.connectionState === 'failed' ||
        pc.connectionState === 'closed'
      ) {
        handlePeerDrop();
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'closed') {
        handlePeerDrop();
      }
    };

    state.peerConnection = pc;
    state.pendingIceCandidates = [];
    return pc;
  }

  async function flushPendingIceCandidates() {
    if (!state.peerConnection || !state.peerConnection.remoteDescription) return;
    while (state.pendingIceCandidates.length > 0) {
      const candidate = state.pendingIceCandidates.shift();
      try {
        await state.peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (err) {
        console.error('[WebRTC] Failed to flush ICE candidate:', err);
      }
    }
  }

  async function startWebRTC(isInitiator) {
    const pc = createPeerConnection();
    if (!isInitiator) return;

    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if (state.socket) {
        state.socket.emit('webrtc-offer', { sdp: pc.localDescription });
      }
    } catch (err) {
      console.error('[WebRTC] Failed to create offer:', err);
    }
  }

  function closePeerConnection() {
    if (state.peerConnection) {
      state.peerConnection.ontrack = null;
      state.peerConnection.onicecandidate = null;
      state.peerConnection.onconnectionstatechange = null;
      state.peerConnection.oniceconnectionstatechange = null;
      state.peerConnection.close();
      state.peerConnection = null;
    }
    state.pendingIceCandidates = [];
    if (remoteVideo.srcObject) {
      remoteVideo.pause();
      remoteVideo.srcObject = null;
    }
    setRemoteBlur(false);
  }

  async function acquireLocalMedia() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error(
        'Camera and microphone require HTTPS (or localhost) in a modern browser. You can still use Text Only mode.'
      );
    }

    releaseLocalMedia();

    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: 1280 },
        height: { ideal: 720 },
        facingMode: 'user',
      },
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

    state.localStream = stream;
    state.isMicMuted = false;
    state.isCamOff = false;
    enforceLocalVideoMute();
    // Attach only video tracks to local preview so local audio never loops back to speakers
    localVideo.srcObject = new MediaStream(stream.getVideoTracks());
    updateMediaControlUI();
  }

  function releaseLocalMedia() {
    if (state.localStream) {
      state.localStream.getTracks().forEach((track) => track.stop());
      state.localStream = null;
    }
    localVideo.srcObject = null;
    state.isMicMuted = false;
    state.isCamOff = false;
  }

  // -------------------------------------------------------------------------
  // Matchmaking & Screen Transitions
  // -------------------------------------------------------------------------
  function getPreferencesPayload() {
    return {
      mode: state.mode,
      gender: myGenderSelect.value || 'any',
      preference: genderFilterSelect.value || 'any',
      language: languageSelect.value || 'any',
    };
  }

  function requestNextMatch() {
    if (state.isSearchingStopped || !state.inChatScreen) return;
    const socket = ensureSocket();
    if (!socket) return;

    clearAutoNextTimer();
    closePeerConnection();
    typingIndicator.classList.add('hidden');
    setStatus('searching', 'Finding a match on Camlu...');
    if (state.mode === 'video') {
      showSearchingOverlay();
    }
    socket.emit('find-match', getPreferencesPayload());
  }

  function isChatUrlMode() {
    return new URLSearchParams(window.location.search).get('chat') === '1';
  }

  function saveChatPrefs(mode) {
    try {
      sessionStorage.setItem(
        'camlu_chat_prefs',
        JSON.stringify({
          mode,
          gender: myGenderSelect.value || 'any',
          preference: genderFilterSelect.value || 'any',
          language: languageSelect.value || 'any',
          ageConfirmed: true,
        })
      );
    } catch (_err) {
      // Ignore storage errors in restricted browsing modes
    }
  }

  function restoreChatPrefs() {
    const params = new URLSearchParams(window.location.search);
    let saved = {};
    try {
      saved = JSON.parse(sessionStorage.getItem('camlu_chat_prefs') || '{}') || {};
    } catch (_err) {
      saved = {};
    }

    const gender = params.get('gender') || saved.gender;
    const pref = params.get('pref') || saved.preference;
    const lang = params.get('lang') || saved.language;

    if (gender && myGenderSelect.querySelector(`option[value="${gender}"]`)) {
      myGenderSelect.value = gender;
    }
    if (pref && genderFilterSelect.querySelector(`option[value="${pref}"]`)) {
      genderFilterSelect.value = pref;
    }
    if (lang && languageSelect.querySelector(`option[value="${lang}"]`)) {
      languageSelect.value = lang;
    }
    ageConfirmCheckbox.checked = true;

    const urlType = params.get('type');
    if (urlType === 'text' || urlType === 'video') return urlType;
    return saved.mode === 'text' ? 'text' : 'video';
  }

  async function enterChat(mode) {
    clearLandingAlert();

    if (!isChatUrlMode()) {
      if (!ageConfirmCheckbox.checked) {
        showLandingAlert('Please confirm that you are 18 years or older to start chatting.');
        ageConfirmCheckbox.focus();
        return;
      }

      // Reload cleanly to ?chat=1 so Monetag scripts never exist in memory during chat
      saveChatPrefs(mode);
      const query = new URLSearchParams({
        chat: '1',
        type: mode,
        gender: myGenderSelect.value || 'any',
        pref: genderFilterSelect.value || 'any',
        lang: languageSelect.value || 'any',
      });
      window.location.assign(`/?${query.toString()}`);
      return;
    }

    state.mode = mode;

    if (mode === 'video') {
      try {
        await acquireLocalMedia();
      } catch (err) {
        const msg =
          err.name === 'NotAllowedError'
            ? 'Camera/microphone permission was denied. Allow access in your browser or try Text Only mode.'
            : err.name === 'NotFoundError'
              ? 'No camera or microphone found. You can switch to Text Only mode.'
              : err.message || 'Could not access camera/microphone.';
        document.documentElement.classList.remove('chat-entry');
        showLandingAlert(msg);
        return;
      }
    } else {
      releaseLocalMedia();
    }

    const socket = ensureSocket();
    if (!socket) return;

    clearAutoNextTimer();
    state.isSearchingStopped = false;
    state.inChatScreen = true;
    document.documentElement.classList.remove('chat-entry');
    document.body.classList.add('in-chat', 'in-chat-mode');
    landingScreen.classList.add('hidden');
    chatScreen.classList.remove('hidden');

    modeBadge.textContent = mode === 'video' ? 'Video' : 'Text Only';
    chatScreen.classList.toggle('text-only', mode === 'text');
    chatWorkspace.classList.toggle('text-only', mode === 'text');
    textModeBanner.classList.toggle('hidden', mode !== 'text');

    updateMediaControlUI();
    requestNextMatch();
  }

  function exitToLanding(alertMessage = '') {
    state.isSearchingStopped = true;
    clearAutoNextTimer();

    if (state.socket) {
      state.socket.emit('leave-chat');
    }
    closePeerConnection();
    releaseLocalMedia();
    clearChatMessages();

    if (isChatUrlMode() && !alertMessage) {
      // Navigate back to clean / so Monetag + A-Ads resume on the Home Page
      window.location.assign('/');
      return;
    }

    state.inChatScreen = false;
    state.matchStatus = 'idle';
    state.manualBlurEnabled = false;
    setRemoteBlur(false);
    document.documentElement.classList.remove('chat-entry');
    document.body.classList.remove('in-chat', 'in-chat-mode');
    chatScreen.classList.remove('text-only');
    chatWorkspace.classList.remove('text-only');
    chatScreen.classList.add('hidden');
    landingScreen.classList.remove('hidden');

    if (alertMessage) {
      showLandingAlert(alertMessage);
    }
  }

  // -------------------------------------------------------------------------
  // Modals (Report & Legal)
  // -------------------------------------------------------------------------
  function openModal(modalEl) {
    modalEl.classList.remove('hidden');
  }

  function closeModal(modalEl) {
    modalEl.classList.add('hidden');
  }

  function openLegalTab(tabName) {
    legalTabs.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.legalTab === tabName);
    });
    Object.entries(legalPanels).forEach(([key, panel]) => {
      panel.classList.toggle('hidden', key !== tabName);
    });
    openModal(legalModal);
  }

  // -------------------------------------------------------------------------
  // Event Listeners
  // -------------------------------------------------------------------------
  startVideoBtn.addEventListener('click', () => enterChat('video'));
  startTextBtn.addEventListener('click', () => enterChat('text'));

  nextBtn.addEventListener('click', () => {
    state.isSearchingStopped = false;
    requestNextMatch();
  });
  overlayNextBtn.addEventListener('click', () => {
    state.isSearchingStopped = false;
    requestNextMatch();
  });
  textModeNextBtn.addEventListener('click', () => {
    state.isSearchingStopped = false;
    requestNextMatch();
  });

  stopBtn.addEventListener('click', () => {
    exitToLanding();
  });

  backHomeBtn.addEventListener('click', () => exitToLanding());
  overlayHomeBtn.addEventListener('click', () => exitToLanding());

  muteBtn.addEventListener('click', () => {
    if (!state.localStream) return;
    state.isMicMuted = !state.isMicMuted;
    state.localStream.getAudioTracks().forEach((track) => {
      track.enabled = !state.isMicMuted;
    });
    updateMediaControlUI();
  });

  camBtn.addEventListener('click', () => {
    if (!state.localStream) return;
    state.isCamOff = !state.isCamOff;
    state.localStream.getVideoTracks().forEach((track) => {
      track.enabled = !state.isCamOff;
    });
    updateMediaControlUI();
  });

  // Safety blur manual toggle & auto-unblur on media playback
  blurToggleBtn.addEventListener('click', () => {
    state.manualBlurEnabled = !state.manualBlurEnabled;
    setRemoteBlur(state.manualBlurEnabled);
  });

  remoteVideo.addEventListener('click', () => {
    if (state.isBlurred) {
      state.manualBlurEnabled = false;
      setRemoteBlur(false);
    }
  });

  remoteVideo.addEventListener('loadedmetadata', clearRemoteBlurIfAllowed);
  remoteVideo.addEventListener('canplay', clearRemoteBlurIfAllowed);
  remoteVideo.addEventListener('playing', clearRemoteBlurIfAllowed);

  // Chat submit & typing notifications
  chatForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (state.matchStatus !== 'connected' || !state.socket) return;

    const raw = chatInput.value;
    const filtered = clientFilterText(raw);
    if (filtered.blocked) {
      if (filtered.reason) {
        appendChatMessage('system', filtered.reason);
      }
      chatInput.value = '';
      return;
    }

    state.socket.emit('chat-message', { text: filtered.text });
    chatInput.value = '';

    if (state.isTypingSent) {
      state.isTypingSent = false;
      clearTimeout(state.typingTimer);
      state.socket.emit('stop-typing');
    }
  });

  chatInput.addEventListener('input', () => {
    if (state.matchStatus !== 'connected' || !state.socket) return;

    if (!state.isTypingSent && chatInput.value.trim().length > 0) {
      state.isTypingSent = true;
      state.socket.emit('typing');
    }

    clearTimeout(state.typingTimer);
    state.typingTimer = setTimeout(() => {
      if (state.isTypingSent && state.socket) {
        state.isTypingSent = false;
        state.socket.emit('stop-typing');
      }
    }, 1400);
  });

  // Report modal
  reportBtn.addEventListener('click', () => {
    reportForm.reset();
    openModal(reportModal);
  });

  reportForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const selected = reportForm.querySelector('input[name="report-reason"]:checked');
    const reason = selected ? selected.value : 'other';

    closeModal(reportModal);
    if (state.socket) {
      state.socket.emit('report-peer', { reason });
    }
  });

  // Legal modal triggers
  document.querySelectorAll('[data-open-legal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openLegalTab(btn.dataset.openLegal || 'terms');
    });
  });

  legalTabs.forEach((tab) => {
    tab.addEventListener('click', () => openLegalTab(tab.dataset.legalTab));
  });

  document.querySelectorAll('[data-close-modal]').forEach((el) => {
    el.addEventListener('click', () => {
      const target = document.getElementById(el.dataset.closeModal);
      if (target) closeModal(target);
    });
  });

  // Esc key: close open modal first; otherwise skip to next stranger in chat
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;

    if (!reportModal.classList.contains('hidden')) {
      closeModal(reportModal);
      return;
    }
    if (!legalModal.classList.contains('hidden')) {
      closeModal(legalModal);
      return;
    }
    if (state.inChatScreen && !state.isSearchingStopped) {
      e.preventDefault();
      requestNextMatch();
    }
  });

  // Keep body.in-chat-mode strictly synced with #chat-screen visibility
  function syncInChatBodyClass() {
    const isChatVisible = !chatScreen.classList.contains('hidden');
    document.body.classList.toggle('in-chat-mode', isChatVisible);
  }
  syncInChatBodyClass();

  if (typeof MutationObserver === 'function') {
    const chatVisibilityObserver = new MutationObserver(syncInChatBodyClass);
    chatVisibilityObserver.observe(chatScreen, {
      attributes: true,
      attributeFilter: ['class'],
    });
  }

  // Connect socket on page load; if ?chat=1 is in URL, auto-launch straight into chat
  ensureSocket();
  if (isChatUrlMode()) {
    const initialMode = restoreChatPrefs();
    enterChat(initialMode);
  }
})();
