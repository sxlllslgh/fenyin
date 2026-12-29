/* Runs inside the pinned PDF.js reader worker, alongside neutral-ink.js.
 * Rendering may replace /Rect with a text icon or the union of /QuadPoints.
 * Keep the original coordinates for matching direct objects in the writer.
 * PDF.js also reports zero border width when /Border and /BS are both absent,
 * whereas print engines can paint the default 1 pt border for such links. */
;(() => {
    const original = Annotation.prototype.setBorderStyle;
    Annotation.prototype.setBorderStyle = function (dict) {
        original.call(this, dict);
        const style = this.borderStyle;
        style.sourceRect = Array.from(this.rectangle);
        style.printWidth = dict.has('Border') || dict.has('BS') ? style.width : 1;
        style.underline = dict.get('BS')?.get?.('S')?.name === 'U';
        style.transparent = dict.get('CA') === 0;
    };
})();
