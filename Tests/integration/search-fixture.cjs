// Streamed to node inside the disposable workspace API. Never contacts a website.
const socket = require('node:net').connect(process.env.VECTOR_SOCKET);
const timer = setTimeout(() => process.exit(2), 45000);
function send(value) {
  const data = Buffer.from(JSON.stringify(value));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(data.length);
  socket.write(Buffer.concat([header, data]));
}
socket.once('connect', () => send({ event: 'hello', version: 'synthetic' }));
let buffer = Buffer.alloc(0);
let search;
socket.on('data', (part) => {
  buffer = Buffer.concat([buffer, part]);
  while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32LE()) {
    const end = 4 + buffer.readUInt32LE();
    const m = JSON.parse(buffer.subarray(4, end));
    buffer = buffer.subarray(end);
    if (m.event === 'ready') console.log('ready');
    else if (m.method === 'status')
      send({ id: m.id, ok: true, value: { connected: true, tabConnected: true } });
    else if (
      !search &&
      m.method === 'searchMarketplace' &&
      m.args.query === 'Synthetic desk' &&
      m.args.area?.postcode === '0800' &&
      m.args.area.radiusKm === 35
    ) {
      search = m.id;
      console.log('running');
    } else process.exit(3);
  }
});
process.stdin.once('data', () => {
  if (!search) process.exit(4);
  send({
    id: search,
    ok: true,
    value: {
      state: 'completed',
      items: [{ title: 'Fixture desk result', url: 'https://www.facebook.com/marketplace/item/42/' }],
    },
  });
  socket.end();
  clearTimeout(timer);
  process.stdin.pause();
});
