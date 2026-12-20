const { spawn } = require('node:child_process');
const path = require('node:path');

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const electronBin = require('electron');
const appRoot = path.resolve(__dirname, '..');
const extraArgs = process.argv.slice(2);

const child = spawn(electronBin, [appRoot, ...extraArgs], {
  env,
  stdio: 'inherit',
  windowsHide: false,
});

child.on('exit', (code) => {
  process.exit(code ?? 0);
});
