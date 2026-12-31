import { randomInt, randomUUID } from 'crypto';
import { Server, Socket } from 'socket.io';

type Role='vampir'|'bekci'|'attar'|'kadi'|'koylu';
type Phase='lobby'|'night'|'morning'|'talk'|'vote'|'defense'|'judge'|'evening'|'end';
interface P { id:string; token:string; sid:string; name:string; bot:boolean; online:boolean; alive:boolean; role:Role; used:boolean; dreamed:boolean; note:string }
interface R { code:string; host:string; phase:Phase; day:number; players:P[]; picks:Record<string,string>; lamp:string; accused:string; pardon:boolean; log:string[]; chat:{by:string;text:string}[]; seen:string; trace:string[]; winner:string; endsAt:number; timer?:NodeJS.Timeout }

const rooms=new Map<string,R>(), MS=Number(process.env.FENER_MS)||1000;
const BOTS=['Elif','Yusuf','Zeynep','Ömer','Meryem','Hamza','Sümeyye','Kerem','Nur'];
const any=<T,>(a:T[])=>a[randomInt(a.length)];
const mix=<T,>(a:T[])=>{for(let i=a.length-1;i>0;i--){const j=randomInt(i+1);[a[i],a[j]]=[a[j],a[i]]}return a};
const living=(r:R)=>r.players.filter(p=>p.alive);
const get=(r:R,id:string)=>r.players.find(p=>p.id===id);
const player=(name:string,bot:boolean):P=>({id:randomUUID(),token:randomUUID(),sid:'',name,bot,online:true,alive:true,role:'koylu',used:false,dreamed:false,note:''});

export function fener(io:Server){
  // Each player gets their own view: other people's roles are only sent when the game ends.
  const sync=(r:R)=>r.players.filter(p=>!p.bot&&p.sid).forEach(me=>io.to(me.sid).emit('fener',{
    code:r.code,host:r.host,phase:r.phase,day:r.day,endsAt:r.endsAt,now:Date.now(),lamp:r.lamp,accused:r.accused,log:r.log.slice(-6),winner:r.winner,
    me:{id:me.id,role:me.role,alive:me.alive,used:me.used,dreamed:me.dreamed,note:me.note,pick:r.picks[me.id]||''},
    players:r.players.map(p=>({id:p.id,name:p.name,bot:p.bot,online:p.online,alive:p.alive,
      role:r.phase==='end'||p===me||(me.role==='vampir'&&p.role==='vampir'&&r.phase!=='lobby')?p.role:''}))}));
  const say=(r:R,by:string,text:string)=>{r.chat=[...r.chat,{by,text}].slice(-30);r.players.forEach(p=>p.sid&&io.to(p.sid).emit('chatlog',r.chat))};
  const go=(r:R,phase:Phase,secs:number,next?:(r:R)=>void)=>{
    clearTimeout(r.timer);r.phase=phase;r.picks={};
    if(!living(r).some(p=>!p.bot))secs=Math.min(secs,6);
    r.endsAt=secs?Date.now()+secs*MS:0; if(next)r.timer=setTimeout(()=>next(r),secs*MS); sync(r);
  };
  const over=(r:R)=>{
    const v=living(r).filter(p=>p.role==='vampir').length;
    if(v&&v<living(r).length-v)return false;
    r.winner=v?'Vampirler kazandı':'Köy kazandı'; go(r,'end',0); return true;
  };
  function start(r:R){
    for(const n of BOTS) if(r.players.length<5&&!r.players.some(p=>p.name===n)) r.players.push(player(n,true));
    const n=r.players.length;
    const roles:Role[]=['vampir','bekci','attar']; if(n>=6)roles.push('kadi'); if(n>=7)roles.push('vampir');
    while(roles.length<n)roles.push('koylu'); mix(roles); mix(r.players);
    r.players.forEach((p,i)=>Object.assign(p,{role:roles[i],alive:true,used:false,dreamed:false,note:''}));
    Object.assign(r,{day:1,lamp:'',accused:'',log:[],winner:'',chat:[],trace:[],seen:''}); night(r);
  }
  const night=(r:R)=>go(r,'night',30,morning);
  function morning(r:R){
    const alive=living(r), vamps=alive.filter(p=>p.role==='vampir'), prey=alive.filter(p=>p.role!=='vampir');
    const chosen=vamps.filter(v=>r.picks[v.id]);
    const attacker=any(chosen.length?chosen:vamps), target=get(r,r.picks[attacker.id])||any(prey);
    const attar=alive.find(p=>p.role==='attar'&&!p.used), bekci=alive.find(p=>p.role==='bekci');
    const heal=attar?(attar.bot?(randomInt(3)?'':any(alive).id):r.picks[attar.id]||''):'';
    if(heal)attar!.used=true;
    r.seen='';
    if(bekci){
      const house=get(r,r.picks[bekci.id])||any(alive.filter(p=>p!==bekci));
      const came=[house===target?attacker:null,heal===house.id&&attar!==house?attar:null].filter(Boolean) as P[];
      bekci.note=`${r.day}. gece ${house.name} evine gelen: ${mix(came).map(p=>p.name).join(', ')||'kimse'}.`;
      if(bekci.bot&&came.includes(attacker))r.seen=attacker.id;
    }
    const saved=heal===target.id; if(!saved)target.alive=false;
    r.log.push(saved?`${r.day}. sabah: Bu gece kimse ölmedi.`:`${r.day}. sabah: ${target.name} ısırıldı.`);
    r.trace=[];
    const seat=(id:string)=>r.players.findIndex(p=>p.id===id), gap=Math.abs(seat(r.lamp)-seat(target.id));
    if(r.lamp&&(gap<=1||gap===r.players.length-1)){
      const others=mix(living(r).filter(p=>p!==attacker&&p!==target)).slice(0,living(r).length>5?2:1);
      const list=mix([attacker,...others]); r.trace=list.map(p=>p.id);
      r.log.push(`🏮 ${any(['Uzun bir gölge','Çamurlu ayak izi','Kopmuş bir düğme'])}: şunlardan biri: ${list.map(p=>p.name).join(', ')}.`);
    }
    if(!over(r))go(r,'morning',8,talk);
  }
  function talk(r:R){
    go(r,'talk',90,vote);
    living(r).filter(p=>p.bot).forEach((p,i)=>setTimeout(()=>{
      if(r.phase!=='talk'||!rooms.has(r.code))return;
      const pool=living(r).filter(x=>x!==p&&(r.trace.includes(x.id)||!r.trace.length)&&!(p.role==='vampir'&&x.role==='vampir'));
      const x=any(pool.length?pool:living(r).filter(y=>y!==p));
      say(r,p.name,r.seen&&p.role==='bekci'&&get(r,r.seen)?.alive?`Ben Bekçiyim, ${get(r,r.seen)!.name} gece gezmeye çıkmış!`
        :any([`${x.name} bana şüpheli geliyor.`,`${x.name}, dün gece neredeydin?`,'Acele etmeyelim, izlere bakalım.']));
    },(3+i*4)*MS));
  }
  const vote=(r:R)=>go(r,'vote',30,count);
  // A bot vampire never targets its partner; others follow the watchman or the trace.
  function botChoice(r:R,p:P){
    const o=living(r).filter(x=>x!==p&&!(p.role==='vampir'&&x.role==='vampir'));
    const seen=o.find(x=>x.id===r.seen); if(seen&&p.role!=='vampir')return seen.id;
    const t=o.filter(x=>r.trace.includes(x.id)); return any(t.length?t:o).id;
  }
  function count(r:R){
    living(r).filter(p=>p.bot).forEach(p=>r.picks[p.id]=botChoice(r,p));
    const c:Record<string,number>={}; Object.values(r.picks).forEach(id=>c[id]=(c[id]||0)+1);
    const max=Math.max(0,...Object.values(c)), top=Object.keys(c).filter(id=>c[id]===max);
    if(top.length!==1){r.log.push('Oylar eşit çıktı, kimse gitmedi.');return evening(r)}
    r.accused=top[0];r.pardon=false; go(r,'defense',10,x=>go(x,'judge',15,verdict));
  }
  function verdict(r:R){
    const a=get(r,r.accused)!, jury=living(r).filter(p=>p!==a);
    jury.filter(p=>p.bot).forEach(p=>r.picks[p.id]=p.role==='vampir'?(a.role==='vampir'?'no':'yes'):(a.id===r.seen||randomInt(3)?'yes':'no'));
    const yes=jury.filter(p=>r.picks[p.id]==='yes').length, no=jury.filter(p=>r.picks[p.id]==='no').length;
    const kadi=living(r).find(p=>p.role==='kadi'&&!p.used);
    if(yes>no){
      if(kadi&&(r.pardon||(kadi.bot&&kadi===a))){kadi.used=true;r.log.push(`⚖️ Kadı, ${a.name} hakkındaki kararı iptal etti.`)}
      else{a.alive=false;r.log.push(`${a.name} idam edildi.`)}
    } else r.log.push(`Köy ${a.name} için af dedi.`);
    if(!over(r))evening(r);
  }
  const evening=(r:R)=>{r.accused='';go(r,'evening',20,lantern)};
  function lantern(r:R){
    living(r).filter(p=>p.bot).forEach(p=>r.picks[p.id]=any(living(r)).id);
    const c:Record<string,number>={}; Object.values(r.picks).forEach(id=>c[id]=(c[id]||0)+1);
    const max=Math.max(0,...Object.values(c));
    r.lamp=any(Object.keys(c).filter(id=>c[id]===max))||any(living(r)).id;
    r.log.push(`🏮 Fener ${get(r,r.lamp)!.name} evinin önünde.`); r.day++; night(r);
  }
  // Skip the wait once every living human who can act has acted.
  function early(r:R){
    const h=living(r).filter(p=>!p.bot&&p.online&&(
      r.phase==='night'?p.role==='vampir'||p.role==='bekci'||(p.role==='attar'&&!p.used):r.phase!=='judge'||p.id!==r.accused));
    const next=({night:morning,talk:vote,vote:count,judge:verdict,evening:lantern} as Partial<Record<Phase,(r:R)=>void>>)[r.phase];
    if(next&&h.length&&h.every(p=>r.picks[p.id])){clearTimeout(r.timer);next(r)} else sync(r);
  }

  io.on('connection',(s:Socket)=>{
    let r:R|undefined, me:P|undefined, last=0;
    const clean=(v:unknown,n:number)=>String(v??'').trim().slice(0,n);
    s.on('fjoin',(d:any,ack:(x:object)=>void)=>{
      if(typeof ack!=='function')return;
      let code=clean(d?.code,4);
      if(!code){do code=String(randomInt(1000,10000));while(rooms.has(code));
        rooms.set(code,{code,host:'',phase:'lobby',day:0,players:[],picks:{},lamp:'',accused:'',pardon:false,log:[],chat:[],seen:'',trace:[],winner:'',endsAt:0})}
      const room=rooms.get(code); if(!room)return ack({error:'Bu kodla oda yok.'});
      let p=room.players.find(x=>x.token===d?.token);
      if(!p){
        if(room.phase!=='lobby'||room.players.length>=10)return ack({error:'Oda dolu ya da oyun başlamış.'});
        let name=clean(d?.name,14)||'Misafir'; while(room.players.some(x=>x.name===name)||BOTS.includes(name))name=name.slice(0,12)+' '+randomInt(2,10);
        p=player(name,false); room.players.push(p); room.host||=p.id;
      }
      r=room;me=p;p.sid=s.id;p.online=true;
      ack({token:p.token,code}); sync(room); s.emit('chatlog',room.chat);
    });
    s.on('fstart',()=>{if(r&&me?.id===r.host&&(r.phase==='lobby'||r.phase==='end')){r.players=r.players.filter(p=>p.bot||p.online);start(r)}});
    s.on('fpick',(v:unknown)=>{
      if(!r||!me||!me.alive)return; const id=clean(v,40), t=get(r,id), f=r.phase;
      if(f==='judge'){if(me.id===r.accused||(id!=='yes'&&id!=='no'))return}
      else if(f==='talk'){if(id!=='skip')return}
      else if(f==='night'){
        if(!t?.alive||me.role==='koylu'||me.role==='kadi'||(me.role==='attar'&&me.used)||(me.role==='vampir'&&t.role==='vampir')||(me.role==='bekci'&&t===me))return}
      else if(f==='vote'){if(!t?.alive||t===me)return}
      else if(f!=='evening'||!t?.alive)return;
      r.picks[me.id]=id; early(r);
    });
    s.on('fpardon',()=>{if(r&&me?.alive&&me.role==='kadi'&&!me.used&&['defense','judge'].includes(r.phase)){r.pardon=true;me.note='Karar “idam” çıkarsa iptal edeceksin.';sync(r)}});
    s.on('fdream',(t:unknown)=>{
      const w=clean(t,20); if(!r||!me||me.alive||me.dreamed||r.phase==='end')return;
      if(!/^[\p{L}]+$/u.test(w))return s.emit('oops','Rüya tek kelime olmalı.');
      me.dreamed=true;r.log.push(`💭 ${me.name} rüyana girdi: “${w}”`);sync(r);
    });
    s.on('chat',(t:unknown)=>{
      if(!r||!me||(r.phase!=='lobby'&&r.phase!=='end'&&(!me.alive||!['talk','vote','defense','judge'].includes(r.phase)))||Date.now()-last<800)return;
      if(r.phase==='defense'&&me.id!==r.accused)return;
      const text=clean(t,120); if(text){last=Date.now();say(r,me.name,text)}
    });
    s.on('disconnect',()=>{const room=r,p=me;if(!room||!p||p.sid!==s.id)return;
      p.online=false;sync(room);
      setTimeout(()=>{if(p.online)return;
        if(room.phase==='lobby')room.players=room.players.filter(x=>x!==p);
        if(room.host===p.id)room.host=room.players.find(x=>x.online&&!x.bot)?.id||room.host;
        if(!room.players.some(x=>x.online&&!x.bot)){clearTimeout(room.timer);rooms.delete(room.code)}else sync(room);
      },30000);
    });
  });
}
