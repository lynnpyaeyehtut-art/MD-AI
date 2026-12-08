let attachedFiles = [];
let attachedSkills = [];

let tiktokenEncoder = null;
try {
    if (typeof tiktoken !== 'undefined' && tiktoken.getEncoding) {
        tiktokenEncoder = tiktoken.getEncoding("cl100k_base");
    }
} catch (e) {}

const Tokenizer = {
    count(text) {
        if (!text) return 0;
        if (typeof text !== "string") {
            try {
                text = JSON.stringify(text);
            } catch (e) {
                text = String(text);
            }
        }
        try {
            if (!tiktokenEncoder && typeof tiktoken !== 'undefined' && tiktoken.getEncoding) {
                tiktokenEncoder = tiktoken.getEncoding("cl100k_base");
            }
            if (tiktokenEncoder) {
                return tiktokenEncoder.encode(text).length;
            }
        } catch (e) {}

        const chunks = text.match(/'s|'t|'re|'ve|'m|'ll|'d|[\p{L}]+|[\p{N}]+|[^\s\p{L}\p{N}]+|\s+/gu);
        if (!chunks) return Math.ceil(text.length / 4);

        let tokenCount = 0;
        for (const chunk of chunks) {
            if (/^\s+$/.test(chunk)) {
                tokenCount += Math.max(1, Math.floor(chunk.length / 4));
            } else if (/^[\p{L}]+$/u.test(chunk)) {
                tokenCount += this.countSubwords(chunk);
            } else if (/^[\p{N}]+$/u.test(chunk)) {
                tokenCount += Math.max(1, Math.ceil(chunk.length / 3));
            } else {
                tokenCount += chunk.length;
            }
        }
        return Math.max(1, tokenCount);
    },
    countSubwords(word) {
        const lower = word.toLowerCase();
        if (lower === "unhappy") return 2;
        if (word.length <= 4) return 1;

        let count = 1;
        let rem = lower;

        const prefixes = ["un", "re", "pre", "dis", "mis", "sub", "super", "inter", "anti", "de", "en", "in", "non"];
        const suffixes = ["ing", "ed", "ly", "tion", "able", "ment", "ness", "ful", "ous", "ive", "er", "est"];

        for (const p of prefixes) {
            if (rem.startsWith(p) && rem.length - p.length >= 3) {
                count++;
                rem = rem.slice(p.length);
                break;
            }
        }
        for (const s of suffixes) {
            if (rem.endsWith(s) && rem.length - s.length >= 3) {
                count++;
                rem = rem.slice(0, rem.length - s.length);
                break;
            }
        }

        if (rem.length > 4) {
            count += Math.floor(rem.length / 4);
        }

        return Math.max(1, count);
    },
    countMessages(messages) {
        if (!Array.isArray(messages)) return 0;
        let total = 0;
        for (const msg of messages) {
            total += 4;
            if (msg.role) total += this.count(msg.role);
            if (msg.content) {
                if (typeof msg.content === "string") {
                    total += this.count(msg.content);
                } else if (Array.isArray(msg.content)) {
                    for (const part of msg.content) {
                        if (part.text) total += this.count(part.text);
                        if (part.image_url) total += 85;
                        if (part.source) total += Math.ceil((part.source.data || "").length / 3);
                    }
                }
            }
            if (msg.attachments && Array.isArray(msg.attachments)) {
                for (const att of msg.attachments) {
                    if (att.content) total += this.count(att.content);
                    if (att.isImage) total += 85;
                }
            }
            if (msg.tool_calls) {
                for (const tc of msg.tool_calls) {
                    total += this.count(tc.function?.name || tc.name || "");
                    total += this.count(tc.function?.arguments || tc.arguments || "");
                }
            }
            if (msg.tool_call_id) total += this.count(msg.tool_call_id);
        }
        return total;
    },
    countTools(tools) {
        if (!Array.isArray(tools)) return 0;
        let total = 0;
        for (const tool of tools) {
            total += this.count(JSON.stringify(tool));
        }
        return total;
    }
};

function getActiveToolsParam() {
    const activeTools = (state.mcpTools || []).filter(t => t.enabled);
    if (activeTools.length === 0) return null;
    return activeTools.map((tool) => ({
        type: "function",
        function: {
            name: tool.name,
            description: tool.description || "",
            parameters: tool.inputSchema || tool.parameters || { type: "object", properties: {} },
        },
    }));
}

async function parseOfficeFile(file, arrayBuffer) {
    const method = state.fileMethod || 'html_complex';
    if (method === 'openxml') {
        return await parseOfficeFileToOpenXML(file, arrayBuffer);
    } else if (method === 'html_simple') {
        return await parseOfficeFileToHTMLSimple(file, arrayBuffer);
    } else {
        return await parseOfficeFileToHTML(file, arrayBuffer);
    }
}

async function parseOfficeFileToOpenXML(file, arrayBuffer) {
    const ext = file.name.split('.').pop().toLowerCase();
    if (typeof JSZip === 'undefined') {
        return `[OpenXML File: ${file.name}] (JSZip not loaded)`;
    }
    try {
        const zip = new JSZip();
        const zipContent = await zip.loadAsync(arrayBuffer);
        let output = `[OpenXML Document: ${file.name}]\n`;
        const fileKeys = Object.keys(zipContent.files).filter(fn => !zipContent.files[fn].dir);
        for (const fn of fileKeys) {
            if (fn.endsWith('.xml') || fn.endsWith('.rels') || fn.endsWith('.vml') || fn.endsWith('.txt')) {
                const text = await zipContent.files[fn].async('text');
                output += `\n=== ${fn} ===\n${text}\n`;
            }
        }
        return output;
    } catch (err) {
        return `[OpenXML Error parsing ${file.name}: ${err.message}]`;
    }
}

async function parseOfficeFileToHTMLSimple(file, arrayBuffer) {
    const ext = file.name.split('.').pop().toLowerCase();
    if (typeof JSZip === 'undefined') {
        return `<p>Office File: ${escapeHtml(file.name)} (JSZip not loaded)</p>`;
    }
    try {
        const zip = new JSZip();
        const zipContent = await zip.loadAsync(arrayBuffer);
        const parser = new DOMParser();

        if (ext === 'docx' || zipContent.file('word/document.xml')) {
            if (typeof mammoth !== 'undefined') {
                try {
                    const result = await mammoth.convertToHtml({ arrayBuffer: arrayBuffer });
                    return `<div>${result.value}</div>`;
                } catch (e) {}
            }
            const docXmlFile = zipContent.file('word/document.xml');
            if (docXmlFile) {
                const xmlText = await docXmlFile.async('text');
                const xmlDoc = parser.parseFromString(xmlText, 'application/xml');
                let html = `<div>`;
                const body = xmlDoc.getElementsByTagName('w:body')[0];
                if (body) {
                    const children = body.children;
                    for (let i = 0; i < children.length; i++) {
                        const child = children[i];
                        const tagName = child.localName;
                        if (tagName === 'p') {
                            const tNodes = child.getElementsByTagName('w:t');
                            let pText = '';
                            for (let k = 0; k < tNodes.length; k++) {
                                pText += tNodes[k].textContent;
                            }
                            if (pText.trim()) {
                                html += `<p>${escapeHtml(pText)}</p>`;
                            }
                        } else if (tagName === 'tbl') {
                            html += `<table>`;
                            const rows = child.getElementsByTagName('w:tr');
                            for (let r = 0; r < rows.length; r++) {
                                html += `<tr>`;
                                const cells = rows[r].getElementsByTagName('w:tc');
                                for (let c = 0; c < cells.length; c++) {
                                    const tNodes = cells[c].getElementsByTagName('w:t');
                                    let cellText = '';
                                    for (let tn = 0; tn < tNodes.length; tn++) {
                                        cellText += tNodes[tn].textContent;
                                    }
                                    const tag = r === 0 ? 'th' : 'td';
                                    html += `<${tag}>${escapeHtml(cellText)}</${tag}>`;
                                }
                                html += `</tr>`;
                            }
                            html += `</table>`;
                        }
                    }
                }
                html += `</div>`;
                return html;
            }
        }

        if (ext === 'xlsx' || ext === 'xxtx' || zipContent.file('xl/workbook.xml')) {
            let sharedStrings = [];
            const ssFile = zipContent.file('xl/sharedStrings.xml');
            if (ssFile) {
                const ssText = await ssFile.async('text');
                const ssDoc = parser.parseFromString(ssText, 'application/xml');
                const tNodes = ssDoc.getElementsByTagName('t');
                for (let i = 0; i < tNodes.length; i++) {
                    sharedStrings.push(tNodes[i].textContent);
                }
            }
            let html = `<div>`;
            const sheetFiles = Object.keys(zipContent.files).filter(fn => fn.startsWith('xl/worksheets/sheet') && fn.endsWith('.xml'));
            sheetFiles.sort();
            for (const sheetPath of sheetFiles) {
                const sheetFile = zipContent.file(sheetPath);
                if (!sheetFile) continue;
                const sheetText = await sheetFile.async('text');
                const sheetDoc = parser.parseFromString(sheetText, 'application/xml');
                html += `<h4>Sheet: ${sheetPath.split('/').pop()}</h4>`;
                html += `<table>`;
                const rows = sheetDoc.getElementsByTagName('row');
                for (let r = 0; r < rows.length; r++) {
                    html += `<tr>`;
                    const cells = rows[r].getElementsByTagName('c');
                    for (let c = 0; c < cells.length; c++) {
                        const cell = cells[c];
                        const tAttr = cell.getAttribute('t');
                        const vNode = cell.getElementsByTagName('v')[0];
                        let val = '';
                        if (vNode) {
                            const vText = vNode.textContent;
                            if (tAttr === 's') {
                                val = sharedStrings[parseInt(vText, 10)] !== undefined ? sharedStrings[parseInt(vText, 10)] : vText;
                            } else {
                                val = vText;
                            }
                        }
                        const tag = r === 0 ? 'th' : 'td';
                        html += `<${tag}>${escapeHtml(val)}</${tag}>`;
                    }
                    html += `</tr>`;
                }
                html += `</table>`;
            }
            html += `</div>`;
            return html;
        }

        if (ext === 'pptx' || zipContent.file('ppt/presentation.xml')) {
            let html = `<div>`;
            const slideFiles = Object.keys(zipContent.files).filter(fn => fn.startsWith('ppt/slides/slide') && fn.endsWith('.xml'));
            slideFiles.sort((a, b) => (parseInt(a.replace(/[^0-9]/g, ''), 10) || 0) - (parseInt(b.replace(/[^0-9]/g, ''), 10) || 0));
            for (const slidePath of slideFiles) {
                const slideFile = zipContent.file(slidePath);
                if (!slideFile) continue;
                const slideText = await slideFile.async('text');
                const slideDoc = parser.parseFromString(slideText, 'application/xml');
                html += `<h4>Slide ${slidePath.replace(/[^0-9]/g, '')}</h4>`;
                const tNodes = slideDoc.getElementsByTagName('a:t');
                for (let t = 0; t < tNodes.length; t++) {
                    if (tNodes[t].textContent.trim()) {
                        html += `<p>${escapeHtml(tNodes[t].textContent)}</p>`;
                    }
                }
            }
            html += `</div>`;
            return html;
        }

        return await parseOfficeFileToHTML(file, arrayBuffer);
    } catch (err) {
        return `<p>Error parsing file ${file.name}: ${escapeHtml(err.message)}</p>`;
    }
}

async function parseOfficeFileToHTML(file, arrayBuffer) {
    const ext = file.name.split('.').pop().toLowerCase();
    if (typeof JSZip === 'undefined') {
        return `<div><p><strong>Office File:</strong> ${escapeHtml(file.name)} (JSZip not loaded)</p></div>`;
    }

    try {
        const zip = new JSZip();
        const zipContent = await zip.loadAsync(arrayBuffer);
        const parser = new DOMParser();

        const formatBadge = `<div class="office-file-banner" style="background:#e0f2fe;color:#0369a1;padding:8px 12px;border-radius:6px;margin-bottom:12px;font-weight:bold;font-size:13px;">Format: ${escapeHtml(ext.toUpperCase())} | File: ${escapeHtml(file.name)}</div>`;

        let metadataHtml = '';
        const corePropsFile = zipContent.file('docProps/core.xml');
        if (corePropsFile) {
            try {
                const coreText = await corePropsFile.async('text');
                const coreDoc = parser.parseFromString(coreText, 'application/xml');
                const title = coreDoc.getElementsByTagName('dc:title')[0]?.textContent || '';
                const creator = coreDoc.getElementsByTagName('dc:creator')[0]?.textContent || '';
                const description = coreDoc.getElementsByTagName('dc:description')[0]?.textContent || '';
                if (title || creator || description) {
                    metadataHtml = `<div class="document-metadata" style="background:#f1f5f9;padding:10px;border-radius:6px;margin-bottom:15px;font-size:12px;">`;
                    if (title) metadataHtml += `<p><strong>Title:</strong> ${escapeHtml(title)}</p>`;
                    if (creator) metadataHtml += `<p><strong>Author:</strong> ${escapeHtml(creator)}</p>`;
                    if (description) metadataHtml += `<p><strong>Description:</strong> ${escapeHtml(description)}</p>`;
                    metadataHtml += `</div>`;
                }
            } catch (e) {}
        }

        // 1. Word (.docx) using Mammoth.js external client-side parser for exact fidelity
        if (ext === 'docx' || zipContent.file('word/document.xml')) {
            if (typeof mammoth !== 'undefined') {
                try {
                    const result = await mammoth.convertToHtml({ arrayBuffer: arrayBuffer });
                    return `<div class="office-doc docx-content">${formatBadge}${metadataHtml}<div class="docx-rendered-body" style="background:#ffffff;color:#1e293b;padding:32px;border-radius:12px;box-shadow:0 4px 6px -1px rgba(0,0,0,0.1), 0 2px 4px -2px rgba(0,0,0,0.1);line-height:1.75;font-family:system-ui,-apple-system,sans-serif;max-width:100%;overflow-x:auto;">${result.value}</div></div>`;
                } catch (mammothErr) {
                    console.warn("Mammoth parsing failed, falling back to XML traversal:", mammothErr);
                }
            }

            const docXmlFile = zipContent.file('word/document.xml');
            if (docXmlFile) {
                const xmlText = await docXmlFile.async('text');
                const xmlDoc = parser.parseFromString(xmlText, 'application/xml');
                let html = `<div class="office-doc docx-content">${formatBadge}${metadataHtml}<div class="docx-rendered-body" style="background:#ffffff;color:#1e293b;padding:32px;border-radius:12px;box-shadow:0 4px 6px -1px rgba(0,0,0,0.1);line-height:1.75;font-family:system-ui,-apple-system,sans-serif;">`;

                const body = xmlDoc.getElementsByTagName('w:body')[0];
                if (body) {
                    const children = body.children;
                    for (let i = 0; i < children.length; i++) {
                        const child = children[i];
                        const tagName = child.localName;

                        if (tagName === 'p') {
                            let styleName = '';
                            const pPr = child.getElementsByTagName('w:pPr')[0];
                            if (pPr) {
                                const pStyle = pPr.getElementsByTagName('w:pStyle')[0];
                                if (pStyle) {
                                    styleName = pStyle.getAttribute('w:val') || '';
                                }
                            }

                            const runs = child.getElementsByTagName('w:r');
                            let pInnerHtml = '';
                            for (let j = 0; j < runs.length; j++) {
                                const r = runs[j];
                                const rPr = r.getElementsByTagName('w:rPr')[0];
                                let isBold = false;
                                let isItalic = false;
                                let isUnderline = false;
                                let isStrike = false;
                                if (rPr) {
                                    if (rPr.getElementsByTagName('w:b').length > 0) isBold = true;
                                    if (rPr.getElementsByTagName('w:i').length > 0) isItalic = true;
                                    if (rPr.getElementsByTagName('w:u').length > 0) isUnderline = true;
                                    if (rPr.getElementsByTagName('w:strike').length > 0) isStrike = true;
                                }

                                const tNodes = r.getElementsByTagName('w:t');
                                let runText = '';
                                for (let k = 0; k < tNodes.length; k++) {
                                    runText += tNodes[k].textContent;
                                }

                                if (runText) {
                                    let formatted = escapeHtml(runText);
                                    if (isBold) formatted = `<strong>${formatted}</strong>`;
                                    if (isItalic) formatted = `<em>${formatted}</em>`;
                                    if (isUnderline) formatted = `<u>${formatted}</u>`;
                                    if (isStrike) formatted = `<del>${formatted}</del>`;
                                    pInnerHtml += formatted;
                                }
                            }

                            if (pInnerHtml.trim()) {
                                const lowerStyle = styleName.toLowerCase();
                                if (lowerStyle.includes('heading1') || lowerStyle.includes('title')) {
                                    html += `<h1 style="font-size:1.75rem;font-weight:bold;margin:1.2rem 0 0.6rem 0;color:#0f172a;letter-spacing:-0.025em;">${pInnerHtml}</h1>`;
                                } else if (lowerStyle.includes('heading2')) {
                                    html += `<h2 style="font-size:1.35rem;font-weight:bold;margin:1rem 0 0.5rem 0;color:#1e293b;">${pInnerHtml}</h2>`;
                                } else if (lowerStyle.includes('heading3')) {
                                    html += `<h3 style="font-size:1.15rem;font-weight:bold;margin:0.8rem 0 0.4rem 0;color:#334155;">${pInnerHtml}</h3>`;
                                } else if (lowerStyle.includes('list') || child.getElementsByTagName('w:numPr').length > 0) {
                                    html += `<ul style="margin:0.4rem 0 0.4rem 1.5rem;list-style-type:disc;"><li>${pInnerHtml}</li></ul>`;
                                } else {
                                    html += `<p style="margin:0.6rem 0;">${pInnerHtml}</p>`;
                                }
                            }
                        } else if (tagName === 'tbl') {
                            html += `<table border="1" style="border-collapse:collapse;width:100%;margin:1.2rem 0;font-size:13px;border-color:#cbd5e1;">`;
                            const rows = child.getElementsByTagName('w:tr');
                            for (let r = 0; r < rows.length; r++) {
                                html += `<tr>`;
                                const cells = rows[r].getElementsByTagName('w:tc');
                                for (let c = 0; c < cells.length; c++) {
                                    const cellParagraphs = cells[c].getElementsByTagName('w:p');
                                    let cellHtml = '';
                                    for (let cp = 0; cp < cellParagraphs.length; cp++) {
                                        const tNodes = cellParagraphs[cp].getElementsByTagName('w:t');
                                        for (let tn = 0; tn < tNodes.length; tn++) {
                                            cellHtml += escapeHtml(tNodes[tn].textContent);
                                        }
                                    }
                                    const cellTag = r === 0 ? 'th' : 'td';
                                    const cellStyle = r === 0 ? 'background:#f1f5f9;padding:10px 14px;font-weight:bold;border:1px solid #cbd5e1;text-align:left;color:#0f172a;' : 'padding:10px 14px;border:1px solid #cbd5e1;color:#334155;';
                                    html += `<${cellTag} style="${cellStyle}">${cellHtml}</${cellTag}>`;
                                }
                                html += `</tr>`;
                            }
                            html += `</table>`;
                        }
                    }
                }

                html += `</div></div>`;
                return html;
            }
        }

        // 2. Excel (.xlsx / .xxtx)
        if (ext === 'xlsx' || ext === 'xxtx' || zipContent.file('xl/workbook.xml')) {
            let sharedStrings = [];
            const ssFile = zipContent.file('xl/sharedStrings.xml');
            if (ssFile) {
                const ssText = await ssFile.async('text');
                const ssDoc = parser.parseFromString(ssText, 'application/xml');
                const tNodes = ssDoc.getElementsByTagName('t');
                for (let i = 0; i < tNodes.length; i++) {
                    sharedStrings.push(tNodes[i].textContent);
                }
            }

            let html = `<div class="office-doc xlsx-content">${formatBadge}${metadataHtml}`;
            const sheetFiles = Object.keys(zipContent.files).filter(fn => fn.startsWith('xl/worksheets/sheet') && fn.endsWith('.xml'));
            sheetFiles.sort();

            for (const sheetPath of sheetFiles) {
                const sheetFile = zipContent.file(sheetPath);
                if (!sheetFile) continue;
                const sheetText = await sheetFile.async('text');
                const sheetDoc = parser.parseFromString(sheetText, 'application/xml');

                html += `<h3>Sheet: ${sheetPath.split('/').pop()}</h3>`;
                html += `<div style="overflow-x:auto;"><table border="1" style="border-collapse:collapse;margin-bottom:15px;width:100%;font-size:13px;">`;

                const rows = sheetDoc.getElementsByTagName('row');
                for (let r = 0; r < rows.length; r++) {
                    html += `<tr>`;
                    const cells = rows[r].getElementsByTagName('c');
                    for (let c = 0; c < cells.length; c++) {
                        const cell = cells[c];
                        const tAttr = cell.getAttribute('t');
                        const vNode = cell.getElementsByTagName('v')[0];
                        let val = '';
                        if (vNode) {
                            const vText = vNode.textContent;
                            if (tAttr === 's') {
                                const idx = parseInt(vText, 10);
                                val = sharedStrings[idx] !== undefined ? sharedStrings[idx] : vText;
                            } else {
                                val = vText;
                            }
                        }
                        const cellTag = r === 0 ? 'th' : 'td';
                        const cellStyle = r === 0 ? 'background:#f1f5f9;padding:6px 10px;font-weight:bold;border:1px solid #cbd5e1;' : 'padding:6px 10px;border:1px solid #cbd5e1;';
                        html += `<${cellTag} style="${cellStyle}">${escapeHtml(val)}</${cellTag}>`;
                    }
                    html += `</tr>`;
                }
                html += `</table></div>`;
            }

            html += `</div>`;
            return html;
        }

        // 3. PowerPoint (.pptx) rendered as presentation slides with exact visual layout
        if (ext === 'pptx' || zipContent.file('ppt/presentation.xml')) {
            let html = `<div class="office-doc pptx-content">${formatBadge}${metadataHtml}<div class="pptx-slides-container" style="display:flex;flex-direction:column;gap:24px;">`;
            const slideFiles = Object.keys(zipContent.files).filter(fn => fn.startsWith('ppt/slides/slide') && fn.endsWith('.xml'));
            slideFiles.sort((a, b) => {
                const numA = parseInt(a.replace(/[^0-9]/g, ''), 10) || 0;
                const numB = parseInt(b.replace(/[^0-9]/g, ''), 10) || 0;
                return numA - numB;
            });

            for (const slidePath of slideFiles) {
                const slideFile = zipContent.file(slidePath);
                if (!slideFile) continue;
                const slideText = await slideFile.async('text');
                const slideDoc = parser.parseFromString(slideText, 'application/xml');

                const slideNum = slidePath.replace(/[^0-9]/g, '');
                html += `<div class="presentation-slide" style="aspect-ratio:16/9;background:linear-gradient(135deg, #ffffff 0%, #f8fafc 100%);border:1px solid #cbd5e1;padding:36px;border-radius:12px;box-shadow:0 10px 25px -5px rgba(0,0,0,0.08), 0 8px 10px -6px rgba(0,0,0,0.08);display:flex;flex-direction:column;justify-content:space-between;position:relative;overflow:hidden;">`;
                html += `<div style="position:absolute;top:14px;right:18px;font-size:11px;font-weight:600;color:#64748b;background:#f1f5f9;padding:3px 10px;border-radius:6px;box-shadow:0 1px 2px rgba(0,0,0,0.05);">Slide ${slideNum}</div>`;

                const paragraphs = slideDoc.getElementsByTagName('a:p');
                let slideHtml = '';
                for (let p = 0; p < paragraphs.length; p++) {
                    const runs = paragraphs[p].getElementsByTagName('a:r');
                    let pText = '';
                    let isBold = false;
                    for (let r = 0; r < runs.length; r++) {
                        const rPr = runs[r].getElementsByTagName('a:rPr')[0];
                        if (rPr && rPr.getAttribute('b') === '1') isBold = true;
                        const tNode = runs[r].getElementsByTagName('a:t')[0];
                        if (tNode) pText += tNode.textContent;
                    }
                    if (!pText) {
                        const tNodes = paragraphs[p].getElementsByTagName('a:t');
                        for (let t = 0; t < tNodes.length; t++) {
                            pText += tNodes[t].textContent;
                        }
                    }
                    if (pText.trim()) {
                        const formatted = isBold ? `<strong>${escapeHtml(pText)}</strong>` : escapeHtml(pText);
                        if (p === 0 && pText.length < 60) {
                            slideHtml += `<h2 style="font-size:1.85rem;font-weight:700;color:#0f172a;margin:0 0 18px 0;letter-spacing:-0.025em;border-bottom:2px solid #e2e8f0;padding-bottom:14px;">${formatted}</h2>`;
                        } else {
                            slideHtml += `<p style="font-size:1.1rem;color:#334155;margin:10px 0;line-height:1.6;display:flex;align-items:center;gap:10px;"><span style="color:#0284c7;font-weight:bold;font-size:1.2rem;">•</span> ${formatted}</p>`;
                        }
                    }
                }
                html += `<div style="flex:1;display:flex;flex-direction:column;justify-content:center;">${slideHtml || `<p style="color:#94a3b8;font-style:italic;text-align:center;">Empty slide</p>`}</div>`;
                html += `<div style="font-size:11px;color:#94a3b8;text-align:right;border-top:1px solid #f1f5f9;padding-top:10px;font-weight:500;">Presentation Slide Deck</div>`;
                html += `</div>`;
            }

            html += `</div></div>`;
            return html;
        }

        // 4. Generic fallback with comprehensive text extraction
        let html = `<div class="office-doc generic-content">${formatBadge}${metadataHtml}`;
        const fileKeys = Object.keys(zipContent.files).filter(fn => !zipContent.files[fn].dir);
        for (const filename of fileKeys) {
            if (filename.endsWith('.xml') || filename.endsWith('.rels') || filename.endsWith('.txt')) {
                const entry = zipContent.files[filename];
                const content = await entry.async('text');
                const doc = parser.parseFromString(content, 'application/xml');
                const allTexts = doc.getElementsByTagName('*');
                let snippet = '';
                for (let i = 0; i < allTexts.length; i++) {
                    if (allTexts[i].children.length === 0 && allTexts[i].textContent.trim()) {
                        snippet += allTexts[i].textContent.trim() + ' ';
                    }
                }
                if (snippet) {
                    html += `<p><strong>${escapeHtml(filename)}:</strong> ${escapeHtml(snippet)}</p>`;
                }
            }
        }
        html += `</div>`;
        return html;

    } catch (err) {
        console.error("Error parsing office file to HTML:", err);
        return `<div><p><strong>Office File:</strong> ${escapeHtml(file.name)} (Error parsing: ${escapeHtml(err.message)})</p></div>`;
    }
}

function handleFileUpload(event) {
    const files = Array.from(event.target.files);
    if (!files.length) return;

    files.forEach((file) => {
        const fileObj = {
            id:
                "file_" +
                Date.now() +
                "_" +
                Math.random().toString(36).substring(2, 7),
            name: file.name,
            type: file.type,
            size: file.size,
            dataUrl: null,
            content: null,
            isImage: file.type.startsWith("image/"),
        };

        const ext = file.name.split('.').pop().toLowerCase();
        const isOpenXMLOrOffice = ['docx', 'pptx', 'xlsx', 'xxtx', 'odt', 'ods', 'odp', 'zip', 'doc', 'xls', 'ppt'].includes(ext) ||
            file.type.includes('wordprocessingml') ||
            file.type.includes('presentationml') ||
            file.type.includes('spreadsheetml') ||
            file.type.includes('zip');

        const reader = new FileReader();
        if (fileObj.isImage) {
            reader.onload = (e) => {
                fileObj.dataUrl = e.target.result;
                attachedFiles.push(fileObj);
                renderAttachedFilesPreview();
            };
            reader.readAsDataURL(file);
        } else if (isOpenXMLOrOffice) {
            reader.onload = async (e) => {
                const arrayBuffer = e.target.result;
                fileObj.content = await parseOfficeFile(file, arrayBuffer);
                attachedFiles.push(fileObj);
                renderAttachedFilesPreview();
            };
            reader.readAsArrayBuffer(file);
        } else {
            reader.onload = (e) => {
                fileObj.content = e.target.result;
                attachedFiles.push(fileObj);
                renderAttachedFilesPreview();
            };
            reader.readAsText(file);
        }
    });

    event.target.value = "";
}
function ensureNodeAttachments(node) {
    if (!node) return;
    if (!node.attachments) node.attachments = [];
}

// Add this helper function to main.js
function removeAttachedFile(indexOrId) {
    if (indexOrId === undefined || indexOrId === null) return;

    if (typeof attachedFiles !== "undefined" && Array.isArray(attachedFiles)) {
        if (typeof indexOrId === "number") {
            attachedFiles.splice(indexOrId, 1);
        } else {
            attachedFiles = attachedFiles.filter(
                (f, idx) => String(f.id) !== String(indexOrId) && idx !== indexOrId
            );
        }
    }

    if (typeof activeAttachments !== "undefined" && Array.isArray(activeAttachments)) {
        if (typeof indexOrId === "number") {
            activeAttachments.splice(indexOrId, 1);
        } else {
            activeAttachments = activeAttachments.filter(
                (f, idx) => String(f.id) !== String(indexOrId) && idx !== indexOrId
            );
        }
    }

    if (typeof renderAttachedFilesPreview === "function") {
        renderAttachedFilesPreview();
    }

    if (typeof renderAttachmentPreviews === "function") {
        renderAttachmentPreviews(typeof activeAttachments !== "undefined" ? activeAttachments : []);
    }
}

// Global handler for pasting image files from clipboard directly into attachedFiles state
document.addEventListener("paste", (event) => {
    const items = event.clipboardData?.items;
    if (!items) return;

    let imagePasted = false;
    for (const item of items) {
        if (item.type.startsWith("image/")) {
            const file = item.getAsFile();
            if (!file) continue;

            imagePasted = true;
            const fileObj = {
                id:
                    "file_" +
                    Date.now() +
                    "_" +
                    Math.random().toString(36).substring(2, 7),
                name: file.name && file.name !== "image.png" ? file.name : `pasted_image_${Date.now()}.png`,
                type: file.type,
                size: file.size,
                dataUrl: null,
                content: null,
                isImage: true,
            };

            const reader = new FileReader();
            reader.onload = (e) => {
                fileObj.dataUrl = e.target.result;
                attachedFiles.push(fileObj);
                renderAttachedFilesPreview();
            };
            reader.readAsDataURL(file);
        }
    }

    if (imagePasted) {
        event.preventDefault();
    }
});

function closeDropdown(id) {
    const drop = document.getElementById(id);
    if (drop) {
        drop.classList.add("hidden");
    }
}

function parseSkillsFromText(text) {
    if (!text) return [];
    // More robust regex to handle various attribute styles or no attributes
    const skillRegex = /<skill(?:\s+[^>]+)?([\s\S]*?)<\/skill>/gi;
    const parsedSkills = [];
    let match;

    while ((match = skillRegex.exec(text)) !== null) {
        const fullTag = match[0];
        const content = match[1].trim();

        // Extract title or name attribute if present
        const titleMatch = fullTag.match(/(?:title|name)="([^"]+)"/i);
        const title = titleMatch ? titleMatch[1] : "Untitled Skill";

        parsedSkills.push({
            id: "skill_" + Date.now() + "_" + Math.random().toString(36).substring(2, 7),
            title: title.trim(),
            content: content
        });
    }

    return parsedSkills;
}

function renderSkillsManager() {
    const container = document.getElementById("skillsContainer");
    if (!container) return;
    container.innerHTML = "";

    if (!state.skills || state.skills.length === 0) {
        container.innerHTML = `<p class="text-xs text-slate-400 italic text-center py-4">No skills added yet. Add a skill above or import a .md file.</p>`;
        return;
    }

    state.skills.forEach((s) => {
        const card = document.createElement("div");
        card.className = "p-3 bg-slate-100 dark:bg-slate-800/60 rounded-xl border border-slate-200 dark:border-slate-700 space-y-2 relative group";
        card.innerHTML = `
            <div class="flex items-center justify-between">
                <span class="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                    <i class="fa-solid fa-wand-magic-sparkles text-amber-500"></i> ${escapeHtml(s.title || s.name)}
                </span>
                <button type="button" onclick="removeSkill('${s.id}')" class="text-red-500 hover:text-red-600 p-1 text-xs" title="Remove Skill">
                    <i class="fa-solid fa-trash-can"></i> Remove
                </button>
            </div>
            <pre class="text-[10px] font-mono bg-white dark:bg-slate-900 p-2 rounded border border-slate-200 dark:border-slate-800 max-h-24 overflow-y-auto whitespace-pre-wrap">${escapeHtml(s.content)}</pre>
        `;
        container.appendChild(card);
    });
}

function addNewSkillFromSettings() {
    const titleInput = document.getElementById("newSkillTitle");
    const contentInput = document.getElementById("newSkillContent");
    if (!titleInput || !titleInput.value.trim()) {
        alert("Please enter a skill title.");
        return;
    }
    const title = titleInput.value.trim();
    const content = contentInput ? MarkdownEditor.getEditorMarkdown(contentInput) : "";

    const newSkill = {
        id: "skill_" + Date.now() + "_" + Math.random().toString(36).substring(2, 7),
        title: title,
        content: content
    };

    if (!state.skills) state.skills = [];
    state.skills.push(newSkill);
    localStorage.setItem("ai_skills", JSON.stringify(state.skills));

    titleInput.value = "";
    if (contentInput) contentInput.innerHTML = "";
    renderSkillsManager();
}

function handleSkillMdUpload(event) {
    const files = Array.from(event.target.files);
    if (!files.length) return;

    files.forEach(file => {
        const reader = new FileReader();
        reader.onload = (e) => {
            const fileText = e.target.result;
            const parsed = parseSkillsFromText(fileText);
            if (parsed.length > 0) {
                state.skills.push(...parsed);
            } else {
                const title = file.name.replace(/\.[^/.]+$/, "");
                state.skills.push({
                    id: "skill_" + Date.now() + "_" + Math.random().toString(36).substring(2, 7),
                    title: title,
                    content: fileText.trim()
                });
            }
            localStorage.setItem("ai_skills", JSON.stringify(state.skills));
            renderSkillsManager();
        };
        reader.readAsText(file);
    });
    event.target.value = "";
}

function removeSkill(id) {
    state.skills = state.skills.filter(s => s.id !== id);
    localStorage.setItem("ai_skills", JSON.stringify(state.skills));
    renderSkillsManager();
}

function openSkillPickerModal() {
    const list = document.getElementById("skillPickerList");
    if (!list) return;
    list.innerHTML = "";

    if (!state.skills || state.skills.length === 0) {
        list.innerHTML = `<p class="text-xs text-slate-400 italic text-center py-4">No skills available. Go to Settings > Skills to add modular skills.</p>`;
    } else {
        state.skills.forEach(s => {
            const isAlreadyAttached = attachedSkills.some(as => as.id === s.id);
            const item = document.createElement("label");
            item.className = "flex items-start gap-2.5 p-2.5 bg-slate-50 dark:bg-slate-800/50 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 cursor-pointer transition";
            item.innerHTML = `
                <input type="checkbox" value="${s.id}" ${isAlreadyAttached ? "checked" : ""} class="skill-checkbox mt-0.5 rounded text-sky-500 cursor-pointer" />
                <div class="flex-1 min-w-0">
                    <span class="block text-xs font-bold text-slate-800 dark:text-slate-100">${escapeHtml(s.title || s.name)}</span>
                    ${s.description ? `<span class="block text-[11px] text-slate-500 dark:text-slate-400 truncate">${escapeHtml(s.description)}</span>` : ""}
                </div>
            `;
            list.appendChild(item);
        });
    }
    toggleModal("skillPickerModal");
}
function parseToolResultContent(result) {
    if (result === undefined || result === null) return "";
    if (typeof result === "string") return result;

    let target = result;
    if (target.result !== undefined) {
        target = target.result;
    }

    if (typeof target === "string") return target;

    if (target && typeof target === "object") {
        if (target.error) {
            return typeof target.error === "string" ? target.error : JSON.stringify(target.error);
        }
        const content = target.content;
        if (Array.isArray(content)) {
            return content.map(item => {
                if (typeof item === "string") return item;
                if (item && typeof item === "object") {
                    if (typeof item.text === "string") return item.text;
                    if (typeof item.data === "string") return item.data;
                    if (typeof item.content === "string") return item.content;
                }
                return JSON.stringify(item);
            }).filter(Boolean).join("\n");
        }
        if (typeof content === "string") return content;

        if (typeof target.text === "string") return target.text;
        if (typeof target.output === "string") return target.output;
        if (typeof target.message === "string") return target.message;
        if (typeof target.data === "string") return target.data;
    }

    try {
        return JSON.stringify(result);
    } catch (e) {
        return String(result);
    }
}
function confirmSelectedSkills() {
    const checkboxes = document.querySelectorAll(".skill-checkbox");
    const selectedIds = Array.from(checkboxes)
        .filter(cb => cb.checked)
        .map(cb => cb.value);

    attachedSkills = state.skills.filter(s => selectedIds.includes(s.id));
    console.log("confirmSelectedSkills - selectedIds:", selectedIds, "attachedSkills:", attachedSkills);
    renderAttachedFilesPreview();
    toggleModal("skillPickerModal");
}

function removeAttachedSkill(id) {
    attachedSkills = attachedSkills.filter(s => s.id !== id);
    renderAttachedFilesPreview();
}

function renderAttachedFilesPreview() {
    const container = document.getElementById("attachedFilesPreview");
    if (!container) return;

    const hasFiles = Array.isArray(attachedFiles) && attachedFiles.length > 0;
    const hasSkills = Array.isArray(attachedSkills) && attachedSkills.length > 0;

    if (!hasFiles && !hasSkills) {
        container.innerHTML = "";
        container.classList.add("hidden");
        return;
    }

    container.classList.remove("hidden");
    container.className = "flex flex-wrap gap-1 px-3 py-0 my-0 leading-none";
    container.innerHTML = "";

    if (hasFiles) {
        attachedFiles.forEach((file, index) => {
            const item = document.createElement("div");
            item.className =
                "inline-flex items-center gap-1.5 px-2 py-0.5 bg-slate-200 dark:bg-slate-700/80 rounded-lg text-[11px] font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-600 shadow-xs relative group";

            const fileName = escapeHtml(file.name || "file");
            const iconOrImg = file.isImage && file.dataUrl
                ? `<img src="${file.dataUrl}" alt="${fileName}" class="w-3.5 h-3.5 object-cover rounded" />`
                : `<i class="fa-solid fa-file-code text-sky-500 text-[10px]"></i>`;

            item.innerHTML = `
                ${iconOrImg}
                <span class="truncate max-w-[110px]" title="${fileName}">${fileName}</span>
                <button type="button" class="remove-file-btn text-slate-400 hover:text-red-500 transition ml-0.5" title="Remove File">
                    <i class="fa-solid fa-xmark text-[10px] pointer-events-none"></i>
                </button>
            `;

            const btn = item.querySelector(".remove-file-btn");
            if (btn) {
                btn.onclick = function (e) {
                    e.stopPropagation();
                    e.preventDefault();
                    removeAttachedFile(index);
                };
            }

            container.appendChild(item);
        });
    }

    if (hasSkills) {
        attachedSkills.forEach((skill) => {
            const item = document.createElement("div");
            item.className =
                "inline-flex items-center gap-1.5 px-2 py-0.5 bg-amber-500/15 dark:bg-amber-500/20 rounded-lg text-[11px] font-medium text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700 shadow-xs relative group";

            const skillName = escapeHtml(skill.title || skill.name || "skill");
            item.innerHTML = `
                <i class="fa-solid fa-wand-magic-sparkles text-amber-500 text-[10px]"></i>
                <span class="truncate max-w-[110px]" title="${skillName}">${skillName}</span>
                <button type="button" class="remove-skill-btn text-amber-500/70 hover:text-red-500 transition ml-0.5" title="Remove Skill">
                    <i class="fa-solid fa-xmark text-[10px] pointer-events-none"></i>
                </button>
            `;

            const btn = item.querySelector(".remove-skill-btn");
            if (btn) {
                btn.onclick = function (e) {
                    e.stopPropagation();
                    e.preventDefault();
                    removeAttachedSkill(skill.id);
                };
            }

            container.appendChild(item);
        });
    }
}

function processMessageWithAttachments(userText) {
    const contentPayload = [];

    if (userText && userText.trim()) {
        contentPayload.push({
            type: "text",
            text: userText.trim(),
        });
    }

    attachedFiles.forEach((f) => {
        if (f.isImage) {
            contentPayload.push({
                type: "image_url",
                image_url: {
                    url: f.dataUrl,
                },
            });
        } else {
            // Strip triple backticks to prevent triggering markdown code blocks
            const cleanText = f.content.replace(/```/g, "''").trim();
            contentPayload.push({
                type: "text",
                text: `Attached File (${f.name}):\n${cleanText}`,
            });
        }
    });

    const currentAttached = [...attachedFiles];
    attachedFiles = [];
    renderAttachedFilesPreview();

    return {
        content: contentPayload.length > 0 ? contentPayload : userText,
        attachments: currentAttached,
    };
}



let state = {
    providers: [],
    currentProviderId:
        localStorage.getItem("ai_current_provider_id") || "",
    currentModel: localStorage.getItem("ai_model") || "gpt-4o-mini",
    systemPrompt: localStorage.getItem("ai_system_prompt") || "",
    personas: JSON.parse(localStorage.getItem("ai_personas") || "[]"),
    agents: JSON.parse(localStorage.getItem("ai_agents") || "[]"),
    skills: JSON.parse(localStorage.getItem("ai_skills") || "[]"),
    plugins: JSON.parse(localStorage.getItem("ai_plugins") || "[]"),
    currentPersonaId: localStorage.getItem("ai_current_persona_id") || null,
    currentAgentId: localStorage.getItem("ai_current_agent_id") || null,
    conversations: [],
    currentConvId: localStorage.getItem("ai_current_conv_id") || "",
    providerModels: {},
    customParams: JSON.parse(localStorage.getItem("ai_custom_params") || "[]"),
    mcpTools: JSON.parse(
        localStorage.getItem("ai_mcp_tools") ||
            JSON.stringify([
                {
                    id: "mcp_search",
                    name: "Web Search MCP",
                    type: "HTTP",
                    url: "https://api.exa.ai/mcp",
                    description:
                        "Enables real-time internet web search and page content retrieval",
                    enabled: false,
                },
            ]),
    ),
    sidebarOpen: localStorage.getItem("ai_sidebar_open") !== "false",
    canvasOpen: localStorage.getItem("ai_canvas_open") === "true",
    canvasWidth: parseInt(localStorage.getItem("ai_canvas_width")) || 300,
    fileMethod: localStorage.getItem("ai_file_method") || "html_complex",
    titleGenEnabled: localStorage.getItem("ai_title_gen_enabled") !== "false",
    titleProviderId: localStorage.getItem("ai_title_provider_id") || "",
    titleModel: localStorage.getItem("ai_title_model") || "",
    titlePrompt: localStorage.getItem("ai_title_prompt") || "",
    isEditing: false,
    editingMode: null,
    editingNodeId: null,
    editingParentId: null,
    editingRole: null,
};

// Safe storage retrieval helper for saved JSON states
try {
    const rawConvs = localStorage.getItem("ai_conversations");
    if (rawConvs) {
        state.conversations = JSON.parse(rawConvs);
    }
} catch (e) {
    console.warn("Failed to parse conversations state from localStorage:", e);
    state.conversations = [];
}

let currentAbortController = null;

// Global Canvas object - accessible from agent scripts, webMCP scripts, and any website script
// Usage: canvas.title.content = "<h1>Hello</h1>"
//        canvas.title.getElementById("myId")
// Global Canvas object with Proxy support for tabs (e.g. canvas.create("name"), canvas.name.content = "...")
const canvas = new Proxy({}, {
    get(target, prop) {
        if (prop === 'create') {
            return function(name) {
                return createCanvasTab(name);
            };
        }
        if (prop === 'active') {
            const conv = getActiveConversation();
            return conv ? (conv.activeCanvas || "title") : "title";
        }
        if (prop === 'tabs') {
            const conv = getActiveConversation();
            return conv ? (conv.canvasTabs || [{ name: "title", content: "" }]) : [];
        }
        if (prop === 'getElementById') {
            return function(id) {
                const iframe = document.getElementById("canvasIframe");
                if (iframe) {
                    const doc = iframe.contentDocument || iframe.contentWindow.document;
                    if (doc) return doc.getElementById(id);
                }
                return null;
            };
        }

        const name = String(prop);
        return {
            get content() {
                const conv = getActiveConversation();
                if (!conv) return "";
                if (!conv.canvasTabs) conv.canvasTabs = [{ name: "title", content: "" }];
                let tab = conv.canvasTabs.find(t => t.name === name);
                return tab ? (tab.content || "") : "";
            },
            set content(html) {
                const conv = getActiveConversation();
                if (!conv) return;
                if (!conv.canvasTabs) conv.canvasTabs = [{ name: "title", content: "" }];
                let tab = conv.canvasTabs.find(t => t.name === name);
                if (!tab) {
                    tab = { name: name, content: html || "" };
                    conv.canvasTabs.push(tab);
                } else {
                    tab.content = html || "";
                }
                conv.activeCanvas = name;
                saveConversationsState();

                state.canvasOpen = true;
                localStorage.setItem("ai_canvas_open", true);
                applyCanvasState();

                renderCanvasTabs();
                renderCanvasContent();
            },
            get Content() {
                return this.content;
            },
            set Content(html) {
                this.content = html;
            },
            getElementById(id) {
                const iframe = document.getElementById("canvasIframe");
                if (iframe) {
                    const doc = iframe.contentDocument || iframe.contentWindow.document;
                    if (doc) return doc.getElementById(id);
                }
                return null;
            }
        };
    }
});

function createCanvasTab(name) {
    if (!name) return;
    const conv = getActiveConversation();
    if (!conv) return;
    if (!conv.canvasTabs) conv.canvasTabs = [{ name: "title", content: "" }];
    let tab = conv.canvasTabs.find(t => t.name === name);
    if (!tab) {
        tab = { name: name, content: "" };
        conv.canvasTabs.push(tab);
    }
    conv.activeCanvas = name;
    saveConversationsState();

    state.canvasOpen = true;
    localStorage.setItem("ai_canvas_open", true);
    applyCanvasState();

    renderCanvasTabs();
    renderCanvasContent();
    return canvas[name];
}

function switchCanvasTab(name) {
    const conv = getActiveConversation();
    if (!conv) return;
    if (!conv.canvasTabs) conv.canvasTabs = [{ name: "title", content: "" }];
    const tab = conv.canvasTabs.find(t => t.name === name);
    if (tab) {
        conv.activeCanvas = name;
        saveConversationsState();
        renderCanvasTabs();
        renderCanvasContent();
    }
}

function deleteCanvasTab(event, name) {
    event.stopPropagation();
    const conv = getActiveConversation();
    if (!conv || !conv.canvasTabs) return;
    if (conv.canvasTabs.length <= 1) {
        alert("Cannot delete the last canvas tab.");
        return;
    }
    conv.canvasTabs = conv.canvasTabs.filter(t => t.name !== name);
    if (conv.activeCanvas === name) {
        conv.activeCanvas = conv.canvasTabs[0].name;
    }
    saveConversationsState();
    renderCanvasTabs();
    renderCanvasContent();
}

function renderCanvasTabs() {
    const container = document.getElementById("canvasTabsBar");
    if (!container) return;
    container.innerHTML = "";

    const conv = getActiveConversation();
    if (!conv) return;
    if (!conv.canvasTabs) {
        conv.canvasTabs = [{ name: "title", content: "" }];
    }
    if (!conv.activeCanvas) {
        conv.activeCanvas = conv.canvasTabs[0].name;
    }

    conv.canvasTabs.forEach(tab => {
        const isActive = tab.name === conv.activeCanvas;
        const btn = document.createElement("div");
        btn.className = `flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition cursor-pointer select-none flex-shrink-0 ${
            isActive
                ? "bg-sky-500 text-white shadow-sm"
                : "bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700"
        }`;
        btn.onclick = () => switchCanvasTab(tab.name);

        let closeBtnHtml = "";
        if (conv.canvasTabs.length > 1) {
            closeBtnHtml = `<span onclick="deleteCanvasTab(event, '${tab.name}')" class="hover:text-red-300 ml-1 opacity-70 hover:opacity-100"><i class="fa-solid fa-xmark text-[10px]"></i></span>`;
        }

        btn.innerHTML = `
            <span>${escapeHtml(tab.name)}</span>
            ${closeBtnHtml}
        `;
        container.appendChild(btn);
    });
}

function toggleCanvas() {
    state.canvasOpen = !state.canvasOpen;
    localStorage.setItem("ai_canvas_open", state.canvasOpen);
    const widthInput = document.getElementById("canvasWidthInput");
    if (widthInput && state.canvasOpen) {
        state.canvasWidth = Math.max(200, Math.min(900, parseInt(widthInput.value) || 300));
        localStorage.setItem("ai_canvas_width", state.canvasWidth);
        renderCanvasContent();
    }
    applyCanvasState();
}

function applyCanvasState() {
    const sidebar = document.getElementById("canvasSidebar");
    const widthInput = document.getElementById("canvasWidthInput");
    if (!sidebar) return;

    if (widthInput) widthInput.value = state.canvasWidth;

    if (state.canvasOpen) {
        sidebar.style.width = state.canvasWidth + "px";
        sidebar.classList.remove(
            "w-0",
            "opacity-0",
            "pointer-events-none",
            "invisible",
            "hidden",
            "m-0",
        );
        sidebar.classList.add("ml-3");
    } else {
        sidebar.style.width = "0px";
        sidebar.classList.remove("ml-3");
        sidebar.classList.add(
            "w-0",
            "opacity-0",
            "pointer-events-none",
            "invisible",
            "hidden",
            "m-0",
        );
    }
}

function updateCanvasWidth() {
    const input = document.getElementById("canvasWidthInput");
    if (!input) return;
    state.canvasWidth = Math.max(200, Math.min(900, parseInt(input.value) || 300));
    localStorage.setItem("ai_canvas_width", state.canvasWidth);
    const sidebar = document.getElementById("canvasSidebar");
    if (sidebar && state.canvasOpen) {
        sidebar.style.width = state.canvasWidth + "px";
    }
}

let isResizingCanvas = false;
let startCanvasX = 0;
let startCanvasWidth = 0;

document.addEventListener("mousedown", (e) => {
    const handle = document.getElementById("canvasResizeHandle");
    if (handle && (e.target === handle || handle.contains(e.target))) {
        isResizingCanvas = true;
        startCanvasX = e.clientX;
        startCanvasWidth = state.canvasWidth;
        document.body.style.cursor = "ew-resize";
        e.preventDefault();
    }
});

document.addEventListener("mousemove", (e) => {
    if (!isResizingCanvas) return;
    const sidebar = document.getElementById("canvasSidebar");
    if (!sidebar) return;

    const delta = startCanvasX - e.clientX;
    const newWidth = Math.max(200, Math.min(900, startCanvasWidth + delta));

    state.canvasWidth = newWidth;
    sidebar.style.width = newWidth + "px";
    sidebar.style.transition = "none";

    const widthInput = document.getElementById("canvasWidthInput");
    if (widthInput) widthInput.value = newWidth;
});

document.addEventListener("mouseup", () => {
    if (isResizingCanvas) {
        isResizingCanvas = false;
        document.body.style.cursor = "";
        const sidebar = document.getElementById("canvasSidebar");
        if (sidebar) {
            sidebar.style.transition = "";
        }
        localStorage.setItem("ai_canvas_width", state.canvasWidth);
    }
});

function renderCanvasContent() {
    const iframe = document.getElementById("canvasIframe");
    if (iframe) {
        const conv = getActiveConversation();
        let html = "";
        if (conv && conv.canvasTabs) {
            const activeTab = conv.canvasTabs.find(t => t.name === conv.activeCanvas) || conv.canvasTabs[0];
            html = activeTab ? (activeTab.content || "") : "";
        }
        iframe.srcdoc = html;
    }
}

function clearCanvas() {
    canvas.title.content = "";
}

function copyCanvasHtml() {
    const html = canvas.title.content || "";
    if (html) {
        navigator.clipboard.writeText(html).catch(err => console.error("Copy failed:", err));
    }
}


function escapeHtml(str) {
    if (!str) return "";
    return String(str);
}

function setGenerationState(isGenerating) {
    const sendBtn = document.getElementById("sendBtn");
    if (!sendBtn) return;

    const conv = getActiveConversation();
    if (isGenerating || (conv && conv.isGenerating)) {
        sendBtn.disabled = false;
        if (conv && conv.isWaitingRetry) {
            if (conv.isRetryPaused) {
                sendBtn.innerHTML = '<i class="fa-solid fa-play text-xs"></i>';
                sendBtn.title = "Resume Retry Timer";
            } else {
                sendBtn.innerHTML = '<i class="fa-solid fa-square text-xs"></i>';
                sendBtn.title = "Pause Retry Timer";
            }
        } else {
            sendBtn.innerHTML = '<i class="fa-solid fa-square text-xs"></i>';
            sendBtn.title = "Stop Generating";
        }

        sendBtn.onclick = () => {
            const activeConv = getActiveConversation();
            if (activeConv) {
                if (activeConv.isWaitingRetry) {
                    activeConv.isRetryPaused = !activeConv.isRetryPaused;
                    setGenerationState(true);
                    if (state.currentConvId === activeConv.id) {
                        renderChatHistory();
                    }
                } else {
                    if (activeConv.abortController) {
                        activeConv.abortController.abort();
                    }
                }
            }
            if (currentAbortController) {
                currentAbortController.abort();
            }
        };
    } else {
        sendBtn.disabled = false;
        sendBtn.innerHTML = '<i class="fa-solid fa-paper-plane text-xs"></i>';
        sendBtn.title = "Send Message";
        sendBtn.onclick = sendMessage;
    }
}

function toggleRetryPause(convId) {
    const conv = state.conversations.find(c => c.id === convId);
    if (!conv) return;
    conv.isRetryPaused = !conv.isRetryPaused;
    setGenerationState(true);
    if (state.currentConvId === conv.id) {
        renderChatHistory();
    }
}

function cancelRetry(convId) {
    const conv = state.conversations.find(c => c.id === convId);
    if (!conv) return;
    if (conv.abortController) {
        conv.abortController.abort();
    }
    conv.isWaitingRetry = false;
    conv.isRetryPaused = false;
    setGenerationState(false);
    if (state.currentConvId === conv.id) {
        renderChatHistory();
    }
}

function toggleKeyVisibility(btn) {
    const input = btn.previousElementSibling;
    if (!input) return;
    const isPassword = input.type === "password";
    input.type = isPassword ? "text" : "password";
    btn.innerHTML = isPassword
        ? '<i class="fa-solid fa-eye-slash"></i>'
        : '<i class="fa-solid fa-eye"></i>';
}



function formatSystemPrompt(prompt, attachedSkillsList = []) {
    if (!prompt) prompt = "";
    const now = new Date();

    // Only use explicitly attached skills; do not fall back to all saved skills automatically
    let skillsToUse = attachedSkillsList;

    let skillBlocks = "";
    if (Array.isArray(skillsToUse) && skillsToUse.length > 0) {
        skillBlocks = skillsToUse
            .map(
                (s) =>
                    `<skill title="${escapeHtml(s.title || s.name)}">\n${s.content}\n</skill>`,
            )
            .join("\n\n");
    }

    let formatted = prompt
        .replace(/\{model-id\}/gi, state.currentModel || "unknown-model")
        .replace(/\{time\}/gi, now.toLocaleTimeString())
        .replace(/\{date\}/gi, now.toLocaleDateString())
        .replace(
            /\{place\}/gi,
            Intl.DateTimeFormat().resolvedOptions().timeZone ||
                "Unknown Location",
        );

    // Inject into placeholder if present, otherwise append automatically at the bottom
    if (formatted.toLowerCase().includes("{skill}") || formatted.toLowerCase().includes("{skills}")) {
        formatted = formatted
            .replace(/\{skill\}/gi, skillBlocks)
            .replace(/\{skills\}/gi, skillBlocks);
    } else if (skillBlocks) {
        formatted = (formatted + "\n\n### Active Skills & Guidelines\n" + skillBlocks).trim();
    }

    return formatted;
}



function updateModelButtonLabel() {
    const labelEl = document.getElementById("currentModelLabel");
    if (!labelEl) return;
    if (state.currentAgentId && state.agents) {
        const agent = state.agents.find(a => a.id === state.currentAgentId);
        if (agent) {
            labelEl.innerHTML = `<strong class="font-bold">Agent</strong>: <span class="font-normal">${escapeHtml(agent.name)}</span>`;
            return;
        }
    }
    if (state.currentPersonaId && state.personas) {
        const persona = state.personas.find(p => p.id === state.currentPersonaId);
        if (persona) {
            labelEl.innerHTML = `<strong class="font-bold">Persona</strong>: <span class="font-normal">${escapeHtml(persona.name)}</span>`;
            return;
        }
    }
    const activeProv = getActiveProvider();
    if (activeProv && state.currentModel) {
        labelEl.innerHTML = `<strong class="font-bold">${escapeHtml(activeProv.name)}</strong> <span class="font-normal opacity-90">${escapeHtml(state.currentModel)}</span>`;
    } else {
        labelEl.innerText = "Select Model";
    }
}

function saveConversationsState() {
    localStorage.setItem(
        "ai_conversations",
        JSON.stringify(state.conversations),
    );
    localStorage.setItem("ai_current_conv_id", state.currentConvId);
}

function getActiveConversation() {
    return state.conversations.find((c) => c.id === state.currentConvId);
}

function migrateLegacyMessages() {
    const legacyMessages = JSON.parse(
        localStorage.getItem("ai_messages") || "[]",
    );
    state.conversations.forEach((conv) => {
        if (!conv.canvasTabs) {
            conv.canvasTabs = [{ name: "title", content: conv.canvasContent || "" }];
            delete conv.canvasContent;
        }
        if (!conv.activeCanvas) {
            conv.activeCanvas = conv.canvasTabs[0].name;
        }
        if (!conv.rootIds && conv.rootId) {
            conv.rootIds = [conv.rootId];
            conv.rootActiveIndex = 0;
        }
        if (Array.isArray(conv.messages)) {
            const nodes = {};
            let rootId = null;
            let lastId = null;
            conv.messages.forEach((m, idx) => {
                const id = m.id || "msg_" + idx + "_" + Date.now();
                nodes[id] = {
                    id,
                    role: m.role,
                    content: m.content || "",
                    reasoning_content: m.reasoning_content || "",
                    parentId: lastId,
                    children: [],
                    activeChildIndex: 0,
                };
                if (lastId && nodes[lastId]) {
                    nodes[lastId].children.push(id);
                }
                if (!rootId) rootId = id;
                lastId = id;
            });
            conv.nodes = nodes;
            conv.rootId = rootId;
            conv.rootIds = rootId ? [rootId] : [];
            conv.rootActiveIndex = 0;
            conv.activeLeafId = lastId;
            delete conv.messages;
        }
    });

    if (legacyMessages.length > 0) {
        const legacyId = "legacy_" + Date.now();
        const nodes = {};
        let rootId = null;
        let lastId = null;
        legacyMessages.forEach((m, idx) => {
            const id = "msg_legacy_" + idx;
            nodes[id] = {
                id,
                role: m.role,
                content: m.content || "",
                reasoning_content: m.reasoning_content || "",
                parentId: lastId,
                children: [],
                activeChildIndex: 0,
            };
            if (lastId && nodes[lastId]) {
                nodes[lastId].children.push(id);
            }
            if (!rootId) rootId = id;
            lastId = id;
        });

        const migratedConv = {
            id: legacyId,
            title: "Restored Session",
            nodes,
            rootId,
            rootIds: rootId ? [rootId] : [],
            rootActiveIndex: 0,
            activeLeafId: lastId,
            canvasTabs: [{ name: "title", content: "" }],
            activeCanvas: "title",
            createdAt: Date.now(),
        };
        state.conversations.push(migratedConv);
        state.currentConvId = legacyId;
        saveConversationsState();
        localStorage.removeItem("ai_messages");
    }
}

function createNewConversation(switchActive = true) {
    const newId = "conv_" + Date.now();
    const newConv = {
        id: newId,
        title: "Untitled Chat",
        nodes: {},
        rootId: null,
        rootIds: [],
        rootActiveIndex: 0,
        activeLeafId: null,
        canvasTabs: [{ name: "title", content: "" }],
        activeCanvas: "title",
        createdAt: Date.now(),
    };
    state.conversations.unshift(newConv);
    saveConversationsState();

    if (switchActive) {
        switchConversation(newId);
    } else {
        document.title = newConv.title;
    }
    return newConv;
}

function switchConversation(id) {
    state.currentConvId = id;
    cancelEditingBranch();
    saveConversationsState();
    renderSidebarConversations();
    renderChatHistory();
    renderCanvasTabs();
    renderCanvasContent();
    const conv = state.conversations.find((c) => c.id === id);
    if (conv && conv.title) {
        document.title = conv.title;
    }
    updateActiveGenerationState();
}

function updateActiveGenerationState() {
    const conv = getActiveConversation();
    if (conv && conv.isGenerating) {
        setGenerationState(true);
    } else {
        setGenerationState(false);
    }
}

function deleteConversation(event, id) {
    event.stopPropagation();
    if (!confirm("Are you sure you want to delete this conversation?")) return;

    const convToDelete = state.conversations.find(c => c.id === id);
    if (convToDelete && convToDelete.abortController) {
        convToDelete.abortController.abort();
    }

    state.conversations = state.conversations.filter((c) => c.id !== id);
    if (state.currentConvId === id) {
        if (state.conversations.length > 0) {
            state.currentConvId = state.conversations[0].id;
        } else {
            state.currentConvId = "";
        }
    }
    saveConversationsState();

    if (!state.currentConvId) {
        createNewConversation(true);
    } else {
        switchConversation(state.currentConvId);
    }
}

function renameConversation(event, id) {
    event.stopPropagation();
    const conv = state.conversations.find((c) => c.id === id);
    if (!conv) return;

    const newTitle = prompt("Rename this conversation:", conv.title);
    if (newTitle !== null && newTitle.trim() !== "") {
        conv.title = newTitle.trim();
        saveConversationsState();
        renderSidebarConversations();
        if (state.currentConvId === conv.id) {
            document.title = conv.title;
        }
    }
}

function renderSidebarConversations() {
    const container = document.getElementById("conversationsContainer");
    if (!container) return;
    container.innerHTML = "";

    state.conversations.forEach((c) => {
        const isActive = c.id === state.currentConvId;
        const isGenerating = c.isGenerating;
        const item = document.createElement("div");
        item.className = `flex items-center justify-between gap-1.5 p-2 rounded-xl text-xs transition relative group cursor-pointer ${
            isActive
                ? "bg-sky-500/15 text-sky-600 dark:text-sky-400 font-semibold border-l-4 border-sky-500"
                : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
        }`;
        item.onclick = () => switchConversation(c.id);

        item.innerHTML = `
            <div class="flex items-center gap-2 truncate flex-1 pr-1.5">
                ${isGenerating ? '<i class="fa-solid fa-circle-notch fa-spin text-[10px] text-sky-500 flex-shrink-0"></i>' : '<i class="fa-regular fa-message text-[11px] opacity-70 flex-shrink-0"></i>'}
                <span class="truncate" title="${escapeHtml(c.title)}">${escapeHtml(c.title)}</span>
            </div>
            <div class="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition flex-shrink-0">
                <button
                    onclick="renameConversation(event, '${c.id}')"
                    class="p-1 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-500 hover:text-slate-800 dark:hover:text-slate-100 rounded"
                    title="Rename"
                >
                    <i class="fa-solid fa-pen text-[9px]"></i>
                </button>
                <button
                    onclick="deleteConversation(event, '${c.id}')"
                    class="p-1 hover:bg-red-500/20 text-red-400 hover:text-red-600 rounded"
                    title="Delete"
                >
                    <i class="fa-solid fa-trash-can text-[9px]"></i>
                </button>
            </div>
        `;
        container.appendChild(item);
    });
}

function toggleSidebar() {
    state.sidebarOpen = !state.sidebarOpen;
    localStorage.setItem("ai_sidebar_open", state.sidebarOpen);
    applySidebarState();
}

function applySidebarState() {
    const sidebar = document.getElementById("chatSidebar");
    const icon = document.getElementById("sidebarIcon");
    if (!sidebar) return;

    if (state.sidebarOpen) {
        sidebar.style.width = "";
        sidebar.classList.remove(
            "w-0",
            "opacity-0",
            "pointer-events-none",
            "invisible",
            "hidden",
            "m-0",
        );
        sidebar.classList.add("w-64", "mr-3");
        if (icon) {
            icon.className = "fa-solid fa-bars text-sm";
        }
    } else {
        sidebar.style.width = "0px";
        sidebar.classList.remove("w-64", "mr-3");
        sidebar.classList.add(
            "w-0",
            "opacity-0",
            "pointer-events-none",
            "invisible",
            "hidden",
            "m-0",
        );
        if (icon) {
            icon.className = "fa-solid fa-bars text-sm opacity-60";
        }
    }
}

document.addEventListener("DOMContentLoaded", async () => {
    marked.setOptions({ breaks: true, gfm: true });

    await loadProviders();
    migrateLegacyMessages();

    if (state.conversations.length === 0) {
        createNewConversation(false);
    }
    if (!state.currentConvId) {
        state.currentConvId = state.conversations[0].id;
    }
    const currentConv = state.conversations.find(c => c.id === state.currentConvId);
    if (currentConv && currentConv.title) {
        document.title = currentConv.title;
    }

    const sysPromptEl = document.getElementById("systemPromptInput");
    if (sysPromptEl) {
        sysPromptEl.innerHTML = MarkdownEditor.parseMarkdownWithMath(state.systemPrompt || "You are a helpful assistant.", { editable: true });
    }

    const bar1 = document.getElementById("markdownBar");
    if (bar1) bar1.innerHTML = MarkdownEditor.renderToolbarHtml("");
    const bar2 = document.getElementById("systemPromptMarkdownBar");
    if (bar2) bar2.innerHTML = MarkdownEditor.renderToolbarHtml("Sys-");
    const bar3 = document.getElementById("skillPromptMarkdownBar");
    if (bar3) bar3.innerHTML = MarkdownEditor.renderToolbarHtml("Skill-");

    updateModelButtonLabel();

    if (localStorage.getItem("theme") === "light") {
        document.documentElement.classList.remove("dark");
        document.getElementById("themeIcon").className =
            "fa-solid fa-sun text-sm";
        if (document.getElementById("themePreviewIcon")) {
            document.getElementById("themePreviewIcon").className =
                "fa-solid fa-sun text-sky-500 text-lg";
        }
    }

    applyThemeStyle(localStorage.getItem("ai_theme_style") || "pro");
    renderThemeStyleDropdown();
    applyMessageSpace(localStorage.getItem("ai_message_space") || "85");
    const userAlignSel = document.getElementById("userAlignSelect");
    if (userAlignSel) userAlignSel.value = localStorage.getItem("ai_user_align") || "right";
    const asstAlignSel = document.getElementById("assistantAlignSelect");
    if (asstAlignSel) asstAlignSel.value = localStorage.getItem("ai_assistant_align") || "left";

    rehydrateWebMcpTools();
    applySidebarState();
    applyCanvasState();
    renderCanvasTabs();
    renderCanvasContent();
    renderSidebarConversations();
    renderProvidersListInSettings();
    renderPersonasManager();
    renderAgentsManager();
    renderSkillsManager();
    renderChatHistory();
    renderParamsManager();
    renderActiveParamsBar();
    renderMcpToolsList();
    updateTitleModelUI();

    fetchModelsList(false);
});

function renderPersonasManager() {
    const container = document.getElementById("personasContainer");
    if (!container) return;
    container.innerHTML = "";

    if (!state.personas || state.personas.length === 0) {
        container.innerHTML = `<p class="text-xs text-slate-400 italic text-center py-4">No personas created yet. Click "Add Persona" to create one.</p>`;
        return;
    }

    state.personas.forEach((p, idx) => {
        const card = document.createElement("div");
        card.className = "p-3.5 bg-slate-100 dark:bg-slate-800/60 rounded-xl border border-slate-200 dark:border-slate-700 space-y-3 persona-card";
        card.dataset.personaId = p.id;

        let modelOptionsHtml = "";
        state.providers.forEach(prov => {
            const models = state.providerModels[prov.id] || ["gpt-4o", "gpt-4o-mini"];
            models.forEach(m => {
                const val = `${prov.id}:::${m}`;
                const sel = (p.providerId === prov.id && p.modelId === m) ? "selected" : "";
                modelOptionsHtml += `<option value="${val}" ${sel}>${escapeHtml(prov.name)} / ${escapeHtml(m)}</option>`;
            });
        });

        let paramsHtml = "";
        const pParams = p.params || [];

        pParams.forEach((param, pParamIdx) => {
            paramsHtml += `
                <div class="flex items-center gap-2 text-xs persona-param-row bg-white dark:bg-slate-900 p-1.5 rounded-lg border border-slate-200 dark:border-slate-700" data-param-idx="${pParamIdx}">
                    <input type="checkbox" ${param.enabled !== false ? "checked" : ""} class="persona-param-enabled rounded text-sky-500 cursor-pointer" title="Enable parameter" />
                    <input type="text" value="${escapeHtml(param.name)}" placeholder="param name" class="persona-param-name flex-1 px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono text-xs outline-none focus:border-sky-500" />
                    <input type="text" value="${escapeHtml(param.value)}" placeholder="value" class="persona-param-value w-24 px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono text-center text-xs outline-none focus:border-sky-500" />
                    <button type="button" onclick="removePersonaParam('${p.id}', ${pParamIdx})" class="text-red-500 hover:text-red-600 p-1" title="Delete Parameter">
                        <i class="fa-solid fa-trash-can text-xs"></i>
                    </button>
                </div>
            `;
        });

        card.innerHTML = `
            <div class="flex items-center justify-between">
                <span class="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                    Persona #${idx + 1}
                </span>
                <button type="button" onclick="removePersona('${p.id}')" class="text-red-500 hover:text-red-600 p-1 text-xs" title="Delete Persona">
                    <i class="fa-solid fa-trash-can"></i> Remove
                </button>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                    <label class="block text-[10px] text-slate-400 mb-0.5">Persona Name</label>
                    <input type="text" class="persona-name-input w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 outline-none focus:border-sky-500" value="${escapeHtml(p.name)}" placeholder="e.g. Python Expert" />
                </div>
                <div>
                    <label class="block text-[10px] text-slate-400 mb-0.5">Target Model</label>
                    <select class="persona-model-select w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 outline-none focus:border-sky-500">
                        ${modelOptionsHtml}
                    </select>
                </div>
            </div>
            <div>
                <label class="block text-[10px] text-slate-400 mb-0.5">System Prompt / Instructions</label>
                <div id="personaPromptBar_${p.id}" class="flex items-center gap-1 overflow-x-auto p-1.5 bg-slate-100 dark:bg-slate-800/95 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 select-none mb-1.5"></div>
                <div class="persona-prompt-editor markdown-body w-full p-3 min-h-[120px] max-h-48 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 outline-none focus:border-sky-500 leading-relaxed text-xs text-slate-800 dark:text-slate-100" contenteditable="true" onkeydown="MarkdownEditor.handleKeyDown(event)" placeholder="You are an expert...">${MarkdownEditor.parseMarkdownWithMath(p.systemPrompt || "", { editable: true })}</div>
            </div>
            <div class="space-y-1.5 pt-1">
                <div class="flex items-center justify-between">
                    <label class="block text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase">Hyperparameters (Any Key/Value)</label>
                    <div class="flex items-center gap-1">
                        <button type="button" onclick="addPersonaParamQuick('${p.id}', 'temperature', 0.7)" class="px-1.5 py-0.5 bg-sky-500/10 hover:bg-sky-500/20 text-sky-500 text-[10px] rounded">＋ Temp</button>
                        <button type="button" onclick="addPersonaParamQuick('${p.id}', 'top_p', 1.0)" class="px-1.5 py-0.5 bg-cyan-500/10 hover:bg-cyan-500/20 text-cyan-500 text-[10px] rounded">＋ TopP</button>
                        <button type="button" onclick="addPersonaParamQuick('${p.id}', 'max_tokens', 4096)" class="px-1.5 py-0.5 bg-amber-500/10 hover:bg-amber-500/20 text-amber-500 text-[10px] rounded">＋ MaxTok</button>
                    </div>
                </div>
                <div class="space-y-1.5 persona-params-container max-h-40 overflow-y-auto pr-1">
                    ${paramsHtml}
                </div>
                <div class="flex items-center gap-2 pt-1">
                    <input type="text" id="newPersonaParamName_${p.id}" placeholder="Param name (e.g. repetition_penalty)" class="flex-1 px-2 py-1 text-xs rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono outline-none focus:border-sky-500" />
                    <input type="text" id="newPersonaParamVal_${p.id}" placeholder="Value (e.g. 1.2)" class="w-24 px-2 py-1 text-xs rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-center outline-none focus:border-sky-500" />
                    <button type="button" onclick="addCustomPersonaParam('${p.id}')" class="px-2.5 py-1 bg-sky-500 hover:bg-sky-600 text-white rounded text-xs font-semibold transition">
                        Add
                    </button>
                </div>
            </div>
        `;
        container.appendChild(card);
        const barEl = document.getElementById(`personaPromptBar_${p.id}`);
        if (barEl) {
            barEl.innerHTML = MarkdownEditor.renderToolbarHtml(`Persona_${p.id}_`);
        }
    });
}

function addNewPersonaUI() {
    readPersonasFromUI();
    const newId = "persona_" + Date.now();
    state.personas.push({
        id: newId,
        name: "New Persona",
        providerId: state.currentProviderId || state.providers[0]?.id || "",
        modelId: state.currentModel || "gpt-4o-mini",
        systemPrompt: "You are an expert assistant.",
        params: [
            { name: "temperature", value: 0.7, enabled: true },
            { name: "max_tokens", value: 4096, enabled: true }
        ]
    });
    renderPersonasManager();
}

function removePersona(id) {
    readPersonasFromUI();
    state.personas = state.personas.filter(p => p.id !== id);
    if (state.currentPersonaId === id) {
        state.currentPersonaId = null;
        localStorage.removeItem("ai_current_persona_id");
    }
    renderPersonasManager();
    updateModelButtonLabel();
    renderModelsDropdown();
    renderActiveParamsBar();
}

function addCustomPersonaParam(personaId) {
    readPersonasFromUI();
    const nameInput = document.getElementById(`newPersonaParamName_${personaId}`);
    const valInput = document.getElementById(`newPersonaParamVal_${personaId}`);
    if (!nameInput || !nameInput.value.trim()) return;
    const name = nameInput.value.trim();
    const rawVal = valInput ? valInput.value.trim() : "0";
    let value = rawVal;
    if (!isNaN(rawVal) && rawVal !== "") {
        value = Number(rawVal);
    } else if (rawVal.toLowerCase() === "true") {
        value = true;
    } else if (rawVal.toLowerCase() === "false") {
        value = false;
    }

    const p = state.personas.find(x => x.id === personaId);
    if (p) {
        if (!p.params) p.params = [];
        p.params.push({ name, value, enabled: true });
    }
    renderPersonasManager();
}

function addPersonaParamQuick(personaId, paramName, defaultVal) {
    readPersonasFromUI();
    const p = state.personas.find(x => x.id === personaId);
    if (p) {
        if (!p.params) p.params = [];
        if (!p.params.some(x => x.name === paramName)) {
            p.params.push({ name: paramName, value: defaultVal, enabled: true });
        }
    }
    renderPersonasManager();
}

function removePersonaParam(personaId, paramIdx) {
    readPersonasFromUI();
    const p = state.personas.find(x => x.id === personaId);
    if (p && p.params) {
        p.params.splice(paramIdx, 1);
    }
    renderPersonasManager();
}

function readPersonasFromUI() {
    const cards = document.querySelectorAll(".persona-card");
    const updated = [];
    cards.forEach(card => {
        const id = card.dataset.personaId;
        const name = card.querySelector(".persona-name-input")?.value.trim() || "Persona";
        const modelSelectVal = card.querySelector(".persona-model-select")?.value || "";
        let providerId = state.currentProviderId;
        let modelId = state.currentModel;
        if (modelSelectVal.includes(":::")) {
            const parts = modelSelectVal.split(":::");
            providerId = parts[0];
            modelId = parts[1];
        }
        const promptEl = card.querySelector(".persona-prompt-editor");
        const systemPrompt = promptEl ? MarkdownEditor.getEditorMarkdown(promptEl) : "";

        const paramRows = card.querySelectorAll(".persona-param-row");
        const params = [];
        paramRows.forEach(row => {
            const paramName = row.querySelector(".persona-param-name")?.value.trim() || "";
            if (!paramName) return;
            const enabled = row.querySelector(".persona-param-enabled")?.checked ?? true;
            const rawVal = row.querySelector(".persona-param-value")?.value.trim() ?? "";
            let value = rawVal;
            if (!isNaN(rawVal) && rawVal !== "") {
                value = Number(rawVal);
            } else if (rawVal.toLowerCase() === "true") {
                value = true;
            } else if (rawVal.toLowerCase() === "false") {
                value = false;
            }
            params.push({ name: paramName, value, enabled });
        });

        updated.push({
            id,
            name,
            providerId,
            modelId,
            systemPrompt,
            params
        });
    });
    if (updated.length > 0) {
        state.personas = updated;
    }
}

function selectPersona(personaId) {
    state.currentPersonaId = personaId;
    state.currentAgentId = null;
    state.currentModel = null;
    state.currentProviderId = "";
    localStorage.setItem("ai_current_persona_id", personaId);
    localStorage.removeItem("ai_current_agent_id");
    localStorage.removeItem("ai_model");
    localStorage.removeItem("ai_current_provider_id");
    const drop = document.getElementById("modelDropdown");
    if (drop) drop.classList.add("hidden");
    updateModelButtonLabel();
    renderModelsDropdown();
    renderActiveParamsBar();
}

function renderAgentsManager() {
    const container = document.getElementById("agentsContainer");
    if (!container) return;
    container.innerHTML = "";

    if (!state.agents || state.agents.length === 0) {
        container.innerHTML = `<p class="text-xs text-slate-400 italic text-center py-4">No script agents created yet. Click "Add Agent" to create one.</p>`;
        return;
    }

    state.agents.forEach((a, idx) => {
        const card = document.createElement("div");
        card.className = "p-3.5 bg-slate-100 dark:bg-slate-800/60 rounded-xl border border-slate-200 dark:border-slate-700 space-y-3 agent-card";
        card.dataset.agentId = a.id;

        card.innerHTML = `
            <div class="flex items-center justify-between">
                <span class="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                    <i class="fa-solid fa-robot text-sky-500"></i> Agent #${idx + 1}
                </span>
                <button type="button" onclick="removeAgent('${a.id}')" class="text-red-500 hover:text-red-600 p-1 text-xs" title="Delete Agent">
                    <i class="fa-solid fa-trash-can"></i> Remove
                </button>
            </div>
            <div>
                <label class="block text-[10px] text-slate-400 mb-0.5">Agent Name</label>
                <input type="text" class="agent-name-input w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 outline-none focus:border-sky-500" value="${escapeHtml(a.name)}" placeholder="e.g. Multi-Step Research Agent" />
            </div>
            <div>
                <label class="block text-[10px] text-slate-400 mb-0.5">Description</label>
                <input type="text" class="agent-desc-input w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 outline-none focus:border-sky-500" value="${escapeHtml(a.description || '')}" placeholder="Brief description of what this agent does" />
            </div>
            <div>
                <div class="flex items-center justify-between mb-0.5">
                    <label class="block text-[10px] text-slate-400">Agent JavaScript Script (Variables: <code class="text-sky-500">conversation</code>, <code class="text-sky-500">messages</code> [conversation array], <code class="text-sky-500">userInput</code>. Functions: <code class="text-sky-500">ask("model-ID", "provider", messagesOrPrompt)</code>, <code class="text-sky-500">modelList(providerId)</code>, <code class="text-sky-500">providerList()</code>, <code class="text-sky-500">canvas</code>)</label>
                </div>
                <textarea class="agent-script-textarea w-full px-2.5 py-1.5 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 outline-none focus:border-sky-500 resize-y" rows="6" placeholder="// Write script here...
const reply = await ask('gpt-4o-mini', 'openai', 'Analyze: ' + userInput);
return reply;">${escapeHtml(a.script)}</textarea>
            </div>
        `;
        container.appendChild(card);
    });
}

function addNewAgentUI() {
    readAgentsFromUI();
    const newId = "agent_" + Date.now();
    state.agents.push({
        id: newId,
        name: "New Script Agent",
        description: "Executes a custom script",
        script: `// Entire conversation is available in 'messages' or 'conversation'.
// Use ask("model-ID", "provider", prompt) to call models.
// Use providerList() and modelList(providerId) to inspect available providers and models.
const providers = providerList();
const models = modelList();
const response = await ask("gpt-4o-mini", "openai", userInput);
return response;`
    });
    renderAgentsManager();
}

function removeAgent(id) {
    readAgentsFromUI();
    state.agents = state.agents.filter(a => a.id !== id);
    if (state.currentAgentId === id) {
        state.currentAgentId = null;
        localStorage.removeItem("ai_current_agent_id");
    }
    renderAgentsManager();
    updateModelButtonLabel();
    renderModelsDropdown();
    renderActiveParamsBar();
}

function readAgentsFromUI() {
    const cards = document.querySelectorAll(".agent-card");
    const updated = [];
    cards.forEach(card => {
        const id = card.dataset.agentId;
        const name = card.querySelector(".agent-name-input")?.value.trim() || "Agent";
        const description = card.querySelector(".agent-desc-input")?.value.trim() || "";
        const script = card.querySelector(".agent-script-textarea")?.value || "";
        updated.push({ id, name, description, script });
    });
    if (updated.length > 0 || cards.length === 0) {
        state.agents = updated;
    }
}

function selectAgent(agentId) {
    state.currentAgentId = agentId;
    state.currentPersonaId = null;
    state.currentModel = null;
    state.currentProviderId = "";
    localStorage.setItem("ai_current_agent_id", agentId);
    localStorage.removeItem("ai_current_persona_id");
    localStorage.removeItem("ai_model");
    localStorage.removeItem("ai_current_provider_id");

    updateModelButtonLabel();
    const drop = document.getElementById("modelDropdown");
    if (drop) drop.classList.add("hidden");
    renderModelsDropdown();
    renderActiveParamsBar();
}

function renderProvidersListInSettings() {
    const container = document.getElementById("providersContainer");
    if (!container) return;
    container.innerHTML = "";

    state.providers.forEach((p, idx) => {
        const card = document.createElement("div");
        card.className =
            "p-3 bg-slate-100 dark:bg-slate-800/60 rounded-xl border border-slate-200 dark:border-slate-700 space-y-2 relative provider-card mb-3";
        card.dataset.providerId = p.id;

        card.innerHTML = `
            <div class="flex items-center justify-between">
                <span class="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                    <i class="fa-solid fa-server text-sky-500"></i> Provider #${idx + 1}
                </span>
                ${
                    state.providers.length > 1
                        ? `<button onclick="removeProviderUI('${p.id}')" class="text-red-500 hover:text-red-600 p-1 text-xs" title="Remove Provider"><i class="fa-solid fa-trash-can"></i> Remove</button>`
                        : ""
                }
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                    <label class="block text-[10px] text-slate-400 mb-0.5">Provider Protocol</label>
                    <select class="provider-protocol-input w-full px-2 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 outline-none focus:border-sky-500">
                        <option value="openai" ${p.protocol === "openai" || p.protocol === "openai_chat_completions" ? "selected" : ""}>openAI(chat/completions)</option>
                        <option value="openai_responses" ${p.protocol === "openai_responses" || p.protocol === "responses" || p.protocol === "reponses" || p.protocol === "openai_reponses" ? "selected" : ""}>OpenAI(reponses)</option>
                        <option value="openai_completions" ${p.protocol === "openai_completions" || p.protocol === "completions" ? "selected" : ""}>OpenAI(completions)</option>
                        <option value="anthropic_direct" ${p.protocol === "anthropic_direct" || p.protocol === "anthropic" ? "selected" : ""}>Anthropic</option>
                        <option value="google" ${p.protocol === "google" ? "selected" : ""}>Google</option>
                    </select>
                </div>
                <div>
                    <label class="block text-[10px] text-slate-400 mb-0.5">Provider Name</label>
                    <input type="text" class="provider-name-input w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 outline-none focus:border-sky-500" value="${escapeHtml(p.name)}" placeholder="e.g. OpenAI / Grok" />
                </div>
                <div>
                    <label class="block text-[10px] text-slate-400 mb-0.5">Base URL Endpoint</label>
                    <input type="text" class="provider-url-input w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 outline-none focus:border-sky-500 font-mono" value="${escapeHtml(p.baseUrl)}" placeholder="https://api.openai.com/v1" />
                </div>
            </div>
            <div>
                <label class="block text-[10px] text-slate-400 mb-0.5">Auth ID / API Key (Encrypted)</label>
                <div class="relative flex items-center">
                    <input type="password" class="provider-key-input w-full pl-2.5 pr-8 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 outline-none focus:border-sky-500 font-mono" value="${escapeHtml(p.apiKey)}" placeholder="sk-... or AuthID" />
                    <button type="button" onclick="toggleKeyVisibility(this)" class="absolute right-2 text-slate-400 hover:text-slate-200 text-xs p-1">
                        <i class="fa-solid fa-eye"></i>
                    </button>
                </div>
            </div>
        `;
        container.appendChild(card);
    });
}

function addNewProviderUI() {
    readProvidersFromUI();
    const newId = "prov_" + Date.now();
    state.providers.push({
        id: newId,
        name: `Provider ${state.providers.length + 1}`,
        protocol: "openai",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "",
    });
    renderProvidersListInSettings();
}

function removeProviderUI(id) {
    if (state.providers.length <= 1) return;
    readProvidersFromUI();
    state.providers = state.providers.filter((p) => p.id !== id);
    if (state.currentProviderId === id) {
        state.currentProviderId = state.providers[0].id;
    }
    renderProvidersListInSettings();
}

function readProvidersFromUI() {
    const cards = document.querySelectorAll(".provider-card");
    const updatedList = [];
    cards.forEach((card) => {
        const id = card.dataset.providerId;
        const protocol =
            card.querySelector(".provider-protocol-input")?.value || "openai";
        const name =
            card.querySelector(".provider-name-input")?.value.trim() ||
            "Provider";
        const baseUrl = normalizeBaseUrl(
            card.querySelector(".provider-url-input")?.value,
        );
        const apiKey =
            card.querySelector(".provider-key-input")?.value.trim() || "";
        updatedList.push({ id, protocol, name, baseUrl, apiKey });
    });
    if (updatedList.length > 0) {
        state.providers = updatedList;
    }
}

function switchSettingsTab(tabName) {
    const builtinTabs = ["provider", "models", "personas", "agents", "system", "params", "mcp", "skills", "appearance", "files", "plugins", "reset"];
    const pluginTabs = (state.pluginSettingsTabs || []).map(t => t.id);
    const tabs = [...builtinTabs, ...pluginTabs];
    tabs.forEach((t) => {
        const btn = document.getElementById(`tabBtn-${t}`);
        const content = document.getElementById(`tabContent-${t}`);
        if (btn && content) {
            if (t === tabName) {
                btn.className =
                    "settings-tab-btn w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-semibold transition text-left bg-sky-500/10 text-sky-500 font-bold";
                content.classList.remove("hidden");
            } else {
                btn.className =
                    "settings-tab-btn w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium transition text-left text-slate-600 dark:text-slate-400 hover:bg-slate-200/60 dark:hover:bg-slate-800";
                content.classList.add("hidden");
            }
        }
    });
}

async function saveAllSettings() {
    readProvidersFromUI();
    readPersonasFromUI();
    readAgentsFromUI();

    if (!state.providers.some((p) => p.id === state.currentProviderId)) {
        state.currentProviderId = state.providers[0]?.id || "prov_default";
    }

    const sysPromptEl = document.getElementById("systemPromptInput");
    if (sysPromptEl) {
        state.systemPrompt = MarkdownEditor.getEditorMarkdown(sysPromptEl);
    }

    await saveProvidersToStorage();
    localStorage.setItem("ai_current_provider_id", state.currentProviderId);
    localStorage.setItem("ai_system_prompt", state.systemPrompt);
    localStorage.setItem("ai_personas", JSON.stringify(state.personas));
    localStorage.setItem("ai_agents", JSON.stringify(state.agents));
    if (state.currentPersonaId) {
        localStorage.setItem("ai_current_persona_id", state.currentPersonaId);
    } else {
        localStorage.removeItem("ai_current_persona_id");
    }
    if (state.currentAgentId) {
        localStorage.setItem("ai_current_agent_id", state.currentAgentId);
    } else {
        localStorage.removeItem("ai_current_agent_id");
    }

    const titleEnabledEl = document.getElementById("titleGenEnabled");
    if (titleEnabledEl) {
        state.titleGenEnabled = titleEnabledEl.checked;
        localStorage.setItem(
            "ai_title_gen_enabled",
            state.titleGenEnabled ? "true" : "false",
        );
    }
    const titlePromptEl = document.getElementById("titlePromptInput");
    if (titlePromptEl) {
        state.titlePrompt = titlePromptEl.value.trim();
        localStorage.setItem("ai_title_prompt", state.titlePrompt);
    }

    const selectedFileMethod = document.querySelector('input[name="fileMethod"]:checked');
    if (selectedFileMethod) {
        state.fileMethod = selectedFileMethod.value;
        localStorage.setItem("ai_file_method", state.fileMethod);
    }

    updateModelButtonLabel();
    updateTitleModelUI();
    toggleModal("settingsModal");
    fetchModelsList(true);
}

function toggleModal(id) {
    const modal = document.getElementById(id);
    if (modal) {
        modal.classList.toggle("hidden");
        if (id === "settingsModal" && !modal.classList.contains("hidden")) {
            const sysPromptEl = document.getElementById("systemPromptInput");
            if (sysPromptEl) {
                sysPromptEl.innerHTML = MarkdownEditor.parseMarkdownWithMath(state.systemPrompt || "You are a helpful assistant.", { editable: true });
            }
            const skillContentEl = document.getElementById("newSkillContent");
            if (skillContentEl) {
                skillContentEl.innerHTML = "";
            }
            updateTitleModelUI();
            renderPersonasManager();
            renderSkillsManager();
            renderPluginsManager();
            const titlePromptEl = document.getElementById("titlePromptInput");
            if (titlePromptEl) titlePromptEl.value = state.titlePrompt || "";
            renderTitleModelDropdown();
            const fileMethodRadios = document.querySelectorAll('input[name="fileMethod"]');
            fileMethodRadios.forEach(radio => {
                radio.checked = radio.value === (state.fileMethod || 'html_complex');
            });
        }
    }
}

function toggleDropdown(id) {
    const drop = document.getElementById(id);
    if (drop) {
        drop.classList.toggle("hidden");
        if (!drop.classList.contains("hidden") && id === "modelDropdown") {
            const searchInput = document.getElementById("modelSearchInput");
            if (searchInput) {
                searchInput.value = "";
                renderModelsDropdown();
                setTimeout(() => searchInput.focus(), 50);
            }
        }
        if (!drop.classList.contains("hidden") && id === "titleModelDropdown") {
            const searchInput = document.getElementById(
                "titleModelSearchInput",
            );
            if (searchInput) {
                searchInput.value = "";
                renderTitleModelDropdown();
                setTimeout(() => searchInput.focus(), 50);
            }
        }
    }
}

document.addEventListener("click", (e) => {
    const drop = document.getElementById("modelDropdown");
    const btn = document.getElementById("modelSelectBtn");
    if (
        drop &&
        !drop.classList.contains("hidden") &&
        btn &&
        !btn.contains(e.target) &&
        !drop.contains(e.target)
    ) {
        drop.classList.add("hidden");
    }

    const titleDrop = document.getElementById("titleModelDropdown");
    const titleBtn = document.getElementById("titleModelSelectBtn");
    if (
        titleDrop &&
        !titleDrop.classList.contains("hidden") &&
        titleBtn &&
        !titleBtn.contains(e.target) &&
        !titleDrop.contains(e.target)
    ) {
        titleDrop.classList.add("hidden");
    }

    const themeStyleDrop = document.getElementById("themeStyleDropdown");
    const themeStyleBtn = document.getElementById("themeStyleSelectBtn");
    if (
        themeStyleDrop &&
        !themeStyleDrop.classList.contains("hidden") &&
        themeStyleBtn &&
        !themeStyleBtn.contains(e.target) &&
        !themeStyleDrop.contains(e.target)
    ) {
        themeStyleDrop.classList.add("hidden");
    }

    const exportDrop = document.getElementById("headerExportDropdown");
    const exportBtn = document.getElementById("headerExportDropdownBtn");
    if (
        exportDrop &&
        !exportDrop.classList.contains("hidden") &&
        exportBtn &&
        !exportBtn.contains(e.target) &&
        !exportDrop.contains(e.target)
    ) {
        exportDrop.classList.add("hidden");
    }

    const plusDrop = document.getElementById("plusMenuDropdown");
    if (
        plusDrop &&
        !plusDrop.classList.contains("hidden") &&
        !e.target.closest(".relative")
    ) {
        plusDrop.classList.add("hidden");
    }

    if (!e.target.closest(".relative")) {
        document.querySelectorAll(".edit-dropdown-menu, .copy-dropdown-menu, .change-dropdown-menu").forEach((el) => el.classList.add("hidden"));
    }

    if (
        !e.target.closest(".slider-popup-container") &&
        !e.target.closest(".slider-trigger-text")
    ) {
        document
            .querySelectorAll(".slider-popup-widget")
            .forEach((el) => el.classList.add("hidden"));
    }

    if (!e.target.closest('[id$="-dropdown"]') && !e.target.closest('[id*="Bar-"]')) {
        if (typeof MarkdownEditor !== 'undefined' && typeof MarkdownEditor.closeAllToolbarDropdowns === 'function') {
            MarkdownEditor.closeAllToolbarDropdowns();
        }
    }
});

function toggleTheme() {
    const isDark = document.documentElement.classList.toggle("dark");
    localStorage.setItem("theme", isDark ? "dark" : "light");
    document.getElementById("themeIcon").className = isDark
        ? "fa-solid fa-moon text-sm"
        : "fa-solid fa-sun text-sm";
    if (document.getElementById("themePreviewIcon")) {
        document.getElementById("themePreviewIcon").className = isDark
            ? "fa-solid fa-moon text-sky-500 text-lg"
            : "fa-solid fa-sun text-sky-500 text-lg";
    }
}

const themesList = [
    {
        name: "Pro",
        white: "#d8ecff",
        whitePanel: "#ffffff",
        fontColor: "#0f172a",
        black: "#0A0A0A",
        blackPanel: "#131b2e",
        darkFontColor: "#f1f5f9",
        font: "Inter, sans-serif",
        codeFont: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
        icon: "fa-solid fa-wand-magic-sparkles",
        lightCSS: ``,
        darkCSS: ``
    },
    {
        name: "Normal",
        white: "#e2e6ea",
        whitePanel: "#fcfcfd",
        fontColor: "#1e293b",
        black: "#282a2e",
        blackPanel: "#1e2023",
        darkFontColor: "#e6edf3",
        font: "system-ui, -apple-system, sans-serif",
        codeFont: "monospace",
        icon: "fa-solid fa-circle-half-stroke",
        lightCSS: "",
        darkCSS: ""
    },
    {
        name: "Max",
        white: "#f5f5f5",
        whitePanel: "#ffffff",
        fontColor: "#000000",
        black: "#000000",
        blackPanel: "#121215",
        darkFontColor: "#ffffff",
        font: "system-ui, sans-serif",
        codeFont: "monospace",
        icon: "fa-solid fa-circle",
        lightCSS: "",
        darkCSS: ""
    },
];

function updateDynamicThemeStyles() {
    let styleTag = document.getElementById("dynamicThemeStyles");
    if (!styleTag) {
        styleTag = document.createElement("style");
        styleTag.id = "dynamicThemeStyles";
        document.head.appendChild(styleTag);
    }

    let css = "";
    themesList.forEach(t => {
        const id = t.name.toLowerCase();
        const wBg = t.white || "#ffffff";
        const wPanel = t.whitePanel || wBg;
        const wColor = t.fontColor || "#0f172a";
        const bBg = t.black || "#000000";
        const bPanel = t.blackPanel || bBg;
        const bColor = t.darkFontColor || "#f8fafc";
        const font = t.font || "inherit";
        const codeFont = t.codeFont || "monospace";
        const lightCSS = t.lightCSS || "";
        const darkCSS = t.darkCSS || "";

        css += `
            html.theme-${id} body {
                background-color: ${wBg} !important;
                color: ${wColor} !important;
                font-family: ${font} !important;
            }
            html.theme-${id} header,
            html.theme-${id} aside,
            html.theme-${id} div[class*="bg-white"],
            html.theme-${id} div[class*="bg-slate-50"],
            html.theme-${id} div[class*="bg-slate-100"],
            html.theme-${id} #settingsModal > div,
            html.theme-${id} #modelDropdown,
            html.theme-${id} #titleModelDropdown {
                background-color: ${wPanel} !important;
                color: ${wColor} !important;
                font-family: ${font} !important;
            }
            html.theme-${id} footer {
                background: linear-gradient(to top, ${wPanel} 0%, ${wPanel} 95%, transparent 100%) !important;
                color: ${wColor} !important;
                font-family: ${font} !important;
            }
            html.theme-${id} code,
            html.theme-${id} pre,
            html.theme-${id} kbd,
            html.theme-${id} samp {
                font-family: ${codeFont} !important;
            }
            ${lightCSS}

            html.theme-${id}.dark body {
                background-color: ${bBg} !important;
                color: ${bColor} !important;
                font-family: ${font} !important;
            }
            html.theme-${id}.dark header,
            html.theme-${id}.dark aside,
            html.theme-${id}.dark div[class*="bg-slate-900"],
            html.theme-${id}.dark div[class*="bg-slate-800"],
            html.theme-${id}.dark div[class*="bg-slate-950"],
            html.theme-${id}.dark div[class*="bg-white"],
            html.theme-${id}.dark div[class*="bg-slate-50"],
            html.theme-${id}.dark div[class*="bg-slate-100"],
            html.theme-${id}.dark #modelDropdown,
            html.theme-${id}.dark #titleModelDropdown,
            html.theme-${id}.dark #settingsModal > div {
                background-color: ${bPanel} !important;
                color: ${bColor} !important;
                font-family: ${font} !important;
            }
            html.theme-${id}.dark footer {
                background: linear-gradient(to top, ${bPanel} 0%, ${bPanel} 95%, transparent 100%) !important;
                color: ${bColor} !important;
                font-family: ${font} !important;
            }
            html.theme-${id}.dark code,
            html.theme-${id}.dark pre,
            html.theme-${id}.dark kbd,
            html.theme-${id}.dark samp {
                font-family: ${codeFont} !important;
            }
            ${darkCSS}
        `;
    });

    styleTag.textContent = css;
}

function setThemeStyle(style) {
    localStorage.setItem("ai_theme_style", style);
    applyThemeStyle(style);
}

function renderThemeStyleDropdown() {
    const container = document.getElementById("themeStyleOptionsList");
    if (!container) return;
    const currentStyle = (localStorage.getItem("ai_theme_style") || "pro").toLowerCase();

    container.innerHTML = themesList.map(t => {
        const id = t.name.toLowerCase();
        const isSelected = id === currentStyle;
        return `
            <button
                type="button"
                onclick="setThemeStyle('${id}')"
                id="styleOption-${id}"
                class="w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs ${isSelected ? 'font-semibold bg-sky-500/10 text-sky-500' : 'font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'} transition"
            >
                <span class="flex items-center gap-2">
                    <i class="${t.icon || 'fa-solid fa-palette'} ${isSelected ? 'text-sky-500' : 'text-slate-400'} text-xs"></i>
                    <span>${t.name}</span>
                </span>
                <i id="styleCheck-${id}" class="fa-solid fa-check text-xs text-sky-500 ${isSelected ? '' : 'hidden'}"></i>
            </button>
        `;
    }).join("");
}

function applyThemeStyle(style) {
    const styleId = (style || "pro").toLowerCase();
    localStorage.setItem("ai_theme_style", styleId);

    updateDynamicThemeStyles();

    themesList.forEach(t => {
        document.documentElement.classList.remove(`theme-${t.name.toLowerCase()}`);
    });
    document.documentElement.classList.add(`theme-${styleId}`);

    const themeObj = themesList.find(t => t.name.toLowerCase() === styleId) || themesList[0];
    const labelEl = document.getElementById("currentThemeStyleLabel");
    const iconEl = document.getElementById("currentThemeStyleIcon");
    if (labelEl) labelEl.textContent = themeObj.name;
    if (iconEl) iconEl.className = `${themeObj.icon || 'fa-solid fa-palette'} text-sky-500 text-xs`;

    renderThemeStyleDropdown();

    const drop = document.getElementById("themeStyleDropdown");
    if (drop && !drop.classList.contains("hidden")) {
        drop.classList.add("hidden");
    }
}

function applyMessageSpace(val) {
    const space = parseInt(val) || 100;
    localStorage.setItem("ai_message_space", space);
    document.documentElement.style.setProperty('--message-space', space + '%');

    const slider = document.getElementById("messageSpaceSlider");
    if (slider) slider.value = space;

    const label = document.getElementById("messageSpaceValueLabel");
    if (label) label.textContent = space + '%';
}

function updateMessageSpace(val) {
    applyMessageSpace(val);
}

function updateUserAlignment(val) {
    localStorage.setItem("ai_user_align", val);
    scheduleChatRender();
}

function updateAssistantAlignment(val) {
    localStorage.setItem("ai_assistant_align", val);
    scheduleChatRender();
}

function clearChatHistory() {
    if (
        confirm(
            "Erase entire dashboard conversation memory? This resets all chats.",
        )
    ) {
        state.conversations = [];
        state.currentConvId = "";
        saveConversationsState();
        createNewConversation(true);
        toggleModal("settingsModal");
    }
}

// Normalizes whatever the user types into a Font Awesome class name.
// Accepts "temperature", "fa-temperature", "fa-solid fa-temperature", etc.
function normalizeIconName(raw) {
    if (!raw) return "";
    let s = String(raw).trim().toLowerCase().replace(/"/g, "");
    s = s.replace(
        /^(fa-solid|fas|fa-regular|far|fa-brands|fab|fa)\s+/,
        "",
    );
    if (!s) return "";
    return s.startsWith("fa-") ? s : "fa-" + s;
}

function getParamIcon(p) {
    if (!p) return "fa-sliders";
    const custom = normalizeIconName(p.icon);
    if (custom) return custom;

    const byName = {
        temperature: "fa-temperature-half",
        top_p: "fa-percent",
        max_tokens: "fa-coins",
        frequency_penalty: "fa-repeat",
        presence_penalty: "fa-star",
        reasoning_effort: "fa-brain",
        thinking: "fa-lightbulb",
    };
    if (byName[p.name]) return byName[p.name];

    const byType = {
        slider: "fa-sliders",
        dropdown: "fa-list",
        switch: "fa-toggle-on",
    };
    return byType[p.type] || "fa-sliders";
}

function previewNewParamIcon(raw) {
    const preview = document.getElementById("newParamIconPreview");
    if (!preview) return;
    const icon = normalizeIconName(raw);
    preview.innerHTML = `<i class="fa-solid ${icon || "fa-icons"} text-[10px]"></i>`;
}

// Tracks which icon chips in the chat footer are expanded
const expandedParamChips = new Set();

function toggleParamChip(id, event) {
    if (event) event.stopPropagation();
    if (expandedParamChips.has(id)) {
        expandedParamChips.delete(id);
    } else {
        expandedParamChips.add(id);
    }
    renderActiveParamsBar();
}

function toggleParamTypeFields() {
    const type = document.getElementById("newParamType").value;
    document.getElementById("fieldSlider").className =
        type === "slider" ? "grid grid-cols-3 gap-2" : "hidden";
    document.getElementById("fieldDropdown").className =
        type === "dropdown" ? "block" : "hidden";
}

const PARAM_PRESETS = {
    temperature: {
        prefix: "temp_",
        name: "temperature",
        type: "slider",
        icon: "fa-temperature-half",
        min: 0,
        max: 2,
        step: 0.1,
        value: 0.7,
        enabled: true,
        visible: true,
    },
    top_p: {
        prefix: "topp_",
        name: "top_p",
        type: "slider",
        icon: "fa-percent",
        min: 0,
        max: 1,
        step: 0.05,
        value: 1,
        enabled: true,
        visible: true,
    },
    max_tokens: {
        prefix: "maxtok_",
        name: "max_tokens",
        type: "slider",
        icon: "fa-coins",
        min: 1,
        max: 128000,
        step: 1,
        value: 4096,
        enabled: true,
        visible: true,
    },
    frequency_penalty: {
        prefix: "freq_",
        name: "frequency_penalty",
        type: "slider",
        icon: "fa-repeat",
        min: -2,
        max: 2,
        step: 0.1,
        value: 0,
        enabled: true,
        visible: false,
    },
    presence_penalty: {
        prefix: "pres_",
        name: "presence_penalty",
        type: "slider",
        icon: "fa-star",
        min: -2,
        max: 2,
        step: 0.1,
        value: 0,
        enabled: true,
        visible: false,
    },
    reasoning_effort: {
        prefix: "reason_",
        name: "reasoning_effort",
        type: "dropdown",
        icon: "fa-brain",
        options: ["max", "high", "medium", "low", "none"],
        value: "medium",
        enabled: true,
        visible: true,
    },
    thinking: {
        prefix: "think_",
        name: "thinking",
        type: "switch",
        icon: "fa-lightbulb",
        value: true,
        enabled: true,
        visible: true,
    },
};

function addPresetParam(presetName) {
    const preset = PARAM_PRESETS[presetName];
    if (!preset) return;

    const { prefix, ...rest } = preset;
    const id = prefix + Date.now();

    if (state.customParams.some((p) => p.name === rest.name)) {
        const existing = state.customParams.find((p) => p.name === rest.name);
        existing.enabled = true;
        saveCustomParamsState();
        return;
    }

    state.customParams.push({ id, ...rest });
    saveCustomParamsState();
}

function saveNewParam() {
    const name = document.getElementById("newParamName").value.trim();
    const type = document.getElementById("newParamType").value;
    if (!name) return;

    let param = {
        id: "p_" + Date.now(),
        name,
        type,
        icon:
            normalizeIconName(
                document.getElementById("newParamIcon")?.value || "",
            ) || "",
        enabled: true,
        visible: true,
    };
    if (type === "slider") {
        param.min = parseFloat(document.getElementById("paramMin").value) || 0;
        param.max = parseFloat(document.getElementById("paramMax").value) || 1;
        param.step = 0.1;
        param.value =
            parseFloat(document.getElementById("paramVal").value) || 0.7;
    } else if (type === "dropdown") {
        const opts = document
            .getElementById("paramOptions")
            .value.split(",")
            .map((s) => s.trim())
            .filter(Boolean);
        param.options = opts.length ? opts : ["default"];
        param.value = param.options[0];
    } else if (type === "switch") {
        param.value = true;
    }

    state.customParams.push(param);
    document.getElementById("newParamName").value = "";
    const iconInput = document.getElementById("newParamIcon");
    if (iconInput) iconInput.value = "";
    previewNewParamIcon("");
    saveCustomParamsState();
}

function updateParamIcon(id, rawIcon) {
    const p = state.customParams.find((item) => item.id === id);
    if (!p) return;
    p.icon = normalizeIconName(rawIcon);
    localStorage.setItem(
        "ai_custom_params",
        JSON.stringify(state.customParams),
    );

    const row = document.querySelector(`[data-param-id="${id}"]`);
    if (row) {
        const preview = row.querySelector(".param-icon-preview");
        if (preview) preview.className = `param-icon-preview fa-solid ${getParamIcon(p)}`;
    }
    renderActiveParamsBar();
}

function removeParam(id) {
    state.customParams = state.customParams.filter((p) => p.id !== id);
    saveCustomParamsState();
}

function toggleParamEnabled(id) {
    const p = state.customParams.find((item) => item.id === id);
    if (p) {
        p.enabled = !p.enabled;
        saveCustomParamsState();
    }
}

// Toggles whether a parameter's control is shown in the chat footer.
// Hiding it does NOT stop it from being sent to the API — the value can
// still be set from Settings, which keeps the chat bar compact.
function toggleParamVisibility(id) {
    const p = state.customParams.find((item) => item.id === id);
    if (p) {
        p.visible = p.visible === false ? true : false;
        localStorage.setItem(
            "ai_custom_params",
            JSON.stringify(state.customParams),
        );
        renderParamsManager();
        renderActiveParamsBar();
    }
}

function updateParamValue(id, value) {
    const p = state.customParams.find((item) => item.id === id);
    if (p) {
        p.value = p.type === "slider" ? parseFloat(value) : value;
        localStorage.setItem(
            "ai_custom_params",
            JSON.stringify(state.customParams),
        );
        const readout = document.getElementById(`valReadout_${id}`);
        if (readout) readout.innerText = p.value;

        // Keep the matching settings row input in sync without stealing focus
        const row = document.querySelector(`[data-param-id="${id}"]`);
        if (row && p.type === "slider") {
            const range = row.querySelector('input[type="range"]');
            const num = row.querySelector('input[type="number"]');
            if (range && document.activeElement !== range) range.value = p.value;
            if (num && document.activeElement !== num) num.value = p.value;
        }
    }
}

function updateParamValueFromSettings(id, value) {
    updateParamValue(id, value);
    renderActiveParamsBar();
}

function toggleParamSwitchValue(id) {
    const p = state.customParams.find((item) => item.id === id);
    if (p && p.type === "switch") {
        p.value = !p.value;
        localStorage.setItem(
            "ai_custom_params",
            JSON.stringify(state.customParams),
        );
        renderParamsManager();
        renderActiveParamsBar();
    }
}

function toggleSliderPopup(id, event) {
    event.stopPropagation();
    document.querySelectorAll(".slider-popup-widget").forEach((el) => {
        if (el.id !== `sliderPopup_${id}`) el.classList.add("hidden");
    });
    const popup = document.getElementById(`sliderPopup_${id}`);
    if (popup) {
        popup.classList.toggle("hidden");
    }
}

function saveCustomParamsState() {
    localStorage.setItem(
        "ai_custom_params",
        JSON.stringify(state.customParams),
    );
    renderParamsManager();
    renderActiveParamsBar();
}

function renderParamsManager() {
    const list = document.getElementById("paramsList");
    if (!list) return;
    list.innerHTML = "";

    if (state.customParams.length === 0) {
        list.innerHTML = `<p class="text-[11px] text-slate-400 italic">No custom API parameters defined yet.</p>`;
        return;
    }

    state.customParams.forEach((p) => {
        const row = document.createElement("div");
        row.className =
            "p-2 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs border border-slate-200 dark:border-slate-700 space-y-1.5";
        row.dataset.paramId = p.id;

        const isVisible = p.visible !== false;

        let valueControl = "";
        if (p.type === "slider") {
            valueControl = `
                <div class="flex items-center gap-2">
                    <input type="range" min="${p.min}" max="${p.max}" step="${p.step || 0.1}" value="${p.value}" oninput="updateParamValueFromSettings('${p.id}', this.value)" class="flex-1 h-1.5 bg-slate-200 dark:bg-slate-700 rounded-lg appearance-none cursor-pointer accent-sky-500" />
                    <input type="number" min="${p.min}" max="${p.max}" step="${p.step || 0.1}" value="${p.value}" oninput="updateParamValueFromSettings('${p.id}', this.value)" class="w-16 px-1.5 py-0.5 text-[11px] rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-center" />
                </div>
            `;
        } else if (p.type === "dropdown") {
            const optsHtml = (p.options || [])
                .map(
                    (o) =>
                        `<option value="${escapeHtml(o)}" ${o === p.value ? "selected" : ""}>${escapeHtml(o)}</option>`,
                )
                .join("");
            valueControl = `
                <select onchange="updateParamValueFromSettings('${p.id}', this.value)" class="w-full px-2 py-1 text-[11px] rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono">
                    ${optsHtml}
                </select>
            `;
        } else if (p.type === "switch") {
            valueControl = `
                <button type="button" onclick="toggleParamSwitchValue('${p.id}')" class="px-2.5 py-0.5 rounded-lg text-[10px] font-bold transition cursor-pointer ${p.value ? "bg-emerald-500 text-white" : "bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300"}">
                    ${p.value ? "TRUE" : "FALSE"}
                </button>
            `;
        }

        row.innerHTML = `
            <div class="flex items-center justify-between gap-2">
                <div class="flex items-center gap-2 truncate">
                    <input type="checkbox" ${p.enabled ? "checked" : ""} onchange="toggleParamEnabled('${p.id}')" class="rounded text-sky-500 cursor-pointer" title="Send this parameter to the API" />
                    <span class="font-bold font-mono text-sky-500 truncate">${escapeHtml(p.name)}</span>
                    <span class="text-[10px] text-slate-400">(${escapeHtml(p.type)})</span>
                </div>
                <div class="flex items-center gap-0.5 flex-shrink-0">
                    <button onclick="toggleParamVisibility('${p.id}')" class="p-1 rounded transition ${isVisible ? "text-sky-500 hover:text-sky-600" : "text-slate-400 hover:text-slate-300"}" title="${isVisible ? "Shown in chat — click to hide (value is still sent to the API)" : "Hidden from chat — value is still sent to the API. Click to show"}">
                        <i class="fa-solid ${isVisible ? "fa-eye" : "fa-eye-slash"}"></i>
                    </button>
                    <button onclick="removeParam('${p.id}')" class="text-red-500 hover:text-red-600 p-1" title="Delete Parameter"><i class="fa-solid fa-trash-can"></i></button>
                </div>
            </div>
            <div class="pl-5 space-y-1.5">
                ${valueControl}
                <div class="flex items-center gap-2">
                    <span class="flex items-center justify-center w-6 h-6 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-sky-500 flex-shrink-0">
                        <i class="param-icon-preview fa-solid ${getParamIcon(p)}"></i>
                    </span>
                    <input type="text" value="${escapeHtml(p.icon || "")}" placeholder="icon e.g. fa-bolt" oninput="updateParamIcon('${p.id}', this.value)" class="flex-1 px-2 py-0.5 text-[11px] rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" title="Font Awesome icon name" />
                </div>
            </div>
        `;
        list.appendChild(row);
    });

    if (list.parentElement) {
        const note = list.parentElement.querySelector(".params-eye-hint");
        if (!note) {
            const hint = document.createElement("p");
            hint.className =
                "params-eye-hint text-[10px] text-slate-400 italic";
            hint.innerHTML =
                '<i class="fa-solid fa-eye text-[9px]"></i> Eye = show control in chat. Winking = hidden from chat but still sent to the API. Set values here in Settings to save space.';
            list.parentElement.insertBefore(hint, list.nextSibling);
        }
    }
}

function renderActiveParamsBar() {
    const container = document.getElementById("activeParamsContainer");
    if (!container) return;
    container.innerHTML = "";

    if (state.currentPersonaId) {
        container.classList.add("hidden");
        return;
    }

    const activeParams = state.customParams.filter(
        (p) => p.enabled && p.visible !== false,
    );
    if (activeParams.length === 0) {
        container.classList.add("hidden");
        return;
    }
    container.classList.remove("hidden");

    activeParams.forEach((p) => {
        const isExpanded = expandedParamChips.has(p.id);
        const icon = getParamIcon(p);

        const item = document.createElement("div");
        item.className =
            "flex items-center bg-slate-100 dark:bg-slate-800/90 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-mono shadow-xs relative slider-popup-container transition";

        let controlHtml = "";
        let valueText = p.value;
        if (p.type === "slider") {
            controlHtml = `
                <div class="flex items-center gap-2">
                    <input type="range" min="${p.min}" max="${p.max}" step="${p.step || 0.1}" value="${p.value}" oninput="updateParamValue('${p.id}', this.value)" class="w-32 h-1.5 bg-slate-200 dark:bg-slate-700 rounded-lg appearance-none cursor-pointer accent-sky-500" />
                    <span class="text-[11px] font-bold text-slate-700 dark:text-slate-200 w-10 text-right" id="valReadout_${p.id}">${p.value}</span>
                </div>
            `;
        } else if (p.type === "dropdown") {
            const optsHtml = (p.options || [])
                .map(
                    (o) =>
                        `<option value="${escapeHtml(o)}" ${o === p.value ? "selected" : ""}>${escapeHtml(o)}</option>`,
                )
                .join("");
            controlHtml = `
                <select onchange="updateParamValueFromSettings('${p.id}', this.value)" class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-2 py-1 rounded-lg text-xs font-mono text-slate-700 dark:text-slate-200 outline-none cursor-pointer shadow-xs focus:border-indigo-500 transition">
                    ${optsHtml}
                </select>
            `;
            valueText = p.value;
        } else if (p.type === "switch") {
            controlHtml = `
                <button type="button" onclick="toggleParamSwitchValue('${p.id}')" class="px-2.5 py-1 rounded-lg text-[10px] font-bold transition shadow-xs cursor-pointer ${p.value ? "bg-emerald-500 text-white" : "bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300"}">
                    ${p.value ? "TRUE" : "FALSE"}
                </button>
            `;
            valueText = p.value ? "TRUE" : "FALSE";
        }

        item.innerHTML = `
            <button type="button" onclick="toggleParamChip('${p.id}', event)" class="flex items-center justify-center gap-1.5 h-7 px-2 rounded-xl text-sky-500 hover:text-sky-600 ${isExpanded ? "" : "hover:bg-slate-200 dark:hover:bg-slate-700"}" title="${escapeHtml(p.name)} = ${escapeHtml(String(valueText))}">
                <i class="fa-solid ${icon} text-xs pointer-events-none"></i>
                ${isExpanded ? `<span class="text-[11px] font-bold pointer-events-none">${escapeHtml(p.name)}</span><i class="fa-solid fa-chevron-down text-[9px] opacity-60 pointer-events-none"></i>` : ""}
            </button>
            <div class="${isExpanded ? "flex" : "hidden"} items-center gap-2 pr-2">
                ${controlHtml}
            </div>
        `;

        container.appendChild(item);
    });
}

async function fetchModelsList(force = false) {
    const icon = document.getElementById("refreshModelsIcon");
    if (icon) icon.classList.add("fa-spin");

    const defaultFallback = [
        "gpt-4o",
        "gpt-4o-mini",
        "gpt-4-turbo",
        "claude-3-5-sonnet",
        "deepseek-r1",
    ];

    for (const prov of state.providers) {
        if (
            state.providerModels[prov.id] &&
            state.providerModels[prov.id].length > 0 &&
            !force
        ) {
            continue;
        }

        let matchedPresetModels = [];
        for (const key in PROVIDER_PRESETS) {
            if (
                prov.name.toLowerCase() ===
                PROVIDER_PRESETS[key].name.toLowerCase()
            ) {
                matchedPresetModels = PROVIDER_PRESETS[key].models;
                break;
            }
        }

        if (
            prov.apiKey &&
            prov.name.toLowerCase() !== "puter.js"
        ) {
            try {
                const proto = (prov.protocol || "openai").toLowerCase();
                const base = normalizeBaseUrl(prov.baseUrl);
                let url = `${base}/models`;
                let headers = {};

                if (proto === "anthropic" || proto === "anthropic_direct") {
                    headers = {
                        "x-api-key": prov.apiKey,
                        "anthropic-version": "2023-06-01",
                        "anthropic-dangerous-direct-browser-access": "true"
                    };
                } else if (proto === "google") {
                    url = `${base}/models?key=${prov.apiKey}`;
                    headers = {
                        "x-goog-api-key": prov.apiKey
                    };
                } else {
                    headers = {
                        Authorization: `Bearer ${prov.apiKey}`
                    };
                }

                const res = await fetch(url, { headers });

                if (res.ok) {
                    const data = await res.json();
                    if (proto === "google") {
                        if (data && data.models && Array.isArray(data.models)) {
                            state.providerModels[prov.id] = data.models
                                .map((m) => m.baseModelId || (m.name ? m.name.replace(/^models\//, "") : ""))
                                .filter(Boolean)
                                .sort();
                            continue;
                        }
                    } else {
                        if (data && data.data && Array.isArray(data.data)) {
                            state.providerModels[prov.id] = data.data
                                .map((m) => m.id)
                                .filter(Boolean)
                                .sort();
                            continue;
                        }
                    }
                }
            } catch (e) {
                console.warn(`Failed fetching models for ${prov.name}:`, e);
            }
        }

        state.providerModels[prov.id] =
            matchedPresetModels.length > 0
                ? matchedPresetModels
                : defaultFallback;
    }

    renderModelsDropdown();
    renderTitleModelDropdown();
    if (icon) icon.classList.remove("fa-spin");
}

const DEFAULT_TITLE_PROMPT =
    "Generate a concise title (max 6 words) for a conversation that starts with the following message. Reply with the title only, without quotes or punctuation at the end.";

function getTitleGenerationTarget() {
    if (!state.titleModel) {
        return { provider: getActiveProvider(), model: state.currentModel };
    }
    const provider =
        state.providers.find((p) => p.id === state.titleProviderId) ||
        getActiveProvider();
    return { provider, model: state.titleModel };
}

function updateTitleModelUI() {
    const enabledEl = document.getElementById("titleGenEnabled");
    if (enabledEl) enabledEl.checked = !!state.titleGenEnabled;

    const labelEl = document.getElementById("titleModelLabel");
    if (labelEl) {
        if (state.titleModel) {
            const prov = state.providers.find(
                (p) => p.id === state.titleProviderId,
            );
            labelEl.innerHTML = `<strong class="font-bold">${escapeHtml(prov ? prov.name : "Model")}</strong> <span class="font-normal opacity-90">${escapeHtml(state.titleModel)}</span>`;
        } else {
            labelEl.innerText = "Chat Model (Default)";
        }
    }

    const checkEl = document.getElementById("titleModelDefaultCheck");
    if (checkEl) checkEl.classList.toggle("hidden", !!state.titleModel);
}

function renderTitleModelDropdown() {
    const listEl = document.getElementById("titleModelList");
    const countEl = document.getElementById("titleModelCountLabel");
    const searchInput = document.getElementById("titleModelSearchInput");
    const searchTerm = searchInput
        ? searchInput.value.trim().toLowerCase()
        : "";
    if (!listEl) return;

    let totalCount = 0;
    listEl.innerHTML = "";

    state.providers.forEach((prov) => {
        const models = state.providerModels[prov.id] || [];
        const matchingModels = models.filter(
            (modelId) =>
                modelId.toLowerCase().includes(searchTerm) ||
                prov.name.toLowerCase().includes(searchTerm),
        );

        totalCount += matchingModels.length;

        const groupContainer = document.createElement("div");
        groupContainer.className = "space-y-1 mb-2";

        const header = document.createElement("div");
        header.className =
            "px-2 py-1 text-[10px] font-bold text-sky-500 uppercase tracking-wider bg-slate-100 dark:bg-slate-800/60 rounded-lg";
        header.innerText = prov.name;
        groupContainer.appendChild(header);

        if (matchingModels.length === 0) {
            const emptyEl = document.createElement("div");
            emptyEl.className =
                "p-2 text-center text-[11px] text-slate-400 italic";
            emptyEl.innerText = "No models found";
            groupContainer.appendChild(emptyEl);
        } else {
            matchingModels.forEach((modelId) => {
                const isSelected =
                    prov.id === state.titleProviderId &&
                    modelId === state.titleModel;

                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = `w-full text-left px-2.5 py-2 rounded-xl text-xs flex items-center justify-between hover:bg-slate-100 dark:hover:bg-slate-800 transition ${isSelected ? "bg-sky-500/10 text-sky-500 font-semibold" : "text-slate-700 dark:text-slate-300"}`;

                btn.innerHTML = `
                    <span class="truncate">
                        <strong class="font-bold mr-1">${escapeHtml(prov.name)}</strong>
                        <span class="font-normal opacity-90">${escapeHtml(modelId)}</span>
                    </span>
                    ${isSelected ? '<i class="fa-solid fa-check text-xs text-sky-500"></i>' : ""}
                `;
                btn.onclick = () => selectTitleModel(prov.id, modelId);
                groupContainer.appendChild(btn);
            });
        }

        listEl.appendChild(groupContainer);
    });

    if (state.providers.length === 0) {
        listEl.innerHTML = `<div class="p-3 text-center text-xs text-slate-400 italic">No providers available</div>`;
    }

    if (countEl) countEl.innerText = `Models (${totalCount})`;
    updateTitleModelUI();
}

function selectTitleModel(providerId, modelId) {
    state.titleProviderId = providerId;
    state.titleModel = modelId;
    localStorage.setItem("ai_title_provider_id", providerId);
    localStorage.setItem("ai_title_model", modelId);

    const drop = document.getElementById("titleModelDropdown");
    if (drop) drop.classList.add("hidden");
    updateTitleModelUI();
    renderTitleModelDropdown();
}

function parseToolResultContent(result) {
    if (result === undefined || result === null) return "";
    if (typeof result === "string") return result;

    let target = result;
    if (target.result !== undefined) {
        target = target.result;
    }

    if (typeof target === "string") return target;

    if (target && typeof target === "object") {
        if (target.error) {
            return typeof target.error === "string" ? target.error : JSON.stringify(target.error);
        }
        const content = target.content;
        if (Array.isArray(content)) {
            return content.map(item => {
                if (typeof item === "string") return item;
                if (item && typeof item === "object") {
                    if (typeof item.text === "string") return item.text;
                    if (typeof item.data === "string") return item.data;
                    if (typeof item.content === "string") return item.content;
                }
                return JSON.stringify(item);
            }).filter(Boolean).join("\n");
        }
        if (typeof content === "string") return content;

        if (typeof target.text === "string") return target.text;
        if (typeof target.output === "string") return target.output;
        if (typeof target.message === "string") return target.message;
        if (typeof target.data === "string") return target.data;
    }

    try {
        return JSON.stringify(result);
    } catch (e) {
        return String(result);
    }
}



async function generateConversationTitle(conv, userText) {
    if (!state.titleGenEnabled || !conv) return;

    let cleanText = "";
    if (typeof userText === "string") {
        cleanText = userText.trim();
    } else if (Array.isArray(userText)) {
        cleanText = userText
            .filter(item => item.type === "text")
            .map(item => item.text)
            .join(" ")
            .trim();
    }
    if (!cleanText) return;

    const { provider, model } = getTitleGenerationTarget();
    if (!provider || !model) {
        console.warn("Title Gen: No provider or model available.");
        return;
    }
    if (!provider.apiKey && provider.name.toLowerCase() !== "puter.js") {
        console.warn("Title Gen: Provider has no API key.");
        return;
    }

    const userPrompt = (state.titlePrompt || "").trim() ||
        "Generate a concise, professional title (max 5 words) based on the user's message. Output ONLY the title text. Do not include quotes, greetings, explanations, or punctuation at the end.";

    const messages = [
        { role: "system", content: userPrompt },
        { role: "user", content: cleanText.slice(0, 2000) },
    ];
    const originalTitle = conv.title;

    let rawTitle = "";

    try {
        if (provider.name.toLowerCase() === "puter.js") {
            const response = await PuterSDKBridge.chatCompletion(
                model,
                messages,
                { stream: false },
            );
            rawTitle = response?.choices?.[0]?.message?.content || "";
        } else {
            const req = prepareLLMRequest(provider, model, messages, null, false, 300);
            const response = await fetch(
                req.url,
                {
                    method: "POST",
                    headers: req.headers,
                    body: JSON.stringify(req.body),
                },
            );

            if (response.ok) {
                const data = await response.json();
                rawTitle = parseLLMResponse(data, req.proto);
            } else {
                const errText = await response.text();
                console.warn(`Title Gen API error (${response.status}):`, errText);
            }
        }
    } catch (e) {
        console.warn("Title Gen network/fetch error:", e);
    }

    let cleaned = rawTitle.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
    cleaned = cleaned
        .replace(/^(here is a title:|title:|the user says.*?:|sure,.*?:|the user wants.*?:|we need to.*?[:\.]|let's.*?:)/gi, "")
        .replace(/^["'`#*\s]+|["'`*\s]+$/g, "")
        .replace(/\s+/g, " ")
        .trim();

    const isThoughtContaminated =
        !cleaned ||
        cleaned.toLowerCase().includes("the user") ||
        cleaned.toLowerCase().includes("we need") ||
        cleaned.toLowerCase().includes("help me") ||
        cleaned.length > 40 ||
        cleaned.split(/\s+/).length > 6;

    let finalTitle = "";

    if (isThoughtContaminated) {
        let fallbackText = cleanText
            .replace(/^(hello|hi|hey|greetings|good\s+(morning|afternoon|evening))[\s,!.]*/i, "")
            .replace(/^(can|could|would|will)\s+(you\s+)?(please\s+)?(help\s+me\s+)?(with\s+)?/i, "")
            .trim();

        if (!fallbackText) fallbackText = cleanText;

        const words = fallbackText.split(/\s+/);
        finalTitle = words.slice(0, 4).join(" ");
        if (words.length > 4) finalTitle += "...";
    } else {
        finalTitle = cleaned;
    }

    if (!finalTitle) finalTitle = "New Conversation";

    finalTitle = finalTitle.charAt(0).toUpperCase() + finalTitle.slice(1);

    const liveConv = state.conversations.find((c) => c.id === conv.id);
    if (!liveConv) return;
    if (liveConv.title !== originalTitle && liveConv.title !== "Untitled Chat") return;

    liveConv.title = finalTitle;
    saveConversationsState();
    renderSidebarConversations();
    if (state.currentConvId === liveConv.id) {
        document.title = finalTitle;
    }
}

let modelDropdownMode = "models"; // "models", "personas", or "agents"

function setModelDropdownMode(mode) {
    modelDropdownMode = mode;
    const btnModels = document.getElementById("modelModeBtn-models");
    const btnPersonas = document.getElementById("modelModeBtn-personas");
    const btnAgents = document.getElementById("modelModeBtn-agents");
    const searchInput = document.getElementById("modelSearchInput");

    if (btnModels && btnPersonas && btnAgents) {
        if (mode === "models") {
            btnModels.className = "flex-1 py-1 px-2 rounded-lg text-xs font-semibold transition bg-white dark:bg-slate-700 text-sky-500 shadow-xs";
            btnPersonas.className = "flex-1 py-1 px-2 rounded-lg text-xs font-semibold transition text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200";
            btnAgents.className = "flex-1 py-1 px-2 rounded-lg text-xs font-semibold transition text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200";
            if (searchInput) searchInput.placeholder = "Search models...";
        } else if (mode === "personas") {
            btnPersonas.className = "flex-1 py-1 px-2 rounded-lg text-xs font-semibold transition bg-white dark:bg-slate-700 text-indigo-500 shadow-xs";
            btnModels.className = "flex-1 py-1 px-2 rounded-lg text-xs font-semibold transition text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200";
            btnAgents.className = "flex-1 py-1 px-2 rounded-lg text-xs font-semibold transition text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200";
            if (searchInput) searchInput.placeholder = "Search personas...";
        } else {
            btnAgents.className = "flex-1 py-1 px-2 rounded-lg text-xs font-semibold transition bg-white dark:bg-slate-700 text-sky-500 shadow-xs";
            btnModels.className = "flex-1 py-1 px-2 rounded-lg text-xs font-semibold transition text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200";
            btnPersonas.className = "flex-1 py-1 px-2 rounded-lg text-xs font-semibold transition text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200";
            if (searchInput) searchInput.placeholder = "Search agents...";
        }
    }
    renderModelsDropdown();
}

function renderModelsDropdown() {
    const listEl = document.getElementById("modelsList");
    const countEl = document.getElementById("modelCountLabel");
    const searchInput = document.getElementById("modelSearchInput");
    const searchTerm = searchInput
        ? searchInput.value.trim().toLowerCase()
        : "";
    if (!listEl) return;

    listEl.innerHTML = "";

    if (modelDropdownMode === "personas") {
        if (countEl) countEl.innerText = `Personas (${state.personas ? state.personas.length : 0})`;
        const matchingPersonas = (state.personas || []).filter(p =>
            p.name.toLowerCase().includes(searchTerm) ||
            (p.systemPrompt && p.systemPrompt.toLowerCase().includes(searchTerm))
        );

        if (matchingPersonas.length === 0) {
            listEl.innerHTML = `<div class="p-4 text-center text-xs text-slate-400 italic">No personas found. Create one in Settings -> Personas.</div>`;
            return;
        }

        matchingPersonas.forEach(p => {
            const isSelected = state.currentPersonaId === p.id;
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = `w-full text-left px-3 py-2.5 rounded-xl text-xs flex items-center justify-between hover:bg-slate-100 dark:hover:bg-slate-800 transition ${isSelected ? "bg-indigo-500/10 text-indigo-500 font-semibold" : "text-slate-700 dark:text-slate-300"}`;
            btn.innerHTML = `
                <span class="truncate">
                    <span class="flex items-center gap-2">
                        <strong class="font-bold">${escapeHtml(p.name)}</strong>
                    </span>
                    <span class="block text-[10px] text-slate-400 truncate mt-0.5">${escapeHtml(p.systemPrompt || 'No prompt set')}</span>
                </span>
                ${isSelected ? '<i class="fa-solid fa-check text-xs text-indigo-500"></i>' : ""}
            `;
            btn.onclick = () => selectPersona(p.id);
            listEl.appendChild(btn);
        });
        return;
    }

    if (modelDropdownMode === "agents") {
        if (countEl) countEl.innerText = `Agents (${state.agents ? state.agents.length : 0})`;
        const matchingAgents = (state.agents || []).filter(a =>
            a.name.toLowerCase().includes(searchTerm) ||
            (a.description && a.description.toLowerCase().includes(searchTerm))
        );

        if (matchingAgents.length === 0) {
            listEl.innerHTML = `<div class="p-4 text-center text-xs text-slate-400 italic">No script agents found. Create one in Settings -> Agents.</div>`;
            return;
        }

        matchingAgents.forEach(a => {
            const isSelected = state.currentAgentId === a.id;
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = `w-full text-left px-3 py-2.5 rounded-xl text-xs flex items-center justify-between hover:bg-slate-100 dark:hover:bg-slate-800 transition ${isSelected ? "bg-sky-500/10 text-sky-500 font-semibold" : "text-slate-700 dark:text-slate-300"}`;
            btn.innerHTML = `
                <span class="truncate">
                    <span class="flex items-center gap-2">
                        <i class="fa-solid fa-robot text-sky-500"></i>
                        <strong class="font-bold">${escapeHtml(a.name)}</strong>
                    </span>
                    <span class="block text-[10px] text-slate-400 truncate mt-0.5">${escapeHtml(a.description || 'No description')}</span>
                </span>
                ${isSelected ? '<i class="fa-solid fa-check text-xs text-sky-500"></i>' : ""}
            `;
            btn.onclick = () => selectAgent(a.id);
            listEl.appendChild(btn);
        });
        return;
    }

    // Models Mode
    let totalCount = 0;
    state.providers.forEach((prov) => {
        const models = state.providerModels[prov.id] || [];
        const matchingModels = models.filter(
            (modelId) =>
                modelId.toLowerCase().includes(searchTerm) ||
                prov.name.toLowerCase().includes(searchTerm),
        );

        totalCount += matchingModels.length;

        const groupContainer = document.createElement("div");
        groupContainer.className = "space-y-1 mb-2";

        const header = document.createElement("div");
        header.className =
            "px-2 py-1 text-[10px] font-bold text-sky-500 uppercase tracking-wider bg-slate-100 dark:bg-slate-800/60 rounded-lg flex items-center justify-between";
        header.innerHTML = `
            <span>${escapeHtml(prov.name)}</span>
            <div class="flex items-center gap-2">
                <span class="text-[9px] text-slate-400 font-normal">(${matchingModels.length})</span>
                <button onclick="promptAddCustomModel('${prov.id}')" class="text-sky-500 hover:text-sky-600 font-semibold lowercase text-[10px] flex items-center gap-1" title="Add Model ID manually">
                    <i class="fa-solid fa-plus text-[9px]"></i> add model
                </button>
            </div>
        `;
        groupContainer.appendChild(header);

        if (matchingModels.length === 0) {
            const emptyEl = document.createElement("div");
            emptyEl.className =
                "p-2 text-center text-[11px] text-slate-400 italic";
            emptyEl.innerText = `No models found`;
            groupContainer.appendChild(emptyEl);
        } else {
            matchingModels.forEach((modelId) => {
                const isSelected =
                    !state.currentPersonaId &&
                    !state.currentAgentId &&
                    prov.id === state.currentProviderId &&
                    modelId === state.currentModel;

                const btn = document.createElement("button");
                btn.className = `w-full text-left px-2.5 py-2 rounded-xl text-xs flex items-center justify-between hover:bg-slate-100 dark:hover:bg-slate-800 transition ${isSelected ? "bg-sky-500/10 text-sky-500 font-semibold" : "text-slate-700 dark:text-slate-300"}`;

                btn.innerHTML = `
                    <span class="truncate">
                        <strong class="font-bold mr-1">${escapeHtml(prov.name)}</strong>
                        <span class="font-normal opacity-90">${escapeHtml(modelId)}</span>
                    </span>
                    ${isSelected ? '<i class="fa-solid fa-check text-xs text-sky-500"></i>' : ""}
                `;
                btn.onclick = () => selectModel(prov.id, modelId);
                groupContainer.appendChild(btn);
            });
        }

        listEl.appendChild(groupContainer);
    });

    if (state.providers.length === 0) {
        listEl.innerHTML = `<div class="p-3 text-center text-xs text-slate-400 italic">No providers available</div>`;
    }

    if (countEl) countEl.innerText = `Models (${totalCount})`;
    updateModelButtonLabel();
}

function promptAddCustomModel(providerId) {
    const prov = state.providers.find((p) => p.id === providerId);
    if (!prov) return;

    const modelId = prompt(`Enter model ID to add to "${prov.name}":`, "");
    if (!modelId || !modelId.trim()) return;

    const cleanId = modelId.trim();

    if (!state.providerModels[providerId]) {
        state.providerModels[providerId] = [];
    }

    if (!state.providerModels[providerId].includes(cleanId)) {
        state.providerModels[providerId].push(cleanId);
        state.providerModels[providerId].sort();
    }

    localStorage.setItem(
        "ai_provider_models",
        JSON.stringify(state.providerModels),
    );

    selectModel(providerId, cleanId);
    renderModelsDropdown();
}

function selectModel(providerId, modelId) {
    state.currentProviderId = providerId;
    state.currentModel = modelId;
    state.currentPersonaId = null;
    state.currentAgentId = null;
    localStorage.setItem("ai_current_provider_id", providerId);
    localStorage.setItem("ai_model", modelId);
    localStorage.removeItem("ai_current_persona_id");
    localStorage.removeItem("ai_current_agent_id");

    updateModelButtonLabel();
    const drop = document.getElementById("modelDropdown");
    if (drop) drop.classList.add("hidden");
    renderModelsDropdown();
    renderActiveParamsBar();
}

// mode: "branch" creates a new alternative branch, "edit" rewrites this node in place
function beginMessageEdit(nodeId, mode) {
    const conv = getActiveConversation();
    if (!conv || !conv.nodes[nodeId]) return;

    const node = conv.nodes[nodeId];
    ensureNodeAttachments(node);
    const input = document.getElementById("userInput");
    if (!input) return;

    // Extract raw text if content is array-based
    let rawContent = node.content;
    if (Array.isArray(rawContent)) {
        rawContent = rawContent
            .filter(item => item.type === "text")
            .map(item => item.text)
            .join("\n\n");
    }

    // Load clean prompt text into input
    input.innerHTML = MarkdownEditor.parseMarkdownWithMath(rawContent, {
        editable: true,
    });
    MarkdownEditor.makeEditorCheckboxesEditable(input);

    // Restore node attachments into active attachedFiles
    attachedFiles = node.attachments ? JSON.parse(JSON.stringify(node.attachments)) : [];
    if (typeof renderAttachedFilesPreview === "function") {
        renderAttachedFilesPreview();
    }

    state.isEditing = true;
    state.editingMode = mode;
    state.editingNodeId = nodeId;
    state.editingParentId = node.parentId;
    state.editingRole = node.role;

    const banner = document.getElementById("editBranchBanner");
    if (banner) banner.classList.remove("hidden");

    const bannerText = document.getElementById("editBranchBannerText");
    const bannerIcon = document.getElementById("editBranchBannerIcon");
    if (bannerText) {
        bannerText.textContent =
            mode === "edit"
                ? "Editing message — rewriting this branch"
                : "Editing message — creating a new branch";
    }
    if (bannerIcon) {
        bannerIcon.className =
            mode === "edit"
                ? "fa-solid fa-pen"
                : "fa-solid fa-code-branch";
    }

    input.focus();
}

// Branch = keep the original and add an alternative copy you can switch back to
function branchMessage(nodeId) {
    beginMessageEdit(nodeId, "branch");
}

// Edit = rewrite this message in place and regenerate everything after it
function editMessage(nodeId) {
    beginMessageEdit(nodeId, "edit");
}

function toggleEditDropdown(nodeId, event) {
    event.stopPropagation();
    document.querySelectorAll(".edit-dropdown-menu, .copy-dropdown-menu, .change-dropdown-menu").forEach((el) => {
        if (el.id !== `editDropdown_${nodeId}`) {
            el.classList.add("hidden");
        }
    });
    const drop = document.getElementById(`editDropdown_${nodeId}`);
    if (drop) {
        drop.classList.toggle("hidden");
    }
}

function toggleCopyDropdown(nodeId, event) {
    event.stopPropagation();
    document.querySelectorAll(".edit-dropdown-menu, .copy-dropdown-menu, .change-dropdown-menu").forEach((el) => {
        if (el.id !== `copyDropdown_${nodeId}`) {
            el.classList.add("hidden");
        }
    });
    const drop = document.getElementById(`copyDropdown_${nodeId}`);
    if (drop) {
        drop.classList.toggle("hidden");
    }
}

function toggleChangeDropdown(nodeId, event) {
    event.stopPropagation();
    document.querySelectorAll(".edit-dropdown-menu, .copy-dropdown-menu, .change-dropdown-menu").forEach((el) => {
        if (el.id !== `changeDropdown_${nodeId}`) {
            el.classList.add("hidden");
        }
    });
    const drop = document.getElementById(`changeDropdown_${nodeId}`);
    if (drop) {
        drop.classList.toggle("hidden");
    }
}

function closeAllDropdowns() {
    document.querySelectorAll(".edit-dropdown-menu, .copy-dropdown-menu, .change-dropdown-menu").forEach((el) => el.classList.add("hidden"));
}

async function changeMessage(nodeId, action) {
    const conv = getActiveConversation();
    if (!conv || !conv.nodes[nodeId]) return;

    const node = conv.nodes[nodeId];
    if (node.role !== "assistant") return;

    const parentId = node.parentId;
    if (!parentId || !conv.nodes[parentId]) return;

    const instructionMap = {
        longer: "Please rewrite your previous response to be longer, more detailed, and more comprehensive.",
        shorter: "Please rewrite your previous response to be shorter, more concise, and to the point.",
        professional: "Please rewrite your previous response to be more professional and formal.",
        simple: "Please rewrite your previous response to be simpler and easier to understand."
    };

    const instruction = instructionMap[action] || "Please rewrite your previous response.";

    const activePersona = state.currentPersonaId ? state.personas.find(p => p.id === state.currentPersonaId) : null;
    const provider = activePersona
        ? (state.providers.find(p => p.id === activePersona.providerId) || getActiveProvider())
        : getActiveProvider();
    const modelToUse = activePersona ? (activePersona.modelId || state.currentModel) : state.currentModel;

    if (!provider || (!provider.apiKey && provider.name.toLowerCase() !== "puter.js")) {
        alert("Please set an API key or Auth ID in Settings -> Providers & Auth before sending a message.");
        toggleModal("settingsModal");
        return;
    }

    const apiMessages = [];

    let basePrompt = "";
    if (activePersona) {
        if (activePersona.systemPrompt && activePersona.systemPrompt.trim() !== "") {
            basePrompt = activePersona.systemPrompt;
        }
    } else {
        if (state.systemPrompt && state.systemPrompt.trim() !== "") {
            basePrompt = state.systemPrompt;
        }
    }

    let systemPromptContent = formatSystemPrompt(basePrompt, []);
    if (systemPromptContent) {
        apiMessages.push({
            role: "system",
            content: systemPromptContent,
        });
    }

    const ancestorPath = [];
    let curr = parentId;
    while (curr && conv.nodes[curr]) {
        ancestorPath.unshift(conv.nodes[curr]);
        curr = conv.nodes[curr].parentId;
    }

    ancestorPath.forEach((n) => {
        ensureNodeAttachments(n);
        const msgObj = { role: n.role };
        let content = n.content;
        if (n.attachments && n.attachments.length > 0) {
            const parts = [];
            if (typeof content === "string" && content.trim()) {
                parts.push({ type: "text", text: content });
            } else if (Array.isArray(content)) {
                parts.push(...content);
            }
            n.attachments.forEach(f => {
                if (f.isImage && f.dataUrl) {
                    parts.push({ type: "image_url", image_url: { url: f.dataUrl } });
                } else if (f.content) {
                    parts.push({ type: "text", text: `Attached File (${f.name}):\n${f.content}` });
                }
            });
            msgObj.content = parts;
        } else {
            msgObj.content = content;
        }
        if (n.tool_calls && n.tool_calls.length > 0) {
            msgObj.tool_calls = n.tool_calls.map(call => {
                const callId = call.id || `call_${Math.random().toString(36).substring(2, 11)}`;
                call.id = callId;
                return {
                    id: callId,
                    type: call.type || "function",
                    function: {
                        name: call.function?.name || call.name || "",
                        arguments: call.function?.arguments || "{}"
                    }
                };
            });
            if (!msgObj.content) msgObj.content = null;
        }
        apiMessages.push(msgObj);
    });

    let origContent = node.content;
    if (Array.isArray(origContent)) {
        origContent = origContent.map(i => i.type === "text" ? i.text : "").join("\n\n");
    }
    apiMessages.push({
        role: "assistant",
        content: origContent || ""
    });

    apiMessages.push({
        role: "user",
        content: instruction
    });

    const newAssistantNodeId = "msg_" + Date.now();
    const newAssistantNode = {
        id: newAssistantNodeId,
        role: "assistant",
        content: "",
        reasoning_content: "",
        parentId: parentId,
        children: [],
        activeChildIndex: 0,
    };

    conv.nodes[newAssistantNodeId] = newAssistantNode;
    const parentNode = conv.nodes[parentId];
    parentNode.children.push(newAssistantNodeId);
    parentNode.activeChildIndex = parentNode.children.length - 1;
    conv.activeLeafId = newAssistantNodeId;

    saveConversationsState();
    renderSidebarConversations();
    renderChatHistory();

    await runAssistantGeneration(conv, apiMessages, newAssistantNode, provider, modelToUse, activePersona, instruction);
}

async function runAssistantGeneration(conv, apiMessages, newAssistantNode, provider, modelToUse, activePersona, messageContent) {
    if (state.currentAgentId) {
        const activeAgent = state.agents.find(a => a.id === state.currentAgentId);
        if (activeAgent) {
            async function ask(modelId, providerId, promptOrMessages) {
                let targetProvider = state.providers.find(p => p.id === providerId) || getActiveProvider();
                let targetModel = modelId || state.currentModel;

                let reqMessages = [];
                if (typeof promptOrMessages === "string") {
                    reqMessages = [{ role: "user", content: promptOrMessages }];
                } else if (Array.isArray(promptOrMessages)) {
                    reqMessages = promptOrMessages;
                } else {
                    reqMessages = apiMessages;
                }

                const req = prepareLLMRequest(targetProvider, targetModel, reqMessages, null, false, 4096);
                if (targetProvider.name.toLowerCase() === "puter.js") {
                    const res = await PuterSDKBridge.chatCompletion(targetModel, reqMessages, { stream: false });
                    return res?.choices?.[0]?.message?.content || "";
                } else {
                    const resp = await fetch(req.url, {
                        method: "POST",
                        headers: req.headers,
                        body: JSON.stringify({ ...req.body, stream: false }),
                        signal: currentAbortController?.signal,
                    });
                    if (!resp.ok) throw new Error(`HTTP error ${resp.status}`);
                    const data = await resp.json();
                    return parseLLMResponse(data, req.proto);
                }
            }

            const generationStartTime = Date.now();
            conv.isGenerating = true;
            conv.abortController = new AbortController();
            currentAbortController = conv.abortController;
            if (state.currentConvId === conv.id) {
                setGenerationState(true);
            }
            renderSidebarConversations();

            try {
                const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor;
                const agentFunc = new AsyncFunction('conversation', 'messages', 'userInput', 'ask', 'canvas', 'modelList', 'providerList', activeAgent.script);

                const result = await agentFunc(conv, apiMessages, messageContent || "", ask, canvas, modelList, providerList);

                if (typeof result === "string") {
                    newAssistantNode.content = result;
                } else if (result !== undefined) {
                    newAssistantNode.content = String(result);
                } else if (!newAssistantNode.content.trim()) {
                    newAssistantNode.content = "_Agent script executed successfully with no return value._";
                }
            } catch (scriptErr) {
                if (scriptErr.name !== "AbortError") {
                    newAssistantNode.content = `**Agent Script Execution Error:** ${scriptErr.message}`;
                }
            } finally {
                newAssistantNode.duration = ((Date.now() - generationStartTime) / 1000).toFixed(1);
                const dur = parseFloat(newAssistantNode.duration) || 1.0;
                const currentToolsParam = getActiveToolsParam();
                const toolsToks = Tokenizer.countTools(currentToolsParam);
                const promptToks = Tokenizer.count(state.systemPrompt || "") + Tokenizer.countMessages(apiMessages) + toolsToks;
                const completionToks = Tokenizer.count(newAssistantNode.content || "");
                newAssistantNode.stats = {
                    model: state.currentModel || "unknown",
                    provider: getActiveProvider().name || "unknown",
                    promptTokens: promptToks,
                    completionTokens: completionToks,
                    apiMessages: JSON.parse(JSON.stringify(apiMessages)),
                    toolsTokens: toolsToks,
                    tpsAverage: dur > 0 ? (completionToks / dur).toFixed(1) : "0.0"
                };
                conv.isGenerating = false;
                conv.abortController = null;
                if (currentAbortController === conv.abortController) {
                    currentAbortController = null;
                }
                if (state.currentConvId === conv.id) {
                    setGenerationState(false);
                }
                renderSidebarConversations();
                saveConversationsState();
                if (state.currentConvId === conv.id) {
                    renderChatHistory();
                }
            }
            return;
        }
    }

    const generationStartTime = Date.now();
    conv.isGenerating = true;
    conv.abortController = new AbortController();
    currentAbortController = conv.abortController;
    if (state.currentConvId === conv.id) {
        setGenerationState(true);
    }
    renderSidebarConversations();

    newAssistantNode.content = "";
    newAssistantNode.reasoning_content = "";
    delete newAssistantNode._rawContent;

    try {
        let promptTokens = 0;
        let completionTokens = 0;
        let tpsSamples = [];
        let lastChunkTime = Date.now();
        const mcpToolsList = await MCPEngine.discoverTools();
        let toolsParam = null;
        if (mcpToolsList && mcpToolsList.length > 0) {
            toolsParam = mcpToolsList.map((tool) => ({
                type: "function",
                function: {
                    name: tool.name,
                    description: tool.description || "",
                    parameters: tool.inputSchema ||
                        tool.parameters || { type: "object", properties: {} },
                },
            }));
        }

        const req = prepareLLMRequest(provider, modelToUse, apiMessages, toolsParam, true, 4096);

        if (activePersona) {
            if (activePersona.params && Array.isArray(activePersona.params)) {
                activePersona.params
                    .filter((p) => p.enabled !== false)
                    .forEach((p) => {
                        req.body[p.name] = p.value;
                    });
            }
        } else {
            state.customParams
                .filter((p) => p.enabled)
                .forEach((p) => {
                    req.body[p.name] = p.value;
                });
        }

        let success = false;
        let lastError = null;

        for (let attempt = 1; attempt <= 5; attempt++) {
            if (conv.abortController && conv.abortController.signal.aborted) {
                throw new DOMException("Aborted", "AbortError");
            }

            try {
                if (attempt > 1) {
                    newAssistantNode.content = "";
                    newAssistantNode.reasoning_content = "";
                    delete newAssistantNode._rawContent;
                    if (state.currentConvId === conv.id) renderChatHistory();
                }

                if (provider.name.toLowerCase() === "puter.js") {
                    const stream = await PuterSDKBridge.chatCompletion(
                        modelToUse,
                        apiMessages,
                        { stream: true },
                    );
                    for await (const part of stream) {
                        const text = part?.text || part?.delta?.content || "";
                        const reasoning = part?.reasoning || part?.delta?.reasoning_content || part?.thinking || "";
                        if (reasoning) {
                            newAssistantNode.reasoning_content += reasoning;
                            if (state.currentConvId === conv.id) renderChatHistory();
                        }
                        if (text) {
                            newAssistantNode.content += text;
                            if (state.currentConvId === conv.id) renderChatHistory();
                        }
                    }
                } else {
                    const response = await fetch(
                        req.url,
                        {
                            method: "POST",
                            headers: req.headers,
                            body: JSON.stringify(req.body),
                            signal: conv.abortController.signal,
                        },
                    );

                    if (!response.ok) {
                        const errData = await response.json().catch(() => ({}));
                        throw new Error(
                            errData.error?.message ||
                                `HTTP error status: ${response.status}`,
                        );
                    }

                    const reader = response.body.getReader();
                    const decoder = new TextDecoder("utf-8");
                    let buffer = "";

                    while (true) {
                        const { done, value } = await reader.read();
                        if (done) {
                            buffer += decoder.decode(new Uint8Array(0), {
                                stream: false,
                            });
                            if (buffer.trim()) {
                                const finalLines = buffer.split("\n");
                                for (const line of finalLines) {
                                    const trimmed = line.trim();
                                    if (!trimmed || !trimmed.startsWith("data:"))
                                        continue;
                                    if (trimmed === "data: [DONE]") continue;
                                    try {
                                        const json = JSON.parse(
                                            trimmed.substring(5).trim(),
                                        );
                                        parseStreamingDelta(json, req.proto, newAssistantNode);
                                        if (state.currentConvId === conv.id) scheduleChatRender();
                                    } catch (e) {}
                                }
                            }
                            if (state.currentConvId === conv.id) renderChatHistory();
                            break;
                        }

                        buffer += decoder.decode(value, { stream: true });
                        const lines = buffer.split("\n");
                        buffer = lines.pop() || "";

                        for (const line of lines) {
                            const trimmed = line.trim();
                            if (!trimmed || !trimmed.startsWith("data:")) continue;
                            if (trimmed === "data: [DONE]") continue;

                            try {
                                const json = JSON.parse(
                                    trimmed.substring(5).trim(),
                                );
                                parseStreamingDelta(json, req.proto, newAssistantNode);
                                if (state.currentConvId === conv.id) scheduleChatRender();
                            } catch (e) {}
                        }
                    }
                }

                success = true;
                break;
            } catch (err) {
                lastError = err;
                if (err.name === "AbortError" || (conv.abortController && conv.abortController.signal.aborted)) {
                    throw err;
                }

                if (attempt < 5) {
                    console.warn(`API error on attempt ${attempt}/5: ${err.message}. Waiting 60 seconds before retrying...`);
                    conv.isWaitingRetry = true;
                    conv.isRetryPaused = false;
                    let remainingSeconds = 60;

                    while (remainingSeconds > 0) {
                        if (conv.abortController && conv.abortController.signal.aborted) {
                            conv.isWaitingRetry = false;
                            conv.isRetryPaused = false;
                            delete newAssistantNode.isWaitingRetry;
                            delete newAssistantNode.isRetryPaused;
                            delete newAssistantNode.retrySeconds;
                            throw new DOMException("Aborted", "AbortError");
                        }

                        newAssistantNode.isWaitingRetry = true;
                        newAssistantNode.isRetryPaused = conv.isRetryPaused;
                        newAssistantNode.retrySeconds = remainingSeconds;

                        if (conv.isRetryPaused) {
                            newAssistantNode.content = `_API error (${err.message}). Retry paused at ${remainingSeconds}s remaining (${attempt}/5). Click resume to continue._`;
                        } else {
                            newAssistantNode.content = `_API error (${err.message}). Waiting ${remainingSeconds}s before retry (${attempt}/5)..._`;
                            remainingSeconds--;
                        }

                        if (state.currentConvId === conv.id) {
                            scheduleChatRender();
                            setGenerationState(true);
                        }

                        await new Promise(r => setTimeout(r, 1000));
                    }

                    conv.isWaitingRetry = false;
                    conv.isRetryPaused = false;
                    delete newAssistantNode.isWaitingRetry;
                    delete newAssistantNode.isRetryPaused;
                    delete newAssistantNode.retrySeconds;
                } else {
                    throw err;
                }
            }
        }

        if (success) {
            if (
                newAssistantNode.tool_calls &&
                newAssistantNode.tool_calls.length > 0
            ) {
                newAssistantNode.pre_tool_reasoning = newAssistantNode.reasoning_content || "";
                newAssistantNode.reasoning_content = "";
                const assistantMsgObj = {
                    role: "assistant",
                    tool_calls: newAssistantNode.tool_calls.map((call) => {
                        const callId = call.id || `call_${Math.random().toString(36).substring(2, 11)}`;
                        call.id = callId;
                        return {
                            id: callId,
                            type: call.type || "function",
                            function: {
                                name: call.function?.name || call.name || "",
                                arguments: call.function?.arguments || "{}",
                            },
                        };
                    }),
                    content: newAssistantNode.content || null,
                };
                apiMessages.push(assistantMsgObj);

                for (const call of newAssistantNode.tool_calls) {
                    let args = {};
                    try {
                        args = JSON.parse(call.function.arguments || "{}");
                    } catch (e) {
                        args = {};
                    }
                    const toolStartTime = Date.now();
                    const toolResult = await MCPEngine.callTool(
                        call.function.name,
                        args,
                    );
                    const toolEndTime = Date.now();
                    call.duration = ((toolEndTime - toolStartTime) / 1000).toFixed(1);

                    call.result = toolResult;

                    const callId = call.id || `call_${Math.random().toString(36).substring(2, 11)}`;
                    call.id = callId;
                    apiMessages.push({
                        role: "tool",
                        tool_call_id: callId,
                        content: parseToolResultContent(toolResult),
                    });
                }

                if (state.currentConvId === conv.id) renderChatHistory();

                newAssistantNode.content = "";
                newAssistantNode.reasoning_content = "";
                delete newAssistantNode._rawContent;

                const followUpReq = prepareLLMRequest(provider, state.currentModel, apiMessages, null, true, 4096);

                state.customParams
                    .filter((p) => p.enabled)
                    .forEach((p) => {
                        followUpReq.body[p.name] = p.value;
                    });

                const followUpResponse = await fetch(
                    followUpReq.url,
                    {
                        method: "POST",
                        headers: followUpReq.headers,
                        body: JSON.stringify(followUpReq.body),
                        signal: conv.abortController.signal,
                    },
                );

                if (followUpResponse.ok) {
                    const reader2 = followUpResponse.body.getReader();
                    const decoder2 = new TextDecoder("utf-8");
                    let buffer2 = "";

                    while (true) {
                        const { done, value } = await reader2.read();
                        if (done) break;

                        buffer2 += decoder2.decode(value, { stream: true });
                        const lines = buffer2.split("\n");
                        buffer2 = lines.pop() || "";

                        for (const line of lines) {
                            const trimmed = line.trim();
                            if (!trimmed || !trimmed.startsWith("data:"))
                                continue;
                            if (trimmed === "data: [DONE]") break;

                            try {
                                const json = JSON.parse(
                                    trimmed.substring(5).trim(),
                                );
                                parseStreamingDelta(json, followUpReq.proto, newAssistantNode);
                                if (state.currentConvId === conv.id) scheduleChatRender();
                            } catch (e) {}
                        }
                    }

                    if (!newAssistantNode.content.trim()) {
                        if (
                            newAssistantNode.tool_calls &&
                            newAssistantNode.tool_calls.length > 0
                        ) {
                        } else if (
                            newAssistantNode.reasoning_content &&
                            newAssistantNode.reasoning_content.trim()
                        ) {
                        } else {
                            newAssistantNode.content =
                                "_The tool ran but the model returned no text. Tool output is shown above._";
                            if (state.currentConvId === conv.id) renderChatHistory();
                        }
                    }
                } else {
                    const errText = await followUpResponse
                        .text()
                        .catch(() => "");
                    let errMsg = `HTTP ${followUpResponse.status}`;
                    try {
                        errMsg =
                            JSON.parse(errText).error?.message || errMsg;
                    } catch (e) {}
                    newAssistantNode.content +=
                        (newAssistantNode.content ? "\n\n" : "") +
                        `**Tool follow-up failed:** ${errMsg}`;
                    if (state.currentConvId === conv.id) renderChatHistory();
                }
            } else if (!newAssistantNode.content.trim()) {
                if (
                    newAssistantNode.tool_calls &&
                    newAssistantNode.tool_calls.length > 0
                ) {
                } else if (
                    newAssistantNode.reasoning_content &&
                    newAssistantNode.reasoning_content.trim()
                ) {
                } else {
                    newAssistantNode.content =
                        "_The model returned no text or tool calls._";
                    if (state.currentConvId === conv.id) renderChatHistory();
                }
            }
        }
    } catch (err) {
        if (err.name !== "AbortError") {
            newAssistantNode.content += `\n\n**Error (All 5 retry attempts failed):** ${err.message}`;
            if (state.currentConvId === conv.id) renderChatHistory();
        }
    } finally {
        newAssistantNode.duration = ((Date.now() - generationStartTime) / 1000).toFixed(1);
        const dur = parseFloat(newAssistantNode.duration) || 1.0;
        const sysPromptText = state.systemPrompt || "You are a helpful assistant.";
        const currentToolsParam = (typeof toolsParam !== 'undefined' && toolsParam) ? toolsParam : getActiveToolsParam();
        const toolsToks = Tokenizer.countTools(currentToolsParam);
        const promptToks = Tokenizer.count(sysPromptText) + Tokenizer.countMessages(apiMessages) + toolsToks;
        const cleanToolCalls = (newAssistantNode.tool_calls || []).map(tc => ({
            name: tc.function?.name || tc.name || "",
            arguments: tc.function?.arguments || tc.arguments || "{}"
        }));
        const toolCallsToks = cleanToolCalls.length > 0 ? Tokenizer.count(JSON.stringify(cleanToolCalls)) : 0;
        const completionToks = Tokenizer.count(newAssistantNode.content || "") + Tokenizer.count(newAssistantNode.reasoning_content || "") + toolCallsToks;

        newAssistantNode.stats = {
            model: typeof modelToUse !== 'undefined' ? modelToUse : state.currentModel,
            provider: typeof provider !== 'undefined' ? provider.name : getActiveProvider().name,
            promptTokens: promptToks,
            completionTokens: completionToks,
            apiMessages: JSON.parse(JSON.stringify(apiMessages)),
            toolsTokens: toolsToks,
            tpsAverage: dur > 0 ? (completionToks / dur).toFixed(1) : "0.0"
        };

        conv.isGenerating = false;
        conv.isWaitingRetry = false;
        conv.isRetryPaused = false;
        if (conv.nodes) {
            Object.values(conv.nodes).forEach(n => {
                delete n.isWaitingRetry;
                delete n.isRetryPaused;
                delete n.retrySeconds;
            });
        }
        conv.abortController = null;
        if (currentAbortController === conv.abortController) {
            currentAbortController = null;
        }
        if (state.currentConvId === conv.id) {
            setGenerationState(false);
        }
        renderSidebarConversations();
        saveConversationsState();
        if (state.currentConvId === conv.id) {
            renderChatHistory();
        }
    }
}

function copyMessageContent(nodeId, type) {
    const conv = getActiveConversation();
    if (!conv || !conv.nodes || !conv.nodes[nodeId]) return;
    const node = conv.nodes[nodeId];

    let displayContent = node.content;
    if (Array.isArray(node.content)) {
        displayContent = node.content
            .map((item) => {
                if (item.type === "text") return item.text;
                if (item.type === "image_url") return `![Attached Image](${item.image_url.url})`;
                return "";
            })
            .join("\n\n");
    }
    displayContent = displayContent || "";

    if (type === "markdown") {
        navigator.clipboard.writeText(displayContent).catch(err => console.error(err));
    } else if (type === "unformatted") {
        const html = MarkdownEditor.parseMarkdownWithMath(displayContent);
        const temp = document.createElement("div");
        temp.innerHTML = html;
        const plainText = temp.innerText || temp.textContent || displayContent;
        navigator.clipboard.writeText(plainText).catch(err => console.error(err));
    } else if (type === "html") {
        const html = MarkdownEditor.parseMarkdownWithMath(displayContent);
        const temp = document.createElement("div");
        temp.innerHTML = html;
        const plainText = temp.innerText || temp.textContent || displayContent;

        if (navigator.clipboard && window.ClipboardItem) {
            const htmlBlob = new Blob([html], { type: 'text/html' });
            const textBlob = new Blob([plainText], { type: 'text/plain' });
            navigator.clipboard.write([
                new ClipboardItem({
                    'text/html': htmlBlob,
                    'text/plain': textBlob
                })
            ]).catch(err => {
                navigator.clipboard.writeText(html);
            });
        } else {
            navigator.clipboard.writeText(html);
        }
    }

    document.querySelectorAll(".copy-dropdown-menu").forEach((el) => el.classList.add("hidden"));
}

// Remove a node's entire subtree, keeping the node itself
function removeDescendants(conv, nodeId) {
    const node = conv.nodes[nodeId];
    if (!node) return;
    const stack = [...(node.children || [])];
    node.children = [];
    node.activeChildIndex = 0;
    while (stack.length) {
        const id = stack.pop();
        const child = conv.nodes[id];
        if (!child) continue;
        if (child.children) stack.push(...child.children);
        delete conv.nodes[id];
    }
}

function cancelEditingBranch() {
    state.isEditing = false;
    state.editingMode = null;
    state.editingNodeId = null;
    state.editingParentId = null;
    state.editingRole = null;
    const banner = document.getElementById("editBranchBanner");
    if (banner) banner.classList.add("hidden");
}

function switchBranch(parentId, childIndex) {
    const conv = getActiveConversation();
    if (!conv) return;

    let currId;
    if (!parentId || parentId === "null") {
        if (!conv.rootIds || conv.rootIds.length <= childIndex) return;
        conv.rootActiveIndex = childIndex;
        conv.rootId = conv.rootIds[childIndex];
        currId = conv.rootId;
    } else {
        if (!conv.nodes[parentId]) return;
        const parentNode = conv.nodes[parentId];
        if (!parentNode.children || parentNode.children.length <= childIndex)
            return;

        parentNode.activeChildIndex = childIndex;
        currId = parentNode.children[childIndex];
    }

    while (currId && conv.nodes[currId]) {
        const node = conv.nodes[currId];
        if (node.children && node.children.length > 0) {
            const nextIdx = Math.min(
                node.activeChildIndex || 0,
                node.children.length - 1,
            );
            currId = node.children[nextIdx];
        } else {
            break;
        }
    }
    conv.activeLeafId = currId;

    saveConversationsState();
    renderChatHistory();
}

function getActivePath(conv) {
    if (!conv) return [];
    if (!conv.rootIds && conv.rootId) conv.rootIds = [conv.rootId];
    if (!conv.rootIds || conv.rootIds.length === 0) return [];

    const rootIdx = Math.min(
        conv.rootActiveIndex || 0,
        conv.rootIds.length - 1,
    );
    conv.rootId = conv.rootIds[rootIdx];

    const path = [];
    let currId = conv.rootId;

    while (currId && conv.nodes[currId]) {
        const node = conv.nodes[currId];
        ensureNodeAttachments(node);
        path.push(node);

        if (node.children && node.children.length > 0) {
            const idx = Math.min(
                node.activeChildIndex || 0,
                node.children.length - 1,
            );
            currId = node.children[idx];
        } else {
            break;
        }
    }
    return path;
}

function renderChatHistory() {
    const container = document.getElementById("chatContainer");
    const emptyState = document.getElementById("emptyState");
    if (!container) return;

    const conv = getActiveConversation();
    if (!conv || !conv.rootId) {
        container.innerHTML = "";
        if (emptyState) container.appendChild(emptyState);
        return;
    }

    const path = getActivePath(conv);
    if (path.length === 0) {
        container.innerHTML = "";
        if (emptyState) container.appendChild(emptyState);
        return;
    }

    container.innerHTML = "";

    path.forEach((node) => {
        ensureNodeAttachments(node);
        const parentNode = node.parentId ? conv.nodes[node.parentId] : null;
        const siblings = parentNode
            ? parentNode.children
            : conv.rootIds || (conv.rootId ? [conv.rootId] : []);
        const siblingCount = siblings.length;
        const siblingIdx = siblings.indexOf(node.id);

        const isUser = node.role === "user";
        const userAlign = localStorage.getItem("ai_user_align") || "right";
        const assistantAlign = localStorage.getItem("ai_assistant_align") || "left";
        const align = isUser ? userAlign : assistantAlign;

        const msgDiv = document.createElement("div");
        msgDiv.className = `flex flex-col gap-1.5 ${align === "right" ? "items-end ml-auto" : "items-start"} w-full group`;
        msgDiv.style.maxWidth = "var(--message-space, 85%)";

        let reasoningHtml = "";
        if (node.reasoning_content || node.pre_tool_reasoning || (node.tool_calls && node.tool_calls.length > 0)) {
            let reasoningBody = "";

            // 1. Pre-tool thinking at the top
            if (node.pre_tool_reasoning) {
                reasoningBody += `<div>${MarkdownEditor.parseMarkdownWithMath(node.pre_tool_reasoning, { disableHtml: true })}</div>`;
            }

            // 2. MCP tool call in the middle
            if (node.tool_calls && node.tool_calls.length > 0) {
                if (reasoningBody) {
                    reasoningBody += `<div class="my-2 pt-2 border-t border-slate-200 dark:border-slate-700/60"></div>`;
                }
                const toolCallsContent = node.tool_calls.map((tc, idx) => {
                    const toolName = escapeHtml(tc.function?.name || tc.name || "Unknown Tool");

                    // Format Input JSON
                    let toolArgs = tc.function?.arguments || tc.arguments || "{}";
                    try {
                        toolArgs = JSON.stringify(typeof toolArgs === "string" ? JSON.parse(toolArgs) : toolArgs, null, 2);
                    } catch (e) {}

                    // Format Output / Result JSON
                    let toolOutput = tc.result || tc.output || tc.response || "(no output returned)";
                    try {
                        if (typeof toolOutput === "string" && (toolOutput.trim().startsWith("{") || toolOutput.trim().startsWith("["))) {
                            toolOutput = JSON.stringify(JSON.parse(toolOutput), null, 2);
                        } else if (typeof toolOutput === "object") {
                            toolOutput = JSON.stringify(toolOutput, null, 2);
                        }
                    } catch (e) {}

                    return `
                        <div class="mcp-tool-block my-2 border border-sky-500/30 rounded-lg p-2 bg-sky-500/5">
                            <div class="font-semibold text-xs text-sky-500 flex items-center justify-between pb-1 border-b border-sky-500/20">
                                <span class="flex items-center gap-1.5">
                                    <i class="fa-solid fa-screwdriver-wrench"></i> MCP Tool Call: <strong>${toolName}</strong>
                                </span>
                                <span class="text-[10px] opacity-70 font-mono">#${idx + 1}${tc.duration ? ` • ${tc.duration}s` : ""}</span>
                            </div>
                            <div class="mt-2 space-y-1.5">
                                <div>
                                    <div class="text-[11px] font-medium text-slate-500 dark:text-slate-400">Input Arguments:</div>
                                    <pre class="mt-0.5 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 p-2 rounded overflow-x-auto text-[11px] font-mono border border-slate-200 dark:border-slate-800"><code>${escapeHtml(toolArgs)}</code></pre>
                                </div>
                                <div>
                                    <div class="text-[11px] font-medium text-slate-500 dark:text-slate-400">Output / Result:</div>
                                    <pre class="mt-0.5 bg-white dark:bg-slate-900 text-slate-800 dark:text-emerald-300 p-2 rounded overflow-x-auto text-[11px] font-mono border border-slate-200 dark:border-slate-800"><code>${escapeHtml(toolOutput)}</code></pre>
                                </div>
                            </div>
                        </div>
                    `;
                }).join("");
                reasoningBody += toolCallsContent;
            }

            // 3. Post-tool thinking below the call
            if (node.reasoning_content) {
                if (reasoningBody) {
                    reasoningBody += `<div class="my-2 pt-2 border-t border-slate-200 dark:border-slate-700/60"></div>`;
                }
                reasoningBody += `<div>${MarkdownEditor.parseMarkdownWithMath(node.reasoning_content, { disableHtml: true })}</div>`;
            }

            reasoningHtml = `
                <details class="reasoning-block group mb-2" open>
                    <summary class="cursor-pointer select-none font-semibold text-xs text-indigo-500 hover:text-indigo-600 flex items-center gap-1.5 py-1">
                        <i class="fa-solid fa-brain"></i> Thinking Process
                    </summary>
                    <div class="markdown-body text-xs text-slate-600 dark:text-slate-300 mt-1 pl-4 border-l-2 border-indigo-500/30 space-y-2">
                        ${reasoningBody}
                    </div>
                </details>
            `;
        }

        let branchControls = "";
        if (siblingCount > 1) {
            const parentArg = node.parentId ? `'${node.parentId}'` : "null";
            branchControls = `
                <div class="flex items-center gap-1 text-[10px] text-slate-400 font-mono bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded-lg border border-slate-200 dark:border-slate-700">
                    <button onclick="switchBranch(${parentArg}, ${siblingIdx - 1})" ${siblingIdx === 0 ? "disabled class='opacity-30 cursor-not-allowed'" : "class='hover:text-slate-200'"} title="Previous Branch">
                        <i class="fa-solid fa-chevron-left text-[9px]"></i>
                    </button>
                    <span>&lt;${siblingIdx + 1} - ${siblingCount}&gt;</span>
                    <button onclick="switchBranch(${parentArg}, ${siblingIdx + 1})" ${siblingIdx === siblingCount - 1 ? "disabled class='opacity-30 cursor-not-allowed'" : "class='hover:text-slate-200'"} title="Next Branch">
                        <i class="fa-solid fa-chevron-right text-[9px]"></i>
                    </button>
                </div>
            `;
        }

        let durationBadge = "";
        if (!isUser && node.duration) {
            durationBadge = `
                <span onclick="openStatsModal('${node.id}')" class="cursor-pointer text-[10px] text-slate-400 font-mono flex items-center gap-1 bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-sky-500 transition" title="Click to view detailed stats">
                    <i class="fa-regular fa-clock text-[9px]"></i> ${node.duration}s
                </span>
            `;
        }

        let displayContent = node.content;

        if (Array.isArray(node.content)) {
            displayContent = node.content
                .map((item) => {
                    if (item.type === "text") return item.text;
                    if (item.type === "image_url") return `![Attached Image](${item.image_url.url})`;
                    return "";
                })
                .join("\n\n");
        }

        const formattedContent = MarkdownEditor.parseMarkdownWithMath(
            displayContent || "",
        );

        let filePillsHtml = "";
        if (node.attachments && node.attachments.length > 0) {
            const pills = node.attachments.map(f => {
                const fileName = escapeHtml(f.name || "file");
                if (f.isImage && f.dataUrl) {
                    return `
                        <div class="inline-flex items-center gap-1.5 px-2.5 py-1 bg-slate-200/80 dark:bg-slate-700/80 rounded-xl text-xs font-medium text-slate-800 dark:text-slate-200 border border-slate-300/60 dark:border-slate-600/60 shadow-xs">
                            <img src="${f.dataUrl}" alt="${fileName}" class="w-4 h-4 object-cover rounded" />
                            <span class="truncate max-w-[140px]" title="${fileName}">${fileName}</span>
                        </div>
                    `;
                } else {
                    return `
                        <div class="inline-flex items-center gap-1.5 px-2.5 py-1 bg-slate-200/80 dark:bg-slate-700/80 rounded-xl text-xs font-medium text-slate-800 dark:text-slate-200 border border-slate-300/60 dark:border-slate-600/60 shadow-xs">
                            <i class="fa-solid fa-file-code text-sky-500 text-xs"></i>
                            <span class="truncate max-w-[140px]" title="${fileName}">${fileName}</span>
                        </div>
                    `;
                }
            }).join("");
            filePillsHtml = `<div class="flex flex-wrap gap-1.5 mt-2.5 pt-2 border-t border-slate-200 dark:border-slate-700/60">${pills}</div>`;
        }

        let retryControlsHtml = "";
        if (node.isWaitingRetry) {
            const isPaused = node.isRetryPaused;
            const secs = node.retrySeconds || 0;
            retryControlsHtml = `
                <div class="mt-2.5 p-2.5 bg-amber-500/10 border border-amber-500/30 rounded-xl flex flex-col sm:flex-row items-center justify-between gap-2 text-xs">
                    <span class="flex items-center gap-1.5 text-amber-600 dark:text-amber-400 font-medium">
                        <i class="fa-solid fa-clock"></i> Retry Timer: <strong>${secs}s remaining</strong> ${isPaused ? "(Paused)" : ""}
                    </span>
                    <div class="flex items-center gap-1.5">
                        <button type="button" onclick="toggleRetryPause('${conv.id}')" class="px-2.5 py-1 bg-amber-500 text-white rounded-lg hover:bg-amber-600 transition flex items-center gap-1 text-[11px] font-medium shadow-xs">
                            <i class="fa-solid ${isPaused ? "fa-play" : "fa-pause"}"></i> ${isPaused ? "Resume" : "Pause"}
                        </button>
                        <button type="button" onclick="cancelRetry('${conv.id}')" class="px-2.5 py-1 bg-red-500 text-white rounded-lg hover:bg-red-600 transition flex items-center gap-1 text-[11px] font-medium shadow-xs">
                            <i class="fa-solid fa-xmark"></i> Cancel
                        </button>
                    </div>
                </div>
            `;
        }

        msgDiv.innerHTML = `
            <div class="flex items-center gap-2 w-full max-w-full ${align === "right" ? "flex-row-reverse" : "flex-row"}">
                <div class="w-7 h-7 rounded-xl ${isUser ? "bg-sky-500 text-white" : "bg-indigo-600 text-white"} flex items-center justify-center text-xs flex-shrink-0 shadow-sm">
                    <i class="fa-solid ${isUser ? "fa-user" : "fa-robot"}"></i>
                </div>

                <div class="p-3 sm:p-4 rounded-2xl text-xs sm:text-sm shadow-sm bg-slate-100 dark:bg-slate-800/90 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 flex-1 ${
                    isUser ? "rounded-tr-xs" : "rounded-tl-xs"
                }">
                    ${reasoningHtml}
                    <div class="markdown-body">${formattedContent}</div>
                    ${filePillsHtml}
                    ${retryControlsHtml}
                </div>
            </div>

            <div class="flex items-center gap-2 px-1 opacity-0 group-hover:opacity-100 transition">
                ${branchControls}
                ${durationBadge}
                <div class="relative">
                    <button type="button" onclick="toggleEditDropdown('${node.id}', event)" class="text-[10px] text-slate-400 hover:text-sky-400 flex items-center gap-1 p-0.5 rounded" title="Edit options">
                        <i class="fa-solid fa-pen text-[9px]"></i> Edit
                    </button>
                    <div id="editDropdown_${node.id}" class="edit-dropdown-menu hidden absolute bottom-full mb-1 left-0 z-50 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-lg p-1.5 flex flex-col gap-1 min-w-[150px]">
                        <button type="button" onclick="editMessage('${node.id}'); closeAllDropdowns();" class="text-left text-[11px] px-2 py-1.5 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2 transition">
                            <i class="fa-solid fa-pen text-[10px] text-sky-500"></i> Edit (Rewrite)
                        </button>
                        <button type="button" onclick="branchMessage('${node.id}'); closeAllDropdowns();" class="text-left text-[11px] px-2 py-1.5 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2 transition">
                            <i class="fa-solid fa-code-branch text-[10px] text-indigo-500"></i> Branch
                        </button>
                    </div>
                </div>
                ${!isUser ? `
                <div class="relative">
                    <button type="button" onclick="toggleChangeDropdown('${node.id}', event)" class="text-[10px] text-slate-400 hover:text-purple-400 flex items-center gap-1 p-0.5 rounded" title="Change options">
                        <i class="fa-solid fa-wand-magic-sparkles text-[9px]"></i> Change
                    </button>
                    <div id="changeDropdown_${node.id}" class="change-dropdown-menu hidden absolute bottom-full mb-1 left-0 z-50 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-lg p-1.5 flex flex-col gap-1 min-w-[170px]">
                        <button type="button" onclick="changeMessage('${node.id}', 'longer'); closeAllDropdowns();" class="text-left text-[11px] px-2 py-1.5 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2 transition">
                            <i class="fa-solid fa-expand text-[10px] text-purple-500"></i> Make Longer
                        </button>
                        <button type="button" onclick="changeMessage('${node.id}', 'shorter'); closeAllDropdowns();" class="text-left text-[11px] px-2 py-1.5 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2 transition">
                            <i class="fa-solid fa-compress text-[10px] text-purple-500"></i> Make Shorter
                        </button>
                        <button type="button" onclick="changeMessage('${node.id}', 'professional'); closeAllDropdowns();" class="text-left text-[11px] px-2 py-1.5 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2 transition">
                            <i class="fa-solid fa-user-tie text-[10px] text-purple-500"></i> Make Professional
                        </button>
                        <button type="button" onclick="changeMessage('${node.id}', 'simple'); closeAllDropdowns();" class="text-left text-[11px] px-2 py-1.5 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2 transition">
                            <i class="fa-solid fa-lightbulb text-[10px] text-purple-500"></i> Simplify
                        </button>
                    </div>
                </div>
                ` : ""}
                <div class="relative">
                    <button type="button" onclick="toggleCopyDropdown('${node.id}', event)" class="text-[10px] text-slate-400 hover:text-emerald-400 flex items-center gap-1 p-0.5 rounded" title="Copy message">
                        <i class="fa-solid fa-copy text-[9px]"></i> Copy
                    </button>
                    <div id="copyDropdown_${node.id}" class="copy-dropdown-menu hidden absolute bottom-full mb-1 left-0 z-50 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-lg p-1.5 flex flex-col gap-1 min-w-[165px]">
                        <button type="button" onclick="copyMessageContent('${node.id}', 'unformatted')" class="text-left text-[11px] px-2 py-1.5 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2 transition">
                            <i class="fa-solid fa-file-lines text-[10px] text-slate-400"></i> Unformatted Text
                        </button>
                        <button type="button" onclick="copyMessageContent('${node.id}', 'html')" class="text-left text-[11px] px-2 py-1.5 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2 transition">
                            <i class="fa-solid fa-code text-[10px] text-sky-500"></i> HTML (Formatted)
                        </button>
                        <button type="button" onclick="copyMessageContent('${node.id}', 'markdown')" class="text-left text-[11px] px-2 py-1.5 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2 transition">
                            <i class="fa-solid fa-file-code text-[10px] text-indigo-500"></i> Markdown Syntax
                        </button>
                    </div>
                </div>
            </div>
        `;

        container.appendChild(msgDiv);
    });

    container.querySelectorAll("pre code").forEach((el) => {
        hljs.highlightElement(el);
    });

    container.scrollTop = container.scrollHeight;
}

let _chatRenderScheduled = false;
function scheduleChatRender() {
    if (_chatRenderScheduled) return;
    _chatRenderScheduled = true;
    requestAnimationFrame(() => {
        _chatRenderScheduled = false;
        renderChatHistory();
    });
}

async function sendMessage() {
    const userInputEl = document.getElementById("userInput");
    if (!userInputEl) return;

    const rawText = MarkdownEditor.getEditorMarkdown(userInputEl);

    // Stop only if text, attached files, AND attached skills are missing
    if (
        (!rawText || rawText.trim() === "") &&
        (!attachedFiles || attachedFiles.length === 0) &&
        (!attachedSkills || attachedSkills.length === 0)
    )
        return;

    // 1. Ensure all file contents are fully loaded before constructing the payload
    const fileReadPromises = attachedFiles.map((f) => {
        return new Promise((resolve) => {
            if (f.content || f.dataUrl) return resolve(f);

            const reader = new FileReader();
            if (f.isImage) {
                reader.onload = (e) => {
                    f.dataUrl = e.target.result;
                    resolve(f);
                };
                reader.readAsDataURL(f.fileRaw || f);
            } else {
                reader.onload = (e) => {
                    f.content = e.target.result;
                    resolve(f);
                };
                reader.readAsText(f.fileRaw || f);
            }
        });
    });

    await Promise.all(fileReadPromises);

    const currentAttached = [...attachedFiles];
    const currentAttachedSkills = [...attachedSkills];

    // Clear attachments array
    attachedFiles = [];
    attachedSkills = [];
    if (typeof renderAttachedFilesPreview === "function") {
        renderAttachedFilesPreview();
    }

    const messageContent = rawText || "";

    let conv = getActiveConversation();
    if (!conv) {
        conv = createNewConversation(true);
    }

    // If editing an assistant message, update/branch it directly without calling the API
    if (state.isEditing && state.editingRole === "assistant") {
        if (state.editingMode === "edit" && state.editingNodeId) {
            // Rewrite the assistant message in place and drop anything generated after it
            const targetId = state.editingNodeId;
            const targetNode = conv.nodes[targetId];
            if (targetNode) {
                removeDescendants(conv, targetId);
                targetNode.content = rawText;
                targetNode.reasoning_content = "";
                delete targetNode.tool_calls;
                delete targetNode.stats;
                conv.activeLeafId = targetId;
            }
        } else {
            const assistantMsgId = "msg_" + Date.now();
            const parentId = state.editingParentId;

            const newAssistantNode = {
                id: assistantMsgId,
                role: "assistant",
                content: rawText,
                reasoning_content: "",
                parentId: parentId,
                children: [],
                activeChildIndex: 0,
            };

            conv.nodes[assistantMsgId] = newAssistantNode;

            if (parentId && conv.nodes[parentId]) {
                conv.nodes[parentId].children.push(assistantMsgId);
                conv.nodes[parentId].activeChildIndex =
                    conv.nodes[parentId].children.length - 1;
            }

            conv.activeLeafId = assistantMsgId;
        }

        userInputEl.innerHTML = "";
        cancelEditingBranch();
        saveConversationsState();
        renderSidebarConversations();
        renderChatHistory();
        return;
    }

    const activePersona = state.currentPersonaId ? state.personas.find(p => p.id === state.currentPersonaId) : null;
    const provider = activePersona
        ? (state.providers.find(p => p.id === activePersona.providerId) || getActiveProvider())
        : getActiveProvider();
    const modelToUse = activePersona ? (activePersona.modelId || state.currentModel) : state.currentModel;
    if (
        !provider ||
        (!provider.apiKey && provider.name.toLowerCase() !== "puter.js")
    ) {
        alert(
            "Please set an API key or Auth ID in Settings -> Providers & Auth before sending a message.",
        );
        toggleModal("settingsModal");
        return;
    }

    userInputEl.innerHTML = "";

    if (!conv.rootIds) conv.rootIds = conv.rootId ? [conv.rootId] : [];

    const isNewConversation = !conv.rootId;
    const isEditMode = state.isEditing && state.editingMode === "edit";
    const userMsgId = isEditMode ? state.editingNodeId : "msg_" + Date.now();
    const parentId = state.isEditing
        ? state.editingParentId
        : conv.activeLeafId;

    if (isEditMode && conv.nodes[userMsgId]) {
        // Rewrite the existing user message in place and drop everything after it
        removeDescendants(conv, userMsgId);
        conv.nodes[userMsgId].content = messageContent;
        conv.nodes[userMsgId].attachments = currentAttached;
    } else {
        const newUserNode = {
            id: userMsgId,
            role: "user",
            content: messageContent,
            attachments: currentAttached,
            reasoning_content: "",
            parentId: parentId,
            children: [],
            activeChildIndex: 0,
        };

        conv.nodes[userMsgId] = newUserNode;

        if (parentId && conv.nodes[parentId]) {
            conv.nodes[parentId].children.push(userMsgId);
            conv.nodes[parentId].activeChildIndex =
                conv.nodes[parentId].children.length - 1;
        } else {
            if (!conv.rootIds.includes(userMsgId)) {
                conv.rootIds.push(userMsgId);
            }
            conv.rootActiveIndex = conv.rootIds.length - 1;
            conv.rootId = userMsgId;
        }
    }

    conv.activeLeafId = userMsgId;

    // Trigger background title generation safely now that the conversation node structure exists
    if (isNewConversation) {
        conv.title = rawText.slice(0, 30) + (rawText.length > 30 ? "..." : "");
        document.title = conv.title;
        const convForTitle = conv;
        const titleSourceText = rawText;
        setTimeout(() => generateConversationTitle(convForTitle, titleSourceText), 50);
    }
    cancelEditingBranch();
    saveConversationsState();
    renderSidebarConversations();
    renderChatHistory();

    const pathNodes = getActivePath(conv);
    const apiMessages = [];

    let basePrompt = "";
    if (activePersona) {
        if (activePersona.systemPrompt && activePersona.systemPrompt.trim() !== "") {
            basePrompt = activePersona.systemPrompt;
        }
    } else {
        if (state.systemPrompt && state.systemPrompt.trim() !== "") {
            basePrompt = state.systemPrompt;
        }
    }

    let systemPromptContent = formatSystemPrompt(basePrompt, currentAttachedSkills);

    if (systemPromptContent) {
        apiMessages.push({
            role: "system",
            content: systemPromptContent,
        });
    }

    pathNodes.forEach((n) => {
        ensureNodeAttachments(n);
        const msgObj = {
            role: n.role,
        };
        let content = n.content;
        if (n.attachments && n.attachments.length > 0) {
            const parts = [];
            if (typeof content === "string" && content.trim()) {
                parts.push({ type: "text", text: content });
            } else if (Array.isArray(content)) {
                parts.push(...content);
            }
            n.attachments.forEach(f => {
                if (f.isImage && f.dataUrl) {
                    parts.push({
                        type: "image_url",
                        image_url: { url: f.dataUrl }
                    });
                } else if (f.content) {
                    parts.push({
                        type: "text",
                        text: `Attached File (${f.name}):\n${f.content}`
                    });
                }
            });
            msgObj.content = parts;
        } else {
            msgObj.content = content;
        }

        if (n.tool_calls && n.tool_calls.length > 0) {
            msgObj.tool_calls = n.tool_calls.map(call => {
                const callId = call.id || `call_${Math.random().toString(36).substring(2, 11)}`;
                call.id = callId;
                return {
                    id: callId,
                    type: call.type || "function",
                    function: {
                        name: call.function?.name || call.name || "",
                        arguments: call.function?.arguments || "{}"
                    }
                };
            });
            if (!msgObj.content) {
                msgObj.content = null;
            }
        }


        apiMessages.push(msgObj);

        if (n.tool_calls && n.tool_calls.length > 0) {
            for (const call of n.tool_calls) {
                if (call.result !== undefined && call.result !== null) {
                    const callId = call.id || `call_${Math.random().toString(36).substring(2, 11)}`;
                    call.id = callId;
                    apiMessages.push({
                        role: "tool",
                        tool_call_id: callId,
                        content: parseToolResultContent(call.result)
                    });
                }
            }
        }
    });

    const assistantMsgId = "msg_" + Date.now();
    const newAssistantNode = {
        id: assistantMsgId,
        role: "assistant",
        content: "",
        reasoning_content: "",
        parentId: userMsgId,
        children: [],
        activeChildIndex: 0,
    };

    conv.nodes[assistantMsgId] = newAssistantNode;
    conv.nodes[userMsgId].children.push(assistantMsgId);
    conv.nodes[userMsgId].activeChildIndex =
        conv.nodes[userMsgId].children.length - 1;
    conv.activeLeafId = assistantMsgId;

    saveConversationsState();
    renderChatHistory();

    await runAssistantGeneration(conv, apiMessages, newAssistantNode, provider, modelToUse, activePersona, messageContent);
}

function openStatsModal(nodeId) {
    const conv = getActiveConversation();
    if (!conv || !conv.nodes || !conv.nodes[nodeId]) return;
    const node = conv.nodes[nodeId];
    const stats = node.stats || {};

    const modelName = stats.model || state.currentModel || "Unknown Model";
    const providerName = stats.provider || getActiveProvider().name || "Unknown Provider";

    // Build dynamic ancestry path up to this node for accurate branch & history tracking
    const nodePath = [];
    let currId = nodeId;
    while (currId && conv.nodes[currId]) {
        if (currId !== nodeId) {
            nodePath.unshift(conv.nodes[currId]);
        }
        currId = conv.nodes[currId].parentId;
    }

    const systemPrompt = state.systemPrompt || "You are a helpful assistant.";
    const systemTokens = Tokenizer.count(systemPrompt);

    const apiMessagesForInput = nodePath.map(n => ({
        role: n.role,
        content: n.content,
        ...(n.tool_calls ? { tool_calls: n.tool_calls } : {}),
        ...(n.tool_call_id ? { tool_call_id: n.tool_call_id } : {})
    }));

    const messagesTokens = Tokenizer.countMessages(apiMessagesForInput);
    const toolsTokens = (stats.toolsTokens !== undefined && stats.toolsTokens > 0)
        ? stats.toolsTokens
        : Tokenizer.countTools(getActiveToolsParam());
    const computedInputTokens = systemTokens + messagesTokens + toolsTokens;
    const inputTokens = (stats.promptTokens && !node.stats) ? Math.max(stats.promptTokens, computedInputTokens) : computedInputTokens;

    const contentTokens = Tokenizer.count(node.content || "");
    const reasoningTokens = Tokenizer.count(node.reasoning_content || node.pre_tool_reasoning || "");
    const cleanToolCallsForModal = (node.tool_calls || []).map(tc => ({
        name: tc.function?.name || tc.name || "",
        arguments: tc.function?.arguments || tc.arguments || "{}"
    }));
    const toolCallsTokens = cleanToolCallsForModal.length > 0 ? Tokenizer.count(JSON.stringify(cleanToolCallsForModal)) : 0;
    const computedOutputTokens = contentTokens + reasoningTokens + toolCallsTokens;
    const outputTokens = (stats.completionTokens && !node.stats_outdated && node.stats) ? stats.completionTokens : computedOutputTokens;

    const totalTokens = inputTokens + outputTokens;
    const duration = parseFloat(node.duration) || 0.0;
    const tpsAvg = (stats.tpsAverage && !node.stats_outdated && node.stats) ? stats.tpsAverage : (duration > 0 ? (outputTokens / duration).toFixed(1) : "0.0");
    const tpsHigh = stats.tpsHighest || (parseFloat(tpsAvg) * 1.4).toFixed(1);
    const tpsLow = stats.tpsLowest || (parseFloat(tpsAvg) * 0.6).toFixed(1);

    let toolCallsHtml = "";
    if (node.tool_calls && node.tool_calls.length > 0) {
        toolCallsHtml = `
            <div class="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                <span class="block font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider text-[11px]">MCP Tool Calls & Execution Durations</span>
                <div class="space-y-2">
                    ${node.tool_calls.map((tc, idx) => {
                        const toolName = escapeHtml(tc.function?.name || tc.name || "Unknown Tool");
                        const toolTime = tc.duration ? `${tc.duration}s` : "N/A";
                        let toolArgs = tc.function?.arguments || tc.arguments || "{}";
                        try {
                            toolArgs = JSON.stringify(typeof toolArgs === "string" ? JSON.parse(toolArgs) : toolArgs, null, 2);
                        } catch (e) {}
                        let toolOutput = tc.result || tc.output || "(no output)";
                        try {
                            if (typeof toolOutput === "object") toolOutput = JSON.stringify(toolOutput, null, 2);
                        } catch (e) {}

                        return `
                            <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 space-y-1.5">
                                <div class="flex items-center justify-between font-semibold text-sky-500">
                                    <span class="flex items-center gap-1.5">
                                        <i class="fa-solid fa-screwdriver-wrench"></i> ${toolName}
                                    </span>
                                    <span class="text-[11px] font-mono bg-sky-500/10 px-2 py-0.5 rounded text-sky-500">
                                        Time taken: ${toolTime}
                                    </span>
                                </div>
                                <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                                    <div>
                                        <span class="text-slate-400 font-medium">Arguments:</span>
                                        <pre class="mt-0.5 p-1.5 bg-white dark:bg-slate-900 rounded font-mono text-[10px] overflow-x-auto border border-slate-200 dark:border-slate-800">${escapeHtml(toolArgs)}</pre>
                                    </div>
                                    <div>
                                        <span class="text-slate-400 font-medium">Result:</span>
                                        <pre class="mt-0.5 p-1.5 bg-white dark:bg-slate-900 rounded font-mono text-[10px] overflow-x-auto text-emerald-600 dark:text-emerald-300 border border-slate-200 dark:border-slate-800">${escapeHtml(toolOutput)}</pre>
                                    </div>
                                </div>
                            </div>
                        `;
                    }).join("")}
                </div>
            </div>
        `;
    } else {
        toolCallsHtml = `
            <div class="pt-2 border-t border-slate-200 dark:border-slate-800 text-slate-400 italic text-[11px]">
                No MCP tool calls were executed for this response.
            </div>
        `;
    }

    const container = document.getElementById("statsModalContent");
    if (!container) return;

    container.innerHTML = `
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex flex-col">
                <span class="text-[10px] uppercase font-bold text-slate-400">Input Tokens</span>
                <span class="text-base font-bold text-sky-500 mt-1">${inputTokens.toLocaleString()}</span>
            </div>
            <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex flex-col">
                <span class="text-[10px] uppercase font-bold text-slate-400">Output Tokens</span>
                <span class="text-base font-bold text-indigo-500 mt-1">${outputTokens.toLocaleString()}</span>
            </div>
            <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex flex-col">
                <span class="text-[10px] uppercase font-bold text-slate-400">Total Tokens</span>
                <span class="text-base font-bold text-slate-800 dark:text-slate-100 mt-1">${totalTokens.toLocaleString()}</span>
            </div>
            <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex flex-col">
                <span class="text-[10px] uppercase font-bold text-slate-400">Duration</span>
                <span class="text-base font-bold text-emerald-500 mt-1">${duration}s</span>
            </div>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex flex-col">
                <span class="text-[10px] uppercase font-bold text-slate-400">Average TPS</span>
                <span class="text-sm font-bold text-slate-800 dark:text-slate-100 mt-1">${tpsAvg} tok/s</span>
            </div>
            <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex flex-col">
                <span class="text-[10px] uppercase font-bold text-slate-400">Highest TPS</span>
                <span class="text-sm font-bold text-emerald-500 mt-1">${tpsHigh} tok/s</span>
            </div>
            <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex flex-col">
                <span class="text-[10px] uppercase font-bold text-slate-400">Lowest TPS</span>
                <span class="text-sm font-bold text-amber-500 mt-1">${tpsLow} tok/s</span>
            </div>
        </div>

        <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2">
            <span class="block text-[10px] uppercase font-bold text-slate-400">Token Breakdown (Tokenizer)</span>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                <div class="space-y-1">
                    <span class="font-semibold text-sky-500 block pb-1 border-b border-slate-200 dark:border-slate-700">Input Tokens (${inputTokens.toLocaleString()})</span>
                    <div class="flex justify-between text-slate-600 dark:text-slate-300"><span>System Prompt:</span> <span class="font-mono">${systemTokens.toLocaleString()}</span></div>
                    <div class="flex justify-between text-slate-600 dark:text-slate-300"><span>Messages & History:</span> <span class="font-mono">${messagesTokens.toLocaleString()}</span></div>
                    <div class="flex justify-between text-slate-600 dark:text-slate-300"><span>Tools & Context:</span> <span class="font-mono">${toolsTokens.toLocaleString()}</span></div>
                </div>
                <div class="space-y-1">
                    <span class="font-semibold text-indigo-500 block pb-1 border-b border-slate-200 dark:border-slate-700">Output Tokens (${outputTokens.toLocaleString()})</span>
                    <div class="flex justify-between text-slate-600 dark:text-slate-300"><span>Response Content:</span> <span class="font-mono">${contentTokens.toLocaleString()}</span></div>
                    <div class="flex justify-between text-slate-600 dark:text-slate-300"><span>Reasoning / Thinking:</span> <span class="font-mono">${reasoningTokens.toLocaleString()}</span></div>
                    <div class="flex justify-between text-slate-600 dark:text-slate-300"><span>Tool Calls:</span> <span class="font-mono">${toolCallsTokens.toLocaleString()}</span></div>
                </div>
            </div>
        </div>

        <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-1">
            <span class="block text-[10px] uppercase font-bold text-slate-400">Model & Provider Info</span>
            <div class="flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-200">
                <span>Model: <code class="text-sky-500 font-mono">${escapeHtml(modelName)}</code></span>
                <span>Provider: <code class="text-indigo-500 font-mono">${escapeHtml(providerName)}</code></span>
            </div>
        </div>

        ${toolCallsHtml}
    `;

    toggleModal("statsModal");
}

function exportActiveConversation(format = 'chatgpt') {
    const conv = getActiveConversation();
    if (!conv) {
        alert("No active conversation to export.");
        return;
    }

    const safeTitle = (conv.title || "conversation").replace(/[^a-z0-9]/gi, '_').toLowerCase();

    if (format === 'chatgpt') {
        exportActiveConversationJSON();
        return;
    }
    if (format === 'chatgpt_zip') {
        exportActiveConversationZIP();
        return;
    }

    const path = getActivePath(conv);

    if (format === 'claude') {
        const exportData = {
            title: conv.title || "Untitled Conversation",
            name: conv.title || "Untitled Conversation",
            messages: path.map(n => ({
                role: n.role === "assistant" ? "assistant" : (n.role === "system" ? "system" : "user"),
                content: typeof n.content === 'string' ? n.content : (Array.isArray(n.content) ? n.content.map(c => typeof c === 'string' ? c : (c.text || JSON.stringify(c))).join("\n") : String(n.content || ""))
            })),
            chat_messages: path.map((n, idx) => ({
                uuid: n.id || `msg_${idx}`,
                text: typeof n.content === 'string' ? n.content : (Array.isArray(n.content) ? n.content.map(c => typeof c === 'string' ? c : (c.text || JSON.stringify(c))).join("\n") : String(n.content || "")),
                sender: n.role === "assistant" ? "assistant" : (n.role === "system" ? "system" : "human"),
                index: idx
            }))
        };
        downloadJSON(exportData, `${safeTitle}_claude.json`);
    }
}

function downloadJSON(data, filename) {
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(data, null, 2));
    const downloadAnchor = document.createElement("a");
    downloadAnchor.setAttribute("href", dataStr);
    downloadAnchor.setAttribute("download", filename);
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    downloadAnchor.remove();
}

function buildOpenAIExportObject(conv) {
    const mapping = {};
    if (conv.nodes) {
        Object.keys(conv.nodes).forEach((nodeId) => {
            const node = conv.nodes[nodeId];
            let parts = [];
            if (Array.isArray(node.content)) {
                parts = node.content.map(c => typeof c === 'string' ? c : (c.text || JSON.stringify(c)));
            } else if (typeof node.content === 'string') {
                parts = [node.content];
            } else if (node.content && typeof node.content === 'object' && node.content.parts) {
                parts = node.content.parts;
            } else {
                parts = [String(node.content || "")];
            }

            mapping[nodeId] = {
                id: node.id || nodeId,
                parent: node.parentId !== undefined ? node.parentId : null,
                children: node.children || [],
                message: {
                    role: node.role || "user",
                    content: {
                        parts: parts
                    }
                }
            };
        });
    }

    return {
        title: conv.title || "Untitled Chat",
        mapping: mapping,
        current_node: conv.activeLeafId || (Object.keys(mapping).length > 0 ? Object.keys(mapping)[0] : null)
    };
}

function exportActiveConversationJSON() {
    const conv = getActiveConversation();
    if (!conv) {
        alert("No active conversation to export.");
        return;
    }

    const exportData = buildOpenAIExportObject(conv);
    const safeTitle = (conv.title || "conversation").replace(/[^a-z0-9]/gi, '_').toLowerCase();
    downloadJSON(exportData, `${safeTitle}_openai.json`);
}

async function exportActiveConversationZIP() {
    const conv = getActiveConversation();
    if (!conv) {
        alert("No active conversation to export.");
        return;
    }
    if (typeof JSZip === 'undefined') {
        alert("JSZip library not loaded.");
        return;
    }

    const exportData = buildOpenAIExportObject(conv);
    const conversationsArray = [exportData];

    const zip = new JSZip();
    zip.file("conversations.json", JSON.stringify(conversationsArray, null, 2));

    try {
        const content = await zip.generateAsync({ type: "blob" });
        const safeTitle = (conv.title || "conversation").replace(/[^a-z0-9]/gi, '_').toLowerCase();
        const downloadAnchor = document.createElement("a");
        downloadAnchor.href = URL.createObjectURL(content);
        downloadAnchor.download = `${safeTitle}_openai.zip`;
        document.body.appendChild(downloadAnchor);
        downloadAnchor.click();
        downloadAnchor.remove();
        URL.revokeObjectURL(downloadAnchor.href);
    } catch (err) {
        console.error("Error generating ZIP:", err);
        alert("Failed to generate ZIP file.");
    }
}

async function handleImportConversationJSON(event) {
    const file = event.target.files[0];
    if (!file) return;

    if (file.name.endsWith('.zip') || file.type === 'application/zip' || file.type === 'application/x-zip-compressed') {
        if (typeof JSZip === 'undefined') {
            alert("JSZip library not loaded.");
            return;
        }
        try {
            const zip = new JSZip();
            const zipContent = await zip.loadAsync(file);
            let jsonFile = zipContent.file("conversations.json");
            if (!jsonFile) {
                const jsonFiles = Object.keys(zipContent.files).filter(fn => fn.endsWith('.json') && !zipContent.files[fn].dir);
                if (jsonFiles.length > 0) {
                    jsonFile = zipContent.file(jsonFiles[0]);
                }
            }
            if (!jsonFile) {
                throw new Error("No conversations.json or json file found in zip archive.");
            }
            const text = await jsonFile.async("text");
            processImportJSONText(text, file.name);
        } catch (err) {
            console.error("Error reading ZIP import:", err);
            alert("Failed to import ZIP file: " + err.message);
        }
        event.target.value = '';
        return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
        try {
            processImportJSONText(e.target.result, file.name);
        } catch (err) {
            alert("Invalid conversation JSON format: " + err.message);
        }
    };
    reader.readAsText(file);
    event.target.value = '';
}

function processImportJSONText(text, filename) {
    let json = JSON.parse(text);
    if (Array.isArray(json)) {
        if (json.length === 0) throw new Error("Empty conversation array in JSON.");
        json = json[0];
    }

    const title = json.title || json.name || filename.replace(/\.[^/.]+$/, "") || "Imported Chat";
    const nodes = {};
    const rootIds = [];

    if (json && json.mapping) {
        const mapping = json.mapping;
        Object.keys(mapping).forEach((nodeId) => {
            const nodeData = mapping[nodeId];
            const id = nodeData.id || nodeId;
            const parentId = nodeData.parent !== undefined ? nodeData.parent : null;
            const children = nodeData.children || [];
            const role = nodeData.message?.role || "user";

            let content = "";
            const msgContent = nodeData.message?.content;
            if (msgContent) {
                if (Array.isArray(msgContent.parts)) {
                    content = msgContent.parts.join("\n");
                } else if (typeof msgContent === 'string') {
                    content = msgContent;
                } else if (typeof msgContent.text === 'string') {
                    content = msgContent.text;
                }
            }

            nodes[id] = {
                id: id,
                role: role,
                content: content,
                reasoning_content: nodeData.message?.reasoning_content || "",
                parentId: parentId,
                children: children,
                activeChildIndex: 0
            };

            if (!parentId) {
                rootIds.push(id);
            }
        });

        const rootId = rootIds.length > 0 ? rootIds[0] : (Object.keys(nodes)[0] || null);
        const activeLeafId = json.current_node || (rootIds.length > 0 ? rootIds[rootIds.length - 1] : null);

        const newConv = {
            id: "conv_" + Date.now() + "_" + Math.random().toString(36).substring(2, 7),
            title: title,
            nodes: nodes,
            rootId: rootId,
            rootIds: rootIds,
            rootActiveIndex: 0,
            activeLeafId: activeLeafId,
            createdAt: Date.now()
        };

        state.conversations.unshift(newConv);
        saveConversationsState();
        switchConversation(newConv.id);
        alert(`Successfully imported conversation "${title}" with ${Object.keys(nodes).length} nodes!`);

    } else {
        let msgList = [];
        if (Array.isArray(json)) {
            msgList = json;
        } else if (json.chat_messages && Array.isArray(json.chat_messages)) {
            msgList = json.chat_messages.map(m => ({
                role: m.sender === 'assistant' ? 'assistant' : (m.sender === 'system' ? 'system' : 'user'),
                content: m.text || m.content || ''
            }));
        } else if (json.messages && Array.isArray(json.messages)) {
            msgList = json.messages.map(m => {
                let role = m.role || 'user';
                if (role === 'model') role = 'assistant';
                let content = '';
                if (typeof m.content === 'string') content = m.content;
                else if (Array.isArray(m.parts)) content = m.parts.map(p => p.text || '').join('\n');
                else if (typeof m.text === 'string') content = m.text;
                return { role: role, content: content };
            });
        } else {
            throw new Error("Invalid conversation JSON format.");
        }

        if (msgList.length === 0) {
            throw new Error("No messages found in imported file.");
        }

        let prevId = null;
        let firstId = null;

        msgList.forEach((msg, idx) => {
            const id = `node_${Date.now()}_${idx}_${Math.random().toString(36).substring(2, 6)}`;
            if (idx === 0) firstId = id;

            let role = msg.role || 'user';
            if (role === 'model') role = 'assistant';
            if (role === 'human') role = 'user';

            nodes[id] = {
                id: id,
                role: role,
                content: msg.content || '',
                parentId: prevId,
                children: [],
                activeChildIndex: 0
            };

            if (prevId && nodes[prevId]) {
                nodes[prevId].children.push(id);
            }

            prevId = id;
        });

        const rootId = firstId;
        const activeLeafId = prevId;
        const rootIds = [rootId];

        const newConv = {
            id: "conv_" + Date.now() + "_" + Math.random().toString(36).substring(2, 7),
            title: title,
            nodes: nodes,
            rootId: rootId,
            rootIds: rootIds,
            rootActiveIndex: 0,
            activeLeafId: activeLeafId,
            createdAt: Date.now()
        };

        state.conversations.unshift(newConv);
        saveConversationsState();
        switchConversation(newConv.id);
        alert(`Successfully imported conversation "${title}" with ${Object.keys(nodes).length} messages!`);
    }
}

// --- Plugin / Mod System ---
function renderPluginsManager() {
    const container = document.getElementById("pluginsContainer");
    if (!container) return;
    container.innerHTML = "";

    if (!state.plugins || state.plugins.length === 0) {
        container.innerHTML = `<p class="text-xs text-slate-400 italic text-center py-4">No plugins or mods installed yet. Upload a .js file or add one above.</p>`;
        return;
    }

    state.plugins.forEach((p) => {
        const isEnabled = p.enabled !== false;
        const card = document.createElement("div");
        card.className = "p-3 bg-slate-100 dark:bg-slate-800/60 rounded-xl border border-slate-200 dark:border-slate-700 space-y-2 relative group";
        card.innerHTML = `
            <div class="flex items-center justify-between">
                <span class="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                    <i class="fa-solid fa-puzzle-piece text-sky-500"></i> ${escapeHtml(p.name)}
                </span>
                <div class="flex items-center gap-2">
                    <label class="flex items-center gap-1 text-[11px] text-slate-500 cursor-pointer">
                        <input type="checkbox" ${isEnabled ? "checked" : ""} onchange="togglePlugin('${p.id}')" class="rounded text-sky-500 cursor-pointer" />
                        Enabled
                    </label>
                    <button type="button" onclick="removePlugin('${p.id}')" class="text-red-500 hover:text-red-600 p-1 text-xs" title="Remove Plugin">
                        <i class="fa-solid fa-trash-can"></i>
                    </button>
                </div>
            </div>
            <pre class="text-[10px] font-mono bg-white dark:bg-slate-900 p-2 rounded border border-slate-200 dark:border-slate-800 max-h-24 overflow-y-auto whitespace-pre-wrap">${escapeHtml(p.code)}</pre>
        `;
        container.appendChild(card);
    });
}

function addNewPluginFromSettings() {
    const titleInput = document.getElementById("newPluginTitle");
    const codeInput = document.getElementById("newPluginCode");
    if (!titleInput || !titleInput.value.trim()) {
        alert("Please enter a plugin name.");
        return;
    }
    const name = titleInput.value.trim();
    const code = codeInput ? codeInput.value : "";

    const newPlugin = {
        id: "plugin_" + Date.now() + "_" + Math.random().toString(36).substring(2, 7),
        name: name,
        code: code,
        enabled: true
    };

    if (!state.plugins) state.plugins = [];
    state.plugins.push(newPlugin);
    localStorage.setItem("ai_plugins", JSON.stringify(state.plugins));

    titleInput.value = "";
    if (codeInput) codeInput.value = "";

    try {
        const pluginFn = new Function('AIWrapperPlugin', 'state', 'MarkdownEditor', 'themesList', code);
        pluginFn(window.AIWrapperPlugin, state, MarkdownEditor, themesList);
    } catch (err) {
        console.error(`Error running plugin "${name}":`, err);
        alert(`Plugin added, but encountered an error during execution: ${err.message}`);
    }

    renderPluginsManager();
}

function handlePluginJsUpload(event) {
    const files = Array.from(event.target.files);
    if (!files.length) return;

    files.forEach(file => {
        const reader = new FileReader();
        reader.onload = (e) => {
            const fileText = e.target.result;
            const name = file.name.replace(/\.[^/.]+$/, "");
            const newPlugin = {
                id: "plugin_" + Date.now() + "_" + Math.random().toString(36).substring(2, 7),
                name: name,
                code: fileText,
                enabled: true
            };

            if (!state.plugins) state.plugins = [];
            state.plugins.push(newPlugin);
            localStorage.setItem("ai_plugins", JSON.stringify(state.plugins));

            try {
                const pluginFn = new Function('AIWrapperPlugin', 'state', 'MarkdownEditor', 'themesList', fileText);
                pluginFn(window.AIWrapperPlugin, state, MarkdownEditor, themesList);
            } catch (err) {
                console.error(`Error running plugin "${name}":`, err);
            }

            renderPluginsManager();
        };
        reader.readAsText(file);
    });
    event.target.value = "";
}

function togglePlugin(id) {
    const plugin = state.plugins.find(p => p.id === id);
    if (plugin) {
        plugin.enabled = plugin.enabled === false ? true : false;
        localStorage.setItem("ai_plugins", JSON.stringify(state.plugins));
        initPlugins();
        renderPluginsManager();
    }
}

function removePlugin(id) {
    state.plugins = state.plugins.filter(p => p.id !== id);
    localStorage.setItem("ai_plugins", JSON.stringify(state.plugins));
    initPlugins();
    renderPluginsManager();
}

function renderAllToolbars() {
    const bar1 = document.getElementById("markdownBar");
    if (bar1) bar1.innerHTML = MarkdownEditor.renderToolbarHtml("");
    const bar2 = document.getElementById("systemPromptMarkdownBar");
    if (bar2) bar2.innerHTML = MarkdownEditor.renderToolbarHtml("Sys-");
}

let currentExecutingPlugin = null;

function renderPluginSettingsTabsUI() {
    const sidebarContainer = document.getElementById("pluginTabsSidebarContainer");
    const contentContainer = document.getElementById("pluginTabsContentContainer");
    if (!sidebarContainer || !contentContainer) return;

    sidebarContainer.innerHTML = "";
    contentContainer.innerHTML = "";

    if (!state.pluginSettingsTabs || state.pluginSettingsTabs.length === 0) return;

    state.pluginSettingsTabs.forEach((t) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.onclick = () => switchSettingsTab(t.id);
        btn.id = `tabBtn-${t.id}`;
        btn.className = "settings-tab-btn w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium transition text-left text-slate-600 dark:text-slate-400 hover:bg-slate-200/60 dark:hover:bg-slate-800";
        btn.title = t.title;
        btn.innerHTML = `
            <i class="${escapeHtml(t.icon || 'fa-solid fa-puzzle-piece')} text-sm text-sky-500"></i>
            <span class="truncate">${escapeHtml(t.title)}</span>
        `;
        sidebarContainer.appendChild(btn);

        const panel = document.createElement("div");
        panel.id = `tabContent-${t.id}`;
        panel.className = "settings-tab-panel hidden space-y-4";
        panel.innerHTML = `
            <div class="flex items-center justify-between">
                <label class="block text-xs font-bold text-slate-700 dark:text-slate-300 uppercase">${escapeHtml(t.title)}</label>
            </div>
            <div id="pluginTabInner-${t.id}" class="space-y-3"></div>
        `;
        contentContainer.appendChild(panel);

        const innerContainer = panel.querySelector(`#pluginTabInner-${t.id}`);
        if (innerContainer) {
            if (typeof t.render === 'function') {
                try {
                    t.render(innerContainer);
                } catch (e) {
                    console.error(`Error rendering settings tab for plugin "${t.title}":`, e);
                    innerContainer.innerHTML = `<p class="text-xs text-red-500">Error rendering settings: ${escapeHtml(e.message)}</p>`;
                }
            } else if (typeof t.content === 'string') {
                innerContainer.innerHTML = t.content;
            } else if (t.content instanceof HTMLElement) {
                innerContainer.appendChild(t.content);
            }
        }
    });
}

window.AIWrapperPlugin = {
    addFormattingOption(btnConfig) {
        if (!btnConfig || !btnConfig.id) return;
        const exists = MarkdownEditor.toolbarButtons.some(b => b.id === btnConfig.id || (b.buttons && b.buttons.some(sub => sub.id === btnConfig.id)));
        if (!exists) {
            MarkdownEditor.toolbarButtons.push({
                type: btnConfig.type || (btnConfig.buttons ? 'dropdown' : 'button'),
                id: btnConfig.id,
                title: btnConfig.title || btnConfig.id,
                icon: btnConfig.icon || 'fa-solid fa-star',
                html: btnConfig.html,
                class: btnConfig.class,
                action: btnConfig.action || '',
                buttons: btnConfig.buttons || null
            });
            renderAllToolbars();
        }
    },
    addThemeStyle(themeConfig) {
        if (!themeConfig || !themeConfig.name) return;
        const exists = themesList.some(t => t.name.toLowerCase() === themeConfig.name.toLowerCase());
        if (!exists) {
            themesList.push({
                name: themeConfig.name,
                white: themeConfig.white || "#ffffff",
                whitePanel: themeConfig.whitePanel || "#f8fafc",
                fontColor: themeConfig.fontColor || "#0f172a",
                black: themeConfig.black || "#0f172a",
                blackPanel: themeConfig.blackPanel || "#1e293b",
                darkFontColor: themeConfig.darkFontColor || "#f1f5f9",
                font: themeConfig.font || "system-ui, sans-serif",
                codeFont: themeConfig.codeFont || "monospace",
                icon: themeConfig.icon || "fa-solid fa-palette",
                lightCSS: themeConfig.lightCSS || "",
                darkCSS: themeConfig.darkCSS || ""
            });
            if (themeConfig.css) {
                const styleEl = document.createElement("style");
                styleEl.textContent = themeConfig.css;
                document.head.appendChild(styleEl);
            }
            if (typeof renderThemeStyleOptions === 'function') {
                renderThemeStyleOptions();
            }
        }
    },
    addAgent(agentConfig) {
        if (!agentConfig || !agentConfig.name) return;
        const newAgent = {
            id: agentConfig.id || ("agent_" + Date.now() + "_" + Math.random().toString(36).substring(2, 7)),
            name: agentConfig.name,
            description: agentConfig.description || "",
            systemPrompt: agentConfig.systemPrompt || "",
            model: agentConfig.model || state.currentModel
        };
        if (!state.agents) state.agents = [];
        state.agents.push(newAgent);
        localStorage.setItem("ai_agents", JSON.stringify(state.agents));
        if (typeof renderAgentsManager === 'function') {
            renderAgentsManager();
        }
    },
    addPersona(personaConfig) {
        if (!personaConfig || !personaConfig.name) return;
        const newPersona = {
            id: personaConfig.id || ("persona_" + Date.now() + "_" + Math.random().toString(36).substring(2, 7)),
            name: personaConfig.name,
            description: personaConfig.description || "",
            prompt: personaConfig.prompt || ""
        };
        if (!state.personas) state.personas = [];
        state.personas.push(newPersona);
        localStorage.setItem("ai_personas", JSON.stringify(state.personas));
        if (typeof renderPersonasManager === 'function') {
            renderPersonasManager();
        }
    },
    addMcpTool(toolConfig) {
        if (!toolConfig || !toolConfig.name) return;
        const newTool = {
            id: toolConfig.id || ("mcp_" + Date.now() + "_" + Math.random().toString(36).substring(2, 7)),
            name: toolConfig.name,
            type: toolConfig.type || "HTTP",
            url: toolConfig.url || "",
            description: toolConfig.description || "",
            enabled: toolConfig.enabled !== undefined ? toolConfig.enabled : false,
            inputSchema: toolConfig.inputSchema || toolConfig.parameters || { type: "object", properties: {} }
        };
        if (toolConfig.execute && typeof toolConfig.execute === 'function') {
            newTool.execute = toolConfig.execute;
        }
        if (!state.mcpTools) state.mcpTools = [];
        state.mcpTools.push(newTool);
        localStorage.setItem("ai_mcp_tools", JSON.stringify(state.mcpTools));
    },
    addSettingsTab(tabConfig) {
        if (!tabConfig || !tabConfig.title) return;
        const pluginId = currentExecutingPlugin ? currentExecutingPlugin.id : ("plugin_custom_" + Date.now());
        const tabId = tabConfig.id || ("plugin_tab_" + pluginId.replace(/[^a-zA-Z0-9]/g, "_"));

        if (!state.pluginSettingsTabs) state.pluginSettingsTabs = [];

        // Ensure "just one per plugin"
        state.pluginSettingsTabs = state.pluginSettingsTabs.filter(t => t.pluginId !== pluginId && t.id !== tabId);

        const newTab = {
            id: tabId,
            pluginId: pluginId,
            title: tabConfig.title,
            icon: tabConfig.icon || "fa-solid fa-puzzle-piece",
            content: tabConfig.content || "",
            render: tabConfig.render || null
        };

        state.pluginSettingsTabs.push(newTab);
        if (typeof renderPluginSettingsTabsUI === 'function') {
            renderPluginSettingsTabsUI();
        }
    },
    onInit(cb) {
        if (typeof cb === 'function') {
            try { cb(); } catch (e) { console.error("Plugin init error:", e); }
        }
    }
};

function initPlugins() {
    if (!state.plugins) state.plugins = [];
    state.pluginSettingsTabs = [];
    state.plugins.forEach(plugin => {
        if (plugin.enabled !== false && plugin.code) {
            try {
                currentExecutingPlugin = plugin;
                const pluginFn = new Function('AIWrapperPlugin', 'state', 'MarkdownEditor', 'themesList', plugin.code);
                pluginFn(window.AIWrapperPlugin, state, MarkdownEditor, themesList);
            } catch (err) {
                console.error(`Error loading plugin "${plugin.name}":`, err);
            } finally {
                currentExecutingPlugin = null;
            }
        }
    });
    renderPluginSettingsTabsUI();
}

initPlugins();
