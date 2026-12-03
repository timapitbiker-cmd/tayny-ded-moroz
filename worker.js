/* Тайный Дед Мороз — Cloudflare Workers + D1. No paid services required. */
export const MENU = {keyboard:[[{text:'🎄 Игра'},{text:'🎁 Моё желание'}],[{text:'📊 Статус игры'},{text:'🤫 Кому дарю?'}],[{text:'➕ Создать игру'},{text:'🏠 Главное меню'}]],resize_keyboard:true,is_persistent:true,input_field_placeholder:'Здесь начинается новогоднее волшебство ✨'};
const NAV={'🎄 Игра':'card','🎁 Моё желание':'mywish','📊 Статус игры':'status','🤫 Кому дарю?':'result'};
export const SCHEMA = [
`CREATE TABLE IF NOT EXISTS games(id TEXT PRIMARY KEY,owner INTEGER NOT NULL,title TEXT NOT NULL,details TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 0,mapping TEXT,created INTEGER NOT NULL)`,
`CREATE TABLE IF NOT EXISTS members(game TEXT REFERENCES games(id),uid INTEGER,name TEXT NOT NULL,username TEXT NOT NULL DEFAULT '',wish TEXT NOT NULL DEFAULT '',PRIMARY KEY(game,uid))`,
`CREATE TABLE IF NOT EXISTS people(uid INTEGER PRIMARY KEY,active TEXT,action TEXT,action_game TEXT)`,
`CREATE TABLE IF NOT EXISTS pairs(game TEXT,giver INTEGER,receiver INTEGER,delivered INTEGER NOT NULL DEFAULT 0,next_try INTEGER NOT NULL DEFAULT 0,lease INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(game,giver),UNIQUE(game,receiver),CHECK(giver<>receiver),FOREIGN KEY(game,giver) REFERENCES members(game,uid),FOREIGN KEY(game,receiver) REFERENCES members(game,uid))`,
`CREATE INDEX IF NOT EXISTS pairs_due ON pairs(delivered,next_try)`,
`CREATE TABLE IF NOT EXISTS updates(id INTEGER PRIMARY KEY,done INTEGER DEFAULT 0,lease INTEGER NOT NULL,created INTEGER NOT NULL)`,
`CREATE INDEX IF NOT EXISTS updates_created ON updates(created)`,
`CREATE TRIGGER IF NOT EXISTS member_insert_guard BEFORE INSERT ON members BEGIN SELECT CASE WHEN (SELECT mapping FROM games WHERE id=NEW.game) IS NOT NULL THEN RAISE(ABORT,'Игра уже разыграна') WHEN (SELECT COUNT(*) FROM members WHERE game=NEW.game)>=100 THEN RAISE(ABORT,'Максимум 100 участников') END; END`,
`CREATE TRIGGER IF NOT EXISTS member_update_guard BEFORE UPDATE ON members WHEN (SELECT mapping FROM games WHERE id=OLD.game) IS NOT NULL BEGIN SELECT RAISE(ABORT,'Игра уже разыграна'); END`,
`CREATE TRIGGER IF NOT EXISTS member_delete_guard BEFORE DELETE ON members BEGIN SELECT CASE WHEN (SELECT mapping FROM games WHERE id=OLD.game) IS NOT NULL THEN RAISE(ABORT,'Игра уже разыграна') WHEN (SELECT owner FROM games WHERE id=OLD.game)=OLD.uid THEN RAISE(ABORT,'Создатель остаётся участником') END; END`,
`CREATE TRIGGER IF NOT EXISTS member_insert_revision AFTER INSERT ON members BEGIN UPDATE games SET revision=revision+1 WHERE id=NEW.game; END`,
`CREATE TRIGGER IF NOT EXISTS member_update_revision AFTER UPDATE ON members BEGIN UPDATE games SET revision=revision+1 WHERE id=NEW.game; END`,
`CREATE TRIGGER IF NOT EXISTS member_delete_revision AFTER DELETE ON members BEGIN UPDATE games SET revision=revision+1 WHERE id=OLD.game; END`,
`CREATE TRIGGER IF NOT EXISTS mapping_guard BEFORE UPDATE OF mapping ON games WHEN OLD.mapping IS NOT NULL BEGIN SELECT RAISE(ABORT,'Пары уже определены'); END`,
`CREATE TRIGGER IF NOT EXISTS create_pairs AFTER UPDATE OF mapping ON games WHEN OLD.mapping IS NULL AND NEW.mapping IS NOT NULL BEGIN INSERT INTO pairs(game,giver,receiver) SELECT NEW.id,CAST(key AS INTEGER),CAST(value AS INTEGER) FROM json_each(NEW.mapping); END`,
];
export class RuleError extends Error {}
class APIError extends Error {constructor(code,retry=0){super('Telegram '+code);this.code=code;this.retry=retry;}}
const now=()=>Math.floor(Date.now()/1000);
const stmt=(db,sql,args=[])=>db.prepare(sql).bind(...args);
const first=(db,sql,...args)=>stmt(db,sql,args).first();
const all=async(db,sql,...args)=>(await stmt(db,sql,args).all()).results;
const run=(db,sql,...args)=>stmt(db,sql,args).run();
const changed=r=>r.meta.changes>0;
function randomInt(n){const a=new Uint32Array(1),limit=2**32-(2**32%n);do{crypto.getRandomValues(a);}while(a[0]>=limit);return a[0]%n;}
export function drawAssignment(ids){
 if(ids.length<3)throw new RuleError('Для тайной жеребьёвки нужно хотя бы 3 участника ⛄');
 const targets=[...ids];
 do{for(let i=targets.length-1;i>0;i--){const j=randomInt(i+1);[targets[i],targets[j]]=[targets[j],targets[i]];}}while(ids.some((id,i)=>id===targets[i]));
 return Object.fromEntries(ids.map((id,i)=>[id,targets[i]]));
}
function inline(buttons){return {inline_keyboard:buttons.map(([text,callback_data])=>[{text,callback_data}])};}
export class Bot{
 constructor(env,origin){this.env=env;this.db=env.DB;this.origin=origin;}
 async api(method,params){
  let r;try{r=await fetch('https://api.telegram.org/bot'+this.env.BOT_TOKEN+'/'+method,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(params)});}catch{throw new APIError(0);}
  let v;try{v=await r.json();}catch{throw new APIError(r.status);}
  if(!v.ok)throw new APIError(v.error_code||r.status,v.parameters?.retry_after||0);
  return v.result;
 }
 send(uid,text,buttons=null,secret=false){return this.api('sendMessage',{chat_id:uid,text,protect_content:secret,reply_markup:buttons?inline(buttons):MENU});}
 async game(gid,uid=null){const g=await first(this.db,'SELECT * FROM games WHERE id=?',gid);if(!g)throw new RuleError('❄️ Игра не найдена. Проверь приглашение.');if(uid!==null)await this.member(gid,uid);return g;}
 async member(gid,uid){const m=await first(this.db,'SELECT * FROM members WHERE game=? AND uid=?',gid,uid);if(!m)throw new RuleError('Сначала войди в эту игру по приглашению 🎄');return m;}
 async session(uid,action=null,gid=null){await run(this.db,'INSERT INTO people(uid,action,action_game) VALUES(?,?,?) ON CONFLICT(uid) DO UPDATE SET action=excluded.action,action_game=excluded.action_game',uid,action,gid);}
 async active(uid,gid){await run(this.db,'INSERT INTO people(uid,active) VALUES(?,?) ON CONFLICT(uid) DO UPDATE SET active=excluded.active',uid,gid);}
 async home(uid){
  const caption='🎅 ТАЙНЫЙ ДЕД МОРОЗ\n\nДарим радость. Храним секреты. ✨\n\nСобери друзей, загадай подарок и стань чьим-то новогодним волшебником!\n\n🎄 Игра — выбрать компанию\n🎁 Моё желание — твой список мечтаний\n📊 Статус игры — кто уже с нами\n🤫 Кому дарю? — твой секрет\n\nКнопки управления — внизу 👇';
  try{await this.api('sendPhoto',{chat_id:uid,photo:this.origin+'/welcome.png',caption,reply_markup:MENU});}
  catch(e){if(e.code===400)return this.send(uid,caption);throw e;}
 }
 async join(gid,user){
  const g=await this.game(gid),old=await first(this.db,'SELECT uid FROM members WHERE game=? AND uid=?',gid,user.id);
  if(!old){if(g.mapping)throw new RuleError('🎁 Жеребьёвка уже состоялась. Новые участники не принимаются.');
   const name=[user.first_name,user.last_name].filter(Boolean).join(' ').slice(0,100)||'Участник';
   await run(this.db,'INSERT OR IGNORE INTO members(game,uid,name,username) VALUES(?,?,?,?)',gid,user.id,name,user.username||'');}
  await this.active(user.id,gid);
 }
 async create(user,text,updateId){
  const [title,...rest]=text.split('\n');
  if(!title.trim()||title.length>80||text.length>800)throw new RuleError('Название: 1–80 символов. Вся карточка — до 800. Попробуй ещё раз ✏️');
  // Deterministic, secret invite per update: retries cannot create duplicate games.
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(this.env.WEBHOOK_SECRET),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const digest=new Uint8Array(await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(user.id+':'+updateId)));
  const gid=Array.from(digest.slice(0,12),b=>b.toString(16).padStart(2,'0')).join('');
  await this.db.batch([
   stmt(this.db,'INSERT OR IGNORE INTO games(id,owner,title,details,created) VALUES(?,?,?,?,?)',[gid,user.id,title.trim(),rest.join('\n').trim(),now()]),
   stmt(this.db,'INSERT OR IGNORE INTO members(game,uid,name,username) VALUES(?,?,?,?)',[gid,user.id,[user.first_name,user.last_name].filter(Boolean).join(' ').slice(0,100)||'Участник',user.username||''])
  ]);
  await this.session(user.id);await this.active(user.id,gid);await this.card(user.id,gid);
 }
 async select(uid,action){
  await this.session(uid);
  const p=await first(this.db,'SELECT active FROM people WHERE uid=?',uid);
  if(action!=='card'&&p?.active){const m=await first(this.db,'SELECT uid FROM members WHERE game=? AND uid=?',p.active,uid);if(m)return this.button(uid,action+':'+p.active);}
  const rows=await all(this.db,'SELECT g.id,g.title FROM games g JOIN members m ON m.game=g.id WHERE m.uid=? ORDER BY g.created DESC LIMIT 50',uid);
  await this.send(uid,rows.length?'🎄 Выбери игру (до 50 последних):':'❄️ Пока здесь тихо… Создай свою игру или открой приглашение друзей!',rows.map(g=>[g.title,action+':'+g.id]).concat([['➕ Создать игру','create']]));
 }
 async card(uid,gid){
  const g=await this.game(gid,uid);await this.active(uid,gid);
  const rows=await all(this.db,'SELECT name FROM members WHERE game=? ORDER BY name',gid);
  let text=`🎄 ${g.title}\n\n${g.details}\n\n👥 Участников: ${rows.length}/100\n\n`;
  const names=rows.map(r=>'⛄ '+r.name).join('\n');if(text.length+names.length<3500)text+=names+'\n\n';
  text+=g.mapping?'🎉 Пары определены! Пора готовить подарки.':'❄️ Собираем друзей и загадываем подарки.\n\n🔗 Приглашение:\nhttps://t.me/'+this.env.BOT_USERNAME+'?start='+gid;
  const buttons=[['🎁 Моё желание','mywish:'+gid],['📊 Статус игры','status:'+gid]];
  if(g.mapping)buttons.push(['🤫 Кому я дарю?','result:'+gid]);
  else if(g.owner===uid)buttons.push(['🎲 Провести жеребьёвку','confirm:'+gid]);
  else buttons.push(['🚪 Выйти из игры','leave:'+gid]);
  buttons.push(['🎄 Другие игры','games'],['🏠 Главное меню','home']);await this.send(uid,text,buttons);
 }
 async status(uid,gid){
  const g=await this.game(gid,uid),rows=await all(this.db,'SELECT name,wish FROM members WHERE game=? ORDER BY name',gid);
  let text=`📊 ${g.title}\n\n${g.mapping?'🎉 Жеребьёвка состоялась':'❄️ Запись открыта'}\n\n👥 Участников: ${rows.length}/100\n💌 Заполнили желания: ${rows.filter(r=>r.wish).length}/${rows.length}`;
  if(rows.length<3)text+='\n⛄ До жеребьёвки нужно ещё '+(3-rows.length)+' чел.';
  if(g.mapping&&g.owner===uid){const d=await first(this.db,'SELECT COUNT(*) AS n FROM pairs WHERE game=? AND delivered=1',gid);text+='\n📬 Секреты доставлены: '+d.n+'/'+rows.length;}
  const names=rows.map(r=>'⛄ '+r.name).join('\n');if(text.length+names.length<3800)text+='\n\n'+names;
  await this.send(uid,text,[['🔄 Обновить','status:'+gid],['🎄 К игре','card:'+gid]]);
 }
 async result(uid,gid){
  const r=await first(this.db,'SELECT m.*,g.title,g.details FROM pairs p JOIN members m ON m.game=p.game AND m.uid=p.receiver JOIN games g ON g.id=p.game WHERE p.game=? AND p.giver=?',gid,uid);
  if(!r){await this.game(gid,uid);throw new RuleError('❄️ Жеребьёвка ещё впереди. Дождись, пока организатор разыграет подарки.');}
  const contact=r.username?'@'+r.username:'Профиль: tg://user?id='+r.uid;
  await this.send(uid,`🤫 ТВОЙ НОВОГОДНИЙ СЕКРЕТ\n🎄 ${r.title}\n\n🎁 Ты даришь подарок: ${r.name}\n${contact}\n\n💌 Желание: ${r.wish||'Сюрприз на твой вкус ✨'}\n\n${r.details}\n\nТсс… Не раскрывай себя до вручения! 🎅`,null,true);
  await run(this.db,'UPDATE pairs SET delivered=1,lease=0 WHERE game=? AND giver=?',gid,uid);
 }
 async draw(uid,gid){
  // Snapshot first; revision catches joins, exits or wishes during the shuffle.
  const g=await this.game(gid,uid);if(g.owner!==uid)throw new RuleError('Жеребьёвку проводит создатель игры 🎅');
  if(g.mapping)return this.send(uid,'✨ Пары уже определены. Повторное нажатие их не меняет.',[['🎄 К игре','card:'+gid]]);
  const rows=await all(this.db,'SELECT uid FROM members WHERE game=? ORDER BY uid',gid),mapping=drawAssignment(rows.map(r=>r.uid));
  const r=await run(this.db,'UPDATE games SET mapping=? WHERE id=? AND owner=? AND mapping IS NULL AND revision=?',JSON.stringify(mapping),gid,uid,g.revision);
  if(!changed(r))throw new RuleError('Состав или пожелания только что изменились. Проверь статус и нажми жеребьёвку ещё раз ⛄');
  await this.send(uid,'🎉 Пары определены! Секреты придут в личку.\nСвой результат можно сразу открыть кнопкой «Кому дарю?».',[['🤫 Мой получатель','result:'+gid],['📊 Статус','status:'+gid]]);
 }
 async button(uid,data){
  const [action,gid]=data.split(':');
  if(action==='home'){await this.session(uid);return this.home(uid);}
  if(action==='games')return this.select(uid,'card');
  if(action==='create'){await this.session(uid,'create');return this.send(uid,'🎄 Как назовём вашу новогоднюю компанию?\n\nПришли название, а со следующей строки — бюджет, дату и место вручения.\n\nНапример:\nНовый год с друзьями\nБюджет 1500 ₽. Вручаем 28 декабря на встрече.\n\nОтмена: /cancel');}
  if(!['card','status','mywish','wish','confirm','draw','result','leave'].includes(action))return this.home(uid);
  const g=await this.game(gid,uid);await this.active(uid,gid);
  if(action!=='wish')await this.session(uid);
  if(action==='card')return this.card(uid,gid);
  if(action==='status')return this.status(uid,gid);
  if(action==='result')return this.result(uid,gid);
  if(action==='mywish'){
   const m=await this.member(gid,uid),buttons=g.mapping?[]:[['✏️ Написать / изменить','wish:'+gid]];
   buttons.push(['🎄 К игре','card:'+gid]);
   return this.send(uid,`💌 МОЁ ЖЕЛАНИЕ\n🎄 ${g.title}\n\n${m.wish||'Пока ничего не загадано. Расскажи, что тебя порадует! ✨'}\n\n${g.mapping?'🔒 Желание зафиксировано после жеребьёвки.':'Его увидит только твой Тайный Дед Мороз 🎅'}`,buttons,true);
  }
  if(action==='wish'){
   if(g.mapping)throw new RuleError('🔒 После жеребьёвки желание уже зафиксировано.');
   await this.session(uid,'wish',gid);return this.send(uid,'💌 Загадай подарок!\n\nНапиши, что любишь, о чём мечтаешь или чего лучше не дарить. Можно добавить ссылку. До 700 символов.\n\nОтмена: /cancel');
  }
  if(action==='leave'){
   if(g.mapping||g.owner===uid)throw new RuleError('Сейчас выйти из игры нельзя ⛄');
   await run(this.db,'DELETE FROM members WHERE game=? AND uid=?',gid,uid);
   return this.send(uid,'❄️ Ты вышел из игры. До жеребьёвки можно вернуться по приглашению.');
  }
  if(g.owner!==uid)throw new RuleError('Эта кнопка доступна только создателю игры 🎅');
  if(action==='confirm'){
   if(g.mapping)throw new RuleError('✨ Жеребьёвка уже состоялась.');
   return this.send(uid,'🎲 Все успели войти и загадать подарки?\n\nПосле жеребьёвки состав, пожелания и пары изменить нельзя.',[['✅ Все готовы — разыграть','draw:'+gid],['Назад','card:'+gid]]);
  }
  return this.draw(uid,gid);
 }
 async handle(update){
  const cb=update.callback_query,m=cb?.message||update.message,u=cb?.from||m?.from;
  if(!u||m?.chat?.type!=='private')return;
  try{
   if(cb){try{await this.api('answerCallbackQuery',{callback_query_id:cb.id});}catch(e){if(e.code!==400)throw e;}return await this.button(u.id,cb.data||'');}
   const text=(m.text||'').trim();if(!text)return;
   if(NAV[text])return await this.select(u.id,NAV[text]);
   if(text==='➕ Создать игру'||text==='🏠 Главное меню')return await this.button(u.id,text==='➕ Создать игру'?'create':'home');
   const [cmd,arg]=text.split(/\s+/),command=cmd.split('@')[0];
   if(['/start','/help','/cancel','/games'].includes(command)){
    await this.session(u.id);
    if(command==='/start'&&arg){await this.join(arg,u);await this.home(u.id);return await this.card(u.id,arg);}
    return command==='/games'?await this.select(u.id,'card'):await this.home(u.id);
   }
   const p=await first(this.db,'SELECT * FROM people WHERE uid=?',u.id);
   if(p?.action==='create')return await this.create(u,text,update.update_id);
   if(p?.action==='wish'){
    const g=await this.game(p.action_game,u.id);if(g.mapping)throw new RuleError('🔒 После жеребьёвки желание изменить нельзя.');
    if(text.length>700)throw new RuleError('💌 До 700 символов. Попробуй немного короче.');
    await run(this.db,'UPDATE members SET wish=? WHERE game=? AND uid=?',text,p.action_game,u.id);
    await this.session(u.id);return await this.button(u.id,'mywish:'+p.action_game);
   }
   await this.home(u.id);
  }catch(e){
   if(e instanceof RuleError)return this.send(u.id,e.message);
   if(/Игра уже разыграна|Максимум 100 участников|Создатель остаётся участником/.test(e.message))return this.send(u.id,'❄️ Игра уже разыграна или состав изменился. Открой статус игры.');
   if(e instanceof APIError&&[400,403].includes(e.code))return;
   throw e;
  }
 }
 async deliver(limit=5){
  const rows=await all(this.db,'SELECT game,giver FROM pairs WHERE delivered=0 AND next_try<=? AND lease<? LIMIT ?',now(),now(),limit);
  for(const p of rows){
   const claim=await run(this.db,'UPDATE pairs SET lease=? WHERE game=? AND giver=? AND delivered=0 AND lease<?',now()+90,p.game,p.giver,now());if(!changed(claim))continue;
   try{await this.result(p.giver,p.game);}catch(e){
    await run(this.db,'UPDATE pairs SET lease=0,next_try=? WHERE game=? AND giver=?',now()+Math.max(e.retry||0,300),p.game,p.giver);
    if(e.code===429)break;
   }
  }
 }
}
const html=(text,status=200)=>new Response(text,{status,headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"}});
const SETUP=`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Тайный Дед Мороз · Подключение</title><style>body{background:#102f28;color:#fff4db;font:18px system-ui;max-width:560px;margin:10vh auto;padding:24px}input,button{box-sizing:border-box;font:inherit;width:100%;padding:16px;margin:10px 0;border-radius:12px;border:0}button{background:#efbd69;cursor:pointer}small{color:#c6d6c9}</style><h1>🎄 Тайный Дед Мороз</h1><p>Подключение Telegram к бесплатному облаку.</p><form method="post"><label>Секрет настройки WEBHOOK_SECRET</label><input name="secret" type="password" required minlength="24" autocomplete="off"><button>✨ Подключить бота</button></form><small>Токен хранится только в настройках Cloudflare. Пароль здесь не сохраняется.</small>`;
async function authorize(request,env){const form=await request.formData();return form.get('secret')===env.WEBHOOK_SECRET;}
export default {
 async fetch(request,env,ctx){
  const url=new URL(request.url);
  if(url.pathname==='/welcome.png')return env.ASSETS?env.ASSETS.fetch(request):new Response('Art not configured',{status:404});
  if(url.pathname==='/')return html('<meta charset="utf-8"><h1>🎅 Тайный Дед Мороз</h1><p>Бот живёт в Telegram. Для настройки открой /setup.</p>');
  if(!env.DB||!env.BOT_TOKEN||!env.WEBHOOK_SECRET||env.WEBHOOK_SECRET.length<24)return new Response('Настрой DB, BOT_TOKEN и WEBHOOK_SECRET (от 24 символов) в Cloudflare.',{status:503});
  const bot=new Bot(env,url.origin);
  if(url.pathname==='/setup'){
   if(request.method==='GET')return html(SETUP);
   if(request.method!=='POST')return new Response('Method not allowed',{status:405});
   if(!await authorize(request,env))return html('Неверный секрет настройки.',403);
   try{
    await env.DB.batch(SCHEMA.map(sql=>env.DB.prepare(sql)));
    const me=await bot.api('getMe',{});
    if(env.BOT_USERNAME!==me.username)return html('В переменной BOT_USERNAME укажи username твоего бота без @: '+me.username+'. Затем повтори подключение.',409);
    await bot.api('setMyCommands',{commands:[{command:'start',description:'🎄 Главное меню'},{command:'games',description:'🎁 Мои игры'},{command:'cancel',description:'Отменить ввод'}]});
    await bot.api('setWebhook',{url:url.origin+'/telegram',secret_token:env.WEBHOOK_SECRET,max_connections:1,allowed_updates:['message','callback_query']});
    return html('✨ Бот подключён! Открой https://t.me/'+me.username+' и нажми Старт. Можно закрыть эту страницу.');
   }catch{return html('Не удалось подключить бота. Проверь DB, BOT_TOKEN и доступ к Telegram. Секреты не выводятся в журнал.',500);}
  }
  if(url.pathname!=='/telegram')return new Response('Not found',{status:404});
  if(request.method!=='POST')return new Response('Method not allowed',{status:405});
  if(request.headers.get('X-Telegram-Bot-Api-Secret-Token')!==env.WEBHOOK_SECRET)return new Response('Forbidden',{status:403});
  let update;try{update=await request.json();}catch{return new Response('Invalid JSON',{status:400});}
  if(!Number.isSafeInteger(update.update_id))return new Response('Invalid update',{status:400});
  try{
   const t=now();
   const claim=await run(env.DB,'INSERT INTO updates(id,lease,created) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET lease=excluded.lease WHERE updates.done=0 AND updates.lease<?',update.update_id,t+90,t,t);
   if(!changed(claim)){
    const state=await first(env.DB,'SELECT done FROM updates WHERE id=?',update.update_id);
    return new Response(state?.done?'OK':'Busy',{status:state?.done?200:503});
   }
   await bot.handle(update);
   await run(env.DB,'UPDATE updates SET done=1,lease=0 WHERE id=?',update.update_id);
   ctx.waitUntil(bot.deliver(5).catch(()=>{}));
   return new Response('OK');
  }catch{
   await run(env.DB,'UPDATE updates SET lease=0 WHERE id=? AND done=0',update.update_id).catch(()=>{});
   return new Response('Retry',{status:503});
  }
 },
 async scheduled(event,env,ctx){
  ctx.waitUntil((async()=>{if(!env.DB||!env.BOT_TOKEN||!env.BOT_USERNAME)return;
   try{await new Bot(env,'').deliver(10);await run(env.DB,'DELETE FROM updates WHERE created<?',now()-7*86400);}catch{/* Fresh database before /setup is expected. */}
  })());
 }
};
