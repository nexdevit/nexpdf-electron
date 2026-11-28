// Run with: npx electron demo/main.js [file.pdf]
const { app } = require('electron');
const path = require('node:path');
const { openPdfWindow } = require('..');

app.whenReady().then(async () => {
  const file = process.argv.slice(2).find((a) => !a.startsWith('-') && !a.endsWith('main.js'));
  await openPdfWindow({
    file,
    license: process.env.NEXPDF_LICENSE || path.join(__dirname, '..', '..', '..', 'licensing', 'webviewer-trial.xml'),
    config: { globalConfig: { language: 'pt' }, collaboration: { enabled: false } },
  });
});
app.on('window-all-closed', () => app.quit());
