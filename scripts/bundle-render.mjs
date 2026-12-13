import {readFileSync as read, writeFileSync as write} from 'node:fs';
const input = f => read(f,'utf8');
const separate = text => [text.split('\n').filter(l=>l.startsWith('import ')).join('\n'),text.split('\n').filter(l=>!l.startsWith('import ')).join('\n')];
const built = input('dist/server/index.js').replace('export default createHandler(', 'const app = createHandler(');
const intent = input('dist/intent.js').replace('export function classify(', 'function classify(');
const conversation = input('dist/conversation.js').replace('export function localReply(', 'function localReply(').replace('export function followupIntent(', 'function followupIntent(');
const [testImports,test] = separate(input('scripts/api.test.mjs')
  .replace(/^import app from.*$/m,'')
  .replace(/^import \{localReply\} from.*$/m,'')
  .replace(/^import \{createHostedGuide,createHandler\} from.*$/m,'')
  .replace("const {classify} = await import('../dist/intent.js');",""));
const [webImports,web] = separate(input('scripts/preview.mjs').replace(/^import app from.*$/m,''));
write('../upload/render-demo.mjs',testImports+'\n'+webImports+'\n'+built+'\n' + intent + '\n' + conversation +
  '\nif(process.argv.includes("--self-test")){\n'+test+'\n}else{\n'+web+'\n}\n');
