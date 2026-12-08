// Vercel Serverless Function: verify the logged-in staff member, then push status to repair owner.
module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const supabaseUrl = process.env.SUPABASE_URL;
    const anonKey = process.env.SUPABASE_ANON_KEY;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const lineToken = process.env.LINE_CHANNEL_ACCESS_TOKEN;
    if (!supabaseUrl || !anonKey || !serviceRoleKey || !lineToken) {
      return res.status(500).json({ error: 'Notification service is not configured' });
    }

    const authHeader = req.headers.authorization || '';
    const accessToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
    if (!accessToken) return res.status(401).json({ error: 'Unauthorized' });

    // Verify the caller's Supabase access token; never trust a user/profile ID from the browser.
    const authResponse = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: { apikey: anonKey, Authorization: `Bearer ${accessToken}` }
    });
    if (!authResponse.ok) return res.status(401).json({ error: 'Invalid session' });
    const authUser = await authResponse.json();

    const { repairId, status } = req.body || {};
    if (!repairId || !Number.isFinite(Number(repairId)) || typeof status !== 'string') {
      return res.status(400).json({ error: 'Invalid repair notification request' });
    }

    const adminHeaders = {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      'Content-Type': 'application/json'
    };
    const profileUrl = new URL(`${supabaseUrl}/rest/v1/profiles`);
    profileUrl.search = new URLSearchParams({
      auth_user_id: `eq.${authUser.id}`,
      select: 'id,role'
    }).toString();
    const actorResponse = await fetch(profileUrl, { headers: adminHeaders });
    if (!actorResponse.ok) throw new Error('Unable to verify staff profile');
    const actors = await actorResponse.json();
    const actor = actors[0];
    if (!actor) return res.status(403).json({ error: 'Profile not found' });
    if (!['admin', 'technician'].includes(actor.role)) {
      return res.status(403).json({ error: 'Only repair staff can send status notifications' });
    }

    const repairUrl = new URL(`${supabaseUrl}/rest/v1/repairs`);
    repairUrl.search = new URLSearchParams({
      id: `eq.${Number(repairId)}`,
      select: 'id,customer_id,tech_id,payload'
    }).toString();
    const repairResponse = await fetch(repairUrl, { headers: adminHeaders });
    if (!repairResponse.ok) throw new Error('Unable to load repair');
    const repairs = await repairResponse.json();
    const repair = repairs[0];
    if (!repair || !repair.payload) return res.status(404).json({ error: 'Repair not found' });

    // The caller may be an administrator or the technician assigned to this repair.
    if (actor.role !== 'admin' && Number(repair.tech_id) !== Number(actor.id)) {
      return res.status(403).json({ error: 'Not authorized for this repair' });
    }

    const r = repair.payload;
    // Read canonical status/details from the database, not from browser-supplied text.
    if (r.status !== status) return res.status(409).json({ error: 'Repair status has not synced yet' });
    const customerId = repair.customer_id ?? r.customerId;
    if (!customerId) return res.status(200).json({ ok: true, skipped: true });

    const customerUrl = new URL(`${supabaseUrl}/rest/v1/profiles`);
    customerUrl.search = new URLSearchParams({
      id: `eq.${Number(customerId)}`,
      select: 'line_user_id'
    }).toString();
    const customerResponse = await fetch(customerUrl, { headers: adminHeaders });
    if (!customerResponse.ok) throw new Error('Unable to load repair owner profile');
    const customers = await customerResponse.json();
    const lineUserId = customers[0] && customers[0].line_user_id;

    // A missing LINE link is normal: silently skip without affecting repair processing.
    if (!lineUserId) return res.status(200).json({ ok: true, skipped: true });

    const statusText = ({
      new: 'แจ้งซ่อม', accepted: 'รับงาน', checking: 'กำลังตรวจสอบ',
      repairing: 'กำลังซ่อม', waiting_parts: 'รออะไหล่',
      done: 'ซ่อมเสร็จ', returned: 'ส่งคืน', cancelled: 'ยกเลิก'
    })[r.status] || r.status;

    const message = [
      'PICC IT FixIT System แจ้งอัปเดตสถานะงานซ่อม',
      `เลขที่งาน: ${r.no || repair.id}`,
      `อุปกรณ์: ${[r.type, r.brand, r.model].filter(Boolean).join(' ') || '-'}`,
      `สถานะใหม่: ${statusText}`
    ].join('\n');

    const pushResponse = await fetch('https://api.line.me/v2/bot/message/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${lineToken}`
      },
      body: JSON.stringify({
        to: lineUserId,
        messages: [{ type: 'text', text: message }]
      })
    });

    if (!pushResponse.ok) {
      const details = await pushResponse.text();
      console.error('LINE push failed:', pushResponse.status, details);
      return res.status(502).json({ error: 'LINE push failed' });
    }
    return res.status(200).json({ ok: true });
  } catch (error) {
    console.error('LINE notification error:', error);
    return res.status(500).json({ error: 'LINE notification failed' });
  }
};
