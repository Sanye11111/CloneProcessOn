import { decodeXml, editorOrigin, preview } from './editor.js';

const $ = selector => document.querySelector(selector);
const main = $('#main');
const shell = $('#shell');
const modal = $('#modal');
const time = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
let session;
let selected = 'diagrams';
let cleanupEditor;
let confirmNavigation;
let navigation;
let toastTimer;
let fileView = 'list';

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

function icon(name) {
    const mark = node('span', { className: `icon icon-${name}` });
    mark.setAttribute('aria-hidden', 'true');
    return mark;
}

function menu(label, items, compact = false) {
    const summary = node('summary', { className: compact ? 'icon-button' : 'button' },
        compact ? icon('more') : label, ...(compact ? [] : [node('span', { className: 'caret' })]));
    if (compact) summary.setAttribute('aria-label', label);
    return node('details', { className: 'menu' }, summary, node('div', { className: 'menu-items' }, ...items));
}

document.addEventListener('click', event => {
    for (const opened of document.querySelectorAll('.menu[open]')) {
        if (!opened.contains(event.target) || event.target.closest('.menu-items :is(a, button)')) opened.open = false;
    }
});
document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const opened = document.activeElement?.closest('.menu[open]');
    if (opened) {
        opened.open = false;
        opened.querySelector('summary').focus();
    }
});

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
    let response;
    try {
        response = await fetch(`/api${path}`, {
            method, headers, body: json === undefined ? body : JSON.stringify(json), signal, cache: 'no-store'
        });
    } catch (error) {
        if (error.name === 'AbortError') throw error;
        throw new Error('暂时无法连接工作台，请稍后重试。');
    }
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
const has = permission => session.permissions.includes(permission);
const ordinary = () => session.role === 'User';

function openDialog(title, ...children) {
    modal.replaceChildren(node('h2', { textContent: title }), ...children);
    if (!modal.open) modal.showModal();
}

function formDialog(title, fields, submitText, submit) {
    const error = node('p', { className: 'error', role: 'alert' });
    const confirm = node('button', { className: 'primary', type: 'submit', textContent: submitText });
    const form = node('form', {}, ...fields, error, node('div', { className: 'row buttons' },
        button('取消', () => modal.close()), confirm));
    form.noValidate = true;
    const invalid = field => field.validity.valueMissing ? '请填写所有必填项。'
        : field.validity.tooShort ? `请至少输入 ${field.minLength} 个字符。` : '请检查输入内容。';
    form.addEventListener('input', event => {
        const field = event.target;
        error.textContent = field.validity && !field.validity.valid ? invalid(field) : '';
    });
    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (confirm.disabled) return;
        const invalidField = [...form.elements].find(field => field.willValidate && !field.validity.valid);
        if (invalidField) {
            error.textContent = invalid(invalidField);
            invalidField.focus();
            return;
        }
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
    confirmNavigation = undefined;
    shell.classList.remove('editing');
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

function pagination(result, load) {
    const prev = button('上一页', () => load(result.page - 1));
    const next = button('下一页', () => load(result.page + 1));
    const pages = Math.max(1, Math.ceil(result.total / 20));
    prev.disabled = result.page <= 1;
    next.disabled = result.page >= pages;
    return node('div', { className: 'row pagination' },
        node('span', { className: 'muted', textContent: `共 ${result.total} 条 · 第 ${result.page} / ${pages} 页` }),
        node('div', { className: 'row' }, prev, next));
}

function dateInput(label) {
    const input = node('input', { type: 'date' });
    input.setAttribute('aria-label', label);
    return input;
}

function dates(params, from, to) {
    if (from.value) params.set('from', new Date(from.value + 'T00:00:00').toISOString());
    if (to.value) {
        const end = new Date(to.value + 'T00:00:00');
        end.setDate(end.getDate() + 1);
        params.set('to', end.toISOString());
    }
}

function fileCard(item, heading, actions, trash) {
    const cover = node('span', { className: 'file-cover' },
        node('span', { className: 'flow-thumbnail' }, node('i'), node('i'), node('i')));
    cover.setAttribute('aria-hidden', 'true');
    if (!trash && heading instanceof HTMLButtonElement) heading.prepend(cover);
    return node('article', { className: 'file-card' },
        ...((trash || !(heading instanceof HTMLButtonElement)) ? [cover] : []),
        node('div', { className: 'file-card-info' }, heading,
            node('span', { className: 'muted', textContent: stamp(trash ? item.deletedAt : item.updatedAt) })),
        ...(actions ? [actions] : []));
}

function renderList(kind) {
    const signal = page(kind);
    const metadata = kind === 'metadata';
    const trash = kind === 'trash';
    const shared = kind === 'shared';
    const global = kind === 'search';
    const organizing = !metadata && !trash && !shared && ordinary();
    const query = node('input', { type: 'search', placeholder: '按标题搜索', maxLength: 100 });
    query.setAttribute('aria-label', '按标题搜索');
    const order = picker('排序', [['updated', '最近更新'], ['title', '按标题']]);
    const folderFilter = picker('所属文件夹', [['', '全部文件夹'], ['root', '根目录']]);
    const from = dateInput('创建起始日期');
    const to = dateInput('创建结束日期');
    const dateRange = node('div', { className: 'date-range' }, '创建日期', from, node('span', { textContent: '至' }), to);
    const dateFilter = node('details', { className: 'menu date-filter' },
        node('summary', { className: 'button' }, '创建日期', node('span', { className: 'caret' })),
        node('div', { className: 'menu-items' }, dateRange));
    const viewButtons = ['list', 'grid'].map((view, index) => {
        const label = index ? '卡片视图' : '列表视图';
        const toggle = button('', () => { fileView = view; paint(); }, 'icon-button');
        toggle.append(icon(view));
        toggle.title = label;
        toggle.setAttribute('aria-label', label);
        toggle.dataset.view = view;
        return toggle;
    });
    const viewSwitch = node('div', { className: 'view-switch' }, ...viewButtons);
    viewSwitch.setAttribute('aria-label', '文件视图');
    viewSwitch.setAttribute('role', 'group');
    const toolbar = node('form', { className: 'row toolbar' },
        node('div', { className: 'search-field' }, icon('search'), query),
        ...(organizing ? [folderFilter] : []),
        ...(!metadata && !trash ? [global ? dateRange : dateFilter] : []),
        node('button', { type: 'submit', textContent: '搜索' }),
        ...(metadata ? [] : [node('div', { className: 'row view-tools' }, order, viewSwitch)]));
    const content = node('div', {}, node('p', { className: 'empty', textContent: '正在加载…' }));
    const actions = [];
    if (!metadata && !trash && !shared && !global && has('diagram.create')) {
        if (ordinary()) {
            const importButton = button('导入 .drawio', importDiagram);
            importButton.prepend(icon('import'));
            actions.push(importButton);
        }
    }
    main.replaceChildren(heading(metadata ? '全站图文档' : trash ? '回收站' : shared ? '与我共享' : global ? '全局搜索' : '我的图', ...actions),
        node('section', { className: 'panel' }, toolbar, content));
    let revision = 0;
    let loaded;

    function paint() {
        for (const toggle of viewButtons) toggle.setAttribute('aria-pressed', String(toggle.dataset.view === fileView));
        if (!loaded || signal.aborted) return;
        const { result, filtered } = loaded;
        const grid = !metadata && fileView === 'grid';
        const entries = result.items.map(item => {
                if (metadata) return [item.title, item.creator, formatSize(item.size), stamp(item.createdAt), stamp(item.updatedAt)];
                const rowActions = [];
                if (trash && has('diagram.restore')) rowActions.push(button('还原', async () => {
                    await request(`/diagrams/${item.id}/restore`, { method: 'POST' });
                    notify('流程图已还原。');
                    await load(result.page);
                }));
                if (trash && has('diagram.restore') && has('diagram.delete_own')) {
                    rowActions.push(button('彻底删除', () => deletePermanently(item, () => load(result.page)), 'danger'));
                }
                if (!trash) {
                    if (item.owner && ordinary() && item.canEdit) rowActions.push(
                        button('重命名', () => renameDiagram(item, () => load(result.page))),
                        button('移动', () => moveDiagram(item, () => load(result.page))));
                    if (item.owner && has('diagram.delete_own')) rowActions.push(button('移入回收站', async () => {
                        if (!confirm(`将“${item.title}”移入回收站？`)) return;
                        await request(`/diagrams/${item.id}`, { method: 'DELETE' });
                        notify('已移入回收站。');
                        await load(result.page);
                    }, 'danger'));
                }
                const title = !trash && (!item.owner || item.canEdit)
                    ? button(item.title, () => openEditor(item.id, kind), 'file-name')
                    : node('span', { className: 'file-name', textContent: item.title });
                title.title = item.title;
                const context = rowActions.length ? menu(`${item.title}的更多操作`, rowActions, true) : null;
                if (grid) return fileCard(item, title, context, trash);
                title.prepend(icon('file'));
                return [title, ...(organizing ? [item.owner ? item.folderName ?? '根目录' : '与我共享'] : []),
                    stamp(trash ? item.deletedAt : item.updatedAt), `v${item.version}`, context ?? '—'];
        });
        const empty = filtered ? '找不到匹配的流程图。'
                : trash ? '回收站为空。' : metadata ? '暂无图文档。' : shared ? '暂无共享给你的流程图。'
                    : global ? '暂无可访问的流程图。'
                    : has('diagram.create') ? '暂无流程图，点击“新建流程图”开始。' : '暂无流程图。';
        const list = grid && entries.length ? node('div', { className: 'file-grid' }, ...entries)
            : table(metadata ? ['标题', '创建者', '大小', '创建时间', '更新时间']
                : ['标题', ...(organizing ? ['文件夹'] : []), trash ? '删除时间' : '更新时间', '版本', '操作'], entries, empty);
        list.classList.add('diagram-results');
        content.replaceChildren(list, pagination(result, load));
    }

    async function load(current = 1) {
        const requestNumber = ++revision;
        try {
            const params = new URLSearchParams({ q: query.value.trim(), page: current, sort: order.value, trash,
                scope: shared ? 'shared' : global ? 'all' : 'own' });
            if (folderFilter.value === 'root') params.set('root', 'true');
            else if (folderFilter.value) params.set('folder', folderFilter.value);
            dates(params, from, to);
            const result = await data(`${metadata ? '/admin/metadata' : '/diagrams'}?${params}`, { signal });
            if (requestNumber !== revision || signal.aborted) return;
            loaded = { result, filtered: Boolean(params.get('q') || params.has('from') || params.has('to') || params.has('root') || params.has('folder')) };
            paint();
        } catch (error) {
            if (!signal.aborted && requestNumber === revision) content.replaceChildren(node('p', { className: 'empty error', textContent: error.message }));
        }
    }
    toolbar.addEventListener('submit', event => { event.preventDefault(); void load(); });
    order.addEventListener('change', () => void load());
    folderFilter.addEventListener('change', () => void load());
    if (organizing) data('/folders', { signal }).then(folders => {
        folderFilter.append(...folders.map(f => node('option', { value: f.id, textContent: f.name })));
    }).catch(error => { if (!signal.aborted) notify(error.message); });
    paint();
    void load();
}

async function folderPicker(selectedId = '') {
    const folders = await data('/folders');
    const field = picker('归属文件夹', [['', '根目录'], ...folders.map(f => [f.id, f.name])]);
    field.name = 'folderId';
    field.value = selectedId;
    return node('label', {}, '归属文件夹', field);
}

async function createDiagram() {
    const fields = [node('label', {}, '流程图标题', titleInput(''))];
    if (ordinary()) fields.push(await folderPicker());
    formDialog('新建流程图', fields, '创建并编辑', async form => {
        const item = await data('/diagrams', { method: 'POST', json: { title: form.get('title'), folderId: form.get('folderId') || null } });
        modal.close();
        await openEditor(item.id);
    });
}

async function moveDiagram(item, refresh) {
    formDialog('移动流程图', [await folderPicker(item.folderId ?? '')], '移动', async form => {
        await request(`/diagrams/${item.id}/folder`, { method: 'PUT', json: { folderId: form.get('folderId') || null } });
        modal.close();
        await refresh();
    });
}

function deletePermanently(item, refresh) {
    openDialog('彻底删除流程图', node('p', { textContent: `“${item.title}”及其全部版本将永久删除，无法恢复。` }),
        node('div', { className: 'row buttons' }, button('取消', () => modal.close()), button('继续', () => {
            formDialog('确认永久删除', [node('label', {}, '输入流程图标题以确认', titleInput(''))], '彻底删除', async form => {
                if (form.get('title') !== item.title) throw new Error('输入的标题与流程图标题不一致。');
                await request(`/diagrams/${item.id}/permanent?confirmed=true`, { method: 'DELETE' });
                modal.close();
                await refresh();
                notify('流程图已彻底删除。');
            });
        }, 'danger')));
}

async function foldersPage() {
    const signal = page('folders');
    async function edit(folder) {
        const field = node('input', { name: 'name', required: true, maxLength: 100, value: folder?.name ?? '' });
        formDialog(folder ? '重命名文件夹' : '新建文件夹', [node('label', {}, '文件夹名称', field)], '保存', async form => {
            await request(folder ? `/folders/${folder.id}` : '/folders',
                { method: folder ? 'PUT' : 'POST', json: Object.fromEntries(form) });
            modal.close();
            await foldersPage();
        });
    }
    const panel = node('div', { className: 'panel' }, node('p', { className: 'empty', textContent: '正在加载…' }));
    main.replaceChildren(heading('文件夹', button('新建文件夹', () => edit(), 'primary')), panel);
    try {
        const items = await data('/folders', { signal });
        if (!signal.aborted) panel.replaceChildren(table(['名称', '操作'], items.map(f => [f.name,
            node('div', { className: 'actions' }, button('重命名', () => edit(f)), button('删除', async () => {
                if (!confirm(`删除“${f.name}”？其中的流程图将移到根目录。`)) return;
                await request(`/folders/${f.id}`, { method: 'DELETE' });
                await foldersPage();
            }, 'danger'))]), '暂无文件夹。'));
    } catch (error) {
        if (!signal.aborted) panel.replaceChildren(node('p', { className: 'empty error', textContent: error.message }));
    }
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

function searchPage(kind, title, action, fields, endpoint, query, headers, render, empty, dateRange) {
    const signal = page(kind);
    const panel = node('div', {}, node('p', { className: 'empty', textContent: '正在加载…' }));
    const toolbar = node('form', { className: 'row toolbar' }, ...fields,
        node('button', { type: 'submit', textContent: '搜索' }));
    main.replaceChildren(heading(title, ...(action ? [action] : [])), node('section', { className: 'panel' }, toolbar, panel));
    let revision = 0;
    async function load(current = 1) {
        const seq = ++revision;
        try {
            const params = new URLSearchParams({ page: current, ...query() });
            if (dateRange) dates(params, ...dateRange);
            const result = await data(`${endpoint}?${params}`, { signal });
            if (!signal.aborted && seq === revision) panel.replaceChildren(
                table(headers, result.items.map(item => render(item, () => load(result.page))), empty),
                pagination(result, load));
        } catch (error) {
            if (!signal.aborted && seq === revision) panel.replaceChildren(node('p', { className: 'empty error', textContent: error.message }));
        }
    }
    toolbar.addEventListener('submit', event => { event.preventDefault(); void load(); });
    void load();
}

function passwordInput(name = 'password', current = false) {
    return node('input', { name, required: true, type: 'password', minLength: current ? 1 : 10,
        maxLength: 128, autocomplete: current ? 'current-password' : 'new-password' });
}

function accountsPage() {
    const create = button('新增用户', () => {
        const name = node('input', { name: 'name', required: true, maxLength: 40 });
        formDialog('新增用户', [node('label', {}, '用户名', name),
            node('label', {}, '初始密码（至少 10 字符）', passwordInput())], '创建账号', async form => {
            await request('/admin/users', { method: 'POST', json: Object.fromEntries(form) });
            modal.close();
            await accountsPage();
        });
    }, 'primary');
    const q = node('input', { type: 'search', placeholder: '搜索用户名', maxLength: 40 });
    q.setAttribute('aria-label', '搜索用户名');
    searchPage('accounts', '用户管理', create, [q], '/admin/users', () => ({ q: q.value.trim() }),
        ['用户名', '角色', '状态', '操作'], (u, refresh) => {
            const controls = [];
            if (u.name !== session.user) controls.push(button('账号设置', () => {
                const role = picker('角色', [['User', '注册用户'], ['Admin', '系统管理员']]);
                role.name = 'role';
                role.value = u.role;
                const disabled = node('input', { type: 'checkbox', name: 'disabled', checked: u.disabled });
                formDialog(`账号设置 · ${u.name}`, [node('label', {}, '角色', role),
                    node('label', { className: 'row' }, disabled, '停用账号')], '保存', async form => {
                    await request(`/admin/users/${u.id}/state`, { method: 'PUT',
                        json: { role: form.get('role'), disabled: form.has('disabled') } });
                    modal.close();
                    await refresh();
                });
            }), button('重置密码', () => {
                formDialog(`重置密码 · ${u.name}`, [node('label', {}, '新密码（至少 10 字符）', passwordInput())],
                    '重置并退出原会话', async form => {
                        await request(`/admin/users/${u.id}/reset-password`, { method: 'POST', json: Object.fromEntries(form) });
                        modal.close();
                        notify('密码已重置。');
                    });
            }));
            return [u.name, u.role === 'Admin' ? '系统管理员' : '注册用户', u.disabled ? '已停用' : '启用',
                node('div', { className: 'actions' }, ...controls)];
        }, '没有匹配的用户。');
}

const roleLabels = { Guest: '访客', User: '注册用户', Admin: '系统管理员' };
const permissionLabels = {
    'diagram.view_shared': '通过链接浏览', 'diagram.create': '新建流程图', 'diagram.edit_own': '编辑自有图',
    'diagram.delete_own': '删除自有图', 'diagram.share': '管理分享与协作者', 'diagram.transfer': '转交所有权',
    'diagram.restore': '还原流程图', 'diagram.edit_shared': '编辑他人共享的图', 'admin.user_manage': '管理用户与角色',
    'admin.metadata_view': '查看全站图文档信息', 'admin.log_view': '查看操作日志'
};
const auditLabels = {
    'POST /api/login': '登录', 'POST /api/logout': '退出登录', 'POST /api/password': '修改密码',
    'POST /api/admin/users': '新增用户', 'PUT /api/admin/users/{id:guid}/state': '修改账号状态或角色',
    'POST /api/admin/users/{id:guid}/reset-password': '重置密码', 'PUT /api/admin/roles/{role}': '变更角色权限',
    'POST /api/folders': '新建文件夹', 'PUT /api/folders/{id:guid}': '重命名文件夹',
    'DELETE /api/folders/{id:guid}': '删除文件夹', 'POST /api/diagrams': '新建流程图',
    'POST /api/diagrams/import': '导入流程图', 'PUT /api/diagrams/{id:guid}/content': '保存流程图',
    'PUT /api/diagrams/{id:guid}/title': '重命名流程图', 'PUT /api/diagrams/{id:guid}/folder': '移动流程图',
    'POST /api/diagrams/{id:guid}/copy': '另存流程图副本', 'DELETE /api/diagrams/{id:guid}': '移入回收站',
    'POST /api/diagrams/{id:guid}/restore': '还原流程图', 'DELETE /api/diagrams/{id:guid}/permanent': '彻底删除流程图',
    'POST /api/diagrams/{id:guid}/versions/{number:long}/rollback': '回滚流程图版本',
    'POST /api/diagrams/{id:guid}/share': '生成分享链接', 'DELETE /api/diagrams/{id:guid}/share': '撤销分享链接',
    'PUT /api/diagrams/{id:guid}/collaborators': '设置协作者', 'DELETE /api/diagrams/{id:guid}/collaborators': '移除协作者',
    'POST /api/diagrams/{id:guid}/transfer': '转交所有权'
};

async function rolesPage() {
    const signal = page('roles');
    const panel = node('div', { className: 'panel' }, node('p', { className: 'empty', textContent: '正在加载…' }));
    main.replaceChildren(heading('角色与权限'), panel);
    try {
        const roles = await data('/admin/roles', { signal });
        if (signal.aborted) return;
        const matrix = Object.entries(permissionLabels).map(([code, label]) => [label, ...roles.map(role => {
            if (!role.allowed.includes(code)) return '—';
            const check = node('input', { type: 'checkbox', checked: role.enabled.includes(code),
                disabled: code === 'admin.user_manage' });
            check.setAttribute('aria-label', `${roleLabels[role.role]} ${label}`);
            check.dataset.role = role.role;
            check.value = code;
            return check;
        })]);
        const actions = roles.map(role => button(`保存${roleLabels[role.role]}权限`, async () => {
            const enabled = Array.from(panel.querySelectorAll('input:checked'))
                .filter(field => field.dataset.role === role.role).map(field => field.value);
            await request(`/admin/roles/${role.role}`, { method: 'PUT', json: { enabled } });
            session = await data('/session');
            fillNavigation();
            notify('权限已保存。');
        }, 'primary'));
        panel.replaceChildren(table(['权限', ...roles.map(r => roleLabels[r.role])], matrix, '暂无角色。'),
            node('div', { className: 'row pagination' }, ...actions));
    } catch (error) {
        if (!signal.aborted) panel.replaceChildren(node('p', { className: 'empty error', textContent: error.message }));
    }
}

function logsPage() {
    const actor = node('input', { type: 'search', placeholder: '操作人' });
    const target = node('input', { type: 'search', placeholder: '对象' });
    actor.setAttribute('aria-label', '操作人');
    target.setAttribute('aria-label', '对象');
    const from = dateInput('起始日期');
    const to = dateInput('结束日期');
    searchPage('logs', '操作日志', null, [actor, target, from, to], '/admin/logs',
        () => ({ actor: actor.value.trim(), target: target.value.trim() }), ['操作人', '操作', '对象', '时间', '结果'],
        row => [row.actor, auditLabels[row.action] ?? (row.action === '登录' ? row.action : '更新记录'),
            row.target.startsWith('/') ? '—' : row.target, stamp(row.occurredAt), row.status < 300 ? '成功' : '失败'],
        '暂无匹配的操作记录。', [from, to]);
}

async function openEditor(id, back = 'diagrams') {
    const signal = page(back);
    shell.classList.add('editing');
    const path = `/diagrams/${id}`;
    main.replaceChildren(node('p', { className: 'empty', textContent: '正在加载流程图…' }));
    try {
        const item = await data(path, { signal });
        let version = item.version;
        const ordinaryUser = ordinary();
        const content = async () => {
            const response = await request(`${path}/content`, { signal });
            version = Number(response.headers.get('X-Diagram-Version'));
            const text = decodeXml(await response.arrayBuffer());
            if (new DOMParser().parseFromString(text, 'application/xml').querySelector('parsererror'))
                throw new Error('图文件已保存，但其内容无法打开。请检查原始文件。');
            return text;
        };
        let xml = await content();
        if (signal.aborted) return;
        if (!item.canEdit) {
            const stage = node('div', { className: 'panel editor-frame' });
            main.replaceChildren(editorHeading(item.title, button('返回列表', () => renderList(back), 'back-button'),
                node('span', { className: 'readonly', textContent: '只读' })), stage);
            preview(stage, xml);
            return;
        }
        let busy = false;
        let ready = false;
        let modified = false;
        let revision = 0;
        confirmNavigation = () => !modified || confirm('未保存的修改将丢失。确定离开？');
        const beforeUnload = event => {
            if (modified) { event.preventDefault(); event.returnValue = ''; }
        };
        window.addEventListener('beforeunload', beforeUnload);
        const status = node('span', { className: 'muted', textContent: '编辑器正在启动…', role: 'status' });
        const frame = node('iframe', { title: 'draw.io 流程图编辑器' });
        frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
        const send = message => frame.contentWindow.postMessage(JSON.stringify(message), editorOrigin);
        const canShare = ordinaryUser && item.owner && has('diagram.share');
        const saveButton = button('保存', () => send({ action: 'invokeAction', actionName: 'save' }), canShare ? '' : 'primary');
        saveButton.disabled = true;
        let loadTimer;
        function loadCanvas() {
            ready = false;
            saveButton.disabled = true;
            status.textContent = '正在加载画布…';
            clearTimeout(loadTimer);
            loadTimer = setTimeout(() => { status.textContent = '画布加载失败，请返回列表后重试。'; }, 15000);
            send({ action: 'load', xml, title: item.title, autosave: 1 });
        }
        const exportButton = format => button(`导出 ${format.toUpperCase()}`, () => {
            if (!ready) return notify('请等待编辑器加载完成。');
            send({ action: 'export', format, spin: '正在导出…' });
        });
        const reload = async () => {
            xml = await content();
            loadCanvas();
            modified = false;
        };

        async function save(pending, expected = version, pendingRevision = revision) {
            if (busy) return;
            busy = true;
            saveButton.disabled = true;
            status.textContent = '正在保存…';
            try {
                const result = await data(`${path}/content?version=${expected}`, { method: 'PUT', body: new TextEncoder().encode(pending) });
                version = result.version;
                modified = pendingRevision !== revision;
                status.textContent = modified ? `已保存 v${version}，仍有修改` : `已保存 v${version}`;
                send({ action: 'status', message: '', modified });
                notify('流程图已保存。');
            } catch (error) {
                modified = true;
                status.textContent = '暂未保存';
                if (error.status !== 409) { notify(error.message); return; }
                openDialog('发现新的版本', node('p', { textContent: `当前已保存至 v${error.info.version}。可以放弃本次修改并重新加载，也可以使用当前画布覆盖。` }),
                    node('div', { className: 'row buttons' }, button('继续编辑', () => modal.close()),
                        button('放弃并重新加载', async () => { await reload(); modal.close(); }),
                        button('确认覆盖', async () => { modal.close(); await save(pending, error.info.version, pendingRevision); }, 'primary')));
            } finally { busy = false; saveButton.disabled = false; }
        }

        function receive(event) {
            if (event.origin !== editorOrigin || event.source !== frame.contentWindow) return;
            let message;
            try { message = JSON.parse(event.data); } catch { return; }
            if (!message) return;
            if (message.event === 'configure') {
                send({ action: 'configure', config: { sidebarWidth: 216, defaultFonts: ['Arial', 'Microsoft YaHei', 'Georgia'],
                    hideMenus: ['file', 'extras', 'help'],
                    hideMenuItems: ['file', 'new', 'open', 'openRecent', 'saveAs', 'saveAndExit', 'publish', 'plugins', 'help',
                        'about', 'support', 'embed', 'configuration', 'extras', 'export', 'simpleExport', 'share',
                        'newLibrary', 'openLibraryFrom', 'comments', 'generate', 'fromText', 'plantUml', 'formatSql',
                        'csv', 'mermaid', 'insertTemplate', 'insertLink', 'editLink', 'openLink', 'insertImage'] } });
            } else if (message.event === 'init') {
                loadCanvas();
            } else if (message.event === 'load') {
                clearTimeout(loadTimer);
                ready = !message.error;
                saveButton.disabled = !ready;
                status.textContent = ready ? `已加载 v${version}` : '画布加载失败，请检查原始图文件。';
            } else if (message.event === 'autosave') {
                revision++;
                modified = true;
                if (!busy) status.textContent = '有未保存的修改';
            } else if (ready && message.event === 'save' && typeof message.xml === 'string') {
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
        cleanupEditor = () => {
            clearTimeout(loadTimer);
            window.removeEventListener('message', receive);
            window.removeEventListener('beforeunload', beforeUnload);
        };
        frame.src = `${editorOrigin}/index.html?embed=1&proto=json&configure=1&lang=zh&offline=1&stealth=1&noFileMenu=1&noExitBtn=1&noSaveBtn=1&saveAndExit=0&ui=kennedy&dark=0`;
        loadTimer = setTimeout(() => { status.textContent = '编辑器启动超时，请返回列表后重试。'; }, 15000);
        const goBack = button('返回列表', () => {
            if (!modified || confirm('未保存的修改将丢失。返回列表？')) renderList(back);
        }, 'back-button');
        const actions = [];
        if (ordinaryUser) {
            actions.push(button('版本', () => showHistory(path, () => version, modified && !busy, reload)),
                menu('导出', [exportButton('png'), exportButton('svg'),
                    node('a', { href: `/api${path}/content?download=true`, textContent: '下载 .drawio' })]));
            const more = [];
            if (has('diagram.create')) more.push(button('另存副本', () => copyDiagram(path, item)));
            if (item.owner && has('diagram.transfer')) more.push(button('转交所有权', () => {
                if (!modified || confirm('转交前仍有未保存的修改。放弃本次修改并继续？')) transferDiagram(path);
            }));
            if (more.length) actions.push(menu('更多文档操作', more, true));
        }
        actions.push(saveButton);
        if (canShare) actions.push(button('分享', () => showShare(path), 'primary'));
        main.replaceChildren(editorHeading(item.title, goBack, status, ...actions),
            node('div', { className: 'panel editor-frame' }, frame));
    } catch (error) {
        if (!signal.aborted) main.replaceChildren(editorHeading('无法打开流程图', button('返回列表', () => renderList(back), 'back-button')),
            node('p', { className: 'error', textContent: error.message }));
    }
}

function editorHeading(title, back, status, ...actions) {
    back.prepend(icon('back'));
    const name = node('h1', { textContent: title, title });
    return node('header', { className: 'editor-top' },
        node('div', { className: 'editor-document' }, back, node('div', { className: 'editor-name' },
            name, ...(status ? [status] : []))),
        node('div', { className: 'row editor-actions' }, ...actions));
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

async function copyDiagram(path, item) {
    const suggested = `副本 - ${item.title}`.slice(0, 100);
    formDialog('另存副本', [node('label', {}, '副本标题', titleInput(suggested)), await folderPicker()],
        '复制已保存版本', async form => {
            const copy = await data(`${path}/copy`, { method: 'POST',
                json: { title: form.get('title'), folderId: form.get('folderId') || null } });
            modal.close();
            notify(`已存到我的图“${copy.title}”。`);
        });
}

function transferDiagram(path) {
    const name = node('input', { name: 'name', required: true, maxLength: 40 });
    formDialog('转交所有权', [node('p', { textContent: '转交后，你将成为编辑协作者。流程图将移到新所有者的根目录，旧分享链接会撤销。' }),
        node('label', {}, '新所有者用户名', name)], '确认转交', async form => {
        await request(`${path}/transfer`, { method: 'POST', json: { name: form.get('name') } });
        modal.close();
        await openEditor(path.split('/').at(-1), 'shared');
        notify('所有权已转交。');
    });
}

async function showCollaborators(path) {
    const endpoint = `${path}/collaborators`;
    const collaborators = await data(endpoint);
    const change = (current = '', editable = false) => {
        const name = node('input', { name: 'name', required: true, maxLength: 40, value: current, readOnly: Boolean(current) });
        const permission = picker('访问权限', [['view', '查看'], ['edit', '编辑']]);
        permission.name = 'permission';
        permission.value = editable ? 'edit' : 'view';
        formDialog(current ? '调整协作者权限' : '添加协作者',
            [node('label', {}, '用户名', name), node('label', {}, '访问权限', permission)], '保存', async form => {
                await request(endpoint, { method: 'PUT', json: { name: form.get('name'), canEdit: form.get('permission') === 'edit' } });
                await showCollaborators(path);
            });
    };
    const rows = collaborators.map(c => [c.name, c.canEdit ? '编辑' : '查看', node('div', { className: 'actions' },
        button('改权限', () => change(c.name, c.canEdit)), button('移除', async () => {
            if (!confirm(`移除协作者“${c.name}”？`)) return;
            await request(`${endpoint}?name=${encodeURIComponent(c.name)}`, { method: 'DELETE' });
            await showCollaborators(path);
        }, 'danger'))]);
    openDialog('协作者', table(['用户名', '权限', '操作'], rows, '暂无协作者。'),
        node('div', { className: 'row buttons' }, button('返回分享', () => showShare(path)), button('添加协作者', () => change(), 'primary')));
}

async function showShare(path, newLink) {
    const status = await data(`${path}/share`);
    const expires = picker('有效期', [['24', '24 小时'], ['1', '1 小时'], ['168', '7 天'], ['', '长期有效'], ['custom', '指定到期时间']]);
    const until = node('input', { type: 'datetime-local' });
    const dateField = node('label', { hidden: true }, '到期时间', until);
    expires.addEventListener('change', () => { dateField.hidden = expires.value !== 'custom'; });
    const actions = [expires, button(status.status === 'active' ? '更换链接' : '生成链接', async () => {
        const custom = expires.value === 'custom';
        const end = custom ? new Date(until.value) : null;
        if (custom && !(end.getTime() > Date.now())) throw new Error('请选择一个晚于现在的到期时间。');
        if (status.status === 'active' && !confirm('更换后，原链接将立即失效。继续？')) return;
        const result = await data(`${path}/share`, { method: 'POST', json: {
            hours: custom || !expires.value ? null : Number(expires.value), expiresAt: end?.toISOString() ?? null
        } });
        await showShare(path, new URL(result.path, location.origin).href);
    }, 'primary')];
    if (status.status === 'active') actions.push(button('撤销', async () => {
        if (!confirm('撤销后，访客无法再打开此链接。继续？')) return;
        await request(`${path}/share`, { method: 'DELETE' });
        await showShare(path);
    }, 'danger'));
    const labels = { none: '未生成', active: '有效', revoked: '已撤销', expired: '已过期' };
    const details = [node('p', { textContent: `状态 ${labels[status.status]} · 访问 ${status.visits ?? 0} 次${status.expiresAt ? ` · ${stamp(status.expiresAt)} 到期` : ''}` }), dateField];
    if (newLink) {
        const field = node('input', { value: newLink, readOnly: true });
        details.push(node('label', {}, '复制此链接，在未登录的窗口中打开', field), button('复制链接', async () => {
            field.focus();
            field.select();
            try {
                if (navigator.clipboard) await navigator.clipboard.writeText(newLink);
                else if (!document.execCommand('copy')) throw new Error();
                notify('链接已复制。');
            } catch { notify('链接已选中，按 Ctrl+C 复制。'); }
        }));
    } else if (status.status === 'active') details.push(node('p', { className: 'muted', textContent: '完整地址仅在生成时显示。如需新的地址，请更换链接。' }));
    openDialog('分享', ...details, node('div', { className: 'row buttons' }, ...actions,
        button('协作者', () => showCollaborators(path)), button('关闭', () => modal.close())));
}

function fillNavigation() {
    const links = [['diagrams', '我的图', () => renderList('diagrams')], ['trash', '回收站', () => renderList('trash')]];
    if (ordinary()) links.splice(1, 0, ['folders', '文件夹', foldersPage], ['shared', '与我共享', () => renderList('shared')],
        ['search', '全局搜索', () => renderList('search')]);
    if (has('admin.metadata_view')) links.push(['metadata', '全站图文档', () => renderList('metadata')]);
    if (has('admin.user_manage')) links.push(['accounts', '用户管理', accountsPage], ['roles', '角色与权限', rolesPage]);
    if (has('admin.log_view')) links.push(['logs', '操作日志', logsPage]);
    const icons = { diagrams: 'file', folders: 'folder', shared: 'share', search: 'search', trash: 'trash',
        metadata: 'list', accounts: 'user', roles: 'roles', logs: 'clock' };
    $('#new-diagram').hidden = !has('diagram.create');
    $('#navigation').replaceChildren(...links.map(([kind, label, action]) => {
        const control = button(label, () => { if (!confirmNavigation || confirmNavigation()) return action(); });
        control.prepend(icon(icons[kind]));
        if (['metadata', 'accounts', 'roles', 'logs'].includes(kind)) control.classList.add('admin-nav');
        control.dataset.page = kind;
        if (kind === selected) control.setAttribute('aria-current', 'page');
        return control;
    }));
}

async function start() {
    session = await data('/session');
    $('#startup').hidden = true;
    $('#shell').hidden = !session.user;
    $('#login').hidden = Boolean(session.user);
    if (!session.user) return;
    $('#account').textContent = session.user;
    $('#avatar').textContent = Array.from(session.user)[0].toLocaleUpperCase();
    fillNavigation();
    renderList('diagrams');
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
$('#new-diagram').addEventListener('click', () => createDiagram().catch(error => notify(error.message)));
$('#logout').addEventListener('click', async () => {
    try {
        if (confirmNavigation && !confirmNavigation()) return;
        await request('/logout', { method: 'POST' });
        page('diagrams');
        await start();
    } catch (error) { notify(error.message); }
});
$('#change-password').addEventListener('click', () => formDialog('修改密码', [
    node('label', {}, '当前密码', passwordInput('current', true)),
    node('label', {}, '新密码（至少 10 字符）', passwordInput())
], '保存并重新登录', async form => {
    await request('/password', { method: 'POST', json: Object.fromEntries(form) });
    modal.close();
    page('diagrams');
    await start();
    notify('密码已修改，请重新登录。');
}));
start().catch(() => { $('#startup').textContent = '暂时无法打开工作台，请刷新后再试。'; });
