// Vercel Serverless Function: Discord OAuth2 identify + server-side code exchange.
const crypto = require('crypto');
const STATE_COOKIE = 'fixit_discord_oauth_state';
const STATE_MAX_AGE = 300;
function requestHost(req){return String(req.headers['x-forwarded-host']||req.headers.host||'').split(',')[0].trim().split(':')[0].toLowerCase()}
function cookieDomain(req){const host=requestHost(req);return host==='fixit-picc.site'||host.endsWith('.fixit-picc.site')?'; Domain=.fixit-picc.site':''}
function readCookie(req,name){
 for(const part of String(req.headers.cookie||'').split(';')){const i=part.indexOf('=');if(i<0)continue;if(part.slice(0,i).trim()===name){try{return decodeURIComponent(part.slice(i+1).trim())}catch(_){return part.slice(i+1).trim()}}}
 return '';
}
function setCookie(res,req,state){res.setHeader('Set-Cookie',`${STATE_COOKIE}=${encodeURIComponent(state)}; Max-Age=${STATE_MAX_AGE}; Path=/api/discord-oauth; HttpOnly; Secure; SameSite=Lax${cookieDomain(req)}`)}
function clearCookie(res,req){res.setHeader('Set-Cookie',`${STATE_COOKIE}=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/api/discord-oauth; HttpOnly; Secure; SameSite=Lax${cookieDomain(req)}`)}
function validState(x){return typeof x==='string'&&/^[a-f0-9]{64}$/i.test(x)}
module.exports=async function handler(req,res){
 const clientId=process.env.DISCORD_CLIENT_ID,clientSecret=process.env.DISCORD_CLIENT_SECRET,redirectUri=process.env.DISCORD_REDIRECT_URI;
 res.setHeader('Cache-Control','no-store, max-age=0');
 if(req.method==='GET'){
  if(!clientId||!redirectUri)return res.status(500).json({error:'ตั้งค่า DISCORD_CLIENT_ID และ DISCORD_REDIRECT_URI ใน Vercel ก่อน'});
  try{const u=new URL(redirectUri);if(u.protocol!=='https:'&&u.hostname!=='localhost')throw new Error('https required')}catch(_){return res.status(500).json({error:'DISCORD_REDIRECT_URI ต้องเป็น URL HTTPS ที่ถูกต้อง'})}
  let state=String(req.query?.new||'')==='1'?'':readCookie(req,STATE_COOKIE);if(!validState(state))state=crypto.randomBytes(32).toString('hex');
  setCookie(res,req,state);return res.status(200).json({clientId,redirectUri,state});
 }
 if(req.method!=='POST'){res.setHeader('Allow','GET, POST');return res.status(405).json({error:'Method not allowed'})}
 try{
  if(!clientId||!clientSecret||!redirectUri)throw new Error('Discord OAuth environment variables are missing');
  const {code,state,redirectUri:submittedUri}=req.body||{};
  if(typeof code!=='string'||!code.trim()||code.length>4096||!validState(state)){clearCookie(res,req);return res.status(400).json({error:'ข้อมูล Discord authorization ไม่ถูกต้อง'})}
  if(!validState(readCookie(req,STATE_COOKIE))||readCookie(req,STATE_COOKIE)!==state){clearCookie(res,req);return res.status(400).json({error:'ตรวจสอบ Discord OAuth state ไม่ผ่านหรือหมดอายุ กรุณาเริ่มเชื่อมต่อใหม่'})}
  if(submittedUri!==redirectUri){clearCookie(res,req);return res.status(400).json({error:'Discord Redirect URI ไม่ตรงกับค่าที่ตั้งไว้บน Vercel'})}
  clearCookie(res,req);
  const tokenResponse=await fetch('https://discord.com/api/v10/oauth2/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:clientId,client_secret:clientSecret,grant_type:'authorization_code',code,redirect_uri:redirectUri})});
  const token=await tokenResponse.json().catch(()=>({}));
  if(!tokenResponse.ok||!token.access_token){console.error('Discord token exchange failed:',tokenResponse.status,token.error);return res.status(400).json({error:'แลกเปลี่ยน Discord authorization code ไม่สำเร็จ ตรวจสอบ Client Secret และ Redirect URI'})}
  const userResponse=await fetch('https://discord.com/api/v10/users/@me',{headers:{Authorization:`Bearer ${token.access_token}`}});
  const user=await userResponse.json().catch(()=>({}));
  if(!userResponse.ok||!user.id){console.error('Discord identify failed:',userResponse.status);return res.status(400).json({error:'อ่านข้อมูลบัญชี Discord ไม่สำเร็จ'})}
  return res.status(200).json({state,userId:String(user.id),username:String(user.global_name||user.username||'').slice(0,100)});
 }catch(error){clearCookie(res,req);console.error('Discord OAuth error:',error);return res.status(500).json({error:'เกิดข้อผิดพลาดระหว่างเชื่อมต่อ Discord'})}
};
