/* Public shared catalog by default, with optional legacy invitation links. */
(() => {
  'use strict';
  const tokenKey = 'cp-web-share-token-v1';
  const tokenPattern = /^[0-9a-f]{64}$/;
  window.addEventListener('hashchange',()=>{
    const incoming=new URLSearchParams(location.hash.slice(1)).get('share');
    if(tokenPattern.test(incoming||''))location.reload();
  });
  const fragment = new URLSearchParams(location.hash.slice(1));
  let token = fragment.get('share') || null;
  if (fragment.has('share')) {
    history.replaceState(null, '', location.pathname + location.search);
    if (tokenPattern.test(token || '')) {
      try { sessionStorage.setItem(tokenKey, token); } catch {}
    } else token = null;
  } else {
    try { token = sessionStorage.getItem(tokenKey); } catch {}
  }
  const publicMode = !tokenPattern.test(token || '');
  if(publicMode)token=null;
  const validSlot = /^(?:[01]:(?:recipe|material|tag|category|reference)|-1:(?:roster|reward_amount\/[^:]{1,80}))$/;
  let config, defaults, ready = false, view = {}, versions = {};
  let pending = new Map(), flushTimer = 0, writing = false, pulling = false, failed = false, conflict = false, changed = false;
  let generation = 0, importingLocalRewards = false;
  let binders = [], banner, label, retry, message = publicMode?'公開共有に接続中…':'共有データを確認中…';
  const clone = v => JSON.parse(JSON.stringify(v));
  const eq = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  const short = (v, n=300) => typeof v==='string' ? v.slice(0,n) : '';
  const num = (v, fallback=0) => typeof v==='number'&&Number.isFinite(v) ? Math.min(1e15,Math.max(0,v)) : fallback;
  const strings = v => Array.isArray(v) ? v.filter(x=>typeof x==='string').slice(0,2000).map(x=>short(x)) : [];
  const image = v => typeof v==='string' && v.length<=1500000 && /^data:image\/(?:png|jpeg|webp|gif|avif);base64,[A-Za-z\d+/]+={0,2}$/i.test(v) ? v : null;
  const sequence = v => Array.isArray(v) ? v.slice(0,1500).filter(x=>x && typeof x==='object' && typeof x.id==='string' && x.id && typeof x.name==='string' && x.name.trim()) : [];
  function sanitize(slot,v) {
    const kind=slot.split(':')[1];
    if(kind.startsWith('reward_amount/'))return short(v,80);
    if (kind==='recipe') return sequence(v).map(r=>({
      id:short(r.id,180),name:short(r.name),tags:strings(r.tags),points:num(r.points),output:Math.max(1,num(r.output,1)),note:short(r.note,12000),image:image(r.image),
      ingredients:Array.isArray(r.ingredients)?r.ingredients.slice(0,150).filter(i=>i&&typeof i.name==='string').map(i=>({name:short(i.name),qty:num(i.qty)})):[]
    }));
    if (kind==='reference') return sequence(v).filter(r=>['gather','repair','fine'].includes(r.category)).map(r=>({
      id:short(r.id,180),category:r.category,name:short(r.name),location:short(r.location,500),amount:typeof r.amount==='number'?num(r.amount):'',note:short(r.note,12000),image:image(r.image),crimeTag:short(r.crimeTag,30),placeTag:short(r.placeTag,30),maxPD:typeof r.maxPD==='number'?num(r.maxPD):null,maxCriminals:typeof r.maxCriminals==='number'?num(r.maxCriminals):null
    }));
    if (kind==='roster') return sequence(v).map(r=>({id:short(r.id,180),name:short(r.name,60)}));
    if (kind==='category') return Object.fromEntries(Object.entries(v&&typeof v==='object'&&!Array.isArray(v)?v:{}).filter(([k,val])=>!['__proto__','prototype','constructor'].includes(k)&&['recycle','drug'].includes(val)).slice(0,2000));
    return strings(v);
  }
  function ui(msg, actionable=false) {
    if(publicMode)msg=msg.replace('グループ共有中','公開共有中（誰でも編集可）').replace('グループに保存中','公開共有に保存中');
    message = msg;
    if (label) label.textContent=msg;
    if (retry) { retry.hidden=!(actionable||ready); retry.textContent=failed?'共有を再確認':'今すぐ同期'; }
  }
  function makeButton(text,fn) {
    const b=document.createElement('button'); b.type='button';b.textContent=text;b.addEventListener('click',fn);return b;
  }
  function mount() {
    if (banner) return;
    banner = document.createElement('div');
    banner.style.cssText='position:fixed;right:12px;bottom:10px;z-index:9999;background:#14212c;border:1px solid #37515b;padding:6px 8px;border-radius:8px;color:#e4edf2;display:flex;flex-wrap:wrap;gap:6px;align-items:center;max-width:calc(100vw - 24px);font-size:12px';
    label=document.createElement('span');label.setAttribute('role','status');label.textContent=message;
    retry=makeButton('更新を確認',()=>{if(failed&&pending.size&&!conflict){failed=false;void flush()}else if(failed&&pending.size&&conflict){if(!confirm('反映できなかったこのタブの変更を破棄して、共有データを読み直しますか？'))return;location.reload()}else if(!ready){location.reload()}else{void pull(true)}});
    retry.hidden=!ready;
    // A new tab opened through Craft Planner navigation must receive the same invitation.
    // Other sites, the map and practice pages never receive the token in their URLs.
    const folder=new URL('.',location.href).href;
    if(!publicMode)for(const link of document.querySelectorAll('#cp-static-nav a[href]')){
      const u=new URL(link.href,location.href);
      if (!['index.html','reward.html','settings.html'].some(p=>u.origin+u.pathname===folder+p)) continue;
      if(u.hash)continue;
      u.hash=new URLSearchParams({share:token}).toString();
      link.href=u.href;
    }
    banner.append(label,retry);
    if(!publicMode){
      const quit=makeButton('公開共有に切り替え',()=>{if ((pending.size||writing)&&!confirm('保存未完了の変更があります。公開共有に切り替えますか？')) return;try{sessionStorage.removeItem(tokenKey)}catch{};history.replaceState(null,'',location.pathname+location.search);location.reload()});
      banner.append(quit);
    }
    document.body.append(banner);
    if(failed) retry.hidden=false;
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount,{once:true});else mount();
  window.addEventListener('beforeunload',e=>{ if(pending.size||writing||importingLocalRewards){e.preventDefault();e.returnValue='';} });
  async function rpc(name, args={}) {
    const response=await fetch(config.url+'/rest/v1/rpc/'+name,{
      method:'POST',headers:{apikey:config.key,'Content-Type':'application/json'},
      body:JSON.stringify({p_token:token,...args}),credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(10000)
    });
    const data=await response.json();
    if(!response.ok){const error=new Error('Shared request failed');error.code=data?.code;throw error;}
    return data;
  }
  // Older versions saved only these in-game reward amounts on this site's browser.
  // Import only never-created shared rows. A previously cleared or edited row must
  // not be resurrected, and simultaneous imports must never overwrite each other.
  async function importLocalRewards(remote) {
    if(!publicMode)return {remote, imported:0, incomplete:false};
    let local;
    try{local=JSON.parse(localStorage.getItem('cp-reward-amounts-v1')||'{}')}catch{return {remote,imported:0,incomplete:false}}
    if(!local||typeof local!=='object'||Array.isArray(local))return {remote,imported:0,incomplete:false};
    const changes=[];
    for(const [name,raw] of Object.entries(local)){
      const slot='-1:reward_amount/'+name;
      if(!validSlot.test(slot)||!Object.hasOwn(defaults,slot)||Object.hasOwn(remote,slot))continue;
      const value=sanitize(slot,raw);
      if(!value.trim())continue;
      changes.push({city:-1,kind:'reward_amount/'+name,value,expected:0});
    }
    if(!changes.length)return {remote,imported:0,incomplete:false};
    let imported=0,incomplete=false;
    importingLocalRewards=true;
    ui('以前の報酬額を公開共有へ自動同期中…');
    try{
      for(let offset=0;offset<changes.length;offset+=6){
        const part=changes.slice(offset,offset+6);
        try{
          const saved=await rpc('cpw_link_write',{p_changes:part});
          imported+=Object.keys(saved).length;
        }catch(error){
          if(error.code!=='40001')throw error;
          // A concurrent browser may have created one row. Retry the other
          // rows separately with expected revision zero; skip existing values.
          for(const change of part){
            try{const saved=await rpc('cpw_link_write',{p_changes:[change]});imported+=Object.keys(saved).length}
            catch(e){if(e.code!=='40001')throw e}
          }
        }
      }
    }catch{incomplete=true}
    finally{importingLocalRewards=false}
    return {remote:await rpc('cpw_link_read'),imported,incomplete};
  }
  const dataAt = slot => Object.hasOwn(view,slot) ? clone(view[slot]) : undefined;
  function notify() {
    if (!changed || !ready) return;
    if (binders.some(b=>b.busy?.())) {ui('共有に更新あり（入力を終えると反映）',true);return;}
    changed=false;
    for(const b of binders)b.apply(dataAt);
    ui('グループ共有中');
  }
  function applyRemote(remote) {
    const next={}, rev={};
    for (const slot of Object.keys(defaults)) {
      next[slot]=sanitize(slot,remote[slot]?.value??defaults[slot]);
      rev[slot]=remote[slot]?.revision||0;
    }
    const differs = !ready || !eq(rev,versions);
    view=clone(next);versions=rev;ready=true;changed ||= differs;
    notify(); if(!changed)ui('グループ共有中');
  }
  async function pull(force=false) {
    if(pulling||writing||pending.size||failed||(!force&&(document.hidden||!ready)))return;
    if(changed&&binders.some(b=>b.busy?.()))return;
    pulling=true;
    const startGeneration=generation;
    try {
      const remote=await rpc('cpw_link_read');
      if(generation===startGeneration&&!writing&&!pending.size&&!failed)applyRemote(remote);
    } catch(e) {if(e.code==='42501') failed=true;ui(e.code==='42501'?'この招待リンクは無効です':'共有の接続を確認できません',true);}
    finally {pulling=false}
  }
  function write(changes) {
    if(!ready||failed||changed){ui(changed?'先に共有データを更新してください':'共有データに保存できません',true);return false;}
    for(const [slot,value] of Object.entries(changes)){
      if(!validSlot.test(slot)||!Object.hasOwn(defaults,slot))return false;
      const clean=sanitize(slot,value);
      if(eq(clean,view[slot]))continue;
      generation++;
      view[slot]=clean;
      pending.set(slot,clean);
    }
    if(pending.size){ui('グループに保存中…');clearTimeout(flushTimer);flushTimer=setTimeout(flush,120);}
    return true;
  }
  async function flush(){
    if(writing||failed||!pending.size)return;
    const batch=[...pending].slice(0,6), outgoing=batch.map(([slot,value])=>{
      let [city,kind]=slot.split(':');return {city:Number(city),kind,value,expected:versions[slot]||0};
    });
    writing=true;
    try {
      const next=await rpc('cpw_link_write',{p_changes:outgoing});
      for(const [slot,val] of batch){versions[slot]=next[slot];if(eq(pending.get(slot),val))pending.delete(slot);}
    } catch(e){failed=true;conflict=e.code==='40001';ui(conflict?'同じ一覧が別の端末で変更されました。保存未完了':'共有に保存できませんでした',true);}
    finally {writing=false;}
    if (!failed) { if(pending.size)void flush(); else ui('グループ共有中・保存済み'); }
  }
  window.CPShared={
    requested:true, publicMode, isReady:()=>ready&&!failed&&!changed,
    bind(apply,busy){binders.push({apply,busy});if(ready){changed=true;notify()}},
    write, get:slot=>ready?dataAt(slot):undefined,
  };
  window.addEventListener('focus',()=>{notify();void pull()});
  document.addEventListener('focusout',()=>setTimeout(notify,0));
  setInterval(()=>{notify();void pull()},12000);
  Promise.all([
    fetch('cp-shared-config.json',{cache:'no-store'}).then(r=>{if(!r.ok)throw Error();return r.json()}),
    fetch('cp-shared-defaults.json',{cache:'no-store'}).then(r=>{if(!r.ok)throw Error();return r.json()})
  ]).then(async ([c,d])=>{
    if(!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(c.url)||!/^sb_publishable_[\w-]+$/.test(c.key))throw Error();
    if(publicMode){if(!tokenPattern.test(c.publicToken||''))throw Error('Public sharing is not configured');token=c.publicToken;}
    config=c;defaults=d;
    const result=await importLocalRewards(await rpc('cpw_link_read'));
    applyRemote(result.remote);
    if(result.incomplete)ui('以前の報酬額の同期が一部未完了です。再読み込みで再試行します。',true);
    else if(result.imported)ui('グループ共有中・以前の報酬額 '+result.imported+' 件を自動保存しました。');
  }).catch(e=>{failed=true;ui(e.code==='42501'?'この招待リンクは無効です':'共有データを読み込めませんでした',true);});
})();
