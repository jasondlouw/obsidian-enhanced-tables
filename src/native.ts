import { MarkdownRenderChild, parseYaml } from 'obsidian';
import { validateConfiguration } from './utils/validation';
import type { EtConfiguration } from './utils/types';

const collator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
});

// A code block and its table are separate widgets in Live Preview. Never
// search past the next content block or outside the current tab / note.
export function adjacentTable(host: HTMLElement): HTMLTableElement | null {
  const widget = host.closest('.cm-content > *');
  if (widget && !host.closest('.tabsdown__panel,.callout-content')) {
    let sibling = widget.nextElementSibling;
    while (sibling && !sibling.matches('.cm-table-widget')) {
      if (
        !sibling.matches('.cm-line,br,.cm-gap,.cm-widgetBuffer') ||
        sibling.textContent?.replace(/[\s\u200b\ufeff]/g, '')
      )
        return null;
      sibling = sibling.nextElementSibling;
    }
    return sibling?.querySelector('table') ?? null;
  }
  for (let el: HTMLElement | null = host; el; el = el!.parentElement) {
    if (
      el.matches(
        '.cm-content,.markdown-preview-section,.tabsdown__panel,.callout-content',
      )
    )
      break;
    let next = el.nextElementSibling;
    while (
      next &&
      (next.matches('br,.cm-gap,.edit-block-button,.copy-code-button') ||
        (next.matches('.cm-line') && !next.textContent?.trim()))
    )
      next = next.nextElementSibling;
    if (!next) continue;
    if (next.matches('table')) return next as HTMLTableElement;
    if (
      next.matches(
        '.cm-table-widget,.table-wrapper,.el-table,div:has(> table),div:has(> .table-wrapper)',
      )
    )
      return next.querySelector('table');
    return null;
  }
  return null;
}

export class NativeControls extends MarkdownRenderChild {
  private table: HTMLTableElement | null = null;
  private original: HTMLElement | null = null;
  private observer?: MutationObserver;
  private search!: HTMLInputElement;
  private sort!: HTMLSelectElement;
  private result!: HTMLElement;
  private status!: HTMLElement;
  private names: string[] = [];
  private config!: EtConfiguration;

  constructor(
    host: HTMLElement,
    private source: string,
  ) {
    super(host);
  }

  onload() {
    const host = this.containerEl;
    try {
      this.config = parseYaml(this.source) ?? {};
      const valid = validateConfiguration(this.config);
      if (valid !== true) throw new Error(valid);
    } catch (error) {
      host.createDiv({
        text: 'Enhanced Tables: ' + String(error),
        cls: 'enhanced-tables-error',
      });
      return;
    }
    const bar = host.createDiv({ cls: 'et-native-controls' });
    this.search = bar.createEl('input', {
      type: 'search',
      attr: {
        placeholder: 'Search table',
        'aria-label': 'Search table',
      },
    });
    this.sort = bar.createEl('select', {
      attr: { 'aria-label': 'Sort table' },
    });
    this.sort.createEl('option', { text: 'Original order', value: '' });
    this.status = bar.createEl('span', { attr: { 'aria-live': 'polite' } });
    const reset = bar.createEl('button', {
      text: 'Reset',
      attr: { type: 'button' },
    });
    this.result = host.createDiv({ cls: 'et-native-result' });
    this.registerDomEvent(this.search, 'input', () => this.update());
    this.registerDomEvent(this.sort, 'change', () => this.update());
    this.registerDomEvent(reset, 'click', () => {
      this.search.value = this.sort.value = '';
      this.update();
    });
    this.registerDomEvent(this.search, 'keydown', (e) => e.stopPropagation());
    this.registerDomEvent(this.sort, 'keydown', (e) => e.stopPropagation());
    this.registerDomEvent(bar, 'mousedown', (e) => e.stopPropagation());
    this.registerDomEvent(bar, 'click', (e) => e.stopPropagation());
    // Renderers can mount a section before its neighbour. Observe only the
    // local block list, and ignore mutations made by the controls themselves.
    const connect = () => {
      if (!host.isConnected || this.observer) return;
      const root =
        host.closest(
          '.cm-content,.markdown-preview-section,.tabsdown__panel,.callout-content',
        ) || host.parentElement;
      if (!root) return;
      this.observer = new MutationObserver((records) => {
        if (records.some((r) => !host.contains(r.target))) this.sync();
      });
      this.observer.observe(root, {
        childList: true,
        subtree: true,
        characterData: true,
      });
      this.sync();
    };
    this.registerDomEvent(bar, 'focusin', () => {
      connect();
      this.sync();
    });
    const id = window.requestAnimationFrame(connect);
    this.register(() => {
      window.cancelAnimationFrame(id);
      this.observer?.disconnect();
      this.restore();
    });
  }

  private sync() {
    const next = adjacentTable(this.containerEl);
    const names = Array.from(
      next?.tHead?.rows[0]?.cells ?? [],
      (c) => c.textContent?.trim() ?? '',
    );
    if (
      next === this.table &&
      JSON.stringify(names) === JSON.stringify(this.names)
    )
      return;
    this.restore();
    this.table = next;
    this.names = names;
    const selected = this.sort.value;
    this.sort.length = 1;
    names.forEach((name, i) => {
      for (const dir of [1, -1])
        this.sort.createEl('option', {
          text: name + (dir === 1 ? ' ↑' : ' ↓'),
          value: String(dir * (i + 1)),
        });
    });
    this.sort.value = selected;
    this.update();
  }

  private restore() {
    this.original?.classList.remove('et-native-replaced');
    this.original = null;
    this.result.empty();
  }

  private update() {
    this.restore();
    this.status.textContent = '';
    const table = this.table;
    if (!table?.tBodies[0]) {
      this.status.textContent = 'No adjacent table';
      return;
    }
    const q = this.search.value.trim().toLocaleLowerCase();
    const sort = Number(this.sort.value);
    if (!q && !sort) return;
    // Never rearrange CodeMirror's editable DOM or write sorted data to disk.
    const rows = Array.from(table.tBodies[0].rows);
    const selected = rows.filter(
      (row) =>
        !q ||
        Array.from(row.cells).some(
          (cell, i) =>
            this.config.columns?.[this.names[i]]?.searchable !== false &&
            cell.textContent?.toLocaleLowerCase().includes(q),
        ),
    );
    if (sort) {
      const index = Math.abs(sort) - 1;
      const key = (r: HTMLTableRowElement) =>
        r.cells[index]?.textContent?.trim() ?? '';
      selected.sort(
        (a, b) => Math.sign(sort) * collator.compare(key(a), key(b)),
      );
    }
    const copy = this.result.createEl('table');
    if (table.tHead) copy.appendChild(table.tHead.cloneNode(true));
    const body = copy.createTBody();
    for (const row of selected) body.appendChild(row.cloneNode(true));
    // Live Preview cells include drag handles and sometimes a focused editor.
    // Keep the rendered cell contents but discard editor-only controls.
    copy.querySelectorAll('th,td').forEach((cell) => {
      const inner = cell.querySelector(':scope > .table-cell-wrapper');
      if (inner) cell.replaceChildren(...Array.from(inner.childNodes));
      cell
        .querySelectorAll(
          '.table-row-drag-handle,.table-col-drag-handle,.table-cell-tool,.cm-widgetBuffer',
        )
        .forEach((handle) => handle.remove());
    });
    copy.querySelectorAll('[contenteditable],[id]').forEach((el) => {
      el.removeAttribute('id');
      el.removeAttribute('contenteditable');
    });
    this.status.textContent = selected.length + ' / ' + rows.length;
    this.original =
      table.closest<HTMLElement>('.cm-table-widget,.el-table,.table-wrapper') ??
      table;
    this.original.classList.add('et-native-replaced');
    if (
      this.containerEl.contains(this.containerEl.ownerDocument.activeElement)
    ) {
      const bar = this.search.parentElement;
      window.requestAnimationFrame(() => {
        if (bar?.isConnected && bar.contains(bar.ownerDocument.activeElement))
          bar.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      });
    }
  }
}
