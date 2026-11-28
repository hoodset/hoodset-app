// Persistent, non-custodial order executor. Never signs a withdrawal or HSET payment.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {Wallet,Contract,JsonRpcProvider,encryptKeystoreJson,keccak256} from 'ethers';
import {ORDER_SERVICE,LADDER_ABI,LADDER_BUILD} from '../shared/ladder-orders.js';
import {ALLOWED} from '../worker/assets.js';
import {prepareExecution} from '../scripts/ladder-executor.mjs';
import {fetchOpenOcean} from '../shared/openocean-api.js';
import {OrderJournal,durableJson} from './order-journal.mjs';
import {createBasketRunner} from './basket-runner.mjs';
const dir=process.env.LADDER_DATA_DIR||'/data',password=process.env.LADDER_KEY_PASSWORD;
if(!password||password.length<48)throw Error('A strong operator-provided keystore password is required.');
fs.mkdirSync(dir,{recursive:true,mode:0o700});
const keyFile=path.join(dir,'executor-keystore.json');let wallet;
if(fs.existsSync(keyFile))wallet=await Wallet.fromEncryptedJson(fs.readFileSync(keyFile,'utf8'),password);
else{const created=Wallet.createRandom();const encrypted=await encryptKeystoreJson({address:created.address,privateKey:created.privateKey},password,{scrypt:{N:16384,r:8,p:1}});durableJson(keyFile,JSON.parse(encrypted));wallet=created;}
const journal=new OrderJournal(path.join(dir,'execution-journal.json'));
let stopping=false;const health={version:2,executor:wallet.address.toLowerCase(),engine:null,mode:'awaiting-engine',acceptingPayments:false,lastPollAt:null,lastChainAt:null,lastFill:null,gasBalance:'0',error:'',watching:0,quota:{cpu:0.1,memoryGB:0.125,networkBytesPerMonth:500000000,gasWeiPerDay:'100000000000000'}};
const stop=()=>{stopping=true;server.close(()=>process.exit(0));setTimeout(()=>process.exit(0),4000).unref();};
function meter(bytes){if(journal.network(bytes)>500000000&&!stopping){health.mode='network-budget-stop';health.acceptingPayments=false;stop();}}
class MeteredRPC extends JsonRpcProvider{async _send(payload){meter(Buffer.byteLength(JSON.stringify(payload))+2048);return super._send(payload);}}
const rpc=new MeteredRPC(process.env.LADDER_RPC_URL||'https://rpc.mainnet.chain.robinhood.com',4663,{staticNetwork:true,batchMaxCount:5,cacheTimeout:-1});wallet=wallet.connect(rpc);
const artifact=JSON.parse(fs.readFileSync('web/chain/ladder-orders.json','utf8')),catalog=JSON.parse(fs.readFileSync('web/data/ladder-feeds.json','utf8'));
const same=(a,b)=>String(a).toLowerCase()===String(b).toLowerCase();
const safe=e=>String(e.shortMessage||e.message||'Unavailable').replace(/https?:\/\/\S+/g,'[endpoint]').slice(0,180);
async function json(url){meter(Buffer.byteLength(url)+2048);const r=await fetch(url,{signal:AbortSignal.timeout(20000)});if(!r.ok)throw Error('Source HTTP '+r.status);const raw=await r.text();if(raw.length>500000)throw Error('Upstream response exceeds the allowed size.');return JSON.parse(raw);}
const basketArtifact=JSON.parse(fs.readFileSync('web/chain/basket-orders.json','utf8'));
const baskets=createBasketRunner({rpc,executor:wallet.address,json,artifact:basketArtifact,quote:q=>fetchOpenOcean(q,json)});
health.basket=baskets.health;
const hits=new Map();
const server=http.createServer((req,res)=>{
 const key=req.socket.remoteAddress||'',now=Date.now(),h=hits.get(key)||{at:now,n:0};if(now-h.at>60000){h.at=now;h.n=0;}h.n++;hits.set(key,h);if(hits.size>1000)hits.clear();
 const ok=req.method==='GET'&&req.url==='/health'&&h.n<=60,body=JSON.stringify(ok?{...health,lastFill:journal.value.last,pendingHash:journal.value.pending?.hash||null}:{error:'Not available.'});meter(Buffer.byteLength(body)+2048);
 res.writeHead(ok?200:404,{'Content-Type':'application/json','Cache-Control':'no-store','Access-Control-Allow-Origin':'https://www.hoodset.space','X-Content-Type-Options':'nosniff'});res.end(body);
});server.listen(Number(process.env.PORT||8080),'0.0.0.0');
process.once('SIGINT',stop);process.once('SIGTERM',stop);
let contract,lastConfig=0,config,scan=1n,watch=new Set(),cursor=0,basketTurn=true;
async function configure(){
 const c=await json('https://www.hoodset.space/data/ladder-orders.json');lastConfig=Date.now();
 if(c.version!==2||c.chainId!==4663||!c.engine){health.mode='awaiting-engine';health.acceptingPayments=false;return false;}
 if(!same(c.servicePayment.executor,wallet.address)||c.servicePayment.status!=='approved'||c.servicePayment.amount!==String(ORDER_SERVICE.amount)||!same(c.servicePayment.recipient,ORDER_SERVICE.recipient))throw Error('Published order service settings do not match this executor.');
 if(Number(BigInt(await rpc.send('eth_chainId',[])))!==4663||keccak256(await rpc.getCode(c.engine))!==artifact.runtimeHash)throw Error('Engine chain/runtime mismatch.');
 const e=new Contract(c.engine,LADDER_ABI,wallet),[build,executor,recipient,price,credits]=await Promise.all([e.BUILD_ID(),e.serviceExecutor(),e.serviceRecipient(),e.PACKAGE_HSET(),e.PACKAGE_CREDITS()]);
 if(build!==LADDER_BUILD||!same(executor,wallet.address)||!same(recipient,ORDER_SERVICE.recipient)||price!==ORDER_SERVICE.amount||credits!==100n)throw Error('Onchain service configuration mismatch.');
 for(const m of c.markets){const known=catalog.feeds.find(x=>x.symbol===m.symbol&&same(x.feed,m.feed));if(!known||!same(m.token,ALLOWED[m.symbol])||m.maxAge>known.heartbeat)throw Error('Unverified market configuration.');const r=await e.markets(m.token);if(!same(r.feed,m.feed)||Number(r.maxAge)!==m.maxAge)throw Error('Feed settings mismatch.');}
 if(!c.markets.length)throw Error('No verified markets.');if(!same(config?.engine,c.engine)){watch=new Set();scan=1n;cursor=0;}
 contract=e;config=c;health.engine=c.engine.toLowerCase();return true;
}
async function resolve(){
 const p=journal.value.pending;if(!p)return false;const r=await rpc.getTransactionReceipt(p.hash);
 if(r){const block=await rpc.getBlockNumber();if(block-r.blockNumber<1){health.mode='awaiting-confirmations';return true;}journal.settle(r);health.lastFill=journal.value.last;return false;}
 const nonce=await rpc.getTransactionCount(wallet.address,'latest');if(nonce>p.nonce)throw Error('Executor nonce was replaced. Manual reconciliation is required.');
 if(Date.now()-p.lastBroadcastAt>60000){p.lastBroadcastAt=Date.now();journal.save();try{await rpc.broadcastTransaction(p.raw);}catch{}}
 health.mode='transaction-pending';return true;
}
async function submit(c,p,id,engine){
 const fn=c.getFunction(p.method);await fn.staticCall(...p.args);const gas=await fn.estimateGas(...p.args),fee=await rpc.getFeeData(),maxFeePerGas=fee.maxFeePerGas||fee.gasPrice,gasLimit=gas*120n/100n;
 if(!maxFeePerGas||gasLimit*maxFeePerGas>20000000000000n||!journal.canSpend(gasLimit*maxFeePerGas)){health.mode='gas-budget-wait';return false;}
 if(Date.now()+5000>=p.expiresAt)return false;
 const nonce=await rpc.getTransactionCount(wallet.address,'pending');if(nonce!==await rpc.getTransactionCount(wallet.address,'latest'))throw Error('Executor has an unresolved nonce.');
 const request=await fn.populateTransaction(...p.args),tx=await wallet.populateTransaction({...request,nonce,chainId:4663,gasLimit,maxFeePerGas,maxPriorityFeePerGas:fee.maxPriorityFeePerGas||0n});
 const raw=await wallet.signTransaction(tx);journal.start(raw,{wallet:wallet.address,engine,id,data:tx.data});
 // Both engines share the same durable nonce journal before a broadcast.
 try{await rpc.broadcastTransaction(raw);}catch{}health.mode='transaction-pending';health.acceptingPayments=false;baskets.availability(false);return true;
}
async function tryBasket(block){
 try{const candidate=await baskets.next(block);return candidate?await submit(candidate.contract.connect(wallet),candidate.prepared,candidate.id,candidate.engine):false;}
 catch(e){baskets.health.lastReason=safe(e);return false;}
}
async function tick(){
 health.lastPollAt=Date.now();health.error='';health.acceptingPayments=false;baskets.availability(false);
 if(Date.now()-lastConfig>30000||!contract){if(!await configure())return;await baskets.configure();}
 const block=await rpc.getBlock('latest');if(!block||Date.now()/1000-block.timestamp>60||block.timestamp>Date.now()/1000+30)throw Error('Chain head is stale or future-dated.');health.lastChainAt=block.timestamp*1000;
 if(await resolve())return;
 const balance=await rpc.getBalance(wallet.address);health.gasBalance=String(balance);
 if(balance<1000000000000n){health.mode='awaiting-gas';return;}
 health.mode=config.executorActive&&process.env.LADDER_ALLOW_SEND==='1'?'running':'ready';health.acceptingPayments=config.executorActive===true&&process.env.LADDER_ALLOW_SEND==='1';
 baskets.availability(process.env.LADDER_ALLOW_SEND==='1');
 const basketFirst=basketTurn;basketTurn=!basketTurn;
 if(basketFirst&&await tryBasket(block))return;
 const end=await contract.nextId();for(let n=0;n<20&&scan<end;n++,scan++){const s=await contract.strategies(scan);if(s.automatic&&s.active&&Number(s.expiresAt)>Date.now()/1000)watch.add(String(scan));}
 const ids=[...watch];health.watching=ids.length;if(!config.executorActive||process.env.LADDER_ALLOW_SEND!=='1')return;
 for(let i=0;i<Math.min(ids.length,10);i++){
  const id=BigInt(ids[(cursor+i)%ids.length]),s=await contract.strategies(id);
  if(!s.active||!s.automatic||Number(s.expiresAt)<=block.timestamp){watch.delete(String(id));continue;}
  if(await contract.executionCredits(s.owner)===0n)continue;
  const m=config.markets.find(x=>same(x.token,s.token));if(!m)continue;
  let price;try{price=await contract.price(s.token);}catch{continue;}
  const levels=await contract.levels(id),p=await prepareExecution({engine:config.engine,id,s,levels,price,quote:q=>fetchOpenOcean(q,json)});if(p.skip)continue;
  if(await submit(contract,p,id,config.engine)){cursor=(cursor+i+1)%Math.max(1,ids.length);return;}
 }
 cursor=(cursor+10)%Math.max(1,ids.length);
 if(!basketFirst)await tryBasket(block);
}
(async()=>{while(!stopping){try{await tick();}catch(e){health.error=safe(e);health.mode='waiting';health.acceptingPayments=false;baskets.availability(false);}await new Promise(r=>setTimeout(r,15000));}})();
