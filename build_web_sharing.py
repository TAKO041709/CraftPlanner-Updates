"""Apply the sharing integration to Web assets only; never edit the desktop ZIP."""
from pathlib import Path
import sys,json,re,shutil

SUPABASE_PUBLIC_CONFIG='{"url":"https://elxwyovbcwvfouskstwg.supabase.co","key":"sb_publishable_wGKKJGadDCIXP4HnDcIP0A_aT9aH91D","publicToken":"3987d918104c4a56b5e2f005357c502685e7351927ee4bb882e14dcf5f2386b7"}'
out=Path(sys.argv[1])
asset_revision=json.loads((out/'version.json').read_text(encoding='utf-8'))['version']
if not re.fullmatch(r'web[0-9]+-[0-9]+',asset_revision): raise ValueError('Invalid Web revision')
def replace_once(s,old,new):
    if s.count(old)!=1: raise ValueError('Unexpected Web template: '+old[:95])
    return s.replace(old,new,1)
def add_script(s):
    return replace_once(s,'</head>','<meta name="referrer" content="no-referrer"><script src="web-shared.js?v='+asset_revision+'"></script></head>')

index=(out/'index.html').read_text(encoding='utf-8')
reward=(out/'reward.html').read_text(encoding='utf-8')
settings=(out/'settings.html').read_text(encoding='utf-8')
seed=json.loads(re.search(r'(?m)^\s*const seed=(\{.*\});$',index)[1])
roster=json.loads(re.search(r'const names=(\[.*?\]),crimes=',reward)[1])
slots={kind:k for kind,k in [('recipe','recipes.v1'),('material','base.v1'),('category','baseCategories.v1'),('tag','tags.v1'),('reference','references.v1')]}
defaults={f'{i}:{kind}':seed.get('fivemCraftPlanner.'+k+('.city2' if i else ''),{} if kind=='category' else []) for i in range(2) for kind,k in slots.items()}
defaults['-1:roster']=[{'id':'base-'+str(i),'name':name} for i,name in enumerate(roster)]
crimes=json.loads(re.search(r',crimes=(\[\[.*?\]\]);const \$=',reward)[1])
defaults.update({f'-1:reward_amount/{name}':'' for name,_ in crimes})
(out/'cp-shared-defaults.json').write_text(json.dumps(defaults,ensure_ascii=False,separators=(',',':')),encoding='utf-8')
shutil.copyfile('web-shared.js',out/'web-shared.js')
(out/'cp-shared-config.json').write_text(SUPABASE_PUBLIC_CONFIG,encoding='utf-8')
index=add_script(index)
# Shared inputs can never write to the personal browser's data. Owned quantities still use their normal local key.
index=replace_once(index,'function save(){try{',"""const cpSharing=window.CPShared;
const cpCity=DB_KEY.endsWith('.city2')?1:0;
const cpSlot=name=>cpCity+':'+name;
function save(){try{if(cpSharing?.requested){
 const accepted=cpSharing.write({[cpSlot('recipe')]:recipes,[cpSlot('material')]:baseMaterials,[cpSlot('tag')]:tags,[cpSlot('category')]:baseCategories});
 if(accepted)localStorage.setItem(OWNED_KEY,JSON.stringify(owned));return accepted;
}""")
index=replace_once(index,'function saveBaseCategories(){try{',"""function saveBaseCategories(){if(cpSharing?.requested)return cpSharing.write({[cpSlot('category')]:baseCategories});try{""")
index=replace_once(index,'function refSave(){try{',"""function refSave(){if(cpSharing?.requested)return cpSharing.write({[cpSlot('reference')]:references});try{""")
index=replace_once(index,"$('importFile').onchange=async()=>{const f=", """$('importFile').onchange=async()=>{if(cpSharing?.requested){alert('バックアップの読み込みは個人モードで使ってください。');$('importFile').value='';return;}const f=""")
marker="renderAll();\n</script>\n<script>document.getElementById('overlayHide')"
index=replace_once(index,marker,"""renderAll();
if(cpSharing?.requested)cpSharing.bind(get=>{
 recipes=get(cpSlot('recipe'));tags=[...new Set([...DEFAULT_TAGS,...get(cpSlot('tag'))])];
 baseMaterials=get(cpSlot('material'));baseCategories=get(cpSlot('category'));references=get(cpSlot('reference'));
 renderAll();refRender();
},()=>Boolean(document.querySelector('dialog[open], .tab.active[data-tab="editor"], .tab.active[data-tab="recipeEdit"], #refForm:focus-within, #recipeForm:focus-within')));
</script>
<script>document.getElementById('overlayHide')""")
# Harden the HTML templates now that the Web edition can receive group data.
for raw in ['src="${src}"','src="${r.image}"','src="${recipe.image}"','${r.output||1}個）']:
    safe={'src="${src}"':'src="${esc(src)}"','src="${r.image}"':'src="${esc(r.image)}"','src="${recipe.image}"':'src="${esc(recipe.image)}"','${r.output||1}個）':'${Number(r.output)||1}個）'}[raw]
    index=index.replace(raw,safe)
# Replace the remaining inline recipe actions with escaped data attributes.
index=replace_once(index,'''onclick="editRecipe('${r.id}')"''','''data-cp-edit="${esc(r.id)}"''')
index=replace_once(index,'''onclick="deleteRecipe('${r.id}')"''','''data-cp-delete="${esc(r.id)}"''')
index=replace_once(index,"$('recipeGrid').addEventListener('click',e=>{const btn=","$('recipeGrid').addEventListener('click',e=>{const edit=e.target.closest('[data-cp-edit]'),del=e.target.closest('[data-cp-delete]');if(edit){editRecipe(edit.dataset.cpEdit);return;}if(del){deleteRecipe(del.dataset.cpDelete);return;}const btn=")
index=index.replace('value="${r.id}"','value="${esc(r.id)}"')
reward=add_script(reward)
reward=replace_once(reward,'<h1>報酬計算</h1>','<h1>報酬計算</h1><p id="reward-share-note" class="muted">公開共有：名簿を同期します。</p>')
reward=replace_once(reward,"const persist=()=>{try{","const persist=()=>{if(window.CPShared?.requested)return window.CPShared.write({'-1:roster':roster});try{")
reward=replace_once(reward,"};renderRoster();</script>", """};renderRoster();
if(window.CPShared?.requested){
 document.getElementById('reward-share-note').textContent='共有の接続を確認中…';
 window.CPShared.bind(get=>{
 document.getElementById('reward-share-note').textContent=window.CPShared.publicMode?'公開共有：名簿は全員に共有されます。計算中の入力は各自のブラウザ用です。':'グループ共有：名簿を同期中。参加人数・金額の入力は各自のブラウザ用です。';
 roster=get('-1:roster');const ids=new Set(roster.map(p=>p.id));
 rowNames=rowNames.map(id=>ids.has(id)?id:'');
 for(const id of selected.keys())if(!ids.has(id))selected.delete(id);
 renderRoster();
},()=>{
  const field=document.activeElement;
  if(!field?.matches('#newName,#roster input'))return false;
  return field.id==='newName'?Boolean(field.value.trim()):field.value!==field.defaultValue;
 });
}
</script>""")
settings=add_script(settings)
# Do not present personal defaults as a group backup if the network read is not ready.
settings=replace_once(settings,'const activeCity=localStorage.getItem',"if(window.CPShared?.requested&&!window.CPShared.isReady()){alert('共有データの読み込み後に書き出してください。');return;}\n            const activeCity=localStorage.getItem")
settings=replace_once(settings,"JSON.parse(localStorage.getItem('fivemCraftPlanner.'+k+(i===1?'.city2':''))??JSON.stringify(defaults[f]))","(window.CPShared?.get(i+':'+({recipes:'recipe',baseMaterials:'material',tags:'tag',baseCategories:'category',references:'reference'}[f]||'personal'))??JSON.parse(localStorage.getItem('fivemCraftPlanner.'+k+(i===1?'.city2':''))??JSON.stringify(defaults[f])))")
for name,content in [('index.html',index),('reward.html',reward),('settings.html',settings)]:
    (out/name).write_text(content,encoding='utf-8')
