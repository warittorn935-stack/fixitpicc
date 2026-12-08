// Vercel Serverless Function: authorize repair staff and DM the repair owner via Discord bot.
module.exports=async function handler(req,res){
 if(req.method!=='POST')return res.status(405).json({error:'Method not allowed'});
 try{
  const supabaseUrl=process.env.SUPABASE_URL,anonKey=process.env.SUPABASE_ANON_KEY,serviceRoleKey=process.env.SUPABASE_SERVICE_ROLE_KEY,botToken=process.env.DISCORD_BOT_TOKEN;
  if(!supabaseUrl||!anonKey||!serviceRoleKey||!botToken)return res.status(500).json({error:'Discord DM service is not configured'});
  const authHeader=req.headers.authorization||'',accessToken=authHeader.startsWith('Bearer ')?authHeader.slice(7):'';
  if(!accessToken)return res.status(401).json({error:'Unauthorized'});
  const authResponse=await fetch(`${supabaseUrl}/auth/v1/user`,{headers:{apikey:anonKey,Authorization:`Bearer ${accessToken}`}});
  if(!authResponse.ok)return res.status(401).json({error:'Invalid session'});
  const authUser=await authResponse.json();
  const {repairId,status}=req.body||{};
  if(!repairId||!Number.isFinite(Number(repairId))||typeof status!=='string')return res.status(400).json({error:'Invalid repair notification request'});
  const adminHeaders={apikey:serviceRoleKey,Authorization:`Bearer ${serviceRoleKey}`,'Content-Type':'application/json'};
  const actorUrl=new URL(`${supabaseUrl}/rest/v1/profiles`);actorUrl.search=new URLSearchParams({auth_user_id:`eq.${authUser.id}`,select:'id,role'}).toString();
  const actorResponse=await fetch(actorUrl,{headers:adminHeaders});if(!actorResponse.ok)throw new Error('Unable to verify staff profile');
  const actor=(await actorResponse.json())[0];if(!actor)return res.status(403).json({error:'Profile not found'});
  if(!['admin','technician'].includes(actor.role))return res.status(403).json({error:'Only repair staff can send status notifications'});
  const repairUrl=new URL(`${supabaseUrl}/rest/v1/repairs`);repairUrl.search=new URLSearchParams({id:`eq.${Number(repairId)}`,select:'id,customer_id,tech_id,payload'}).toString();
  const repairResponse=await fetch(repairUrl,{headers:adminHeaders});if(!repairResponse.ok)throw new Error('Unable to load repair');
  const repairRow=(await repairResponse.json())[0];if(!repairRow?.payload)return res.status(404).json({error:'Repair not found'});
  if(actor.role!=='admin'&&Number(repairRow.tech_id)!==Number(actor.id))return res.status(403).json({error:'Not authorized for this repair'});
  const r=repairRow.payload;if(r.status!==status)return res.status(409).json({error:'Repair status has not synced yet'});
  const customerId=repairRow.customer_id??r.customerId;if(!customerId)return res.status(200).json({ok:true,skipped:true,reason:'no repair owner'});
  const customerUrl=new URL(`${supabaseUrl}/rest/v1/profiles`);customerUrl.search=new URLSearchParams({id:`eq.${Number(customerId)}`,select:'discord_user_id'}).toString();
  const customerResponse=await fetch(customerUrl,{headers:adminHeaders});if(!customerResponse.ok)throw new Error('Unable to load repair owner profile');
  const customer=(await customerResponse.json())[0],discordUserId=customer?.discord_user_id;
  if(!discordUserId)return res.status(200).json({ok:true,skipped:true,reason:'Discord account not linked'});
  const statusText=({new:'แจ้งซ่อม',accepted:'รับงาน',checking:'กำลังตรวจสอบ',repairing:'กำลังซ่อม',waiting_parts:'รออะไหล่',done:'ซ่อมเสร็จ',returned:'ส่งคืน',cancelled:'ยกเลิก'})[r.status]||r.status;
  const embed={title:'🔧 อัปเดตสถานะงานซ่อม',color:r.status==='done'?3066993:r.status==='cancelled'?15158332:3447003,fields:[
   {name:'เลขที่ใบแจ้งซ่อม / รหัสงาน',value:String(r.no||repairRow.id),inline:true},
   {name:'สถานะใหม่',value:statusText,inline:true},
   {name:'อุปกรณ์ / อาการเสีย',value:String([r.type,r.brand,r.model].filter(Boolean).join(' ')+' — '+(r.symptom||'-')).slice(0,1024),inline:false},
   {name:'ช่างผู้รับผิดชอบ',value:String(r.techId?'มีผู้รับผิดชอบแล้ว':'ยังไม่มอบหมาย'),inline:true}
  ],timestamp:new Date().toISOString(),footer:{text:'PICC IT FixIT System'}};
  const note=String(r.note||'').trim();if(note)embed.fields.push({name:'หมายเหตุ',value:note.slice(0,1024),inline:false});
  const dmResponse=await fetch('https://discord.com/api/v10/users/@me/channels',{method:'POST',headers:{Authorization:`Bot ${botToken}`,'Content-Type':'application/json'},body:JSON.stringify({recipient_id:String(discordUserId)})});
  const dm=await dmResponse.json().catch(()=>({}));
  if(!dmResponse.ok||!dm.id){console.error('Discord create DM failed:',dmResponse.status,dm);return res.status(502).json({error:'เปิดห้อง DM ไม่สำเร็จ ผู้ใช้อาจปิดรับข้อความจากบอท หรือบอทไม่มีเซิร์ฟเวอร์ร่วมกับผู้ใช้'})}
  const messageResponse=await fetch(`https://discord.com/api/v10/channels/${encodeURIComponent(dm.id)}/messages`,{method:'POST',headers:{Authorization:`Bot ${botToken}`,'Content-Type':'application/json'},body:JSON.stringify({embeds:[embed]})});
  if(!messageResponse.ok){const details=await messageResponse.text();console.error('Discord DM send failed:',messageResponse.status,details);return res.status(502).json({error:'ส่ง Discord DM ไม่สำเร็จ'})}
  return res.status(200).json({ok:true});
 }catch(error){console.error('Discord DM notification error:',error);return res.status(500).json({error:'Discord DM notification failed'})}
};
