const { spawn } = require('child_process');
const path = require('path');

const procs = [
  {
    name: 'backend',
    cmd: process.execPath,
    args: ['server.js'],
    cwd: path.join(__dirname, 'backend')
  },
  {
    name: 'frontend',
    cmd: process.execPath,
    args: [path.join('node_modules', '@angular', 'cli', 'bin', 'ng.js'), 'serve', '--port', '4300'],
    cwd: path.join(__dirname, 'frontend')
  }
];

const children = procs.map(({ name, cmd, args, cwd }) => {
  const child = spawn(cmd, args, { cwd, stdio: ['inherit', 'pipe', 'pipe'] });
  const prefix = (stream, out) => {
    stream.on('data', (chunk) => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        if (line) out.write(`[${name}] ${line}\n`);
      }
    });
  };
  prefix(child.stdout, process.stdout);
  prefix(child.stderr, process.stderr);
  child.on('exit', (code) => console.log(`[${name}] exited with code ${code}`));
  return child;
});

const shutdown = () => {
  for (const c of children) c.kill();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
