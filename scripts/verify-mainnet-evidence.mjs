// Read-only public-chain verification. No signer, wallet, API key or broadcast path.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Interface,JsonRpcProvider,keccak256} from 'ethers';
import {ALLOWED,USDG} from '../worker/assets.js';
import {createCatalogueRpc,readVaultSnapshot} from '../shared/vault-catalogue.js';

const evidence=JSON.parse(readFileSync(new URL('../web/data/mainnet-evidence.json',import.meta.url),'utf8'));
const rpcUrl='https://rpc.mainnet.chain.robinhood.com';
const provider=new JsonRpcProvider(rpcUrl);
const same=(a,b)=>String(a).toLowerCase()===String(b).toLowerCase();
const events=new Interface([
 'event Transfer(address indexed from,address indexed to,uint256 value)',
 'event SharesMinted(address indexed owner,address indexed receiver,uint256 shares,uint256[] amounts)',
 'event AssetsRedeemed(address indexed owner,address indexed receiver,uint256 shares,uint256[] amounts)',
 'event BasketBought(address indexed owner,address indexed vault,uint256 usdgSpent,uint256 shares,uint256[] contributed,uint256[] deposited,uint256[] refunds)',
 'event BasketSold(address indexed owner,address indexed vault,uint256 shares,uint256 usdgReceived,uint256[] amounts)'
]);
function decode(log){try{return events.parseLog(log);}catch{return null;}}
function args(event){return Object.fromEntries(event.fragment.inputs.map((field,i)=>[field.name,Array.isArray(event.args[i])?[...event.args[i]].map(String):String(event.args[i])]));}
function delta(receipt,token,account){return receipt.logs.filter(log=>same(log.address,token)).reduce((sum,log)=>{
 const event=decode(log);if(event?.name!=='Transfer')return sum;
 return sum+(same(event.args.to,account)?event.args.value:0n)-(same(event.args.from,account)?event.args.value:0n);
},0n);}
try{
 assert.equal(Number(BigInt(await provider.send('eth_chainId',[]))),4663,'Wrong chain');
 const {vault,router,vaultRuntimeHash,routerRuntimeHash}=evidence.contracts;
 assert.equal(keccak256(await provider.getCode(vault)),vaultRuntimeHash,'Vault runtime mismatch');
 assert.equal(keccak256(await provider.getCode(router)),routerRuntimeHash,'Router runtime mismatch');
 const verified=[];
 for(const expected of evidence.receipts){
  const [receipt,transaction]=await Promise.all([provider.getTransactionReceipt(expected.hash),provider.getTransaction(expected.hash)]);
  assert.ok(receipt&&transaction,'Missing transaction or receipt');
  assert.equal(receipt.status,1,'Reverted transaction');
  assert.equal(receipt.blockNumber,expected.block,'Different inclusion block');
  assert.equal(Number(transaction.chainId),4663,'Different transaction chain');
  assert.ok(same(transaction.to,router)&&same(transaction.from,expected.from),'Different router or sender');
  const block=await provider.getBlock(receipt.blockNumber);
  assert.equal(new Date(block.timestamp*1000).toISOString(),expected.blockTime,'Different inclusion timestamp');
  for(const proof of expected.events){
   assert.ok(receipt.logs.some(log=>{
    if(!same(log.address,proof.address))return false;
    const event=decode(log);if(event?.name!==proof.event)return false;
    try{assert.deepEqual(args(event),proof.args);return true;}catch{return false;}
   }),'Missing matching '+proof.event+' event');
  }
  const minted=expected.events.find(event=>event.event==='SharesMinted');
  const redeemed=expected.events.find(event=>event.event==='AssetsRedeemed');
  const backing=minted||redeemed;
  assert.ok(backing,'Missing issuance or redemption event');
  for(let i=0;i<evidence.snapshot.symbols.length;i++){
   const symbol=evidence.snapshot.symbols[i],amount=BigInt(backing.args.amounts[i]);
   assert.equal(delta(receipt,ALLOWED[symbol],vault),minted?amount:-amount,symbol+' vault transfer mismatch');
  }
  const shares=BigInt(backing.args.shares);
  assert.equal(delta(receipt,vault,expected.from),minted?shares:-shares,'Owner share transfer mismatch');
  const sale=expected.events.find(event=>event.event==='BasketSold');
  if(sale)assert.equal(delta(receipt,USDG,expected.from),BigInt(sale.args.usdgReceived),'Owner USDG return mismatch');
  verified.push({hash:expected.hash,block:receipt.blockNumber,action:minted?'mint':'redeem-and-sell',shares:String(shares),componentTransfersVerified:evidence.snapshot.symbols.length});
 }
 const snapshot=await readVaultSnapshot(vault,createCatalogueRpc(rpcUrl));
 console.log(JSON.stringify({checkedAt:new Date().toISOString(),chainId:4663,receipts:verified,currentSnapshot:snapshot,readOnly:true,broadcast:false},null,2));
}finally{await provider.destroy();}
