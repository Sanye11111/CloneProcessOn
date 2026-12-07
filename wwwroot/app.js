import { decodeXml, editorOrigin, preview } from './editor.js';

const $ = selector => document.querySelector(selector);
const main = $('#main');
const modal = $('#modal');
const time = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
let session;
let selected = 'diagrams';
let cleanupEditor;
let navigation;
let toastTimer;

function node(tag, options = {}, ...children) {
    const item = Object.assign(document.createElement(tag), options);
    item.append(...children);
    return item;
}

function button(text, action, className = '') {
    const item = node('button', { type: 'button', textContent: text, className });
    item.addEventListener('click', async () => {
        try { await action(); } catch (error) { notify(error.message); }
    });
    return item;
}

function notify(message) {
    const toast = $('#toast');
    toast.textContent = message;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, 4200);
}

async function request(path, options = {}) {
    const { method = 'GET', json, body, signal } = options;
    const headers = {};
    if (method !== 'GET') headers['X-CSRF-Token'] = session.csrf;
    if (json !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(`/api${path}`, {
        method, headers, body: json === undefined ? body : JSON.stringify(json), signal, cache: 'no-store'
    });
    if (!response.ok) {
        const info = await response.json().catch(() => ({}));
        const message = info.message ?? ({ 401: '登录已失效，请刷新页面。', 403: '当前账号没有此操作权限。' }[response.status]
            ?? '操作未完成，请稍后重试。');
        throw Object.assign(new Error(message), { status: response.status, info });
    }
    return response;
}

async function data(path, options) { return (await request(path, options)).json(); }
const stamp = value => value ? time.format(new Date(value)) : '—';
const formatSize = value => value < 1024 ? `${value} B` : `${(value / 1024).toFixed(1)} KB`;
const titleInput = value => node('input', { name: 'title', required: true, maxLength: 100, value });

function openDialog(title, ...children) {
    modal.replaceChildren(node('h2', { textContent: title }), ...children);
    if (!modal.open) modal.showModal();
}

function formDialog(title, fields, submitText, submit) {
    const error = node('p', { className: 'error', role: 'alert' });
    const confirm = node('button', { className: 'primary', type: 'submit', textContent: submitText });
    const form = node('form', {}, ...fields, error, node('div', { className: 'row buttons' },
        button('取消', () => modal.close()), confirm));
    form.addEventListener('submit', async event => {
        event.preventDefault();
        confirm.disabled = true;
        error.textContent = '';
        try { await submit(new FormData(form)); }
        catch (failure) { error.textContent = failure.message; }
        finally { confirm.disabled = false; }
    });
    openDialog(title, form);
}

function table(headers, rows, empty) {
    if (!rows.length) return node('p', { className: 'empty', textContent: empty });
    const row = (tag, values) => node('tr', {}, ...values.map(value => node(tag, {}, value)));
    return node('div', { className: 'table-wrap' }, node('table', {},
        node('thead', {}, row('th', headers)), node('tbody', {}, ...rows.map(values => row('td', values)))));
}

function heading(title, ...actions) {
    return node('header', { className: 'page-head' }, node('h1', { textContent: title }), node('div', { className: 'row' }, ...actions));
}

function page(kind) {
    navigation?.abort();
    cleanupEditor?.();
    cleanupEditor = undefined;
    navigation = new AbortController();
    selected = kind;
    for (const control of $('#navigation').children) {
        if (control.dataset.page === kind) control.setAttribute('aria-current', 'page');
        else control.removeAttribute('aria-current');
    }
    return navigation.signal;
}

function picker(label, options) {
    const control = node('select', {}, ...options.map(([value, name]) => node('option', { value, textContent: name })));
    control.setAttribute('aria-label', label);
    return control;
}

function renderList(kind) {
    const signal = page(kind);
    const metadata = kind === 'metadata';
    const trash = kind === 'trash';
    const query = node('input', { type: 'search', placeholder: '按标题搜索', maxLength: 100 });
    query.setAttribute('aria-label', '按标题搜索');
    const order = picker('排序', [['updated', '最近更新'], ['title', '按标题']]);
    const toolbar = node('form', { className: 'row toolbar' }, query,
        node('button', { type: 'submit', textContent: '搜索' }), ...(metadata ? [] : [order]));
    const content = node('div', {}, node('p', { className: 'empty', textContent: '正在加载…' }));
    const actions = [];
    if (!metadata && !trash) {
        if (session.role === 'User') actions.push(button('导入 .drawio', importDiagram));
        actions.push(button('新建流程图', createDiagram, 'primary'));
    }
    main.replaceChildren(heading(metadata ? '全站图文档' : trash ? '回收站' : '我的图', ...actions),
        node('section', { className: 'panel' }, toolbar, content));
    let revision = 0;

    async function load(current = 1) {
        const requestNumber = ++revision;
        try {
            const params = new URLSearchParams({ q: query.value.trim(), page: current, sort: order.value, trash });
            const result = await data(`${metadata ? '/admin/metadata' : '/diagrams'}?${params}`, { signal });
            if (requestNumber !== revision || signal.aborted) return;
            const rows = result.items.map(item => {
                if (metadata) return [item.title, item.creator, formatSize(item.size), stamp(item.createdAt), stamp(item.updatedAt)];
                const rowActions = [];
                if (trash && session.role === 'User') rowActions.push(button('还原', async () => {
                    await request(`/diagrams/${item.id}/restore`, { method: 'POST' });
                    notify('流程图已还原。');
                    await load(result.page);
                }));
                if (!trash) {
                    rowActions.push(button('打开', () => openEditor(item.id)));
                    if (session.role === 'User') rowActions.push(button('重命名', () => renameDiagram(item, () => load(result.page))));
                    rowActions.push(button('移入回收站', async () => {
                        if (!confirm(`将“${item.title}”移入回收站？`)) return;
                        await request(`/diagrams/${item.id}`, { method: 'DELETE' });
                        notify('已移入回收站。');
                        await load(result.page);
                    }, 'danger'));
                }
                return [item.title, stamp(trash ? item.deletedAt : item.updatedAt), `v${item.version}`,
                    node('div', { className: 'actions' }, ...rowActions)];
            });
            const prev = button('上一页', () => load(result.page - 1));
            const next = button('下一页', () => load(result.page + 1));
            const pages = Math.max(1, Math.ceil(result.total / 20));
            prev.disabled = result.page <= 1;
            next.disabled = result.page >= pages;
            const empty = query.value ? '找不到匹配的流程图。' : trash ? '回收站为空。' : metadata ? '暂无图文档。' : '暂无流程图，点击“新建流程图”开始。';
            content.replaceChildren(table(metadata ? ['标题', '创建者', '大小', '创建时间', '更新时间']
                : ['标题', trash ? '删除时间' : '更新时间', '版本', '操作'], rows, empty),
            node('div', { className: 'row pagination' }, node('span', { className: 'muted', textContent: `共 ${result.total} 条 · 第 ${result.page} / ${pages} 页` }),
                node('div', { className: 'row' }, prev, next)));
        } catch (error) {
            if (!signal.aborted && requestNumber === revision) content.replaceChildren(node('p', { className: 'empty error', textContent: error.message }));
        }
    }
    toolbar.addEventListener('submit', event => { event.preventDefault(); void load(); });
    order.addEventListener('change', () => void load());
    void load();
}

function createDiagram() {
    formDialog('新建流程图', [node('label', {}, '流程图标题', titleInput(''))], '创建并编辑', async form => {
        const item = await data('/diagrams', { method: 'POST', json: { title: form.get('title') } });
        modal.close();
        await openEditor(item.id);
    });
}

function importDiagram() {
    const field = node('input', { name: 'file', type: 'file', accept: '.drawio', required: true });
    formDialog('导入流程图', [node('label', {}, '选择 .drawio 文件（最大 5 MB）', field)], '导入并编辑', async form => {
        const item = await data('/diagrams/import', { method: 'POST', body: form });
        modal.close();
        await openEditor(item.id);
    });
}

function renameDiagram(item, refresh) {
    formDialog('重命名', [node('label', {}, '流程图标题', titleInput(item.title))], '保存标题', async form => {
        await request(`/diagrams/${item.id}/title`, { method: 'PUT', json: { title: form.get('title') } });
        modal.close();
        await refresh();
    });
}

async function accountsPage() {
    const signal = page('accounts');
    const create = button('新增用户', () => {
        const name = node('input', { name: 'name', required: true, maxLength: 40 });
        const password = node('input', { name: 'password', required: true, type: 'password', minLength: 10, maxLength: 128, autocomplete: 'new-password' });
        formDialog('新增用户', [node('label', {}, '用户名', name), node('label', {}, '初始密码（至少 10 字符）', password)], '创建账号', async form => {
            await request('/admin/users', { method: 'POST', json: Object.fromEntries(form) });
            modal.close();
            await accountsPage();
        });
    }, 'primary');
    const panel = node('div', { className: 'panel' }, node('p', { className: 'empty', textContent: '正在加载…' }));
    main.replaceChildren(heading('用户管理', create), panel);
    try {
        const users = await data('/admin/users', { signal });
        if (!signal.aborted) panel.replaceChildren(table(['用户名', '角色'], users.map(u => [u.name, u.role === 'Admin' ? '系统管理员' : '注册用户']), '暂无用户。'));
    } catch (error) {
        if (!signal.aborted) panel.replaceChildren(node('p', { className: 'empty error', textContent: error.message }));
    }
}

async function openEditor(id) {
    const signal = page('diagrams');
    const path = `/diagrams/${id}`;
    main.replaceChildren(node('p', { className: 'empty', textContent: '正在加载流程图…' }));
    try {
        const item = await data(path, { signal });
        let version = item.version;
        const ordinaryUser = session.role === 'User';
        const content = number => request(`${path}/content${number ? `?number=${number}` : ''}`, { signal });
        let xml = decodeXml(await (await content(ordinaryUser ? version : null)).arrayBuffer());
        if (signal.aborted) return;
        let busy = false;
        let ready = false;
        let modified = false;
        const status = node('span', { className: 'muted', textContent: '编辑器正在启动…', role: 'status' });
        const frame = node('iframe', { title: 'draw.io 流程图编辑器' });
        frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
        const send = message => frame.contentWindow.postMessage(JSON.stringify(message), editorOrigin);
        const saveButton = button('保存', () => send({ action: 'invokeAction', actionName: 'save' }), 'primary');
        saveButton.disabled = true;
        const exportButton = format => button(`导出 ${format.toUpperCase()}`, () => {
            if (!ready) return notify('请等待编辑器加载完成。');
            send({ action: 'export', format, spin: '正在导出…' });
        });
        const reload = async () => {
            const latest = await data(path, { signal });
            version = latest.version;
            xml = decodeXml(await (await content(ordinaryUser ? version : null)).arrayBuffer());
            send({ action: 'load', xml, title: item.title, autosave: 1 });
            modified = false;
            status.textContent = `已加载 v${version}`;
        };

        async function save(pending, expected = version) {
            if (busy) return;
            busy = true;
            saveButton.disabled = true;
            status.textContent = '正在保存…';
            try {
                const result = await data(`${path}/content?version=${expected}`, { method: 'PUT', body: new TextEncoder().encode(pending) });
                version = result.version;
                modified = false;
                status.textContent = `已保存 v${version}`;
                send({ action: 'status', message: '', modified: false });
                notify('流程图已保存。');
            } catch (error) {
                modified = true;
                status.textContent = '暂未保存';
                if (error.status !== 409) { notify(error.message); return; }
                openDialog('发现新的版本', node('p', { textContent: `当前已保存至 v${error.info.version}。可以放弃本次修改并重新加载，也可以使用当前画布覆盖。` }),
                    node('div', { className: 'row buttons' }, button('继续编辑', () => modal.close()),
                        button('放弃并重新加载', async () => { await reload(); modal.close(); }),
                        button('确认覆盖', async () => { modal.close(); await save(pending, error.info.version); }, 'primary')));
            } finally { busy = false; saveButton.disabled = false; }
        }

        function receive(event) {
            if (event.origin !== editorOrigin || event.source !== frame.contentWindow) return;
            let message;
            try { message = JSON.parse(event.data); } catch { return; }
            if (!message) return;
            if (message.event === 'configure') {
                send({ action: 'configure', config: { defaultFonts: ['Arial', 'Microsoft YaHei', 'Georgia'],
                    hideMenuItems: ['new', 'open', 'saveAs', 'publish', 'plugins', 'help', 'about', 'support', 'embed', 'configuration'] } });
            } else if (message.event === 'init') {
                ready = true;
                saveButton.disabled = false;
                status.textContent = `已加载 v${version}`;
                send({ action: 'load', xml, title: item.title, autosave: 1 });
            } else if (message.event === 'autosave') {
                modified = true;
                if (!busy) status.textContent = '有未保存的修改';
            } else if (message.event === 'save' && typeof message.xml === 'string') {
                void save(message.xml);
            } else if (message.event === 'export') {
                send({ action: 'spinner', show: false });
                const format = message.format ?? message.message?.format;
                const url = message.data;
                if (!['png', 'svg'].includes(format) || !url?.startsWith(`data:image/${format === 'svg' ? 'svg+xml' : 'png'}`)) {
                    notify('当前画布无法导出此格式。');
                    return;
                }
                const link = node('a', { href: url, download: `${item.title}.${format}` });
                document.body.append(link);
                link.click();
                link.remove();
            }
        }
        window.addEventListener('message', receive);
        cleanupEditor = () => window.removeEventListener('message', receive);
        frame.src = `${editorOrigin}/index.html?embed=1&proto=json&configure=1&lang=zh&offline=1&stealth=1&noFileMenu=1&noExitBtn=1&noSaveBtn=1&ui=min&dark=0`;
        const goBack = button('返回列表', () => {
            if (!modified || confirm('未保存的修改将丢失。返回列表？')) renderList('diagrams');
        });
        const actions = [goBack, status];
        if (ordinaryUser) actions.push(button('版本', () => showHistory(path, () => version, modified && !busy, reload)),
            button('分享', () => showShare(path)), node('a', { className: 'button', href: `${path.replace(/^/, '/api')}/content?download=true`, textContent: '下载 .drawio' }),
            exportButton('png'), exportButton('svg'));
        actions.push(saveButton);
        const header = heading(item.title, ...actions);
        header.classList.add('editor-top');
        main.replaceChildren(header, node('div', { className: 'panel editor-frame' }, frame));
    } catch (error) {
        if (!signal.aborted) main.replaceChildren(heading('无法打开流程图', button('返回列表', () => renderList('diagrams'))),
            node('p', { className: 'error', textContent: error.message }));
    }
}

async function showHistory(path, version, dirty, reload) {
    const history = await data(`${path}/versions`);
    const rows = history.map(item => node('div', { className: 'row' }, `v${item.number} · ${stamp(item.createdAt)}`,
        node('div', { className: 'row' }, button('预览', async () => {
            const response = await request(`${path}/content?number=${item.number}`);
            const stage = node('div', { className: 'editor-frame' });
            preview(stage, decodeXml(await response.arrayBuffer()));
            openDialog(`预览 v${item.number}`, stage, button('返回版本列表', () => showHistory(path, version, dirty, reload)));
        }), button('回滚', async () => {
            if (!confirm(`以 v${item.number} 的内容创建新版本？${dirty ? '当前画布上未保存的修改将丢失。' : ''}`)) return;
            try {
                await data(`${path}/versions/${item.number}/rollback`, { method: 'POST', json: { version: version() } });
                await reload();
                modal.close();
                notify('回滚完成，已生成新版本。');
            } catch (error) {
                if (error.status === 409) throw new Error('已有更新，请重新打开流程图后再回滚。');
                throw error;
            }
        }, 'danger'))));
    openDialog('版本历史', node('div', { className: 'history' }, ...rows),
        node('div', { className: 'row buttons' }, button('关闭', () => modal.close())));
}

async function showShare(path, newLink) {
    const status = await data(`${path}/share`);
    const expires = picker('有效期', [['24', '24 小时'], ['1', '1 小时'], ['168', '7 天'], ['', '长期有效']]);
    const actions = [expires, button(status.status === 'active' ? '更换链接' : '生成链接', async () => {
        if (status.status === 'active' && !confirm('更换后，原链接将立即失效。继续？')) return;
        const result = await data(`${path}/share`, { method: 'POST', json: { hours: expires.value ? Number(expires.value) : null } });
        await showShare(path, new URL(result.path, location.origin).href);
    }, 'primary')];
    if (status.status === 'active') actions.push(button('撤销', async () => {
        if (!confirm('撤销后，访客无法再打开此链接。继续？')) return;
        await request(`${path}/share`, { method: 'DELETE' });
        await showShare(path);
    }, 'danger'));
    const labels = { none: '未生成', active: '有效', revoked: '已撤销', expired: '已过期' };
    const details = [node('p', { textContent: `状态 ${labels[status.status]} · 访问 ${status.visits ?? 0} 次${status.expiresAt ? ` · ${stamp(status.expiresAt)} 到期` : ''}` })];
    if (newLink) {
        const field = node('input', { value: newLink, readOnly: true });
        details.push(node('label', {}, '复制此链接，在未登录的窗口中打开', field), button('复制链接', async () => {
            await navigator.clipboard.writeText(newLink);
            notify('链接已复制。');
        }));
    } else if (status.status === 'active') details.push(node('p', { className: 'muted', textContent: '完整地址仅在生成时显示。如需新的地址，请更换链接。' }));
    openDialog('只读分享', ...details, node('div', { className: 'row buttons' }, ...actions, button('关闭', () => modal.close())));
}

async function start() {
    session = await data('/session');
    $('#startup').hidden = true;
    $('#shell').hidden = !session.user;
    $('#login').hidden = Boolean(session.user);
    if (!session.user) return;
    $('#account').textContent = session.user;
    const links = [['diagrams', '我的图', () => renderList('diagrams')], ['trash', '回收站', () => renderList('trash')]];
    if (session.role === 'Admin') links.push(['metadata', '全站图文档', () => renderList('metadata')], ['accounts', '用户管理', accountsPage]);
    $('#navigation').replaceChildren(...links.map(([kind, label, action]) => {
        const control = button(label, action);
        control.dataset.page = kind;
        return control;
    }));
    renderList(selected);
}

$('#login-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = event.submitter ?? form.querySelector('button[type=submit]');
    submit.disabled = true;
    const message = $('#login-message');
    message.textContent = '';
    try {
        await request('/login', { method: 'POST', json: Object.fromEntries(new FormData(form)) });
        form.reset();
        await start();
    } catch (error) { message.textContent = error.message; }
    finally { submit.disabled = false; }
});
$('#logout').addEventListener('click', async () => {
    try {
        await request('/logout', { method: 'POST' });
        page('diagrams');
        await start();
    } catch (error) { notify(error.message); }
});
start().catch(() => { $('#startup').textContent = '暂时无法打开工作台，请刷新后再试。'; });
