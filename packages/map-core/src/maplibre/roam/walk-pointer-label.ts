import type { ScreenPoint } from '../../view/view-input';

// 外观同地图上跟着鼠标的提示（map-tools 的 PointerHint）；只用 CSS 变量里的令牌
const STYLE = [
  'position:absolute',
  'left:0',
  'top:0',
  'padding:2px 8px',
  'border-radius:var(--radius-sm)',
  'background-color:var(--color-bg-mask)',
  'box-shadow:var(--shadow-sm)',
  'font-size:var(--font-size-xs)',
  'line-height:var(--line-height-compact)',
  'color:var(--color-text-regular)',
  'white-space:nowrap',
  'pointer-events:none',
  'z-index:1'
].join(';');

// 标签顶边和落点圈近处边缘的间距（像素）
const GAP = 4;

/** 步行时落点圈下面的前进距离（如"前进9米"）：放在漫游的容器里，不挡鼠标 */
export class WalkPointerLabel implements Disposable {
  readonly #container: HTMLElement;
  readonly #canvas: HTMLElement;
  #element: HTMLDivElement | null = null;

  constructor(container: HTMLElement, canvas: HTMLElement) {
    this.#container = container;
    this.#canvas = canvas;
  }

  /** 前进的米数，标签的顶边居中对着画布上的 at（落点圈离视点最近的边缘） */
  show(meters: number, at: ScreenPoint): void {
    const element = this.#ensure();
    const text = `前进${meters}米`;
    if (element.textContent !== text) {
      element.textContent = text;
    }
    // 画布坐标换到容器里
    const canvas = this.#canvas.getBoundingClientRect();
    const container = this.#container.getBoundingClientRect();
    const x = at.x + canvas.left - container.left;
    const y = at.y + canvas.top - container.top + GAP;
    element.style.transform = `translate(${x}px, ${y}px) translateX(-50%)`;
    element.hidden = false;
  }

  hide(): void {
    if (this.#element) {
      this.#element.hidden = true;
    }
  }

  [Symbol.dispose](): void {
    this.#element?.remove();
    this.#element = null;
  }

  #ensure(): HTMLDivElement {
    if (!this.#element) {
      const element = document.createElement('div');
      element.style.cssText = STYLE;
      element.dataset.walkPointerLabel = '';
      this.#container.append(element);
      this.#element = element;
    }
    return this.#element;
  }
}
