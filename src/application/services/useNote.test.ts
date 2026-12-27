import { createApp, defineComponent, h, toRef } from 'vue';
import type { App } from 'vue';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import type { RouteRecordRaw, Router } from 'vue-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import useNote from './useNote';
import type { Note, NoteContent, NoteId } from '@/domain/entities/Note';
import type { NoteDTO } from '@/domain/entities/NoteDTO';

const mocks = vi.hoisted(() => ({
  noteService: {
    createNote: vi.fn(),
    updateNoteContentAndTools: vi.fn(),
    getNoteById: vi.fn(),
    getNoteHierarchy: vi.fn(),
  },
  navbar: {
    patchOpenedPageByUrl: vi.fn(),
    deleteOpenedPageByUrl: vi.fn(),
  },
}));

vi.mock('@/domain', () => ({
  noteService: mocks.noteService,
  editorToolsService: { getToolByName: () => undefined },
}));

vi.mock('@/application/services/useNavbar', () => ({
  default: () => mocks.navbar,
}));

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
 * Waits for all pending microtasks and Vue renders
 */
function flushPromises(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

let state: ReturnType<typeof useNote> | undefined;

/**
 * Minimal page hosting the composable, reused between routes like the application pages
 */
const Host = defineComponent({
  props: {
    id: { type: String,
      default: null },
    parentId: { type: String,
      default: undefined },
  },
  setup(props) {
    state = useNote({
      id: toRef(props, 'id'),
      parentId: toRef(props, 'parentId'),
    });

    return () => h('div');
  },
});

const Home = defineComponent({
  setup: () => () => h('div', 'Home'),
});

const routes: RouteRecordRaw[] = [
  { name: 'note',
    path: '/note/:id',
    component: Host,
    props: route => ({ id: String(route.params.id) }) },
  { path: '/new',
    component: Host,
    props: { id: null } },
  { path: '/note/:id/new',
    component: Host,
    props: route => ({ id: null,
      parentId: String(route.params.id) }) },
  { name: 'home',
    path: '/',
    component: Home },
];

const mounted: App[] = [];

/**
 * Mounts the application with the given route opened
 * @param path - route to open
 */
async function mountAt(path: string): Promise<Router> {
  const container = document.createElement('div');

  document.body.appendChild(container);

  const router = createRouter({ history: createMemoryHistory(),
    routes });
  const app = createApp({ render: () => h(RouterView) });

  app.use(router);
  await router.push(path);
  app.mount(container);
  mounted.push(app);
  await flushPromises();

  return router;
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

/**
 * Whether the composable shows a fresh draft
 */
function isFreshDraft(): boolean {
  return state!.note.value?.content.blocks[0].data.text === '' && state!.noteTitle.value === 'Untitled';
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.noteService.getNoteById.mockImplementation((id: NoteId) => Promise.resolve(loadedNote(id)));
  mocks.noteService.getNoteHierarchy.mockResolvedValue(null);
  mocks.noteService.updateNoteContentAndTools.mockResolvedValue(undefined);
  state = undefined;
});

afterEach(() => {
  mounted.splice(0).forEach(app => app.unmount());
  document.body.innerHTML = '';
});

describe('useNote save', () => {
  it('creates a single note for fast edits of a draft', async () => {
    const creation = deferred<Note>();

    mocks.noteService.createNote.mockReturnValue(creation.promise);

    const router = await mountAt('/new');

    const first = state!.save(content('First'), undefined);
    const second = state!.save(content('Second'), undefined);

    expect(mocks.noteService.createNote).toHaveBeenCalledTimes(1);

    creation.resolve({ id: 'created-id',
      content: content('First') });

    await expect(first).resolves.toBe('created-id');
    await expect(second).resolves.toBe('created-id');

    expect(mocks.noteService.updateNoteContentAndTools).toHaveBeenCalledWith('created-id', content('Second'), []);
    expect(router.currentRoute.value.path).toBe('/note/created-id');
    expect(state!.noteTitle.value).toBe('Second');
  });

  it('ignores the completion of an older save', async () => {
    const firstSave = deferred<void>();
    const secondSave = deferred<void>();

    mocks.noteService.updateNoteContentAndTools
      .mockReturnValueOnce(firstSave.promise)
      .mockReturnValueOnce(secondSave.promise);

    await mountAt('/note/note-id');

    const first = state!.save(content('First'), undefined);
    const second = state!.save(content('Second'), undefined);

    secondSave.resolve();

    await expect(second).resolves.toBe('note-id');
    expect(state!.noteTitle.value).toBe('Second');

    firstSave.resolve();

    await expect(first).resolves.toBe('note-id');
    expect(state!.noteTitle.value).toBe('Second');
  });

  it('ignores the completion of a save started for a previously opened note', async () => {
    const update = deferred<void>();

    mocks.noteService.updateNoteContentAndTools.mockReturnValue(update.promise);

    const router = await mountAt('/note/first');
    const saved = state!.save(content('First edit'), undefined);

    await router.push('/note/second');
    update.resolve();

    await expect(saved).resolves.toBe('first');
    await flushPromises();

    expect(state!.noteTitle.value).toBe('Note second');
  });

  it('does not redirect when the page is reused for another note', async () => {
    const creation = deferred<Note>();

    mocks.noteService.createNote.mockReturnValue(creation.promise);

    const router = await mountAt('/note/parent/new');
    const saved = state!.save(content('Hello'), 'parent');

    await router.push('/note/other');
    creation.resolve({ id: 'created-id',
      content: content('Hello') });

    await expect(saved).resolves.toBe('created-id');
    await flushPromises();

    expect(router.currentRoute.value.path).toBe('/note/other');
    expect(mocks.noteService.getNoteHierarchy).not.toHaveBeenCalledWith('created-id');
    expect(state!.noteTitle.value).toBe('Note other');
  });

  it('resets the draft and drops its pending creation when another new note is opened', async () => {
    const creation = deferred<Note>();

    mocks.noteService.createNote
      .mockReturnValueOnce(creation.promise)
      .mockResolvedValue({ id: 'child-id',
        content: content('Child') });

    const router = await mountAt('/note/parent/new');
    const stale = state!.save(content('Stale'), 'parent');

    await router.push('/note/other/new');
    await flushPromises();

    expect(isFreshDraft()).toBe(true);

    await state!.save(content('Child'), 'other');

    expect(mocks.noteService.createNote).toHaveBeenLastCalledWith(content('Child'), [], 'other');
    expect(router.currentRoute.value.path).toBe('/note/child-id');

    creation.resolve({ id: 'stale-id',
      content: content('Stale') });

    await expect(stale).resolves.toBe('stale-id');
    expect(router.currentRoute.value.path).toBe('/note/child-id');
    expect(mocks.noteService.getNoteHierarchy).not.toHaveBeenCalledWith('stale-id');
  });

  it('does not redirect when the draft is left for another one and opened back', async () => {
    const creation = deferred<Note>();

    mocks.noteService.createNote.mockReturnValue(creation.promise);

    const router = await mountAt('/new');
    const stale = state!.save(content('Stale'), undefined);

    await router.push('/note/parent/new');
    await router.push('/new');
    creation.resolve({ id: 'stale-id',
      content: content('Stale') });

    await expect(stale).resolves.toBe('stale-id');

    expect(router.currentRoute.value.path).toBe('/new');
    expect(isFreshDraft()).toBe(true);
    expect(mocks.noteService.getNoteHierarchy).not.toHaveBeenCalled();
  });
});
