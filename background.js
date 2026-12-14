// Service worker: calls the ZeroGPT AI image detector and caches the
// response per LinkedIn profile URL in chrome.storage.local.

const API_URL = 'https://api.zerogpt.com/api/dashboard/aiImageDetect';
const CACHE_PREFIX = 'aiImageDetect:';

const inFlight = new Map(); // profileUrl -> Promise
let apiKeyPromise = null;

// Read app_api_key from the .env file in the extension folder.
function loadApiKey() {
  if (!apiKeyPromise) {
    apiKeyPromise = fetch(chrome.runtime.getURL('.env'))
      .catch(() => {
        // A missing file makes fetch() reject with a vague "Failed to fetch".
        throw new Error('Cannot read .env: put it in the extension folder (next to manifest.json), then reload the extension');
      })
      .then((res) => {
        if (!res.ok) throw new Error(`Cannot read .env (HTTP ${res.status})`);
        return res.text();
      })
      .then((text) => {
        for (const line of text.split(/\r?\n/)) {
          const m = line.match(/^\s*app_api_key\s*=\s*["']?([^"'\s#]+)/);
          if (m) return m[1];
        }
        throw new Error('app_api_key not found in .env');
      })
      .catch((err) => {
        apiKeyPromise = null; // try again on the next request
        throw err;
      });
  }
  return apiKeyPromise;
}

// ZeroGPT response (not documented in the OpenAPI spec, seen in tests):
//   data.result                             AI likelihood, 0-100
//   data.result_details.final_result        "AI Generated" | "Real"
//   data.result_details.final_label_confidence  confidence in that label
function extractAiScore(response) {
  const score = Number(response?.data?.result);
  if (Number.isFinite(score) && score >= 0 && score <= 100) return score;
  const d = response?.data?.result_details;
  const conf = Number(d?.final_label_confidence);
  if (typeof d?.final_result === 'string' && Number.isFinite(conf)) {
    return /real|human/i.test(d.final_result) ? 100 - conf : conf;
  }
  return null;
}

const EXT_BY_TYPE = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };

// First bytes identify the real file format (FF D8 FF = JPEG, 89 50 4E 47 = PNG,
// 52 49 46 46 = RIFF/WebP, 3C = "<", which means HTML).
async function magicBytes(blob, n = 12) {
  const bytes = new Uint8Array(await blob.slice(0, n).arrayBuffer());
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ');
}

async function callDetector(imageUrl) {
  const apiKey = await loadApiKey();

  const imgRes = await fetch(imageUrl, { credentials: 'omit' });
  const blob = await imgRes.blob();
  const type = (blob.type || imgRes.headers.get('content-type') || '').split(';')[0].trim();
  const filename = `profile.${EXT_BY_TYPE[type] || 'jpg'}`;

  // Log exactly what we upload. Expand "blob" in the console to inspect it.
  console.log('[AI photo check] Upload', {
    imageUrl,
    httpStatus: imgRes.status,
    contentType: type,
    sizeBytes: blob.size,
    filename,
    magicBytes: await magicBytes(blob),
    blob,
  });

  if (!imgRes.ok) throw new Error(`Cannot download profile photo (HTTP ${imgRes.status})`);
  if (!EXT_BY_TYPE[type]) throw new Error(`Profile photo download is not an image (content-type "${type}")`);

  const form = new FormData();
  // The filename extension must match the real format. LinkedIn serves the
  // 800px crop as PNG, and ZeroGPT rejected a PNG named "profile.jpg".
  form.append('file', new Blob([blob], { type }), filename);

  const res = await fetch(API_URL, {
    method: 'POST',
    headers: { ApiKey: apiKey },
    body: form,
  });

  let json;
  try {
    json = await res.json();
  } catch {
    throw new Error(`ZeroGPT returned a non-JSON response (HTTP ${res.status})`);
  }
  console.log('[AI photo check] ZeroGPT response', json);

  // ZeroGPT returns HTTP 200 with success:false for errors such as
  // "Not enough credits". We do not cache errors.
  if (!res.ok || json?.success === false) {
    const msg = json?.message || json?.detail || `HTTP ${res.status}`;
    throw new Error(`ZeroGPT: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
  }
  return json;
}

async function detect(profileUrl, imageUrl) {
  const cacheKey = CACHE_PREFIX + profileUrl;
  const stored = await chrome.storage.local.get(cacheKey);
  const cached = stored[cacheKey];
  if (cached) {
    return { score: extractAiScore(cached.response), fromCache: true, checkedAt: cached.checkedAt };
  }

  if (!inFlight.has(profileUrl)) {
    const p = (async () => {
      const response = await callDetector(imageUrl);
      const entry = { response, imageUrl, checkedAt: new Date().toISOString() };
      await chrome.storage.local.set({ [cacheKey]: entry });
      return { score: extractAiScore(response), fromCache: false, checkedAt: entry.checkedAt };
    })().finally(() => inFlight.delete(profileUrl));
    inFlight.set(profileUrl, p);
  }
  return inFlight.get(profileUrl);
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type !== 'aipf-detect') return false;
  detect(msg.profileUrl, msg.imageUrl)
    .then((result) => sendResponse({ ok: true, ...result }))
    .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
  return true; // keep the channel open for the async response
});
