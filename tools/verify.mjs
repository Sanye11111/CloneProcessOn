import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const origin = process.env.CLONE_TEST_SITE ?? 'http://localhost:5189';
const editorOrigin = process.env.CLONE_TEST_EDITOR ?? 'http://localhost:5190';
const configuredSiteOrigin = process.env.CLONE_TEST_CONFIG_SITE ?? origin;
const configuredEditorOrigin = process.env.CLONE_TEST_CONFIG_EDITOR ?? editorOrigin;
const browserExe = process.env.CLONE_TEST_BROWSER ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const database = process.env.CLONE_TEST_CONNECTION ??
    'Server=localhost;Database=CloneProcessOnAcceptance;Integrated Security=True;TrustServerCertificate=True';
assert.match(database, /(?:Database|Initial Catalog)\s*=\s*[^;]*(?:Test|Verify|Acceptance)[^;]*(?:;|$)/i,
    'Use a dedicated database with Test, Verify or Acceptance in its name.');
mkdirSync('.verification', { recursive: true });
const passwordFile = resolve('.verification', 'test-admin-password');
if (!existsSync(passwordFile)) writeFileSync(passwordFile, `Demo-${randomUUID()}`);
const pass = readFileSync(passwordFile, 'utf8');
const xml = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="验证节点" style="rounded=1;whiteSpace=wrap;html=1" vertex="1" parent="1"><mxGeometry x="80" y="80" width="130" height="50" as="geometry"/></mxCell></root></mxGraphModel>';
assert.doesNotMatch(readFileSync('wwwroot/app.css', 'utf8'), /@media\s*\(max-width:/,
    'The project excludes custom responsive breakpoints.');
const raw = Buffer.concat([Buffer.from([239, 187, 191]), Buffer.from(xml + '\r\n')]);
const server = spawn('dotnet', [process.env.CLONE_TEST_OUTPUT ? 'CloneProcessOn.dll' : 'bin/Debug/net10.0/CloneProcessOn.dll'],
    { windowsHide: true, cwd: process.env.CLONE_TEST_OUTPUT || undefined,
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, FLOWDESK_BOOTSTRAP_PASSWORD: pass,
        Hosting__SiteOrigin: configuredSiteOrigin, Hosting__EditorOrigin: configuredEditorOrigin,
        ConnectionStrings__Flowdesk: database } });
let serverLog = '';
server.stdout.on('data', chunk => { serverLog += chunk; });
server.stderr.on('data', chunk => { serverLog += chunk; });
let browser;
let socket;
let screenshot;

async function until(check, label, timeout = 25000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        const found = await check();
        if (found) return found;
        await sleep(175);
    }
    throw new Error(`Timed out: ${label}`);
}

function client() {
    const cookies = new Map();
    let csrf;
    async function req(path, expected, method = 'GET', body) {
        const headers = { Cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join('; ') };
        if (method !== 'GET' && csrf) headers['X-CSRF-Token'] = csrf;
        if (body && !(body instanceof FormData) && !(body instanceof Uint8Array)) {
            headers['Content-Type'] = 'application/json';
            body = JSON.stringify(body);
        }
        if (body instanceof Uint8Array && body.byteLength >= 5 * 1024 * 1024) headers.Connection = 'close';
        let response;
        try {
            response = await fetch(origin + path, { method, headers, body, signal: AbortSignal.timeout(30000) });
        } catch (error) {
            throw new Error(`${method} ${path.split('?')[0]}: ${error.message}`, { cause: error });
        }
        for (const cookie of response.headers.getSetCookie()) {
            const pair = cookie.split(';')[0];
            const at = pair.indexOf('=');
            if (at >= 0) cookies.set(pair.slice(0, at), pair.slice(at + 1));
        }
        if (expected !== null && response.status !== expected) throw new Error(`${method} ${path.split('?')[0]} returned ${response.status}, expected ${expected}. ${await response.text()}`);
        return response;
    }
    async function session() { csrf = (await (await req('/api/session', 200)).json()).csrf; }
    async function login(name, password) {
        await session();
        await req('/api/login', 204, 'POST', { name, password });
        await session();
    }
    return { req, login, session, cookies };
}

try {
    await until(async () => {
        if (server.exitCode !== null) throw new Error('Server exited.');
        return fetch(origin + '/api/session').then(r => r.ok).catch(() => false);
    }, 'application start', 40000);
    const shell = await (await fetch(origin)).text();
    assert.match(shell, /app\.js\?v=20261214-4/);
    const missingPage = await fetch(origin + '/124213');
    assert.equal(missingPage.status, 404);
    const missingPageHtml = await missingPage.text();
    assert.match(missingPageHtml, /您当前的访问路径不存在/);
    assert.match(missingPageHtml, /http-equiv="refresh" content="5;url=\/"/);
    const name = `verify-${randomUUID().slice(0, 8)}`;
    assert.equal((await fetch(editorOrigin + '/viewer.html')).status, 200);
    const admin = client();
    const user = client();
    const guest = client();
    const otherOwner = client();
    await guest.req('/api/diagrams', 401);
    await admin.login('admin', pass);
    const registrationName = `register-${randomUUID().slice(0, 8)}`;
    const registration = client();
    await registration.session();
    await registration.req('/api/register', 204, 'POST', {
        name: registrationName, password: 'Registered-Password-42', confirmPassword: 'Registered-Password-42'
    });
    await registration.req('/api/register', 409, 'POST', {
        name: registrationName, password: 'Registered-Password-42', confirmPassword: 'Registered-Password-42'
    });
    await registration.login(registrationName, 'Registered-Password-42');
    assert.equal((await (await registration.req('/api/session', 200)).json()).role, 'User');
    const expectedEditorOrigin = new URL(configuredEditorOrigin);
    expectedEditorOrigin.hostname = new URL(origin).hostname;
    const editorConfiguration = await (await fetch(origin + '/editor-origin.js')).text();
    assert(editorConfiguration.includes(JSON.stringify(expectedEditorOrigin.origin)));
    const editorFramePolicy = await fetch(origin);
    assert.equal(editorFramePolicy.headers.get('content-security-policy')?.includes(expectedEditorOrigin.origin), true);
    const editorPageUnauthenticated = await fetch(editorOrigin + '/index.html');
    assert.equal(editorPageUnauthenticated.status, 401);
    const anonymousEmbeddedEditor = await fetch(editorOrigin + '/index.html?embed=1');
    assert.equal(anonymousEmbeddedEditor.status, 401);
    const adminOwned = await (await admin.req('/api/diagrams', 200, 'POST', { title: '管理员历史版本与权限验证' })).json();
    await admin.req(`/api/diagrams/${adminOwned.id}/content?version=1`, 200, 'PUT', Buffer.from(xml));
    assert.equal((await (await admin.req(`/api/diagrams/${adminOwned.id}/versions`, 200)).json()).length, 2);
    assert.equal((await admin.req(`/api/diagrams/${adminOwned.id}/content?number=1`, 200)).status, 200);
    assert.equal((await admin.req(`/api/diagrams/${adminOwned.id}/versions/1/rollback`, 200, 'POST', { version: 2 })).status, 200);
    await admin.req(`/api/diagrams/${adminOwned.id}`, 204, 'DELETE');
    await admin.req(`/api/diagrams/${adminOwned.id}/permanent?confirmed=true`, 204, 'DELETE');
    const adminUiDiagram = await (await admin.req('/api/diagrams', 200, 'POST', { title: '管理员界面版本入口验证' })).json();
    await admin.req(`/api/diagrams/${adminUiDiagram.id}/content?version=1`, 200, 'PUT', Buffer.from(xml));
    const adminTrashItem = await (await admin.req('/api/diagrams', 200, 'POST', { title: '管理员清空回收站权限验证' })).json();
    await admin.req(`/api/diagrams/${adminTrashItem.id}`, 204, 'DELETE');
    const clearWithoutConfirmation = await admin.req('/api/trash', 400, 'DELETE');
    assert.match((await clearWithoutConfirmation.json()).message, /再次确认/);
    assert.equal((await (await admin.req('/api/trash?confirmed=true', 200, 'DELETE')).json()).deleted, 1);
    const editorPageAuthenticated = await fetch(editorOrigin + '/index.html', {
        headers: { Cookie: [...admin.cookies].map(([key, value]) => `${key}=${value}`).join('; ') }
    });
    assert.equal(editorPageAuthenticated.status, 401);
    const embeddedEditorAuthenticated = await fetch(editorOrigin + '/index.html?embed=1', {
        headers: { Cookie: [...admin.cookies].map(([key, value]) => `${key}=${value}`).join('; ') }
    });
    assert.equal(embeddedEditorAuthenticated.status, 200);
    const adminFolder = await (await admin.req('/api/folders', 200, 'POST', { name: '管理员文件夹权限验证' })).json();
    assert.equal(adminFolder.name, '管理员文件夹权限验证');
    assert((await (await admin.req('/api/folders', 200)).json()).some(folder => folder.id === adminFolder.id));
    const adminOwnedDiagram = await (await admin.req('/api/diagrams', 200, 'POST', { title: '管理员改名移动权限验证' })).json();
    await admin.req(`/api/diagrams/${adminOwnedDiagram.id}/title`, 204, 'PUT', { title: '管理员已重命名流程图' });
    await admin.req(`/api/diagrams/${adminOwnedDiagram.id}/folder`, 204, 'PUT', { folderId: adminFolder.id });
    const adminMovedList = await (await admin.req(`/api/diagrams?folder=${adminFolder.id}`, 200)).json();
    assert(adminMovedList.items.some(item => item.id === adminOwnedDiagram.id && item.title === '管理员已重命名流程图'));
    const invalidTitle = await admin.req(`/api/diagrams/${adminOwnedDiagram.id}/title`, 400, 'PUT', { title: '   ' });
    assert.match((await invalidTitle.json()).message, /标题须为 1 至 100 个可显示字符/);
    assert.equal((await admin.req(`/api/diagrams/${adminOwnedDiagram.id}/folder`, 404, 'PUT', { folderId: randomUUID() })).status, 404);
    await admin.req(`/api/folders/${adminFolder.id}`, 204, 'DELETE');
    const roleMatrix = await (await admin.req('/api/admin/roles', 200)).json();
    const originalAdminPermissions = roleMatrix.roles.find(role => role.role === 'Admin').enabled;
    const originalUserPermissions = roleMatrix.roles.find(role => role.role === 'User').enabled;
    assert.equal(roleMatrix.permissions.length, 11);
    await admin.req('/api/admin/roles/Admin', 204, 'PUT', { enabled: [...originalAdminPermissions, 'diagram.share'] });
    const adminShare = await (await admin.req(`/api/diagrams/${adminOwnedDiagram.id}/share`, 200, 'POST', { hours: 1 })).json();
    assert(adminShare.path.startsWith('/s/'));
    await admin.req(`/api/diagrams/${adminOwnedDiagram.id}/share`, 204, 'DELETE');
    await admin.req('/api/admin/roles/Admin', 204, 'PUT', {
        enabled: originalAdminPermissions.filter(permission => permission !== 'admin.user_manage')
    });
    await admin.req('/api/admin/users?page=1', 403);
    await admin.req('/api/admin/roles', 200);
    await admin.req('/api/admin/roles/Admin', 204, 'PUT', { enabled: originalAdminPermissions });
    await admin.req('/api/admin/users', 204, 'POST', { name, password: pass });
    const otherOwnerName = `verify-${randomUUID().slice(0, 8)}`;
    await admin.req('/api/admin/users', 204, 'POST', { name: otherOwnerName, password: pass });
    await user.login(name, pass);
    await otherOwner.login(otherOwnerName, pass);
    await admin.req('/api/admin/roles/User', 204, 'PUT', { enabled: [...originalUserPermissions, 'admin.log_view', 'admin.user_manage'] });
    await user.req('/api/admin/logs?page=1', 200);
    await user.req('/api/admin/users?page=1', 200);
    await user.req('/api/admin/users', 204, 'POST', { name: `permission-managed-${randomUUID().slice(0, 8)}`, password: pass });
    await admin.req('/api/admin/roles/User', 204, 'PUT', { enabled: originalUserPermissions });
    await admin.req('/api/admin/roles/User', 204, 'PUT', {
        enabled: originalUserPermissions.filter(permission => permission !== 'diagram.edit_shared')
    });
    await user.req('/api/diagrams?scope=shared', 403);
    await admin.req('/api/admin/roles/User', 204, 'PUT', { enabled: originalUserPermissions });
    const second = client();
    await second.login(name, pass);
    const created = await (await user.req('/api/diagrams', 200, 'POST', { title: '初版验证流程' })).json();
    const path = `/api/diagrams/${created.id}`;
    await admin.req(`${path}/versions`, 404);
    await admin.req(`${path}/permanent?confirmed=true`, 404, 'DELETE');
    await admin.req(`${path}/title`, 404, 'PUT', { title: '管理员越权改名测试' });
    await admin.req(`${path}/folder`, 404, 'PUT', { folderId: adminFolder.id });
    await user.req(`${path}/favorite`, 204, 'PUT');
    const favorites = await (await user.req('/api/diagrams?scope=favorites', 200)).json();
    assert.deepEqual(favorites.items.map(item => [item.id, item.isFavorite]), [[created.id, true]]);
    await user.req(`${path}/favorite`, 204, 'DELETE');
    assert.equal((await (await user.req('/api/diagrams?scope=favorites', 200)).json()).total, 0);
    const foreignDiagram = await (await otherOwner.req('/api/diagrams', 200, 'POST', { title: '其他用户保留分享的流程图' })).json();
    const foreignShare = await (await otherOwner.req(`/api/diagrams/${foreignDiagram.id}/share`, 200, 'POST', { hours: 1 })).json();
    const bulkItems = await Promise.all(['批量删除甲', '批量删除乙'].map(async title =>
        (await user.req('/api/diagrams', 200, 'POST', { title })).json()));
    const ownedShare = await (await user.req(`/api/diagrams/${bulkItems[0].id}/share`, 200, 'POST', { hours: 1 })).json();
    const bulkResult = await (await user.req('/api/diagrams/bulk-trash', 200, 'POST',
        { ids: [...bulkItems.map(item => item.id), foreignDiagram.id] })).json();
    assert.equal(bulkResult.moved, 2);
    assert.equal((await (await user.req('/api/diagrams?trash=true', 200)).json()).total, 2);
    await guest.req(ownedShare.path, 404);
    await guest.req(foreignShare.path, 200);
    const metadata = await (await admin.req('/api/admin/metadata?q=' + encodeURIComponent('初版验证流程'), 200)).json();
    assert(metadata.items.every(item => !('xml' in item) && !('content' in item)));
    const parallel = await Promise.all([
        user.req(`${path}/content?version=1`, null, 'PUT', Buffer.from(xml)),
        second.req(`${path}/content?version=1`, null, 'PUT', Buffer.from(xml))
    ]);
    assert.deepEqual(parallel.map(r => r.status).sort(), [200, 409]);
    const historical = Buffer.from(xml.replace('验证节点', '版本十节点'));
    for (let version = 2; version <= 21; version++) await user.req(`${path}/content?version=${version}`, 200, 'PUT',
        version === 9 ? historical : Buffer.from(xml));
    const versions = await (await user.req(`${path}/versions`, 200)).json();
    assert.equal(versions.length, 20);
    assert.equal(versions.at(-1).number, 3);
    const rollback = await (await user.req(`${path}/versions/10/rollback`, 200, 'POST', { version: 22 })).json();
    assert.equal(rollback.version, 23);
    for (const suffix of ['', '?number=10']) {
        const snapshot = await user.req(`${path}/content${suffix}`, 200);
        assert.deepEqual(Buffer.from(await snapshot.arrayBuffer()), historical);
    }
    const form = new FormData();
    form.append('file', new Blob([raw]), '原始字节.drawio');
    const imported = await (await user.req('/api/diagrams/import', 200, 'POST', form)).json();
    const downloaded = await user.req(`/api/diagrams/${imported.id}/content?download=true`, 200);
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), raw);
    const large = Buffer.from(xml.replace('</root>', '</root>' +
        '<!--' + 'x'.repeat(5 * 1024 * 1024 - Buffer.byteLength(xml) - 7) + '-->'));
    assert.equal(large.length, 5 * 1024 * 1024);
    await user.req(`/api/diagrams/${imported.id}/content?version=1`, 200, 'PUT', large);
    const roundtrip = await user.req(`/api/diagrams/${imported.id}/content?download=true`, 200);
    assert.deepEqual(Buffer.from(await roundtrip.arrayBuffer()), large);
    await user.req(`/api/diagrams/${imported.id}/content?version=2`, 413, 'PUT', Buffer.concat([large, Buffer.from(' ')]));
    console.log('Data integrity: 5 MiB opaque roundtrip and oversize rejection passed.');
    const noCsrf = await fetch(origin + '/api/diagrams', { method: 'POST',
        headers: { Cookie: [...user.cookies].map(([key, value]) => `${key}=${value}`).join('; '),
            'Content-Type': 'application/json' }, body: JSON.stringify({ title: '缺少请求凭据' }) });
    assert.equal(noCsrf.status, 400);
    await admin.req('/api/admin/metadata', 200);
    await admin.req(`${path}/content`, 404);
    await admin.req(`${path}/versions`, 404);
    assert([403, 404].includes((await admin.req(`${path}/content?download=true`, null)).status));
    const share = await (await user.req(`${path}/share`, 200, 'POST', { hours: 1 })).json();
    const publicPath = '/api/public/' + share.path.split('/').at(-1);
    await guest.req(share.path, 200);
    const publicResponse = await guest.req(publicPath, 200);
    assert.equal(publicResponse.headers.get('cache-control'), 'no-store');
    await guest.req(publicPath, 204, 'HEAD');
    const linkStatus = await (await user.req(`${path}/share`, 200)).json();
    assert.equal(linkStatus.status, 'active');
    assert.equal(linkStatus.visits, 1);
    await guest.req('/api/public/' + 'F'.repeat(64), 404);
    await guest.req('/api/diagrams', 401, 'POST', { title: '匿名写入' });
    await admin.req(publicPath, 403);
    console.log('API: role boundaries, concurrent save, version retention, rollback, raw import and download, and valid anonymous sharing passed.');

    const profile = resolve('.verification', `edge-${randomUUID()}`);
    const downloads = resolve(profile, 'downloads');
    mkdirSync(downloads, { recursive: true });
    browser = spawn(browserExe, [
        '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run',
        '--disable-background-networking', '--disable-extensions', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--window-size=1366,768', 'about:blank'
    ], { windowsHide: true, stdio: 'ignore' });
    const endpointFile = resolve(profile, 'DevToolsActivePort');
    await until(() => existsSync(endpointFile), 'Edge DevTools start');
    const [port, endpoint] = readFileSync(endpointFile, 'utf8').trim().split(/\r?\n/);
    socket = new WebSocket(`ws://127.0.0.1:${port}${endpoint}`);
    await new Promise((ok, fail) => { socket.onopen = ok; socket.onerror = fail; });
    const pending = new Map();
    const requests = new Set();
    const responses = new Map();
    const executionContexts = new Map();
    const logs = [];
    let seq = 0;
    socket.onmessage = event => {
        const message = JSON.parse(event.data);
        if (message.id) {
            const request = pending.get(message.id);
            pending.delete(message.id);
            if (message.error) request.reject(new Error(message.error.message));
            else request.resolve(message.result);
        }
        if (message.method === 'Network.requestWillBeSent') requests.add(message.params.request.url);
        if (message.method === 'Network.responseReceived') responses.set(message.params.response.url, message.params.response.status);
        if (message.method === 'Runtime.executionContextCreated') executionContexts.set(message.params.context.id, message.params.context.auxData);
        if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error' &&
            !message.params.entry.text.startsWith('Permissions policy violation: focus-without-user-activation'))
            logs.push(message.params.entry.text);
    };
    function cdp(method, params = {}, sessionId) {
        const id = ++seq;
        return new Promise((resolve, reject) => {
            pending.set(id, { resolve, reject });
            socket.send(JSON.stringify({ id, method, params, sessionId }));
        });
    }
    const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
    await cdp('Network.enable', {}, sessionId);
    await cdp('Log.enable', {}, sessionId);
    await cdp('Runtime.enable', {}, sessionId);
    await cdp('Page.enable', {}, sessionId);
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768,
        screenWidth: 1366, screenHeight: 768, deviceScaleFactor: 1, mobile: false }, sessionId);
    await cdp('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
    async function evalJs(expression) {
        const reply = await cdp('Runtime.evaluate', { expression, returnByValue: true }, sessionId);
        if (reply.exceptionDetails) throw new Error(`Browser expression failed: ${expression}. ${reply.exceptionDetails.exception?.description ?? 'Browser error'}`);
        return reply.result.value;
    }
    screenshot = async file => {
        const result = await cdp('Page.captureScreenshot', { format: 'png' }, sessionId);
        writeFileSync(resolve('.verification', file), Buffer.from(result.data, 'base64'));
    };
    await cdp('Page.navigate', { url: origin + share.path }, sessionId);
    await until(() => evalJs(`document.querySelector('#canvas iframe') && document.querySelector('#title')?.textContent === '初版验证流程'`), 'share shell');
    await until(async () => (await cdp('Target.getTargets')).targetInfos.some(info => info.url.startsWith(editorOrigin + '/viewer.html')) ||
        [...responses.keys()].some(url => url.startsWith(editorOrigin + '/viewer.html')), 'share viewer load');
    assert([...responses].some(([url, status]) => url.startsWith(editorOrigin + '/viewer.html') && status === 200),
        `Share viewer response failed: ${JSON.stringify([...responses].filter(([url]) => url.includes('viewer.html')))}`);
    await sleep(600);
    await screenshot('share.png');
    await user.req(`${path}/share`, 204, 'DELETE');
    await guest.req(share.path, 404);
    await guest.req(publicPath, 404);
    await guest.req(publicPath, 404, 'HEAD');
    await until(() => evalJs(`!document.querySelector('#canvas iframe') && document.querySelector('#status')?.textContent.includes('失效')`), 'revoked view removed', 5000);
    const expiry = await (await user.req(`${path}/share`, 200, 'POST', { expiresAt: new Date(Date.now() + 3000).toISOString() })).json();
    const expiring = '/api/public/' + expiry.path.split('/').at(-1);
    await guest.req(expiring, 200);
    await until(async () => (await guest.req(expiring, null, 'HEAD')).status === 404, 'real-time expiry', 6500);
    console.log('Security: anonymous write denied, invalid token denied, revoke and actual expiry passed.');
    await cdp('Page.navigate', { url: origin }, sessionId);
    await until(() => evalJs(`document.querySelector('#login')?.hidden === false`), 'login UI');
    assert(await evalJs(`document.querySelector('#register-account')?.textContent === '注册账号'`));
    await evalJs(`document.querySelector('#register-account').click()`);
    await until(() => evalJs("document.querySelector('#modal[open] input[name=confirmPassword]') !== null"), 'self-registration form');
    const browserRegistrationName = `browser-${randomUUID().slice(0, 8)}`;
    await evalJs(`(() => { const f=document.querySelector('#modal form'); f.elements.namedItem('name').value=${JSON.stringify(browserRegistrationName)}; f.elements.namedItem('password').value='Browser-Register-42'; f.elements.namedItem('confirmPassword').value='Browser-Register-42'; f.requestSubmit(); })()`);
    await until(() => evalJs(`!document.querySelector('#modal').open && document.querySelector('#login-form input[name=name]').value === ${JSON.stringify(browserRegistrationName)}`), 'registration completion');
    assert(await evalJs(`document.querySelector('#login-message').textContent === '注册成功，请登录。'`));
    assert(await evalJs(`document.querySelector('#login-form input[name=password]').type === 'password'`));
    assert(await evalJs(`document.querySelectorAll('#login-form .password-visibility-toggle').length === 1`));
    assert(await evalJs(`document.querySelector('#login-form .password-visibility-toggle').textContent.trim() === ''`));
    await evalJs(`document.querySelector('#login-form .password-visibility-toggle').click()`);
    assert(await evalJs(`document.querySelector('#login-form input[name=password]').type === 'text'`));
    await evalJs(`document.querySelector('#login-form .password-visibility-toggle').click()`);
    assert(await evalJs(`document.querySelector('#login-form input[name=password]').type === 'password'`));
    await evalJs(`(() => { const f=document.querySelector('#login-form'); f.elements.namedItem("name").value=${JSON.stringify(name)}; f.elements.namedItem("password").value=${JSON.stringify(pass)}; f.requestSubmit(); })()`);
    await until(() => evalJs(`document.querySelector('.file-grid')?.textContent.includes('初版验证流程')`), 'diagram card UI');
    await evalJs(`document.querySelector('#change-password').click()`);
    await until(() => evalJs("document.querySelector('#modal[open] input[name=confirmPassword]') !== null"), 'password confirmation field');
    assert(await evalJs(`document.querySelectorAll('#modal .password-visibility-toggle').length === 3`));
    await evalJs(`document.querySelector('#modal .password-visibility-toggle').click()`);
    assert(await evalJs(`document.querySelector('#modal input[name=current]').type === 'text'`));
    await evalJs(`document.querySelector('#modal .password-visibility-toggle').click()`);
    assert(await evalJs(`document.querySelector('#modal input[name=current]').type === 'password'`));
    await evalJs(`(() => { const f=document.querySelector('#modal form'); f.elements.namedItem('current').value=${JSON.stringify(pass)}; f.elements.namedItem('password').value='Test-Password-987'; f.elements.namedItem('confirmPassword').value='Test-Password-978'; f.requestSubmit(); })()`);
    await until(() => evalJs(`document.querySelector('#modal [role=alert]')?.textContent === '两次输入的新密码不一致。'`), 'friendly password mismatch feedback');
    await evalJs(`Array.from(document.querySelectorAll('#modal button')).find(button=>button.textContent==='取消').click()`);
    assert(await evalJs(`document.querySelector('#sidebar-toggle')?.getAttribute('aria-expanded') === 'true'`));
    assert(await evalJs(`Array.from(document.querySelectorAll('#navigation button')).some(button=>button.textContent==='我的收藏')`));
    await evalJs(`Array.from(document.querySelectorAll('.file-card')).find(card=>card.textContent.includes('初版验证流程')).querySelector('.file-card-favorite').click()`);
    await until(() => evalJs(`Array.from(document.querySelectorAll('.file-card')).find(card=>card.textContent.includes('初版验证流程'))?.querySelector('.file-card-favorite')?.getAttribute('aria-pressed') === 'true'`), 'favorite diagram from card');
    await evalJs(`Array.from(document.querySelectorAll('#navigation button')).find(button=>button.textContent==='我的收藏').click()`);
    await until(() => evalJs(`document.querySelector('.file-grid')?.textContent.includes('初版验证流程')`), 'favorite diagrams page');
    assert(await evalJs(`!document.querySelector('.file-grid')?.textContent.includes('模板')`));
    await evalJs(`Array.from(document.querySelectorAll('.file-card')).find(card=>card.textContent.includes('初版验证流程')).querySelector('.file-card-favorite').click()`);
    await until(() => evalJs(`document.querySelector('.empty')?.textContent === '暂无收藏的流程图。'`), 'remove favorite diagram');
    await evalJs(`Array.from(document.querySelectorAll('#navigation button')).find(button=>button.textContent==='我的文件').click()`);
    await until(() => evalJs(`document.querySelector('.file-grid')?.textContent.includes('初版验证流程')`), 'return to my files');
    await evalJs(`document.querySelector('#sidebar-toggle').click()`);
    assert(await evalJs(`document.querySelector('#shell').classList.contains('sidebar-collapsed')`));
    assert(await evalJs(`document.querySelector('#sidebar-toggle span').textContent === '›'`));
    await evalJs(`document.querySelector('#sidebar-toggle').click()`);
    assert(await evalJs(`!document.querySelector('#shell').classList.contains('sidebar-collapsed')`));
    assert(await evalJs(`document.querySelector('#sidebar-toggle span').textContent === '‹'`));
    assert(await evalJs(`localStorage.getItem('cloneprocess-sidebar-collapsed') === 'false'`));
    assert(await evalJs(`document.querySelector('#workspace-query').placeholder === '搜索我的流程图'`));
    assert(await evalJs(`!Array.from(document.querySelectorAll('#navigation button')).some(button=>button.textContent.trim()==='全局搜索')`));
    assert(await evalJs(`document.querySelector('.file-card .card-hover-tools .card-quick-export') !== null`));
    await evalJs(`Array.from(document.querySelectorAll('#navigation button')).find(button=>button.textContent==='回收站').click()`);
    assert(await evalJs(`Array.from(document.querySelectorAll('.page-head button')).some(button=>button.textContent==='清空回收站')`));
    await evalJs(`window.__confirmCount=0; window.confirm=()=>{window.__confirmCount++;return true}; Array.from(document.querySelectorAll('.page-head button')).find(button=>button.textContent==='清空回收站').click()`);
    await until(() => evalJs(`window.__confirmCount === 2`), 'two clear-trash confirmations');
    await until(() => evalJs(`document.querySelector('.trash-empty .icon-trash') !== null`), 'trash empty illustration after clear');
    await evalJs(`Array.from(document.querySelectorAll('#navigation button')).find(button=>button.textContent==='我的文件').click()`);
    await until(() => evalJs(`document.querySelector('.file-grid')?.textContent.includes('初版验证流程')`), 'return to my files from trash');
    await evalJs(`document.querySelector('[aria-label="切换视图"]').click()`);
    await evalJs(`Array.from(document.querySelectorAll('.layout-menu button')).find(b => b.textContent.includes('列表视图')).click()`);
    await until(() => evalJs(`document.querySelector('#main table')?.textContent.includes('初版验证流程')`), 'diagram list UI');
    assert(await evalJs(`Array.from(document.querySelectorAll('#main th')).map(th=>th.textContent).join('|') === '文件名|拥有者|修改时间|操作'`));
    assert(await evalJs('innerWidth === 1366 && document.documentElement.scrollWidth <= innerWidth'));
    await screenshot('workspace-list.png');
    await evalJs(`document.querySelector('[aria-label="切换视图"]').click()`);
    await evalJs(`Array.from(document.querySelectorAll('.layout-menu button')).find(b => b.textContent.includes('卡片视图')).click()`);
    await until(() => evalJs(`Boolean(document.querySelector('.file-grid .file-card'))`), 'card view');
    await until(() => evalJs(`document.querySelectorAll('.file-cover iframe').length > 0`), 'diagram card previews');
    await sleep(900);
    await evalJs(`Array.from(document.querySelectorAll('.file-card .card-select')).slice(0,2).forEach(control=>control.click())`);
    await until(() => evalJs(`document.querySelector('.selection-toolbar')?.textContent.includes('已选择 2 项')`), 'multi-select toolbar');
    assert(await evalJs(`Array.from(document.querySelectorAll('.selection-toolbar button')).some(button=>button.textContent==='移入回收站')`));
    await evalJs(`Array.from(document.querySelectorAll('.selection-toolbar button')).find(button=>button.textContent==='取消选择').click()`);
    assert(await evalJs(`document.querySelector('.selection-toolbar').hidden`));
    const cardExportsBefore = readdirSync(downloads).filter(file => file.endsWith('.png')).length;
    await evalJs(`(() => { const card=Array.from(document.querySelectorAll('.file-card')).find(element=>element.textContent.includes('初版验证流程')); card.dispatchEvent(new PointerEvent('pointerenter')); })()`);
    assert(await evalJs(`document.querySelector('.file-card.is-hovered .card-hover-tools') !== null`));
    assert(await evalJs(`getComputedStyle(document.querySelector('.file-card.is-hovered .file-name')).transform !== 'none'`));
    await evalJs(`Array.from(document.querySelectorAll('.file-card')).find(card=>card.textContent.includes('初版验证流程')).querySelector('.card-quick-export').click()`);
    await until(() => readdirSync(downloads).filter(file => file.endsWith('.png')).length > cardExportsBefore, 'card quick PNG export');
    await until(() => evalJs(`document.querySelector('.file-grid')?.textContent.includes('初版验证流程')`), 'return after card quick export');
    for (const file of readdirSync(downloads).filter(file => file.endsWith('.png'))) unlinkSync(resolve(downloads, file));
    await screenshot('workspace-grid.png');
    await evalJs(`Array.from(document.querySelectorAll('.file-card')).find(card => card.textContent.includes('初版验证流程')).querySelector('summary').click()`);
    assert(await evalJs(`Boolean(document.querySelector('.file-card .menu[open]'))`));
    await evalJs(`document.querySelector('[aria-label="切换视图"]').click()`);
    await evalJs(`Array.from(document.querySelectorAll('.layout-menu button')).find(b => b.textContent.includes('列表视图')).click()`);
    await evalJs(`document.querySelector('#new-diagram-menu').click()`);
    await until(() => evalJs(`document.querySelector('#modal[open] input[name=title]') !== null`), 'new diagram form');
    await evalJs(`(() => { const f=document.querySelector('#modal form'); f.elements.namedItem("title").value='首图可用性验证'; f.querySelector('button[type=submit]').click(); })()`);
    await until(() => evalJs(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent === '保存' && !b.disabled)`), 'new diagram editor');
    const editorFrame = await until(async () => {
        const tree = await cdp('Page.getFrameTree', {}, sessionId);
        const find = node => node.frame.url.startsWith(editorOrigin + '/index.html') ? node.frame :
            node.childFrames?.map(find).find(Boolean);
        const frame = find(tree.frameTree);
        const context = frame && [...executionContexts].find(([, info]) => info?.frameId === frame.id && info.isDefault);
        const response = [...responses].find(([url]) => url.startsWith(editorOrigin + '/index.html'));
        if (!frame && response && response[1] !== 200)
            throw new Error(`Editor page returned ${response[1]} at ${response[0]}`);
        return context ? { contextId: context[0] } : null;
    }, 'draw.io iframe context');
    async function evalFrame(expression) {
        const reply = await cdp('Runtime.evaluate', { returnByValue: true, expression,
            contextId: editorFrame.contextId }, sessionId);
        if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description ?? 'Editor frame error');
        return reply.result.value;
    }
    assert(await evalJs(`document.querySelectorAll('.editor-rail button').length === 2`));
    assert(await evalFrame(`document.querySelectorAll('.cpo-panel-tabs button').length === 2`));
    assert(await evalFrame(`Menus.prototype.hiddenMenuItems?.insertAdvanced === true`));
    assert(await evalFrame(`Array.from(document.querySelectorAll('.cpo-panel-tabs button')).some(button => button.textContent === '图形库')`));
    assert(await evalFrame(`Array.from(document.querySelectorAll('.cpo-panel-tabs button')).some(button => button.textContent === '我的组件')`));
    assert(await evalFrame(`Array.from(document.querySelectorAll('.geMenubar')).some(menu=>menu.textContent.trim()==='文件编辑选择查看插入画布排列')`));
    await evalJs(`document.querySelector('.editor-rail [aria-label="图形库"]').click()`);
    await until(() => evalFrame(`document.querySelector('.geSidebarContainer:not(.geFormatContainer)').getBoundingClientRect().right < 10`), 'shape library collapse');
    await evalJs(`document.querySelector('.editor-rail [aria-label="图形库"]').click()`);
    await until(() => evalFrame(`document.querySelector('.geSidebarContainer:not(.geFormatContainer)').getBoundingClientRect().right > 100`), 'shape library restore');
    assert(await evalFrame(`document.querySelector('.cpo-panel-tabs button[aria-pressed="true"]')?.textContent === '图形库'`));
    await evalJs(`document.querySelector('.editor-rail [aria-label="我的组件"]').click()`);
    await until(() => evalFrame(`document.querySelector('.cpo-panel-tabs button[aria-pressed="true"]')?.textContent === '我的组件'`), 'my components panel');
    await evalJs(`document.querySelector('.editor-rail [aria-label="我的组件"]').click()`);
    await until(() => evalFrame(`document.querySelector('.cpo-panel-tabs button[aria-pressed="true"]')?.textContent === '图形库'`), 'shape panel restore');
    const shape = await until(async () => {
        const reply = await cdp('Runtime.evaluate', { returnByValue: true, expression: `(() => {
            const sidebar = document.querySelector('.geSidebarContainer:not(.geFormatContainer)');
            const format = document.querySelector('.geFormatContainer');
            if (!sidebar || !format || sidebar.offsetWidth < 100 ||
                getComputedStyle(sidebar).transform !== 'none') return null;
            const element = Array.from(sidebar.querySelectorAll('.geItem')).find(el => el.getBoundingClientRect().width > 10 && el.querySelector('svg'));
            if (!element) return null;
            const rect = element.getBoundingClientRect();
            const x = rect.x + rect.width / 2;
            const y = rect.y + rect.height / 2;
            return element.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
        })()`, contextId: editorFrame.contextId }, sessionId);
        return reply.result.value;
    }, 'bundled shape palette');
    const frameBox = await evalJs(`(() => { const r=document.querySelector('#main iframe').getBoundingClientRect(); return {x:r.x,y:r.y}; })()`);
    const point = { x: frameBox.x + shape.x, y: frameBox.y + shape.y };
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 }, sessionId);
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 }, sessionId);
    await until(() => evalJs(`document.querySelector('.editor-top')?.textContent.includes('有未保存的修改')`), 'drawing a shape updates canvas');
    await evalJs(`Array.from(document.querySelectorAll('button')).find(b => b.textContent === '保存').click()`);
    await until(() => evalJs(`document.querySelector('.editor-top')?.textContent.includes('已保存 v2')`), 'first diagram save');
    console.log('Usability: opened a new diagram, drew a shape and saved in four clicks plus title entry.');
    const firstList = await (await user.req('/api/diagrams?q=' + encodeURIComponent('首图可用性验证'), 200)).json();
    const firstId = firstList.items[0].id;
    await second.req(`/api/diagrams/${firstId}/content?version=2`, 200, 'PUT', Buffer.from(xml));
    await evalJs(`Array.from(document.querySelectorAll('button')).find(b => b.textContent === '保存').click()`);
    await until(() => evalJs(`document.querySelector('#modal[open] h2')?.textContent === '发现新的版本'`), 'visible save conflict');
    await screenshot('conflict.png');
    await evalJs(`Array.from(document.querySelectorAll('#modal button')).find(b => b.textContent === '确认覆盖').click()`);
    await until(() => evalJs(`document.querySelector('.editor-top')?.textContent.includes('已保存 v4')`), 'confirmed overwrite');
    await evalJs(`Array.from(document.querySelectorAll('button')).find(b => b.textContent === '返回列表').click()`);
    await until(() => evalJs(`document.querySelector('#main table')?.textContent.includes('初版验证流程')`), 'return from first diagram');
    await evalJs(`Array.from(document.querySelectorAll('tr')).find(r => r.textContent.includes('初版验证流程')).querySelector('button').click()`);
    await until(() => evalJs(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent === '保存' && !b.disabled)`), 'draw.io handshake');
    assert(await evalJs('document.documentElement.scrollWidth <= innerWidth'));
    await sleep(1100); await screenshot('editor.png');
    await evalJs(`Array.from(document.querySelectorAll('button')).find(b => b.textContent === '保存').click()`);
    await until(() => evalJs(`document.querySelector('.editor-top')?.textContent.includes('已保存 v24')`), 'draw.io save');
    for (const file of readdirSync(downloads).filter(file => /\.(png|svg)$/i.test(file))) unlinkSync(resolve(downloads, file));
    for (const format of ['PNG', 'SVG']) {
        await evalJs(`Array.from(document.querySelectorAll('.editor-actions summary')).find(summary => summary.textContent === '导出').click()`);
        await evalJs(`Array.from(document.querySelectorAll('button')).find(b => b.textContent === '导出 ${format}').click()`);
        try {
            await until(() => readdirSync(downloads).some(file => file.endsWith('.' + format.toLowerCase())),
                format + ' browser download');
        } catch (error) {
            const status = await evalJs(`({toast:document.querySelector('#toast')?.textContent, editor:document.querySelector('.editor-top')?.textContent, exports:Array.from(document.querySelectorAll('.editor-actions summary')).map(x=>x.textContent)})`);
            throw new Error(`${error.message}. Browser status ${JSON.stringify(status)}`);
        }
    }
    const files = readdirSync(downloads);
    assert.equal(readFileSync(resolve(downloads, files.find(file => file.endsWith('.png')))).subarray(1, 4).toString(), 'PNG');
    assert.match(readFileSync(resolve(downloads, files.find(file => file.endsWith('.svg'))), 'utf8'), /<svg[ >]/);
    console.log('Edge: login, document list, local draw.io load/save, PNG download and SVG download passed.');
    const external = [...requests].filter(url => /^https?:/.test(url) && !url.startsWith(origin) && !url.startsWith(editorOrigin));
    assert.deepEqual(external, []);
    console.log('Page external HTTP requests:', external.length);
    const unexpectedLogs = logs.filter(log => !/404 \(Not Found\)|409 \(Conflict\)/.test(log));
    assert.deepEqual(unexpectedLogs, []);

    await evalJs(`Array.from(document.querySelectorAll('button')).find(b => b.textContent === '返回列表').click()`);
    assert(await evalJs(`document.querySelector('#navigation .tree-label')?.textContent === '我的文件'`));
    await evalJs(`document.querySelector('.tree-disclosure').click()`);
    assert(await evalJs(`document.querySelector('.tree-disclosure')?.getAttribute('aria-expanded') === 'false'`));
    await evalJs(`document.querySelector('.tree-disclosure').click()`);
    await evalJs(`document.querySelector('#sidebar-create .create-menu summary').click()`);
    await evalJs(`document.querySelector('#new-folder').click()`);
    await until(() => evalJs(`document.querySelector('#modal[open] input[name=name]') !== null`), 'folder dialog');
    await evalJs(`(() => { const f=document.querySelector('#modal form'); f.elements.namedItem("name").value='界面验证文件夹'; f.requestSubmit(); })()`);
    await until(() => evalJs(`Array.from(document.querySelectorAll('.tree-folder')).some(e => e.textContent === '界面验证文件夹')`), 'folder tree UI');
    await evalJs(`document.querySelector('#navigation [data-page="diagrams"]').click()`);
    await until(() => evalJs(`Array.from(document.querySelectorAll('.folder-card')).some(card=>card.textContent.includes('界面验证文件夹'))`), 'folder card in root workspace');
    assert(await evalJs(`!Array.from(document.querySelectorAll('#navigation button')).some(button=>button.textContent.trim()==='最近')`));
    const uiFolderId = await evalJs(`Array.from(document.querySelectorAll('.tree-folder')).find(button=>button.textContent==='界面验证文件夹').dataset.folderId`);
    await user.req('/api/diagrams', 200, 'POST', { title: '仅在子文件夹显示的流程图', folderId: uiFolderId });
    await evalJs(`document.querySelector('#navigation [data-page="diagrams"]').click()`);
    await until(() => evalJs(`Boolean(document.querySelector('.diagram-results')) && !document.querySelector('#main')?.textContent.includes('仅在子文件夹显示的流程图')`), 'root excludes nested diagram');
    await evalJs(`(() => { const input=document.querySelector('#workspace-query'); input.value='仅在子文件夹显示'; document.querySelector('#workspace-search').requestSubmit(); })()`);
    await until(() => evalJs(`document.querySelector('#main h1')?.textContent === '我的文件' && document.querySelector('.diagram-results')?.textContent.includes('仅在子文件夹显示的流程图')`), 'my files search includes matching nested diagram');
    assert(await evalJs(`document.querySelector('.folder-grid') === null`));
    await evalJs(`(() => { const input=document.querySelector('#workspace-query'); input.value=''; document.querySelector('#workspace-search').requestSubmit(); })()`);
    await until(() => evalJs(`document.querySelector('.folder-grid') !== null && !document.querySelector('#main')?.textContent.includes('仅在子文件夹显示的流程图')`), 'cleared search returns to root folder listing');
    await evalJs(`Array.from(document.querySelectorAll('.folder-card')).find(card=>card.textContent.includes('界面验证文件夹')).click()`);
    await until(() => evalJs(`document.querySelector('.workspace-breadcrumb')?.textContent.includes('界面验证文件夹')`), 'folder breadcrumb navigation');
    assert(await evalJs(`document.querySelector('.folder-grid') === null`));
    await until(() => evalJs(`document.querySelector('#main')?.textContent.includes('仅在子文件夹显示的流程图')`), 'nested diagram visible inside its folder');
    await evalJs(`document.querySelector('.workspace-breadcrumb .breadcrumb-link').click()`);
    await until(() => evalJs(`document.querySelector('.folder-grid') !== null`), 'return to root folder cards');
    await evalJs(`(() => { const row=Array.from(document.querySelectorAll('.tree-folder-row')).find(e=>e.textContent.includes('界面验证文件夹')); row.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:260,clientY:240})); })()`);
    await until(() => evalJs(`Boolean(document.querySelector('#folder-context-menu'))`), 'folder context menu');
    await evalJs(`Array.from(document.querySelectorAll('#folder-context-menu button')).find(b => b.textContent === '在此文件夹中新建流程图').click()`);
    await until(() => evalJs(`document.querySelector('#modal[open] select[name=folderId]')?.value === document.querySelector('.tree-folder').dataset.folderId`), 'create diagram in folder');
    await evalJs(`document.querySelector('#modal button:not([type=submit])').click()`);
    await evalJs(`document.querySelector('[aria-label="筛选"]').click()`);
    assert(await evalJs(`Boolean(document.querySelector('.date-filter[open] .filter-menu'))`));
    await evalJs(`document.querySelector('[aria-label="排序"]').click()`);
    assert(await evalJs(`Boolean(document.querySelector('.workspace-tools .sort-menu select'))`));
    await evalJs(`document.querySelector('[aria-label="切换视图"]').click()`);
    assert(await evalJs(`document.querySelectorAll('.workspace-tools .layout-menu button').length === 2`));
    await evalJs(`document.querySelector('[aria-label="筛选"]').click()`);
    await screenshot('folders-v2.png');
    await evalJs(`Array.from(document.querySelectorAll('button')).find(b => b.textContent === '与我共享').click()`);
    await until(() => evalJs(`document.querySelector('#main')?.textContent.includes('暂无共享给你的流程图')`), 'shared empty state');
    await evalJs(`document.querySelector('#logout').click()`);
    await until(() => evalJs(`document.querySelector('#login')?.hidden === false`), 'browser logout');
    await evalJs(`(() => { const f=document.querySelector('#login-form'); f.elements.namedItem("name").value='admin'; f.elements.namedItem("password").value=${JSON.stringify(pass)}; f.requestSubmit(); })()`);
    await until(() => evalJs(`Array.from(document.querySelectorAll('button')).some(b => b.textContent === '角色与权限')`), 'admin navigation');
    await evalJs(`document.querySelector('#navigation [data-page="diagrams"]').click()`);
    await until(() => evalJs(`Array.from(document.querySelectorAll('.file-name')).some(button=>button.textContent==='管理员界面版本入口验证')`), 'admin-owned diagram list');
    await evalJs(`Array.from(document.querySelectorAll('.file-name')).find(button=>button.textContent==='管理员界面版本入口验证').click()`);
    await until(() => evalJs(`document.querySelector('.editor-top')?.textContent.includes('管理员界面版本入口验证')`), 'admin-owned diagram editor');
    assert(await evalJs(`Array.from(document.querySelectorAll('.editor-actions button')).some(button=>button.textContent==='版本')`));
    await evalJs(`Array.from(document.querySelectorAll('.editor-actions button')).find(button=>button.textContent==='版本').click()`);
    await until(() => evalJs(`document.querySelector('#modal[open] h2')?.textContent === '版本历史'`), 'admin-owned version history UI');
    assert(await evalJs(`document.querySelector('.history')?.textContent.includes('v2')`));
    await evalJs(`Array.from(document.querySelectorAll('#modal button')).find(button=>button.textContent==='关闭').click()`);
    await evalJs(`Array.from(document.querySelectorAll('button')).find(button => button.textContent === '返回列表').click()`);
    await until(() => evalJs(`document.querySelector('#main') !== null`), 'return to admin workspace');
    await evalJs(`Array.from(document.querySelectorAll('button')).find(b => b.textContent === '角色与权限').click()`);
    await until(() => evalJs(`document.querySelector('#main table')?.textContent.includes('转交所有权')`), 'role matrix UI');
    assert(await evalJs(`document.querySelector('#main table').textContent.includes('通过链接浏览')`));
    assert(await evalJs(`document.querySelectorAll('#main table input[type=checkbox]').length === 33`));
    await screenshot('roles-v2.png');
    await evalJs(`Array.from(document.querySelectorAll('button')).find(b => b.textContent === '用户管理').click()`);
    await until(() => evalJs(`document.querySelector('#main table')?.textContent.includes('已停用') || document.querySelector('#main table')?.textContent.includes('账号设置')`), 'account management UI');
    await evalJs(`Array.from(document.querySelectorAll('button')).find(b => b.textContent === '操作日志').click()`);
    await until(() => evalJs(`document.querySelector('#main table')?.textContent.includes('登录')`), 'audit log UI');
    console.log('Edge v2: folder creation and shared empty state, role matrix, account management and audit UI passed.');

    if (process.env.CLONE_TEST_PERFORMANCE === '1') {
        const perfName = `perf-${randomUUID().slice(0, 8)}`;
        const perf = client();
        await admin.req('/api/admin/users', 204, 'POST', { name: perfName, password: pass });
        await perf.login(perfName, pass);
        for (let offset = 0; offset < 1000; offset += 10) await Promise.all(
            Array.from({ length: 10 }, (_, i) => perf.req('/api/diagrams', 200, 'POST', { title: `性能验证 ${offset + i}` })));
        await evalJs(`document.querySelector('#logout').click()`);
        await until(() => evalJs(`document.querySelector('#login')?.hidden === false`), 'performance login ready');
        await evalJs(`(() => { const f=document.querySelector('#login-form'); f.elements.namedItem("name").value=${JSON.stringify(perfName)}; f.elements.namedItem("password").value=${JSON.stringify(pass)}; f.requestSubmit(); })()`);
        await until(() => evalJs(`document.querySelector('#main .pagination')?.textContent.includes('1000')`), '1000 diagram list');
        const timing = await cdp('Runtime.evaluate', { awaitPromise: true, returnByValue: true, expression: `(async () => {
            const durations = [];
            for (let i = 0; i < 20; i++) {
                const start = performance.now();
                await new Promise(resolve => {
                    const main = document.querySelector('#main');
                    const observer = new MutationObserver(() => {
                        if (main.querySelectorAll('tbody tr').length === 20 && main.querySelector('.pagination')?.textContent.includes('1000')) {
                            observer.disconnect();
                            requestAnimationFrame(() => requestAnimationFrame(resolve));
                        }
                    });
                    observer.observe(main, { childList: true, subtree: true });
                    document.querySelector('#navigation [data-page="diagrams"]').click();
                });
                durations.push(performance.now() - start);
            }
            return durations.sort((a,b) => a-b).map(n => Math.round(n));
        })()` }, sessionId);
        const sorted = timing.result.value;
        assert(Array.isArray(sorted) && sorted.length === 20);
        assert(sorted[18] <= 2000, `P95 ${sorted[18]} ms exceeds 2000 ms`);
        console.log('Performance: 1000 diagrams, 20 browser renders, P95=' + sorted[18] + ' ms, max=' + sorted[19] + ' ms.');
    }

    await user.req(`${path}/share`, 204, 'DELETE');
    await guest.req(share.path, 404);
    await guest.req(publicPath, 404);
    await user.req(path, 204, 'DELETE');
    await user.req(`${path}/content`, 404);
    await user.req(`${path}/restore`, 204, 'POST');
    await user.req(`${path}/content`, 200);
    const trashItems = await Promise.all(['待清空回收站甲', '待清空回收站乙'].map(async title =>
        (await user.req('/api/diagrams', 200, 'POST', { title })).json()));
    for (const item of trashItems) await user.req(`/api/diagrams/${item.id}`, 204, 'DELETE');
    assert.equal((await (await user.req('/api/diagrams?trash=true', 200)).json()).total, 2);
    await user.req('/api/trash', 400, 'DELETE');
    const clearedTrash = await (await user.req('/api/trash?confirmed=true', 200, 'DELETE')).json();
    assert.equal(clearedTrash.deleted, 2);
    assert.equal((await (await user.req('/api/diagrams?trash=true', 200)).json()).total, 0);

    const collaboratorName = `editor-${randomUUID().slice(0, 8)}`;
    const collaborator = client();
    await admin.req('/api/admin/users', 204, 'POST', { name: collaboratorName, password: pass });
    await collaborator.login(collaboratorName, pass);
    const [account] = (await (await admin.req('/api/admin/users?q=' + collaboratorName, 200)).json()).items;
    const folder = await (await user.req('/api/folders', 200, 'POST', { name: '项目-' + randomUUID() })).json();
    const renamedFolder = '验收-' + randomUUID();
    await user.req(`/api/folders/${folder.id}`, 204, 'PUT', { name: renamedFolder });
    const folders = await (await user.req('/api/folders', 200)).json();
    assert(folders.some(item => item.id === folder.id && item.name === renamedFolder));
    const inFolder = await (await user.req('/api/diagrams', 200, 'POST', { title: '目录新建', folderId: folder.id })).json();
    await user.req(`/api/diagrams/${inFolder.id}/folder`, 204, 'PUT', { folderId: null });
    await user.req(`/api/diagrams/${inFolder.id}/title`, 204, 'PUT', { title: '改名完成' });
    const renamedList = await (await user.req('/api/diagrams?sort=title&q=' + encodeURIComponent('改名完成'), 200)).json();
    assert.deepEqual(renamedList.items.map(item => [item.id, item.folderId]), [[inFolder.id, null]]);
    await user.req(`${path}/folder`, 204, 'PUT', { folderId: folder.id });
    await collaborator.req('/api/diagrams', 404, 'POST', { title: '错误归属测试', folderId: folder.id });
    const defaultRootList = await (await user.req('/api/diagrams?scope=own', 200)).json();
    assert(defaultRootList.items.every(item => item.folderId === null));
    assert(!defaultRootList.items.some(item => item.id === created.id));
    const folderList = await (await user.req(`/api/diagrams?folder=${folder.id}&from=2020-01-01T00:00:00Z&to=2099-01-01T00:00:00Z`, 200)).json();
    assert.equal(folderList.items[0].id, created.id);
    assert.equal((await (await user.req('/api/folders', 200)).json()).find(item => item.id === folder.id).diagramCount, 1);
    await user.req(`/api/folders/${folder.id}`, 204, 'DELETE');
    const rootList = await (await user.req('/api/diagrams?root=true', 200)).json();
    assert(rootList.items.some(item => item.id === created.id && item.folderId === null));

    await user.req(`${path}/collaborators`, 204, 'PUT', { name: collaboratorName, canEdit: false });
    const sharedList = await (await collaborator.req('/api/diagrams?scope=shared', 200)).json();
    assert.deepEqual(sharedList.items.map(item => [item.id, item.canEdit]), [[created.id, false]]);
    const allList = await (await collaborator.req('/api/diagrams?scope=all', 200)).json();
    assert(allList.items.some(item => item.id === created.id && !item.owner && item.folderId === null));
    await collaborator.req(`${path}/content`, 200);
    await collaborator.req(`${path}/content?download=true`, 404);
    await collaborator.req(`${path}/content?version=24`, 404, 'PUT', Buffer.from(xml));
    await user.req(`${path}/collaborators`, 204, 'PUT', { name: collaboratorName, canEdit: true });
    await collaborator.req(`${path}/content?version=24`, 200, 'PUT', Buffer.from(xml));
    await collaborator.req(`${path}/share`, 404, 'POST', { hours: null });
    await collaborator.req(path, 404, 'DELETE');
    const copy = await (await collaborator.req(`${path}/copy`, 200, 'POST', { title: '副本' })).json();
    await user.req(`/api/diagrams/${copy.id}/content`, 404);
    await collaborator.req(`/api/diagrams/${copy.id}/content`, 200);
    await collaborator.req(`/api/diagrams/${copy.id}`, 204, 'DELETE');
    await collaborator.req(`/api/diagrams/${copy.id}/permanent?confirmed=false`, 400, 'DELETE');
    await collaborator.req(`/api/diagrams/${copy.id}/permanent?confirmed=true`, 204, 'DELETE');
    await collaborator.req(`/api/diagrams/${copy.id}/restore`, 404, 'POST');
    const members = await (await user.req(`${path}/collaborators`, 200)).json();
    assert.deepEqual(members, [{ name: collaboratorName, canEdit: true }]);
    await user.req(`${path}/collaborators?name=${collaboratorName}`, 204, 'DELETE');
    await collaborator.req(`${path}/content`, 404);

    const prior = await (await user.req(`${path}/share`, 200, 'POST', { hours: null })).json();
    const priorPublic = '/api/public/' + prior.path.split('/').at(-1);
    await admin.req('/api/admin/roles/Guest', 204, 'PUT', { enabled: ['diagram.create'] });
    await guest.req('/api/diagrams', 401, 'POST', { title: '匿名角色被授予创建但仍须认证' });
    await admin.req('/api/admin/roles/Guest', 204, 'PUT', { enabled: [] });
    await guest.req(priorPublic, 404);
    await admin.req('/api/admin/roles/Guest', 204, 'PUT', { enabled: ['diagram.view_shared'] });
    await guest.req(priorPublic, 200);
    await user.req(`${path}/transfer`, 204, 'POST', { name: collaboratorName });
    await guest.req(priorPublic, 404);
    await user.req(`${path}/share`, 404);
    await user.req(`${path}/content?version=25`, 200, 'PUT', Buffer.from(xml));
    await collaborator.req(`${path}/share`, 200);

    await admin.req(`/api/admin/users/${account.id}/state`, 204, 'PUT', { role: 'Admin', disabled: false });
    await collaborator.req('/api/diagrams', 401);
    await collaborator.login(collaboratorName, pass);
    await collaborator.req(`/api/diagrams/${imported.id}/content`, 404);
    await admin.req(`/api/admin/users/${account.id}/state`, 204, 'PUT', { role: 'User', disabled: true });
    await collaborator.req('/api/diagrams', 401);
    await collaborator.session();
    await collaborator.req('/api/login', 401, 'POST', { name: collaboratorName, password: pass });
    await admin.req(`/api/admin/users/${account.id}/state`, 204, 'PUT', { role: 'User', disabled: false });
    await admin.req(`/api/admin/users/${account.id}/reset-password`, 204, 'POST', { password: pass + 'reset' });
    await collaborator.login(collaboratorName, pass + 'reset');
    const mismatchedPassword = await collaborator.req('/api/password', 400, 'POST', {
        current: pass + 'reset', password: pass + 'modified', confirmPassword: pass + 'different'
    });
    assert.equal((await mismatchedPassword.json()).message, '两次输入的新密码不一致。');
    await collaborator.req('/api/password', 204, 'POST', {
        current: pass + 'reset', password: pass + 'modified', confirmPassword: pass + 'modified'
    });
    await collaborator.req('/api/diagrams', 401);
    await collaborator.login(collaboratorName, pass + 'modified');
    const audit = await (await admin.req(`/api/admin/logs?actor=${name}&target=${created.id}&from=2020-01-01T00:00:00Z&to=2099-01-01T00:00:00Z`, 200)).json();
    assert(audit.items.length > 0);
    console.log('V2: folder filtering/deletion, collaborator boundaries, copy, permanent delete, role grants, transfer, account changes and audit filters passed.');

    const original = user.cookies.get('Flowdesk.Session');
    await user.req('/api/logout', 204, 'POST');
    user.cookies.set('Flowdesk.Session', original);
    await user.req('/api/diagrams', 401);
    console.log('API: revoke, trash, restore and immediate invalidation of the old session passed.');
} catch (error) {
    if (screenshot) await screenshot('failure.png').catch(() => {});
    console.error(error.message);
    console.error(serverLog.split('\n').slice(-36).join('\n'));
    process.exitCode = 1;
} finally {
    socket?.close();
    browser?.kill();
    server.kill();
}
