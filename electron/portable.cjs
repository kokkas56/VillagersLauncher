const fs = require('fs');
const path = require('path');
const base = path.dirname(process.execPath);
module.exports = process.platform === 'win32' && require('electron').app.isPackaged &&
  fs.existsSync(path.join(base, 'portable.flag')) ? path.join(base, 'Data') : null;
