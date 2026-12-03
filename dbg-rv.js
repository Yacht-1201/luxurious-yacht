const {spawn}=require('child_process');const os=require('os');const path=require('path');
const child=spawn('node',['server.js'],{cwd:process.cwd(),env:{...process.env,FORCE_MOCK:'1',PORT:'3436',SESSIONS_FILE:path.join(os.tmpdir(),'dbg-rv-'+Date.now()+'.json')}});
child.stdout.on('data',async d=>{ if(!String(d).includes('已啟動'))return;
 const call=async(m,p,b)=>{const r=await fetch('http://localhost:3436/api'+p,{method:m,headers:b?{'content-type':'application/json'}:undefined,body:b?JSON.stringify(b):undefined});return r.json();};
 const s=await call('POST','/sessions',{random:true});
 for(const q of ['請問您好，這筆錢是做什麼用的呢？','請問收款人是誰呢？這樣聽得懂嗎？']) await call('POST','/sessions/'+s.id+'/ask',{text:q});
 const d2=await call('POST','/sessions/'+s.id+'/decision',{choice:'pause',rationale:'還需要核對收款人與資料，先暫停。',review:'收款人身分與可核對的資料'});
 console.log(JSON.stringify(d2.feedback&&d2.feedback.customerReview)); console.log(JSON.stringify(d2).slice(0,200)); child.kill();});
child.stderr.on('data',d=>process.stderr.write(d));
