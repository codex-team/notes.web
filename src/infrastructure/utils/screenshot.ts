import html2canvas from 'html2canvas';

/**
 * Create a container that frames a snapshot for capturing
 * @param containerStyles - styles for screenshot container
 * @returns detached container
 */
function createScreenshotContainer(containerStyles: Partial<CSSStyleDeclaration>): HTMLElement {
  const screenshotContainer = document.createElement('div');

  screenshotContainer.setAttribute('color-scheme', 'dark');
  screenshotContainer.setAttribute('theme-base', 'graphite');
  screenshotContainer.setAttribute('theme-accent', 'sky');

  /**
   * Assign passed styles to container
   */
  Object.assign(screenshotContainer.style, containerStyles);

  /**
   * Set base styles to container, it need to be out of window
   */
  screenshotContainer.style.position = 'absolute';
  screenshotContainer.style.top = '-9999px';
  screenshotContainer.style.left = '-9999px';

  return screenshotContainer;
}

/**
 * Render a detached snapshot of an element to a PNG image
 * @param snapshot - clone of the element to capture, taken before the original changes
 * @param containerStyles - styles for screenshot container
 * @returns binary image data or null when nothing is encoded
 */
export async function renderElementScreenshot(
  snapshot: HTMLElement,
  containerStyles: Partial<CSSStyleDeclaration>
): Promise<Blob | null> {
  const screenshotContainer = createScreenshotContainer(containerStyles);

  screenshotContainer.appendChild(snapshot);
  document.body.appendChild(screenshotContainer);

  try {
    const canvas = await html2canvas(screenshotContainer);

    return await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, 'image/png');
    });
  } finally {
    /**
     * Remove the container together with the snapshot after any outcome
     */
    screenshotContainer.remove();
  }
}

/**
 * Make html element screenshot
 * @param element - element which we want to be screenshot
 * @param containerStyles - styles for screenshot container
 * @returns binary image data or null when nothing is encoded
 */
export async function makeElementScreenshot(
  element: HTMLElement,
  containerStyles: Partial<CSSStyleDeclaration>
): Promise<Blob | null> {
  /**
   * Clone the element to capture its current state without detaching it from the page
   */
  const snapshot = element.cloneNode(true) as HTMLElement;

  return renderElementScreenshot(snapshot, containerStyles);
}
