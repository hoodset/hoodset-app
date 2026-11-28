import fs from 'node:fs';
import path from 'node:path';
import {Transaction,keccak256} from 'ethers';
export function durableJson(file,value){
 fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});const temp=file+'.tmp',fd=fs.openSync(temp,'w',0o600);try{fs.writeFileSync(fd,JSON.stringify(value));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(temp,file);const dir=fs.openSync(path.dirname(file),'r');try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}
}
export class OrderJournal{
 constructor(file){this.file=file;this.value=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{pending:null,day:'',gasWei:'0',networkMonth:'',networkBytes:0};}
 save(){durableJson(this.file,this.value);}
 start(raw,expected){if(this.value.pending)throw Error('A prior execution is unresolved.');const tx=Transaction.from(raw),hash=keccak256(raw);if(Number(tx.chainId)!==4663||tx.from?.toLowerCase()!==expected.wallet.toLowerCase()||tx.to?.toLowerCase()!==expected.engine.toLowerCase()||tx.value!==0n||tx.data!==expected.data)throw Error('Signed execution does not match the reviewed request.');this.value.pending={hash,raw,nonce:tx.nonce,engine:expected.engine,id:String(expected.id),at:Date.now(),lastBroadcastAt:0};this.save();return this.value.pending;}
 network(bytes,now=new Date()){const month=now.toISOString().slice(0,7);if(this.value.networkMonth!==month){this.value.networkMonth=month;this.value.networkBytes=0;}this.value.networkBytes+=bytes;this.save();return this.value.networkBytes;}
 canSpend(maxWei,now=new Date()){const day=now.toISOString().slice(0,10);if(this.value.day!==day){this.value.day=day;this.value.gasWei='0';this.save();}return BigInt(this.value.gasWei)+maxWei<=100000000000000n;}
 settle(receipt,now=new Date()){const p=this.value.pending;if(!p||receipt.hash.toLowerCase()!==p.hash||![0,1].includes(receipt.status))throw Error('Receipt does not resolve this execution.');const day=now.toISOString().slice(0,10);if(this.value.day!==day){this.value.day=day;this.value.gasWei='0';}this.value.gasWei=String(BigInt(this.value.gasWei)+receipt.gasUsed*receipt.gasPrice);this.value.last={hash:p.hash,engine:p.engine,id:p.id,status:receipt.status,block:receipt.blockNumber,at:now.getTime()};this.value.pending=null;this.save();}
}
