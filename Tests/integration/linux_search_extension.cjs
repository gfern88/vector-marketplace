const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const source=fs.readFileSync('apps/native-host/linux-extension/background.js','utf8');
test('Linux search is fixed to Marketplace and extracts visible canonical item cards only',()=>{
 assert.match(source,/m\.method==='searchMarketplace'/);
 assert.match(source,/https:\/\/www\.facebook\.com\/marketplace\/search\/\?query=/);
 assert.match(source,/marketplace\/item/);
 assert.match(source,/a\.getClientRects\(\)\.length/);
 assert.match(source,/state:'challenge'/);
 const block=source.slice(source.indexOf("if(m.method==='searchMarketplace')"),source.indexOf("if(m.method==='open')"));
 assert.doesNotMatch(block,/a\.action|allowCommit/);
});
test('macOS extension background remains unchanged by Linux-only command',()=>{
 const linux=fs.readFileSync('apps/native-host/linux-extension/background.js','utf8');
 const mac=fs.readFileSync('Extension/background.js','utf8');
 assert.doesNotMatch(mac,/searchMarketplace/);
 assert.match(linux,/searchMarketplace/);
});
