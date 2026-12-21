// Vercel Serverless Function: Discord shared-channel notifications + targeted DMs.
// Secrets are read only from Vercel Environment Variables; never put webhook URLs in app.js.
const STATUS_LABELS = {
  new: 'แจ้งซ่อมใหม่', accepted: 'รับงานแล้ว', checking: 'กำลังตรวจสอบ',
  repairing: 'กำลังซ่อม', waiting_parts: 'รออะไหล่', done: 'ซ่อมเสร็จ',
  returned: 'ส่งคืนแล้ว', cancelled: 'ยกเลิกงาน'
};

const EVENT_LABELS = {
  new_ticket: 'มีใบแจ้งซ่อมใหม่เข้าระบบ',
  assigned: 'มีการมอบหมายงานให้ช่าง',
  status: 'อัปเดตสถานะงานซ่อม',
  payment_submitted: 'ลูกค้าส่งสลิปชำระเงิน',
  payment_approved: 'อนุมัติการชำระเงินแล้ว',
  payment_rejected: 'ปฏิเสธสลิปการชำระเงิน'
};

function json(res, status, body) {
  return res.status(status).json(body);
}

async function readJson(response) {
  return response.json().catch(() => ({}));
}

async function discordSendDM(botToken, discordUserId, embed) {
  if (!discordUserId) return { skipped: true };
  const dmResponse = await fetch('https://discord.com/api/v10/users/@me/channels', {
    method: 'POST',
    headers: { Authorization: `Bot ${botToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ recipient_id: String(discordUserId) })
  });
  const dm = await readJson(dmResponse);
  if (!dmResponse.ok || !dm.id) throw new Error(`Discord DM channel HTTP ${dmResponse.status}`);

  const messageResponse = await fetch(`https://discord.com/api/v10/channels/${encodeURIComponent(dm.id)}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bot ${botToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ embeds: [embed], allowed_mentions: { parse: [] } })
  });
  if (!messageResponse.ok) throw new Error(`Discord DM message HTTP ${messageResponse.status}`);
  return { sent: true };
}

async function discordSendWebhook(url, embed) {
  if (!url) return { skipped: true };
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ embeds: [embed], allowed_mentions: { parse: [] } })
  });
  if (!response.ok) throw new Error(`Discord channel webhook HTTP ${response.status}`);
  return { sent: true };
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return json(res, 405, { error: 'Method not allowed' });
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const botToken = process.env.DISCORD_BOT_TOKEN;
  const statusWebhook = process.env.DISCORD_STATUS_WEBHOOK_URL;
  const staffWebhook = process.env.DISCORD_STAFF_WEBHOOK_URL;

  if (!supabaseUrl || !anonKey || !serviceRoleKey || !botToken || !statusWebhook || !staffWebhook) {
    return json(res, 500, { error: 'Discord service is not fully configured in Vercel Environment Variables' });
  }

  try {
    const authHeader = req.headers.authorization || '';
    const accessToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
    if (!accessToken) return json(res, 401, { error: 'Unauthorized' });

    const authResponse = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: { apikey: anonKey, Authorization: `Bearer ${accessToken}` }
    });
    if (!authResponse.ok) return json(res, 401, { error: 'Invalid session' });
    const authUser = await readJson(authResponse);

    // Require verified email for privileged notification workflow.
    if (!authUser.email_confirmed_at) {
      return json(res, 403, { error: 'กรุณายืนยันอีเมลก่อนใช้งานระบบ' });
    }

    const { repairId, eventType, status, eventKey } = req.body || {};
    const allowedEvents = ['new_ticket', 'assigned', 'status', 'payment_submitted', 'payment_approved', 'payment_rejected'];
    if (!Number.isSafeInteger(Number(repairId)) || Number(repairId) <= 0 || !allowedEvents.includes(eventType) ||
        typeof eventKey !== 'string' || eventKey.length < 12 || eventKey.length > 180 ||
        !/^[A-Za-z0-9:_-]+$/.test(eventKey)) {
      return json(res, 400, { error: 'Invalid Discord notification request' });
    }

    const adminHeaders = {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      'Content-Type': 'application/json'
    };
    const profileUrl = new URL(`${supabaseUrl}/rest/v1/profiles`);
    profileUrl.search = new URLSearchParams({ auth_user_id: `eq.${authUser.id}`, select: 'id,role,active' }).toString();
    const actorResponse = await fetch(profileUrl, { headers: adminHeaders });
    if (!actorResponse.ok) throw new Error('Unable to verify actor profile');
    const actor = (await readJson(actorResponse))[0];
    if (!actor || actor.active === false) return json(res, 403, { error: 'Active profile not found' });

    const repairUrl = new URL(`${supabaseUrl}/rest/v1/repairs`);
    repairUrl.search = new URLSearchParams({ id: `eq.${Number(repairId)}`, select: 'id,customer_id,tech_id,payload' }).toString();
    const repairResponse = await fetch(repairUrl, { headers: adminHeaders });
    if (!repairResponse.ok) throw new Error('Unable to load repair');
    const repairRow = (await readJson(repairResponse))[0];
    if (!repairRow || !repairRow.payload) return json(res, 404, { error: 'Repair not found' });

    const repair = repairRow.payload;
    const customerId = Number(repairRow.customer_id ?? repair.customerId);
    const techId = Number(repairRow.tech_id ?? repair.techId) || null;
    const isAdmin = actor.role === 'admin';
    const isAssignedTech = actor.role === 'technician' && techId === Number(actor.id);
    const isOwner = actor.role === 'customer' && customerId === Number(actor.id);

    if (eventType === 'new_ticket' && (!isOwner || repair.status !== 'new'))
      return json(res, 403, { error: 'Only the repair owner can announce a new repair' });
    if (eventType === 'assigned' && (!isAdmin || !techId))
      return json(res, 403, { error: 'Only an administrator can announce an assignment' });
    if (eventType === 'status' && (!(isAdmin || isAssignedTech) || typeof status !== 'string' || repair.status !== status || !STATUS_LABELS[status]))
      return json(res, 403, { error: 'Not authorized for this repair status event' });
    if (eventType === 'payment_submitted' && (!isOwner || repair.payment?.status !== 'pending_verify'))
      return json(res, 403, { error: 'Only the repair owner can announce a submitted slip' });
    if (eventType === 'payment_approved' && (!isAdmin || repair.payment?.status !== 'paid'))
      return json(res, 403, { error: 'Only an administrator can announce approved payment' });
    if (eventType === 'payment_rejected' && (!isAdmin || repair.payment?.status !== 'rejected'))
      return json(res, 403, { error: 'Only an administrator can announce rejected payment' });

    // Atomically claim an event key. Retries of the same client event will not send twice.
    const claimResponse = await fetch(`${supabaseUrl}/rest/v1/rpc/fixit_claim_discord_event`, {
      method: 'POST', headers: adminHeaders,
      body: JSON.stringify({ p_event_key: eventKey, p_event_type: eventType, p_repair_id: Number(repairId) })
    });
    if (!claimResponse.ok) throw new Error('Discord event deduplication SQL is not installed');
    const claimResult = await readJson(claimResponse);
    const claimed = Array.isArray(claimResult) ? claimResult[0] : claimResult;
    if (claimed === false || claimed?.fixit_claim_discord_event === false)
      return json(res, 200, { ok: true, duplicate: true });

    const statusText = STATUS_LABELS[repair.status] || repair.status || '-';
    const paymentText = ({ pending_verify: 'รอตรวจสอบสลิป', paid: 'ชำระเงินแล้ว', rejected: 'สลิปไม่ผ่าน', unpaid: 'รอชำระเงิน' })[repair.payment?.status] || '-';
    const embed = {
      title: `🔧 ${EVENT_LABELS[eventType]}`,
      color: eventType === 'payment_rejected' || repair.status === 'cancelled' ? 15158332 :
        eventType === 'payment_approved' || repair.status === 'done' ? 3066993 : 3447003,
      fields: [
        { name: 'เลขที่ใบแจ้งซ่อม', value: String(repair.no || repairRow.id), inline: true },
        { name: 'สถานะงาน', value: String(statusText), inline: true },
        { name: 'อุปกรณ์', value: String([repair.type, repair.brand, repair.model].filter(Boolean).join(' ') || '-').slice(0, 1024), inline: true },
        { name: 'อาการเสีย', value: String(repair.symptom || '-').slice(0, 1024), inline: false },
        { name: 'แผนกวิชา', value: String(repair.department || '-').slice(0, 1024), inline: true },
        { name: 'ช่างผู้รับผิดชอบ', value: techId ? 'มีช่างผู้รับผิดชอบแล้ว' : 'รอมอบหมายช่าง', inline: true }
      ],
      timestamp: new Date().toISOString(),
      footer: { text: 'PICC IT FixIT System' }
    };
    if (eventType.startsWith('payment_')) embed.fields.push({ name: 'สถานะการชำระเงิน', value: paymentText, inline: true });

    const deliveryErrors = [];
    const deliveries = await Promise.allSettled([
      discordSendWebhook(statusWebhook, embed),
      discordSendWebhook(staffWebhook, embed)
    ]);
    deliveries.forEach((result) => { if (result.status === 'rejected') deliveryErrors.push(result.reason.message); });

    const profileById = async (id) => {
      if (!id) return null;
      const url = new URL(`${supabaseUrl}/rest/v1/profiles`);
      url.search = new URLSearchParams({ id: `eq.${Number(id)}`, select: 'id,role,active,discord_user_id' }).toString();
      const response = await fetch(url, { headers: adminHeaders });
      if (!response.ok) throw new Error('Unable to load Discord recipient profile');
      return (await readJson(response))[0] || null;
    };

    const recipientIds = new Set();
    if (['assigned', 'status', 'payment_submitted', 'payment_approved', 'payment_rejected'].includes(eventType) && techId)
      recipientIds.add(techId);
    if (['status', 'payment_approved', 'payment_rejected'].includes(eventType) && customerId)
      recipientIds.add(customerId);

    const recipients = await Promise.all([...recipientIds].map(profileById));
    if (eventType === 'payment_submitted') {
      const adminsUrl = new URL(`${supabaseUrl}/rest/v1/profiles`);
      adminsUrl.search = new URLSearchParams({ role: 'eq.admin', active: 'eq.true', select: 'id,role,active,discord_user_id' }).toString();
      const adminsResponse = await fetch(adminsUrl, { headers: adminHeaders });
      if (adminsResponse.ok) recipients.push(...await readJson(adminsResponse));
    }

    const uniqueRecipients = [...new Map(recipients.filter(x => x && x.active !== false && x.discord_user_id)
      .map(x => [String(x.discord_user_id), x])).values()];
    const dmResults = await Promise.allSettled(uniqueRecipients.map(x => discordSendDM(botToken, x.discord_user_id, embed)));
    dmResults.forEach((result) => { if (result.status === 'rejected') deliveryErrors.push(result.reason.message); });

    // Mark as completed even when a recipient has disabled DMs: do not duplicate successful channel posts on retries.
    const eventUrl = new URL(`${supabaseUrl}/rest/v1/discord_notification_events`);
    eventUrl.search = new URLSearchParams({ event_key: `eq.${eventKey}` }).toString();
    await fetch(eventUrl, {
      method: 'PATCH', headers: { ...adminHeaders, Prefer: 'return=minimal' },
      body: JSON.stringify({ status: 'completed', completed_at: new Date().toISOString(), last_error: deliveryErrors.join('; ').slice(0, 1000) || null })
    });

    return json(res, 200, { ok: true, partial: deliveryErrors.length > 0, dmRecipients: uniqueRecipients.length });
  } catch (error) {
    console.error('Discord event notification error:', error);
    return json(res, 500, { error: 'Discord notification failed; the main repair workflow is unaffected' });
  }
};
