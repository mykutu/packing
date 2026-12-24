// Local preview: explicit public files, loopback binding, and bounded error handling.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { spawn } from 'node:child_process';
const root=path.dirname(fileURLToPath(import.meta.url));
const publicFiles=new Map([
  ['/', ['index.html','text/html; charset=utf-8']],
  ['/index.html', ['index.html','text/html; charset=utf-8']],
  ['/styles.css', ['styles.css','text/css; charset=utf-8']],
  ...['packing-core.js','view3d.js','app.js'].map(f=>['/'+f,[f,'text/javascript; charset=utf-8']]),
]);
export function createPreviewServer(){
  return http.createServer(async(req,res)=>{
    try{
      if(!['GET','HEAD'].includes(req.method)){res.writeHead(405,{Allow:'GET, HEAD'}).end();return;}
      const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
      const entry=publicFiles.get(pathname);
      if(!entry){res.writeHead(404).end('not found');return;}
      const data=await readFile(path.join(root,entry[0]));
      res.writeHead(200,{'Content-Type':entry[1],'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'});
      res.end(req.method==='HEAD'?undefined:data);
    }catch(err){res.writeHead(err instanceof URIError?400:500).end('request failed');}
  });
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const server=createPreviewServer();
  server.on('error',err=>{console.error(err.code==='EADDRINUSE'?'8091 portu kullanımda. Açık önizlemeyi kapatıp yeniden deneyin.':err.message);process.exitCode=1;});
  server.listen(8091,'127.0.0.1',()=>{
    const url='http://127.0.0.1:8091';console.log('Paketleme hazır: '+url);
    if(process.argv.includes('--open') && process.platform==='darwin'){
      const child=spawn('open',[url],{stdio:'ignore'});child.on('error',()=>console.log('Tarayıcıda açın: '+url));
    }
  });
}
