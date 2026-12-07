import { decodeXml, preview } from './editor.js';

const title = document.querySelector('#title');
const status = document.querySelector('#status');
const canvas = document.querySelector('#canvas');
const token = location.pathname.split('/')[2];
const endpoint = `/api/public/${encodeURIComponent(token ?? '')}`;
let timer;

function stopShowing(message) {
    clearInterval(timer);
    canvas.replaceChildren();
    title.hidden = true;
    status.hidden = false;
    status.textContent = message;
}

async function recheck() {
    try {
        const reply = await fetch(endpoint, { method: 'HEAD', cache: 'no-store' });
        if (reply.status === 404 || reply.status === 403) stopShowing('此分享链接无效或已失效。');
    } catch { stopShowing('暂时无法访问分享，请刷新后再试。'); }
}

try {
    const response = await fetch(endpoint, { cache: 'no-store' });
    if (!response.ok) throw new Error(response.status === 403 ? '请在未登录的浏览器窗口中查看分享。' : '此分享链接无效或已失效。');
    const data = await response.json();
    title.textContent = data.title;
    title.hidden = false;
    status.hidden = true;
    const bytes = Uint8Array.from(atob(data.xml), c => c.charCodeAt(0));
    preview(canvas, decodeXml(bytes));
    timer = setInterval(recheck, 2000);
    window.addEventListener('pageshow', event => { if (event.persisted) void recheck(); });
} catch (error) {
    status.textContent = error.message === 'Failed to fetch' ? '暂时无法访问分享，请刷新后再试。' : error.message;
}
