/* One draft per open page. PDF layout coordinates always use the displayed
 * cropped, rotated page. Zoom and device pixels never enter the print masks. */
globalThis.PrintBoxEditor = (() => {
    'use strict';
    const { draw, move, resize, conflicts, equal } = PrintBoxes;
    const $ = id => document.getElementById(id);
    const keys = ['x','y','w','h'];
    const directions = ['nw','n','ne','e','se','s','sw','w'];
    const grips = directions.map(k => `<i data-handle="${k}"></i>`).join('');
    const setBox = (node, q) => Object.assign(node.style, {
        left: q.x*100+'%', top: q.y*100+'%', width: q.w*100+'%', height: q.h*100+'%'
    });
    const mm = points => points * 25.4 / 72;

    function open({ page, total, initialMode, enabled, layers, opts, modal, icon, chip, reasons,
        annotationSummary, workerURL, save }) {
        const n = page.index, width = mm(page.widthPt), height = mm(page.heightPt);
        const units = { x: width, w: width, y: height, h: height };
        const original = page.kind === 'split' ? page.rects : [];
        const initial = initialMode === 'split' ? page.custom.rects : initialMode ? [] : original;
        const autoKind = page.kind === 'split' && !enabled ? 'color' : page.kind;
        const fields = ['左距','上距','宽度','高度'].map((label, i) =>
            `<label>${label}<input type="number" id="box-${keys[i]}" inputmode="decimal" aria-label="${label}（毫米）" step="0.1" min="0"></label>`
        ).join('');
        const tool = (id, symbol, text, title) =>
            `<button class="tool" id="${id}" aria-label="${text || title}" title="${title}">${icon(symbol)}${text}</button>`;
        modal('第 '+n+' 页 / 共 '+total+' 页', `<div class="viewer box-editor">
          <div class="workspace">
            <div class="editbar">
              ${tool('addBox','box','新增框','拖拽画出彩色打印区')}
              ${tool('removeBox','trash','删除','删除所选框 (Delete)')}
              <span class="divider"></span>
              ${tool('undoBoxes','undo','','撤销 (Ctrl+Z)')}
              ${tool('redoBoxes','undo','','重做 (Ctrl+Shift+Z)')}
              <div class="magnify">
                ${tool('panPaper','pan','','平移页面')}
                ${tool('zoomOut','minus','','缩小')}
                <button id="fitPage" title="适应页面">100%</button>
                ${tool('zoomIn','plus','','放大')}
              </div>
            </div>
            <div class="paper"><span class="spinner"></span></div>
            <div class="proof-legend"><span>框内彩色</span><span>框外黑白</span><span class="push">最小留白 ${opts.gapMm} mm</span></div>
          </div>
          <div class="inspector">
            <div class="page-switch">
              <button class="square" id="priorPage" aria-label="前一页" ${n===1?'disabled':''}>${icon('prev')}</button>
              <div id="pageChip"></div>
              <button class="square" id="laterPage" aria-label="后一页" ${n===total?'disabled':''}>${icon('next')}</button>
            </div>
            <label class="editor-select">打印方式<select id="override">
              <option value="">自动识别</option><option value="split">手动套印</option>
              <option value="color">整页彩色</option><option value="bw">整页黑白</option>
            </select></label>
            <label class="editor-select">预览内容<select id="viewPart">
              <option value="zones">套印边界</option><option value="color">彩色机印刷区</option>
              <option value="bw">黑白机印刷区</option><option value="orig">原页</option>
            </select></label>
            <div class="frame-panel">
              <div class="frame-head"><strong id="boxCount"></strong><button class="link blue" id="resetBoxes">${icon('reset')}恢复自动</button></div>
              <div id="boxSelection">
                <label class="which-box"><select id="boxList" aria-label="选择套印框"></select><span>单位 mm</span></label>
                <div class="box-fields">${fields}</div>
              </div>
              <div class="gesture-hint" id="dragHint"></div>
            </div>
            <div role="status" aria-live="polite" id="boxStatus" class="box-status"></div>
            <div class="page-facts explain">${width.toFixed(1)} × ${height.toFixed(1)} mm · ${page.dpi} dpi<br>位图 ${page.images} 个 · 最大色差 ${page.maxChroma} / 255<span id="noteStats"></span></div>
            <div class="edit-footer">
              <span id="saveHint">换页自动保存</span>
              <button class="primary" id="applyPage">完成</button>
            </div>
          </div>
        </div>`, true);
        const host = document.querySelector('.box-editor .paper');
        const lifecycle = new AbortController(), signal = lifecycle.signal;
        const undo = [], redo = [];
        let proof, canvas, surface, watcher, worker, payload, uncertain = false;
        let mode = initialMode, rects = initial, selected = rects.length ? 0 : -1;
        let active = null, drawing = false, panning = false, zoom = 1, revision = 0;
        let recent = page.custom?.rects;
        let result = mode === 'split' ? page.custom : null, waitFor = 0, delay;
        const currentKind = () => mode === 'split' && !enabled ? 'color' : mode || autoKind;
        const editing = () => $('viewPart').value === 'zones';
        const snapshot = () => ({ mode, rects, selected });
        const changed = () => mode !== initialMode || !equal(rects, initial);
        const state = $('boxStatus');
        function status(message, tone = '') {
            state.textContent = message;
            state.className = 'box-status' + (tone ? ' ' + tone : '');
        }
        function statusText() {
            if (drawing) return status('请在页面上按住并拖出彩色区域。按 Esc 退出绘制。');
            if (panning) return status('拖动页面查看细节。再次点击平移按钮即可编辑。');
            if (mode === 'split') {
                if (!rects.length) return status('在页面上拖出第一个套印框。');
                if (!result) return status('正在检查留白和批注…');
                if (!result.ok) return status(result.error, 'error');
                const messages = [];
                if (!enabled) messages.push('整块套印已关闭，重新开启后手动框才会生效。');
                if (layers) messages.push('请确保两遍打印时图层状态一致。');
                if (result.outsideColor) messages.push('框外有彩色内容，将交给黑白机。');
                if (!result.insideInk) messages.push('框内未检测到印迹。');
                if (!result.outsideInk) messages.push('框外未检测到印迹。');
                if (result.warning) messages.push(result.warning);
                return messages.length ? status(messages.join(' '),'warn') :
                    status(page.visible?'留白检查通过，批注按所在区域打印。':'留白检查通过。框线不会印出。','ok');
            }
            if (mode === 'bw') return status('本页将整页黑白打印，请在驱动中选择黑白模式。','warn');
            if (mode === 'color') return status('本页将整页彩色打印。');
            if (!enabled && page.kind === 'split') return status('整块套印已关闭，当前按整页彩色打印。','warn');
            if (page.kind === 'split') return status('自动分区已完成。绿色框线不会印出。','ok');
            if (page.reason === 'layers') return status('本页含可选图层。手动套印时请保持两遍图层一致。','warn');
            return status(reasons[page.reason] || '可手动画框指定彩色区域。');
        }

        function facts() {
            const info = mode === 'split' ? result : page;
            const assigned = !!info?.annotations && currentKind() === 'split';
            $('noteStats').innerHTML = annotationSummary({ ...page, annotations: info?.annotations }, assigned);
        }
        function controls() {
            const q = rects[selected];
            $('override').value = mode;
            $('pageChip').innerHTML = chip(currentKind()) + (mode ? '<span>手动</span>' : '');
            $('boxCount').textContent = '套印框 · ' + rects.length;
            $('addBox').disabled = !proof;
            $('addBox').setAttribute('aria-pressed', String(drawing));
            $('panPaper').hidden = zoom <= 1;
            $('panPaper').setAttribute('aria-pressed',String(panning));
            $('removeBox').disabled = !q || !editing() || !proof;
            $('undoBoxes').disabled = !undo.length;
            $('redoBoxes').disabled = !redo.length;
            $('resetBoxes').disabled = !mode && !drawing;
            $('saveHint').textContent = changed() ? '换页保存，× 取消' : '换页自动保存';
            $('applyPage').textContent = changed() ? '保存并关闭' : '完成';
            $('boxSelection').hidden = !q || !editing();
            if (q && editing()) {
                const list = $('boxList');
                if (list.options.length !== rects.length) {
                    list.innerHTML = rects.map((_,i) => `<option value="${i}">第 ${i+1} 个框</option>`).join('');
                }
                list.value = String(selected);
                for (const k of keys) {
                    const input = $('box-'+k);
                    if (document.activeElement !== input) input.value = (q[k] * units[k]).toFixed(1);
                }
            }
            $('dragHint').textContent = !editing() ? '选择“套印边界”返回编辑。' : q ?
                '拖动框内区域可移动，拖动控制点可缩放。方向键微调，Delete 删除。' :
                '在页面上拖出新框，或点击已有的框进行调整。';
            $('zoomOut').disabled = !proof || zoom <= 1;
            $('zoomIn').disabled = !proof || zoom >= 4;
            $('fitPage').textContent = Math.round(zoom*100)+'%';
            statusText();
            facts();
        }
        function paintBoxes() {
            if (!proof) return;
            const view = $('viewPart').value;
            const split = enabled && rects.length > 0;
            proof.className = 'proof '+view+(drawing?' drawing':'')+(panning?' panning':'');
            canvas.style.clipPath = view === 'color' && split ? 'url(#inkMask)' : '';
            canvas.style.visibility = !split && (view === 'bw' || view === 'color') && currentKind() !== view ? 'hidden' : '';
            surface.hidden = view === 'orig' || view === 'color' || (!enabled && view === 'bw');
            if (view === 'color') {
                $('inkMask').innerHTML = rects.map(q =>
                    `<rect x="${q.x}" y="${q.y}" width="${q.w}" height="${q.h}"/>`).join('');
            }
            const hits = new Set(conflicts(rects));
            while (surface.children.length > rects.length) surface.lastChild.remove();
            rects.forEach((q,i) => {
                let node = surface.children[i];
                if (!node) {
                    node = document.createElement('span');
                    node.dataset.index = String(i);
                    surface.append(node);
                }
                const chosen = selected === i && editing();
                node.className = 'zone'+(chosen?' chosen':'')+(hits.has(i)?' conflict':'');
                if (chosen !== !!node.firstChild) node.innerHTML = chosen ? grips : '';
                setBox(node,q);
            });
        }
        function redraw() { paintBoxes(); controls(); }
        function finishCheck(id, data) {
            if (signal.aborted || id !== revision) return;
            result = data;
            if (!active) controls();
            if (waitFor) {
                const go = waitFor;
                waitFor = 0;
                if (data.ok) submit(go);
                else if (!active) state.scrollIntoView({block:'nearest'});
            }
        }
        function check() {
            clearTimeout(delay);
            const id = ++revision;
            waitFor = 0;
            result = null;
            if (mode !== 'split' || !rects.length || !proof) return;
            if (uncertain) {
                result = { ok:false, error:reasons.annots };
                return;
            }
            if (conflicts(rects).length) {
                result = { ok:false, error:'套印框不能重叠。请移动或缩小红色框。' };
                return;
            }
            delay = setTimeout(() => {
                try {
                    if (!worker) {
                        worker = new Worker(workerURL);
                        worker.onmessage = ({data}) => finishCheck(data.revision, data.result || {ok:false,error:data.error});
                        worker.onerror = () => finishCheck(revision, {ok:false,error:'校验线程异常，请重新打开本页。'});
                    }
                    const message = { edit:true, revision:id, rects };
                    const buffers = [];
                    if (payload) {
                        const {ctx,options} = payload;
                        const {width:w,height:h} = canvas;
                        const data = ctx.getImageData(0,0,w,h).data;
                        message.raster = {data,width:w,height:h,widthPt:page.widthPt,heightPt:page.heightPt};
                        message.opts = options;
                        buffers.push(data.buffer);
                    }
                    worker.postMessage(message, buffers);
                    payload = null;
                } catch (e) { finishCheck(id,{ok:false,error:'未能检查手动分区。'+e.message}); }
            }, 85);
        }
        function restore(s) {
            ({mode,rects,selected} = s);
            drawing = panning = false;
            $('viewPart').value = 'zones';
            check();
            redraw();
        }
        function remember(s) {
            if (s.mode === mode && equal(s.rects,rects)) return;
            if (undo.length >= 80) undo.shift();
            undo.push(s);
            redo.length = 0;
            check();
        }
        function setDraft(next, index, nextMode = next.length ? 'split' : 'bw') {
            const prev = snapshot();
            if (mode === 'split' && rects.length) recent = rects;
            mode = nextMode; rects = next; selected = index;
            drawing = panning = false;
            $('viewPart').value = 'zones';
            remember(prev);
            redraw();
        }
        function history(from, to) {
            if (active || !from.length) return;
            to.push(snapshot());
            restore(from.pop());
        }
        function remove() {
            if (active || !editing() || !rects[selected]) return;
            setDraft(rects.filter((_,i) => i !== selected), Math.min(selected,rects.length-2));
        }
        function replace(q) {
            setDraft(rects.map((r,i) => i === selected ? q : r),selected);
        }
        function submit(go) {
            if (active || signal.aborted) return;
            if (mode === 'split') {
                if (!rects.length) {
                    status('请先添加套印框，或改用整页打印。','error');
                    return;
                }
                if (!result) {
                    waitFor = go;
                    status('正在检查分区，通过后自动保存…');
                    return;
                }
                if (!result.ok) {
                    drawing = panning = false;
                    redraw();
                    state.scrollIntoView({block:'nearest'});
                    return;
                }
            }
            save(mode, mode === 'split' ? {...result,rects} : null, go > 0 ? go : null);
        }

        // Capture on the stable page element, not on a replaceable grip.
        function point(e) {
            const b = proof.getBoundingClientRect();
            return { x:(e.clientX-b.left)/b.width, y:(e.clientY-b.top)/b.height };
        }
        function begin(e) {
            if (!e.isPrimary || active || e.button > 1) return;
            const pan = panning || e.button === 1 || e.altKey || !editing();
            if (pan && zoom === 1) return;
            e.preventDefault();
            proof.focus({preventScroll:true});
            proof.setPointerCapture(e.pointerId);
            waitFor = 0;
            const target = drawing ? null : e.target.closest('.zone');
            const index = target ? Number(target.dataset.index) : -1;
            const start = point(e);
            active = { id:e.pointerId, start, prev:snapshot(), index,
                x:e.clientX, y:e.clientY, moved:false, handle:e.target.dataset.handle,
                pan, left:host.scrollLeft, top:host.scrollTop };
            if (!pan) selected = index;
            redraw();
        }
        function drag(e) {
            const d = active;
            if (!d || d.id !== e.pointerId) return;
            if (d.pan) {
                host.scrollLeft = d.left + d.x - e.clientX;
                host.scrollTop = d.top + d.y - e.clientY;
                return;
            }
            const p = point(e), dx = p.x-d.start.x, dy = p.y-d.start.y;
            if (!d.moved && Math.hypot(e.clientX-d.x,e.clientY-d.y)<2) return;
            d.moved = true;
            const list = d.prev.rects.slice();
            if (d.index === -1) {
                selected = list.length;
                list.push(draw(d.start,p));
            } else {
                const q = list[d.index];
                list[d.index] = d.handle ? resize(q,d.handle,dx,dy) : move(q,dx,dy);
            }
            mode = 'split';
            rects = list;
            paintBoxes();
            for (const k of keys) $('box-'+k).value = (rects[selected][k]*units[k]).toFixed(1);
        }
        function end(e, canceled = false) {
            const d = active;
            if (!d || (e && d.id !== e.pointerId)) return;
            if (e && !canceled) drag(e);
            active = null;
            if (proof.hasPointerCapture(d.id)) proof.releasePointerCapture(d.id);
            if (d.pan) { redraw(); return; }
            const q = rects[selected];
            const tiny = d.index === -1 && d.moved && (q.w*canvas.width < 1 || q.h*canvas.height < 1);
            if (canceled || tiny) {
                restore(d.prev);
                return;
            }
            if (d.moved) {
                drawing = false;
                if (d.prev.mode==='split') recent = d.prev.rects;
                remember(d.prev);
            }
            redraw();
        }
        function setZoom(level) {
            zoom = Math.max(1,Math.min(4,level));
            if (zoom === 1) panning = false;
            if (!proof) return;
            const old = proof.getBoundingClientRect(), port = host.getBoundingClientRect();
            const cx = (port.x + port.width/2 - old.x) / old.width;
            const cy = (port.y + port.height/2 - old.y) / old.height;
            const fit = Math.min(host.clientWidth-32, (host.clientHeight-32)*canvas.width/canvas.height);
            proof.style.width = Math.max(1, fit*zoom)+'px';
            const rect = proof.getBoundingClientRect();
            host.scrollLeft += rect.x + rect.width*cx - port.x - port.width/2;
            host.scrollTop += rect.y + rect.height*cy - port.y - port.height/2;
            redraw();
        }
        function keydown(e) {
            if (e.key === 'Escape' && (active || drawing || panning)) {
                e.preventDefault();
                if (active) end(null,true);
                drawing = panning = false;
                redraw();
                return;
            }
            if (active || e.target.matches('select,input,textarea')) return;
            const arrows = { ArrowLeft:[-1,0], ArrowRight:[1,0], ArrowUp:[0,-1], ArrowDown:[0,1] };
            const k = e.key.toLowerCase();
            if ((e.ctrlKey || e.metaKey) && (k === 'z' || k === 'y')) {
                e.preventDefault();
                if (e.shiftKey || k === 'y') history(redo,undo);
                else history(undo,redo);
            } else if (editing() && rects[selected] && ['Delete','Backspace'].includes(e.key)) {
                e.preventDefault(); remove();
            } else if (editing() && rects[selected] && arrows[e.key] && e.target === proof) {
                e.preventDefault();
                const [x,y] = arrows[e.key], step = e.shiftKey ? 1 : .1;
                replace(move(rects[selected], x*step/width, y*step/height));
            } else if ((e.key === 'ArrowLeft' && n>1) || (e.key === 'ArrowRight' && n<total)) {
                e.preventDefault(); submit(n+arrows[e.key][0]);
            }
        }
        $('modal').addEventListener('keydown',keydown,{signal});
        $('override').onchange = e => {
            const value = e.target.value;
            const list = !value ? original : value === 'split' ?
                (rects.length ? rects : recent || original) : [];
            setDraft(list,list.length ? 0 : -1,value);
            if (value === 'split' && !list.length) { drawing = true; redraw(); }
        };
        $('viewPart').onchange = () => { drawing = panning = false; redraw(); };
        $('panPaper').onclick = () => { panning = !panning; drawing = false; redraw(); };
        $('addBox').onclick = () => {
            $('viewPart').value = 'zones';
            panning = false;
            drawing = !drawing;
            redraw();
            proof.focus({preventScroll:true});
        };
        $('boxList').onchange = e => {
            drawing = false;
            selected = +e.target.value;
            redraw();
            proof.focus({preventScroll:true});
        };
        for (const k of keys) {
            const field = $('box-'+k);
            field.onchange = () => {
                const q = rects[selected];
                if (!q) return;
                if (!Number.isFinite(field.valueAsNumber)) {
                    field.value = (q[k]*units[k]).toFixed(1);
                    return;
                }
                const diff = field.valueAsNumber/units[k] - q[k];
                replace(k === 'w' || k === 'h' ? resize(q,k==='w'?'e':'s',diff,diff) :
                    move(q,k==='x'?diff:0,k==='y'?diff:0));
                field.value = (rects[selected][k]*units[k]).toFixed(1);
            };
            field.onkeydown = e => { if (e.key === 'Enter') field.blur(); };
        }
        $('undoBoxes').onclick = () => history(undo,redo);
        $('redoBoxes').onclick = () => history(redo,undo);
        $('removeBox').onclick = remove;
        $('resetBoxes').onclick = () => setDraft(original,original.length?0:-1,'');
        $('zoomOut').onclick = () => setZoom(zoom-.5);
        $('zoomIn').onclick = () => setZoom(zoom+.5);
        $('fitPage').onclick = () => setZoom(1);
        $('applyPage').onclick = () => submit(-1);
        $('priorPage').onclick = () => submit(n-1);
        $('laterPage').onclick = () => submit(n+1);
        controls();

        function attach(rendered) {
            const {cv,ctx,boxes,annotations} = rendered;
            canvas = cv;
            uncertain = rendered.uncertain;
            payload = { ctx, options:{ ...opts, annotations,
                protectedRects:opts.scanPhoto ? boxes.filter(q=>q.w<.90 || q.h<.90) : boxes } };
            host.innerHTML = `<div class="proof-stage"><div class="proof" tabindex="0" aria-label="套印框编辑区">
              <div class="box-surface"></div>
              <svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
                <clipPath clipPathUnits="objectBoundingBox" id="inkMask"></clipPath>
              </defs></svg>
            </div></div>`;
            proof = host.querySelector('.proof');
            surface = proof.querySelector('.box-surface');
            proof.prepend(canvas);
            proof.addEventListener('pointerdown',begin);
            proof.addEventListener('pointermove',drag);
            proof.addEventListener('pointerup',e=>end(e));
            proof.addEventListener('pointercancel',e=>end(e,true));
            proof.addEventListener('lostpointercapture',e=>end(e,true));
            host.scrollTop = host.scrollLeft = 0;
            watcher = new ResizeObserver(()=>setZoom(zoom));
            watcher.observe(host);
            redraw();
            setZoom(1);
            if (mode === 'split' && !result) check();
        }
        function destroy() {
            lifecycle.abort();
            clearTimeout(delay);
            watcher?.disconnect();
            worker?.terminate();
            if (canvas) canvas.width = 0;
        }
        return {attach,destroy,fail:message=>{host.textContent=message;}};
    }
    return {open};
})();
