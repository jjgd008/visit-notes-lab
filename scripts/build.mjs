import {readFile, writeFile, mkdir} from 'node:fs/promises';
const names = {
  'index.html':'text/html; charset=utf-8', 'chat.html':'text/html; charset=utf-8',
  'resources.html':'text/html; charset=utf-8', 'model.html':'text/html; charset=utf-8',
  'style.css':'text/css; charset=utf-8', 'app.js':'text/javascript; charset=utf-8', 'intent.js':'text/javascript; charset=utf-8', 'conversation.js':'text/javascript; charset=utf-8', 'search.js':'text/javascript; charset=utf-8',
  'visit-notes-lab-source.zip':'application/zip'
};
const assets = {};
for (const [name, type] of Object.entries(names)) {
  const zip = name.endsWith('.zip');
  assets['/'+name] = [type, await readFile('dist/'+name, zip?'base64':'utf8'), zip];
}
assets['/']=assets['/index.html'];
const guide = JSON.parse(await readFile('guide.json','utf8'));
await mkdir('dist/server',{recursive:true});
await writeFile('dist/server/index.js', (await readFile('worker/hosted.js','utf8'))+'\n'+'const hospitalDirectory = '+(await readFile('worker/hospitals.json','utf8')).trim()+';\n'+(await readFile('worker/search.js','utf8'))+'\n'+(await readFile('worker/handler.js','utf8'))+
  '\nexport default createHandler('+JSON.stringify(assets)+', '+JSON.stringify(guide)+');\n');
