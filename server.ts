import { readdirSync, readFileSync } from 'fs';
import express from 'express';
import { createServer } from 'http';
import { Server, Socket } from 'socket.io';
import { randomUUID, randomInt } from 'crypto';
import { fener } from './fener.ts';

type Phase = 'defense'|'lobby'|'dealing'|'reveal'|'clue'|'vote'|'result';
interface Player { id:string; token:string; sid:string; name:string; avatar:string; color:string; ready:boolean; online:boolean; bot?:boolean; score:number }
interface Word { word:string; category:string }
interface Room { chat:{by:string;text:string}[]; round:number; first:number; tie:boolean; code:string; host:string; game:string; phase:Phase; players:Player[]; used:string[]; category:string; endsAt:number;
  turn:number; clues:{by:string;text:string}[]; votes:Record<string,string>; candidates:string[]; secret?:Word; imposter?:string; result?:object; timer?:NodeJS.Timeout }

const norm=(t:string)=>t.normalize('NFC').toLocaleLowerCase('tr').replace(/ı/g,'i');
// exact word, suffixed root (with consonant softening) or a truncated root
const hits=(clue:string,secret:string)=>{const c=norm(clue),w=norm(secret);return [w.replace(/ /g,''),...w.split(' ')].filter(p=>p.length>2).some(p=>{
 const soft=({p:'b',ç:'c',t:'d',k:'[ğg]'} as Record<string,string>)[p.slice(-1)];return c.startsWith(p)||(soft&&new RegExp('^'+p.slice(0,-1)+soft).test(c))||(c.length>3&&p.startsWith(c))})};
const ONE=/^[\p{L}\p{N}]+$/u;
const speaker=(r:Room)=>r.players[(r.first+r.turn)%3];
const CLUES:Record<string,Record<string,string>>={'İbadet': {'Abdest': 'su temizlik yıkanmak hazırlık musluk', 'Ezan': 'müezzin minare çağrı vakit ses', 'Zekât': 'mal fakir yardım nisap paylaşmak', 'Oruç': 'sabır açlık sahur iftar niyet', 'Namaz': 'secde kıble rükû vakit seccade', 'Umre': 'ihram tavaf Mekke yolculuk ziyaret', 'Sadaka': 'iyilik yardım tebessüm vermek fakir'}, 'Mekân': {'Cami': 'cemaat kubbe halı minare imam', 'Kâbe': 'Mekke tavaf kıble siyah hac', 'Medrese': 'ilim talebe ders müderris tarihi', 'Minare': 'uzun şerefe müezzin ince yüksek', 'Mihrap': 'imam kıble oyuk ön süsleme', 'Minber': 'hutbe cuma basamak imam merdiven', 'Şadırvan': 'su avlu musluk serinlik çeşme'}, 'Zaman': {'Ramazan': 'oruç teravih sahur ay mukabele', 'Bayram': 'sevinç ziyaret harçlık şeker kutlama', 'Sahur': 'gece davul niyet uyanmak yemek', 'İftar': 'akşam hurma sofra davet top', 'Kandil': 'gece mübarek simit dua ışık'}, 'Eşya': {'Tesbih': 'boncuk zikir saymak imame ip', 'Seccade': 'halı secde sermek kıble yumuşak', 'Rahle': 'ahşap okumak katlanır kitap ders', 'Takke': 'baş örgü beyaz giymek ince', 'Misvak': 'diş temizlik ağaç sünnet fırça', 'Hurma': 'tatlı çekirdek iftar Medine meyve'}};
const PACK:Word[]=Object.entries(CLUES).flatMap(([category,w])=>Object.keys(w).map(word=>({word,category})));
const GENERIC:Record<string,string[]>={'İbadet':['sevap','niyet','huzur'],'Mekân':['mimari','ziyaret','huzur'],'Zaman':['bereket','aile','heyecan'],'Eşya':['küçük','evde','lazım']};
const any=<T,>(a:T[])=>a[randomInt(a.length)];
async function ask(prompt:string):Promise<string> {
  const key=process.env.ANTHROPIC_API_KEY; if(!key) return '';
  try { const res=await fetch('https://api.anthropic.com/v1/messages',{method:'POST',signal:AbortSignal.timeout(6000),
      headers:{'x-api-key':key,'anthropic-version':'2023-06-01','content-type':'application/json'},
      body:JSON.stringify({model:'claude-haiku-5-5',max_tokens:1000,messages:[{role:'user',content:prompt}]})});
    const d:any=await res.json(); return d.content.find((b:any)=>b.type==='text').text.trim(); } catch { return ''; }
}
const brief=(r:Room,p:Player)=>`Türkçe "sahtekâr kelime" oyunundasın. Konu: ${r.category}. ${p.id===r.imposter?'Sen sahtekârsın, gizli kelimeyi bilmiyorsun; diğerlerine uyum sağla.':'Gizli kelime: '+r.secret!.word+'. Sahtekâr anlamasın diye dolaylı konuş.'} İpuçları: ${r.clues.map(c=>r.players.find(x=>x.id===c.by)?.name+': '+c.text).join(', ')||'yok'}.`;
// The imposter bot only ever uses the category and the public clues.
async function botClue(r:Room,p:Player):Promise<string> {
  const imp=p.id===r.imposter, said=r.clues.map(c=>norm(c.text));
  const ok=(t:string)=>ONE.test(t)&&!said.includes(norm(t))&&(imp||!hits(t,r.secret!.word));
  const ai=await ask(brief(r,p)+' Yalnızca tek kelimelik yeni bir ipucu yaz.'); if(ok(ai)) return ai;
  let list:string[]=[];
  if(!imp) list=CLUES[r.category]?.[r.secret!.word]?.split(' ')||[];
  else { const best=Object.values(CLUES[r.category]||{}).map(v=>v.split(' ')).map(l=>({l,n:l.filter(x=>said.includes(norm(x))).length})).sort((a,b)=>b.n-a.n)[0]; if(best?.n) list=best.l; }
  const free=list.filter(ok); return free.length?any(free):any(GENERIC[r.category]||['huzur','güzel','önemli']);
}
async function botVote(r:Room,p:Player):Promise<string> {
  const others=r.players.filter(x=>x.id!==p.id&&r.candidates.includes(x.id));
  const ai=await ask(brief(r,p)+` Sahtekâr olarak kime oy veriyorsun? Yalnızca şu adlardan birini yaz: ${others.map(x=>x.name).join(' / ')}`);
  const pick=others.find(x=>ai===x.name); if(pick) return pick.id;
  if(p.id===r.imposter) return any(others).id;
  const known=(CLUES[r.category]?.[r.secret!.word]||'').split(' ').map(norm);
  const score=(id:string)=>r.clues.filter(c=>c.by===id&&known.includes(norm(c.text))).length;
  const low=Math.min(...others.map(x=>score(x.id))); return any(others.filter(x=>score(x.id)===low)).id;
}
function botAct(r:Room) {
  const turn=r.turn, phase=r.phase, same=()=>rooms.get(r.code)===r&&r.phase===phase&&r.turn===turn;
  if(phase==='clue'&&speaker(r).bot) { const p=speaker(r); setTimeout(async()=>{ if(!same())return; const text=await botClue(r,p); if(same()){ r.clues.push({by:p.id,text}); advance(r); } },2500); }
  if(phase==='vote') r.players.filter(p=>p.bot).forEach((p,i)=>setTimeout(async()=>{ if(!same())return; const id=await botVote(r,p); if(!same())return; r.votes[p.id]=id; Object.keys(r.votes).length===3?tally(r):sync(r); },3000+i*1500));
}
const rooms = new Map<string,Room>();
const app = express(); app.get('/', (_q, res) => {
  // Accept the page even if the upload changed its name.
  const files = readdirSync(process.cwd());
  const page = files.find(f => f === 'index.html') || files.find(f => /htm/i.test(f));
  if (!page) return res.status(404).send('<meta charset="utf-8">Oyun sayfası (index.html) depoda yok. Depodaki dosyalar: ' + files.map(f => f.replace(/</g, '')).join(' | '));
  res.type('html').send(readFileSync(page, 'utf8'));
});
const http = createServer(app); const io = new Server(http); fener(io);

async function pickWord(used:string[]):Promise<Word> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (key) try {
    const res = await fetch('https://api.anthropic.com/v1/messages', { method:'POST', signal:AbortSignal.timeout(6000),
      headers:{'x-api-key':key,'anthropic-version':'2023-06-01','content-type':'application/json'},
      body:JSON.stringify({ model:'claude-haiku-5-5', max_tokens:1000, messages:[{role:'user',content:
        `Pick one secret Turkish word from everyday Islamic life, such as worship, places, times or objects (category in Turkish too). Never use names of God, prophets, angels, companions or other revered persons, or names of holy books for a 3-player imposter party game. It must be a concrete, widely known, family-friendly noun that allows many indirect clues. The category must be broad enough not to give the word away. Do not use: ${used.join(', ')||'none'}. Random seed: ${randomInt(1e6)}. Reply with JSON only: {"word":"...","category":"..."}`}] }) });
    const data:any = await res.json();
    const w = JSON.parse(data.content.find((b:any)=>b.type==='text').text.match(/\{[\s\S]*\}/)![0]);
    if (typeof w.word==='string' && typeof w.category==='string' && !used.includes(w.word.toLowerCase())) return w;
  } catch {}
  const fresh = PACK.filter(w=>!used.includes(w.word.toLowerCase()));
  const pool = fresh.length ? fresh : PACK;
  return pool[randomInt(pool.length)];
}

// Allow-list: secret, imposter, tokens and live votes never leave the server.
const view = (r:Room) => ({ code:r.code, host:r.host, phase:r.phase, category:r.category, endsAt:r.endsAt, now:Date.now(),
  turnId:r.phase==='clue'?speaker(r)?.id:null, clues:r.clues, voted:Object.keys(r.votes), candidates:r.candidates, result:r.result,
  players:r.players.map(({token,sid,...p})=>p) });
const sync = (r:Room) => io.to(r.code).emit('state', view(r));
const deal = (r:Room,p:Player) => r.secret && io.to(p.sid).emit('secret', p.id===r.imposter ? {imposter:true} : {imposter:false,word:r.secret.word});

function go(r:Room, phase:Phase, secs=0, next?:()=>void) {
  clearTimeout(r.timer); r.phase=phase; r.endsAt=secs?Date.now()+secs*1000:0;
  if (next) r.timer=setTimeout(next, secs*1000);
  sync(r); botAct(r);
}
async function start(r:Room) {
  Object.assign(r,{clues:[],votes:{},turn:0,tie:false,first:r.round++%3,result:undefined,secret:undefined,category:''});
  r.players.forEach(p=>p.ready=false);
  go(r,'dealing');
  r.secret = await pickWord(r.used); r.used.push(r.secret.word.toLowerCase()); r.category=r.secret.category;
  r.imposter = r.players[randomInt(3)].id;
  r.players.forEach(p=>{ if(p.bot) p.ready=true; else deal(r,p); });
  go(r,'reveal',20,()=>clue(r));
}
const clue = (r:Room):void => go(r,'clue',20,()=>{ r.clues.push({by:speaker(r).id,text:'—'}); advance(r); });
function advance(r:Room) {
  if (++r.turn < 6) return clue(r);
  r.candidates=r.players.map(p=>p.id); vote(r);
}
const vote = (r:Room) => { r.votes={}; go(r,'vote',r.tie?15:75,()=>tally(r)); };
function tally(r:Room) {
  const count:Record<string,number>={};
  Object.values(r.votes).forEach(id=>count[id]=(count[id]||0)+1);
  const max=Math.max(0,...Object.values(count));
  const top=Object.keys(count).filter(id=>count[id]===max);
  if (top.length!==1 && !r.tie) { r.tie=true; if(top.length) r.candidates=top; r.votes={}; return go(r,'defense',10,()=>vote(r)); }
  const caught = top.length===1 && top[0]===r.imposter;
  r.players.forEach(p=>{ if(p.id===r.imposter) p.score+=caught?0:2; else if(caught) p.score+=r.votes[p.id]===r.imposter?2:1; });
  r.result={caught,imposter:r.imposter,word:r.secret!.word,votes:r.votes};
  go(r,'result');
}

io.on('connection',(s:Socket)=>{
  let r:Room|undefined, me:Player|undefined;
  const clean=(v:unknown,n:number)=>String(v??'').trim().slice(0,n);
  s.on('join',(d:any,ack:(x:object)=>void)=>{
    if (typeof ack!=='function') return;
    let code=clean(d?.code,4).toUpperCase();
    if (!code) { do code=Array.from({length:4},()=>'ABCDEFGHJKMNPQRSTUVWXYZ'[randomInt(23)]).join(''); while(rooms.has(code));
      rooms.set(code,{code,host:'',game:'imposter',chat:[],round:0,first:0,tie:false,phase:'lobby',players:[],used:[],category:'',endsAt:0,turn:0,clues:[],votes:{},candidates:[]}); }
    const room=rooms.get(code); if(!room) return ack({error:'Bu kodla oda yok.'});
    let p=room.players.find(x=>x.token===d?.token);
    if (!p) {
      if (room.players.length>=3 || room.phase!=='lobby') return ack({error:'Oda dolu.'});
      p={id:randomUUID(),token:randomUUID(),sid:'',name:clean(d?.name,14)||'Guest',avatar:clean(d?.avatar,8),color:/^#[0-9a-f]{6}$/i.test(d?.color)?d.color:'#ffb627',ready:false,online:true,score:0};
      room.players.push(p); room.host ||= p.id;
    }
    r=room; me=p; p.sid=s.id; p.online=true; s.join(code);
    ack({id:p.id,token:p.token,code}); sync(room); deal(room,p); s.emit('chatlog',room.chat);
  });
  s.on('ready',()=>{ if(!r||!me) return;
    if(r.phase==='lobby'){ me.ready=!me.ready; sync(r); }
    else if(r.phase==='reveal'){ me.ready=true; r.players.every(p=>p.ready)?clue(r):sync(r); } });
  s.on('start',()=>{ if(r && me?.id===r.host && (r.phase==='result' || (r.phase==='lobby' && r.players.length===3 && r.players.every(p=>p.ready)))) start(r); });
  let last=0;
  s.on('chat',(t:unknown)=>{ if(!r||!me||!['lobby','vote','defense','result'].includes(r.phase)||Date.now()-last<800) return;
    const text=clean(t,120); if(!text) return; last=Date.now();
    r.chat=[...r.chat,{by:me.name,text}].slice(-30); io.to(r.code).emit('chatlog',r.chat); });
  s.on('bots',()=>{ if(!r||me?.id!==r.host||r.phase!=='lobby') return;
    const alone=r.players.length===1;
    for(const name of ['Elif','Yusuf']) if(r.players.length<3) r.players.push({id:randomUUID(),token:randomUUID(),sid:'',name,avatar:'🤖',color:'#3ddc97',ready:true,online:true,bot:true,score:0});
    alone?start(r):sync(r); });
  s.on('clue',(t:unknown)=>{ if(!r||!me||r.phase!=='clue'||speaker(r).id!==me.id) return;
    const text=clean(t,24); if(!ONE.test(text)) return s.emit('oops','Tek kelime yaz: boşluk ve noktalama yok.');
    // Only word-holders are checked, so a rejection cannot help the imposter guess.
    if(me.id!==r.imposter && hits(text,r.secret!.word)) return s.emit('oops','Kelimenin kendisi ya da kökü olmaz.');
    r.clues.push({by:me.id,text}); advance(r); });
  s.on('vote',(id:string)=>{ if(!r||!me||r.phase!=='vote'||id===me.id||!r.candidates.includes(id)) return;
    r.votes[me.id]=id; Object.keys(r.votes).length===3?tally(r):sync(r); });
  s.on('disconnect',()=>{ const room=r, p=me; if(!room||!p||p.sid!==s.id) return;
    p.online=false; sync(room);
    setTimeout(()=>{ if(p.online) return;
      if(room.phase==='lobby') room.players=room.players.filter(x=>x!==p);
      if(room.host===p.id) room.host=room.players.find(x=>x.online&&!x.bot)?.id||room.host;
      if(!room.players.some(x=>x.online&&!x.bot)){ clearTimeout(room.timer); rooms.delete(room.code); } else sync(room);
    },30000); });
});
http.listen(Number(process.env.PORT)||3000,()=>console.log('http://localhost:3000'));
