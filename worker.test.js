import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import worker,{Bot,SCHEMA,drawAssignment,RuleError,MENU} from './worker.js';

class D1 {
 constructor(){this.sql=new DatabaseSync(':memory:');this.sql.exec('PRAGMA foreign_keys=ON');}
 prepare(query){
  const get=()=>this.sql.prepare(query);
  return {bind(...args){this.args=args;return this;},args:[],
   async first(){return get().get(...this.args)||null;},
   async all(){return {results:get().all(...this.args)};},
   async run(){const r=get().run(...this.args);return {meta:{changes:Number(r.changes)}};}};
 }
 async batch(statements){this.sql.exec('BEGIN');try{const results=[];for(const s of statements)results.push(await s.run());this.sql.exec('COMMIT');return results;}catch(e){this.sql.exec('ROLLBACK');throw e;}}
}
async function fixture(){
 const db=new D1();await db.batch(SCHEMA.map(s=>db.prepare(s)));
 const env={DB:db,BOT_TOKEN:'test-token',BOT_USERNAME:'TestMorozBot',WEBHOOK_SECRET:'secret-test-at-least-24-characters'};
 const bot=new Bot(env,'https://test.workers.dev');bot.messages=[];bot.blocked=new Set();
 bot.api=async(method,params)=>{if(bot.blocked.has(params.chat_id)){const e=new Error('blocked');e.code=403;throw e;}bot.messages.push({method,...params});return {username:'TestMorozBot'};};
 const users=[1,2,3,4].map(id=>({id,first_name:'Имя'+id,username:'user'+id}));
 await bot.create(users[0],'Друзья\nБюджет 1500 ₽',1);
 const {id:gid}=db.sql.prepare('SELECT id FROM games').get();
 for(const u of users.slice(1))await bot.join(gid,u);
 return {db,env,bot,users,gid};
}

test('all recipients unique, no self gifts, minimum three',()=>{
 for(const n of [3,4,10,100])for(let t=0;t<100;t++){
  const m=drawAssignment(Array.from({length:n},(_,i)=>i+1));
  assert.equal(new Set(Object.values(m)).size,n);assert.ok(Object.entries(m).every(([a,b])=>Number(a)!==b));
 }
 assert.throws(()=>drawAssignment([1,2]),RuleError);
});
test('schema and draw create all pairs atomically, immutable on repeat',async()=>{
 const {db,bot,gid}=await fixture();await bot.draw(1,gid);
 const before=db.sql.prepare('SELECT * FROM pairs ORDER BY giver').all();assert.equal(before.length,4);
 await bot.draw(1,gid);assert.deepEqual(db.sql.prepare('SELECT * FROM pairs ORDER BY giver').all(),before);
 await assert.rejects(bot.draw(2,gid),RuleError);
});
test('snapshot revision rejects joins racing the draw',async()=>{
 const {db,bot,gid}=await fixture();
 const rev=(await bot.game(gid)).revision;
 await bot.join(gid,{id:5,first_name:'Ещё один'});
 const r=await db.prepare('UPDATE games SET mapping=? WHERE id=? AND mapping IS NULL AND revision=?').bind('{"1":2,"2":3,"3":4,"4":1}',gid,rev).run();
 assert.equal(r.meta.changes,0);assert.equal(db.sql.prepare('SELECT COUNT(*) n FROM pairs').get().n,0);
});
test('D1 triggers freeze roster and wishes after draw',async()=>{
 const {db,bot,gid}=await fixture();await bot.draw(1,gid);
 await assert.rejects(bot.join(gid,{id:99,first_name:'Поздно'}),RuleError);
 assert.throws(()=>db.sql.prepare('UPDATE members SET wish=? WHERE game=? AND uid=2').run('Поздно',gid));
 assert.throws(()=>db.sql.prepare('DELETE FROM members WHERE game=? AND uid=2').run(gid));
 await bot.join(gid,{id:2,first_name:'Повторный вход'});
});
test('member permissions prevent outsiders seeing wishes and pairs',async()=>{
 const {bot,gid}=await fixture();await bot.draw(1,gid);
 for(const action of ['card','status','mywish','wish','result','confirm','draw','leave'])await assert.rejects(bot.button(999,action+':'+gid),RuleError);
});
test('permanent keyboard and private wish editing from text buttons',async()=>{
 const {bot,users,gid,db}=await fixture();await bot.card(2,gid);
 await bot.handle({update_id:100,message:{chat:{type:'private'},from:users[1],text:'🎁 Моё желание'}});
 assert.match(bot.messages.at(-1).text,/МОЁ ЖЕЛАНИЕ/);assert.equal(bot.messages.at(-1).protect_content,true);
 await bot.button(2,'wish:'+gid);
 await bot.handle({update_id:101,message:{chat:{type:'private'},from:users[1],text:'Хочу книгу'}});
 assert.equal(db.sql.prepare('SELECT wish FROM members WHERE game=? AND uid=2').get(gid).wish,'Хочу книгу');
 await bot.home(2);assert.equal(bot.messages.at(-1).method,'sendPhoto');assert.deepEqual(bot.messages.at(-1).reply_markup,MENU);
});
test('status and organizer card do not expose wishes or recipient map',async()=>{
 const {db,bot,gid}=await fixture();db.sql.prepare('UPDATE members SET wish=? WHERE game=? AND uid=2').run('PRIVATE_WISH',gid);
 await bot.status(1,gid);assert.ok(!bot.messages.at(-1).text.includes('PRIVATE_WISH'));
 await bot.card(1,gid);assert.ok(!bot.messages.at(-1).text.includes('PRIVATE_WISH'));
});
test('games isolated and active selection survives new Bot instance',async()=>{
 const {bot,db,env,users,gid}=await fixture();await bot.create(users[0],'Вторая',2);
 const other=db.sql.prepare('SELECT id FROM games WHERE id<>?').get(gid).id;
 await bot.card(1,other);const restarted=new Bot(env,'https://test.workers.dev');restarted.api=bot.api;
 await restarted.select(1,'status');assert.match(bot.messages.at(-1).text,/Вторая/);
 assert.equal(db.sql.prepare('SELECT COUNT(*) n FROM members WHERE game=?').get(other).n,1);
});
test('blocked delivery stays pending and user can retrieve same assignment later',async()=>{
 const {bot,db,gid}=await fixture();await bot.draw(1,gid);bot.blocked.add(2);await bot.deliver(5);
 assert.equal(db.sql.prepare('SELECT SUM(delivered) n FROM pairs').get().n,3);
 const r=db.sql.prepare('SELECT receiver FROM pairs WHERE giver=2').get().receiver;
 bot.blocked.clear();await bot.result(2,gid);assert.match(bot.messages.at(-1).text,new RegExp('Имя'+r));
 assert.equal(db.sql.prepare('SELECT SUM(delivered) n FROM pairs').get().n,4);
});
test('failed atomic draw leaves no partial pairs',async()=>{
 const {db,gid}=await fixture();
 assert.throws(()=>db.sql.prepare('UPDATE games SET mapping=? WHERE id=?').run('{"1":2,"2":2,"3":4,"4":1}',gid));
 assert.equal(db.sql.prepare('SELECT COUNT(*) n FROM pairs').get().n,0);
 assert.equal(db.sql.prepare('SELECT mapping FROM games WHERE id=?').get(gid).mapping,null);
});
test('missing config and forged webhook rejected without processing updates',async()=>{
 const ctx={waitUntil(){}};
 assert.equal((await worker.fetch(new Request('https://x/telegram',{method:'POST'}),{},ctx)).status,503);
 const {env}=await fixture();
 assert.equal((await worker.fetch(new Request('https://x/telegram',{method:'POST',body:'{}'}),env,ctx)).status,403);
});
test('authenticated webhook deduplicates replayed update',async()=>{
 const {env,db}=await fixture();const tasks=[];const ctx={waitUntil(p){tasks.push(p);}};
 const request=()=>new Request('https://x/telegram',{method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':env.WEBHOOK_SECRET},body:JSON.stringify({update_id:500})});
 assert.equal((await worker.fetch(request(),env,ctx)).status,200);
 assert.equal((await worker.fetch(request(),env,ctx)).status,200);
 assert.equal(db.sql.prepare('SELECT COUNT(*) n FROM updates').get().n,1);await Promise.all(tasks);
});
test('duplicate creation update produces one game',async()=>{
 const {db,bot,users}=await fixture();await bot.create(users[0],'Тот же запрос',1);
 assert.equal(db.sql.prepare('SELECT COUNT(*) n FROM games').get().n,1);
});
