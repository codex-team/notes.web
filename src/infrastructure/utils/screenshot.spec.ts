import html2canvas from 'html2canvas';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { makeElementScreenshot, renderElementScreenshot } from '@/infrastructure/utils/screenshot';

vi.mock('html2canvas', () => ({
  default: vi.fn(),
}));

const render = vi.mocked(html2canvas);

const png = new Blob(['png'], { type: 'image/png' });

const containerStyles: Partial<CSSStyleDeclaration> = {
  display: 'flex',
  justifyContent: 'center',
  width: '1200px',
  height: '900px',
};

/**
 * Captures to repeat while checking that containers do not accumulate
 */
const repeatedCaptures = 3;

/**
 * Canvas with a controllable encoder
 * @param toBlob - encoder behavior
 * @returns canvas stub
 */
function createCanvas(toBlob: Mock): HTMLCanvasElement {
  return { toBlob } as unknown as HTMLCanvasElement;
}

/**
 * Encoder that returns the given data
 * @param data - blob to produce, null to produce nothing
 * @returns encoder mock
 */
function encoderReturning(data: Blob | null): Mock {
  return vi.fn((callback: BlobCallback) => callback(data));
}

describe('renderElementScreenshot', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    render.mockReset();
  });

  it('renders the snapshot in a themed off-screen frame, resolves the PNG blob and releases the temporary DOM', async () => {
    const toBlob = vi.fn((callback: BlobCallback) => callback(png));
    let rendered: HTMLElement | undefined;
    let attachedAtRender = false;

    render.mockImplementation((element) => {
      rendered = element;
      attachedAtRender = element.isConnected;

      return Promise.resolve(createCanvas(toBlob));
    });

    const snapshot = document.createElement('article');

    const result = await renderElementScreenshot(snapshot, containerStyles);

    expect(result).toBe(png);
    expect(toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/png');

    expect(attachedAtRender).toBe(true);
    expect(rendered?.contains(snapshot)).toBe(true);
    expect(rendered?.getAttribute('color-scheme')).toBe('dark');
    expect(rendered?.getAttribute('theme-base')).toBe('graphite');
    expect(rendered?.getAttribute('theme-accent')).toBe('sky');
    expect(rendered?.style.display).toBe('flex');
    expect(rendered?.style.justifyContent).toBe('center');
    expect(rendered?.style.width).toBe('1200px');
    expect(rendered?.style.height).toBe('900px');
    expect(rendered?.style.position).toBe('absolute');
    expect(rendered?.style.top).toBe('-9999px');
    expect(rendered?.style.left).toBe('-9999px');

    expect(rendered?.isConnected).toBe(false);
    expect(snapshot.isConnected).toBe(false);
    expect(document.body.children).toHaveLength(0);
  });

  it('leaves the page unchanged after repeated captures', async () => {
    const page = document.createElement('main');

    document.body.appendChild(page);
    render.mockResolvedValue(createCanvas(encoderReturning(png)));

    for (let capture = 0; capture < repeatedCaptures; capture++) {
      await renderElementScreenshot(document.createElement('article'), containerStyles);
    }

    expect(render).toHaveBeenCalledTimes(repeatedCaptures);
    expect(document.body.children).toHaveLength(1);
    expect(document.body.firstElementChild).toBe(page);
  });

  it('resolves null and releases the temporary DOM when nothing is encoded', async () => {
    render.mockResolvedValue(createCanvas(encoderReturning(null)));

    const result = await renderElementScreenshot(document.createElement('article'), containerStyles);

    expect(result).toBeNull();
    expect(document.body.children).toHaveLength(0);
  });

  it.each([
    {
      step: 'rendering',
      fail: (renderer: typeof render) => renderer.mockRejectedValue(new Error('rendering failed')),
    },
    {
      step: 'encoding',
      fail: (renderer: typeof render) =>
        renderer.mockResolvedValue(
          createCanvas(
            vi.fn(() => {
              throw new Error('encoding failed');
            })
          )
        ),
    },
  ])('releases the temporary DOM when $step fails and allows a new capture', async ({ fail }) => {
    fail(render);

    await expect(renderElementScreenshot(document.createElement('article'), containerStyles)).rejects.toThrow('failed');
    expect(document.body.children).toHaveLength(0);

    render.mockResolvedValue(createCanvas(encoderReturning(png)));

    await expect(renderElementScreenshot(document.createElement('article'), containerStyles)).resolves.toBe(png);
    expect(document.body.children).toHaveLength(0);
  });
});

describe('makeElementScreenshot', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    render.mockReset();
  });

  it('captures a clone of the element and leaves the page unchanged', async () => {
    const element = document.createElement('section');
    let rendered: HTMLElement | undefined;

    element.innerHTML = '<p>note content</p>';
    document.body.appendChild(element);

    render.mockImplementation((container) => {
      rendered = container;

      return Promise.resolve(createCanvas(encoderReturning(png)));
    });

    const result = await makeElementScreenshot(element, containerStyles);

    expect(result).toBe(png);
    expect(rendered).not.toBe(element);
    expect(rendered?.firstElementChild).not.toBe(element);
    expect(rendered?.firstElementChild?.isEqualNode(element)).toBe(true);
    expect(rendered?.isConnected).toBe(false);
    expect(document.body.children).toHaveLength(1);
    expect(document.body.firstElementChild).toBe(element);
    expect(element.innerHTML).toBe('<p>note content</p>');
  });
});
