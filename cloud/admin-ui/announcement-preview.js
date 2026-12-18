const base = document.createElement('style');
base.textContent = `:root{color-scheme:dark}body{margin:0;color:#e0e8dd;background:#141b17;font:14px/1.9 system-ui,"Microsoft YaHei",sans-serif;overflow-wrap:anywhere}#client-announcement-content{padding:16px 18px}p{margin:0 0 12px}h1,h2,h3,h4,h5,h6{line-height:1.5;margin:16px 0 10px}h1{font-size:24px}h2{font-size:21px}h3{font-size:18px}pre{white-space:pre-wrap;overflow-wrap:anywhere;padding:12px;background:#090e0b;border-radius:7px}code{font-family:ui-monospace,Consolas,monospace}blockquote{border-left:3px solid #657a28;margin:12px 0;padding:0 14px;color:#b8c5b2}table{border-collapse:collapse;width:100%}th,td{border:1px solid #35422e;padding:7px 10px;text-align:left}a{color:#dfff00}ul,ol{padding-left:24px}`;
document.head.append(base);
const custom = document.createElement('style'); document.head.append(custom);
window.addEventListener('message', event => {
  if (event.source !== parent || event.data?.type !== 'announcement-preview') return;
  document.querySelector('#client-announcement-content').innerHTML = String(event.data.body || '');
  custom.textContent = String(event.data.css || '');
});
