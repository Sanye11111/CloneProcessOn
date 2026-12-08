import { editorOrigin } from '/editor-origin.js';
export { editorOrigin };

export function decodeXml(bytes) {
    const data = new Uint8Array(bytes);
    const encoding = data[0] === 255 && data[1] === 254 ? 'utf-16le'
        : data[0] === 254 && data[1] === 255 ? 'utf-16be' : 'utf-8';
    return new TextDecoder(encoding).decode(data);
}

export function preview(container, xml, options = {}) {
    const frame = document.createElement('iframe');
    frame.title = '流程图只读预览';
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    frame.addEventListener('load', () => frame.contentWindow.postMessage({ action: 'preview', xml,
        thumbnail: Boolean(options.thumbnail) }, editorOrigin));
    frame.src = `${editorOrigin}/viewer.html`;
    container.replaceChildren(frame);
}
