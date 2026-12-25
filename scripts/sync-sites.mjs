// Pre-render the public links without inline style attributes or a layout shift.
// Usage: node scripts/sync-sites.mjs [--write]
import { SITES } from '../public/sites.mjs';
import { readFileSync,writeFileSync,existsSync } from 'node:fs';
const write=process.argv.includes('--write');
const escape=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const cards=[], marks=[], ids=new Set();
const file=path=>new URL('../public/'+path,import.meta.url);
for (const s of SITES) {
  if (!/^[a-z0-9-]+$/.test(s.id) || ids.has(s.id) || !/^#[\da-f]{6}$/i.test(s.color)) throw Error('Invalid site '+s.id);
  ids.add(s.id);
  const url=new URL(s.url);
  if(url.protocol!=='https:' || url.username || url.password || url.port) throw Error('Check site URL '+s.id);
  const image='platform/'+s.id+(s.id==='ins'?'.webp':'.svg');
  if(!existsSync(file(image))) throw Error('Missing '+image);
  marks.push('#grid [data-platform="'+s.id+'"] { --c: '+s.color+'; --platform-mark: url("/'+image+'"); }');
  const tag=s.enabled?'a':'div';
  const link=s.enabled?' href="'+escape(url.href)+'" rel="noopener"':'';
  cards.push('        <li><'+tag+' class="site'+(s.enabled?'':' off')+'" data-platform="'+s.id+'"'+link+'>'+
    '<span class="dot"></span><span class="site-body"><span class="site-name">'+escape(s.name)+
    '</span><span class="site-desc">'+escape(s.enabled?s.desc:'即将上线')+'</span></span></'+tag+'></li>');
}
function replace(name,pattern,content) {
  const path=file(name);
  const old=readFileSync(path,'utf8');
  if(old.match(pattern)?.length!==1)throw Error('Review list boundaries in '+name);
  const next=old.replace(pattern,(_,open,close)=>open+'\n'+content.join('\n')+'\n'+close);
  if(old===next)return;
  console.log(write?'sync':'drift','alljiexi/public/'+name);
  if(write)writeFileSync(path,next);
  else process.exitCode=1;
}
replace('index.html',/(<ul class="grid" id="grid">)[\s\S]*?(      <\/ul>)/g,cards);
replace('app.css',/(\/\* BEGIN platform marks \*\/)[\s\S]*?(\/\* END platform marks \*\/)/g,marks);
