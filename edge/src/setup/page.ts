// The setup page: plain HTML + JavaScript in one string (no framework, no outside files, works offline).
export const SETUP_PAGE = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>NetraIQ - set up this PC</title>
<style>
:root{--bg:#0f1420;--card:#171e2e;--line:#27304a;--text:#e8ecf6;--mut:#93a0bd;--acc:#4f8cff;--good:#3ecf8e;--bad:#ff6b6b;--warn:#f5b04c}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 Segoe UI,system-ui,sans-serif}
main{max-width:760px;margin:0 auto;padding:28px 18px 60px}h1{font-size:22px;margin:0 0 4px}p.sub{color:var(--mut);margin:0 0 22px}
section{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:20px;margin-bottom:18px}
h2{font-size:16px;margin:0 0 4px;display:flex;gap:10px;align-items:center}h2 .n{background:var(--acc);color:#fff;border-radius:50%;width:24px;height:24px;display:grid;place-items:center;font-size:13px}
h2 .tag{margin-left:auto;font-size:12px;font-weight:500;color:var(--good)}
.hint{color:var(--mut);font-size:13px;margin:0 0 14px}label{display:block;font-size:13px;color:var(--mut);margin:10px 0 4px}
input,select{width:100%;background:#0e1422;border:1px solid var(--line);color:var(--text);border-radius:9px;padding:9px 11px;font:inherit}
input:focus,select:focus{outline:2px solid var(--acc);border-color:transparent}.row{display:grid;grid-template-columns:1fr 1fr;gap:12px}.row3{display:grid;grid-template-columns:2fr 1fr 1fr;gap:12px}
button{background:var(--acc);border:0;color:#fff;border-radius:9px;padding:9px 16px;font:inherit;font-weight:600;cursor:pointer}button.o{background:transparent;border:1px solid var(--line);color:var(--text)}
button.d{background:transparent;border:1px solid var(--bad);color:var(--bad);padding:4px 10px;font-weight:500}button:disabled{opacity:.5;cursor:wait}.btns{display:flex;gap:10px;margin-top:16px;flex-wrap:wrap}
.msg{margin-top:12px;font-size:14px;padding:10px 12px;border-radius:9px;display:none}.msg.ok{display:block;background:rgba(62,207,142,.12);color:var(--good)}.msg.err{display:block;background:rgba(255,107,107,.12);color:var(--bad)}.msg.info{display:block;background:rgba(245,176,76,.12);color:var(--warn)}
table{width:100%;border-collapse:collapse;margin-top:6px;font-size:14px}td,th{text-align:left;padding:8px 6px;border-top:1px solid var(--line)}th{color:var(--mut);font-weight:500;border-top:0}
img.snap{max-width:100%;border-radius:10px;margin-top:12px;border:1px solid var(--line)}.hide{display:none}small{color:var(--mut)}
</style></head><body><main>
<h1>Set up this PC</h1><p class="sub">Sign in with your company's PC token, add the office Wi-Fi, then add your cameras. You only do this once.</p>

<section id="s1"><h2><span class="n">1</span>Sign in <span class="tag" id="t1"></span></h2>
<p class="hint">Your NetraIQ administrator creates a PC token for your company in the Admin portal. Paste the two lines it shows. The token is stored on this PC only and is never shown again.</p>
<label for="server">Server address</label><input id="server" placeholder="https://netraiq.example.com" autocomplete="off" spellcheck="false">
<label for="token">PC token</label><input id="token" type="password" placeholder="npc_..." autocomplete="off" spellcheck="false">
<div class="btns"><button id="b1">Check and save</button></div><div id="m1" class="msg"></div></section>

<section id="s2"><h2><span class="n">2</span>Office Wi-Fi <small>(optional)</small> <span class="tag" id="t2"></span></h2>
<p class="hint">Only needed if this PC reaches the cameras over Wi-Fi. The password is saved in Windows and never shown again; the PC rejoins this network if the connection drops.</p>
<div class="row"><div><label for="ssid">Network name</label><input id="ssid" autocomplete="off"></div>
<div><label for="wpass">Password</label><input id="wpass" type="password" autocomplete="new-password"></div></div>
<label for="sec">Security</label><select id="sec"><option value="wpa2">WPA2 / WPA3 password</option><option value="open">Open (no password)</option></select>
<div class="btns"><button id="b2">Save Wi-Fi</button></div><div id="m2" class="msg"></div></section>

<section id="s3"><h2><span class="n">3</span>Cameras <span class="tag" id="t3"></span></h2>
<table id="cams"><thead><tr><th>Name</th><th>Brand / address</th><th>Camera id</th><th></th></tr></thead><tbody></tbody></table>
<p class="hint" id="nocams" style="margin-top:10px">No cameras yet. Add the first one below.</p>
<h3 style="font-size:14px;margin:22px 0 0">Add a camera</h3>
<div class="row"><div><label for="brand">Brand</label><select id="brand"><option value="hikvision">Hikvision</option><option value="dahua">Dahua</option><option value="cpplus">CP Plus</option><option value="uniview">Uniview</option><option value="generic">Other (RTSP address)</option></select></div>
<div><label for="cname">Name</label><input id="cname" placeholder="Reception" autocomplete="off"></div></div>
<div class="row3"><div><label for="ip">Camera / recorder IP</label><input id="ip" placeholder="192.168.1.64" autocomplete="off"></div>
<div><label for="port">Web port <small>(optional)</small></label><input id="port" placeholder="80 / 443" inputmode="numeric"></div>
<div><label for="chan">Channel</label><input id="chan" value="1" inputmode="numeric"></div></div>
<div class="row"><div><label for="user">User name</label><input id="user" value="admin" autocomplete="off"></div>
<div><label for="cpass">Password</label><input id="cpass" type="password" autocomplete="new-password"></div></div>
<div id="gen" class="hide"><label for="rtsp">RTSP address <small>(without user name and password)</small></label><input id="rtsp" placeholder="rtsp://192.168.1.64:554/stream1" autocomplete="off">
<label for="snapurl">Picture address <small>(optional, http:// or https://)</small></label><input id="snapurl" autocomplete="off"></div>
<p class="hint" style="margin-top:12px">Use a channel number from 1 up. The camera is only saved after a test picture comes back.</p>
<div class="btns"><button class="o" id="b3t">Test camera</button><button id="b3s">Test and save</button></div>
<div id="m3" class="msg"></div><img id="snap" class="snap hide" alt="Test picture from the camera"></section>

<section id="restart" class="hide"><h2>Restart needed</h2><p class="hint" style="margin:0">Changes are saved. To use them, stop and start NetraIQ on this PC: run <b>run stop</b> and then <b>run</b> in the project folder.</p></section>
</main>
<script>
const $=id=>document.getElementById(id);
async function api(path,body){
  const r=await fetch('/setup/api/'+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json','X-NetraIQ-Setup':'1'},body:body===undefined?undefined:JSON.stringify(body)});
  const j=await r.json().catch(()=>({}));
  if(!r.ok) return {error:j.message||'The setup page could not be used from here.'};
  return j;
}
function msg(id,kind,text){const e=$(id);e.className='msg '+kind;e.textContent=text;}
function busy(b,on){b.disabled=on;}
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function restart(){$('restart').classList.remove('hide');}

async function load(){
  const s=await api('status');
  if(s.error){msg('m1','err',s.error);return;}
  $('t1').textContent=s.signedIn?'Signed in: '+(s.company?s.company.name:''):'';
  if(s.server)$('server').value=s.server;
  $('t2').textContent=s.wifi.length?'Saved: '+s.wifi.join(', '):'';
  if(!s.windows){$('b2').disabled=true;msg('m2','info','Wi-Fi setup is only available on Windows PCs.');}
  $('t3').textContent=s.cameras.length?s.cameras.length+' camera'+(s.cameras.length>1?'s':''):'';
  $('nocams').classList.toggle('hide',s.cameras.length>0);
  $('cams').querySelector('tbody').innerHTML=s.cameras.map(c=>'<tr><td>'+esc(c.name)+'</td><td>'+esc(c.preset||'')+(c.ip?' '+esc(c.ip):'')+'</td><td><small>'+esc(c.device)+(c.sends?'':' (not sending)')+'</small></td>'
    +'<td style="text-align:right"><button class="d" data-key="'+esc(c.key)+'" data-name="'+esc(c.name)+'">Remove</button></td></tr>').join('');
}
$('b1').onclick=async()=>{
  busy($('b1'),true);msg('m1','info','Checking with the server...');
  const r=await api('login/save',{server:$('server').value,token:$('token').value});
  busy($('b1'),false);
  if(r.error){msg('m1','err',r.error);return;}
  $('token').value='';
  msg('m1','ok','Signed in as '+r.company.name+' ('+r.cameras+' camera'+(r.cameras===1?'':'s')+' known to the server). Token saved on this PC.');restart();load();
};
$('b2').onclick=async()=>{
  busy($('b2'),true);msg('m2','info','Saving...');
  const r=await api('wifi',{ssid:$('ssid').value,password:$('wpass').value,security:$('sec').value==='open'?'open':'wpa2'});
  busy($('b2'),false);
  if(r.error){msg('m2','err',r.error);return;}
  $('wpass').value='';msg('m2','ok','Network saved. This PC will rejoin it if the connection drops.');restart();load();
};
$('brand').onchange=()=>$('gen').classList.toggle('hide',$('brand').value!=='generic');
function camBody(){return{preset:$('brand').value,name:$('cname').value,ip:$('ip').value,port:$('port').value,channel:$('chan').value,user:$('user').value,password:$('cpass').value,rtsp:$('rtsp').value,snapshotUrl:$('snapurl').value};}
function showSnap(r){const i=$('snap');if(r&&r.jpeg){i.src='data:image/jpeg;base64,'+r.jpeg;i.classList.remove('hide');}else i.classList.add('hide');}
$('b3t').onclick=async()=>{
  busy($('b3t'),true);showSnap();msg('m3','info','Asking the camera for a picture (up to 20 seconds)...');
  const r=await api('camera/test',camBody());busy($('b3t'),false);
  if(r.error||!r.ok){msg('m3','err',r.error);return;}
  showSnap(r);msg('m3','ok','The camera works: '+r.width+' x '+r.height+' picture, '+Math.round(r.bytes/1024)+' KB.');
};
$('b3s').onclick=async()=>{
  busy($('b3s'),true);showSnap();msg('m3','info','Testing and saving (up to 20 seconds)...');
  const r=await api('camera/save',camBody());busy($('b3s'),false);
  if(r.error){msg('m3','err',r.error);return;}
  $('cpass').value='';msg('m3','ok','Saved "'+r.name+'" as '+r.key+'. It starts after the restart below.');restart();load();
};
$('cams').onclick=async e=>{
  const b=e.target.closest('button[data-key]');if(!b)return;
  if(!confirm('Remove "'+b.dataset.name+'"? Its settings folder is kept aside, nothing is deleted.'))return;
  const r=await api('camera/remove',{key:b.dataset.key});
  if(r.error){msg('m3','err',r.error);return;}
  msg('m3','ok','Camera removed.');restart();load();
};
load();
</script></body></html>`;
