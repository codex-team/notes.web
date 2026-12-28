import { createApp, defineComponent, h } from 'vue';
import type { App, Component, PropType } from 'vue';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import type { RouteRecordRaw, Router } from 'vue-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockedFunction } from 'vitest';
import type { NoteContent, NoteId } from '@/domain/entities/Note';
import type { NoteDTO } from '@/domain/entities/NoteDTO';
import type { renderElementScreenshot } from '@/infrastructure/utils/screenshot';

const mocks = vi.hoisted(() => ({
  noteService: {
    createNote: vi.fn(),
    updateNoteContentAndTools: vi.fn(),
    getNoteById: vi.fn(),
    getNoteHierarchy: vi.fn(),
  },
  updateCover: vi.fn(),
  editors: [] as Array<{ element: HTMLElement | null; change: (data: NoteContent) => void }>,
}));

vi.mock('@/infrastructure/utils/screenshot', () => ({ renderElementScreenshot: vi.fn() }));

vi.mock('@/application/services/useNoteSettings', () => ({
  default: () => ({ updateCover: mocks.updateCover }),
}));

vi.mock('@/application/services/useNoteEditor', async () => {
  const { computed, ref, watch } = await import('vue');

  return {
    useNoteEditor: (options: { noteTools: { value: unknown }; noteContentResolver: () => unknown }) => {
      const isEditorReady = ref(true);

      /**
       * Like in the app, the editor is recreated once the tools of another note arrive
       */
      watch(options.noteTools, () => {
        isEditorReady.value = false;
        queueMicrotask(() => {
          isEditorReady.value = true;
        });
      });

      return {
        isEditorReady,
        editorConfig: computed(() => ({ data: options.noteContentResolver() })),
      };
    },
  };
});

vi.mock('@/application/services/useNavbar', () => ({
  default: () => ({ patchOpenedPageByUrl: vi.fn(),
    deleteOpenedPageByUrl: vi.fn() }),
}));

vi.mock('@/domain', () => ({
  noteService: mocks.noteService,
  editorToolsService: { getToolByName: () => undefined },
}));

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}));

vi.mock('unhead', () => ({
  useHead: () => undefined,
}));

vi.mock('@codexteam/ui/vue', async () => {
  const { defineComponent: define, h: createElement, onUnmounted, ref, watch } = await import('vue');

  /**
   * Editor stub showing its data or the text typed since the last change
   */
  const Editor = define({
    name: 'Editor',
    props: {
      data: {
        type: Object as PropType<NoteContent>,
        default: undefined,
      },
    },
    emits: ['change'],
    setup(props, { emit, expose }) {
      const holder = ref<HTMLElement | null>(null);

      /**
       * Text typed since the last change of the data, null while the editor shows its data
       */
      const input = ref<string | null>(null);

      watch(() => props.data, () => {
        input.value = null;
      });

      function shownText(): string {
        return input.value ?? props.data?.blocks[0]?.data.text ?? '';
      }

      const api = {
        get element(): HTMLElement | null {
          return holder.value;
        },
        change: (data: NoteContent): void => {
          input.value = data.blocks[0]?.data.text ?? '';
          emit('change', data);
        },
      };

      mocks.editors.push(api);
      onUnmounted(() => {
        mocks.editors.splice(mocks.editors.indexOf(api), 1);
      });
      expose({
        isEmpty: (): boolean => shownText() === '',
        get element(): HTMLElement | null {
          return holder.value;
        },
      });

      return () => createElement('div', { ref: holder }, shownText());
    },
  });

  /**
   * Stub rendering its default slot
   * @param name - name of the stubbed component
   */
  function Slot(name: string): Component {
    return define({
      name,
      setup(_, { slots }) {
        return () => createElement('div', slots.default?.());
      },
    });
  }

  /* eslint-disable @typescript-eslint/naming-convention -- exports keep the names of the library */
  return {
    Editor,
    Button: Slot('Button'),
    PageBlock: Slot('PageBlock'),
    VerticalMenu: Slot('VerticalMenu'),
    Icon: Slot('Icon'),
    useViewport: () => ({ isMobile: ref(false) }),
  };
  /* eslint-enable @typescript-eslint/naming-convention */
});

const Home = defineComponent({
  setup: () => () => h('div', 'Home'),
});

/**
 * Note content with the given title
 * @param text - title of the note
 */
function content(text: string): NoteContent {
  return {
    blocks: [
      { type: 'header',
        data: { level: 1,
          text } },
      { type: 'paragraph',
        data: { text: '' } },
    ],
  };
}

/**
 * Promise settled by the test
 */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;

  const promise = new Promise<T>((res) => {
    resolve = res;
  });

  return {
    promise,
    resolve,
  };
}

/**
 * Run the deferred background tasks and wait for pending microtasks
 */
async function flushTasks(): Promise<void> {
  await vi.advanceTimersByTimeAsync(1);
}

const quietPeriod = 2000;

/** Wait for the quiet period plus the deferred render */
async function waitForCover(): Promise<void> {
  await vi.advanceTimersByTimeAsync(quietPeriod + 1);
}

/**
 * Note loaded by id, its title is derived from the id
 * @param id - id of the note
 */
function loadedNote(id: NoteId): NoteDTO {
  return {
    note: {
      id,
      content: content(`Note ${id}`),
    },
    accessRights: {
      canEdit: true,
    },
    tools: [],
    parentNote: undefined,
    parents: [],
  };
}

const mounted: App[] = [];

/**
 * Mounts the application with the given route opened
 * @param path - route to open
 */
async function mountAt(path: string): Promise<{ router: Router; container: HTMLElement }> {
  const { default: Note } = await import('./Note.vue');
  const routes: RouteRecordRaw[] = [
    {
      name: 'note',
      path: '/note/:id',
      component: Note,
      props: route => ({ id: String(route.params.id) }),
    },
    { path: '/new',
      component: Note,
      props: { id: null } },
    { path: '/note/:id/new',
      component: Note,
      props: route => ({ id: null,
        parentId: String(route.params.id) }) },
    { name: 'home',
      path: '/',
      component: Home },
  ];
  const container = document.createElement('div');

  document.body.appendChild(container);

  const router = createRouter({ history: createMemoryHistory(),
    routes });
  const app = createApp({ render: () => h(RouterView) });

  app.use(router);
  await router.push(path);
  app.mount(container);
  mounted.push(app);
  await flushTasks();

  return {
    router,
    container,
  };
}

/**
 * Currently mounted editor stub
 */
function editor(): (typeof mocks.editors)[number] {
  return mocks.editors[0];
}

const png = new Blob(['png'], { type: 'image/png' });

let render: MockedFunction<typeof renderElementScreenshot>;

/**
 * Texts of the snapshots rendered so far
 */
function renderedTexts(): Array<string | null> {
  return render.mock.calls.map(([snapshot]) => snapshot.textContent);
}

/**
 * Ids of the covers uploaded so far
 */
function uploadedIds(): NoteId[] {
  return mocks.updateCover.mock.calls.map(([id]) => id);
}

beforeEach(async () => {
  /**
   * Fresh modules keep the page and the module-level cover scheduler of one test out of the others
   */
  vi.resetModules();
  vi.useFakeTimers();
  vi.resetAllMocks();
  mocks.noteService.getNoteById.mockImplementation((id: NoteId) => Promise.resolve(loadedNote(id)));
  mocks.noteService.getNoteHierarchy.mockResolvedValue(null);
  mocks.noteService.updateNoteContentAndTools.mockResolvedValue(undefined);
  mocks.updateCover.mockResolvedValue(undefined);
  mocks.editors.length = 0;
  render = vi.mocked((await import('@/infrastructure/utils/screenshot')).renderElementScreenshot);
  render.mockResolvedValue(png);
});

afterEach(() => {
  mounted.splice(0).forEach(app => app.unmount());
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('Note page', () => {
  it('starts the save at once and captures the cover after the save and the quiet period', async () => {
    const save = deferred<void>();

    mocks.noteService.updateNoteContentAndTools.mockReturnValue(save.promise);

    const { container } = await mountAt('/note/a');

    editor().change(content('Hello'));

    expect(mocks.noteService.updateNoteContentAndTools).toHaveBeenCalledWith('a', content('Hello'), []);

    await flushTasks();

    expect(render).not.toHaveBeenCalled();

    save.resolve();
    await flushTasks();
    expect(render).not.toHaveBeenCalled();

    await waitForCover();
    expect(renderedTexts()).toEqual(['Hello']);
    expect(uploadedIds()).toEqual(['a']);
    expect(container.textContent).toContain('Hello');
  });

  it('keeps the covers of two notes apart when switching while the first one is saving', async () => {
    const saveA = deferred<void>();
    const saveB = deferred<void>();

    mocks.noteService.updateNoteContentAndTools
      .mockReturnValueOnce(saveA.promise)
      .mockReturnValueOnce(saveB.promise);

    const { router } = await mountAt('/note/a');

    editor().change(content('A edit'));
    await router.push('/note/b');
    await flushTasks();

    expect(editor().element?.textContent).toBe('Note b');
    editor().change(content('B edit'));
    expect(mocks.noteService.updateNoteContentAndTools).toHaveBeenLastCalledWith('b', content('B edit'), []);

    saveB.resolve();
    await waitForCover();

    expect(renderedTexts()).toEqual(['B edit']);
    expect(uploadedIds()).toEqual(['b']);

    saveA.resolve();
    await flushTasks();

    expect(renderedTexts()).toEqual(['B edit', 'A edit']);
    expect(uploadedIds()).toEqual(['b', 'a']);
  });

  it('clears only the reopened note even before its first non-empty edit', async () => {
    const imageB = deferred<Blob | null>();
    const imageA = deferred<Blob | null>();

    render.mockReturnValueOnce(imageB.promise).mockReturnValueOnce(imageA.promise);

    const { router } = await mountAt('/note/b');

    editor().change(content('B edit'));
    await waitForCover();
    await router.push('/note/a');
    await flushTasks();
    editor().change(content('A edit'));
    await waitForCover();
    expect(renderedTexts()).toEqual(['B edit', 'A edit']);

    await router.push('/note/b');
    await flushTasks();
    editor().change(content(''));
    imageB.resolve(png);
    imageA.resolve(png);
    await flushTasks();

    expect(uploadedIds()).toEqual(['a']);
  });

  it('keeps outgoing child draft covers tied to their own saves before either draft has an id', async () => {
    const first = deferred<NoteDTO['note']>();
    const second = deferred<NoteDTO['note']>();

    mocks.noteService.createNote.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    const { router } = await mountAt('/note/first-parent/new');

    editor().change(content('First draft'));
    await router.push('/note/second-parent/new');
    await flushTasks();
    editor().change(content('Second draft'));
    await flushTasks();

    expect(mocks.noteService.createNote).toHaveBeenNthCalledWith(1, content('First draft'), [], 'first-parent');
    expect(mocks.noteService.createNote).toHaveBeenNthCalledWith(2, content('Second draft'), [], 'second-parent');
    expect(render).not.toHaveBeenCalled();

    first.resolve({ id: 'first',
      content: content('First draft') });
    await flushTasks();

    expect(router.currentRoute.value.path).toBe('/note/second-parent/new');
    expect(renderedTexts()).toEqual(['First draft']);
    expect(uploadedIds()).toEqual(['first']);

    second.resolve({ id: 'second',
      content: content('Second draft') });
    await waitForCover();

    expect(router.currentRoute.value.path).toBe('/note/second');
    expect(renderedTexts()).toEqual(['First draft', 'Second draft']);
    expect(uploadedIds()).toEqual(['first', 'second']);
  });

  it.each([
    { name: 'root note',
      path: '/new',
      parentId: undefined },
    { name: 'child note',
      path: '/note/parent/new',
      parentId: 'parent' },
  ])('keeps waiting for a quiet period when the new $name receives its id', async ({ path, parentId }) => {
    mocks.noteService.createNote.mockResolvedValue({ id: 'created-id',
      content: content('Hello') });

    const { router } = await mountAt(path);

    editor().change(content('Hello'));

    expect(mocks.noteService.createNote).toHaveBeenCalledWith(content('Hello'), [], parentId);
    expect(render).not.toHaveBeenCalled();

    await flushTasks();

    expect(router.currentRoute.value.path).toBe('/note/created-id');
    expect(mocks.noteService.getNoteById).not.toHaveBeenCalled();
    expect(render).not.toHaveBeenCalled();

    await waitForCover();
    expect(renderedTexts()).toEqual(['Hello']);
    expect(uploadedIds()).toEqual(['created-id']);
  });

  it('snapshots the pending cover on leaving to Home without waiting for the save or rendering', async () => {
    const save = deferred<void>();
    const rendering = deferred<Blob>();

    mocks.noteService.updateNoteContentAndTools.mockReturnValue(save.promise);
    render.mockReturnValue(rendering.promise);

    const { router, container } = await mountAt('/note/a');

    editor().change(content('Hello'));

    expect(mocks.noteService.updateNoteContentAndTools).toHaveBeenCalledWith('a', content('Hello'), []);

    await router.push('/');
    await flushTasks();

    expect(container.textContent).toContain('Home');
    expect(render).not.toHaveBeenCalled();

    save.resolve();
    await flushTasks();

    expect(render).toHaveBeenCalledTimes(1);
    expect(render.mock.calls[0][0].isConnected).toBe(false);
    expect(render.mock.calls[0][0].textContent).toBe('Hello');
    expect(mocks.updateCover).not.toHaveBeenCalled();

    rendering.resolve(png);
    await flushTasks();

    expect(uploadedIds()).toEqual(['a']);
  });

  it('snapshots the saving note when a new child note is opened', async () => {
    const save = deferred<void>();
    const creation = deferred<NoteDTO['note']>();

    mocks.noteService.updateNoteContentAndTools.mockReturnValue(save.promise);
    mocks.noteService.createNote.mockReturnValue(creation.promise);

    const { router } = await mountAt('/note/a');
    const live = editor().element as HTMLElement;
    const connectedAtClone: boolean[] = [];

    /**
     * Records whether the editor was still in the document when its snapshot was taken
     */
    vi.spyOn(live, 'cloneNode').mockImplementation(function (this: HTMLElement, deep?: boolean) {
      connectedAtClone.push(this.isConnected);

      return Node.prototype.cloneNode.call(this, deep);
    });

    editor().change(content('Hello'));
    await router.push('/note/a/new');
    await flushTasks();

    expect(connectedAtClone).toEqual([true]);
    expect(editor().element?.textContent).toBe('');
    editor().change(content('Child'));

    expect(mocks.noteService.createNote).toHaveBeenCalledWith(content('Child'), [], 'a');

    save.resolve();
    await flushTasks();

    expect(renderedTexts()).toEqual(['Hello']);
    expect(uploadedIds()).toEqual(['a']);
  });

  it('keeps Home open and uploads the cover with the created id when the note is created after leaving', async () => {
    const creation = deferred<NoteDTO['note']>();

    mocks.noteService.createNote.mockReturnValue(creation.promise);

    const { router, container } = await mountAt('/new');

    editor().change(content('Hello'));
    await router.push('/');
    await flushTasks();

    expect(container.textContent).toContain('Home');
    expect(render).not.toHaveBeenCalled();

    creation.resolve({ id: 'created-id',
      content: content('Hello') });
    await flushTasks();

    expect(router.currentRoute.value.path).toBe('/');
    expect(mocks.noteService.getNoteById).not.toHaveBeenCalled();
    expect(renderedTexts()).toEqual(['Hello']);
    expect(uploadedIds()).toEqual(['created-id']);
  });

  it('does not prepare a cover for an unchanged note', async () => {
    const { router } = await mountAt('/note/a');

    await router.push('/');
    await flushTasks();

    expect(mocks.noteService.updateNoteContentAndTools).not.toHaveBeenCalled();
    expect(render).not.toHaveBeenCalled();
    expect(mocks.updateCover).not.toHaveBeenCalled();
  });

  it('cancels the pending cover when the editor is cleared', async () => {
    await mountAt('/note/a');

    editor().change(content('Hello'));
    editor().change(content(''));

    expect(mocks.noteService.updateNoteContentAndTools).toHaveBeenCalledTimes(1);

    await flushTasks();

    expect(render).not.toHaveBeenCalled();
    expect(mocks.updateCover).not.toHaveBeenCalled();
  });
});
