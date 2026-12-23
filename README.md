# Camlu — Random Live Video & Text Chat

**Camlu** is a fast, SEO-optimized, peer-to-peer random live video and text chat web application (inspired by Camloo & Omegle).

- **Frontend:** Vanilla HTML5, CSS3, and ES6+ JavaScript (`Orbitron` + `Poppins`, Dark AMOLED theme) built for instant deployment on **Vercel** (`https://camlu.vercel.app`).
- **Backend:** Node.js, Express, and Socket.io signaling/matchmaking server built for **Render** (free-tier friendly).
- **Media:** Peer-to-peer WebRTC (`RTCPeerConnection`) using Google public STUN servers (`stun:stun.l.google.com:19302`, `stun:stun1.l.google.com:19302`) with optional TURN support via `.env`.

---

## Project Structure

```text
camlu/
├── frontend/
│   ├── index.html        # Landing page (SEO, JSON-LD, GSC meta, Ad slots) & Live Chat UI
│   ├── style.css         # Dark AMOLED / Neon Cyan & Purple responsive styles + CLS-safe ad slots
│   ├── app.js            # WebRTC, Socket.io signaling, chat, blur shield & modals
│   ├── config.js         # Single place to configure SERVER_URL & STUN defaults
│   ├── vercel.json       # Clean URLs, static asset caching, and WebRTC-safe security headers
│   ├── terms.html        # Standalone Terms of Service page
│   ├── privacy.html      # Standalone Privacy Policy page
│   ├── favicon.svg       # Vector logo icon
│   ├── og-preview.svg    # Social sharing preview card
│   ├── robots.txt        # Search engine crawl directives
│   └── sitemap.xml       # Sitemap for Google Search Console
├── backend/
│   ├── server.js         # Matchmaking queue, WebRTC signaling, moderation & /health
│   ├── package.json
│   └── .env.example      # Environment variable template
└── README.md
```

---

## 1. Run Locally

### Start the Backend Signaling Server
```bash
cd backend
npm install
cp .env.example .env   # On Windows PowerShell: Copy-Item .env.example .env
node server.js
```
The server starts on `http://localhost:3000`. Verify it at `http://localhost:3000/health`.

### Serve the Frontend
Open a second terminal and serve `frontend/` over HTTP (required for WebRTC `getUserMedia`):
```bash
cd frontend
npx serve . -l 5500
```
Open `http://localhost:5500` in two browser tabs to test video/text matchmaking locally. (`frontend/config.js` automatically uses `http://localhost:3000` on `localhost` / `127.0.0.1`.)

---

## 2. Production Deployment Checklist (Render + Vercel + SEO + Ads)

### Step 1: Deploy Backend to Render
1. Push this repository to **GitHub**.
2. In [Render](https://render.com), click **New + -> Web Service** and connect your repo.
3. Configure the service:
   - **Root Directory:** `backend`
   - **Runtime:** `Node`
   - **Build Command:** `npm install`
   - **Start Command:** `node server.js`
   - **Health Check Path:** `/health`
4. Add environment variables from `backend/.env.example`:
   - `CORS_ORIGINS`: e.g. `https://camlu.vercel.app,https://*.vercel.app` (supports exact domains and wildcards).
   - `BAN_THRESHOLD=3`, `BAN_WINDOW_MINUTES=30`, `BAN_DURATION_MINUTES=60`.
   - *(Optional)* `TURN_URL`, `TURN_USERNAME`, `TURN_CREDENTIAL`.
5. Deploy and copy your live Render URL (e.g., `https://camlu-backend.onrender.com`).

### Step 2: Update `PRODUCTION_SERVER_URL` in `frontend/config.js`
Open `frontend/config.js` and replace the Render placeholder with your live Render URL:
```js
const PRODUCTION_SERVER_URL = 'https://camlu-backend.onrender.com';
```

### Step 3: Deploy Frontend to Vercel
1. If your Vercel subdomain is not `https://camlu.vercel.app` (e.g., `https://camlu-chat.vercel.app`), replace `https://camlu.vercel.app` in:
   - `frontend/index.html` (canonical, `og:url`, `og:image`, `twitter:image`, JSON-LD)
   - `frontend/terms.html` & `frontend/privacy.html` (canonical links)
   - `frontend/robots.txt` & `frontend/sitemap.xml`
2. In [Vercel](https://vercel.com), click **Add New Project** -> import your GitHub repository:
   - **Root Directory:** `frontend`
   - **Framework Preset:** `Other` (static site; `frontend/vercel.json` handles clean URLs, caching, and WebRTC-compatible security headers).
3. Click **Deploy**.

### Step 4: Verify in Google Search Console & Submit `sitemap.xml`
1. Open [Google Search Console](https://search.google.com/search-console) and add a **URL prefix** property using your exact Vercel URL (e.g., `https://camlu.vercel.app/`).
2. Select the **HTML tag** verification method and copy the `content` value.
3. Paste that value into `frontend/index.html` at:
   ```html
   <meta name="google-site-verification" content="PASTE_YOUR_GSC_CODE_HERE" />
   ```
   Commit and push so Vercel redeploys, then click **Verify** in Google Search Console.
4. Go to **Indexing -> Sitemaps**, enter `sitemap.xml` (`https://camlu.vercel.app/sitemap.xml`), and click **Submit**.
5. Run **URL Inspection -> Request Indexing** on `https://camlu.vercel.app/` and test your JSON-LD schema with Google's [Rich Results Test](https://search.google.com/test/rich-results).

### Step 5: Paste Banner Ad Scripts (Adsterra / Monetag)
`frontend/index.html` includes two CLS-safe banner ad slots styled in `frontend/style.css` (`<!-- PASTE AD NETWORK SCRIPT HERE (e.g., Adsterra / Monetag) -->`):
1. **Landing Page Slot (`#ad-slot-landing`):** Below the Start buttons and above the SEO content (`728x90` on desktop, `320x50` on mobile).
2. **Chat Screen Slot (`#ad-slot-chat`):** Anchored at the bottom of the chat panel on desktop and below the control bar on mobile (never overlapping the video feed).

Replace the placeholder `<span>` inside each `.ad-slot-banner` container with your Adsterra or Monetag banner script snippet, then redeploy to Vercel.
