import { siteOrigin } from '/workbench-origin.js';

window.addEventListener('message', event => {
    if (event.origin !== siteOrigin || event.source !== parent ||
        event.data?.action !== 'preview' || typeof event.data.xml !== 'string') return;
    const stage = document.querySelector('#stage');
    const graph = document.createElement('div');
    graph.className = 'mxgraph';
    const options = event.data.thumbnail
        ? { xml: event.data.xml, lightbox: false, nav: false, resize: true, 'auto-fit': true,
            'auto-crop': true, toolbar: '', highlight: 'none' }
        : { xml: event.data.xml, lightbox: false, nav: true, resize: true,
            toolbar: 'pages zoom', 'toolbar-nohide': true, highlight: 'none' };
    graph.setAttribute('data-mxgraph', JSON.stringify(options));
    document.body.classList.toggle('thumbnail-preview', Boolean(event.data.thumbnail));
    stage.replaceChildren(graph);
    try { GraphViewer.processElements(); }
    catch { stage.textContent = '此文件无法预览。'; }
});

document.addEventListener('click', event => {
    if (event.target.closest('a')) event.preventDefault();
}, true);
