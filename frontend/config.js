/**
 * Camlu Frontend Configuration
 * ---------------------------------------------------------------------------
 * Set PRODUCTION_SERVER_URL to your deployed Render backend URL before
 * deploying the /frontend folder to Vercel.
 */
(function (global) {
  'use strict';

  // Replace with your deployed Render backend URL before deploying frontend to Vercel
  const PRODUCTION_SERVER_URL = 'https://your-camlu-backend.onrender.com';
  const LOCAL_SERVER_URL = 'http://localhost:3000';

  const hostname = global.location ? global.location.hostname : '';
  const isLocal =
    !hostname ||
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]';

  global.CAMLU_CONFIG = {
    // Primary Socket.io & signaling backend URL
    SERVER_URL: global.CAMLU_SERVER_URL || (isLocal ? LOCAL_SERVER_URL : PRODUCTION_SERVER_URL),

    // Default Google public STUN servers (augmented at runtime by backend TURN/ICE config)
    ICE_SERVERS: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
    ],

    // Safety blur duration (ms) when a new video match connects
    AUTO_BLUR_MS: 2000,

    // Contact / Grievance email shown in legal pages & modals
    CONTACT_EMAIL: 'safety@yourdomain.com',
  };
})(window);
