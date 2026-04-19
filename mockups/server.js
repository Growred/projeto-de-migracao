const http = require('http');
const fs   = require('fs');
const path = require('path');

const PORT = 3456;
const DIR  = __dirname;

const MIME = {
  '.html': 'text/html',
  '.css':  'text/css',
  '.js':   'application/javascript',
};

http.createServer((req, res) => {
  const file = req.url === '/' ? '/step2-diff.html' : req.url;
  const full = path.join(DIR, file);
  fs.readFile(full, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'text/plain' });
    res.end(data);
  });
}).listen(PORT, () => console.log('Serving on ' + PORT));
