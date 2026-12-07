import { decodeXml, preview } from './editor.js';

const title = document.querySelector('#title');
const status = document.querySelector('#status');
const canvas = document.querySelector('#canvas');
const token = location.pathname.split('/')[2];

try {
    const response = await fetch(`/api/public/${encodeURIComponent(token ?? '')}`, { cache: 'no-store' });
    if (!response.ok) throw new Error(response.status === 403 ? '请在未登录的浏览器窗口中查看分享。' : '此分享链接无效或已失效。');
    const data = await response.json();
    title.textContent = data.title;
    title.hidden = false;
    status.hidden = true;
    const bytes = Uint8Array.from(atob(data.xml), c => c.charCodeAt(0));
    preview(canvas, decodeXml(bytes));
} catch (error) {
    status.textContent = error.message === 'Failed to fetch' ? '暂时无法访问分享，请刷新后再试。' : error.message;
}
