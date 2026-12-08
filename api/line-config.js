// Public LINE Login configuration. Channel ID is public; the channel secret is never exposed.
module.exports = async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const channelId = process.env.LINE_LOGIN_CHANNEL_ID;
  if (!channelId) return res.status(503).json({ error: 'LINE Login is not configured' });
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({ channelId });
};
