import { afterEach, beforeEach, describe, expect, it, vi, type Mock, type MockInstance, type MockedFunction } from 'vitest';
import type { NoteId } from '@/domain/entities/Note';
import type { renderElementScreenshot } from '@/infrastructure/utils/screenshot';
import type { useNoteCover as UseNoteCover } from './useNoteCover';

vi.mock('@/infrastructure/utils/screenshot', () => ({
  renderElementScreenshot: vi.fn(),
}));

/**
 * Promise settled by the test
 */
interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason: unknown) => void = () => undefined;

  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return {
    promise,
    resolve,
    reject,
  };
}

/**
 * Changes of one note made while its cover is being uploaded, each one cloned once handed off
 */
const queuedChanges = 3;

/**
 * Live editor stand-in with a counter of clones taken from it
 * @param text - initial content of the editor
 */
function editor(text: string): { element: HTMLElement; clone: MockInstance<Element['cloneNode']> } {
  const element = document.createElement('div');

  element.textContent = text;

  return {
    element,
    clone: vi.spyOn(element, 'cloneNode'),
  };
}

const quietPeriod = 2000;

/**
 * Let a saved edit reach the end of the quiet period and start deferred rendering
 */
async function flushTasks(): Promise<void> {
  await vi.advanceTimersByTimeAsync(quietPeriod + 1);
}

describe('useNoteCover', () => {
  let useNoteCover: typeof UseNoteCover;
  let render: MockedFunction<typeof renderElementScreenshot>;
  let updateCover: Mock<(id: NoteId, data: Blob) => Promise<void>>;
  let png: Blob;

  /**
   * Content of every snapshot that reached rendering
   */
  function rendered(): (string | null)[] {
    return render.mock.calls.map(([snapshot]) => snapshot.textContent);
  }

  /**
   * Id of every uploaded cover, in upload order
   */
  function uploaded(): NoteId[] {
    return updateCover.mock.calls.map(([id]) => id);
  }

  beforeEach(async () => {
    /**
     * The scheduler state is module-level: a fresh module per test keeps the captures of one test out of the others
     */
    vi.resetModules();
    vi.useFakeTimers();

    ({ useNoteCover } = await import('./useNoteCover'));
    render = vi.mocked((await import('@/infrastructure/utils/screenshot')).renderElementScreenshot);
    updateCover = vi.fn<(id: NoteId, data: Blob) => Promise<void>>().mockResolvedValue(undefined);
    png = new Blob(['png'], { type: 'image/png' });

    /**
     * Module mocks survive the module reset, so the renderer starts with a clean history
     */
    render.mockReset();
    render.mockResolvedValue(png);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('captures the final saved edit only after two quiet seconds', async () => {
    const { element, clone } = editor('v1');
    const { changed } = useNoteCover(updateCover, 'a');
    const gap = 500;

    changed(element, Promise.resolve('a'));
    await vi.advanceTimersByTimeAsync(gap);
    element.textContent = 'v2';
    changed(element, Promise.resolve('a'));
    await vi.advanceTimersByTimeAsync(gap);
    element.textContent = 'v3';
    changed(element, Promise.resolve('a'));
    await vi.advanceTimersByTimeAsync(quietPeriod - 1);

    expect(clone).not.toHaveBeenCalled();
    expect(render).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2);
    expect(clone).toHaveBeenCalledTimes(1);
    expect(rendered()).toEqual(['v3']);
    expect(uploaded()).toEqual(['a']);
  });

  it('snapshots an already saved edit when leaving before the quiet period', async () => {
    const { element, clone } = editor('Outgoing edit');
    const { changed, close } = useNoteCover(updateCover, 'a');

    changed(element, Promise.resolve('a'));
    await vi.advanceTimersByTimeAsync(1);
    expect(clone).not.toHaveBeenCalled();

    close();
    element.textContent = 'Next note';
    expect(clone).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(rendered()).toEqual(['Outgoing edit']);
    expect(uploaded()).toEqual(['a']);

    await flushTasks();
    expect(clone).toHaveBeenCalledTimes(1);
    expect(uploaded()).toEqual(['a']);
  });

  it('captures and uploads the content once the save succeeds', async () => {
    const { element, clone } = editor('v1');
    const saved = deferred<NoteId>();
    const { changed } = useNoteCover(updateCover, 'a');

    changed(element, saved.promise);
    await flushTasks();
    expect(clone).not.toHaveBeenCalled();
    expect(render).not.toHaveBeenCalled();

    saved.resolve('a');
    await flushTasks();
    expect(rendered()).toEqual(['v1']);
    expect(updateCover).toHaveBeenCalledTimes(1);
    expect(updateCover).toHaveBeenCalledWith('a', png);
  });

  it('ignores the completion of a save superseded by a newer change', async () => {
    const { element, clone } = editor('v1');
    const older = deferred<NoteId>();
    const latest = deferred<NoteId>();
    const { changed } = useNoteCover(updateCover, 'a');

    changed(element, older.promise);
    element.textContent = 'v2';
    changed(element, latest.promise);

    latest.resolve('a');
    await flushTasks();
    expect(rendered()).toEqual(['v2']);
    expect(uploaded()).toEqual(['a']);

    older.resolve('a');
    await flushTasks();
    expect(clone).toHaveBeenCalledTimes(1);
    expect(rendered()).toEqual(['v2']);
    expect(uploaded()).toEqual(['a']);
  });

  it('captures the newest change once the slow upload of the previous one ends', async () => {
    const { element, clone } = editor('v1');
    const upload = deferred<void>();
    const { changed } = useNoteCover(updateCover, 'a');

    updateCover.mockReturnValueOnce(upload.promise);
    changed(element, Promise.resolve('a'));
    await flushTasks();
    expect(uploaded()).toEqual(['a']);

    element.textContent = 'v2';
    changed(element, Promise.resolve('a'));
    await flushTasks();
    element.textContent = 'v3';
    changed(element, Promise.resolve('a'));
    await flushTasks();
    expect(rendered()).toEqual(['v1']);
    /** The second change was cloned and queued, then replaced by the third one */
    expect(clone).toHaveBeenCalledTimes(queuedChanges);

    upload.resolve();
    await flushTasks();
    expect(rendered()).toEqual(['v1', 'v3']);
    expect(uploaded()).toEqual(['a', 'a']);
  });

  it('discards the image captured before a newer change and uploads the latest saved one', async () => {
    const { element, clone } = editor('v1');
    const staleImage = deferred<Blob | null>();
    const stale = new Blob(['stale'], { type: 'image/png' });
    const { changed } = useNoteCover(updateCover, 'a');

    render.mockReturnValueOnce(staleImage.promise);
    changed(element, Promise.resolve('a'));
    await flushTasks();

    element.textContent = 'v2';
    changed(element, Promise.resolve('a'));

    staleImage.resolve(stale);
    await flushTasks();
    expect(clone).toHaveBeenCalledTimes(2);
    expect(rendered()).toEqual(['v1', 'v2']);
    expect(updateCover).toHaveBeenCalledTimes(1);
    expect(updateCover).toHaveBeenCalledWith('a', png);
  });

  it('cancels the pending cover when the editor is cleared before the save', async () => {
    const { element, clone } = editor('v1');
    const saved = deferred<NoteId>();
    const { changed, clear } = useNoteCover(updateCover, 'a');

    changed(element, saved.promise);
    clear();
    saved.resolve('a');
    await flushTasks();

    expect(clone).not.toHaveBeenCalled();
    expect(render).not.toHaveBeenCalled();
    expect(updateCover).not.toHaveBeenCalled();
  });

  it('drops the image rendered before the editor was cleared', async () => {
    const { element, clone } = editor('v1');
    const image = deferred<Blob | null>();
    const { changed, clear } = useNoteCover(updateCover, 'a');

    render.mockReturnValueOnce(image.promise);
    changed(element, Promise.resolve('a'));
    await flushTasks();
    expect(render).toHaveBeenCalledTimes(1);

    clear();
    image.resolve(png);
    await flushTasks();
    expect(updateCover).not.toHaveBeenCalled();

    element.textContent = 'v2';
    changed(element, Promise.resolve('a'));
    await flushTasks();
    expect(clone).toHaveBeenCalledTimes(2);
    expect(rendered()).toEqual(['v1', 'v2']);
    expect(uploaded()).toEqual(['a']);
  });

  it('drops the queued capture when the editor is cleared during the upload', async () => {
    const { element, clone } = editor('v1');
    const upload = deferred<void>();
    const { changed, clear } = useNoteCover(updateCover, 'a');

    updateCover.mockReturnValueOnce(upload.promise);
    changed(element, Promise.resolve('a'));
    await flushTasks();
    expect(uploaded()).toEqual(['a']);

    element.textContent = 'v2';
    changed(element, Promise.resolve('a'));
    await flushTasks();
    expect(clone).toHaveBeenCalledTimes(2);

    clear();
    upload.resolve();
    await flushTasks();
    expect(rendered()).toEqual(['v1']);
    expect(uploaded()).toEqual(['a']);
  });

  it('never captures the content whose save failed and continues with the next change', async () => {
    const { element, clone } = editor('v1');
    const failed = deferred<NoteId>();
    const { changed } = useNoteCover(updateCover, 'a');

    changed(element, Promise.resolve('a'));
    await flushTasks();
    expect(uploaded()).toEqual(['a']);

    element.textContent = 'v2';
    changed(element, failed.promise);
    failed.reject(new Error('save failed'));
    await flushTasks();
    expect(clone).toHaveBeenCalledTimes(1);

    element.textContent = 'v3';
    changed(element, Promise.resolve('a'));
    await flushTasks();
    expect(rendered()).toEqual(['v1', 'v3']);
    expect(uploaded()).toEqual(['a', 'a']);
  });

  it('releases the job after a failed rendering and lets the next cover through', async () => {
    const { element } = editor('v1');
    const error = new Error('render failed');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { changed } = useNoteCover(updateCover, 'a');

    render.mockRejectedValueOnce(error);
    changed(element, Promise.resolve('a'));
    await flushTasks();
    expect(consoleError).toHaveBeenCalledWith(error);
    expect(updateCover).not.toHaveBeenCalled();

    element.textContent = 'v2';
    changed(element, Promise.resolve('a'));
    await flushTasks();
    expect(rendered()).toEqual(['v1', 'v2']);
    expect(uploaded()).toEqual(['a']);
  });

  it('keeps the failed cover upload apart from the next refresh', async () => {
    const { element } = editor('v1');
    const error = new Error('upload failed');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { changed } = useNoteCover(updateCover, 'a');

    updateCover.mockRejectedValueOnce(error);
    changed(element, Promise.resolve('a'));
    await flushTasks();
    expect(consoleError).toHaveBeenCalledWith(error);

    element.textContent = 'v2';
    changed(element, Promise.resolve('a'));
    await flushTasks();
    expect(rendered()).toEqual(['v1', 'v2']);
    expect(updateCover).toHaveBeenLastCalledWith('a', png);
  });

  it('skips the upload when rendering returns no image', async () => {
    const { element } = editor('v1');
    const { changed } = useNoteCover(updateCover, 'a');

    render.mockResolvedValueOnce(null);
    changed(element, Promise.resolve('a'));
    await flushTasks();
    expect(rendered()).toEqual(['v1']);
    expect(updateCover).not.toHaveBeenCalled();

    element.textContent = 'v2';
    changed(element, Promise.resolve('a'));
    await flushTasks();
    expect(uploaded()).toEqual(['a']);
  });

  it('keeps the newest change of a draft when its first creation resolves late', async () => {
    const { element, clone } = editor('v1');
    const creation = deferred<NoteId>();
    const update = deferred<NoteId>();
    const { changed } = useNoteCover(updateCover, null);

    changed(element, creation.promise);
    await flushTasks();
    expect(clone).not.toHaveBeenCalled();

    element.textContent = 'v2';
    changed(element, update.promise);

    creation.resolve('new');
    await flushTasks();
    expect(clone).not.toHaveBeenCalled();

    update.resolve('new');
    await flushTasks();
    expect(rendered()).toEqual(['v2']);
    expect(uploaded()).toEqual(['new']);
  });

  it('joins the capture of a draft to the changes that follow with the id created for it', async () => {
    const { element, clone } = editor('v1');
    const creation = deferred<NoteId>();
    const upload = deferred<void>();
    const { changed, identify } = useNoteCover(updateCover, null);

    updateCover.mockReturnValueOnce(upload.promise);
    changed(element, creation.promise);

    identify('new');
    creation.resolve('new');
    await flushTasks();
    expect(rendered()).toEqual(['v1']);
    expect(uploaded()).toEqual(['new']);

    element.textContent = 'v2';
    changed(element, Promise.resolve('new'));
    await flushTasks();
    expect(rendered()).toEqual(['v1']);

    upload.resolve();
    await flushTasks();
    expect(clone).toHaveBeenCalledTimes(2);
    expect(rendered()).toEqual(['v1', 'v2']);
    expect(uploaded()).toEqual(['new', 'new']);
  });

  it('starts the captures of another draft apart from the note created from the previous one', async () => {
    const first = editor('First');
    const second = editor('Second');
    const upload = deferred<void>();
    const { changed, open } = useNoteCover(updateCover, null);

    updateCover.mockReturnValueOnce(upload.promise);
    changed(first.element, Promise.resolve('created'));
    await flushTasks();
    expect(uploaded()).toEqual(['created']);

    open(null);
    changed(second.element, Promise.resolve('second'));
    await flushTasks();
    expect(rendered()).toEqual(['First', 'Second']);
    expect(uploaded()).toEqual(['created', 'second']);
  });

  it('publishes the cover of another note while the save and the upload of the first one are pending', async () => {
    const a = editor('A');
    const b = editor('B');
    const savedA = deferred<NoteId>();
    const uploadA = deferred<void>();
    const { changed, open } = useNoteCover(updateCover, 'a');

    updateCover
      .mockReturnValueOnce(Promise.resolve())
      .mockReturnValueOnce(uploadA.promise);

    changed(a.element, savedA.promise);
    open('b');
    changed(b.element, Promise.resolve('b'));
    await flushTasks();
    expect(rendered()).toEqual(['B']);
    expect(uploaded()).toEqual(['b']);

    savedA.resolve('a');
    await flushTasks();
    expect(rendered()).toEqual(['B', 'A']);
    expect(uploaded()).toEqual(['b', 'a']);

    b.element.textContent = 'B2';
    changed(b.element, Promise.resolve('b'));
    await flushTasks();
    expect(rendered()).toEqual(['B', 'A', 'B2']);
    expect(uploaded()).toEqual(['b', 'a', 'b']);
  });

  it('skips the detached snapshot when its save fails after leaving', async () => {
    const { element, clone } = editor('A');
    const saved = deferred<NoteId>();
    const { changed, close } = useNoteCover(updateCover, 'a');

    changed(element, saved.promise);
    close();
    expect(clone).toHaveBeenCalledTimes(1);

    saved.reject(new Error('save failed'));
    await flushTasks();
    expect(render).not.toHaveBeenCalled();
    expect(uploaded()).toEqual([]);
  });

  it('finishes the old upload before writing the newest change of the reopened note', async () => {
    const { element } = editor('v1');
    const reopened = editor('v3');
    const upload = deferred<void>();
    const leaving = useNoteCover(updateCover, 'a');

    updateCover.mockReturnValueOnce(upload.promise);
    leaving.changed(element, Promise.resolve('a'));
    await flushTasks();

    useNoteCover(updateCover, 'a').changed(reopened.element, Promise.resolve('a'));
    await flushTasks();
    expect(rendered()).toEqual(['v1']);

    upload.resolve();
    await flushTasks();
    expect(rendered()).toEqual(['v1', 'v3']);
    expect(uploaded()).toEqual(['a', 'a']);
  });

  it('drops the pending capture of the note reopened while its save is still pending', async () => {
    const { element, clone } = editor('v1');
    const reopened = editor('v2');
    const saved = deferred<NoteId>();
    const leaving = useNoteCover(updateCover, 'a');

    leaving.changed(element, saved.promise);

    useNoteCover(updateCover, 'a').changed(reopened.element, Promise.resolve('a'));
    saved.resolve('a');
    await flushTasks();

    expect(clone).not.toHaveBeenCalled();
    expect(rendered()).toEqual(['v2']);
    expect(uploaded()).toEqual(['a']);
  });

  it('supersedes the change waiting for its save when the note is reopened after the previous cover', async () => {
    const { element, clone } = editor('v1');
    const reopened = editor('v3');
    const upload = deferred<void>();
    const saved = deferred<NoteId>();
    const leaving = useNoteCover(updateCover, 'a');

    updateCover.mockReturnValueOnce(upload.promise);
    leaving.changed(element, Promise.resolve('a'));
    await flushTasks();
    expect(rendered()).toEqual(['v1']);

    element.textContent = 'v2';
    leaving.changed(element, saved.promise);
    upload.resolve();
    await flushTasks();
    expect(uploaded()).toEqual(['a']);

    useNoteCover(updateCover, 'a').changed(reopened.element, Promise.resolve('a'));
    saved.resolve('a');
    await flushTasks();

    /** Only the first and the reopened changes were cloned, the one waiting for its save was superseded */
    expect(clone).toHaveBeenCalledTimes(1);
    expect(reopened.clone).toHaveBeenCalledTimes(1);
    expect(rendered()).toEqual(['v1', 'v3']);
    expect(uploaded()).toEqual(['a', 'a']);
  });
});
