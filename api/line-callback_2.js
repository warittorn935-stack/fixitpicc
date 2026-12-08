// Vercel Serverless Function: LINE Login config (GET) and authorization-code exchange (POST).
// Keep LINE_LOGIN_CHANNEL_SECRET server-side only.
module.exports = async function handler(req, res) {
  const channelId = process.env.LINE_LOGIN_CHANNEL_ID;
  const channelSecret = process.env.LINE_LOGIN_CHANNEL_SECRET;
  const configuredRedirectUri = process.env.LINE_REDIRECT_URI;

  if (req.method === 'GET') {
    if (!channelId || !configuredRedirectUri) {
      return res.status(500).json({ error: 'LINE Login configuration is incomplete. Set LINE_LOGIN_CHANNEL_ID and LINE_REDIRECT_URI.' });
    }
    try {
      const redirect = new URL(configuredRedirectUri);
      if (redirect.protocol !== 'https:' && redirect.hostname !== 'localhost') {
        return res.status(500).json({ error: 'LINE_REDIRECT_URI must use HTTPS.' });
      }
    } catch {
      return res.status(500).json({ error: 'LINE_REDIRECT_URI is not a valid absolute URL.' });
    }
    return res.status(200).json({ channelId, redirectUri: configuredRedirectUri });
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    if (!channelId || !channelSecret || !configuredRedirectUri) {
      return res.status(500).json({ error: 'LINE Login environment variables are missing.' });
    }

    const body = req.body || {};
    const { code, state, redirectUri } = body;
    if (typeof code !== 'string' || !code.trim() || code.length > 4096 ||
        typeof state !== 'string' || !/^[a-f0-9]{64}$/i.test(state)) {
      return res.status(400).json({ error: 'Missing or invalid LINE authorization code/state.' });
    }

    // The browser receives this exact URI from this endpoint for both authorize and token exchange.
    if (typeof redirectUri !== 'string' || redirectUri !== configuredRedirectUri) {
      return res.status(400).json({ error: 'Redirect URI mismatch. LINE_REDIRECT_URI must exactly match the URI used to start LINE Login.' });
    }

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
      } catch {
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
    console.error('LINE callback error:', error);
    return res.status(500).json({ error: 'เกิดข้อผิดพลาดภายในขณะเชื่อมต่อ LINE กรุณาลองใหม่อีกครั้ง' });
  }
};
