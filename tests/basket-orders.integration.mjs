import {homedir} from 'node:os';
import test,{before,after,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {JsonRpcProvider,ContractFactory,Contract,AbiCoder,parseEther,parseUnits,keccak256} from 'ethers';
import {compile} from '../scripts/compile-contracts.mjs';
import {ALLOWED,USDG} from '../worker/assets.js';
import {OPENOCEAN_ROUTER,OPENOCEAN_CALLER,openOceanInterface} from '../shared/openocean.js';
import {BASKET_ROUTER,BASKET_ROUTER_HASH,BASKET_SERVICE} from '../shared/basket-orders.js';
const E=parseEther,C=AbiCoder.defaultAbiCoder(),addresses=Object.values(ALLOWED);
let node,rpc,owner,executor,recipient,other,art,snapshot;
const mock=`// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
contract BasketOrderToken is ERC20 {bool public oraclePaused; constructor()ERC20("Test","TEST"){} function faucet(address a,uint256 n)external{_mint(a,n);}function pause(bool v)external{oraclePaused=v;}function uiMultiplier()external pure returns(uint256){return 1e18;}}
contract BasketOrderUSDG is BasketOrderToken {function decimals()public pure override returns(uint8){return 6;}}
contract BasketOrderExchange {struct Desc{address srcToken;address dstToken;address srcReceiver;address dstReceiver;uint256 amount;uint256 minReturnAmount;uint256 guaranteedAmount;uint256 flags;address referrer;bytes permit;}struct Call{uint256 target;uint256 gasLimit;uint256 value;bytes data;}function swap(address,Desc calldata d,Call[] calldata calls)external payable returns(uint256){(uint256 out,uint8 mode)=abi.decode(calls[0].data,(uint256,uint8));require(mode!=1,"swap failed");IERC20(d.srcToken).transferFrom(msg.sender,d.srcReceiver,mode==2?d.amount-1:d.amount);BasketOrderToken(d.dstToken).faucet(d.dstReceiver==address(0)?msg.sender:d.dstReceiver,out);return out;}}
`;
before(async()=>{
 const binary=process.env.ANVIL_BIN||(existsSync(homedir()+'/.foundry/bin/anvil')?homedir()+'/.foundry/bin/anvil':'anvil');
 node=spawn(binary,['--host','127.0.0.1','--port','18550','--chain-id','4663','--silent'],{stdio:'ignore'});
 rpc=new JsonRpcProvider('http://127.0.0.1:18550',4663,{staticNetwork:true,batchMaxCount:1,cacheTimeout:-1});rpc.pollingInterval=20;
 let connected=false;for(let i=0;i<80;i++){try{await rpc.getBlockNumber();connected=true;break;}catch{await new Promise(r=>setTimeout(r,100));}}
 if(!connected)throw Error('Local Anvil test node did not start.');
 [owner,executor,recipient,other]=await Promise.all([0,1,2,3].map(i=>rpc.getSigner(i)));
 const {output}=compile({'contracts/HoodsetBasketOrders.sol':{content:readFileSync('contracts/HoodsetBasketOrders.sol','utf8')},'tests/BasketOrderMocks.sol':{content:mock}});
 art={engine:output.contracts['contracts/HoodsetBasketOrders.sol'].HoodsetBasketOrders,vault:output.contracts['contracts/HoodsetVault.sol'].HoodsetVault,router:output.contracts['contracts/HoodsetBasketRouter.sol'].HoodsetBasketRouter,...output.contracts['tests/BasketOrderMocks.sol']};
 assert.equal(keccak256('0x'+art.router.evm.deployedBytecode.object),BASKET_ROUTER_HASH);
 for(const a of [...addresses,BASKET_SERVICE.token])await rpc.send('anvil_setCode',[a,'0x'+art.BasketOrderToken.evm.deployedBytecode.object]);
 await rpc.send('anvil_setCode',[USDG,'0x'+art.BasketOrderUSDG.evm.deployedBytecode.object]);
 await rpc.send('anvil_setCode',[OPENOCEAN_ROUTER,'0x'+art.BasketOrderExchange.evm.deployedBytecode.object]);
 await rpc.send('anvil_setCode',[OPENOCEAN_CALLER,'0x60006000f3']);
 await rpc.send('anvil_setCode',[BASKET_ROUTER,'0x'+art.router.evm.deployedBytecode.object]);
 snapshot=await rpc.send('evm_snapshot',[]);
});
beforeEach(async()=>{assert(await rpc.send('evm_revert',[snapshot]));snapshot=await rpc.send('evm_snapshot',[]);});
after(async()=>{await rpc?.destroy();node?.kill('SIGTERM');});
const token=(address,signer=owner)=>new Contract(address,art.BasketOrderToken.abi,signer);
async function deploy(a,args=[]){const c=await new ContractFactory(a.abi,'0x'+a.evm.bytecode.object,owner).deploy(...args);await c.waitForDeployment();return c;}
async function fixture(n=2){
 const assets=addresses.slice(0,n),weights=assets.map((_,i)=>Math.floor(10000/n)+(i<10000%n?1:0));
 const vault=await deploy(art.vault,['Basket limit test','LIMIT','Local contract execution test',assets,assets.map(()=>E('1')),weights,E('1000')]);
 const engine=await deploy(art.engine,[await executor.getAddress(),await recipient.getAddress()]),address=await engine.getAddress(),stable=token(USDG),hset=token(BASKET_SERVICE.token);
 await(await stable.faucet(await owner.getAddress(),100_000_000n)).wait();await(await stable.approve(address,100_000_000n)).wait();
 await(await hset.faucet(await owner.getAddress(),BASKET_SERVICE.amount)).wait();await(await hset.approve(address,BASKET_SERVICE.amount)).wait();await(await engine.buyCredits(1)).wait();
 return {assets,vault,engine,address,stable,hset,budget:BigInt(n)*1_000_000n,maxPrice:E(String(n))};
}
const deadline=()=>Math.floor(Date.now()/1000)+90;
async function open(f,{budget=f.budget,maxPrice=f.maxPrice,automatic=true,expiresAt=Math.floor(Date.now()/1000)+86400,signer=owner}={}){const id=await f.engine.nextId();await(await f.engine.connect(signer).open(await f.vault.getAddress(),budget,maxPrice,expiresAt,automatic)).wait();return id;}
function route(input,output,amount,out,mode=0,patch={}){const d={srcToken:input,dstToken:output,srcReceiver:OPENOCEAN_CALLER,dstReceiver:BASKET_ROUTER,amount,minReturnAmount:out,guaranteedAmount:0,flags:2,referrer:'0x0000000000000000000000000000000000000000',permit:'0x',...patch};return {amount,minimum:out,data:openOceanInterface.encodeFunctionData('swap',[OPENOCEAN_CALLER,d,[{target:0,gasLimit:0,value:0,data:C.encode(['uint256','uint8'],[out,mode])}]])};}
const routes=f=>f.assets.map(a=>route(USDG,a,1_000_000n,E('1')));
async function fill(f,id,{minimum=E('1'),rows=routes(f),signer=executor,revision=0}={}){return(await f.engine.connect(signer).execute(id,revision,minimum,rows,deadline())).wait();}
for(const n of [2,7,12])test('one atomic '+n+'-component order mints into the existing vault and charges exactly one basket credit',async()=>{const f=await fixture(n),id=await open(f);await fill(f,id);assert.equal(await f.vault.balanceOf(await owner.getAddress()),E('1'));assert.equal(await f.vault.balanceOf(f.address),0n);assert.equal(await f.engine.executionCredits(await owner.getAddress()),99n);assert.equal(await f.engine.executionsUsed(await owner.getAddress()),1n);assert.equal(await f.engine.totalEscrow(),0n);assert.equal((await f.engine.fills(id)).spent,f.budget);for(const a of f.assets){assert.equal(await token(a).balanceOf(await f.vault.getAddress()),E('1'));assert.equal(await token(a).balanceOf(f.address),0n);assert.equal(await token(a).allowance(BASKET_ROUTER,await f.vault.getAddress()),0n);}assert.equal(await f.stable.allowance(f.address,BASKET_ROUTER),0n);});
test('one failing component or final minimum rolls back swaps, mint, order state and credits',async()=>{const f=await fixture(7),id=await open(f),rows=routes(f);rows[4]=route(USDG,f.assets[4],1_000_000n,E('1'),1);await assert.rejects(()=>fill(f,id,{rows}));await assert.rejects(()=>fill(f,id,{minimum:E('1')+1n}));assert.equal(await f.vault.totalSupply(),0n);assert.equal((await f.engine.orders(id)).active,true);assert.equal(await f.engine.executionCredits(await owner.getAddress()),100n);assert.equal(await f.stable.balanceOf(f.address),f.budget);});
test('net share price is enforced at the exact boundary and one unit worse cannot fill',async()=>{const f=await fixture(),id=await open(f,{maxPrice:f.maxPrice-1n});await assert.rejects(()=>fill(f,id));await assert.rejects(()=>fill(f,id,{minimum:E('1')-1n}));assert.equal(await f.engine.executionCredits(await owner.getAddress()),100n);await(await f.engine.cancel(id)).wait();const next=await open(f);await fill(f,next);await assert.rejects(()=>fill(f,next));});
test('component leftovers go to the order owner while prior engine/router donations remain isolated',async()=>{const f=await fixture(),id=await open(f);await(await token(f.assets[0]).faucet(f.address,E('7'))).wait();await(await token(f.assets[0]).faucet(BASKET_ROUTER,E('9'))).wait();await(await f.stable.faucet(f.address,12345n)).wait();const rows=routes(f);rows[0]=route(USDG,f.assets[0],1_000_000n,E('1.2'));await fill(f,id,{rows});assert.equal(await token(f.assets[0]).balanceOf(await owner.getAddress()),E('0.2'));assert.equal(await token(f.assets[0]).balanceOf(f.address),E('7'));assert.equal(await token(f.assets[0]).balanceOf(BASKET_ROUTER),E('9'));assert.equal(await f.stable.balanceOf(f.address),12345n);});
test('multiple owners and orders cannot withdraw or spend each other’s escrow',async()=>{const f=await fixture(),first=await open(f),second=await open(f);await(await f.stable.faucet(await other.getAddress(),f.budget)).wait();await(await f.stable.connect(other).approve(f.address,f.budget)).wait();const third=await open(f,{signer:other,automatic:false});await assert.rejects(()=>f.engine.connect(other).cancel(first));await fill(f,first);assert.equal(await f.engine.totalEscrow(),2n*f.budget);await(await f.engine.cancel(second)).wait();await(await f.engine.connect(other).cancel(third)).wait();assert.equal(await f.engine.totalEscrow(),0n);assert.equal(await f.stable.balanceOf(await other.getAddress()),f.budget);});
test('cancel after expiry works with paused components and returns the full USDG budget without a credit',async()=>{const f=await fixture(),id=await open(f,{expiresAt:Math.floor(Date.now()/1000)+10});await rpc.send('evm_increaseTime',[20]);await rpc.send('evm_mine',[]);await(await token(f.assets[0]).pause(true)).wait();await assert.rejects(()=>fill(f,id));await(await f.engine.cancel(id)).wait();assert.equal(await f.stable.balanceOf(await owner.getAddress()),100_000_000n);assert.equal(await f.engine.executionCredits(await owner.getAddress()),100n);await assert.rejects(()=>f.engine.cancel(id));});
test('invalid receiver, changed route amount and partial input spend revert without credit or escrow loss',async()=>{const f=await fixture(),id=await open(f);for(const row of [route(USDG,f.assets[0],1_000_000n,E('1'),0,{dstReceiver:f.address}),route(USDG,f.assets[0],1_000_000n,E('1'),2),route(USDG,f.assets[0],1_000_001n,E('1'))]){const r=routes(f);r[0]=row;await assert.rejects(()=>fill(f,id,{rows:r}));}assert.equal(await f.engine.executionCredits(await owner.getAddress()),100n);assert.equal(await f.stable.balanceOf(f.address),f.budget);});
test('automatic slots are bounded and released by cancel; manual execution cannot consume service credits',async()=>{const f=await fixture(),ids=[];for(let i=0;i<3;i++)ids.push(await open(f));await assert.rejects(()=>open(f));await(await f.engine.cancel(ids[0])).wait();const next=await open(f);assert.equal(await f.engine.automaticCount(await owner.getAddress()),3n);await fill(f,next,{signer:owner});assert.equal(await f.engine.executionCredits(await owner.getAddress()),100n);assert.equal(await f.engine.automaticCount(await owner.getAddress()),2n);});
test('credit payment uses the exact separate contract ledger and rejects self-payment',async()=>{const f=await fixture();assert.equal(await f.hset.balanceOf(await recipient.getAddress()),BASKET_SERVICE.amount);assert.equal(await f.engine.executionCredits(await owner.getAddress()),100n);await assert.rejects(()=>f.engine.connect(recipient).buyCredits(1));assert.equal(await f.engine.executionCredits(await recipient.getAddress()),0n);});
test('invalid vault, expired deadline and stale revision cannot execute or create an order',async()=>{const f=await fixture(),id=await open(f);await assert.rejects(()=>f.engine.open(BASKET_ROUTER,f.budget,f.maxPrice,Math.floor(Date.now()/1000)+86400,true));await assert.rejects(()=>fill(f,id,{revision:1}));await assert.rejects(()=>f.engine.connect(executor).execute(id,0,E('1'),routes(f),1));assert.equal((await f.engine.orders(id)).active,true);});
