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
let fileView = localStorage.getItem('cloneprocess-file-view') || 'grid';
let workspaceFolders = [];
let expandedFileTree = true;
let selectedFolder = null;
const selectedDiagramIds = new Set();
const workspaceTools = $('#workspace-tools');
const sidebarToggle = $('#sidebar-toggle');

function setSidebarCollapsed(collapsed) {
    shell.classList.toggle('sidebar-collapsed', collapsed);
    sidebarToggle.setAttribute('aria-expanded', String(!collapsed));
    sidebarToggle.setAttribute('aria-label', collapsed ? '展开侧边栏' : '收起侧边栏');
    sidebarToggle.title = collapsed ? '展开侧边栏' : '收起侧边栏';
    sidebarToggle.querySelector('span').textContent = collapsed ? '›' : '‹';
    localStorage.setItem('cloneprocess-sidebar-collapsed', String(collapsed));
}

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

function passwordVisibilityButton() {
    const control = node('button', { type: 'button', className: 'password-visibility-toggle' });
    control.setAttribute('aria-label', '显示密码');
    control.title = '显示密码';
    const eye = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    eye.setAttribute('viewBox', '0 0 24 24');
    eye.setAttribute('aria-hidden', 'true');
    const outline = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    outline.setAttribute('d', 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z');
    const pupil = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    pupil.setAttribute('cx', '12');
    pupil.setAttribute('cy', '12');
    pupil.setAttribute('r', '3');
    eye.append(outline, pupil);
    control.append(eye);
    return control;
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

function showFolderContextMenu(event, folder = null) {
    event.preventDefault();
    document.querySelector('#folder-context-menu')?.remove();
    const entries = [
        button(folder ? '在此文件夹中新建流程图' : '新建流程图', () => createDiagram(folder?.id ?? null)),
        ...(!folder && has('diagram.edit_own') ? [
            button('新建文件夹', () => editFolder()),
            button('管理文件夹', () => foldersPage())
        ] : []),
        ...(folder ? [
            button('重命名文件夹', () => editFolder(folder)),
            button('删除文件夹', async () => {
                if (!confirm(`删除“${folder.name}”？其中的流程图将移到根目录。`)) return;
                await request(`/folders/${folder.id}`, { method: 'DELETE' });
                await refreshFolders();
                renderList('diagrams');
            }, 'danger')
        ] : [])
    ];
    const popup = node('div', { id: 'folder-context-menu', className: 'context-menu menu-items' }, ...entries);
    document.body.append(popup);
    popup.style.left = `${Math.min(event.clientX, innerWidth - popup.offsetWidth - 8)}px`;
    popup.style.top = `${Math.min(event.clientY, innerHeight - popup.offsetHeight - 8)}px`;
}
document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const opened = document.activeElement?.closest('.menu[open]');
    if (opened) {
        opened.open = false;
        opened.querySelector('summary').focus();
    }
    document.querySelector('#folder-context-menu')?.remove();
});
document.addEventListener('click', event => {
    if (!event.target.closest('#folder-context-menu')) document.querySelector('#folder-context-menu')?.remove();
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
        const messages = {
            400: '提交的信息不完整或格式不正确，请检查后重试。',
            401: '登录已失效，请刷新页面后重新登录。',
            403: '当前账号没有此操作权限。',
            404: '目标内容不存在、已删除，或当前账号无法访问。',
            409: '内容已被更新，请刷新后重试。',
            413: '文件超过 5 MB 限制，请缩小文件后重试。'
        };
        const message = info.message ?? messages[response.status] ?? '操作暂时未能完成，请稍后重试。';
        throw Object.assign(new Error(message), { status: response.status, info });
    }
    return response;
}

async function data(path, options) { return (await request(path, options)).json(); }
const stamp = value => value ? time.format(new Date(value)) : '—';
function relativeTime(value) {
    if (!value) return '—';
    const elapsed = Math.max(0, Date.now() - new Date(value).getTime());
    const minutes = Math.floor(elapsed / 60000);
    if (minutes < 1) return '刚刚';
    if (minutes < 60) return `${minutes}分钟前`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}小时前`;
    const days = Math.floor(hours / 24);
    if (days < 30) return `${days}天前`;
    const months = Math.floor(days / 30);
    if (months < 12) return `${months}个月前`;
    return `${Math.floor(months / 12)}年前`;
}
const formatSize = value => value < 1024 ? `${value} B` : `${(value / 1024).toFixed(1)} KB`;
const titleInput = value => node('input', { name: 'title', required: true, maxLength: 100, value });
const has = permission => session.permissions.includes(permission);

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
    $('#workspace-search').hidden = !['diagrams', 'trash', 'shared', 'metadata'].includes(kind);
    workspaceTools.hidden = !['diagrams', 'trash', 'shared', 'favorites'].includes(kind);
    navigation = new AbortController();
    selected = kind;
    for (const control of $('#navigation').querySelectorAll('[data-page]')) {
        const active = control.dataset.page === kind &&
            (control.dataset.folderId === undefined || control.dataset.folderId === (selectedFolder ?? ''));
        if (active) control.setAttribute('aria-current', 'page');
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
    if (!trash && item.id) cover.dataset.diagramId = item.id;
    if (!trash && heading instanceof HTMLButtonElement) heading.prepend(cover);
    const details = node('div', { className: 'file-card-info' }, heading,
        node('span', { className: 'muted', textContent: stamp(trash ? item.deletedAt : item.updatedAt) }));
    if (!trash) details.append(favoriteButton(item, () => renderList(selected, selectedFolder), true));
    const card = node('article', { className: 'file-card' },
        ...((trash || !(heading instanceof HTMLButtonElement)) ? [cover] : []),
        details,
        ...(actions ? [actions] : []));
    if (!trash && item.owner && item.canEdit) {
        const selected = selectedDiagramIds.has(item.id);
        const select = button('', () => {
            if (selectedDiagramIds.has(item.id)) selectedDiagramIds.delete(item.id);
            else selectedDiagramIds.add(item.id);
            const checked = selectedDiagramIds.has(item.id);
            select.setAttribute('aria-pressed', String(checked));
            select.setAttribute('aria-label', `${checked ? '取消选择' : '选择'}${item.title}`);
            card.setAttribute('aria-selected', String(checked));
            shell.dispatchEvent(new Event('diagram-selection-change'));
        }, 'card-select');
        select.setAttribute('aria-pressed', String(selected));
        select.setAttribute('aria-label', `${selected ? '取消选择' : '选择'}${item.title}`);
        select.append(node('span', { className: 'card-checkmark', textContent: '✓' }));
        const quickExport = button('ϟ', () => openEditor(item.id, 'diagrams', 'png'), 'card-quick-export');
        quickExport.title = '快速导出 PNG';
        quickExport.setAttribute('aria-label', '快速导出 PNG');
        card.setAttribute('aria-selected', String(selected));
        card.append(node('div', { className: 'card-hover-tools' }, select, quickExport));
        card.addEventListener('pointerenter', () => card.classList.add('is-hovered'));
        card.addEventListener('pointerleave', () => card.classList.remove('is-hovered'));
    }
    return card;
}

function favoriteButton(item, refresh, compact = false) {
    const control = button('', async () => {
        await request(`/diagrams/${item.id}/favorite`, { method: item.isFavorite ? 'DELETE' : 'PUT' });
        notify(item.isFavorite ? '已从我的收藏移除。' : '已加入我的收藏。');
        await refresh();
    }, compact ? 'file-card-favorite' : 'favorite-toggle');
    control.append(icon('star'));
    control.setAttribute('aria-pressed', String(item.isFavorite));
    control.setAttribute('aria-label', item.isFavorite ? '取消收藏' : '加入我的收藏');
    control.title = control.getAttribute('aria-label');
    return control;
}

function renderList(kind, folderId = null) {
    selectedFolder = folderId;
    const signal = page(kind);
    if (kind === 'diagrams') fillNavigation();
    const metadata = kind === 'metadata';
    const trash = kind === 'trash';
    const shared = kind === 'shared';
    const favorites = kind === 'favorites';
    const organizing = !metadata && !trash && !shared && has('diagram.edit_own');
    const myFiles = kind === 'diagrams';
    const query = $('#workspace-query');
    query.placeholder = metadata ? '搜索图文档' : shared ? '搜索与我共享的流程图' : trash ? '搜索回收站中的流程图' : '搜索我的流程图';
    query.setAttribute('aria-label', query.placeholder);
    const order = picker('排序', [['updated', '最近更新'], ['title', '按标题']]);
    order.value = localStorage.getItem('cloneprocess-file-sort') || 'updated';
    order.addEventListener('change', () => {
        localStorage.setItem('cloneprocess-file-sort', order.value);
        void load();
    });
    const folderFilter = picker('所属文件夹', [['', '根目录文件'],
        ...workspaceFolders.map(folder => [folder.id, folder.name])]);
    folderFilter.value = selectedFolder ?? '';
    folderFilter.addEventListener('change', () => {
        selectedFolder = folderFilter.value || null;
        fillNavigation();
        void load();
    });
    const from = dateInput('创建起始日期');
    const to = dateInput('创建结束日期');
    const dateRange = node('div', { className: 'date-range' },
        node('label', {}, '从', from), node('label', {}, '到', to));
    const dateFilter = node('details', { className: 'menu date-filter' },
        node('summary', { className: 'icon-button', title: '筛选' }, icon('filter')),
        node('div', { className: 'menu-items filter-menu' }, dateRange,
            ...(myFiles ? [node('label', { className: 'folder-filter-label' }, '文件夹', folderFilter)] : []),
            button('清除日期', () => { from.value = ''; to.value = ''; void load(); }),
            button('应用筛选', () => { void load(); }, 'primary')));
    dateFilter.querySelector('summary').setAttribute('aria-label', '筛选');
    const sortMenu = node('details', { className: 'menu' },
        node('summary', { className: 'icon-button', title: '排序' }, icon('sort')),
        node('div', { className: 'menu-items sort-menu' }, order));
    sortMenu.querySelector('summary').setAttribute('aria-label', '排序');
    const layoutMenu = node('details', { className: 'menu' },
        node('summary', { className: 'icon-button', title: '切换视图' }, icon('view')),
        node('div', { className: 'menu-items layout-menu' },
            ...[['list', '列表视图'], ['grid', '卡片视图']].map(([view, label]) => {
                const select = button('', () => {
                    fileView = view;
                    localStorage.setItem('cloneprocess-file-view', view);
                    paint();
                    layoutMenu.open = false;
                });
                select.append(icon(view), node('span', { textContent: label }));
                select.setAttribute('aria-pressed', String(view === fileView));
                return select;
            })));
    layoutMenu.querySelector('summary').setAttribute('aria-label', '切换视图');
    workspaceTools.replaceChildren(...(!metadata && !trash ? [dateFilter] : []),
        sortMenu, layoutMenu);
    const content = node('div', {}, node('p', { className: 'empty', textContent: '正在加载…' }));
    const selectionBar = node('div', { className: 'selection-toolbar', hidden: true });
    const actions = [];
    if (trash && has('diagram.delete_own')) actions.push(button('清空回收站', async () => {
        if (!confirm('清空回收站会永久删除其中所有流程图和历史版本，无法恢复。继续吗？')) return;
        if (!confirm('再次确认：永久删除回收站中的全部流程图和历史版本？')) return;
        const result = await data('/trash?confirmed=true', { method: 'DELETE' });
        selectedDiagramIds.clear();
        notify(`已清空回收站，永久删除 ${result.deleted} 个流程图。`);
        await load();
    }, 'clear-trash'));
    const pageHeading = heading(metadata ? '全站图文档' : trash ? '回收站' : shared ? '与我共享' : favorites ? '我的收藏' : '我的文件', ...actions);
    pageHeading.lastElementChild.append(workspaceTools);
    let breadcrumb = null;
    if (myFiles && selectedFolder && selectedFolder !== 'root') {
        const folder = workspaceFolders.find(item => item.id === selectedFolder);
        breadcrumb = node('nav', { className: 'workspace-breadcrumb', 'aria-label': '文件夹路径' },
            button('我的文件', () => {
                if (!confirmNavigation || confirmNavigation()) renderList('diagrams');
            }, 'breadcrumb-link'),
            node('span', { textContent: '›', 'aria-hidden': 'true' }),
            node('span', { textContent: folder?.name ?? '文件夹', 'aria-current': 'page' }));
    }
    main.replaceChildren(pageHeading, ...(breadcrumb ? [breadcrumb] : []), selectionBar, content);
    const updateSelectionBar = () => {
        const count = selectedDiagramIds.size;
        selectionBar.hidden = count === 0 || !myFiles;
        if (!count || !myFiles) return;
        selectionBar.replaceChildren(node('span', { textContent: `已选择 ${count} 项` }),
            button('移入回收站', async () => {
                if (!confirm(`将选中的 ${count} 个流程图移入回收站？`)) return;
                const result = await data('/diagrams/bulk-trash', {
                    method: 'POST', json: { ids: [...selectedDiagramIds] }
                });
                selectedDiagramIds.clear();
                notify(`已将 ${result.moved} 个流程图移入回收站。`);
                updateSelectionBar();
                await load();
            }, 'danger'),
            button('取消选择', () => {
                selectedDiagramIds.clear();
                content.querySelectorAll('.file-card[aria-selected=true]').forEach(card => {
                    card.setAttribute('aria-selected', 'false');
                    card.querySelector('.card-select')?.setAttribute('aria-pressed', 'false');
                });
                updateSelectionBar();
            }));
    };
    shell.addEventListener('diagram-selection-change', updateSelectionBar);
    signal.addEventListener('abort', () => shell.removeEventListener('diagram-selection-change', updateSelectionBar), { once: true });
    updateSelectionBar();
    let revision = 0;
    let loaded;
    const thumbnailXml = new Map();
    const thumbnailObserver = new IntersectionObserver(entries => {
        for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            thumbnailObserver.unobserve(entry.target);
            const id = entry.target.dataset.diagramId;
            if (!thumbnailXml.has(id)) thumbnailXml.set(id, request(`/diagrams/${id}/content`, { signal })
                .then(response => response.arrayBuffer()).then(decodeXml));
            thumbnailXml.get(id).then(xml => {
                if (!signal.aborted && entry.target.isConnected) preview(entry.target, xml, { thumbnail: true });
            }).catch(() => {});
        }
    }, { rootMargin: '180px' });

    function paint() {
        for (const option of layoutMenu.querySelectorAll('button'))
            option.setAttribute('aria-pressed', String(option.textContent.includes(fileView === 'list' ? '列表' : '卡片')));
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
                if (trash && has('diagram.delete_own')) {
                    rowActions.push(button('彻底删除', () => deletePermanently(item, () => load(result.page)), 'danger'));
                }
                if (!trash) {
                    if (item.owner && item.canEdit) rowActions.push(
                        button('导出 PNG', () => openEditor(item.id, kind, 'png')),
                        button('导出 SVG', () => openEditor(item.id, kind, 'svg')),
                        node('a', { href: `/api/diagrams/${item.id}/content?download=true`, textContent: '下载 .drawio' }));
                    if (item.owner && item.canEdit) rowActions.push(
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
                    : favorites ? '暂无收藏的流程图。'
                    : has('diagram.create') ? '暂无流程图，点击“新建流程图”开始。' : '暂无流程图。';
        const noItems = trash
            ? node('div', { className: 'trash-empty' }, icon('trash'), node('span', { textContent: empty }))
            : node('p', { className: 'empty', textContent: empty });
        const listEntries = grid || metadata || trash ? entries : entries.map((entry, index) => {
            const item = result.items[index];
            return [node('div', { className: 'list-title-cell' }, entry[0], favoriteButton(item, () => load(result.page))),
                item.ownerName ?? '—', relativeTime(item.updatedAt), entry.at(-1)];
        });
        const headers = metadata ? ['标题', '创建者', '大小', '创建时间', '更新时间']
            : trash ? ['文件名', '删除时间', '版本', '操作']
                : ['文件名', '拥有者', '修改时间', '操作'];
        const fileList = grid && entries.length ? node('div', { className: 'file-grid' }, ...entries)
            : entries.length ? table(headers, listEntries, empty) : noItems;
        const sections = [];
        const hasSearch = Boolean(query.value.trim());
        const showRootFolders = myFiles && (!selectedFolder || selectedFolder === 'root') && !hasSearch;
        if (showRootFolders) {
            const folderSearch = query.value.trim().toLocaleLowerCase();
            const folderCards = workspaceFolders.filter(folder => !folderSearch || folder.name.toLocaleLowerCase().includes(folderSearch)).map(folder => {
                const card = button('', () => {
                    if (!confirmNavigation || confirmNavigation()) renderList('diagrams', folder.id);
                }, 'folder-card');
                card.append(icon('folder'), node('span', { className: 'folder-card-name', textContent: folder.name }),
                    node('span', { className: 'folder-card-count', textContent: `${folder.diagramCount ?? 0} 项` }));
                card.title = `${folder.name}，${folder.diagramCount ?? 0} 项`;
                return card;
            });
            sections.push(node('section', { className: 'workspace-section folder-section' },
                node('h2', { textContent: '文件夹' }),
                folderCards.length ? node('div', { className: 'folder-grid' }, ...folderCards)
                    : node('p', { className: 'section-empty', textContent: '暂无文件夹' })));
        }
        if (myFiles && selectedFolder && selectedFolder !== 'root')
            sections.push(node('h2', { className: 'workspace-section-title' }, '文件'));
        const list = fileList;
        list.classList.add('diagram-results');
        sections.push(node('section', { className: 'workspace-section file-section' },
            ...(showRootFolders ? [node('h2', { textContent: '文件' })] : []), list));
        content.replaceChildren(...sections, pagination(result, load));
        thumbnailObserver.disconnect();
        if (grid && !trash) content.querySelectorAll('.file-cover[data-diagram-id]')
            .forEach(cover => thumbnailObserver.observe(cover));
    }

    async function load(current = 1) {
        const requestNumber = ++revision;
        try {
            const params = new URLSearchParams({ q: query.value.trim(), page: current, sort: order.value, trash,
                scope: shared ? 'shared' : favorites ? 'favorites' : 'own' });
            if (myFiles && selectedFolder === 'root') params.set('root', 'true');
            else if (myFiles && selectedFolder) params.set('folder', selectedFolder);
            else if (myFiles && params.get('q')) params.set('root', 'false');
            dates(params, from, to);
            const result = await data(`${metadata ? '/admin/metadata' : '/diagrams'}?${params}`, { signal });
            if (requestNumber !== revision || signal.aborted) return;
            loaded = { result, filtered: Boolean(params.get('q') || params.has('from') || params.has('to') || params.has('root') || params.has('folder')) };
            paint();
        } catch (error) {
            if (!signal.aborted && requestNumber === revision) content.replaceChildren(node('p', { className: 'empty error', textContent: error.message }));
        }
    }
    $('#workspace-search').onsubmit = event => { event.preventDefault(); void load(); };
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

async function createDiagram(folderId = null) {
    const fields = [node('label', {}, '流程图标题', titleInput(''))];
    if (has('diagram.edit_own')) fields.push(await folderPicker(folderId ?? ''));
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

async function refreshFolders() {
    workspaceFolders = has('diagram.edit_own') ? await data('/folders') : [];
    fillNavigation();
    return workspaceFolders;
}

function editFolder(folder = null) {
    const field = node('input', { name: 'name', required: true, maxLength: 100, value: folder?.name ?? '' });
    formDialog(folder ? '重命名文件夹' : '新建文件夹', [
        node('p', { className: 'muted form-hint', textContent: '文件夹用于归类流程图，可从左侧文件树筛选，也可将流程图移动到文件夹。' }),
        node('label', {}, '文件夹名称', field)
    ], '保存', async form => {
        await request(folder ? `/folders/${folder.id}` : '/folders',
            { method: folder ? 'PUT' : 'POST', json: Object.fromEntries(form) });
        await refreshFolders();
        modal.close();
        renderList('diagrams', folder?.id ?? null);
    });
}

async function foldersPage() {
    const signal = page('folders');
    const panel = node('div', { className: 'panel' }, node('p', { className: 'empty', textContent: '正在加载…' }));
    main.replaceChildren(heading('文件夹', button('新建文件夹', () => editFolder(), 'primary')), panel);
    try {
        const items = await data('/folders', { signal });
        if (!signal.aborted) panel.replaceChildren(table(['名称', '操作'], items.map(f => [f.name,
            node('div', { className: 'actions' }, button('重命名', () => editFolder(f)), button('删除', async () => {
                if (!confirm(`删除“${f.name}”？其中的流程图将移到根目录。`)) return;
                await request(`/folders/${f.id}`, { method: 'DELETE' });
                await refreshFolders();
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
    const input = node('input', { name, required: true, type: 'password', minLength: current ? 1 : 10,
        maxLength: 128, autocomplete: current ? 'current-password' : 'new-password' });
    return node('span', { className: 'password-field' }, input, passwordVisibilityButton());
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
        const result = await data('/admin/roles', { signal });
        if (signal.aborted) return;
        const roles = result.roles;
        const matrix = result.permissions.map(code => [permissionLabels[code] ?? code, ...roles.map(role => {
            const label = permissionLabels[code] ?? code;
            const check = node('input', { type: 'checkbox', checked: role.enabled.includes(code) });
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
            notify('权限配置已保存。');
            await rolesPage();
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

async function openEditor(id, back = 'diagrams', exportFormat = null) {
    const returnAfterExport = Boolean(exportFormat);
    const signal = page(back);
    shell.classList.add('editing');
    const path = `/diagrams/${id}`;
    main.replaceChildren(node('p', { className: 'empty', textContent: '正在加载流程图…' }));
    try {
        const item = await data(path, { signal });
        let version = item.version;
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
        let exportWhenReady = exportFormat;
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
        const panelButton = (label, actionName, glyph) => {
            const control = button('', () => {
                send({ action: 'invokeAction', actionName });
                control.setAttribute('aria-pressed', String(control.getAttribute('aria-pressed') !== 'true'));
            }, 'editor-rail-button');
            control.disabled = true;
            control.title = label;
            control.setAttribute('aria-label', label);
            control.setAttribute('aria-pressed', 'true');
            control.append(node('span', { className: `editor-rail-glyph ${glyph}` }));
            return control;
        };
        const shapePanelButton = panelButton('图形库', 'toggleShapes', 'shapes');
        const componentPanelButton = panelButton('我的组件', 'cpoComponentsPanel', 'components');
        const editorRail = node('nav', { className: 'editor-rail' }, shapePanelButton, componentPanelButton);
        editorRail.setAttribute('aria-label', '编辑器面板');
        const editorLayout = node('div', { className: 'editor-layout' }, editorRail,
            node('div', { className: 'panel editor-frame' }, frame));
        const canShare = item.owner && has('diagram.share');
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
                send({ action: 'configure', config: { sidebarWidth: 246, defaultFonts: ['Arial', 'Microsoft YaHei', 'Georgia'],
                    hideMenus: ['extras', 'help'],
                    hideMenuItems: ['new', 'open', 'openRecent', 'save', 'saveAs', 'saveAndExit', 'publish', 'plugins', 'help', 'insertAdvanced',
                        'about', 'support', 'embed', 'configuration', 'extras', 'export', 'simpleExport', 'share',
                        'newLibrary', 'openLibraryFrom', 'comments', 'generate', 'fromText', 'plantUml', 'formatSql',
                        'csv', 'mermaid', 'insertTemplate', 'insertLink', 'editLink', 'openLink', 'insertImage'] } });
            } else if (message.event === 'init') {
                loadCanvas();
            } else if (message.event === 'load') {
                clearTimeout(loadTimer);
                ready = !message.error;
                saveButton.disabled = !ready;
                shapePanelButton.disabled = !ready;
                componentPanelButton.disabled = !ready;
                status.textContent = ready ? `已加载 v${version}` : '画布加载失败，请检查原始图文件。';
                if (ready && exportWhenReady) {
                    const format = exportWhenReady;
                    exportWhenReady = null;
                    send({ action: 'export', format, spin: '正在导出…' });
                }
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
                if (returnAfterExport) window.setTimeout(() => renderList(back), 180);
            }
        }
        window.addEventListener('message', receive);
        cleanupEditor = () => {
            clearTimeout(loadTimer);
            window.removeEventListener('message', receive);
            window.removeEventListener('beforeunload', beforeUnload);
        };
        frame.src = `${editorOrigin}/index.html?embed=1&proto=json&configure=1&lang=zh&offline=1&stealth=1&noExitBtn=1&noSaveBtn=1&saveAndExit=0&ui=kennedy&dark=0`;
        loadTimer = setTimeout(() => { status.textContent = '编辑器启动超时，请返回列表后重试。'; }, 15000);
        const goBack = button('返回列表', () => {
            if (!modified || confirm('未保存的修改将丢失。返回列表？')) renderList(back);
        }, 'back-button');
        const actions = [];
        if (item.canEdit) {
            actions.push(button('版本', () => showHistory(path, () => version, modified && !busy, reload)));
        }
        if (item.canEdit) {
            actions.push(menu('导出', [exportButton('png'), exportButton('svg'),
                node('a', { href: `/api${path}/content?download=true`, textContent: '下载 .drawio' })]));
        }
        if (has('diagram.create') || item.owner && has('diagram.transfer')) {
            const more = [];
            if (has('diagram.create')) more.push(button('另存副本', () => copyDiagram(path, item)));
            if (item.owner && has('diagram.transfer')) more.push(button('转交所有权', () => {
                if (!modified || confirm('转交前仍有未保存的修改。放弃本次修改并继续？')) transferDiagram(path);
            }));
            if (more.length) actions.push(menu('更多文档操作', more, true));
        }
        actions.push(saveButton);
        if (canShare) actions.push(button('分享', () => showShare(path), 'primary'));
        main.replaceChildren(editorHeading(item.title, goBack, status, ...actions), editorLayout);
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
    const icons = { shared: 'share', search: 'search', favorites: 'star', trash: 'trash', metadata: 'list',
        accounts: 'user', roles: 'roles', logs: 'clock' };
    const navigation = $('#navigation');
    const items = [];
    const navigate = action => {
        if (!confirmNavigation || confirmNavigation()) return action();
    };

    if (has('diagram.edit_own')) {
        const tree = node('section', { className: 'sidebar-file-tree' });
        const header = node('div', { className: 'tree-heading' });
        const disclosure = button('', () => {
            expandedFileTree = !expandedFileTree;
            localStorage.setItem('cloneprocesson-file-tree-expanded', String(expandedFileTree));
            fillNavigation();
        }, 'tree-disclosure');
        disclosure.setAttribute('aria-expanded', String(expandedFileTree));
        disclosure.setAttribute('aria-label', expandedFileTree ? '收起我的文件' : '展开我的文件');
        disclosure.append(node('span', { className: 'tree-caret' }));
        const myFiles = button('我的文件', () => navigate(() => renderList('diagrams')), 'tree-label');
        myFiles.prepend(icon('folder'));
        myFiles.dataset.page = 'diagrams';
        if (selected === 'diagrams' && (!selectedFolder || selectedFolder === 'root')) myFiles.setAttribute('aria-current', 'page');
        header.append(disclosure, myFiles);
        header.addEventListener('contextmenu', event => showFolderContextMenu(event));
        tree.append(header);

        if (expandedFileTree && has('diagram.edit_own')) {
            if (!workspaceFolders.length) {
                tree.append(node('p', { className: 'tree-empty', textContent: '暂无文件夹' }));
            }
            for (const folder of workspaceFolders) {
                const row = node('div', { className: 'tree-folder-row' });
                const entry = button(folder.name, () => navigate(() => renderList('diagrams', folder.id)), 'tree-folder');
                entry.dataset.page = 'diagrams';
                entry.dataset.folderId = folder.id;
                entry.prepend(icon('folder'));
                entry.title = folder.name;
                if (selected === 'diagrams' && selectedFolder === folder.id) entry.setAttribute('aria-current', 'page');
                const quickMenu = menu(`${folder.name}的文件夹操作`, [
                    button('在此文件夹中新建流程图', () => createDiagram(folder.id)),
                    button('重命名文件夹', () => editFolder(folder)),
                    button('删除文件夹', async () => {
                        if (!confirm(`删除“${folder.name}”？其中的流程图将移到根目录。`)) return;
                        await request(`/folders/${folder.id}`, { method: 'DELETE' });
                        await refreshFolders();
                        renderList('diagrams');
                    }, 'danger')
                ], true);
                row.append(entry, quickMenu);
                row.addEventListener('contextmenu', event => showFolderContextMenu(event, folder));
                tree.append(row);
            }
        }
        items.push(tree);
    }

    const links = [];
    if (has('diagram.edit_shared')) links.push(['shared', '与我共享', () => renderList('shared'), 'share']);
    if (has('diagram.edit_own') || has('diagram.edit_shared'))
        links.push(['favorites', '我的收藏', () => renderList('favorites'), 'star']);
    if (links.length) items.push(node('div', { className: 'sidebar-divider' }));
    items.push(node('div', { className: 'sidebar-divider' }));
    links.push(['trash', '回收站', () => renderList('trash'), 'trash']);
    if (has('admin.metadata_view') || has('admin.user_manage') || has('admin.log_view'))
        items.push(node('div', { className: 'sidebar-divider' }));
    if (has('admin.metadata_view')) links.push(['metadata', '全站图文档', () => renderList('metadata'), 'list']);
    if (has('admin.user_manage')) links.push(['accounts', '用户管理', accountsPage, 'user']);
    if (session.role === 'Admin') links.push(['roles', '角色与权限', rolesPage, 'roles']);
    if (has('admin.log_view')) links.push(['logs', '操作日志', logsPage, 'clock']);
    for (const [kind, label, action, iconName] of links) {
        const control = button(label, () => navigate(action));
        control.prepend(icon(icons[iconName] ?? iconName));
        if (['metadata', 'accounts', 'roles', 'logs'].includes(kind)) control.classList.add('admin-nav');
        control.dataset.page = kind;
        if (kind === selected) control.setAttribute('aria-current', 'page');
        items.push(control);
    }
    navigation.replaceChildren(...items);
    $('#sidebar-create').hidden = !has('diagram.create');
    const createFolder = $('#new-folder');
    createFolder.hidden = !has('diagram.edit_own');
    $('#import-diagram').hidden = !has('diagram.create');
}

async function start() {
    selectedDiagramIds.clear();
    session = await data('/session');
    $('#startup').hidden = true;
    $('#shell').hidden = !session.user;
    $('#login').hidden = Boolean(session.user);
    if (!session.user) return;
    setSidebarCollapsed(localStorage.getItem('cloneprocess-sidebar-collapsed') === 'true');
    $('#account').textContent = session.user;
    $('#avatar').textContent = Array.from(session.user)[0].toLocaleUpperCase();
    expandedFileTree = localStorage.getItem('cloneprocess-file-tree-expanded') !== 'false';
    if (has('diagram.edit_own')) await refreshFolders();
    fillNavigation();
    renderList('diagrams');
}

sidebarToggle.addEventListener('click', () => {
    setSidebarCollapsed(!shell.classList.contains('sidebar-collapsed'));
});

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
$('#register-account').addEventListener('click', () => {
    const name = node('input', { name: 'name', required: true, maxLength: 40, autocomplete: 'username' });
    formDialog('注册账号', [
        node('label', {}, '用户名（1 至 40 个字符）', name),
        node('label', {}, '密码（10 至 128 个字符）', passwordInput()),
        node('label', {}, '确认密码', passwordInput('confirmPassword'))
    ], '注册', async form => {
        await request('/register', { method: 'POST', json: Object.fromEntries(form) });
        modal.close();
        $('#login-form input[name=name]').value = String(form.get('name')).trim();
        $('#login-form input[name=password]').value = '';
        $('#login-message').textContent = '注册成功，请登录。';
        $('#login-form input[name=password]').focus();
    });
});
document.addEventListener('click', event => {
    const control = event.target.closest('.password-visibility-toggle');
    if (!control) return;
    const input = control.closest('.password-field')?.querySelector('input');
    if (!input) return;
    const visible = input.type === 'password';
    input.type = visible ? 'text' : 'password';
    control.setAttribute('aria-label', visible ? '隐藏密码' : '显示密码');
    control.title = control.getAttribute('aria-label');
});
$('#new-diagram').addEventListener('click', () => createDiagram().catch(error => notify(error.message)));
$('#new-diagram-menu').addEventListener('click', () => createDiagram().catch(error => notify(error.message)));
$('#new-folder').addEventListener('click', () => editFolder());
$('#import-diagram').addEventListener('click', importDiagram);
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
    node('label', {}, '新密码（至少 10 字符）', passwordInput()),
    node('label', {}, '确认新密码', passwordInput('confirmPassword'))
], '保存并重新登录', async form => {
    if (form.get('password') !== form.get('confirmPassword'))
        throw new Error('两次输入的新密码不一致。');
    await request('/password', { method: 'POST', json: Object.fromEntries(form) });
    modal.close();
    page('diagrams');
    await start();
    notify('密码已修改，请重新登录。');
}));
start().catch(() => { $('#startup').textContent = '暂时无法打开工作台，请刷新后再试。'; });
