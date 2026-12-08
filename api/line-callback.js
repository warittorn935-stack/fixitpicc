// Vercel Serverless Function: LINE Login config (GET) and authorization-code exchange (POST).
// Keep LINE_LOGIN_CHANNEL_SECRET server-side only.
const crypto = require('crypto');

const STATE_COOKIE = 'fixit_line_oauth_state';
const STATE_MAX_AGE = 300; // 5 minutes

function requestHost(req) {
  return String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0].trim().split(':')[0].toLowerCase();
}

function cookieDomain(req) {
  const host = requestHost(req);
  // Share OAuth state between https://fixit-picc.site and https://www.fixit-picc.site.
  return host === 'fixit-picc.site' || host.endsWith('.fixit-picc.site')
    ? '; Domain=.fixit-picc.site'
    : '';
}

function readCookie(req, name) {
  const raw = String(req.headers.cookie || '');
  for (const part of raw.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    if (key !== name) continue;
    try { return decodeURIComponent(part.slice(index + 1).trim()); }
    catch (_) { return part.slice(index + 1).trim(); }
  }
  return '';
}

function setStateCookie(res, req, state) {
  res.setHeader('Set-Cookie',
    `${STATE_COOKIE}=${encodeURIComponent(state)}; Max-Age=${STATE_MAX_AGE}; Path=/api/line-callback; HttpOnly; Secure; SameSite=Lax${cookieDomain(req)}`
  );
}

function clearStateCookie(res, req) {
  res.setHeader('Set-Cookie',
    `${STATE_COOKIE}=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/api/line-callback; HttpOnly; Secure; SameSite=Lax${cookieDomain(req)}`
  );
}

function validState(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
}

module.exports = async function handler(req, res) {
  const channelId = process.env.LINE_LOGIN_CHANNEL_ID;
  const channelSecret = process.env.LINE_LOGIN_CHANNEL_SECRET;
  const configuredRedirectUri = process.env.LINE_REDIRECT_URI;

  res.setHeader('Cache-Control', 'no-store, max-age=0');

  if (req.method === 'GET') {
    if (!channelId || !configuredRedirectUri) {
      return res.status(500).json({ error: 'LINE Login configuration is incomplete. Set LINE_LOGIN_CHANNEL_ID and LINE_REDIRECT_URI.' });
    }

    try {
      const redirect = new URL(configuredRedirectUri);
      if (redirect.protocol !== 'https:' && redirect.hostname !== 'localhost') {
        return res.status(500).json({ error: 'LINE_REDIRECT_URI must use HTTPS.' });
      }

      // Reuse the existing short-lived state cookie on callback-domain changes.
      // If there is no valid cookie, create a fresh state.
      const forceNewState = String((req.query && req.query.new) || '') === '1';
      let state = forceNewState ? '' : readCookie(req, STATE_COOKIE);
      if (!validState(state)) state = crypto.randomBytes(32).toString('hex');
      setStateCookie(res, req, state);

      return res.status(200).json({
        channelId,
        redirectUri: configuredRedirectUri,
        state
      });
    } catch (_) {
      return res.status(500).json({ error: 'LINE_REDIRECT_URI is not a valid absolute URL.' });
    }
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    if (!channelId || !channelSecret || !configuredRedirectUri) {
      clearStateCookie(res, req);
      return res.status(500).json({ error: 'LINE Login environment variables are missing.' });
    }

    const body = req.body || {};
    const { code, state, redirectUri } = body;

    if (typeof code !== 'string' || !code.trim() || code.length > 4096 || !validState(state)) {
      clearStateCookie(res, req);
      return res.status(400).json({ error: 'Missing or invalid LINE authorization code/state.' });
    }

    // Server-side state validation is authoritative; it works across www/apex hosts.
    const cookieState = readCookie(req, STATE_COOKIE);
    if (!validState(cookieState) || cookieState !== state) {
      clearStateCookie(res, req);
      return res.status(400).json({ error: 'ตรวจสอบ LINE OAuth state ไม่ผ่านหรือหมดอายุ กรุณาเริ่มเชื่อมต่อใหม่' });
    }

    if (typeof redirectUri !== 'string' || redirectUri !== configuredRedirectUri) {
      clearStateCookie(res, req);
      return res.status(400).json({ error: 'Redirect URI mismatch. LINE_REDIRECT_URI must exactly match the URI used to start LINE Login.' });
    }

    // State has been checked and the authorization code is single-use; clear cookie now.
    clearStateCookie(res, req);

    const tokenResponse = await fetch('https://api.line.me/oauth2/v2.1/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: configuredRedirectUri,
        client_id: channelId,
        client_secret: channelSecret
      })
    });
    const tokenData = await tokenResponse.json().catch(() => ({}));
    if (!tokenResponse.ok || !tokenData.access_token) {
      console.error('LINE token exchange failed:', tokenData.error || tokenResponse.status);
      return res.status(400).json({ error: 'แลกเปลี่ยน LINE authorization code ไม่สำเร็จ กรุณาเริ่มเชื่อมต่อใหม่ และตรวจสอบ Channel ID/Secret กับ Callback URL' });
    }

    const profileResponse = await fetch('https://api.line.me/v2/profile', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });
    const profile = await profileResponse.json().catch(() => ({}));
    if (!profileResponse.ok || typeof profile.userId !== 'string' || !profile.userId) {
      console.error('LINE profile request failed:', profileResponse.status);
      return res.status(400).json({ error: 'อ่านข้อมูลโปรไฟล์ LINE ไม่สำเร็จ กรุณาลองเชื่อมต่อใหม่' });
    }

    const pictureUrl = typeof profile.pictureUrl === 'string' ? profile.pictureUrl : '';
    let safePictureUrl = '';
    if (pictureUrl) {
      try {
        const parsedPictureUrl = new URL(pictureUrl);
        if (parsedPictureUrl.protocol === 'https:') safePictureUrl = parsedPictureUrl.toString();
      } catch (_) {
        // Ignore malformed profile image URLs; the LINE account can still be connected.
      }
    }

    return res.status(200).json({
      state,
      userId: profile.userId,
      displayName: typeof profile.displayName === 'string' ? profile.displayName.slice(0, 100) : '',
      pictureUrl: safePictureUrl
    });
  } catch (error) {
    clearStateCookie(res, req);
    console.error('LINE callback error:', error);
    return res.status(500).json({ error: 'เกิดข้อผิดพลาดภายในขณะเชื่อมต่อ LINE กรุณาลองใหม่อีกครั้ง' });
  }
};
