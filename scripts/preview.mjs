import {createServer} from 'node:http';
import {Readable} from 'node:stream';
import app from '../dist/server/index.js';
const flag = process.argv.indexOf('--port');
const port = Number(flag >= 0 ? process.argv[flag+1] : process.env.PORT || 3000);
const publicOrigin = process.env.RENDER_EXTERNAL_URL ? new URL(process.env.RENDER_EXTERNAL_URL).origin : null;
const hostFlag = process.argv.indexOf('--host');
const host = hostFlag >= 0 ? process.argv[hostFlag+1] : '0.0.0.0';
createServer(async (req, res) => {
  try {
    if (!req.url?.startsWith('/') || req.url.startsWith('//')) { res.writeHead(400).end(); return; }
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
    const origin = publicOrigin ?? ('http://' + req.headers.host);
    const forwarded = new Request(origin + req.url, {
      method:req.method, headers:req.headers,
      ...(hasBody ? {body:Readable.toWeb(req),duplex:'half'} : {})
    });
    const response = await app.fetch(forwarded);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch {res.writeHead(500).end('Preview error');}
}).listen(port,host,()=>console.log('Visit Notes Lab preview on port',port));
