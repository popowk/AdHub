// Optional BaoTa PM2 configuration. Use the Node 26 installation selected
// for this project, and never watch SQLite, uploaded media or update files.
module.exports = {
  apps: [{
    name: 'AdHub',
    cwd: __dirname,
    script: './app.js',
    interpreter: process.execPath,
    exec_mode: 'fork',
    instances: 1,
    watch: false,
    autorestart: true,
    wait_ready: true,
    listen_timeout: 30000,
    kill_timeout: 15000,
    restart_delay: 2000
  }]
};
