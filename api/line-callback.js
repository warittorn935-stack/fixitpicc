// Vercel Serverless Function: exchange LINE Login authorization code and read LINE profile.
module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const { code, state, redirectUri } = req.body || {};
    const channelId = process.env.LINE_LOGIN_CHANNEL_ID;
    const channelSecret = process.env.LINE_LOGIN_CHANNEL_SECRET;
    const configuredRedirectUri = process.env.LINE_REDIRECT_URI;

    if (!channelId || !channelSecret || !configuredRedirectUri) {
      return res.status(500).json({ error: 'LINE Login environment variables are missing' });
    }
    if (typeof code !== 'string' || !code || typeof state !== 'string' || !state) {
      return res.status(400).json({ error: 'Missing authorization code or state' });
    }
    // Do not allow a browser to exchange a code against an arbitrary redirect URI.
    if (redirectUri !== configuredRedirectUri) {
      return res.status(400).json({ error: 'Redirect URI mismatch' });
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
      return res.status(400).json({ error: 'LINE token exchange failed' });
    }

    const profileResponse = await fetch('https://api.line.me/v2/profile', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });
    const profile = await profileResponse.json().catch(() => ({}));
    if (!profileResponse.ok || !profile.userId) {
      console.error('LINE profile request failed:', profileResponse.status);
      return res.status(400).json({ error: 'Unable to retrieve LINE profile' });
    }

    return res.status(200).json({
      state,
      userId: profile.userId,
      displayName: profile.displayName || '',
      pictureUrl: profile.pictureUrl || ''
    });
  } catch (error) {
    console.error('LINE callback error:', error);
    return res.status(500).json({ error: 'Internal LINE callback error' });
  }
};
