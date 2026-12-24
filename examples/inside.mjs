// Runs inside a container that has no network: gives the program there a local RPC address whose
// only way out is the Unix socket of `mixlatch serve`, which runs outside the container.
//   docker run --rm --network none -v "$DIR:$DIR" -v "$PWD:$PWD:ro" -w "$PWD" node:24 \
//     node examples/inside.mjs "$DIR/rpc.sock" node your-agent.mjs      (RPC URL: http://127.0.0.1:8545)
import net from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

const [socket, command, ...args] = process.argv.slice(2);
if (!command) { console.error('usage: inside.mjs <socket> <command> [args...]'); process.exit(2); }
const forward = net.createServer((client) => {
  const out = net.connect(socket);
  const end = () => { client.destroy(); out.destroy(); };
  client.on('error', end); out.on('error', end);
  client.pipe(out).pipe(client);
});
forward.listen(Number(process.env.MIXLATCH_PORT ?? 8545), '127.0.0.1');
await once(forward, 'listening');
const child = spawn(command, args, { stdio: 'inherit' });
child.on('error', (e) => { console.error(e.message); process.exit(127); });
child.on('exit', (code) => process.exit(code ?? 1));
